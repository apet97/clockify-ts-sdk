// The elevation lane deliberately has no account-wide discovery step, arbitrary hosts,
// ambient credentials, automatic retries or raw request/response logging.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseEnv } from "node:util";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";
import { createRequestPacer } from "@apet97/clockify115-sdk/rate-limit";

import { createRecorder, projectEvidence } from "../../testkit/cassettes.mjs";
import { workspaceProjection } from "./capability-workspace.mjs";
import { dottedReceiptId } from "./elevation-receipt-bytes.mjs";

import { acquireLiveLock, releaseLiveLock, scopedRequestBody, validateLiveEnvironment, workspaceOnlyFetch } from "./orchestrator.mjs";

const pin = "106e5ef4c478066a6d7b59caf41a3649f17cfe1b4f3ac0ddc51b3d51471dbe51";
const evidence = new URL("../../spec/evidence/", import.meta.url);
const roles = {
    owner: "CLOCKIFY_API_KEY",
    team_manager: "TEAM_MANAGER_CLOCKIFY_API_KEY",
    project_manager: "PROJECT_MANAGER_CLOCKIFY_API_KEY",
    member: "REGULAR_MEMBER_CLOCKIFY_API_KEY",
};
export const roleNames = Object.keys(roles);

// Compare the same public switches the compiler consumes. Clockify can return
// administrative pages and approval roles in a different order on each read.
function orderedSettings(settings) {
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

function config() {
    const env = parseEnv(readFileSync(new URL("../../.env.local", import.meta.url), "utf8"));
    const { workspaceId } = validateLiveEnvironment(env);
    const rolePin = JSON.parse(readFileSync(new URL("role-test-workspace-fingerprint.json", evidence), "utf8"));
    if (env.CLOCKIFY_LIVE_SANDBOX_ACK !== "1" || rolePin.algorithm !== "sha256" ||
        rolePin.workspaceIdSha256 !== pin || createHash("sha256").update(workspaceId).digest("hex") !== pin) {
        throw new Error("invalid_elevation_target");
    }
    const keys = Object.fromEntries(Object.entries(roles).map(([role, name]) => [role, env[name]?.trim()]));
    if (!Object.values(keys).every(Boolean) || new Set(Object.values(keys)).size !== roleNames.length) {
        throw new Error("missing_or_duplicate_role_key");
    }
    return { workspaceId, keys };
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
        const receipt = op.name === "expenses.downloadReceipt" && dottedReceiptId(path.split("/").at(-1));
        const pattern = op.path.replace(/\{[^}]+\}/g, (key) =>
            item && key === "{order}" ? "[1-9][0-9]{0,9}" :
                receipt && key === "{fileId}" ? "[a-zA-Z0-9_.-]{39}" : "[a-f0-9]{24}");
        if (!new RegExp("^" + pattern + "$").test(path)) continue;
        if (!item) return { op, url, path: projectPath(path) };
        // Only InvoiceItem.Order is numeric. Keep the projector strict for every other path.
        const slash = path.lastIndexOf("/");
        const order = Number(path.slice(slash + 1));
        if (order > 2147483647) throw new Error("invalid_item_order");
        return { op, url, path: projectPath(path.slice(0, slash)) + "/" + order };
    }
    throw new Error("unrecognized_operation");
}

// The audit host's expected 401 stops the transport by design. Only a
// confirmed terminal denial may be retained as a completed validation run.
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
                roleNames.includes(audit.role) && label.endsWith("-" + audit.role.replace("_", "-")) &&
                audit.case === "probe" && audit.operationId === "searchAuditLogs" && audit.status === 401 &&
                audit.observed === "plan-feature-unavailable";
            return complete ? feature : feature + "-incomplete";
        }
    }
    return ["capabilities", "capabilities-validation"].includes(feature) && label.startsWith("sweep-")
        ? feature + "-incomplete" : feature;
}

