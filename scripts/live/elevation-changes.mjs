// Read one quiet minute for each document type. PROJECTS already has four-role
// controls in elevation-access.mjs. No identity entries or other writes are needed.
// --combined checks both orders of two repeated type parameters. The separate
// --combined --fixture control reads only the earlier project timer windows.
// Add --deleted to inspect just the cleanup window with stricter attribution.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { projectEvidence } from "../../testkit/cassettes.mjs";
import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const types = [
    "APPROVAL_REQUESTS", "BALANCE", "CLIENTS", "CUSTOM_FIELDS", "HOLIDAYS", "INVOICES", "PROJECTS",
    "PTO_POLICY", "SCHEDULED_ASSIGNMENT", "TAGS", "TASKS", "TIME_ENTRY", "TIME_ENTRY_CUSTOM_FIELD_VALUE",
    "TIME_ENTRY_RATE", "TIME_OFF_REQUEST", "USER", "USER_GROUPS",
];
const bounds = { start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", limit: "1" };
const pair = ["PROJECTS", "TAGS"];
// capabilities-project-timers-20261213065831388.json. The first and last
// timer stops bracket the setup and cleanup. The corrected spec excludes
// same-window creations on /updated and /deleted, so use separate intervals.
const creation = { start: "2026-12-13T06:58:31Z", end: "2026-12-13T06:58:57Z", limit: "2" };
const cleanup = { start: "2026-12-13T07:00:45Z", end: "2026-12-13T07:01:25Z", limit: "2" };
const fixtures = { PROJECTS: "zz-sdk-test-20261213065831388-timer-project", TAGS: "zz-sdk-test-20261213065831388-timer-tag" };
const base = "https://api.clockify.me/api/v1/workspaces/";
const workspaceRead = "workspaces.get";

function params(query) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
        for (const item of [value].flat()) search.append(key, item);
    }
    return search;
}

// IDs are local to each cassette. Match an exact synthetic name in this run
// before trusting an ID on any later response that omits its name.
function fixtureRecords(records, ctx, known) {
    if (!Array.isArray(records) || records.length > pair.length || ctx.last().lastPage === false) return;
    const confirmed = new Map(known);
    const safe = [];
    for (const record of records) {
        const type = record?.documentCode;
        if (!pair.includes(type) || safe.some((r) => r.documentCode === type) ||
            typeof record.id !== "string" || !/^[a-f0-9]{24}$/.test(record.id) || record.id === ctx.workspaceId ||
            (record.workspaceId != null && record.workspaceId !== ctx.workspaceId) ||
            (record.name == null ? confirmed.get(type) !== record.id : record.name !== fixtures[type]) ||
            (confirmed.has(type) && confirmed.get(type) !== record.id) ||
            pair.some((other) => other !== type && confirmed.get(other) === record.id)) return;
        const { id } = ctx.project({ id: record.id });
        if (id === record.id || !/^0{20}\d{4}$/.test(id)) return;
        confirmed.set(type, record.id);
        safe.push({ id, documentCode: type });
    }
    for (const [type, id] of confirmed) known.set(type, id);
    return safe;
}

// The corrected spec permits extra fields on EntityChangeDocument. Test
// the named entity directly or inside document without assuming a log ID
// identifies the original entity. Never persist either ID or the document.
function deletedHistory(records, ctx) {
    const unknown = (reason) => ({ observed: "unconfirmed-history-" + reason, response: null });
    if (!Array.isArray(records)) return unknown("shape");
    if (records.length > pair.length || ctx.last().lastPage === false) return unknown("page");
    const response = [];
    const ids = new Set();
    for (const record of records) {
        const type = record?.documentCode;
        if (!pair.includes(type)) return unknown("type");
        if (response.some((r) => r.documentCode === type)) return unknown("duplicate");
        const document = record.document;
        if (document != null && (typeof document !== "object" || Array.isArray(document))) return unknown("shape");
        if (document?.documentCode != null && document.documentCode !== type) return unknown("type");
        const sources = document == null ? [record] : [record, document];
        if (!sources.some((item) => item.workspaceId === ctx.workspaceId) ||
            sources.some((item) => item.workspaceId != null && item.workspaceId !== ctx.workspaceId)) return unknown("workspace");
        if (!sources.some((item) => item.name === fixtures[type]) ||
            sources.some((item) => item.name != null && item.name !== fixtures[type])) return unknown("name");
        const references = sources.map((item) => item.id).filter((id) => id != null);
        if (references.some((id) => typeof id !== "string" || !/^[a-f0-9]{24}$/.test(id) ||
            id === ctx.workspaceId || ids.has(id))) return unknown("reference");
        for (const id of references) ids.add(id);
        if (record.deletedAt != null) {
            const instant = typeof record.deletedAt === "string" ? Date.parse(record.deletedAt) : NaN;
            if (!(instant >= Date.parse(cleanup.start) && instant <= Date.parse(cleanup.end))) return unknown("time");
        }
        response.push({ documentCode: type });
    }
    return { observed: response.length ? "fixture-history" : "empty-history", response };
}

