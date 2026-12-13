import { describe, expect, it } from "vitest";

import {
    finishMutation,
    inspectMutation,
    type JournalRecord,
    MemoryPlanJournal,
    type PlanJournal,
    PlanJournalError,
    reserveMutation,
    resolveMutation,
} from "../internal/plan-journal.js";

const key = "entry-7";
const fingerprint = "first-digest";
const initial: JournalRecord = { revision: 1, state: "pending", fingerprint };

function adapter(backing: PlanJournal, overrides: Partial<PlanJournal>): PlanJournal {
    return {
        read: (k) => backing.read(k),
        compareAndSet: (k, revision, record) => backing.compareAndSet(k, revision, record),
        ...overrides,
    };
}

const claim = (journal: PlanJournal) => reserveMutation(journal, key, fingerprint);

describe("mutation reservations", () => {
    it("elects one writer across concurrent callers and skips the committed mutation on resume", async () => {
        const journal = new MemoryPlanJournal();
        const claims = await Promise.all(Array.from({ length: 32 }, () => claim(journal)));
        const writers = claims.filter(({ decision }) => decision === "write");
        expect(writers).toHaveLength(1);
        expect(claims.filter(({ decision }) => decision === "reconcile")).toHaveLength(31);
        const committed = await finishMutation(journal, key, writers[0]!.record, "committed", "entry-3");
        expect(committed).toMatchObject({ state: "committed", entityId: "entry-3" });
        expect(await claim(journal)).toEqual({ decision: "skip", record: committed });
        expect((await reserveMutation(journal, "entry-8", fingerprint)).decision).toBe("write");
    });

    it("elects only one replacement for a definitely failed attempt and rejects a late completion", async () => {
        const journal = new MemoryPlanJournal();
        const first = await claim(journal);
        const failed = await finishMutation(journal, key, first.record, "failed");
        const attempts = await Promise.all([claim(journal), claim(journal)]);
        expect(attempts.map(({ decision }) => decision).sort()).toEqual(["reconcile", "write"]);
        const retry = attempts.find(({ decision }) => decision === "write")!;
        expect(retry.record.revision).toBeGreaterThan(failed.revision);
        await expect(finishMutation(journal, key, first.record, "committed")).rejects.toMatchObject({ code: "conflict" });
        expect(await journal.read(key)).toEqual(retry.record);
    });

    it("never repeats a pending write until a person confirms it was not applied", async () => {
        const journal = new MemoryPlanJournal();
        const { record } = await claim(journal);
        expect(await claim(journal)).toEqual({ decision: "reconcile", record });
        const confirmed = await resolveMutation(journal, key, record, { outcome: "not-applied" });
        expect(confirmed.state).toBe("failed");
        expect((await claim(journal)).decision).toBe("write");
        await expect(resolveMutation(journal, key, record, { outcome: "not-applied" })).rejects.toMatchObject({ code: "conflict" });
        expect((await claim(journal)).decision).toBe("reconcile");
    });

    it("keeps an ambiguous outcome blocked and remembers the ID found on reconciliation", async () => {
        const journal = new MemoryPlanJournal();
        const { record } = await claim(journal);
        const uncertain = await finishMutation(journal, key, record, "reconcile");
        expect(await claim(journal)).toEqual({ decision: "reconcile", record: uncertain });
        const resolved = await resolveMutation(journal, key, uncertain, { outcome: "applied", entityId: "entry-3" });
        expect(resolved).toMatchObject({ state: "committed", entityId: "entry-3" });
        await expect(resolveMutation(journal, key, resolved, { outcome: "not-applied" }))
            .rejects.toMatchObject({ code: "invalid-transition" });
        expect(await claim(journal)).toEqual({ decision: "skip", record: resolved });
    });

    it("accepts only one concurrent reconciliation and preserves a known ID", async () => {
        const journal = new MemoryPlanJournal();
        const { record } = await claim(journal);
        const uncertain = await finishMutation(journal, key, record, "reconcile", "entry-6");
        const results = await Promise.allSettled([
            resolveMutation(journal, key, uncertain, { outcome: "applied" }),
            resolveMutation(journal, key, uncertain, { outcome: "applied" }),
        ]);
        expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
        expect(results).toContainEqual({ status: "rejected", reason: expect.objectContaining({ code: "conflict" }) });
        expect(await journal.read(key)).toMatchObject({ state: "committed", entityId: "entry-6" });
    });

    it("rejects a different fingerprint before retry, skip or manual recovery", async () => {
        const journal = new MemoryPlanJournal();
        expect(await inspectMutation(journal, key, fingerprint)).toBeUndefined();
        const { record } = await claim(journal);
        const mismatch = { code: "fingerprint-mismatch" };
        const other = { ...record, fingerprint: "other-digest" };
        await expect(inspectMutation(journal, key, other.fingerprint)).rejects.toMatchObject(mismatch);
        await expect(resolveMutation(journal, key, other, { outcome: "applied" })).rejects.toMatchObject(mismatch);
        const failure = await finishMutation(journal, key, record, "failed");
        const rejected = reserveMutation(journal, key, other.fingerprint);
        await expect(rejected).rejects.toBeInstanceOf(PlanJournalError);
        await expect(rejected).rejects.toMatchObject(mismatch);
        expect(await journal.read(key)).toEqual(failure);
        await finishMutation(journal, key, (await claim(journal)).record, "committed");
        await expect(reserveMutation(journal, key, other.fingerprint)).rejects.toMatchObject(mismatch);
    });
});

