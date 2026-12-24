import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { createClockifyEmulator, type ClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { getStableErrorCode } from "../errors.js";
import { planDigest } from "../internal/plan-digest.js";
import { reconcilePlan } from "../internal/plan-report.js";
import { createClockifyLag } from "../lag.js";
import {
    createSQLitePlanJournal, describePlan, MemoryPlanJournal, resolveMutation, type PlanJournal, type PlanProgress, type WorkspaceChange,
    type WorkspacePlan,
} from "../plan.js";

const lag = createClockifyLag({ scale: 0 });
const entry = (description: string, projectId: string) => ({
    action: "timeEntries.create", key: "entry-" + description,
    body: { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", description, projectId },
}) as const;

/** Requests the twin has not answered yet. Fake time waits for them. */
let inFlight = 0;

/**
 * Moves fake time on, a second at a time, until the promise settles. Fake time moves only between requests, while a
 * fake timer (a pause before a resend) is waiting. While a request is in flight, or a module loads on first use, the
 * work is real: the helper gives the event loop a turn instead, so a slow machine cannot use up fake time.
 */
async function settled<T>(pending: Promise<T>): Promise<T> {
    let done = false;
    void pending.finally(() => { done = true; }).catch(() => undefined);
    while (!done) {
        if (inFlight === 0 && vi.getTimerCount() > 0) await vi.advanceTimersByTimeAsync(1_000);
        else await new Promise((resolve) => setImmediate(resolve));
    }
    return pending;
}

function twin(fetch?: (local: ClockifyEmulator) => typeof globalThis.fetch) {
    const local = createClockifyEmulator({ rateLimit: false });
    const send = fetch ? fetch(local) : local.fetch;
    const counted: typeof globalThis.fetch = async (input, init) => {
        inFlight++;
        try {
            return await send(input, init);
        } finally {
            inFlight--;
        }
    };
    const client = createClockifyClient({ apiKey: "offline", fetch: counted, retryPolicy: false });
    const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
    const writes = () => local.requests.filter((r) => r.method !== "GET");
    return { local, client, ws, writes };
}

/** Let the twin commit the first matching write, then lose the answer the way a client timeout does. */
function timeoutAfterCommit(action: string) {
    return (local: ClockifyEmulator): typeof globalThis.fetch => {
        let armed = true;
        return async (input, init) => {
            const response = await local.fetch(input, init);
            if (armed && local.requests.at(-1)?.action === action) {
                armed = false;
                throw new DOMException("The write deadline passed.", "TimeoutError");
            }
            return response;
        };
    };
}

/** The caller's decision after checking a create's candidate: it is this create's record. */
async function adopt(journal: PlanJournal, row: PlanProgress | undefined): Promise<string> {
    expect(row).toMatchObject({ status: "reconcile", candidate: expect.any(String) as unknown });
    await resolveMutation(journal, row!.journalKey, row!.record!, { outcome: "applied", entityId: row!.candidate! });
    return String(row!.candidate);
}

const renameTag = (tagId: string): WorkspaceChange => ({ action: "tags.update", key: "shared", path: { tagId }, patch: { name: "Shared" } });
const createTag = (): WorkspaceChange => ({ action: "tags.create", key: "shared", body: { name: "Shared" } });
const named = (rows: readonly { name?: unknown }[], name: string) => rows.filter((row) => row.name === name).length;

describe("approval text", () => {
    it("states exact effects, counting rate changes separately", async () => {
        const { local, ws, writes } = twin();
        const creates = Array.from({ length: 40 }, (_, i) => ({ action: "projects.create", key: `p${i}`, body: { name: `Project ${i}` } }) as const);
        const rates = local.state.projects.map((project, i) => ({
            action: "projects.update", key: `rate-${i}`, path: { projectId: String(project.id) }, patch: { hourlyRate: { amount: 9000 + i } },
        }) as const);
        const plan = await ws.plan([...creates, ...rates]);
        const text = describePlan(plan);
        expect(text.headline).toBe("This will create 40 projects and change 3 rates.");
        expect(text.lines[0]).toBe('Create project "Project 0"');
        expect(text.lines[40]).toBe(`Update project "Joined Project" (${local.state.projects[0]!.id}): hourlyRate none → {"amount":9000}`);
        const both = await ws.plan(local.state.projects.map((project, i) => ({
            action: "projects.update", key: `both-${i}`, path: { projectId: String(project.id) }, patch: { hourlyRate: { amount: 9000 }, costRate: { amount: 5000 } },
        })));
        expect(describePlan(both).headline).toBe("This will change 6 rates.");
        expect(describePlan({ items: [] }).headline).toBe("This will change nothing.");
        expect(writes()).toEqual([]);
    });
});

describe("recovering uncertain writes in the twin", () => {
    it("sends a refused entry again in a workspace without a bound user, as the README of 0.14.0 plans one", async () => {
        let refusals = 1;
        const { local, client, writes } = twin((twinOf) => async (input, init) => {
            const method = init?.method ?? (input instanceof Request ? input.method : "GET");
            if (method === "POST" && refusals-- > 0) return Response.json({ message: "Task is done", code: 501 }, { status: 400 });
            return twinOf.fetch(input, init);
        });
        const ws = client.workspace(local.workspaceId);
        const plan = await ws.plan([entry("refused once", String(local.state.projects[2]!.id))]);
        expect(plan.userId).toBeUndefined(); // the keys of a durable journal from 0.14.0 stay valid
        const result = await ws.apply(plan, { budget: 1, lag });
        expect(result.results.map((row) => [row.status, row.reason])).toEqual([["applied", undefined]]);
        expect(local.state.entries.filter((row) => row.description === "refused once")).toHaveLength(1);
        expect(writes()).toHaveLength(1);
        const sent = local.requests.length;
        expect(await ws.apply(plan, { budget: 1, lag })).toMatchObject({ complete: true, skipped: 1 });
        expect(local.requests).toHaveLength(sent); // a finished plan reads nobody's ID
    });

    it("settles an update after a 5xx by reading back, and leaves lost create answers to reconcile with a candidate, without resending", async () => {
        const { local, ws, writes } = twin(timeoutAfterCommit("timeEntries.create"));
        local.inject({ kind: "disconnect-after-write", operation: "projects.create", remaining: 1 });
        local.inject({ kind: "after-write", operation: "tags.update", status: 502, remaining: 1 });
        const open = local.state.projects[2];
        const changes: WorkspaceChange[] = [
            { action: "projects.create", key: "alpha", body: { name: "Alpha" } },
            { action: "projects.create", key: "beta", body: { name: "Beta" } },
            { action: "clients.create", key: "acme", body: { name: "Acme" } },
            { action: "tags.update", key: "rename", path: { tagId: local.fixtures.tag.id }, patch: { name: "Renamed" } },
            entry("billed work", String(open!.id)),
            { action: "timeEntries.delete", key: "drop", path: { timeEntryId: local.fixtures.entries.own.id } },
        ];
        const plan = await ws.plan(changes);
        const journal = new MemoryPlanJournal();
        const rows = new Map<string, PlanProgress>();
        const onProgress = (row: PlanProgress) => { if (row.status !== "skipped") rows.set(row.key, row); };
        let result = await ws.apply(plan, { budget: 6, lag, journal, onProgress, report: true });
        const adopted: string[] = [];
        for (let round = 0; !result.complete && round < 3; round++) {
            const row = result.results.at(-1);
            adopted.push(row!.key);
            await adopt(journal, row);
            result = await ws.apply(plan, { budget: 6, lag, journal, onProgress, report: true });
        }
        expect(result.complete).toBe(true);
        expect(adopted).toEqual(["alpha", "entry-billed work"]);
        expect([...rows.values()].map((r) => [r.key, r.status, r.resolution])).toEqual([
            ["alpha", "reconcile", undefined], ["beta", "applied", undefined], ["acme", "applied", undefined],
            ["rename", "applied", "read-back"], ["entry-billed work", "reconcile", undefined], ["drop", "applied", undefined],
        ]);
        expect(rows.get("alpha")!.candidate).toBe(local.state.projects.find((row) => row.name === "Alpha")!.id);
        expect(writes()).toHaveLength(6);
        expect(named(local.state.projects, "Alpha")).toBe(1);
        expect(local.state.entries.filter((row) => row.description === "billed work")).toHaveLength(1);
        expect(result.report).toMatchObject({ converged: true, counts: { match: 6, drift: 0, missing: 0, notApplied: 0, unknown: 0 } });

        // A further apply is a no-op and the report still converges.
        const again = await ws.apply(plan, { budget: 6, lag, journal, report: true });
        expect(again).toMatchObject({ complete: true, applied: 0, skipped: 6 });
        expect(writes()).toHaveLength(6);
        expect(again.report?.converged).toBe(true);
    });

    it("never adopts another client's identical create that appears after an uncertain answer (TLA-TS-01 V1)", async () => {
        // The counterexample: the POST is dropped with a 5xx, another client creates an identical
        // record, and the read-back finds exactly one new match.
        let foreign: string | undefined;
        let posts = 0;
        const { local, ws, writes } = twin((local) => async (input, init) => {
            const request = new Request(input, init);
            if (request.method === "POST" && new URL(request.url).pathname.endsWith("/clients") && ++posts === 1) {
                const other = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false }).workspace(local.workspaceId);
                foreign = String((await other.clients.create({ name: "Acme" })).id);
                return Response.json({ message: "Unavailable", code: 503 }, { status: 503 });
            }
            return local.fetch(request);
        });
        const plan = await ws.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        const journal = new MemoryPlanJournal();
        const result = await ws.apply(plan, { budget: 1, lag, journal, report: true });
        expect(result.complete).toBe(false);
        expect(result.results[0]).toMatchObject({ status: "reconcile", candidate: foreign, record: { state: "reconcile" } });
        expect(result.results[0]!.entityId).toBeUndefined();
        expect((await journal.read(plan.items[0]!.journalKey))?.state).toBe("reconcile");
        expect(result.report?.items[0]).toMatchObject({ verdict: "unknown", applied: { state: "reconcile" } });
        expect(named(local.state.clients, "Acme")).toBe(1);
        // Our POST was sent once and dropped; Clockify saw only the foreign create, and nothing is resent later.
        expect(posts).toBe(1);
        expect(writes()).toHaveLength(1);
        expect((await ws.apply(plan, { budget: 1, lag, journal })).results[0]).toMatchObject({ status: "reconcile", candidate: foreign });
        expect(posts).toBe(1);
    });

    it("never resends a create with a candidate after a re-plan counts the candidate as existing", async () => {
        const { local, ws, writes } = twin(timeoutAfterCommit("clients.create"));
        const changes = [{ action: "clients.create", key: "acme", body: { name: "Acme" } }] as const;
        const journal = new MemoryPlanJournal();
        const first = await ws.apply(await ws.plan(changes), { budget: 1, lag, journal });
        const landed = String(local.state.clients.find((row) => row.name === "Acme")!.id);
        expect(first.results[0]).toMatchObject({ status: "reconcile", candidate: landed });
        const replanned = await ws.plan(changes);
        expect(replanned.items[0]!.existing).toEqual([landed]);
        const again = await ws.apply(replanned, { budget: 1, lag, journal });
        expect(again.results[0]).toMatchObject({ status: "reconcile", candidate: landed, record: { state: "reconcile", candidate: landed } });
        expect(writes()).toHaveLength(1);
        expect(named(local.state.clients, "Acme")).toBe(1);
        // Rejecting the candidate is the caller's decision that this create did not land; only then may it be sent.
        await resolveMutation(journal, again.results[0]!.journalKey, again.results[0]!.record!, { outcome: "not-applied" });
        expect(await journal.read(again.results[0]!.journalKey)).toMatchObject({ state: "failed" });
    });

    it("reads a re-planned uncertain create back against the snapshot taken when it was reserved", async () => {
        const { local, ws, writes } = twin(timeoutAfterCommit("clients.create"));
        const changes = [{ action: "clients.create", key: "acme", body: { name: "Acme" } }] as const;
        const journal = new MemoryPlanJournal();
        const first = await ws.apply(await ws.plan(changes), { budget: 1, lag, journal, readBack: false });
        expect(first.results[0]).toMatchObject({ status: "reconcile", record: { baseline: [] } });
        expect(first.results[0]!.candidate).toBeUndefined();
        const landed = String(local.state.clients.find((row) => row.name === "Acme")!.id);
        // The new plan counts our own record as existing; against it alone the search would come back
        // empty and the create would be sent again.
        const replanned = await ws.plan(changes);
        expect(replanned.items[0]!.existing).toEqual([landed]);
        expect((await ws.apply(replanned, { budget: 1, lag, journal })).results[0]).toMatchObject({ status: "reconcile", candidate: landed });
        expect(writes()).toHaveLength(1);
    });

    it("sends a create once more only after a settled search confirms the first attempt is absent", async () => {
        const { local, ws, writes } = twin();
        local.inject({ kind: "before-write", operation: "clients.create", status: 503, remaining: 1 });
        const plan = await ws.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        const result = await ws.apply(plan, { budget: 1, lag, report: true });
        expect(result.results[0]).toMatchObject({ status: "applied" });
        expect(writes()).toHaveLength(2);
        expect(named(local.state.clients, "Acme")).toBe(1);
        expect(result.report?.items[0]).toMatchObject({ verdict: "match", applied: { state: "committed" } });
    });

    // Clockify answers 403 with code 4005, and a read of the entry does not show the approval (entry_approved in error-codes.ts).
    it("ends a change that Clockify refused twice as failed, names the reason and goes on with a plan without it", async () => {
        const { local, ws, writes } = twin();
        const { id: projectId } = await ws.projects.create({ name: "Right" });
        const made: string[] = [];
        for (const day of ["01", "08", "14"]) {
            const times = { start: `2026-12-${day}T08:00:00Z`, end: `2026-12-${day}T10:00:00Z` };
            made.push((await ws.timeEntries.create({ ...times, description: day, billable: false })).id!);
        }
        const { id: approvalRequestId } = await ws.approvals.submit({ period: "WEEKLY", periodStart: "2026-12-07T00:00:00Z" });
        await ws.approvals.updateStatus({ approvalRequestId: approvalRequestId!, state: "APPROVED" });
        const changes = made.map((timeEntryId, i) => ({ action: "timeEntries.update", key: `move-${i}`, path: { timeEntryId }, patch: { projectId } }) as const);
        const plan = await ws.plan(changes);
        const journal = new MemoryPlanJournal();
        for (let run = 0; run < 2; run++) {
            const { complete, results } = await ws.apply(plan, { budget: 3, lag, journal });
            expect([complete, results.map(({ status }) => status)]).toEqual([false, [run ? "skipped" : "applied", "failed"]]);
            expect(results[1]).toMatchObject({ record: { state: "failed" }, reason: "Clockify did not apply it in two attempts." });
            expect(getStableErrorCode(results[1]!.error)).toBe("entry_approved");
        }
        expect(writes().filter((r) => r.action === "timeEntries.update")).toHaveLength(5);
        const rest = await ws.plan([changes[0]!, changes[2]!]);
        expect(await ws.apply(rest, { budget: 2, lag, journal })).toMatchObject({ complete: true });
        expect(made.map((id) => local.state.entries.find((row) => row.id === id)!.projectId === projectId)).toEqual([true, false, true]);
    });

    it("never takes an identical record that existed before the plan as the result of an uncommitted create", async () => {
        const { local, ws, writes } = twin();
        const projectId = String(local.state.projects[2]!.id);
        const twinEntry = entry("duplicate", projectId);
        const old = await ws.timeEntries.create(twinEntry.body);
        local.inject({ kind: "before-write", operation: "timeEntries.create", status: 503, remaining: 1 });
        const plan = await ws.plan([twinEntry]);
        expect(plan.items[0]!.existing).toEqual([old.id]);
        const result = await ws.apply(plan, { budget: 1, lag, report: true });
        expect(result.results[0]).toMatchObject({ status: "applied" });
        expect(result.results[0]!.entityId).not.toBe(old.id);
        expect(local.state.entries.filter((row) => row.description === "duplicate")).toHaveLength(2);
        expect(result.report).toMatchObject({ converged: true, counts: { match: 1 } });
        expect(result.report!.items[0]!.applied.entityId).toBe(result.results[0]!.entityId);
        expect(writes().filter((r) => r.action === "timeEntries.create")).toHaveLength(3);
    });

    it("offers the new record, never the pre-existing twin, as a committed create's candidate, without resending", async () => {
        const { local, ws, writes } = twin();
        const projectId = String(local.state.projects[2]!.id);
        const twinEntry = entry("duplicate", projectId);
        const old = await ws.timeEntries.create(twinEntry.body);
        local.inject({ kind: "disconnect-after-write", operation: "timeEntries.create", remaining: 1 });
        const plan = await ws.plan([twinEntry]);
        const result = await ws.apply(plan, { budget: 1, lag, report: true });
        expect(result.results[0]).toMatchObject({ status: "reconcile" });
        const fresh = local.state.entries.find((row) => row.description === "duplicate" && row.id !== old.id)!;
        expect(result.results[0]!.candidate).toBe(fresh.id);
        expect(writes()).toHaveLength(2);
        expect(local.state.entries.filter((row) => row.description === "duplicate")).toHaveLength(2);
    });

    it("resends a create Clockify refused for its own rate limit within the write deadline, then leaves it to apply again", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        vi.spyOn(Math, "random").mockReturnValue(0);
        try {
            const { local, ws, writes } = twin();
            const plan = await ws.plan([entry("refused", String(local.state.projects[2]!.id))]);
            // Refused on every send: pauses of 1, 2, 4, 8 and 10 s fit in the 30 s write deadline, the next 10 s does not.
            local.inject({ kind: "clockify-429", operation: "timeEntries.create", remaining: 6 });
            const journal = new MemoryPlanJournal();
            expect((await settled(ws.apply(plan, { budget: 1, lag, journal }))).results[0]).toMatchObject({ status: "failed" });
            expect(writes()).toHaveLength(6);
            expect(local.state.entries.filter((row) => row.description === "refused")).toHaveLength(0);
            // Nothing was applied, so the item was released: applying again sends it once more.
            expect((await settled(ws.apply(plan, { budget: 1, lag, journal }))).results[0]).toMatchObject({ status: "applied" });
            expect(writes()).toHaveLength(7);
            expect(local.state.entries.filter((row) => row.description === "refused")).toHaveLength(1);
        } finally {
            vi.restoreAllMocks();
            vi.useRealTimers();
        }
    });

    it("resends within the write deadline the same way when each request takes real time", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        vi.spyOn(Math, "random").mockReturnValue(0);
        try {
            // Each request waits 300 turns of the real event loop, as a loaded machine makes it wait.
            const { local, ws, writes } = twin((local) => async (input, init) => {
                for (let turn = 0; turn < 300; turn++) await new Promise((resolve) => setImmediate(resolve));
                return local.fetch(input, init);
            });
            const plan = await ws.plan([entry("slow", String(local.state.projects[2]!.id))]);
            local.inject({ kind: "clockify-429", operation: "timeEntries.create", remaining: 6 });
            const result = await settled(ws.apply(plan, { budget: 1, lag, journal: new MemoryPlanJournal() }));
            expect(result.results[0]).toMatchObject({ status: "failed" });
            expect(writes()).toHaveLength(6);
        } finally {
            vi.restoreAllMocks();
            vi.useRealTimers();
        }
    });

    it("leaves a create answered by a 429 with another body to reconcile and never resends it", async () => {
        const { local, ws, writes } = twin((local) => async (input, init) => {
            const request = new Request(input, init);
            if (request.method === "POST") return Response.json({ message: "Rate exceeded" }, { status: 429 });
            return local.fetch(request);
        });
        const plan = await ws.plan([entry("proxied", String(local.state.projects[2]!.id))]);
        const result = await ws.apply(plan, { budget: 1, lag });
        expect(result.results[0]).toMatchObject({ status: "reconcile" });
        expect(writes()).toHaveLength(0);
    });

    it("resends a same-body create Clockify refused for its rate limit and does not give it a sibling's record", async () => {
        const { local, ws, writes } = twin();
        const projectId = String(local.state.projects[2]!.id);
        const first = entry("standup", projectId);
        const plan = await ws.plan([first, { ...first, key: "standup-2" }]);
        const result = await ws.apply(plan, {
            budget: 2, lag, report: true,
            onProgress: (item) => {
                if (item.position === 1) local.inject({ kind: "clockify-429", operation: "timeEntries.create", remaining: 1 });
            },
        });
        expect(result.complete).toBe(true);
        const [a, b] = result.results;
        expect(b).toMatchObject({ status: "applied" });
        expect(b!.entityId).not.toBe(a!.entityId);
        expect(local.state.entries.filter((row) => row.description === "standup")).toHaveLength(2);
        expect(writes()).toHaveLength(3);
        expect(result.report).toMatchObject({ converged: true, counts: { match: 2 } });
    });

    it("keeps an ambiguous match unresolved and never resends it", async () => {
        const projectId = (local: ClockifyEmulator) => String(local.state.projects[2]!.id);
        // The create lands twice (a duplicating proxy), then the answer is lost: two new records match.
        const { local, ws, writes } = twin((local) => {
            let armed = true;
            return async (input, init) => {
                const request = new Request(input, init);
                const response = await local.fetch(request.clone());
                if (armed && local.requests.at(-1)?.action === "timeEntries.create") {
                    armed = false;
                    await local.fetch(request);
                    throw new TypeError("fetch failed");
                }
                return response;
            };
        });
        const plan = await ws.plan([entry("duplicate", projectId(local))]);
        const result = await ws.apply(plan, { budget: 1, lag, report: true });
        expect(result.complete).toBe(false);
        expect(result.results[0]).toMatchObject({ status: "reconcile", reason: "More than one new record matches this create." });
        expect(writes()).toHaveLength(2);
        expect((await ws.apply(plan, { budget: 1, lag })).results[0]?.status).toBe("reconcile");
        expect(writes()).toHaveLength(2);
        expect(result.report).toMatchObject({ converged: false, counts: { unknown: 1 } });
    });

    it("recovers a pending create only once its reservation is older than the write deadline plus the lag wait (TLA-TS-01 V4)", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        onTestFinished(() => void vi.useRealTimers());
        const { local, ws, writes } = twin();
        const plan = await ws.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        const { journalKey, fingerprint } = plan.items[0]!;
        const journal = new MemoryPlanJournal();
        // A live worker reserved the create and may still be sending it.
        await journal.compareAndSet(journalKey, undefined, { revision: 1, fingerprint, state: "pending", reservedAt: Date.now() });
        vi.setSystemTime(Date.now() + 34_999);
        const early = await ws.apply(plan, { budget: 1, lag, journal, recoverPending: true });
        expect(early.results[0]).toMatchObject({
            status: "reconcile", record: { state: "pending" },
            reason: "A pending write may still have a live owner until its write deadline and the lag wait have passed.",
        });
        expect(writes()).toHaveLength(0);

        // 30 s write deadline + 5 s lag wait after the reservation, its owner can no longer be sending.
        vi.setSystemTime(Date.now() + 1);
        const late = await ws.apply(plan, { budget: 1, lag, journal, recoverPending: true });
        expect(late.results[0]).toMatchObject({ status: "applied" });
        expect(writes()).toHaveLength(1);
        expect(named(local.state.clients, "Acme")).toBe(1);
    });

    it("never recovers a pending record without a reservation time, and never sends past the write deadline", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        onTestFinished(() => void vi.useRealTimers());
        const { ws, writes } = twin();
        const plan = await ws.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        const { journalKey, fingerprint } = plan.items[0]!;
        const legacy = new MemoryPlanJournal();
        await legacy.compareAndSet(journalKey, undefined, { revision: 1, fingerprint, state: "pending" });
        vi.setSystemTime(Date.now() + 3_600_000);
        const result = await ws.apply(plan, { budget: 1, lag, journal: legacy, recoverPending: true });
        expect(result.results[0]).toMatchObject({
            status: "reconcile", reason: "A pending write without a reservation time may still have a live owner.",
        });
        expect(writes()).toHaveLength(0);

        // The check before sending outlasts the write deadline: the reservation is released unsent.
        const { local: slowLocal, ws: slowWs, writes: slowWrites } = twin((local) => async (input, init) => {
            const request = new Request(input, init);
            if (request.method === "GET" && new URL(request.url).pathname.endsWith("/clients")) vi.setSystemTime(Date.now() + 30_000);
            return local.fetch(request);
        });
        const slowPlan = await slowWs.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        const journal = new MemoryPlanJournal();
        const slow = await slowWs.apply(slowPlan, { budget: 1, lag, journal });
        expect(slow.results[0]).toMatchObject({ status: "failed", record: { state: "failed" } });
        expect(slowWrites()).toHaveLength(0);
        expect(named(slowLocal.state.clients, "Acme")).toBe(0);
    });

    it("refuses to send a create when a matching record appeared after review", async () => {
        const { local, ws, writes } = twin();
        const twinEntry = entry("late", String(local.state.projects[2]!.id));
        const plan = await ws.plan([twinEntry]);
        await ws.timeEntries.create(twinEntry.body);
        const journal = new MemoryPlanJournal();
        await expect(ws.apply(plan, { budget: 1, lag, journal })).rejects.toMatchObject({ code: "stale", key: twinEntry.key });
        expect(writes()).toHaveLength(1);
        // Nothing was sent, so the item is released rather than left to reconcile.
        expect((await journal.read(plan.items[0]!.journalKey))?.state).toBe("failed");
    });

    describe.each([
        ["Clockify refuses it for its rate limit", () => Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } })],
        ["its answer is lost and a read shows that it was not applied", () => Response.json({ message: "Service unavailable." }, { status: 503 })],
    ] as const)("a write that is sent again because %s", (_name, answer) => {
        it.each([
            ["update", { action: "timeEntries.update", patch: { billable: true } }],
            ["delete", { action: "timeEntries.delete" }],
        ] as const)("reads the record of the %s again first, and stops when a colleague changed it", async (_kind, change) => {
            const sent: string[] = [];
            const { local, ws } = twin((local) => async (input, init) => {
                const request = new Request(input, init);
                if (request.method !== "PUT" && request.method !== "DELETE") return local.fetch(request);
                sent.push(request.method);
                if (sent.length > 1) return local.fetch(request);
                row(local).description = "Written by a colleague";
                return answer();
            });
            const row = ({ state }: ClockifyEmulator) => state.entries.find(({ id }) => id === created.id)!;
            const { body } = entry("ours", String(local.state.projects[2]!.id));
            const created = await ws.timeEntries.create({ ...body, billable: false });
            const plan = await ws.plan([{ ...change, key: "edit", path: { timeEntryId: created.id! } }]);
            const journal = new MemoryPlanJournal();
            await expect(ws.apply(plan, { budget: 1, lag, journal })).rejects.toMatchObject({ code: "stale", key: "edit" });
            expect(sent).toHaveLength(1);
            expect(row(local)).toMatchObject({ description: "Written by a colleague", billable: false });
            expect((await journal.read(plan.items[0]!.journalKey))?.state).toBe("failed");
        });
    });

    it("lets two workers share a journal: the second never takes the first one's create as a late match", async () => {
        const { local, ws, writes } = twin();
        const plan = await ws.plan([
            { action: "projects.create", key: "alpha", body: { name: "Alpha" } },
            { action: "clients.create", key: "acme", body: { name: "Acme" } },
        ]);
        local.inject({ kind: "disconnect-after-write", operation: "projects.create", remaining: 1 });
        const journal = new MemoryPlanJournal();
        await Promise.all([1, 2].map(() => ws.apply(plan, { budget: 2, journal, lag })));
        expect(writes()).toHaveLength(1);
        const checked = await ws.apply(plan, { budget: 2, journal, lag });
        const alpha = await adopt(journal, checked.results[0]);
        expect(alpha).toBe(local.state.projects.find((row) => row.name === "Alpha")!.id);
        await ws.apply(plan, { budget: 2, journal, lag });
        expect(writes()).toHaveLength(2);
        const settled = await ws.apply(plan, { budget: 2, journal, lag, report: true });
        expect(settled).toMatchObject({ complete: true, skipped: 2, report: { converged: true, counts: { match: 2 } } });
        expect(writes()).toHaveLength(2);
    });

    // Worker A finds its lost write not applied and marks it failed. Before A reserves it again, worker C reserves it and sends it.
    it.each<[string, boolean, (tagId: string) => WorkspaceChange, boolean]>([true, false].flatMap((recoverPending) => [
        ["an update that has not arrived", false, renameTag, recoverPending],
        ["an update that Clockify has applied", true, renameTag, recoverPending],
        ["a create that Clockify has applied", true, createTag, recoverPending],
    ]))("leaves the live reservation of another worker alone in the second round: %s (recoverPending: %4$s)", async (_name, arrived, make, recoverPending) => {
        const local = createClockifyEmulator({ rateLimit: false });
        const worker = (write: typeof globalThis.fetch) => createClockifyClient({
            apiKey: "offline", retryPolicy: false, fetch: (input, init) => {
                const request = new Request(input, init);
                return request.method === "GET" ? local.fetch(request) : write(request);
            },
        }).workspace(local.workspaceId).withContext({ userId: local.userId });
        const signal = () => {
            let done!: () => void;
            return { reached: new Promise<void>((resolve) => { done = resolve; }), done: () => { done(); } };
        };
        const [sending, answer] = [signal(), signal()];
        const a = worker(() => Promise.reject(new TypeError("fetch failed")));
        const c = worker(async (request) => {
            const response = arrived ? await local.fetch(request) : undefined;
            sending.done();
            await answer.reached;
            return response ?? local.fetch(request);
        });
        const plan = await a.plan([make(String(local.state.tags[0]!.id))]);
        const journal = new MemoryPlanJournal();
        let other: ReturnType<typeof c.apply> | undefined;
        const journalOfA: PlanJournal = {
            read: (key) => journal.read(key),
            compareAndSet: async (key, revision, next) => {
                const saved = await journal.compareAndSet(key, revision, next);
                if (next.state === "failed" && !other) {
                    other = c.apply(plan, { budget: 1, journal, lag });
                    await sending.reached;
                }
                return saved;
            },
        };
        const first = await a.apply(plan, { budget: 1, journal: journalOfA, lag, recoverPending });
        const key = plan.items[0]!.journalKey;
        expect(first.results).toMatchObject([{ status: "reconcile", record: { state: "pending" }, reason: expect.stringContaining("live owner") as unknown }]);
        expect((await journal.read(key))!.state).toBe("pending");
        answer.done();
        expect((await other!).results).toMatchObject([{ status: "applied" }]);
        expect((await journal.read(key))!.state).toBe("committed");
        expect(named(local.state.tags, "Shared")).toBe(1);
    });

    it("never attributes a match when the plan has no snapshot", async () => {
        const { ws, writes } = twin(timeoutAfterCommit("clients.create"));
        const plan = await ws.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        const { existing: _existing, ...item } = plan.items[0]!;
        const { id: _id, ...content } = { ...plan, items: [item] };
        const legacy = { ...content, id: await planDigest(content) } as WorkspacePlan;
        const result = await ws.apply(legacy, { budget: 1, lag });
        expect(result.results[0]).toMatchObject({ status: "reconcile", reason: "The plan has no snapshot of records that matched before this create." });
        expect(writes()).toHaveLength(1);
    });

    it("marks two creates that the journal ties to one record as unknown, and names fields a read cannot verify", async () => {
        const { local, ws } = twin();
        const standup = entry("standup", String(local.state.projects[2]!.id));
        const journal = new MemoryPlanJournal();
        const plan = await ws.plan([standup, { ...standup, key: "standup-2" }]);
        await ws.apply(plan, { budget: 2, lag, journal });
        const [first, second] = plan.items;
        const firstRecord = (await journal.read(first!.journalKey))!;
        const secondRecord = (await journal.read(second!.journalKey))!;
        await journal.compareAndSet(second!.journalKey, secondRecord.revision,
            { ...secondRecord, revision: secondRecord.revision + 1, entityId: firstRecord.entityId! });
        const report = await ws.reconcile(plan, { journal });
        expect(report.items.map((item) => [item.verdict, item.reason])).toEqual([
            ["unknown", "Another create in this plan resolved to the same record."],
            ["unknown", "Another create in this plan resolved to the same record."],
        ]);
    });

    it("names the create fields a read cannot verify, so a match does not imply them", async () => {
        const workspaceId = "a".repeat(24);
        const projectId = "b".repeat(24);
        const client = createClockifyClient({ apiKey: "offline", retryPolicy: false,
            fetch: async () => Response.json({ id: projectId, workspaceId, name: "Estimated" }) });
        const item = {
            change: { action: "projects.create", key: "p", body: { name: "Estimated", estimate: { estimate: "PT1H", type: "MANUAL" } } },
            kind: "create", before: null, changed: ["name", "estimate"], journalKey: "k", fingerprint: "f",
            request: { body: { name: "Estimated", estimate: { estimate: "PT1H", type: "MANUAL" } } },
        } as unknown as WorkspacePlan["items"][number];
        const journal = new MemoryPlanJournal();
        await journal.compareAndSet("k", undefined, { revision: 1, fingerprint: "f", state: "committed", entityId: projectId });
        const report = await reconcilePlan(client, workspaceId, { id: "x", items: [item] } as unknown as WorkspacePlan, journal);
        expect(report.items[0]).toMatchObject({ verdict: "match", unverified: ["estimate"] });
    });

    it("reports drift when Clockify no longer shows a committed value", async () => {
        const { local, ws } = twin();
        const rename = (key: string) => ws.plan([{ action: "tags.update", key, path: { tagId: local.fixtures.tag.id }, patch: { name: "Ours" } }]);
        const plan = await rename("rename");
        await ws.apply(plan, { budget: 1 });
        await ws.tags.update({ tagId: local.fixtures.tag.id, name: "Theirs", archived: false });
        const report = await ws.reconcile(plan);
        expect(report).toMatchObject({ converged: false, counts: { drift: 1 } });
        expect(report.items[0]).toMatchObject({ verdict: "drift", differences: ["name"], desired: { name: "Ours" } });
        // A key works one time for each journal, so a repeating job needs a new key for each run (docs/plan.md).
        expect(await ws.apply(await rename("rename"), { budget: 1 })).toMatchObject({ complete: true, applied: 0, skipped: 1 });
        expect(await ws.apply(await rename("rename/2"), { budget: 1 })).toMatchObject({ complete: true, applied: 1, skipped: 0 });
    });
});

