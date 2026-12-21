import { canPerform, capabilitySnapshot, type Action, type Capability, type CapabilityContext, type CapabilitySnapshot, type WorkspaceRole } from "./capabilities.js";
import type { ChangeFeed, ChangeFeedOptions } from "./changes.js";
import { entriesInPeriod, type EntriesInPeriodRequest } from "./dates.js";
import { ensureClient as ensureClientHelper, ensureProject as ensureProjectHelper, ensureTag as ensureTagHelper, type EnsureResult, type NamedRecord } from "./ensure.js";
import type { NamedIntents, WorkIntents, WorkspaceContext } from "./intents.js";
import { expandedSettings, transportConflict, type LookupContext } from "./internal/capability-result.js";
import { createChangeFeed } from "./internal/change-feed.js";
import { ensureNamed } from "./internal/intent-ensure.js";
import { IntentRefusedError } from "./internal/intent-guard.js";
import { nameKey } from "./internal/name-key.js";
import { snapshotJson } from "./internal/plan-digest.js";
import { journalFor, type PlanJournal } from "./internal/plan-journal.js";
import { regionName } from "./internal/routing.js";
import { warnOnce } from "./internal/warn-once.js";
import { workIntents } from "./internal/work-intents.js";
import { iterAll, type IterOptions, readCompleteRecord } from "./iter.js";
import {
    MutationPlanError, type ApplyOptions, type ApplyResult, type ReconciliationReport, type WorkspaceChange,
    type WorkspacePlan,
} from "./plan.js";
import type { ApprovalsClient } from "./src/api/resources/approvals/client/Client.js";
import type { AuditLogReportClient } from "./src/api/resources/auditLogReport/client/Client.js";
import type { BalanceAssignmentClient } from "./src/api/resources/balanceAssignment/client/Client.js";
import type { BalancesClient } from "./src/api/resources/balances/client/Client.js";
import type { ClientsClient } from "./src/api/resources/clients/client/Client.js";
import type { CustomFieldsClient } from "./src/api/resources/customFields/client/Client.js";
import type { EntityChangesExperimentalClient } from "./src/api/resources/entityChangesExperimental/client/Client.js";
import type { ExpenseCategoriesClient } from "./src/api/resources/expenseCategories/client/Client.js";
import type { ExpenseReportClient } from "./src/api/resources/expenseReport/client/Client.js";
import type { ExpensesClient } from "./src/api/resources/expenses/client/Client.js";
import type { FilesClient } from "./src/api/resources/files/client/Client.js";
import type { HolidaysClient } from "./src/api/resources/holidays/client/Client.js";
import type { InvoiceItemsClient } from "./src/api/resources/invoiceItems/client/Client.js";
import type { InvoicePaymentsClient } from "./src/api/resources/invoicePayments/client/Client.js";
import type { InvoicesClient } from "./src/api/resources/invoices/client/Client.js";
import type { InvoiceSettingsClient } from "./src/api/resources/invoiceSettings/client/Client.js";
import type { MemberProfilesClient } from "./src/api/resources/memberProfiles/client/Client.js";
import type { ProjectsClient } from "./src/api/resources/projects/client/Client.js";
import type { ReportsClient } from "./src/api/resources/reports/client/Client.js";
import type { SchedulingClient } from "./src/api/resources/scheduling/client/Client.js";
import type { SchedulingDeprecatedClient } from "./src/api/resources/schedulingDeprecated/client/Client.js";
import type { SharedReportsClient } from "./src/api/resources/sharedReports/client/Client.js";
import type { TagsClient } from "./src/api/resources/tags/client/Client.js";
import type { TasksClient } from "./src/api/resources/tasks/client/Client.js";
import type { TemplateDeprecatedClient } from "./src/api/resources/templateDeprecated/client/Client.js";
import type { TimeEntriesClient } from "./src/api/resources/timeEntries/client/Client.js";
import type { TimeOffClient } from "./src/api/resources/timeOff/client/Client.js";
import type { TimeOffPoliciesClient } from "./src/api/resources/timeOffPolicies/client/Client.js";
import type { UserGroupsClient } from "./src/api/resources/userGroups/client/Client.js";
import type { UsersClient } from "./src/api/resources/users/client/Client.js";
import type { WebhooksClient } from "./src/api/resources/webhooks/client/Client.js";
import type { WorkspaceDeprecatedClient } from "./src/api/resources/workspaceDeprecated/client/Client.js";
import type { WorkspacesClient } from "./src/api/resources/workspaces/client/Client.js";
import type { ClockifyApi, ClockifyApiClient } from "./src/index.js";

