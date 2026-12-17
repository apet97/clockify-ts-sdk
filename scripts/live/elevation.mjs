import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseEnv } from "node:util";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";
import { createRequestPacer } from "@apet97/clockify115-sdk/rate-limit";

import { createRecorder, projectEvidence } from "../../testkit/cassettes.mjs";
import { workspaceProjection } from "./capability-workspace.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { dottedReceiptId } from "./elevation-receipt-bytes.mjs";

import { acquireLiveLock, releaseLiveLock, scopedRequestBody, validateLiveEnvironment, workspaceOnlyFetch } from "./orchestrator.mjs";

const SETTLE_MS = Object.freeze({
    measureTotals: 15_000,
    holdoutProject: 1_500,
    project: 650,
    fixtureTag: 2_500,
    tag: 1_000,
    fixtureClient: 3_000,
    duplicate: 4_000,
    holdoutEditableEntry: 3_500,
    holdoutFieldEntry: 2_500,
    holdoutEntry: 1_700,
    endedEntry: 450,
    holdoutTimer: 1_500,
    timer: 1_100,
    timerStop: 2_000,
    entryUpdate: 750,
    policy: 1_800,
    templateCreate: 1_000,
    templateUpdate: 2_000,
    duplicateCleanup: 3_500,
    measureCleanup: 2_500,
    invoiceDelete: 1_500,
    projectCleanup: 1_500,
    listedWrite: 800,
    fieldCleanup: 1_800,
    profileWrite: 800,
    heldArchive: 2_500,
    archive: 1_000,
});

const pin = "106e5ef4c478066a6d7b59caf41a3649f17cfe1b4f3ac0ddc51b3d51471dbe51";
const evidence = new URL("../../spec/evidence/", import.meta.url);
const roles = {
    owner: "CLOCKIFY_API_KEY",
    team_manager: "TEAM_MANAGER_CLOCKIFY_API_KEY",
    project_manager: "PROJECT_MANAGER_CLOCKIFY_API_KEY",
    member: "REGULAR_MEMBER_CLOCKIFY_API_KEY",
};
const temporaryRoles = {
    admin: "ADMIN_CLOCKIFY_API_KEY",
    "team_manager+project_manager": "COMBINED_CLOCKIFY_API_KEY",
};
const keyNames = { ...roles, ...temporaryRoles };
export const standardRoles = Object.freeze(Object.keys(roles));
export const allRoles = Object.freeze(Object.keys(keyNames));
export const roleNames = [...standardRoles];

export async function withProbeRoles(selected, execute) {
    if (!Array.isArray(selected) || selected[0] !== "owner" || new Set(selected).size !== selected.length ||
        selected.some((role) => !standardRoles.includes(role))) throw new Error("invalid_probe_roles");
    const previous = [...roleNames];
    roleNames.splice(0, roleNames.length, ...selected);
    try {
        return await execute();
    } finally {
        roleNames.splice(0, roleNames.length, ...previous);
    }
}

export function verifyActorRole(users, userId, role) {
    const matches = Array.isArray(users) ? users.filter((user) => user?.id === userId) : [];
    const assigned = matches[0]?.roles;
    if (!/^[a-f0-9]{24}$/.test(userId) || matches.length !== 1 || !Array.isArray(assigned)) {
        throw new Error("incorrect_role_assignment");
    }
    const held = assigned.map((item) => item?.role);
    const only = (...expected) => held.length === expected.length && expected.every((name) => held.includes(name));
    const confirmed = {
        owner: () => only("WORKSPACE_OWN") || only("WORKSPACE_OWN", "WORKSPACE_ADMIN"),
        admin: () => only("WORKSPACE_ADMIN"),
        team_manager: () => only("TEAM_MANAGER"),
        project_manager: () => only("PROJECT_MANAGER"),
        member: () => only(),
        "team_manager+project_manager": () => only("TEAM_MANAGER", "PROJECT_MANAGER"),
    };
    if (!Object.hasOwn(confirmed, role) || !confirmed[role]()) throw new Error("incorrect_role_assignment");
    return matches[0];
}