const worker = fileURLToPath(new URL("./fixtures/plan-crash-worker.ts", import.meta.url));
const tsx = fileURLToPath(new URL("../../node_modules/tsx/dist/cli.mjs", import.meta.url));

async function body(request: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
}

/** Serve the twin over HTTP and SIGKILL the worker when it sends the nth project create. */
async function serve(local: ClockifyEmulator, kill: { nth: number; commit: boolean }) {
    let child: ChildProcess | undefined;
    let seen = 0;
    const server = createServer((req, res) => {
        void (async () => {
            const payload = await body(req);
            const headers = Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")) as Record<string, string>;
            const request = new Request(new URL(req.url!, "https://api.clockify.me"), {
                method: req.method!, headers, ...(payload.length > 0 && { body: new Uint8Array(payload) }),
            });
            const crash = req.method === "POST" && /\/projects$/u.test(req.url!) && ++seen === kill.nth;
            // Never answer the crashing request, so the worker cannot finalize before the signal lands.
            if (crash && !kill.commit) {
                child!.kill("SIGKILL");
                return;
            }
            const response = await local.fetch(request);
            if (crash) {
                child!.kill("SIGKILL");
                return;
            }
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(Buffer.from(await response.arrayBuffer()));
        })().catch(() => res.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    onTestFinished(() => new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => { resolve(); });
    }));
    return {
        baseUrl: `http://127.0.0.1:${port}/api/v1`,
        run(args: string[]) {
            child = spawn(process.execPath, [tsx, worker, ...args], { stdio: ["ignore", "pipe", "pipe"] });
            let output = "";
            child.stdout!.on("data", (chunk: Buffer) => { output += String(chunk); });
            child.stderr!.on("data", (chunk: Buffer) => { output += String(chunk); });
            return new Promise<{ signal: NodeJS.Signals | null; output: string }>((resolve) => {
                child!.on("exit", (_code, signal) => { resolve({ signal, output }); });
            });
        },
    };
}

