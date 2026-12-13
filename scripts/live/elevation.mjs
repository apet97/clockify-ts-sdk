// The elevation lane deliberately has no account-wide discovery step, arbitrary hosts,
// ambient credentials, automatic retries or raw request/response logging.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual, parseEnv } from "node:util";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";
import { createRequestPacer } from "@apet97/clockify115-sdk/rate-limit";

import { createRecorder, projectEvidence } from "../../testkit/cassettes.mjs";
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
export function confirmSettings({ workspace, project = (value) => value }, after) {
    function profile(raw) {
        const settings = structuredClone(project(raw));
        for (const list of [settings?.adminOnlyPages, settings?.approvalSettings?.approvalRoles]) {
            if (Array.isArray(list) && list.every((item) => typeof item === "string")) list.sort();
        }
        return settings;
    }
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

export async function runElevation(feature, label, execute, { beforeRequest } = {}) {
    if (!/^[a-z0-9-]+$/.test(feature) || !/^[a-z0-9-]+$/.test(label)) throw new Error("invalid_run_name");
    const { workspaceId, keys } = config();
    const { clean, path, query: projectQuery } = projectEvidence(workspaceId, {
        reports: feature === "reports" || feature === "domain" || label === "access" || label === "access-public-entry",
    });
    const allowExpenseForms = ["capabilities", "capabilities-validation"].includes(feature) &&
        (label === "receipt" ? "receipt" : label === "finance");
    const recordings = new Map();
    const clock = new Date();
    const stamp = clock.toISOString().replace(/\D/g, "");
    const run = { schemaVersion: 1, workspaceIdSha256: pin, feature, recordedAt: clock.toISOString(), settings: {}, rows: [] };
    const dir = new URL("cassettes/elevation/", evidence);
    const file = new URL(feature + "-" + label + "-" + stamp + ".json", dir);
    mkdirSync(dir, { recursive: true });
    const pacer = createRequestPacer({ requestsPerSecond: 1 });
    let settings = "unknown";
    let plan = "unknown";
    let observation = { case: "workspace" };
    let halted = false;
    const capture = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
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
        run.rows.push(row);
        if (feature === "testkit" && settings !== "unknown" && !recordings.has(role)) {
            recordings.set(role, createRecorder({
                workspaceId, role, plan, feature, fetch: (scoped) => pacer.fetch(scoped),
            }));
        }
        const response = await (recordings.get(role) ?? pacer).fetch(request);
        row.status = response.status;
        const lastPage = response.headers.get("Last-Page")?.trim().toLowerCase();
        if (lastPage === "true" || lastPage === "false") row.lastPage = lastPage === "true";
        const download = response.ok && ["expenses.downloadReceipt", "invoices.export"].includes(op.name);
        const data = download ? null : await response.clone().json().catch(() => null);
        if (response.ok && op.name === "workspaces.get" && role === "owner") {
            if (data?.id !== workspaceId) throw new Error("unexpected_workspace");
            row.plan = plan = data.featureSubscriptionType ?? "unknown";
            const profile = clean(data.workspaceSettings ?? {});
            row.settings = settings = "profile-" + createHash("sha256").update(JSON.stringify(profile)).digest("hex").slice(0, 12);
            run.settings[settings] = profile;
        }
        if (response.ok) row.response = clean(data);
        else if (typeof data?.code === "number") row.response = { code: row.code = data.code };
        if ([401, 402, 429].includes(response.status)) halted = true;
        console.info(role, op.name, row.status, row.code ?? "");
        return response;
    }, { allowExpenseForms });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: keys[role], fetch: capture(role), timeoutInSeconds: 30, retryPolicy: false, maxRetries: 0,
    })]));
    const lock = acquireLiveLock();
    try {
        const workspace = await clients.owner.workspaces.get({ workspaceId });
        if (plan !== "TRIAL") throw new Error("trial_not_confirmed");
        await execute({
            clients, workspaceId, workspace, prefix: "zz-sdk-test-" + stamp + "-", project: clean,
            mark(name, extra = {}) { observation = { case: name, ...extra }; },
            recording: (role) => recordings.get(role)?.cassette(),
            calls: () => run.rows.length,
            last: () => run.rows.at(-1),
        });
        if (halted) throw new Error("live_run_stopped");
    } finally {
        try {
            if (run.rows.some((r) => r.settings === "unknown")) run.settings.unknown = {};
            const serialized = JSON.stringify(run, null, 2) + "\n";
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