export function createHookBaseline(workspaceId) {
    let baseline;
    const facts = ({ name, url, webhookEvent, triggerSourceType, triggerSource, enabled, userId }) =>
        ({ name, url, webhookEvent, triggerSourceType, triggerSource, enabled, userId });
    function establish(hooks) {
        if (hooks.some((hook) => hook.name?.startsWith("zz-sdk-test-"))) throw new Error("test_webhook_left_behind");
        if (hooks.some((hook) => ["NEW_TAG", "TAG_DELETED"].includes(hook.webhookEvent))) throw new Error("other_tag_listener");
        baseline = new Map(hooks.map((hook) => [hook.id, facts(hook)]));
    }
    return {
        events: () => [...baseline?.values() ?? []].map((hook) => hook.webhookEvent),
        guard({ op, url }) {
            if (!op.name.startsWith("webhooks.") || ["webhooks.list", "webhooks.listForAddon"].includes(op.name)) return;
            if (!baseline) throw new Error("unconfirmed_webhook_baseline");
            if (url.pathname.split("/").some((part) => baseline.has(part))) throw new Error("baseline_webhook_request");
        },
        present({ op, role, data }) {
            if (!["webhooks.list", "webhooks.listForAddon"].includes(op.name)) return undefined;
            const hooks = checkedHookInventory(data, workspaceId);
            if (op.name === "webhooks.list" && role === "owner") {
                if (!baseline) establish(hooks);
                for (const [id, expected] of baseline) {
                    const current = hooks.find((hook) => hook.id === id);
                    if (!current || !isDeepStrictEqual(facts(current), expected)) throw new Error("webhook_baseline_changed");
                }
            }
            if (!baseline) return undefined;
            const added = hooks.filter((hook) => !baseline.has(hook.id));
            return { ...data, webhooks: added, workspaceWebhookCount: added.length };
        },
    };
}

export function orderedSettings(settings) {
    for (const list of [settings?.adminOnlyPages, settings?.approvalSettings?.approvalRoles,
        settings?.expenseApprovalSettings?.approvalRoles, settings?.workingDays]) {
        if (Array.isArray(list) && list.every((item) => typeof item === "string")) list.sort();
    }
    return settings;
}

export function confirmSettings({ workspace, project = (value) => value }, after) {
    const profile = (raw) => orderedSettings(structuredClone(project(raw)));
    if (!workspace?.workspaceSettings || !after?.workspaceSettings || workspace.id !== after.id ||
        workspace.featureSubscriptionType !== after.featureSubscriptionType ||
        !isDeepStrictEqual(profile(workspace.workspaceSettings), profile(after.workspaceSettings))) {
        throw new Error("settings_changed");
    }
}

export function selectKeys(env, ambient, activeRoles) {
    if (!Array.isArray(activeRoles) || !activeRoles.includes("owner") || new Set(activeRoles).size !== activeRoles.length ||
        activeRoles.some((role) => !allRoles.includes(role))) throw new Error("invalid_active_roles");
    const configured = (role) => [
        Object.hasOwn(temporaryRoles, role) ? ambient[keyNames[role]]?.trim() : undefined, env[keyNames[role]]?.trim(),
    ].filter(Boolean);
    const keys = Object.fromEntries(activeRoles.map((role) => [role, configured(role)[0]]));
    if (!Object.values(keys).every(Boolean) || new Set(Object.values(keys)).size !== activeRoles.length) {
        throw new Error("missing_or_duplicate_role_key");
    }
    return { keys, secrets: [...new Set(allRoles.flatMap(configured))] };
}

function config(activeRoles) {
    const env = parseEnv(readFileSync(new URL("../../.env.local", import.meta.url), "utf8"));
    const { workspaceId } = validateLiveEnvironment(env);
    const rolePin = JSON.parse(readFileSync(new URL("role-test-workspace-fingerprint.json", evidence), "utf8"));
    if (env.CLOCKIFY_LIVE_SANDBOX_ACK !== "1" || rolePin.algorithm !== "sha256" ||
        rolePin.workspaceIdSha256 !== pin || createHash("sha256").update(workspaceId).digest("hex") !== pin) {
        throw new Error("invalid_elevation_target");
    }
    return { workspaceId, ...selectKeys(env, process.env, activeRoles) };
}

export { projectEvidence };

