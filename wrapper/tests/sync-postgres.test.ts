import { describe, expect, it } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { createPostgresAdapter, type SyncPostgresPool } from "../sync-postgres.js";
import type { SyncBatch, SyncRecord } from "../sync.js";

type Row = Record<string, unknown>;
interface Session {
    calls: { sql: string; params: unknown[] }[];
    releases: boolean[];
}

function database(answer: (sql: string, params: unknown[]) => Row[] = () => []) {
    const sessions: Session[] = [];
    const pool: SyncPostgresPool = {
        async connect() {
            const session: Session = { calls: [], releases: [] };
            sessions.push(session);
            return {
                async query(sql, params = []) {
                    session.calls.push({ sql, params });
                    return { rows: answer(sql, params) };
                },
                release(discard = false) { session.releases.push(discard); },
            };
        },
    };
    return { adapter: createPostgresAdapter(pool), sessions };
}

const mock = seedWorkspace({ scenarios: ["dst"] });
const workspace = mock.workspaceId;
const data = mock.state.entries.at(-1)!;
const entry: SyncRecord = { kind: "timeEntries", id: String(data.id), data };
const batch: SyncBatch = { upserts: [entry], removals: [{ kind: "tags", id: "removed" }] };

describe("PostgreSQL sync storage", () => {
    it("rejects invalid scopes, revisions and overlapping changes before using the pool", async () => {
        const { adapter, sessions } = database();
        await expect(adapter.load("  ")).rejects.toThrow(/workspace/i);
        await expect(adapter.commit(workspace, -1, batch)).rejects.toThrow(/revision/i);
        await expect(adapter.commit(workspace, 0, { ...batch, removals: [entry] })).rejects.toThrow(/duplicate/i);
        await expect(adapter.commit(workspace, 0, {
            ...batch, upserts: [{ ...entry, data: { ...entry.data, workspaceId: "other" } }],
        })).rejects.toThrow(/workspace/i);
        expect(sessions).toEqual([]);
    });

    it("shares first-use initialization and returns immutable time entries from scoped read transactions", async () => {
        const { adapter, sessions } = database((sql) => {
            if (sql.startsWith("SELECT revision")) return [{ revision: 5 }];
            if (sql.startsWith("SELECT kind")) return [{ ...entry, data: JSON.stringify(data) }];
            return [];
        });
        const snapshots = await Promise.all([adapter.load(workspace), adapter.load(workspace)]);
        for (const snapshot of snapshots) {
            expect(snapshot).toEqual({ revision: 5, records: [entry] });
            expect(Object.isFrozen(snapshot.records[0]!.data)).toBe(true);
        }
        expect(sessions).toHaveLength(3);
        for (const session of sessions.slice(1)) {
            expect(session.calls[0]!.sql).toMatch(/REPEATABLE READ READ ONLY/);
            expect(session.calls.filter(({ sql }) => sql.startsWith("SELECT")).every(({ params }) => params[0] === workspace))
                .toBe(true);
            expect(session.calls.at(-1)!.sql).toBe("COMMIT");
        }
        expect(sessions.map(({ releases }) => releases)).toEqual([[false], [false], [false]]);
    });

    it("reads the revision alone in a read transaction", async () => {
        const { adapter, sessions } = database((sql) => sql.startsWith("SELECT revision") ? [{ revision: 5 }] : []);
        expect(await adapter.revision!(workspace)).toBe(5);
        expect(sessions.at(-1)!.calls.map(({ sql }) => sql.split(" ")[0])).toEqual(["BEGIN", "SELECT", "COMMIT"]);
        await expect(adapter.revision!("  ")).rejects.toThrow(/workspace/i);
    });

    it("captures the caller's original values and binds them separately from SQL", async () => {
        const { adapter, sessions } = database((sql) => sql.includes("RETURNING") ? [{ revision: 6 }] : []);
        const draft = { ...data, description: "Üretim, reviewer's notes" };
        const before = JSON.stringify(draft);
        const save = adapter.commit(workspace, 5, { ...batch, upserts: [{ ...entry, data: draft }] });
        draft.description = "after the call";
        expect(await save).toBe(true);
        const calls = sessions.at(-1)!.calls;
        expect(calls.map(({ sql }) => sql).join(" ")).not.toContain(workspace);
        expect(calls.filter(({ params }) => params.length).map(({ params }) => params)).toEqual([
            [workspace, 5], [workspace, ["tags"], ["removed"]], [workspace, ["timeEntries"], [entry.id], [before]],
        ]);
        expect(await adapter.commit(workspace, 0, { upserts: [], removals: [] })).toBe(true);
    });

    it.each([0, 5])("leaves records untouched if revision %i was already claimed", async (revision) => {
        const { adapter, sessions } = database();
        expect(await adapter.commit(workspace, revision, batch)).toBe(false);
        expect(sessions.at(-1)!.calls.some(({ sql }) => sql.includes("clockify_sync_records"))).toBe(false);
        expect(sessions.at(-1)!.releases).toEqual([false]);
    });

    it("rolls back failed schema creation and allows a later request to initialize", async () => {
        let denied = true;
        const { adapter, sessions } = database((sql) => {
            if (denied && sql.startsWith("CREATE TABLE")) throw new Error("schema unavailable");
            return [];
        });
        await expect(adapter.load(workspace)).rejects.toThrow("schema unavailable");
        expect(sessions[0]!.calls.at(-1)!.sql).toBe("ROLLBACK");
        expect(sessions[0]!.releases).toEqual([false]);
        denied = false;
        expect(await adapter.load(workspace)).toEqual({ revision: 0, records: [] });
    });

    it("discards a connection that could not start a transaction", async () => {
        const { adapter, sessions } = database(() => { throw new Error("connection lost"); });
        await expect(adapter.load(workspace)).rejects.toThrow("connection lost");
        expect(sessions[0]!.releases).toEqual([true]);
    });

    it("reports both failures and discards the connection if a partially executed batch cannot roll back", async () => {
        const write = new Error("insert failed");
        const rollback = new Error("rollback failed");
        const { adapter, sessions } = database((sql) => {
            if (sql.includes("RETURNING")) return [{ revision: 6 }];
            if (sql.startsWith("INSERT INTO clockify_sync_records")) throw write;
            if (sql === "ROLLBACK") throw rollback;
            return [];
        });
        await expect(adapter.commit(workspace, 5, batch)).rejects.toMatchObject({ cause: write, errors: [write, rollback] });
        expect(sessions.at(-1)!.releases).toEqual([true]);
    });

    it("propagates an uncertain commit without replaying the write", async () => {
        let saving = false;
        const { adapter, sessions } = database((sql) => {
            if (sql.includes("RETURNING")) {
                saving = true;
                return [{ revision: 1 }];
            }
            if (saving && sql === "COMMIT") throw new Error("acknowledgement lost");
            return [];
        });
        await expect(adapter.commit(workspace, 0, batch)).rejects.toThrow("acknowledgement lost");
        expect(sessions).toHaveLength(2);
        expect(sessions.at(-1)!.calls.at(-1)!.sql).toBe("ROLLBACK");
        expect(sessions.at(-1)!.releases).toEqual([false]);
    });

    it.each([null, "{", JSON.stringify({ id: entry.id, workspaceId: "foreign" })])(
        "refuses malformed or foreign stored data %#", async (stored) => {
            const { adapter, sessions } = database((sql) => {
                if (sql.startsWith("SELECT revision")) return [{ revision: 1 }];
                if (sql.startsWith("SELECT kind")) return [{ ...entry, data: stored }];
                return [];
            });
            await expect(adapter.load(workspace)).rejects.toThrow();
            expect(sessions.at(-1)!.releases).toEqual([false]);
        },
    );
});