type ScopedRequest<T> = T extends object
    ? Omit<T, "workspaceId"> & { workspaceId?: never }
    : T;
type CanOmitRequest<T> = undefined extends T ? true : Record<never, never> extends T ? true : false;
type ScopedMethod<T> = T extends (
    request: infer Request,
    ...rest: infer Rest
) => infer Result
    ? CanOmitRequest<ScopedRequest<Request>> extends true
        ? (request?: ScopedRequest<Request>, ...rest: Rest) => Result
        : (request: ScopedRequest<Request>, ...rest: Rest) => Result
    : T;
export type ScopedResource<T> = {
    [Key in keyof T]: ScopedMethod<T[Key]>;
};

const clientFlightTokens = new WeakMap<object, string>();
const FLIGHT_KEY_SEPARATOR = "\u0000";
let nextClientFlightToken = 0;
function clientFlightToken(client: object): string {
    let token = clientFlightTokens.get(client);
    if (token === undefined) {
        nextClientFlightToken += 1;
        token = String(nextClientFlightToken);
        clientFlightTokens.set(client, token);
    }
    return token;
}

function sameRoles(a: WorkspaceContext["roles"], b: WorkspaceContext["roles"]): boolean {
    return a === b || (Array.isArray(a) && Array.isArray(b) &&
        a.every(role => b.includes(role)) && b.every(role => a.includes(role)));
}

export class Workspace {
    public readonly workspaceId: string;

    private readonly client: ClockifyApiClient;
    private readonly resourceCache = new Map<string, unknown>();

    private context: WorkspaceContext = {};
    private credentialRole: WorkspaceRole | undefined;
    private credentialActor: WorkspaceContext["userId"];
    readonly work: WorkIntents;
    readonly planJournal: PlanJournal;

    constructor(client: ClockifyApiClient, workspaceId: string, private readonly transport: Pick<CapabilityContext, "tokenType" | "region"> = {}) {
        this.client = client;
        this.workspaceId = workspaceId;
        this.work = workIntents(this, client, (action) => this.writeContext(action));
        this.planJournal = journalFor(client);
    }

    private mergedContext(context: WorkspaceContext, refresh = false): WorkspaceContext {
        const { role: ownRole, roles: ownRoles, ...facts } = this.context;
        const reselected = context.role !== undefined || context.roles !== undefined;
        let merged = { ...(reselected ? facts : this.context), ...context };
        const newActor = this.context.userId !== undefined && merged.userId !== this.context.userId;
        const identified = this.credentialRole || ((ownRole ?? ownRoles) && (refresh || this.context.userId !== undefined));
        if (newActor || (identified && (merged.role !== ownRole || !sameRoles(merged.roles, ownRoles)))) {
            const { settings: _settings, userId: _actor, recordedSettings: _replay, entity, ...rest } = reselected ? facts : this.context;
            const {
                subject: _subject, managed: _managed, managedUser: _managedUser, projectMember: _membership,
                teamManagerCreation: _creation, managerBillableEdit: _billable, managerEntryVisibility: _visibility,
                ...target
            } = entity ?? {};
            merged = { ...rest, ...(entity && { entity: target }), ...context };
        }
        if (merged.recordedSettings && expandedSettings(merged.settings)) delete merged.recordedSettings;
        return merged;
    }

    /** Bind an explicit permission context without making a network request. */
    withContext(context: WorkspaceContext): Workspace {
        const bound = new Workspace(this.client, this.workspaceId, this.transport);
        bound.context = this.mergedContext(context);
        bound.credentialRole = this.credentialRole;
        bound.credentialActor = this.credentialActor ??
            (this.credentialRole && this.credentialRole === bound.context.role ? bound.context.userId : undefined);
        return bound;
    }

    private permissionContext(context: CapabilityContext): LookupContext {
        const merged = this.mergedContext(context);
        const { region, tokenType } = this.transport;
        if (region && merged.region && regionName(region) !== regionName(merged.region)) {
            return { ...merged, [transportConflict]: "region" };
        }
        if (tokenType && merged.tokenType && tokenType !== merged.tokenType) {
            return { ...merged, [transportConflict]: "tokenType" };
        }
        return { ...merged, ...this.transport };
    }