export function elevationRoute(request, projectPath) {
    const url = new URL(request.url);
    for (const op of operations().values()) {
        if (op.method !== request.method || !op.path.startsWith("/workspaces/{workspaceId}")) continue;
        const route = url.origin + url.pathname;
        if (!route.startsWith(op.server + "/")) continue;
        const path = route.slice(op.server.length);
        const item = op.operationId === "deleteInvoiceItem";
        const payment = op.name === "invoicePayments.delete";
        const receipt = op.name === "expenses.downloadReceipt" && dottedReceiptId(path.split("/").at(-1));
        const typed = op.name === "approvals.submitWithType" || op.name === "approvals.submitForUserWithType";
        const pattern = op.path.replace(/\{[^}]+\}/g, (key) =>
            typed && key === "{approvalRequestId}" ? "(?:TIMESHEET|EXPENSE)" :
            typed && key === "{type}" ? "(?:TIMESHEET|EXPENSE|TIMESHEET_AND_EXPENSE)" :
            payment && key === "{paymentId}" ? "[a-zA-Z0-9]{24}" :
            item && key === "{order}" ? "[1-9][0-9]{0,9}" :
                receipt && key === "{fileId}" ? "[a-zA-Z0-9_.-]{39}" : "[a-f0-9]{24}");
        if (!new RegExp("^" + pattern + "$").test(path)) continue;
        if (payment) {
            const ref = path.slice(path.lastIndexOf("/") + 1);
            const known = /^[a-f0-9]{24}$/.test(ref) ? ref : createHash("sha256").update(ref).digest("hex").slice(0, 24);
            return { op, url, path: projectPath(path.slice(0, -ref.length) + known) };
        }
        if (!item && !typed) return { op, url, path: projectPath(path) };
        const slash = path.lastIndexOf("/");
        if (typed) return { op, url, path: projectPath(path.slice(0, slash)) + path.slice(slash) };
        const order = Number(path.slice(slash + 1));
        if (order > 2147483647) throw new Error("invalid_item_order");
        return { op, url, path: projectPath(path.slice(0, slash)) + "/" + order };
    }
    throw new Error("unrecognized_operation");
}

const sweepFeatures = ["capabilities", "capabilities-validation", "capabilities-spot-check"];

export function interruptedFeature({ feature, rows }, label, error) {
    if (["testkit-timing", "testkit-totals", "testkit-task-defaults"].includes(feature)) return feature + "-incomplete";
    if (feature === "capabilities-validation") {
        if (["prediction_mismatch", "audit_prediction_mismatch"].includes(error?.message)) return feature + "-mismatch";
        if (label.startsWith("audit-holdout-")) {
            const [owner, control, audit] = rows;
            const complete = error?.message === "live_run_stopped" && rows.length === 3 &&
                owner.case === "workspace" && owner.role === "owner" && owner.status === 200 && owner.plan === "TRIAL" &&
                owner.operationId === "getWorkspaceInfo" && control.operationId === owner.operationId &&
                control.case === "audit-credential-control" && control.status === 200 && control.role === audit.role &&
                control.plan === "TRIAL" && control.plan === audit.plan && control.settings === audit.settings &&
                standardRoles.includes(audit.role) && label.endsWith("-" + audit.role.replace("_", "-")) &&
                audit.case === "probe" && audit.operationId === "searchAuditLogs" && audit.status === 401 &&
                audit.observed === "plan-feature-unavailable";
            return complete ? feature : feature + "-incomplete";
        }
    }
    return sweepFeatures.includes(feature) && label.startsWith("sweep-") ? feature + "-incomplete" : feature;
}

export function seatActor({ roles: activeRoles, actor, seat = "member" }) {
    if (actor === undefined && seat === "member") return { actual: (role) => role, clientNames: activeRoles };
    const seats = {
        member: Object.hasOwn(temporaryRoles, actor ?? "") ? ["owner", actor] : undefined,
        team_manager: actor === "team_manager+project_manager" ? ["owner", actor, "project_manager", "member"] : undefined,
    };
    if (!Object.hasOwn(seats, seat) || !seats[seat] || !isDeepStrictEqual(activeRoles, seats[seat])) throw new Error("invalid_single_actor");
    return { actual: (role) => role === seat ? actor : role, clientNames: seat === "member" ? ["owner", "member"] : [...standardRoles] };
}

