import { validateBatch, validateSnapshot } from "./internal/sync-storage.js";
import type { SyncRecord, SyncStorage } from "./sync.js";

interface Connection {
    query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
    release(destroy?: boolean): void;
}

/** The subset of pg.Pool used here. The application owns the pool and its lifetime. */
export interface SyncPostgresPool {
    connect(): Promise<Connection>;
}

async function transaction<T>(pool: SyncPostgresPool, readOnly: boolean, run: (db: Connection) => Promise<T>): Promise<T> {
    const db = await pool.connect();
    let discard = false;
    let began = false;
    try {
        await db.query(readOnly
            ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"
            : "BEGIN ISOLATION LEVEL READ COMMITTED");
        began = true;
        const result = await run(db);
        await db.query("COMMIT");
        return result;
    } catch (error) {
        if (!began) {
            discard = true;
            throw error;
        }
        try {
            await db.query("ROLLBACK");
        } catch (rollback) {
            // Preserve the original failure and do not return an uncertain transaction to the pool.
            discard = true;
            throw new AggregateError([error, rollback], "Failed to roll back PostgreSQL sync transaction.", { cause: error });
        }
        throw error;
    } finally {
        db.release(discard);
    }
}

async function initialize(db: Connection): Promise<void> {
    // Serialize first-use DDL across adapters, including simultaneous starts in different processes.
    await db.query("SELECT pg_advisory_xact_lock(hashtext('clockify_sync_schema'))");
    await db.query(`CREATE TABLE IF NOT EXISTS clockify_sync_revisions (
        workspace_id text PRIMARY KEY,
        revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991)
    )`);
    await db.query(`CREATE TABLE IF NOT EXISTS clockify_sync_records (
        workspace_id text NOT NULL REFERENCES clockify_sync_revisions(workspace_id),
        kind text NOT NULL,
        id text NOT NULL,
        data json NOT NULL CHECK (json_typeof(data) = 'object'),
        PRIMARY KEY (workspace_id, kind, id)
    )`);
}

/**
 * Store workspace snapshots in PostgreSQL. Pass a pg.Pool with a consistent search path and
 * permission to initialize the two clockify_sync_* tables. No connection is held between calls.
 */
export function createPostgresAdapter(pool: SyncPostgresPool): SyncStorage {
    let ready: Promise<void> | undefined;
    function ensureSchema() {
        return ready ??= transaction(pool, false, initialize).catch((error: unknown) => {
            ready = undefined;
            throw error;
        });
    }

    return {
        async load(workspaceId) {
            validateSnapshot(workspaceId, { revision: 0, records: [] });
            await ensureSchema();
            return transaction(pool, true, async (db) => {
                // The table constraint keeps every revision exactly representable as a JS number.
                const head = await db.query(
                    "SELECT revision::double precision AS revision FROM clockify_sync_revisions WHERE workspace_id = $1",
                    [workspaceId],
                );
                const rows = await db.query(`SELECT kind, id, data::text AS data FROM clockify_sync_records
                    WHERE workspace_id = $1 ORDER BY kind COLLATE "C", id COLLATE "C"`, [workspaceId]);
                const records = rows.rows.map(({ kind, id, data }) => {
                    if (typeof data !== "string") throw new TypeError("Expected stored JSON text.");
                    const value: unknown = JSON.parse(data);
                    return { kind, id, data: value } as SyncRecord;
                });
                const revision = head.rows.length ? head.rows[0]!.revision as number : 0;
                return validateSnapshot(workspaceId, { revision, records });
            });
        },
        async commit(workspaceId, expectedRevision, batch) {
            const { removals, upserts } = validateBatch(workspaceId, expectedRevision, batch);
            await ensureSchema();
            return transaction(pool, false, async (db) => {
                // Only the successful insert or conditional update owns this workspace until commit.
                const claim = expectedRevision === 0
                    ? await db.query(`INSERT INTO clockify_sync_revisions (workspace_id, revision) VALUES ($1, 1)
                        ON CONFLICT (workspace_id) DO NOTHING RETURNING revision`, [workspaceId])
                    : await db.query(`UPDATE clockify_sync_revisions SET revision = revision + 1
                        WHERE workspace_id = $1 AND revision = $2 RETURNING revision`, [workspaceId, expectedRevision]);
                if (!claim.rows.length) return false;
                if (removals.length) {
                    await db.query(`DELETE FROM clockify_sync_records AS stored
                        USING unnest($2::text[], $3::text[]) AS removed(kind, id)
                        WHERE stored.workspace_id = $1 AND stored.kind = removed.kind AND stored.id = removed.id`,
                    [workspaceId, removals.map((row) => row.kind), removals.map((row) => row.id)]);
                }
                if (upserts.length) {
                    await db.query(`INSERT INTO clockify_sync_records (workspace_id, kind, id, data)
                        SELECT $1, added.kind, added.id, added.data::json
                        FROM unnest($2::text[], $3::text[], $4::text[]) AS added(kind, id, data)
                        ON CONFLICT (workspace_id, kind, id) DO UPDATE SET data = EXCLUDED.data`,
                    [workspaceId, upserts.map((row) => row.kind), upserts.map((row) => row.id),
                        upserts.map((row) => JSON.stringify(row.data))]);
                }
                return true;
            });
        },
    };
}
