import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import { createSync } from "@apet97/clockify115-sdk/sync";
import { createSQLiteAdapter } from "@apet97/clockify115-sdk/sync-sqlite";

import { failRun, runElevation } from "./elevation.mjs";

const fields = new Set([
    "archived", "memberships", "assigneeIds", "customFields", "userGroupIds", "roles", "settings", "tagIds",
    "customFieldValues", "workspaceSettings", "timeInterval", "duration", "estimate", "hourlyRate", "costRate",
    "tasks", "status", "currencies", "clientId", "currencyId", "amount", "isLocked", "features", "userIds",
]);

// Distinguish a real content change from a list returned in a different order, without recording any raw value.
function compare(previous, current) {
    const observations = new Map();
    for (const row of current.records) {
        const old = previous.records.find((r) => r.id === row.id && r.kind === row.kind)?.data;
        if (!old) continue;
        for (const key of new Set([...Object.keys(old), ...Object.keys(row.data)])) {
            const a = old[key];
            const b = row.data[key];
            if (isDeepStrictEqual(a, b)) continue;
            const order = Array.isArray(a) && Array.isArray(b) &&
                isDeepStrictEqual(a.map((x) => JSON.stringify(x)).sort(), b.map((x) => JSON.stringify(x)).sort());
            const label = [row.kind, fields.has(key) ? key : "other", order ? "order" : "content"].join("-");
            observations.set(label, (observations.get(label) ?? 0) + 1);
        }
    }
    return Array.from(observations, ([label, count]) => label + "-" + count).sort().join("_") || "no-field-drift";
}

await runElevation("sync", "stability", async ({ clients, workspaceId, mark, last }) => {
    const db = new DatabaseSync(":memory:");
    try {
        const engine = createSync(clients.owner.workspace(workspaceId), createSQLiteAdapter(db));
        mark("first-read");
        await engine.full();
        const initial = await engine.snapshot();
        mark("second-read");
        const result = await engine.reconcile();
        const details = compare(initial, await engine.snapshot());
        last().observed = "updates-" + result.updated.length + "-" + details;
        console.info("Read-only comparison", initial.records.length, result.total, last().observed);
        if (result.created.length || result.removed.length || result.updated.length) throw new Error("read_drift");
    } finally {
        db.close();
    }
}).catch(failRun);