describe("journal storage boundaries", () => {
    it("stores a copy of metadata only and keeps read results independent", async () => {
        const journal = new MemoryPlanJournal();
        const supplied = { ...initial, payload: { description: "sensitive" }, extra: "private" };
        const saved = journal.compareAndSet(key, undefined, supplied);
        supplied.state = "failed";
        expect(await saved).toBe(true);
        const read = await journal.read(key);
        expect(read).toStrictEqual(initial);
        Object.assign(read!, { state: "failed" });
        expect(await journal.read(key)).toStrictEqual(initial);
        expect(JSON.stringify(journal)).not.toContain("sensitive");
        expect(await journal.compareAndSet(key, undefined, initial)).toBe(false);
        await expect(journal.compareAndSet(key, 1, initial)).rejects.toMatchObject({ code: "invalid-record" });
        await expect(journal.compareAndSet(key, 1, { ...initial, revision: 2, fingerprint: "changed" }))
            .rejects.toMatchObject({ code: "fingerprint-mismatch" });
    });

    it("handles a competing commit between inspection and the conditional insert", async () => {
        const journal = new MemoryPlanJournal();
        const competing = adapter(journal, {
            async compareAndSet() {
                const won = await claim(journal);
                await finishMutation(journal, key, won.record, "committed", "entry-9");
                return false;
            },
        });
        expect(await claim(competing)).toMatchObject({ decision: "skip", record: { entityId: "entry-9" } });
    });

    it("never treats a failed compare-and-set as permission to write or as a completed mutation", async () => {
        const journal = new MemoryPlanJournal();
        const stale = adapter(journal, { compareAndSet: async () => false });
        await expect(claim(stale)).rejects.toMatchObject({ code: "conflict" });
        const { record } = await claim(journal);
        await expect(finishMutation(stale, key, record, "committed")).rejects.toMatchObject({ code: "conflict" });
        expect(await claim(journal)).toEqual({ decision: "reconcile", record });
    });

    it.each(["pending", "committed"] as const)("recovers safely if storage persists %s but loses its acknowledgement", async (state) => {
        const journal = new MemoryPlanJournal();
        const cause = new Error("storage offline");
        const flaky = adapter(journal, {
            async compareAndSet(k, previous, next) {
                const ok = await journal.compareAndSet(k, previous, next);
                if (next.state === state) throw cause;
                return ok;
            },
        });
        const run = async () => {
            const reservation = await claim(flaky);
            await finishMutation(flaky, key, reservation.record, "committed");
        };
        await expect(run()).rejects.toMatchObject({ code: "storage", cause });
        expect((await claim(journal)).decision).toBe(state === "pending" ? "reconcile" : "skip");
    });

    it("does not authorize a mutation if reads or acknowledgements fail", async () => {
        const journal = new MemoryPlanJournal();
        const broken = adapter(journal, { read: async () => { throw new Error("disk offline"); } });
        await expect(claim(broken)).rejects.toMatchObject({ code: "storage" });
        const malformed = adapter(journal, { compareAndSet: async () => 1 as unknown as boolean });
        await expect(claim(malformed)).rejects.toMatchObject({ code: "storage" });
        expect(await journal.read(key)).toBeUndefined();
    });

    it("can retry an unsaved reservation but blocks a second write after an unsaved completion", async () => {
        const journal = new MemoryPlanJournal();
        const readOnly = adapter(journal, { compareAndSet: async () => { throw new Error("disk full"); } });
        await expect(claim(readOnly)).rejects.toMatchObject({ code: "storage" });
        const { record, decision } = await claim(journal);
        expect(decision).toBe("write");
        await expect(finishMutation(readOnly, key, record, "committed")).rejects.toMatchObject({ code: "storage" });
        expect((await claim(journal)).decision).toBe("reconcile");
    });

    it.each([null, {}, { ...initial, state: "unknown" }, { ...initial, fingerprint: " " },
        Object.create({ ...initial, state: "failed" }) as JournalRecord,
        { ...initial, entityId: 0 }, { ...initial, revision: 0 }, { ...initial, revision: 1.1 },
        { ...initial, state: "failed", revision: Number.MAX_SAFE_INTEGER - 1 },
    ])("fails closed on a malformed or exhausted record %#", async (raw) => {
        const journal = new MemoryPlanJournal();
        const corrupt = adapter(journal, { read: async () => raw as JournalRecord });
        await expect(claim(corrupt)).rejects.toMatchObject({ code: "invalid-record" });
        expect(await journal.read(key)).toBeUndefined();
    });

    it("refuses malformed keys and invalid manual decisions without changing a pending record", async () => {
        const journal = new MemoryPlanJournal();
        await expect(journal.read("")).rejects.toBeInstanceOf(PlanJournalError);
        await expect(journal.compareAndSet(" ", undefined, initial)).rejects.toBeInstanceOf(PlanJournalError);
        await expect(reserveMutation(journal, key, "")).rejects.toMatchObject({ code: "invalid-record" });
        const { record } = await claim(journal);
        for (const invalid of [null, Object.create({ outcome: "not-applied" }) as unknown, { outcome: "retry" },
            { outcome: "applied", entityId: "" }, { outcome: "not-applied", entityId: "entry-3" }]) {
            await expect(resolveMutation(journal, key, record, invalid as Parameters<typeof resolveMutation>[3]))
                .rejects.toMatchObject({ code: "invalid-transition" });
        }
        await expect(finishMutation(journal, key, { ...record, state: "failed" }, "committed"))
            .rejects.toMatchObject({ code: "invalid-transition" });
        await expect(finishMutation(journal, key, { ...record, entityId: "changed" }, "failed"))
            .rejects.toMatchObject({ code: "conflict" });
        expect(await journal.read(key)).toEqual(record);
    });
});
