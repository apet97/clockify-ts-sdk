// The transport stamped both the dispatch and the completed response, relative
// to the start of one serial run. Poll intervals and scheduled sleeps alone
// cannot establish when a resource became readable.
const resources = {
    projects: "projects",
    tags: "tags",
    clients: "clients",
    "projects/{projectId}/tasks": "tasks",
    "time-entries": "timeEntries",
};
const identifier = (s) => typeof s === "string" && /^[0-9a-f]{24}$/.test(s);
const invalid = (row) => { throw new TypeError("Invalid visibility observation at row " + row); };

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
            if (pending || current.role !== "owner" || current.method !== "POST" || current.status !== 201 ||
                !Object.hasOwn(resources, key) || !identifier(workspace) || !identifier(current.response?.id) ||
                (resources[key] !== "tasks" && current.response.workspaceId !== workspace)) invalid(row);
            const expected = current.path.replace("{workspaceId}", workspace).replace("{projectId}", current.response.projectId);
            if (current.request.path !== expected) invalid(row);
            pending = { resource: resources[key], createRow: row, misses: [] };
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
        } else if (pending) invalid(row);
    }
    if (pending || !samples.length) throw new TypeError("Incomplete visibility measurement.");
    return samples;
}
