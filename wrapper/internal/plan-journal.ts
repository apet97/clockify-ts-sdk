import { brandErrorClass } from "../src/errors/brand.js";

import type { UnbrandedNumber } from "./domain-brand.js";
import { isRecord } from "./is-record.js";
import type { PlanEntityId } from "./plan-diff.js";

/** Small, payload-free mutation metadata. A pending mutation may already have reached Clockify. */
export interface JournalRecord {
    readonly revision: UnbrandedNumber;
    readonly fingerprint: string;
    readonly state: "pending" | "committed" | "failed" | "reconcile";
    readonly entityId?: PlanEntityId;
}

/**
 * A durable implementation must atomically compare and write across all workers and acknowledge a
 * change only once durable. Undefined means the key has never been used. Keep committed records for
 * as long as a plan can be resumed. Use opaque keys and fingerprints without payloads or credentials.
 */
export interface PlanJournal {
    read(key: string): Promise<JournalRecord | undefined>;
    compareAndSet(key: string, expectedRevision: UnbrandedNumber | undefined, next: JournalRecord): Promise<boolean>;
}

const messages = {
    "fingerprint-mismatch": "This journal key belongs to a different mutation. Check the original plan.",
    "invalid-record": "The journal key, revision or mutation metadata is invalid.",
    "invalid-transition": "This journal state cannot be resolved with that decision.",
    conflict: "The journal record changed. Check its current state before continuing.",
    storage: "Journal storage failed. Inspect the journal and Clockify before retrying.",
};

export class PlanJournalError extends Error {
    constructor(readonly code: keyof typeof messages, options?: ErrorOptions) {
        super(messages[code], options);
        this.name = "PlanJournalError";
    }
}
brandErrorClass(PlanJournalError, "PlanJournalError");

function text(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
}

function snapshot(value: unknown): JournalRecord {
    if (!isRecord(value) || !Object.hasOwn(value, "revision") || !Object.hasOwn(value, "fingerprint") ||
        !Object.hasOwn(value, "state")) throw new PlanJournalError("invalid-record");
    const { revision, fingerprint, state } = value;
    const entityId = Object.hasOwn(value, "entityId") ? value.entityId : undefined;
    if (
        typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1 ||
        !text(fingerprint) || (entityId !== undefined && !text(entityId)) ||
        (state !== "pending" && state !== "committed" && state !== "failed" && state !== "reconcile")
    ) throw new PlanJournalError("invalid-record");
    // An adapter may return a reusable object or attach private metadata. Only copy the four public fields.
    return { revision, fingerprint, state, ...(entityId !== undefined && { entityId }) };
}

function checkFingerprint(record: JournalRecord | undefined, fingerprint: string): void {
    if (record && record.fingerprint !== fingerprint) throw new PlanJournalError("fingerprint-mismatch");
}

/** Process-local storage. Reuse the same instance to resume in this process. */
export class MemoryPlanJournal implements PlanJournal {
    readonly #records = new Map<string, JournalRecord>();

    read(key: string): Promise<JournalRecord | undefined> {
        if (!text(key)) return Promise.reject(new PlanJournalError("invalid-record"));
        const current = this.#records.get(key);
        return Promise.resolve(current && { ...current });
    }

    compareAndSet(key: string, expectedRevision: UnbrandedNumber | undefined, next: JournalRecord): Promise<boolean> {
        // Keep the revision check and update synchronous. Snapshot before yielding to the caller.
        return new Promise((resolve) => {
            if (!text(key)) throw new PlanJournalError("invalid-record");
            const record = snapshot(next);
            const current = this.#records.get(key);
            if (current?.revision !== expectedRevision) {
                resolve(false);
                return;
            }
            checkFingerprint(current, record.fingerprint);
            if (record.revision !== (expectedRevision ?? 0) + 1) throw new PlanJournalError("invalid-record");
            this.#records.set(key, record);
            resolve(true);
        });
    }
}

/** Read metadata without making a reservation. The fingerprint must belong to the same mutation. */
export async function inspectMutation(journal: PlanJournal, key: string, fingerprint: string): Promise<JournalRecord | undefined> {
    if (!text(key) || !text(fingerprint)) throw new PlanJournalError("invalid-record");
    let raw: unknown;
    try {
        raw = await journal.read(key);
    } catch (cause) {
        throw new PlanJournalError("storage", { cause });
    }
    const current = raw === undefined ? undefined : snapshot(raw);
    checkFingerprint(current, fingerprint);
    return current;
}