export async function runElevation(feature, label, execute, { beforeRequest, explicitManagers = false, expanded = false,
    roles: activeRoles = standardRoles, actor, seat, allowNonTagWebhooks = false, present } = {}) {
    if (!/^[a-z0-9-]+$/.test(feature) || !/^[a-z0-9-]+$/.test(label)) throw new Error("invalid_run_name");
    const { actual, clientNames } = seatActor({ roles: activeRoles, actor, seat });
    const { workspaceId, keys, secrets } = config(activeRoles);
    const hooks = allowNonTagWebhooks ? createHookBaseline(workspaceId) : undefined;
    const sweep = sweepFeatures.includes(feature) && label.startsWith("sweep-");
    if (explicitManagers && (!sweep || feature !== "capabilities-validation")) throw new Error("expected_held_out_capture");
    const { clean, path, query: projectQuery } = projectEvidence(workspaceId, {
        reports: sweep || feature === "reports" || feature === "domain" || label === "access" || label === "access-public-entry",
    });
    const full = expanded || sweep;
    const project = (value) => full && value && typeof value === "object" && Object.hasOwn(value, "forceProjects")
        ? orderedSettings(workspaceProjection(value, clean)) : clean(value);
    const forms = ["capabilities", "capabilities-validation"].includes(feature) &&
        (label === "receipt" ? "receipt" : label === "finance");
    const recordings = new Map();
    const clock = new Date();
    const stamp = clock.toISOString().replace(/\D/g, "");
    const run = { schemaVersion: 1, workspaceIdSha256: pin, feature, recordedAt: clock.toISOString(), settings: {}, rows: [] };
    const dir = new URL("cassettes/elevation/", evidence);
    const file = new URL(feature + "-" + label + "-" + stamp + ".json", dir);
    mkdirSync(dir, { recursive: true });
    const timing = (feature === "testkit-timing" || feature === "testkit-totals") && label === "read-after-write";
    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    let sentMs;
    const pacer = createRequestPacer({
        requestsPerSecond: sweep || timing ? 6 : 1,
        ...(timing && { onWait() { sentMs = elapsed(); } }),
    });
    let settings = "unknown";
    let plan = "unknown";
    let observation = { case: "workspace" };
    let halted = false;
    const transport = (role, allowExpenseForms) => workspaceOnlyFetch(workspaceId, async (request) => {
        if (halted) throw new Error("live_run_stopped");
        const { op, url, path: route } = elevationRoute(request, path);
        if (request.headers.get("x-api-key") !== keys[actual(role)]) throw new Error("incorrect_role");
        const query = projectQuery(url.searchParams);
        const dataSent = await scopedRequestBody(request, workspaceId, allowExpenseForms);
        hooks?.guard({ op, url });
        await beforeRequest?.({ role, op, url: new URL(url), dataSent: structuredClone(dataSent) });
        const body = dataSent === undefined ? undefined : clean(dataSent);
        if (allowExpenseForms && ["createExpense", "updateExpense"].includes(op.operationId)) {
            body.categoryId = clean(dataSent.categoryId);
            body.date = clean(dataSent.date);
            if (allowExpenseForms === "receipt" && dataSent.file === "zz-sdk-test.png") body.file = dataSent.file;
            if (dataSent.changeFields === "NOTES") body.changeFields = "NOTES";
        }
        if (allowExpenseForms && op.operationId === "addInvoiceItem" && dataSent.unitPrice === 0 && dataSent.quantity === 100) {
            body.unitPrice = 0;
            body.quantity = 100;
        }
        const row = {
            operationId: op.operationId, role, plan, settings, method: op.method, path: op.path,
            request: { path: route, query, ...(body === undefined ? {} : { body }) },
            status: null, response: null, ...observation, region: "global", tokenType: "apiKey",
        };
        if (sweep && row.entity?.subject === "other" && actual(role).endsWith("_manager") &&
            (explicitManagers || run.settings[settings]?.onlyAdminsSeeAllTimeEntries === true) &&
            row.entity.managerEntryVisibility === undefined) {
            row.entity = { ...row.entity, managerEntryVisibility: "all" };
        }
        if (actual(role) !== role && actual(role).endsWith("_manager") && op.name === "timeEntries.update" && row.entity &&
            run.settings[settings]?.onlyAdminsCanChangeBillableStatus === true && row.entity.managerBillableEdit === undefined) {
            row.entity = { ...row.entity, managerBillableEdit: true };
        }
        run.rows.push(row);
        if (feature === "testkit" && settings !== "unknown" && !recordings.has(role)) {
            recordings.set(role, createRecorder({
                workspaceId, role, plan, feature, fetch: (scoped) => pacer.fetch(scoped),
            }));
        }
        if (sweep && feature === "capabilities-validation" && op.name === "projects.get" &&
            observation.case === "measure-total-confirm") await wait(SETTLE_MS.measureTotals);
        const response = await (recordings.get(role) ?? pacer).fetch(request);
        row.status = response.status;
        const lastPage = response.headers.get("Last-Page")?.trim().toLowerCase();
        if (lastPage === "true" || lastPage === "false") row.lastPage = lastPage === "true";
        const download = response.ok && ["expenses.downloadReceipt", "invoices.export"].includes(op.name);
        const data = download ? null : await response.clone().json().catch(() => null);
        if (timing) row.observed = { sentMs, receivedMs: elapsed() };
        if (response.ok && op.name === "workspaces.get" && role === "owner") {
            if (data?.id !== workspaceId) throw new Error("unexpected_workspace");
            row.plan = plan = data.featureSubscriptionType ?? "unknown";
            const profile = project(data.workspaceSettings ?? {});
            row.settings = settings = "profile-" + createHash("sha256").update(JSON.stringify(profile)).digest("hex").slice(0, 12);
            run.settings[settings] = profile;
        }
        if (response.ok) {
            row.response = clean(data);
            if (full && op.name === "workspaces.get" && data?.workspaceSettings) {
                row.response.workspaceSettings = project(data.workspaceSettings);
            }
        }
        else if (typeof data?.code === "number") row.response = { code: row.code = data.code };
        if ([401, 402, 429].includes(response.status)) halted = true;
        console.info(actual(role), op.name, row.status, row.code ?? "");
        if (sweep && response.status === 201) {
            if (op.name === "projects.create") await wait(feature === "capabilities-validation" ? SETTLE_MS.holdoutProject : SETTLE_MS.project);
            if (op.name === "tags.create") await wait(observation.case === "entity-fixture" ? SETTLE_MS.fixtureTag : SETTLE_MS.tag);
            if (op.name === "clients.create" && observation.case === "entity-fixture") await wait(SETTLE_MS.fixtureClient);
            if (feature === "capabilities-validation" && op.name === "timeEntries.duplicate" &&
                observation.case === "duplicate-attempt" && observation.entity?.project) await wait(SETTLE_MS.duplicate);
            if (op.name === "timeEntries.create" || op.name === "timeEntries.createForUser") {
                const holdout = feature === "capabilities-validation";
                const editable = observation.case === "entry-setup" || observation.case === "duplicate-source" ||
                    (observation.case === "entry-attempt" && observation.entity?.mode === "manual");
                if (holdout && dataSent?.end) await wait(editable ? SETTLE_MS.holdoutEditableEntry : observation.case === "field-attempt" ? SETTLE_MS.holdoutFieldEntry : SETTLE_MS.holdoutEntry);
                else await wait(dataSent?.end ? SETTLE_MS.endedEntry : (holdout ? SETTLE_MS.holdoutTimer : SETTLE_MS.timer));
            }
        }
        if (sweep && op.name === "timeEntries.updateForUser" && response.status === 200) {
            await wait(observation.case === "entry-field-stop-attempt" ? SETTLE_MS.timerStop : SETTLE_MS.entryUpdate);
        }
        if (sweep && feature === "capabilities-validation" && op.name === "timeOffPolicies.create" &&
            response.status === 201) await wait(SETTLE_MS.policy);
        if (sweep && op.name === "templateDeprecated.createMany" && response.ok) await wait(SETTLE_MS.templateCreate);
        if (sweep && feature === "capabilities-validation" && op.name === "templateDeprecated.update" &&
            response.status === 200) await wait(SETTLE_MS.templateUpdate);
        if (sweep && feature === "capabilities-validation" && op.name === "timeEntries.delete" &&
            response.status === 204 && observation.case === "duplicate-cleanup") await wait(SETTLE_MS.duplicateCleanup);
        if (sweep && feature === "capabilities-validation" && op.name === "timeEntries.delete" &&
            response.status === 204 && observation.case === "measure-cleanup") await wait(SETTLE_MS.measureCleanup);
        if (sweep && op.name === "invoices.delete" && response.ok) await wait(SETTLE_MS.invoiceDelete);
        if (sweep && op.name === "projects.delete" && response.ok &&
            ["duplicate-project-cleanup", "entry-field-project-cleanup"].includes(observation.case)) await wait(SETTLE_MS.projectCleanup);
        if (sweep && response.ok && ["sharedReports.create", "sharedReports.update", "sharedReports.delete",
            "userGroups.create", "userGroups.update", "userGroups.delete",
            "holidays.create", "holidays.update", "holidays.delete"]
            .includes(op.name)) await wait(SETTLE_MS.listedWrite);
        if (sweep && op.name === "customFields.deleteForWorkspace" && response.status === 204 &&
            observation.case === "cleanup-field") await wait(SETTLE_MS.fieldCleanup);
        if (sweep && response.ok && ["users.updateUserCustomFieldValue", "memberProfiles.update"].includes(op.name)) {
            await wait(SETTLE_MS.profileWrite);
        }
        if (sweep && ["projects.update", "clients.update", "expenseCategories.archive"].includes(op.name) &&
            dataSent?.archived === true && response.ok) {
            const heldProject = feature === "capabilities-validation" && op.name === "projects.update" &&
                ["core-cleanup", "entity-fixture", "entity-cleanup"].includes(observation.case);
            await wait(heldProject || observation.case === "entry-field-project-cleanup" ? SETTLE_MS.heldArchive : SETTLE_MS.archive);
        }
        if (!response.ok || (!hooks && !present)) return response;
        const shown = hooks?.present({ op, role, data }) ?? present?.({ op, role, data });
        if (shown === undefined) return response;
        return Response.json(shown, { status: response.status, headers: lastPage ? { "Last-Page": lastPage } : {} });
    }, { allowExpenseForms });
    const capture = (role) => (input, init) => {
        const mode = sweep ? (observation.case.startsWith("receipt-") ? "receipt" : true) : forms;
        return transport(role, mode)(input, init);
    };
    const clients = Object.fromEntries(clientNames.map((role) => [role, createClockifyClient({
        apiKey: keys[actual(role)], fetch: capture(role), timeoutInSeconds: 30, retryPolicy: false, maxRetries: 0,
    })]));
    const lock = acquireLiveLock();
    try {
        const workspace = await clients.owner.workspaces.get({ workspaceId });
        if (plan !== "TRIAL") throw new Error("trial_not_confirmed");
        await execute({
            clients, workspaceId, workspace, prefix: "zz-sdk-test-" + stamp + "-", project,
            mark(name, extra = {}) { observation = { case: name, ...extra }; },
            recording: (role) => recordings.get(role)?.cassette(),
            calls: () => run.rows.length,
            last: () => run.rows.at(-1),
            ...(hooks && { baselineEvents: hooks.events }),
            ...(sweep && { observations: () => structuredClone(run) }),
        });
        if (halted) throw new Error("live_run_stopped");
    } catch (error) {
        run.feature = interruptedFeature(run, label, error);
        throw error;
    } finally {
        try {
            if (run.rows.some((r) => r.settings === "unknown")) run.settings.unknown = {};
            for (const row of run.rows) row.role = actual(row.role);
            const serialized = sweep
                ? JSON.stringify({ ...run, rows: undefined }).slice(0, -1) + ',"rows":[\n' +
                    run.rows.map((row) => JSON.stringify(row)).join(",\n") + "\n]}\n"
                : JSON.stringify(run, null, 2) + "\n";
            if ([workspaceId, ...secrets].some((s) => serialized.includes(s))) throw new Error("unsafe_evidence");
            if (run.rows.length) writeFileSync(file, serialized, { flag: "wx" });
            console.info("Recorded", run.rows.length, "calls in", file.pathname.split("/").at(-1));
        } finally {
            releaseLiveLock(lock);
        }
    }
}

export function failRun(error) {
    const reason = /^[a-z_]+$/.test(error?.message) ? error.message : "probe_failed";
    console.error(reason, error?.statusCode ?? "", error?.cause?.code ?? "");
    process.exitCode = 1;
}
