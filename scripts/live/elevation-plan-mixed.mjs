import { failRun, runElevation } from "./elevation.mjs";

await runElevation("plan", "mixed", async ({ clients, workspaceId, workspace, prefix, mark, last, calls }) => {
    const owner = clients.owner.workspace(workspaceId);
    const interval = { start: "2026-11-19T18:00:00Z", end: "2026-11-19T18:15:00Z" };
    const cleanup = new Set();
    try {
        mark("mixed-setup");
        const create = async (label) => {
            const entry = await owner.timeEntries.create({ ...interval, description: prefix + label, billable: false });
            cleanup.add(entry.id);
            return entry;
        };
        const a = await create("edit");
        const b = await create("remove");
        const c = await create("retain");
        const ws = owner.withContext({ role: "owner", plan: workspace.featureSubscriptionType,
            settings: workspace.workspaceSettings, userId: a.userId });
        mark("mixed-reads");
        const before = calls();
        const plan = await ws.plan([
            { key: prefix + "changed", action: "timeEntries.update", path: { timeEntryId: a.id },
                patch: { description: prefix + "changed" } },
            { key: prefix + "deleted", action: "timeEntries.delete", path: { timeEntryId: b.id } },
            { key: prefix + "noop", action: "timeEntries.update", path: { timeEntryId: c.id },
                patch: { description: c.description } },
        ]);
        if (calls() - before !== 3 || plan.counts.mutations !== 2 || plan.counts.unchanged !== 1 ||
            plan.counts.updates !== 1 || plan.counts.deletes !== 1) throw new Error("incorrect_diff");
        mark("mixed-apply");
        const applied = await ws.apply(plan, {
            budget: 2,
            onProgress(row) {
                if (row.status === "applied" && row.action === "timeEntries.delete") cleanup.delete(b.id);
            },
        });
        if (!applied.complete || applied.applied !== 2 || applied.unchanged !== 1) throw new Error("mixed_apply_failed");
        mark("mixed-replay");
        const replayed = await ws.apply(JSON.parse(JSON.stringify(plan)), { budget: 2 });
        if (replayed.skipped !== 2 || replayed.unchanged !== 1 || replayed.applied !== 0) throw new Error("mixed_replay_failed");
        mark("mixed-verify");
        const rows = await ws.timeEntries.listForUser({ userId: a.userId, description: prefix, "page-size": 50 });
        const edited = rows.find((entry) => entry.id === a.id);
        if (!rows.some((entry) => entry.id === c.id && entry.description === c.description)
            || rows.some((entry) => entry.id === b.id) || edited?.description !== prefix + "changed"
            || edited.billable !== false || Date.parse(edited.timeInterval.end) !== Date.parse(interval.end)) {
            throw new Error("mixed_state_mismatch");
        }
        last().observed = "one-update-one-delete-one-unchanged";
        console.info("Confirmed one update, one delete, one unchanged entry and replay with zero writes.");
    } finally {
        mark("cleanup");
        for (const timeEntryId of cleanup) if (timeEntryId) await owner.timeEntries.delete({ timeEntryId });
    }
}).catch(failRun);