    /** Read only this workspace. The caller supplies the known role of the credential. */
    async withSettings(role: WorkspaceRole): Promise<Workspace> {
        if ((this.credentialRole && this.credentialRole !== role) ||
            (this.credentialActor !== undefined && this.credentialActor !== this.context.userId)) {
            throw new MutationPlanError("scope", "Use the intended caller's client to refresh settings.");
        }
        const workspace = await readCompleteRecord(this.workspaces.get());
        if (workspace.id !== this.workspaceId || !workspace.featureSubscriptionType || !workspace.workspaceSettings) {
            throw new Error("Workspace settings or plan could not be confirmed.");
        }
        const bound = new Workspace(this.client, this.workspaceId, this.transport);
        const merged = this.mergedContext({ role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings }, true);
        const { recordedSettings: _projection, historical: _historical, ...current } = merged;
        bound.context = current;
        bound.credentialRole = role;
        bound.credentialActor = this.credentialActor ?? current.userId;
        return bound;
    }

    /** Predict a single operation locally. Missing evidence returns unknown. */
    can(action: Action, context: CapabilityContext = {}): Capability {
        return canPerform(action, this.permissionContext(context));
    }

    /** Get all action predictions without making requests. */
    capabilities(context: CapabilityContext = {}): CapabilitySnapshot {
        return capabilitySnapshot(this.permissionContext(context));
    }

    private writeContext(action?: Action, namedReplay = false): WorkspaceContext {
        if ((this.credentialRole && (this.context.role !== this.credentialRole || this.context.roles !== undefined)) ||
            (this.credentialActor !== undefined && this.credentialActor !== this.context.userId)) {
            const reason = "The selected role or user differs from the caller bound by withSettings().";
            if (action) throw new IntentRefusedError(action, reason, "Use the intended caller's client and settings.");
            throw new MutationPlanError("scope", reason);
        }
        const conflict = this.permissionContext({})[transportConflict];
        const replay = this.context.historical &&
            (!namedReplay || this.context.settings !== undefined || this.context.entity !== undefined);
        if (conflict || replay) {
            const reason = conflict ? "The selected " + conflict + " conflicts with the bound client."
                : "A historical lookup cannot supply the current write context.";
            if (action) throw new IntentRefusedError(action, reason, "Use the client's current workspace settings.");
            throw new MutationPlanError("scope", reason);
        }
        return this.context;
    }

    /** Follow ordered changes from verified webhook refreshes and reconciliation. Starts on demand. */
    changes(options: ChangeFeedOptions = {}): ChangeFeed {
        return createChangeFeed(this, options);
    }

    /** Compute a serializable workspace diff. No mutations are sent. */
    async plan(changes: readonly WorkspaceChange[]): Promise<WorkspacePlan> {
        const snapshot = snapshotJson(changes, true);
        const { buildPlan } = await import("./internal/plan-engine.js");
        return buildPlan(this, this.client, this.writeContext(), snapshot);
    }

    /** Apply a reviewed plan serially, persisting each outcome before reporting progress. */
    async apply(plan: WorkspacePlan, options: ApplyOptions): Promise<ApplyResult> {
        const snapshot = snapshotJson(plan);
        const config = { ...options };
        const { applyPlan } = await import("./internal/plan-engine.js");
        return applyPlan(this, this.client, this.writeContext(), snapshot, config);
    }

    /** Compare a plan's desired state with its journal and with Clockify. Sends reads only. */
    async reconcile(plan: WorkspacePlan, options: { journal?: PlanJournal } = {}): Promise<ReconciliationReport> {
        const snapshot = snapshotJson(plan);
        const { reconcileWorkspacePlan } = await import("./internal/plan-engine.js");
        return reconcileWorkspacePlan(this, this.client, this.writeContext(), snapshot, options.journal);
    }

