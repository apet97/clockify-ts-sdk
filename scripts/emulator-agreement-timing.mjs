// Exercise real emulator POST/GET pairs with virtual time. The default and
// calibrated experiments are separate from the stateless HTTP benchmark.
import { recordedProfile } from "./emulator-agreement-recordings.mjs";

const actor = "9000".padStart(24, "0");
const modes = ["immediate", "upperBound"];
const zero = () => ({ compared: 0, atDispatch: 0, atReceipt: 0, compatible: 0 });
const summary = () => ({ creates: 0, reads: 0, misses: 0, firstReceiptMinMs: null, firstReceiptMaxMs: null,
    immediate: zero(), upperBound: zero() });
const valid = (value) => {
    if (!value) throw new Error("invalid visibility experiment");
};

function simulation(model, options, measured) {
    const api = model.createClockifyEmulator({ ...options, rateLimit: false,
        ...(measured && { readAfterWrite: "upper-bound" }) });
    const ids = new Map();
    const baseTime = api.now();
    const advance = async offset => api.advance(baseTime + offset - api.now());
    const replace = key => ids.get(key) ?? key;
    let target;
    return {
        async create(row) {
            await advance(row.observed.receivedMs);
            // A task can be linked to a project from a preceding trial. Map
            // projected foreign keys to this emulator's local generated IDs.
            const path = row.request.path.split("/").map(replace).join("/");
            const body = { ...row.request.body };
            for (const key of ["projectId", "taskId", "clientId"]) if (body[key]) body[key] = replace(body[key]);
            if (Array.isArray(body.tagIds)) body.tagIds = body.tagIds.map(replace);
            const response = await api.fetch(path, { method: "POST", body: JSON.stringify(body),
                headers: { "content-type": "application/json" } });
            const item = response.status === 201 ? await response.json() : undefined;
            target = item?.id ? { path: path + "/" + item.id, id: item.id } : undefined;
        },
        async at(row, timestamp) {
            if (!target) return;
            await advance(timestamp);
            const response = await api.fetch(target.path);
            if (response.headers.get("X-Clockify-Emulator") === "unknown") return;
            if (response.status === 200) {
                const same = (await response.json())?.id === target.id;
                if (same) ids.set(row.request.path.split("/").at(-1), target.id);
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
    const options = { role, plan, region, tokenType, workspaceId, userId: actor, ...recordedProfile(run, workspace.settings) };
    valid(options.settings && Object.keys(options.settings).length);
    const engines = { immediate: simulation(model, options, false), upperBound: simulation(model, options, true) };
    let resource;
    let previous = 0;
    let post;
    for (const [index, row] of run.rows.entries()) {
        if (!["visibility-create", "visibility-read"].includes(row.case)) continue;
        const { sentMs, receivedMs } = row.observed;
        valid(row.role === role && row.plan === plan && row.settings === workspace.settings &&
            Number.isSafeInteger(sentMs) && Number.isSafeInteger(receivedMs) && sentMs >= previous && receivedMs >= sentMs);
        previous = receivedMs;
        if (row.case === "visibility-create") {
            resource = actionFor(row).split(".")[0];
            valid(row.method === "POST" && row.status === 201 && !post);
            for (const engine of Object.values(engines)) await engine.create(row);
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
        details.set(index, { resource, createRow: post.index, visible,
            dispatchMs: sentMs - fromCreate, receiptMs: receivedMs - fromCreate, ...predictions });
        if (visible) post = undefined;
    }
    valid(details.size && !post);
    return details;
}

export function recordVisibility(report, details) {
    for (const trial of details.values()) {
        const group = report[trial.resource] ??= summary();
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
