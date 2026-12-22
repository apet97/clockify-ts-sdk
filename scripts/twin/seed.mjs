// Replay state set-up. Before a later request runs, fold the records an earlier
// exchange of the same open-pool session showed into the twin's workspace, so the
// twin answers against the world the recording ran in. The twin still computes
// every reply from its own state: nothing here chooses or patches a reply.
// Never call this for held-out or unclassified pools, and only after the
// exchange it reads has been scored.

const tables = {
    "projects.list": "projects", "projects.get": "projects",
    "clients.list": "clients", "clients.get": "clients",
    "tags.list": "tags", "tags.get": "tags",
    "tasks.list": "tasks", "tasks.get": "tasks",
    "customFields.listForWorkspace": "customFields",
    "webhooks.list": "webhooks", "webhooks.get": "webhooks",
    "timeEntries.listForUser": "entries", "timeEntries.get": "entries",
};
const paging = new Set(["page", "page-size"]);
const defaultPageSize = 50;
const administers = role => role === "owner" || role === "admin";

/** Rows a successful read showed, or undefined when the read is not a plain record view. */
function shown(action, response) {
    if (action === "webhooks.list") return Array.isArray(response?.webhooks) ? response.webhooks : undefined;
    if (Array.isArray(response)) return response;
    return response && typeof response === "object" && typeof response.id === "string" ? [response] : undefined;
}

/**
 * Seed the twin from one already-scored recorded exchange.
 * `translate` maps recorded IDs to local IDs the replay already bound.
 */
export function observe({ state, workspace }, row, action, mode, translate) {
    if (row.status !== 200 || row.response == null || mode.withhold || mode.list || mode.uncited || mode.rewritten) return;
    if (action === "workspaces.get") {
        // Non-admin reads mask member rates; only an administrator's read shows the workspace's own.
        if (!administers(row.role)) return;
        for (const key of ["hourlyRate", "costRate", "memberships"]) {
            const value = row.response[key];
            if (value === undefined) continue;
            if (key === "memberships" && !Array.isArray(value)) continue;
            workspace[key] = translate(structuredClone(value));
        }
        return;
    }
    if (action === "memberProfiles.get") {
        // Only a walk reads a profile as context (scripts/sealed/live-walk.mjs). No other answer shows on which day the week of a person starts.
        const { weekStart } = row.response;
        if (row.case !== "context" || typeof weekStart !== "string") return;
        const { id } = translate({ id: row.request.path.split("/").at(-1) }), own = state.memberProfiles.find(item => item.id === id);
        if (own) own.weekStart = weekStart;
        else state.memberProfiles.push({ id, weekStart });
        return;
    }
    const table = tables[action];
    const rows = table && state[table] && shown(action, row.response);
    if (!rows || rows.some(item => !item || typeof item !== "object" || typeof item.id !== "string")) return;
    const ids = new Set();
    for (const item of rows) {
        const record = translate(structuredClone(item));
        ids.add(record.id);
        if (!state[table].some(current => current.id === record.id)) state[table].push(record);
    }
    // A complete, unfiltered list an administrator read shows every record. Drop the rest.
    const query = row.request.query ?? {};
    const size = Number(query["page-size"] ?? defaultPageSize);
    const complete = action.endsWith(".list") && action !== "tasks.list" && action !== "timeEntries.listForUser" &&
        administers(row.role) && Object.keys(query).every(key => paging.has(key)) &&
        Number(query.page ?? 1) === 1 && (action === "webhooks.list" || rows.length < size);
    if (!complete) return;
    for (let i = state[table].length - 1; i >= 0; i--) if (!ids.has(state[table][i].id)) state[table].splice(i, 1);
}
