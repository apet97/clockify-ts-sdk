import { canPerform, capabilitySnapshot, type Action, type Capability, type CapabilityContext, type CapabilitySnapshot, type WorkspaceRole } from "./capabilities.js";
import { ensureClient as ensureClientHelper, ensureProject as ensureProjectHelper, ensureTag as ensureTagHelper, type EnsureResult, type NamedRecord } from "./ensure.js";
import type { NamedIntents, WorkIntents, WorkspaceContext } from "./intents.js";
import { ensureNamed } from "./internal/intent-ensure.js";
import { nameKey } from "./internal/name-key.js";
import { snapshotJson } from "./internal/plan-digest.js";
import { journalFor, type PlanJournal } from "./internal/plan-journal.js";
import { warnOnce } from "./internal/warn-once.js";
import { workIntents } from "./internal/work-intents.js";
import { iterAll, type IterOptions } from "./iter.js";
import type { ApplyOptions, ApplyResult, WorkspaceChange, WorkspacePlan } from "./plan.js";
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

export class Workspace {
    public readonly workspaceId: string;

    private readonly client: ClockifyApiClient;
    private readonly resourceCache = new Map<string, unknown>();

    private context: WorkspaceContext = {};
    readonly work: WorkIntents;
    readonly planJournal: PlanJournal;

    constructor(client: ClockifyApiClient, workspaceId: string, private readonly transport: Pick<CapabilityContext, "tokenType" | "region"> = {}) {
        this.client = client;
        this.workspaceId = workspaceId;
        this.work = workIntents(this, client, () => this.context);
        this.planJournal = journalFor(client);
    }

    /** Bind an explicit permission context without making a network request. */
    withContext(context: WorkspaceContext): Workspace {
        const bound = new Workspace(this.client, this.workspaceId, this.transport);
        bound.context = { ...this.context, ...context };
        return bound;
    }

    private permissionContext(context: CapabilityContext): CapabilityContext {
        const merged = { ...this.context, ...context };
        for (const key of ["region", "tokenType"] as const) {
            if (this.transport[key] && merged[key] && this.transport[key] !== merged[key]) return {};
        }
        return { ...merged, ...this.transport };
    }

    /** Read only this workspace. The caller supplies the known role of the credential. */
    async withSettings(role: WorkspaceRole): Promise<Workspace> {
        const workspace = await this.workspaces.get();
        if (workspace.id !== this.workspaceId || !workspace.featureSubscriptionType || !workspace.workspaceSettings) {
            throw new Error("Workspace settings or plan could not be confirmed.");
        }
        return this.withContext({ role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings });
    }

    /** Predict a single operation locally. Missing evidence returns unknown. */
    can(action: Action, context: CapabilityContext = {}): Capability {
        return canPerform(action, this.permissionContext(context));
    }

    /** Get all action predictions without making requests. */
    capabilities(context: CapabilityContext = {}): CapabilitySnapshot {
        return capabilitySnapshot(this.permissionContext(context));
    }

    /** Compute a serializable workspace diff. No mutations are sent. */
    async plan(changes: readonly WorkspaceChange[]): Promise<WorkspacePlan> {
        const snapshot = snapshotJson(changes);
        const { buildPlan } = await import("./internal/plan-engine.js");
        return buildPlan(this, this.client, this.context, snapshot);
    }

    /** Apply a reviewed plan serially, persisting each outcome before reporting progress. */
    async apply(plan: WorkspacePlan, options: ApplyOptions): Promise<ApplyResult> {
        const snapshot = snapshotJson(plan);
        const config = { ...options };
        const { applyPlan } = await import("./internal/plan-engine.js");
        return applyPlan(this, this.client, this.context, snapshot, config);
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

    ensureTag(name: string): Promise<EnsureResult<NamedRecord>> {
        const workspaceId = this.workspaceId;
        return ensureTagHelper<NamedRecord>({
            name,
            scopeKey: this.flightKey("tag", name),
            list: () => this.collect(this.iterTags()),
            create: async (n) => await this.client.tags.create({ workspaceId, name: n }),
        });
    }

    ensureProject(name: string): Promise<EnsureResult<NamedRecord>> {
        const workspaceId = this.workspaceId;
        return ensureProjectHelper<NamedRecord>({
            name,
            scopeKey: this.flightKey("project", name),
            list: () => this.collect(this.iterProjects()),
            create: async (n) => await this.client.projects.create({ workspaceId, name: n }),
        });
    }

    ensureClient(name: string): Promise<EnsureResult<NamedRecord>> {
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
            const ensure = (name: string) => ensureNamed(this, noun, name, this.flightKey(key, name));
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