function changeOperations(catalog) {
    return ["Created", "Updated", "Deleted"].map((kind) => {
        const method = "list" + kind;
        const name = "entityChangesExperimental." + method;
        const op = catalog.get(name);
        const suffix = "/entities/" + kind.toLowerCase();
        const filter = op?.input?.properties?.query?.properties?.type;
        const values = filter?.items?.enum;
        if (op?.name !== name || op.method !== "GET" || op.effect !== "read" ||
            op.operationId !== "get" + kind + "EntityInfo" || op.path !== "/workspaces/{workspaceId}" + suffix ||
            filter?.type !== "array" || !Array.isArray(values) ||
            !isDeepStrictEqual([...values].sort(), types)) throw new Error("unexpected_changes_catalog");
        return { name, method, suffix, operationId: op.operationId };
    });
}

export function changesOptions(flags) {
    const combined = flags.includes("--combined");
    const fixture = flags.includes("--fixture");
    const deleted = flags.includes("--deleted");
    const verify = flags.includes("--verify");
    const allowed = ["--combined", "--fixture", "--deleted", "--verify"];
    if (new Set(flags).size !== flags.length || flags.some((arg) => !allowed.includes(arg)) ||
        (fixture && (!combined || verify)) || (deleted && !fixture)) throw new Error("invalid_changes_arguments");
    return { combined, fixture, verify, ...(deleted ? { deleted } : {}) };
}