    get approvals(): ScopedResource<ApprovalsClient> {
        return this.scoped("approvals");
    }
    get auditLogReport(): ScopedResource<AuditLogReportClient> {
        return this.scoped("auditLogReport");
    }
    get balanceAssignment(): ScopedResource<BalanceAssignmentClient> {
        return this.scoped("balanceAssignment");
    }
    get balances(): ScopedResource<BalancesClient> {
        return this.scoped("balances");
    }
    get clients(): ScopedResource<ClientsClient> & NamedIntents<"client"> {
        return this.named<ClientsClient, "client">("client");
    }
    get customFields(): ScopedResource<CustomFieldsClient> {
        return this.scoped("customFields");
    }
    /**
     * @experimental
     * @beta Clockify's entity-changes API is experimental and may change or
     *   be withdrawn without a major-version bump on our side.
     */
    get entityChangesExperimental(): ScopedResource<EntityChangesExperimentalClient> {
        warnOnce(
            "Workspace.entityChangesExperimental",
            "`entityChangesExperimental` is experimental; the underlying Clockify API may change or be withdrawn without notice.",
        );
        return this.scoped("entityChangesExperimental");
    }
    get expenseCategories(): ScopedResource<ExpenseCategoriesClient> {
        return this.scoped("expenseCategories");
    }
    get expenseReport(): ScopedResource<ExpenseReportClient> {
        return this.scoped("expenseReport");
    }
    get expenses(): ScopedResource<ExpensesClient> {
        return this.scoped("expenses");
    }
    get files(): ScopedResource<FilesClient> {
        return this.scoped("files");
    }
    get holidays(): ScopedResource<HolidaysClient> {
        return this.scoped("holidays");
    }
    get invoiceItems(): ScopedResource<InvoiceItemsClient> {
        return this.scoped("invoiceItems");
    }
    get invoicePayments(): ScopedResource<InvoicePaymentsClient> {
        return this.scoped("invoicePayments");
    }
    get invoices(): ScopedResource<InvoicesClient> {
        return this.scoped("invoices");
    }
    get invoiceSettings(): ScopedResource<InvoiceSettingsClient> {
        return this.scoped("invoiceSettings");
    }
    get memberProfiles(): ScopedResource<MemberProfilesClient> {
        return this.scoped("memberProfiles");
    }
    get projects(): ScopedResource<ProjectsClient> & NamedIntents<"project"> {
        return this.named<ProjectsClient, "project">("project");
    }
    get reports(): ScopedResource<ReportsClient> {
        return this.scoped("reports");
    }
    get scheduling(): ScopedResource<SchedulingClient> {
        return this.scoped("scheduling");
    }
    /** @deprecated Clockify's legacy scheduling endpoint. */
    get schedulingDeprecated(): ScopedResource<SchedulingDeprecatedClient> {
        return this.scoped("schedulingDeprecated");
    }
    get sharedReports(): ScopedResource<SharedReportsClient> {
        return this.scoped("sharedReports");
    }
    get tags(): ScopedResource<TagsClient> & NamedIntents<"tag"> {
        return this.named<TagsClient, "tag">("tag");
    }
    get tasks(): ScopedResource<TasksClient> {
        return this.scoped("tasks");
    }
    get timeEntries(): ScopedResource<TimeEntriesClient> {
        return this.scoped("timeEntries");
    }
    /**
     * Time entries by period. `entries.inPeriod({ users, period })` yields every entry of those users that starts in
     * the period, in every time zone; see {@link entriesInPeriod}.
     */
    get entries(): {
        inPeriod(request: EntriesInPeriodRequest, options?: IterOptions): AsyncGenerator<ClockifyApi.TimeEntry, void, void>;
    } {
        return { inPeriod: (request, options) => entriesInPeriod(this.timeEntries, request, options) };
    }
    get timeOff(): ScopedResource<TimeOffClient> {
        return this.scoped("timeOff");
    }
    get timeOffPolicies(): ScopedResource<TimeOffPoliciesClient> {
        return this.scoped("timeOffPolicies");
    }
    /** @deprecated Clockify's legacy templates endpoint. */
    get templateDeprecated(): ScopedResource<TemplateDeprecatedClient> {
        return this.scoped("templateDeprecated");
    }
    get userGroups(): ScopedResource<UserGroupsClient> {
        return this.scoped("userGroups");
    }
    get users(): ScopedResource<UsersClient> {
        return this.scoped("users");
    }
    get webhooks(): ScopedResource<WebhooksClient> {
        return this.scoped("webhooks");
    }
    get workspaces(): ScopedResource<WorkspacesClient> {
        return this.scoped("workspaces");
    }
    /** @deprecated Clockify's legacy workspace endpoint. */
    get workspaceDeprecated(): ScopedResource<WorkspaceDeprecatedClient> {
        return this.scoped("workspaceDeprecated");
    }

    private flightKey(noun: string, name: string): string {
        return [
            clientFlightToken(this.client),
            this.workspaceId,
            noun,
            nameKey(name),
        ].join(FLIGHT_KEY_SEPARATOR);
    }

