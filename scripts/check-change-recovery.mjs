// Run with Node 22.13 or later after building the SDK. Both backends are
// local. Compare the writes with a separate consumer that only sees the log.
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createClockifyEmulator, seedWorkspace } from "../testkit/index.mjs";
import { createSQLiteChangeStore } from "../wrapper/dist/esm/changes.js";
import { createClockifyClient } from "../wrapper/dist/esm/create-client.js";
import { CLOCKIFY_SIGNATURE_HEADER, CLOCKIFY_WEBHOOK_EVENT_HEADER } from "../wrapper/dist/esm/webhooks.js";

const token = "test-delivery";

function delivery(event, id) {
    return {
        headers: { [CLOCKIFY_SIGNATURE_HEADER]: token, [CLOCKIFY_WEBHOOK_EVENT_HEADER]: event },
        payload: JSON.stringify({ id, name: "Obsolete value" }),
    };
}

// A deterministic workload makes a failed round reproducible on both transports.
function choices() {
    let seed = 2801;
    return size => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
        return seed % size;
    };
}

async function exercise(ws, paging, file) {
    const pick = choices();
    const written = new Map(), consumed = new Map(), hints = [];
    let writes = 0, deliveries = 0, restarts = 0, changes = 0;
    let db, storage, producer, receiver;

    function open() {
        db = new DatabaseSync(file);
        storage = createSQLiteChangeStore(db, "local-owner");
        producer = ws.changes({ storage, intervalMs: false, ...paging });
        receiver = producer.webhooks({ expectedToken: token });
    }

    async function close() {
        try {
            await producer?.close();
        } finally {
            db?.close();
            db = undefined;
            producer = undefined;
        }
    }

    async function edit() {
        const key = pick(21);
        const previous = written.get(key);
        const name = "Review " + ++writes;
        if (!previous) {
            const tag = await ws.tags.create({ name });
            written.set(key, tag);
            hints.push(delivery("NEW_TAG", tag.id));
        } else if (pick(5) === 0) {
            await ws.tags.delete({ tagId: previous.id });
            written.delete(key);
            hints.push(delivery("TAG_DELETED", previous.id));
        } else {
            const tag = await ws.tags.update({ tagId: previous.id, name, archived: false });
            written.set(key, tag);
            hints.push(delivery("TAG_UPDATED", tag.id));
        }
    }

    try {
        open();
        const initial = await producer.reconcile();
        let cursor = initial.cursor;
        for (let round = 0; round < 80; round++) {
            const edits = 3 + pick(5);
            for (let i = 0; i < edits; i++) await edit();

            // Drop all hints every fourth round. Otherwise mix old deliveries
            // with newer ones, and send two of them twice.
            if (round % 4 !== 0) {
                const batch = Array.from({ length: 5 }, () => hints[pick(hints.length)]);
                batch.push(batch[1], batch[0]);
                deliveries += batch.length;
                const replies = await Promise.all(batch.map(item => receiver.receive(item)));
                assert.ok(replies.every(reply => reply.status === 200));
            }
            const current = await producer.reconcile();
            assert.equal((await producer.reconcile()).changes, 0);
            if (round % 5 === 4) {
                await close();
                open();
                restarts++;
            }

            // Start beyond the initial snapshot. Only track the tags we wrote,
            // and rebuild their state without reading the producer's mirror.
            for await (const row of ws.changes({ storage, mode: "replay", after: cursor })) {
                assert.equal(row.kind, "tags");
                assert.equal(row.cursor.sequence, cursor.sequence + 1);
                assert.equal(row.before?.name, consumed.get(row.id));
                assert.notEqual(row.before?.name, row.after?.name);
                if (row.after) consumed.set(row.id, row.after.name);
                else assert.ok(consumed.delete(row.id));
                cursor = row.cursor;
                changes++;
            }
            assert.deepEqual(cursor, current.cursor);
            assert.deepEqual(consumed, new Map([...written.values()].map(tag => [tag.id, tag.name])),
                "Diverged after round " + (round + 1));
        }
        assert.equal(changes, cursor.sequence - initial.cursor.sequence);
        return { writes, deliveries, restarts, changes };
    } finally {
        await close();
    }
}

const folder = await mkdtemp(join(tmpdir(), "clockify-changes-"));
const mock = seedWorkspace();
try {
    const options = { apiKey: "offline", retryPolicy: false };
    const local = createClockifyEmulator({ rateLimit: false });
    const emulator = createClockifyClient({ ...options, fetch: local.fetch }).workspace(local.workspaceId);
    const first = await exercise(emulator, {}, join(folder, "emulator.sqlite"));
    const server = createClockifyClient({ ...options, baseUrl: await mock.listen() }).workspace(mock.workspaceId);
    const second = await exercise(server, { pageSize: 5 }, join(folder, "paged.sqlite"));
    assert.deepEqual(first, second);
    console.info("Both change streams recovered all 80 rounds", first);
} finally {
    await mock.close();
    await rm(folder, { recursive: true, force: true });
}