async function save(journal: PlanJournal, key: string, revision: number | undefined, record: JournalRecord): Promise<boolean> {
    let result: unknown;
    try {
        result = await journal.compareAndSet(key, revision, { ...record });
    } catch (cause) {
        throw new PlanJournalError("storage", { cause });
    }
    if (typeof result !== "boolean") throw new PlanJournalError("storage");
    return result;
}

interface Reservation {
    decision: "write" | "skip" | "reconcile";
    record: JournalRecord;
}

/** An interrupted reservation never expires into a second write, even if its owner has disappeared. */
export async function reserveMutation(journal: PlanJournal, key: string, fingerprint: string): Promise<Reservation> {
    let current = await inspectMutation(journal, key, fingerprint);
    if (!current || current.state === "failed") {
        const revision = (current?.revision ?? 0) + 1;
        if (revision >= Number.MAX_SAFE_INTEGER) throw new PlanJournalError("invalid-record");
        const pending: JournalRecord = { revision, fingerprint, state: "pending" };
        if (await save(journal, key, current?.revision, pending)) return { decision: "write", record: pending };

        // A racing writer won. Read the winner once and never spin on a broken or contended adapter.
        current = await inspectMutation(journal, key, fingerprint);
        if (!current || current.revision < revision || current.state === "failed") throw new PlanJournalError("conflict");
    }
    return { decision: current.state === "committed" ? "skip" : "reconcile", record: current };
}

type FinalState = Exclude<JournalRecord["state"], "pending">;

async function settle(
    journal: PlanJournal, key: string, expected: JournalRecord, state: FinalState, entityId?: PlanEntityId,
): Promise<JournalRecord> {
    const next = snapshot({ revision: expected.revision + 1, fingerprint: expected.fingerprint, state, entityId });
    const current = await inspectMutation(journal, key, expected.fingerprint);
    if (current?.revision !== expected.revision || current.state !== expected.state || current.entityId !== expected.entityId ||
        !(await save(journal, key, expected.revision, next))) {
        throw new PlanJournalError("conflict");
    }
    return next;
}

/** Use failed only for a definite rejection. An ambiguous outcome must go to reconcile. */
export async function finishMutation(
    journal: PlanJournal, key: string, pending: JournalRecord, state: FinalState, entityId?: PlanEntityId,
): Promise<JournalRecord> {
    const expected = snapshot(pending);
    if (expected.state !== "pending" || !["committed", "failed", "reconcile"].includes(state)) {
        throw new PlanJournalError("invalid-transition");
    }
    return settle(journal, key, expected, state, entityId);
}

/**
 * Resolve an interrupted mutation after checking Clockify and confirming no worker is still sending it.
 * Only a confirmed not-applied decision enables another write. A stale decision changes nothing.
 */
export async function resolveMutation(
    journal: PlanJournal, key: string, expected: JournalRecord,
    decision: { outcome: "applied"; entityId?: PlanEntityId } | { outcome: "not-applied" },
): Promise<JournalRecord> {
    const record = snapshot(expected);
    if (record.state !== "pending" && record.state !== "reconcile") throw new PlanJournalError("invalid-transition");
    const choice: unknown = decision;
    if (!isRecord(choice) || !Object.hasOwn(choice, "outcome")) throw new PlanJournalError("invalid-transition");
    const outcome = choice.outcome;
    const hasId = Object.hasOwn(choice, "entityId");
    if (outcome === "not-applied" && !hasId) return settle(journal, key, record, "failed");
    const entityId = hasId ? choice.entityId : undefined;
    if (outcome !== "applied" || (entityId !== undefined && !text(entityId))) {
        throw new PlanJournalError("invalid-transition");
    }
    return settle(journal, key, record, "committed", entityId ?? record.entityId);
}

const defaults = new WeakMap<object, PlanJournal>();

export function journalFor(client: object): PlanJournal {
    let journal = defaults.get(client);
    if (!journal) {
        journal = new MemoryPlanJournal();
        defaults.set(client, journal);
    }
    return journal;
}
