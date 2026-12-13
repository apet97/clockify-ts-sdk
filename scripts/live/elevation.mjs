// The elevation lane deliberately has no account-wide discovery step, arbitrary hosts,
// ambient credentials, automatic retries or raw request/response logging.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseEnv } from "node:util";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { operations } from "@apet97/clockify115-sdk/operations";
import { createRequestPacer } from "@apet97/clockify115-sdk/rate-limit";

import { acquireLiveLock, releaseLiveLock, validateLiveEnvironment, workspaceOnlyFetch } from "./orchestrator.mjs";

const pin = "106e5ef4c478066a6d7b59caf41a3649f17cfe1b4f3ac0ddc51b3d51471dbe51";
const evidence = new URL("../../spec/evidence/", import.meta.url);
const roles = {
    owner: "CLOCKIFY_API_KEY",
    team_manager: "TEAM_MANAGER_CLOCKIFY_API_KEY",
    project_manager: "PROJECT_MANAGER_CLOCKIFY_API_KEY",
    member: "REGULAR_MEMBER_CLOCKIFY_API_KEY",
};
export const roleNames = Object.keys(roles);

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

const fields = new Set((
    "id projectId userId workspaceId clientId tagIds taskId timeInterval start end duration description billable name " +
    "archived approved locked status code isPublic public type featureSubscriptionType workspaceSettings " +
    "adminOnlyPages forceProjects forceDescription forceTags forceTasks onlyAdminsCreateProject onlyAdminsCreateTag " +
    "onlyAdminsCreateTask onlyAdminsSeeAllTimeEntries onlyAdminsSeeBillableRates onlyAdminsCanChangeBillableStatus " +
    "lockTimeEntries lockTimeZone automaticLock approvalSettings approvalEnabled approvalPeriod approvalRoles " +
    "entityCreationPermissions whoCanCreateProjectsAndClients whoCanCreateTags whoCanCreateTasks " +
    "timeTrackingMode timeRoundingInReports weekStart currency currencies default approvalRequestId isLocked " +
    "canManagerEditUsersTime onlyAdminsSeePublicProjectsEntries onlyAdminsSeeProjectStatus taskBillableEnabled " +
    "taskRateEnabled invoicingEnabled expensesEnabled schedulingEnabled isCostRateActive timeApprovalEnabled " +
    "isProjectPublicByDefault role roles userIds amount"
).split(" "));

export function projectEvidence(workspaceId) {
    const ids = new Map();
    const id = (value) => {
        if (!ids.has(value)) ids.set(value, String(ids.size + 1).padStart(24, "0"));
        return ids.get(value);
    };
    id(workspaceId);
    function clean(value, key = "") {
        if (value == null || typeof value === "boolean" || typeof value === "number") return value;
        if (Array.isArray(value)) return value.map((v) => clean(v, key));
        if (typeof value === "object") {
            return Object.fromEntries(Object.entries(value).filter(([k]) => fields.has(k)).map(([k, v]) => [k, clean(v, k)]));
        }
        if (/^[a-f0-9]{24}$/i.test(value)) return id(value);
        if (key === "name" || key === "description") return /^zz-sdk-test-[a-z0-9-]+$/i.test(value) ? value : "Example";
        if (/^(?:[A-Z_]{1,48}|[0-9T:.Z+-]+|P[0-9THMS.D]+|[A-Za-z]+\/[A-Za-z_]+|true|false)$/.test(value)) return value;
        return "redacted";
    }
    const path = (s) => s.replace(/[0-9a-f]{24}/gi, id);
    return { clean, path };
}

function match(request) {
    const url = new URL(request.url);
    for (const op of operations().values()) {
        if (op.method !== request.method || !op.path.startsWith("/workspaces/{workspaceId}")) continue;
        const route = url.origin + url.pathname;
        if (!route.startsWith(op.server + "/")) continue;
        const path = route.slice(op.server.length);
        const pattern = op.path.replace(/\{[^}]+\}/g, "[a-f0-9]{24}");
        if (new RegExp("^" + pattern + "$").test(path)) return { op, url, path };
    }
    throw new Error("unrecognized_operation");
}

export async function runElevation(feature, label, execute) {
    if (!/^[a-z0-9-]+$/.test(feature) || !/^[a-z0-9-]+$/.test(label)) throw new Error("invalid_run_name");
    const { workspaceId, keys } = config();
    const { clean, path } = projectEvidence(workspaceId);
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
        const { op, url, path: route } = match(request);
        if (request.headers.get("x-api-key") !== keys[role]) throw new Error("incorrect_role");
        const query = Object.fromEntries([...url.searchParams].map(([key, v]) => [key, clean(v, key)]));
        const body = request.body ? clean(await request.clone().json()) : undefined;
        const row = {
            operationId: op.operationId, role, plan, settings, method: op.method, path: op.path,
            request: { path: path(route), query, ...(body === undefined ? {} : { body }) },
            status: null, response: null, ...observation, region: "global", tokenType: "apiKey",
        };
        run.rows.push(row);
        const response = await pacer.fetch(request);
        row.status = response.status;
        const data = await response.clone().json().catch(() => null);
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
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: keys[role], fetch: capture(role), timeoutInSeconds: 30, retryPolicy: false, maxRetries: 0,
    })]));
    const lock = acquireLiveLock();
    try {
        const workspace = await clients.owner.workspaces.get({ workspaceId });
        if (plan !== "TRIAL") throw new Error("trial_not_confirmed");
        await execute({
            clients, workspaceId, workspace, prefix: "zz-sdk-test-" + stamp + "-",
            mark(name, extra = {}) { observation = { case: name, ...extra }; },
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
