import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MutationPlanError } from "@apet97/clockify115-sdk/plan";

import { openJournal } from "../../examples/plan-journal.mjs";
import { failRun, runElevation } from "./elevation.mjs";

await runElevation("plan", "resume", async ({ clients, workspaceId, workspace, prefix, mark, calls, last }) => {
    const total = 52;
    const crashAt = 17;
    const base = clients.owner.workspace(workspaceId);
    mark("plan-user");
    const users = await base.users.list({ "include-roles": true, "page-size": 50 });
    const [user, ...other] = users.filter((u) => u.roles?.some((r) => r.role === "WORKSPACE_OWN"));
    if (!user?.id || other.length) throw new Error("owner_not_confirmed");
    const context = { role: "owner", plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings, userId: user.id };
    const ws = base.withContext(context);
    const changes = Array.from({ length: total }, (_, index) => ({
        action: "timeEntries.create", key: prefix + "item-" + index,
        body: {
            start: new Date(Date.UTC(2026, 11, 3, 9, 3 * index)).toISOString(),
            end: new Date(Date.UTC(2026, 11, 3, 9, 3 * index + 2)).toISOString(),
            description: prefix + "item-" + index,
        },
    }));
    const read = () => ws.timeEntries.listForUser({ userId: user.id, description: prefix, "page-size": 200 });
    const directory = mkdtempSync(join(tmpdir(), "clockify-plan-"));
    const database = join(directory, "journal.db");
    let journal = openJournal(database);
    const observedIds = new Set();
    const crash = new Error("simulated_crash");
    try {
        const before = calls();
        const plan = await ws.plan(changes);
        if (plan.counts.mutations !== total || plan.counts.restricted !== 0 || before !== calls()) throw new Error("invalid_diff");
        try {
            await ws.apply(plan, { budget: total - 1, journal });
            throw new Error("missing_budget_check");
        } catch (error) {
            if (!(error instanceof MutationPlanError) || error.code !== "budget" || before !== calls()) throw error;
            last().observed = "no-plan-writes-and-budget-refused";
        }
        const saved = JSON.stringify(plan);
        mark("initial-apply");
        try {
            await ws.apply(plan, {
                budget: total, journal, onProgress(item) {
                    if (item.status !== "applied" || !item.entityId) throw new Error("create_failed");
                    observedIds.add(item.entityId);
                    if (item.position === crashAt) throw crash;
                },
            });
            throw new Error("interruption_not_triggered");
        } catch (error) {
            if (error !== crash || observedIds.size !== crashAt) throw error;
            last().observed = "interrupted-after-17";
        }
        journal.close();
        journal = openJournal(database);
        mark("resumed-apply");
        const resumed = await base.withContext(context).apply(JSON.parse(saved), {
            budget: total, journal,
            onProgress(item) { if (item.entityId) observedIds.add(item.entityId); },
        });
        if (!resumed.complete || resumed.applied !== total - crashAt || resumed.skipped !== crashAt) {
            throw new Error("resume_failed");
        }
        const applied = calls();
        const repeated = await ws.apply(plan, { budget: total, journal });
        if (calls() !== applied || repeated.skipped !== total) throw new Error("non_idempotent_apply");
        mark("plan-verify");
        const entries = (await read()).filter((row) => row.description?.startsWith(prefix));
        const names = new Set(entries.map((e) => e.description));
        if (entries.length !== total || observedIds.size !== total || entries.some((e) => !observedIds.has(e.id))
            || changes.some((change) => !names.has(change.body.description))) throw new Error("duplicate_or_missing_entry");
        last().observed = "52-unique-entries-zero-replay-writes";
        console.info("Verified 52 unique entries, 17 skipped on resume, 35 remaining, zero writes on second replay.");
    } finally {
        journal.close();
        rmSync(directory, { recursive: true, force: true });
        mark("cleanup");
        const owned = (await read()).filter((row) => row.description?.startsWith(prefix) && row.userId === user.id);
        for (const entry of owned) await ws.timeEntries.delete({ timeEntryId: entry.id });
        if ((await read()).some((row) => row.description?.startsWith(prefix))) throw new Error("cleanup_incomplete");
    }
}).catch(failRun);
