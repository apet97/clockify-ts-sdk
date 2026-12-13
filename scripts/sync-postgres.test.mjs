#!/usr/bin/env node
// After the SDK build, run `node scripts/sync-postgres.test.mjs --docker` with the image below cached.
// The test owns one disposable database. It accepts no database URL and never pulls an image.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const image = "postgres:18.6@sha256:5a5a84b19854a9ffaa54082c166ff4ec27473a361e496e5ea167f298f2da9722";

async function proveStorage(pool) {
    const name = "@apet97/clockify115-sdk/sync-postgres";
    const { createPostgresAdapter } = await import(name);
    const a = createPostgresAdapter(pool);
    const b = createRequire(import.meta.url)(name).createPostgresAdapter(pool);
    const left = "workspace-a";
    const right = "workspace-b";
    const batch = (upserts, removals = []) => ({ upserts, removals });
    const project = (title, workspaceId = left) => ({
        kind: "projects", id: "shared",
        data: { id: "shared", workspaceId, title, extra: { values: ["東京", "a,b", null, true, 35] } },
    });
    const tag = { kind: "tags", id: "shared", data: { id: "shared", name: 'Pair "A"\\B' } };
    const blank = { revision: 0, records: [] };
    assert.deepEqual(await Promise.all([a.load(left), b.load(right)]), [blank, blank]);
    assert.equal(await b.commit(right, 5, batch([tag])), false);
    assert.deepEqual(await a.load(right), blank);

    // Race both the initial INSERT and later conditional UPDATE using separate pooled connections.
    const contenders = [project("first"), project("second")];
    const first = await Promise.all([a, b].map((adapter, i) => adapter.commit(left, 0, batch([contenders[i], tag]))));
    assert.equal(first.filter(Boolean).length, 1);
    const original = { revision: 1, records: [contenders[first.indexOf(true)], tag] };
    assert.deepEqual(await b.load(left), original);
    const other = project("unrelated", right);
    assert.equal(await b.commit(right, 0, batch([other, tag])), true);

    // Publish a new version after the reader sees its revision and before it reads the records.
    let interleaved = false;
    const replacement = project("updated");
    const reader = createPostgresAdapter({
        async connect() {
            const db = await pool.connect();
            return {
                release: (discard) => db.release(discard),
                async query(text, params) {
                    const result = await db.query(text, params);
                    if (!interleaved && result.rows[0]?.revision === 1) {
                        interleaved = true;
                        assert.equal(await a.commit(left, 1, batch([replacement], [tag])), true);
                    }
                    return result;
                },
            };
        },
    });
    assert.deepEqual(await reader.load(left), original);
    assert.equal(interleaved, true);
    assert.deepEqual(await reader.load(left), { revision: 2, records: [replacement] });
    const next = await Promise.all([a, b].map((adapter, i) => adapter.commit(left, 2, batch([contenders[i]]))));
    assert.equal(next.filter(Boolean).length, 1);
    const winner = contenders[next.indexOf(true)];
    const expected = { revision: 3, records: [winner] };
    assert.deepEqual(await b.load(left), expected);

    // Force a real constraint error after claiming the revision and removing the previous record.
    await pool.query("ALTER TABLE clockify_sync_records ADD CONSTRAINT reject_bad_id CHECK (id <> 'rejected')");
    const invalid = { kind: "tags", id: "rejected", data: { id: "rejected" } };
    await assert.rejects(a.commit(left, 3, batch([invalid], [winner])), { code: "23514" });
    assert.deepEqual(await a.load(left), expected);
    assert.equal(await b.commit(left, 3, batch([], [winner])), true);
    assert.deepEqual(await a.load(left), { revision: 4, records: [] });
    assert.deepEqual(await b.load(right), { revision: 1, records: [other, tag] });
}

