// Exercise real emulator POST/GET pairs with virtual time. The default and
// calibrated experiments are separate from the stateless HTTP benchmark.
import { parseReadAfterWrite } from "../testkit/emulator-timing.mjs";
import { recordedProfile } from "./emulator-agreement-recordings.mjs";

const writers = ["owner", "team_manager", "project_manager", "member"];
const localId = role => String(9000 + writers.indexOf(role)).padStart(24, "0");
const localRoster = () => writers.slice(1).map(role => ({
    id: localId(role), name: "Timing " + role, status: "ACTIVE",
    roles: role === "member" ? [] : [{ role: role.toUpperCase() }],
}));
const modes = ["immediate", "upperBound"];
const zero = () => ({ compared: 0, atDispatch: 0, atReceipt: 0, compatible: 0 });
const summary = () => ({ creates: 0, reads: 0, misses: 0, firstReceiptMinMs: null, firstReceiptMaxMs: null,
    immediate: zero(), upperBound: zero() });
const valid = (value) => {
    if (!value) throw new Error("invalid visibility experiment");
};

function simulation(model, options, measured, actorMode) {
    const api = model.createClockifyEmulator({ ...options, rateLimit: false,
        ...(measured && { readAfterWrite: actorMode ? "actor-upper-bound" : "upper-bound" }) });
    const ids = new Map();
    const baseTime = api.now();
    const advance = async offset => api.advance(baseTime + offset - api.now());
    const replace = key => ids.get(key) ?? key;
    let target;
    return {
        async create(row) {
            await advance(row.observed.receivedMs);
            target = undefined;
            // IDs in this recording are revealed by the POST response. Use
            // only the writer label and our own preassigned roster instead.
            const userId = localId(row.role);
            const writer = row.role === "owner" ? api : api.asUser?.(userId, { settings: options.settings });
            if (!writer) return;
            // A task can be linked to a project from a preceding trial. Map
            // projected foreign keys to this emulator's local generated IDs.
            const path = row.request.path.split("/").map(replace).join("/");
            const body = { ...row.request.body };
            for (const key of ["projectId", "taskId", "clientId"]) if (body[key]) body[key] = replace(body[key]);
            if (Array.isArray(body.tagIds)) body.tagIds = body.tagIds.map(replace);
            const response = await writer.fetch(path, { method: "POST", body: JSON.stringify(body),
                headers: { "content-type": "application/json" } });
            const item = response.status === 201 ? await response.json() : undefined;
            if (!item?.id) return;
            if (actorMode) valid(item.userId === userId && item.description === body.description);
            target = { path: path + "/" + item.id, id: item.id, userId };
        },
        async at(row, timestamp) {
            if (!target) return;
            await advance(timestamp);
            const response = await api.fetch(target.path);
            if (response.headers.get("X-Clockify-Emulator") === "unknown") return;
            if (response.status === 200) {
                const item = await response.json();
                const same = item?.id === target.id;
                if (actorMode) valid(same && item.userId === target.userId);
                else if (same) ids.set(row.request.path.split("/").at(-1), target.id);
                return same;
            }
            if (response.status === 404 || (response.status === 400 && (await response.json())?.code === 501)) return false;
        },
    };
}

// The server's actual lookup lies somewhere inside the GET interval. Query
// both ends even if the live request missed. Never choose the emulator clock
// based on the response under test.
export async function visibilityTrial(model, run, actionFor) {
    const details = new Map();
    const workspace = run.rows[0];
    valid(run.feature === "testkit-timing" && workspace.role === "owner" &&
        actionFor(workspace) === "workspaces.get" && workspace.status === 200);
    const { role, plan, region, tokenType } = workspace;
    const workspaceId = workspace.request.path.split("/")[2];
    valid(/^0{20}\d{4}$/.test(workspaceId));
    const actorMode = run.rows[2]?.case === "visibility-roster";
    if (actorMode) {
        const [, listeners, roster] = run.rows;
        valid(actionFor(listeners) === "webhooks.list" && listeners.status === 200 && listeners.response === null &&
            actionFor(roster) === "users.list" && roster.role === role && roster.status === 200 && roster.response === null &&
            roster.lastPage === true && !writers.some(writer => localId(writer) === workspaceId));
    }
    const options = { role, plan, region, tokenType, workspaceId, userId: localId(role), ...recordedProfile(run, workspace.settings),
        ...(actorMode && { seed: { users: localRoster() } }) };
    valid(options.settings && Object.keys(options.settings).length);
    const engines = { immediate: simulation(model, options, false, actorMode), upperBound: simulation(model, options, true, actorMode) };
    let resource;
    let previous = 0;
    let post;
    let created = 0;
    for (const [index, row] of run.rows.entries()) {
        if (!["visibility-create", "visibility-read"].includes(row.case)) continue;
        const { sentMs, receivedMs } = row.observed;
        const writer = actorMode && row.case === "visibility-create" ? writers[created % writers.length] : role;
        valid(row.role === writer && row.plan === plan && row.settings === workspace.settings &&
            Number.isSafeInteger(sentMs) && Number.isSafeInteger(receivedMs) && sentMs >= previous && receivedMs >= sentMs);
        previous = receivedMs;
        if (row.case === "visibility-create") {
            resource = actionFor(row).split(".")[0];
            valid(row.method === "POST" && !post && (!actorMode || resource === "timeEntries"));
            for (const engine of Object.values(engines)) await engine.create(row);
            valid(row.status === 201);
            created++;
            post = { row, index };
            continue;
        }
        valid(post && row.method === "GET" && row.request.path === post.row.request.path + "/" + post.row.response.id);
        const predictions = {};
        for (const mode of modes) {
            const dispatched = await engines[mode].at(row, sentMs);
            const received = await engines[mode].at(row, receivedMs);
            predictions[mode] = { dispatched, received };
        }
        const visible = row.status === 200 && row.response?.id === post.row.response.id;
        valid(visible || row.status === 404 || (row.status === 400 && row.code === 501));
        const fromCreate = post.row.observed.receivedMs;
        details.set(index, { resource, ...(actorMode && { writer: post.row.role }), createRow: post.index, visible,
            dispatchMs: sentMs - fromCreate, receiptMs: receivedMs - fromCreate, ...predictions });
        if (visible) post = undefined;
    }
    valid(details.size && !post);
    // Verify all actor bindings, successful readbacks and owner cleanups
    // after the simulation. None of those outcomes select a local writer.
    if (actorMode) parseReadAfterWrite(run);
    return details;
}

export function recordVisibility(report, details) {
    for (const trial of details.values()) {
        const key = trial.writer ? trial.resource + "/" + trial.writer : trial.resource;
        const group = report[key] ??= summary();
        group.reads++;
        // Completed captures have exactly one successful GET per creation.
        if (trial.visible) {
            group.creates++;
            group.firstReceiptMinMs = Math.min(group.firstReceiptMinMs ?? Infinity, trial.receiptMs);
            group.firstReceiptMaxMs = Math.max(group.firstReceiptMaxMs ?? 0, trial.receiptMs);
        } else group.misses++;
        for (const mode of modes) {
            const { dispatched, received } = trial[mode];
            if (dispatched === undefined || received === undefined) continue;
            const count = group[mode];
            count.compared++;
            if (dispatched === trial.visible) count.atDispatch++;
            if (received === trial.visible) count.atReceipt++;
            if (dispatched === trial.visible || received === trial.visible) count.compatible++;
        }
    }
}