    private async collect<T>(source: AsyncIterable<T>): Promise<T[]> {
        const out: T[] = [];
        for await (const item of source) out.push(item);
        return out;
    }

    async ensureTag(name: string): Promise<EnsureResult<NamedRecord>> {
        this.writeContext("tags.create");
        const workspaceId = this.workspaceId;
        return ensureTagHelper<NamedRecord>({
            name,
            scopeKey: this.flightKey("tag", name),
            list: () => this.collect(this.iterTags()),
            create: async (n) => await this.client.tags.create({ workspaceId, name: n }),
        });
    }

    async ensureProject(name: string): Promise<EnsureResult<NamedRecord>> {
        this.writeContext("projects.create");
        const workspaceId = this.workspaceId;
        return ensureProjectHelper<NamedRecord>({
            name,
            scopeKey: this.flightKey("project", name),
            list: () => this.collect(this.iterProjects()),
            create: async (n) => await this.client.projects.create({ workspaceId, name: n }),
        });
    }

    async ensureClient(name: string): Promise<EnsureResult<NamedRecord>> {
        this.writeContext("clients.create");
        const workspaceId = this.workspaceId;
        return ensureClientHelper<NamedRecord>({
            name,
            scopeKey: this.flightKey("client", name),
            list: () => this.collect(this.iterClients()),
            create: async (n) => await this.client.clients.create({ workspaceId, body: { name: n } }),
        });
    }

    iterProjects(
        request: Omit<ClockifyApi.ListProjectsRequest, "workspaceId" | "page" | "page-size"> = {},
        options?: IterOptions,
    ): AsyncGenerator<ClockifyApi.Project, void, void> {
        const list = this.client.projects.list.bind(this.client.projects);
        return iterAll(list, { ...request, workspaceId: this.workspaceId }, options);
    }

    iterTags(
        request: Omit<ClockifyApi.ListTagsRequest, "workspaceId" | "page" | "page-size"> = {},
        options?: IterOptions,
    ): AsyncGenerator<ClockifyApi.Tag, void, void> {
        const list = this.client.tags.list.bind(this.client.tags);
        return iterAll(list, { ...request, workspaceId: this.workspaceId }, options);
    }

    iterClients(
        request: Omit<ClockifyApi.ListClientsRequest, "workspaceId" | "page" | "page-size"> = {},
        options?: IterOptions,
    ): AsyncGenerator<ClockifyApi.Client, void, void> {
        const list = this.client.clients.list.bind(this.client.clients);
        return iterAll(list, { ...request, workspaceId: this.workspaceId }, options);
    }

    private named<T extends object, K extends "client" | "tag" | "project">(noun: K): ScopedResource<T> & NamedIntents<K> {
        const key = "intent:" + noun;
        if (!this.resourceCache.has(key)) {
            const resource = this.scoped<T>(noun + "s");
            const ensure = async (name: string) =>
                ensureNamed(this, noun, name, this.flightKey(key, name), this.writeContext(`${noun}s.create`, noun !== "project").entity);
            this.resourceCache.set(key, new Proxy(resource, {
                get: (target, prop, receiver) => prop === "ensure" ? ensure : Reflect.get(target, prop, receiver),
            }));
        }
        return this.resourceCache.get(key) as ScopedResource<T> & NamedIntents<K>;
    }

    private scoped<T extends object>(name: string): ScopedResource<T> {
        const cached = this.resourceCache.get(name);
        if (cached != null) return cached as ScopedResource<T>;

        const target = (this.client as unknown as Record<string, unknown>)[name];
        if (target == null || typeof target !== "object") {
            return target as ScopedResource<T>;
        }

        const wrapped = wrapResource(target, this.workspaceId);
        this.resourceCache.set(name, wrapped);
        return wrapped as ScopedResource<T>;
    }
}

export function wrapResource<T extends object>(resource: T, workspaceId: string): ScopedResource<T> {
    return new Proxy(resource, {
        get(target, prop, receiver) {
            const value = Reflect.get(target, prop, receiver);
            if (typeof value !== "function") return value;
            return function (this: unknown, ...args: unknown[]) {
                const first = args[0];
                if (first == null) {
                    args[0] = { workspaceId };
                } else if (typeof first === "object" && !Array.isArray(first)) {
                    args[0] = { ...(first as Record<string, unknown>), workspaceId };
                }
                return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
        },
    }) as ScopedResource<T>;
}