export async function runElevation(feature, label, execute, { beforeRequest, explicitManagers = false, expanded = false } = {}) {
    if (!/^[a-z0-9-]+$/.test(feature) || !/^[a-z0-9-]+$/.test(label)) throw new Error("invalid_run_name");
    const { workspaceId, keys } = config();
    const sweep = ["capabilities", "capabilities-validation"].includes(feature) && label.startsWith("sweep-");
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
    // Serial across all roles. A sweep shares one budget, well below the
    // documented TRIAL limit of 20 requests/second for the whole workspace.
    // The visibility experiment uses the same pace as a sweep, without
    // the sweep's post-write pauses. Time the actual dispatch, not time
    // waiting in the request queue. Only relative times leave the process.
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
        if (request.headers.get("x-api-key") !== keys[role]) throw new Error("incorrect_role");
        const query = projectQuery(url.searchParams);
        const dataSent = await scopedRequestBody(request, workspaceId, allowExpenseForms);
        // A fixture can assert its final target IDs without receiving headers or
        // access to the mutable Request/transport.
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
        if (sweep && row.entity?.subject === "other" && role.endsWith("_manager") &&
            (explicitManagers || run.settings[settings]?.onlyAdminsSeeAllTimeEntries === true) &&
            row.entity.managerEntryVisibility === undefined) {
            row.entity = { ...row.entity, managerEntryVisibility: "all" };
        }
        run.rows.push(row);
        if (feature === "testkit" && settings !== "unknown" && !recordings.has(role)) {
            recordings.set(role, createRecorder({
                workspaceId, role, plan, feature, fetch: (scoped) => pacer.fetch(scoped),
            }));
        }
        // D's project total moved from one hour to minus one after
        // the last deletion. Require a second settled total before
        // starting the next write. The probe checks the same ID and rates.
        if (sweep && feature === "capabilities-validation" && op.name === "projects.get" &&
            observation.case === "measure-total-confirm") await wait(15000);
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
        console.info(role, op.name, row.status, row.code ?? "");
        // A new project, tag or timer can take a moment to become visible to
        // dependent reads and cleanup. Never replay a measurement or write.
        if (sweep && response.status === 201) {
            if (op.name === "projects.create") await wait(feature === "capabilities-validation" ? 1500 : 650);
            // An entity fixture was still missing from both archive and
            // cleanup after 1000 ms despite a successful tag creation.
            if (op.name === "tags.create") await wait(observation.case === "entity-fixture" ? 2500 : 1000);
            if (op.name === "clients.create" && observation.case === "entity-fixture") await wait(3000);
            // One new timer was already listed while stopping it still
            // returned 404. Give starts more time before the single check.
            // In a held-out run the project total changed from four
            // minutes to minus four after the sources and copies were
            // removed. Space linked copies and cleanup farther apart.
            if (feature === "capabilities-validation" && op.name === "timeEntries.duplicate" &&
                observation.case === "duplicate-attempt" && observation.entity?.project) await wait(4000);
            if (op.name === "timeEntries.create" || op.name === "timeEntries.createForUser") {
                // Some caller reads in the held-out entry workflow missed
                // the first saved copy even after the normal sweep delay.
                const holdout = feature === "capabilities-validation";
                // Immediate owner cleanup of identity, linked and blank
                // entries failed after 850 ms. Give all held-out manual
                // writes extra time, especially those with no marker.
                // Never repeat a measured write or the cleanup request.
                // In profile C the member created an unlinked minute but
                // both the edit and owner cleanup returned 400/501. The
                // original row was still visible in the final user list.
                const editable = observation.case === "entry-setup" || observation.case === "duplicate-source" ||
                    (observation.case === "entry-attempt" && observation.entity?.mode === "manual");
                if (holdout && dataSent?.end) await wait(editable ? 3500 : observation.case === "field-attempt" ? 2500 : 1700);
                else await wait(dataSent?.end ? 450 : (holdout ? 1500 : 1100));
            }
        }
        // The owner cleans up timers just stopped by another caller. A
        // successful stop can precede visibility to a different key.
        if (sweep && op.name === "timeEntries.updateForUser" && response.status === 200) {
            // A team manager's successful field stop was still running in
            // the owner's read at 750 ms. Preserve the single verification.
            await wait(observation.case === "entry-field-stop-attempt" ? 2000 : 750);
        }
        // The first owner GET of an empty-group policy returned 404/501
        // immediately after a 201. Keep the original single readback.
        if (sweep && feature === "capabilities-validation" && op.name === "timeOffPolicies.create" &&
            response.status === 201) await wait(1800);
        // This bulk create returns 200. The immediate template read once
        // failed with a 500 although the new template was present afterwards.
        if (sweep && op.name === "templateDeprecated.createMany" && response.ok) await wait(1000);
        // D's DELETE returned the pre-edit name even though PATCH returned
        // the new name. Space these two requests without repeating either.
        // The template and absence checks still have to pass.
        if (sweep && feature === "capabilities-validation" && op.name === "templateDeprecated.update" &&
            response.status === 200) await wait(2000);
        // C's linked fixture still went from five minutes to minus
        // five despite an empty inventory. Keep its zero check intact.
        if (sweep && feature === "capabilities-validation" && op.name === "timeEntries.delete" &&
            response.status === 204 && observation.case === "duplicate-cleanup") await wait(3500);
        // The report fixture held four hours. After four rapid removals
        // the total went from PT4H to minus four hours with no entries.
        // Space the cleanup calls, keeping the strict zero check.
        if (sweep && feature === "capabilities-validation" && op.name === "timeEntries.delete" &&
            response.status === 204 && observation.case === "measure-cleanup") await wait(2500);
        // A successful deletion can precede the change on the invoice list.
        // Keep the subsequent zero-draft assertion and every failed check.
        if (sweep && op.name === "invoices.delete" && response.ok) await wait(1500);
        if (sweep && op.name === "projects.delete" && response.ok &&
            ["duplicate-project-cleanup", "entry-field-project-cleanup"].includes(observation.case)) await wait(1500);
        // Immediate lists have missed a new private report or holiday and
        // retained an empty group after deletion. Delay the read, never
        // the decision about whether its result confirms the mutation.
        if (sweep && response.ok && ["sharedReports.create", "sharedReports.update", "sharedReports.delete",
            "userGroups.create", "userGroups.update", "userGroups.delete",
            "holidays.create", "holidays.update", "holidays.delete"]
            .includes(op.name)) await wait(800);
        // The field list in a held-out cleanup retained the most recently
        // deleted ID. Keep deletion and the final inventory single-shot.
        if (sweep && op.name === "customFields.deleteForWorkspace" && response.status === 204 &&
            observation.case === "cleanup-field") await wait(1800);
        // Preserve the single owner readback after a successful profile
        // mutation. An immediate GET has returned the previous field value.
        if (sweep && response.ok && ["users.updateUserCustomFieldValue", "memberProfiles.update"].includes(op.name)) {
            await wait(800);
        }
        // A deletion can still see an active record just after the archive
        // succeeds. Preserve the archive receipt and issue a single delete.
        if (sweep && ["projects.update", "clients.update", "expenseCategories.archive"].includes(op.name) &&
            dataSent?.archived === true && response.ok) {
            // In a held-out field run an archived project was already
            // visible by ID but deletion still failed with 400/501.
            // The owner also saw 400/501 on an empty template source
            // immediately after archiving it in the core comparisons.
            // An archived private project was visible before its active
            // task. Delay the single setup GET instead of retrying probes.
            const heldProject = feature === "capabilities-validation" && op.name === "projects.update" &&
                ["core-cleanup", "entity-fixture", "entity-cleanup"].includes(observation.case);
            await wait(heldProject || observation.case === "entry-field-project-cleanup" ? 2500 : 1000);
        }
        return response;
    }, { allowExpenseForms });
    const capture = (role) => (input, init) => {
        // Both the scope guard and the recorder must check the same multipart
        // shape. A receipt has its own stricter, fixed-file allowlist.
        const mode = sweep ? (observation.case.startsWith("receipt-") ? "receipt" : true) : forms;
        return transport(role, mode)(input, init);
    };
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: keys[role], fetch: capture(role), timeoutInSeconds: 30, retryPolicy: false, maxRetries: 0,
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
            ...(sweep && { observations: () => structuredClone(run) }),
        });
        if (halted) throw new Error("live_run_stopped");
    } catch (error) {
        run.feature = interruptedFeature(run, label, error);
        throw error;
    } finally {
        try {
            if (run.rows.some((r) => r.settings === "unknown")) run.settings.unknown = {};
            // A sweep contains more than a thousand requests. Keep one
            // reviewable line per row, with the same redaction and schema.
            const serialized = sweep
                ? JSON.stringify({ ...run, rows: undefined }).slice(0, -1) + ',"rows":[\n' +
                    run.rows.map((row) => JSON.stringify(row)).join(",\n") + "\n]}\n"
                : JSON.stringify(run, null, 2) + "\n";
            if ([workspaceId, ...Object.values(keys)].some((s) => serialized.includes(s))) throw new Error("unsafe_evidence");
            if (run.rows.length) writeFileSync(file, serialized, { flag: "wx" });
            console.info("Recorded", run.rows.length, "calls in", file.pathname.split("/").at(-1));
        } finally {
            releaseLiveLock(lock);
        }
    }
}

// Never print a raw SDK error, body, key or URL, even if a transport error bubbles up.
export function failRun(error) {
    const reason = /^[a-z_]+$/.test(error?.message) ? error.message : "probe_failed";
    console.error(reason, error?.statusCode ?? "", error?.cause?.code ?? "");
    process.exitCode = 1;
}