export function createChangesProbe(verify = false, catalog = operations(), options = {}) {
    const { combined = false, fixture = false, deleted = false } = options;
    if ((fixture && (!combined || verify)) || (deleted && !fixture)) throw new Error("invalid_changes_arguments");
    const actions = changeOperations(catalog).filter(({ method }) => !deleted || method === "listDeleted");
    let workspaceId;
    let pending = { role: "owner", name: workspaceRead, suffix: "", query: {} };

    // Consume exactly one GET for the initial workspace, each query, and
    // the final settings check. The shared harness separately pins the sandbox.
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected || role !== expected.role || op.name !== expected.name || op.method !== "GET" ||
            op.effect !== "read" || dataSent !== undefined) throw new Error("unexpected_changes_request");
        workspaceId ??= url.pathname.split("/").at(-1);
        if (!/^[a-f0-9]{24}$/.test(workspaceId)) throw new Error("invalid_changes_workspace");
        const permitted = new URL(base + workspaceId + expected.suffix);
        permitted.search = params(expected.query).toString();
        permitted.searchParams.sort();
        url.searchParams.sort();
        if (url.href !== permitted.href) throw new Error("unexpected_changes_target");
    }

    async function execute(ctx) {
        const { clients, workspace, calls, last, mark } = ctx;
        if (pending || workspaceId !== ctx.workspaceId || workspace.id !== workspaceId ||
            workspace.featureSubscriptionType !== "TRIAL" || !workspace.workspaceSettings ||
            !isDeepStrictEqual(roleNames, ["owner", "team_manager", "project_manager", "member"])) {
            throw new Error("invalid_changes_context");
        }
        const { query: projectQuery } = projectEvidence(workspaceId);
        const filters = fixture ? [pair] : combined ? [pair, [...pair].reverse()] : types.filter((type) => type !== "PROJECTS");
        const roles = fixture ? ["owner"] : roleNames;
        const known = new Map();
        const controls = { verifiedRecords: 0, empty: 0, unknown: 0, restricted: 0 };
        const decisions = new Map();
        const counts = { supported: 0, restricted: 0, mismatches: 0 };
        const observations = [];
        for (const role of roles) {
            const ws = clients[role].workspace(workspaceId);
            for (const { name, method, suffix, operationId } of actions) for (const type of filters) {
                const range = fixture ? (method === "listCreated" ? creation : cleanup) : bounds;
                const query = { type, ...range };
                if (!isDeepStrictEqual(projectQuery(params(query)), query)) throw new Error("missing_changes_projection");
                const entity = { changes: structuredClone(type) };
                const prediction = verify && ws.can(name, {
                    role, entity, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings,
                });
                const before = calls();
                mark(fixture ? "changes-control" : "changes-attempt", { entity });
                pending = { role, name, suffix, query };
                let result;
                let denied = false;
                try {
                    result = await ws.entityChangesExperimental[method]({ type: [type].flat(), ...range });
                } catch (error) {
                    if (error?.statusCode !== 403) throw new Error("changes_request_failed");
                    denied = true;
                } finally {
                    // runElevation writes its cassette even on failure. Discard all
                    // entity data before validating the request or the response.
                    if (calls() > before) {
                        const captured = last();
                        if (!isDeepStrictEqual(captured.response, [])) {
                            captured.response = Number.isSafeInteger(captured.code) ? { code: captured.code } : null;
                        }
                    }
                }
                const row = last();
                if (pending || calls() !== before + 1 || row.role !== role || row.operationId !== operationId ||
                    row.status !== (denied ? 403 : 200) || !isDeepStrictEqual(row.request?.query, query) ||
                    !isDeepStrictEqual(row.entity, { changes: type })) throw new Error("unconfirmed_changes_request");
                observations.push(row);
                if (fixture) {
                    if (denied) controls.restricted++;
                    else {
                        const check = deleted ? deletedHistory(result, ctx) : undefined;
                        const safe = check ? check.response : fixtureRecords(result, ctx, known);
                        if (!safe) controls.unknown++;
                        else if (!safe.length) controls.empty++;
                        else controls.verifiedRecords += safe.length;
                        row.observed = check?.observed ?? (!safe ? "unconfirmed-history" : safe.length ? "fixture-history" : "empty-history");
                        if (deleted) controls.observed = row.observed;
                        row.response = safe ?? null;
                    }
                    continue;
                }
                if (!denied && (!Array.isArray(result) || result.length !== 0 || !isDeepStrictEqual(row.response, []) ||
                    row.lastPage === false)) {
                    throw new Error("unexpected_change_records");
                }
                const status = denied ? "restricted" : "supported";
                if (combined) {
                    const key = role + "/" + method;
                    if (decisions.has(key) && decisions.get(key) !== status) throw new Error("changes_order_changed_result");
                    decisions.set(key, status);
                }
                counts[status]++;
                if (verify && prediction.status !== status) counts.mismatches++;
            }
        }
        mark("changes-settings-check");
        pending = { role: "owner", name: workspaceRead, suffix: "", query: {} };
        const after = await clients.owner.workspace(workspaceId).workspaces.get();
        confirmSettings(ctx, after);
        const expected = deleted ? 1 : fixture ? 3 : combined ? 24 : 192;
        if (pending || last().status !== 200 || observations.length !== expected) {
            throw new Error("incomplete_changes_run");
        }
        if (fixture) return controls;
        if (counts.mismatches) throw new Error("changes_predictions_changed");
        for (const row of observations) row.case = "probe";
        return counts;
    }
    return { execute, beforeRequest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const options = changesOptions(process.argv.slice(2));
        const { execute, beforeRequest } = createChangesProbe(options.verify, operations(), options);
        const label = options.deleted ? "changes-combined-deleted"
            : options.fixture ? "changes-combined-fixture" : options.combined ? "changes-combined" : "changes";
        await runElevation(options.verify ? "capabilities-validation" : "capabilities", label, async (ctx) => {
            console.info("Change history observations", await execute(ctx));
        }, { beforeRequest });
    } catch (error) {
        failRun(error);
    }
}
