// The transport stamped both the dispatch and the completed response, relative
// to the start of one serial run. Poll intervals and scheduled sleeps alone
// cannot establish when a resource became readable.
import { isDeepStrictEqual } from "node:util";

const resources = {
    projects: "projects",
    tags: "tags",
    clients: "clients",
    "projects/{projectId}/tasks": "tasks",
    "time-entries": "timeEntries",
};
const identifier = (s) => typeof s === "string" && /^[0-9a-f]{24}$/.test(s);
const invalid = (row) => { throw new TypeError("Invalid visibility observation at row " + row); };

const writers = ["owner", "team_manager", "project_manager", "member"];
const root = "/workspaces/{workspaceId}";
const entryRoute = "/time-entries/{timeEntryId}";

// This control is intentionally separate from the earlier owner-only run.
// The sandbox checked the roster in memory and discarded the names and IDs.
// The redacted entry receipts must still prove four consistent, distinct writers.
function checkActorRun({ rows, settings }) {
    const first = rows[0];
    const workspaceId = first?.response?.id;
    const profile = settings?.[first?.settings];
    if (!identifier(workspaceId) || !profile || !Object.keys(profile).length ||
        first.plan !== "TRIAL" || first.tokenType !== "apiKey" || first.region !== "global") invalid(0);
    const parent = "/workspaces/" + workspaceId;
    let cursor = 0;
    function take(label, method, route, expected, role = "owner", query = {}) {
        const item = rows[cursor++];
        if (item?.case !== label || item.method !== method || item.path !== root + route || item.role !== role ||
            item.request?.path !== parent + expected || !isDeepStrictEqual(item.request.query, query) ||
            (method !== "POST" && item.request.body !== undefined) || item.plan !== first.plan ||
            item.settings !== first.settings || item.tokenType !== first.tokenType || item.region !== first.region) invalid(cursor - 1);
        return item;
    }
    function workspace(label) {
        const row = take(label, "GET", "", "");
        if (row.status !== 200 || row.response?.id !== workspaceId || row.response.featureSubscriptionType !== first.plan ||
            !isDeepStrictEqual(row.response.workspaceSettings, profile)) invalid(cursor - 1);
    }
    function listeners() {
        const row = take("visibility-listeners", "GET", "/webhooks", "/webhooks");
        if (row.status !== 200 || row.response !== null) invalid(cursor - 1);
    }
    workspace("workspace");
    listeners();
    const roster = take("visibility-roster", "GET", "/users", "/users", "owner", { "include-roles": "true", "page-size": "200" });
    if (roster.status !== 200 || roster.response !== null || roster.lastPage !== true) invalid(cursor - 1);

    const actors = new Map();
    const ids = new Set([workspaceId]);
    let prefix;
    for (let index = 0; index < 80; index++) {
        const role = writers[index % writers.length];
        const post = take("visibility-create", "POST", "/time-entries", "/time-entries", role);
        const body = post.request.body;
        const row = post.response;
        prefix ??= /^zz-sdk-test-\d{17}-visibility-actors-/.exec(body?.description)?.[0];
        const stamp = seconds => new Date(Date.UTC(2026, 11, 1, 8, index, seconds)).toISOString().replace(".000Z", "Z");
        if (post.status !== 201 || !prefix || !isDeepStrictEqual(body, {
            description: prefix + String(index).padStart(2, "0"), billable: false, start: stamp(0), end: stamp(30),
        }) || !identifier(row?.id) || !identifier(row.userId) || ids.has(row.id)) invalid(cursor - 1);
        ids.add(row.id);
        if (actors.has(role)) {
            if (actors.get(role) !== row.userId) invalid(cursor - 1);
        } else {
            if (ids.has(row.userId)) invalid(cursor - 1);
            actors.set(role, row.userId);
            ids.add(row.userId);
        }
        function confirm(entry) {
            if (entry?.id !== row.id || entry.workspaceId !== workspaceId || entry.userId !== row.userId ||
                entry.description !== body.description || entry.type !== "REGULAR" || entry.billable !== false ||
                entry.isLocked !== false || entry.taskId !== null || entry.projectId !== null || entry.tagIds !== null ||
                entry.timeInterval?.duration !== "PT30S" || Date.parse(entry.timeInterval.start) !== Date.parse(body.start) ||
                Date.parse(entry.timeInterval.end) !== Date.parse(body.end)) invalid(cursor - 1);
        }
        confirm(row);
        const path = "/time-entries/" + row.id;
        for (let attempt = 1; ; attempt++) {
            const read = take("visibility-read", "GET", entryRoute, path);
            if (read.status === 200) {
                confirm(read.response);
                break;
            }
            if (attempt >= 6 || read.response?.id !== undefined || (read.status !== 404 &&
                (read.status !== 400 || read.code !== 501))) invalid(cursor - 1);
        }
        const cleanup = take("visibility-cleanup", "DELETE", entryRoute, path);
        if (cleanup.status !== 204 || cleanup.response !== null) invalid(cursor - 1);
    }
    listeners();
    workspace("visibility-workspace");
    if (cursor !== rows.length) invalid(cursor);
}

