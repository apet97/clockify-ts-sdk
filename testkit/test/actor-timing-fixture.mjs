/**
 * Synthetic offline recording. The second writer misses twice before
 * becoming visible. No time, account ID or response comes from Clockify.
 */
export function actorTiming() {
    const rows = [];
    const id = n => String(n).padStart(24, "0");
    const workspaceId = id(1);
    const settings = { timeTrackingMode: "DEFAULT", forceDescription: false };
    const workspace = { id: workspaceId, featureSubscriptionType: "TRIAL", workspaceSettings: settings };
    const root = "/workspaces/{workspaceId}";
    const initial = Date.parse("2026-12-01T08:00:00Z");
    function add(label, operationId, method, route, status = 200, response = null, options = {}) {
        const sentMs = rows.length * 8;
        const path = root + route;
        const target = path.replace("{workspaceId}", workspaceId).replace("{timeEntryId}", options.id);
        rows.push({
            case: label, role: options.writer ?? "owner", plan: "TRIAL", tokenType: "apiKey", region: "global",
            settings: "profile", operationId, method, path, status, response: structuredClone(response),
            request: { path: target, query: options.query ?? {}, ...(options.body && { body: options.body }) },
            observed: { sentMs, receivedMs: sentMs + 4 },
        });
    }
    const listeners = () => add("visibility-listeners", "webhooks.list", "GET", "/webhooks");
    add("workspace", "workspaces.get", "GET", "", 200, workspace);
    listeners();
    add("visibility-roster", "users.list", "GET", "/users", 200, null,
        { query: { "include-roles": "true", "page-size": "200" } });
    rows.at(-1).lastPage = true;
    for (let i = 0; i < 80; i++) {
        const writer = ["owner", "team_manager", "project_manager", "member"][i % 4];
        const entryId = id(i + 100);
        const stamp = delta => new Date(initial + i * 60_000 + delta).toISOString().replace(".000Z", "Z");
        const body = { description: "zz-sdk-test-20261209000123456-visibility-actors-" + String(i).padStart(2, "0"),
            start: stamp(0), end: stamp(30_000), billable: false };
        const entry = { id: entryId, userId: id(10 + i % 4), workspaceId, description: body.description, billable: false,
            type: "REGULAR", isLocked: false, tagIds: null, taskId: null, projectId: null,
            timeInterval: { start: body.start, end: body.end, duration: "PT30S" } };
        add("visibility-create", "timeEntries.create", "POST", "/time-entries", 201, entry, { writer, body });
        const path = "/time-entries/{timeEntryId}";
        const target = { id: entryId };
        if (i === 1) {
            add("visibility-read", "timeEntries.get", "GET", path, 400, { code: 501 }, target);
            rows.at(-1).code = 501;
            add("visibility-read", "timeEntries.get", "GET", path, 404, null, target);
        }
        add("visibility-read", "timeEntries.get", "GET", path, 200, entry, target);
        add("visibility-cleanup", "timeEntries.delete", "DELETE", path, 204, null, target);
    }
    listeners();
    add("visibility-workspace", "workspaces.get", "GET", "", 200, workspace);
    return { schemaVersion: 1, feature: "testkit-timing", settings: { profile: settings }, rows };
}