async function proveMirror(pool) {
    const { seedWorkspace } = await import("../testkit/index.mjs");
    const { createClockifyClient } = await import("@apet97/clockify115-sdk/create-client");
    const { createSync } = await import("@apet97/clockify115-sdk/sync");
    const { createPostgresAdapter } = await import("@apet97/clockify115-sdk/sync-postgres");
    const { createTestDelivery } = await import("@apet97/clockify115-sdk/webhooks");
    const mock = seedWorkspace({ scenarios: ["dst", "multiple-currencies", "archived"] });
    try {
        const ws = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() }).workspace(mock.workspaceId);
        const sync = createSync(ws, createPostgresAdapter(pool), { pageSize: 2 });
        const initial = await sync.full();
        const created = await ws.tags.create({ name: "PostgreSQL sync" });
        const receiver = sync.webhooks({ expectedToken: "fixture" });
        const event = createTestDelivery({ event: "NEW_TAG", payload: created, token: "fixture" });
        const deliver = () => receiver.receive({ headers: event.headers, payload: event.body });
        assert.equal((await deliver()).status, 200);
        assert.equal((await deliver()).status, 200);
        const after = await sync.snapshot();
        assert.equal(after.revision, initial.revision + 1);
        assert.equal(after.records.length, initial.total + 1);
        assert.ok(after.records.some((row) => row.kind === "tags" && row.id === created.id));
        await ws.tags.delete({ tagId: created.id });
        const reopened = createSync(ws, createPostgresAdapter(pool));
        const repaired = await reopened.reconcile();
        assert.deepEqual(repaired.removed, [{ kind: "tags", id: created.id }]);
        assert.equal(repaired.total, initial.total);
        assert.equal((await reopened.reconcile()).revision, repaired.revision);
    } finally {
        await mock.close();
    }
}

if (process.argv[2] === "--docker") {
    test("PostgreSQL protects concurrent sync, preserves a reader's snapshot and rolls back failed batches", async (t) => {
        // Reuse the repository's MCP dev environment. Neither the SDK nor its declarations import pg.
        const { Pool } = createRequire(new URL("../mcp/package.json", import.meta.url))("pg");
        const home = mkdtempSync(join(tmpdir(), "clockify-pg-"));
        const password = randomBytes(32).toString("hex");
        const database = "sync_" + randomBytes(8).toString("hex");
        const user = "sync_test";
        const docker = (...args) => execFileSync("docker", ["--host", "unix:///var/run/docker.sock", ...args], {
            cwd: home, env: { PATH: process.env.PATH, HOME: home, POSTGRES_PASSWORD: password },
            encoding: "utf8", timeout: 30_000,
        }).trim();
        let id;
        let pool;
        function cleanup() {
            try {
                if (id) docker("stop", "--timeout", "2", id);
            } finally {
                rmSync(home, { recursive: true, force: true });
            }
        }
        process.once("exit", cleanup);
        t.after(async () => {
            try {
                await pool?.end();
            } finally {
                process.off("exit", cleanup);
                cleanup();
            }
        });
        const container = docker("run", "--detach", "--rm", "--pull=never", "--name", "clockify-sync-" + randomUUID(),
            "--publish", "127.0.0.1::5432", "--tmpfs", "/var/lib/postgresql:rw,nosuid,size=256m",
            "--env", "POSTGRES_USER=" + user, "--env", "POSTGRES_DB=" + database, "--env", "POSTGRES_PASSWORD", image);
        assert.match(container, /^[a-f0-9]{64}$/);
        id = container;
        const mapped = docker("port", id, "5432/tcp");
        assert.match(mapped, /^127\.0\.0\.1:\d+$/);
        const port = Number(mapped.split(":")[1]);
        pool = new Pool({ host: "127.0.0.1", port, user, password, database, ssl: false,
            max: 6, connectionTimeoutMillis: 3000, statement_timeout: 5000 });
        const deadline = Date.now() + 30_000;
        for (;;) {
            try {
                await pool.query("SELECT 1");
                break;
            } catch (error) {
                if (Date.now() >= deadline) throw error;
                await delay(200);
            }
        }
        await proveStorage(pool);
        await proveMirror(pool);
        assert.equal(pool.idleCount, pool.totalCount);
    });
} else {
    console.info("To run the isolated PostgreSQL integration test, use node scripts/sync-postgres.test.mjs --docker");
}