function sameRecord(resource, post, get) {
    const a = post.response;
    const b = get.response;
    if (!b || b.id !== a.id) return false;
    if (resource === "tasks") {
        return identifier(a.projectId) && a.projectId === b.projectId && post.request.path.endsWith("/" + a.projectId + "/tasks") &&
            a.name === b.name && a.status === "ACTIVE" && b.status === "ACTIVE";
    }
    if (b.workspaceId !== a.workspaceId) return false;
    if (resource === "timeEntries") {
        return identifier(a.userId) && a.userId === b.userId && a.description === b.description &&
            Date.parse(a.timeInterval?.start) === Date.parse(b.timeInterval?.start) &&
            Date.parse(a.timeInterval?.end) === Date.parse(b.timeInterval?.end);
    }
    return a.name === b.name && a.archived === false && b.archived === false &&
        (resource !== "projects" || (a.public === true && b.public === true));
}

/** Return relative bounds and row references only. Never copy fixture names or IDs. */
export function parseReadAfterWrite(recording) {
    if (recording?.schemaVersion !== 1 || recording.feature !== "testkit-timing" || !Array.isArray(recording.rows)) {
        throw new TypeError("Expected a completed testkit-timing recording.");
    }
    const actorMode = recording.rows[2]?.case === "visibility-roster";
    if (actorMode) checkActorRun(recording);
    const samples = [];
    let last = 0;
    let pending;
    for (const [row, current] of recording.rows.entries()) {
        const { sentMs, receivedMs } = current.observed ?? {};
        if (!Number.isSafeInteger(sentMs) || !Number.isSafeInteger(receivedMs) || sentMs < last || receivedMs < sentMs) invalid(row);
        last = receivedMs;
        if (current.case === "visibility-create") {
            const key = current.path?.replace(/^\/workspaces\/\{workspaceId\}\//, "");
            const workspace = current.request?.path?.split("/")[2];
            if (pending || (!actorMode && (current.role !== "owner" ||
                current.request?.body?.description?.includes("-visibility-actors-"))) ||
                current.method !== "POST" || current.status !== 201 ||
                !Object.hasOwn(resources, key) || !identifier(workspace) || !identifier(current.response?.id) ||
                (resources[key] !== "tasks" && current.response.workspaceId !== workspace)) invalid(row);
            const expected = current.path.replace("{workspaceId}", workspace).replace("{projectId}", current.response.projectId);
            if (current.request.path !== expected) invalid(row);
            pending = { resource: resources[key], ...(actorMode && { writer: current.role }), createRow: row, misses: [] };
        } else if (current.case === "visibility-read") {
            if (!pending || current.role !== "owner" || current.method !== "GET") invalid(row);
            const post = recording.rows[pending.createRow];
            if (current.request?.path !== post.request.path + "/" + post.response.id || post.plan !== current.plan ||
                post.settings !== current.settings) invalid(row);
            const start = post.observed.receivedMs;
            if (current.status === 404 || (current.status === 400 && current.code === 501)) {
                pending.misses.push({ row, status: current.status, lowerBoundMs: sentMs - start });
                continue;
            }
            if (current.status !== 200 || !sameRecord(pending.resource, post, current)) invalid(row);
            // The last missed GET could only check after its dispatch. The
            // successful GET confirmed visibility by the time it returned.
            samples.push({ ...pending, readRow: row, lowerBoundMs: pending.misses.at(-1)?.lowerBoundMs ?? 0,
                upperBoundMs: receivedMs - start });
            pending = undefined;
        } else if (pending || (!actorMode && current.case === "visibility-roster")) invalid(row);
    }
    if (pending || !samples.length) throw new TypeError("Incomplete visibility measurement.");
    return samples;
}
