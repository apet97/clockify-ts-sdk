import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { createClockifyLag } from "../lag.js";
import { MemoryPlanJournal, type WorkspaceChange } from "../plan.js";

type Fault = "none" | "503-before" | "429" | "lost-after-commit";
const lag = createClockifyLag({ scale: 0 });

/** Same-body creates, identical records made before the plan, and a fault per POST attempt. `part` is the part of a second in both times. */
async function run(pre: number, creates: number, faults: readonly Fault[], part: string) {
    const local = createClockifyEmulator({ rateLimit: false });
    let attempt = 0;
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        const isCreate = request.method === "POST" && new URL(request.url).pathname.endsWith("/time-entries");
        if (!isCreate) return local.fetch(request);
        const fault = faults[attempt++] ?? "none";
        if (fault === "503-before") return Response.json({ message: "Unavailable", code: 503 }, { status: 503 });
        // A 429 from something in front of Clockify: Clockify's own refusal is resent and covered in plan-recovery.
        if (fault === "429") return Response.json({ message: "Rate exceeded", code: 429 }, { status: 429 });
        const response = await local.fetch(request);
        if (fault === "lost-after-commit") throw new TypeError("fetch failed");
        return response;
    };
    const client = createClockifyClient({ apiKey: "offline", fetch, retryPolicy: false });
    const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
    const body = {
        start: `2026-02-01T10:00:00${part}Z`, end: `2026-02-01T11:00:00${part}Z`, description: "standup", projectId: String(local.state.projects[2]!.id),
    };
    const old = new Set<string>();
    const setup = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false }).workspace(local.workspaceId);
    for (let i = 0; i < pre; i++) old.add(String((await setup.timeEntries.create(body)).id));
    const changes = Array.from({ length: creates }, (_, i) => ({ action: "timeEntries.create", key: `s${i}`, body }) as WorkspaceChange);
    const plan = await ws.plan(changes);
    const journal = new MemoryPlanJournal();
    let result = await ws.apply(plan, { budget: creates, lag, journal });
    for (let tries = 0; !result.complete && tries < 8; tries++) {
        result = await ws.apply(plan, { budget: creates, lag, journal, recoverPending: true });
    }
    const rows = local.state.entries.filter((row) => row.description === "standup");
    return { result, rows, old };
}

describe("create read-back over fault orderings", () => {
    it("never adopts a pre-existing or sibling record and never makes more records than creates", async () => {
        const fault = fc.constantFrom<Fault>("none", "503-before", "429", "lost-after-commit");
        await fc.assert(fc.asyncProperty(
            fc.integer({ min: 0, max: 2 }), fc.integer({ min: 1, max: 3 }), fc.array(fault, { maxLength: 8 }), fc.constantFrom("", ".000", ".500", ".999"),
            async (pre, creates, faults, part) => {
                const { result, rows, old } = await run(pre, creates, faults, part);
                const ids = result.results.flatMap((row) => row.entityId === undefined ? [] : [String(row.entityId)]);
                expect(ids.filter((id) => old.has(id))).toEqual([]);
                expect(new Set(ids).size).toBe(ids.length);
                const made = rows.filter((row) => !old.has(String(row.id))).map((row) => String(row.id));
                expect(made.length).toBeLessThanOrEqual(creates);
                for (const id of ids) expect(made).toContain(id);
                // A candidate is offered, never adopted: it is always a record made since the plan.
                for (const row of result.results) if (row.candidate !== undefined) {
                    expect(row.status).toBe("reconcile");
                    expect(made).toContain(String(row.candidate));
                }
                if (result.complete) expect(made.sort()).toEqual([...ids].sort());
            },
        ), { numRuns: 60 });
    }, 180_000);
});
