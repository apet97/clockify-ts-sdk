import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { createClockifyLag } from "../lag.js";
import { MemoryPlanJournal, resolveMutation, type PlanJournal } from "../plan.js";

const lag = createClockifyLag({ scale: 0 });

function twin() {
    const local = createClockifyEmulator({ rateLimit: false });
    const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false });
    const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
    const writes = () => local.requests.filter((r) => r.method !== "GET");
    return { local, ws, writes };
}

/** A worker's view of a shared store that stops just before it writes a create's candidate, until released. */
function pausedBeforeCandidate(store: PlanJournal) {
    let reached!: () => void;
    let release!: () => void;
    const paused = new Promise<void>((resolve) => { reached = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const journal: PlanJournal = {
        read: (key) => store.read(key),
        compareAndSet: async (key, revision, next) => {
            if (next.candidate !== undefined) {
                reached();
                await gate;
            }
            return store.compareAndSet(key, revision, next);
        },
    };
    return { journal, paused, release };
}

describe("two workers sharing one journal", () => {
    async function race() {
        const { local, ws, writes } = twin();
        local.inject({ kind: "disconnect-after-write", operation: "projects.create", remaining: 1 });
        const plan = await ws.plan([{ action: "projects.create", key: "alpha", body: { name: "Alpha" } }]);
        const store = new MemoryPlanJournal();
        const first = pausedBeforeCandidate(store);
        // The first worker sends, loses the answer, reads back and stops before it offers the candidate.
        const slow = ws.apply(plan, { budget: 1, lag, journal: first.journal });
        await first.paused;
        const alpha = local.state.projects.find((row) => row.name === "Alpha")!.id;
        return { ws, plan, store, first, slow, alpha, writes };
    }

    it("lets the worker that loses the race to offer the same candidate adopt it", async () => {
        const { ws, plan, store, first, slow, alpha, writes } = await race();
        // The second worker reads the same record back and offers the same candidate first.
        const fast = await ws.apply(plan, { budget: 1, lag, journal: store });
        first.release();
        const late = await slow;
        for (const result of [fast, late]) {
            expect(result.complete).toBe(false);
            expect(result.results[0]).toMatchObject({ status: "reconcile", candidate: alpha, record: { state: "reconcile", candidate: alpha } });
        }
        expect(late.results[0]!.record).toEqual(fast.results[0]!.record);
        expect(writes()).toHaveLength(1);
    });

    it("keeps the conflict when the record was settled differently meanwhile", async () => {
        const { plan, store, first, slow, writes } = await race();
        const key = plan.items[0]!.journalKey;
        // Someone checked Clockify and rejected the create before the paused worker offered its candidate.
        await resolveMutation(store, key, (await store.read(key))!, { outcome: "not-applied" });
        first.release();
        await expect(slow).rejects.toMatchObject({ name: "PlanJournalError", code: "conflict" });
        expect(await store.read(key)).toMatchObject({ state: "failed" });
        expect(writes()).toHaveLength(1);
    });
});