describe("a worker killed at the commit boundary", () => {
    it.each([
        { commit: true, posts: 4 },
        { commit: false, posts: 4 },
    ])("resumes from the durable journal without duplicates or lost changes (write committed: $commit)", async ({ commit, posts }) => {
        const { local, ws, writes } = twin();
        const dir = mkdtempSync(join(tmpdir(), "plan-crash-"));
        onTestFinished(() => { rmSync(dir, { recursive: true, force: true }); });
        const changes: WorkspaceChange[] = [
            { action: "projects.create", key: "one", body: { name: "One" } },
            { action: "projects.create", key: "two", body: { name: "Two" } },
            { action: "projects.create", key: "three", body: { name: "Three" } },
            { action: "clients.create", key: "client", body: { name: "Client" } },
        ];
        const plan: WorkspacePlan = await ws.plan(changes);
        const planPath = join(dir, "plan.json");
        const journalPath = join(dir, "journal.sqlite");
        writeFileSync(planPath, JSON.stringify(plan));
        const remote = await serve(local, { nth: 2, commit });
        const exit = await remote.run([remote.baseUrl, local.workspaceId, local.userId, journalPath, planPath]);
        expect(exit.signal).toBe("SIGKILL");
        expect(named(local.state.projects, "One")).toBe(1);
        expect(named(local.state.projects, "Two")).toBe(commit ? 1 : 0);

        const db = new DatabaseSync(journalPath);
        onTestFinished(() => { db.close(); });
        const journal = createSQLitePlanJournal(db);
        const before = writes().length;
        const cautious = await ws.apply(plan, { budget: 4, journal, lag });
        expect(cautious.complete).toBe(false);
        expect(cautious.results.at(-1)).toMatchObject({ key: "two", status: "reconcile", record: { state: "pending" } });
        expect(writes()).toHaveLength(before);

        // recoverPending acts only once the killed worker's reservation is past its write deadline and the lag wait.
        vi.useFakeTimers({ toFake: ["Date"] });
        onTestFinished(() => void vi.useRealTimers());
        expect((await ws.apply(plan, { budget: 4, journal, lag, recoverPending: true })).results.at(-1)).toMatchObject({
            key: "two", status: "reconcile", record: { state: "pending" },
        });
        vi.setSystemTime(Date.now() + 35_000);
        let resumed = await ws.apply(plan, { budget: 4, journal, lag, recoverPending: true, report: true });
        if (commit) {
            // The committed create's record is only a candidate: the caller checks it and adopts it.
            expect(resumed.results.map((r) => r.status)).toEqual(["skipped", "reconcile"]);
            expect(await adopt(journal, resumed.results[1])).toBe(local.state.projects.find((row) => row.name === "Two")!.id);
            resumed = await ws.apply(plan, { budget: 4, journal, lag, report: true });
        }
        expect(resumed.complete).toBe(true);
        expect(resumed.results.map((r) => r.status)).toEqual(["skipped", commit ? "skipped" : "applied", "applied", "applied"]);
        for (const name of ["One", "Two", "Three"]) expect(named(local.state.projects, name)).toBe(1);
        expect(named(local.state.clients, "Client")).toBe(1);
        expect(writes()).toHaveLength(posts);
        expect(resumed.report).toMatchObject({ converged: true, counts: { match: 4 } });
    });
});
