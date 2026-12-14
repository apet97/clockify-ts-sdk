# Workspace change feed

Use `ws.changes()` to maintain a local index, count billable entries or run an automation when a project changes. The feed compares trusted Clockify reads against its last committed mirror. Verified webhooks prompt a refresh. Reconciliation finds changes that arrived without a delivery.

Try [the offline example](../examples/changes.mjs) with `node examples/changes.mjs` after the [offline setup](../examples/README.md#offline-workspace-examples). It checkpoints a tag count, reopens SQLite after the first event and recovers both a pending rename and a deletion that never got a webhook. The example uses only the local testkit.

The [emulator example](../examples/emulator-changes.mjs) exercises the receiver with an actual HTTP `Request` delivered in memory. Run `node examples/emulator-changes.mjs` with the local SDK and testkit built. The emulator queues a `NEW_TAG` event for creation. Two subsequent scans find the rename and deletion. Advancing its virtual clock resets the simulated request quota between scans.

## Read the stream

Use `ws` from `client.workspace(workspaceId)`. Construction starts no HTTP requests or timers. With no storage option each feed uses its own memory and starts empty.

```ts
const feed = ws.changes({ intervalMs: 15 * 60_000, signal });
try {
    for await (const change of feed) {
        if (change.kind === "timeEntries" && change.type === "updated") {
            if (change.before.billable !== change.after.billable) {
                console.log("Billable status changed at sequence", change.cursor.sequence);
            }
        }
    }
} finally {
    await feed.close();
}
```

`RecordChange` is a discriminated union. Narrow `kind` to get the observed fields for a collection and `type` to see the available values. For example, `RecordChange<"tags">` carries tag data. The row values are immutable.

Recorded lists can omit a user's email, a project's color or its template flag. These fields are optional. Project and task durations and custom field descriptions can be `null`. Cost and hourly rates can also be `null` on projects, project memberships and tasks. The scanner drops each user's active and default workspace preferences. Storage adapters must omit them from snapshots and both sides of every change.

The feed checks required fields before publication and when reading from storage. If a successful response contains a tag without a name, the refresh fails and leaves the previous mirror and cursor intact.

| `type` | `before` | `after` | Observation |
|---|---|---|---|
| `created` | `null` | Current | First seen in this mirror, including the initial scan. |
| `updated` | Previous | Current | Normalized values changed. Replay rejects an update that only reordered JSON object keys. |
| `removed` | Previous | `null` | A completed read of the relevant scope no longer returned the row. |

Each change identifies the workspace, collection and record by `workspaceId`, `kind` and `id`. Its `source` is `initial`, `webhook` or `reconcile`. Use `source === "initial"` to separate the opening snapshot from later arrivals.

One successful refresh commits all its changes at the same `revision`. The feed orders them by the text key `kind/id` within that revision. Each gets a unique, increasing `cursor.sequence` in the same `cursor.stream`. This is **local observation order**. Multiple events can have the same local UTC `observedAt` timestamp. Clockify can deliver webhooks late or in a different order from the edits.

An unchanged read produces no event and leaves the revision and sequence untouched. A rename from A to B and back to A produces two changes if both transitions are observed. If the intermediate value was never read, there is nothing to emit.

Both built-in stores return snapshot records in `kind/id` order. A newly created tag appears with the other tags in the snapshot, even if its event is last in the log.

## Resume with SQLite

Supply a private, stable scope name for this credential and visibility boundary. The store separates workspace IDs within a scope. Use a different scope for a different role, principal or visibility policy. The previous log can contain data the new reader may no longer be allowed to see. Scope names are stored in plaintext. Never use credentials as scope names.

```ts
import { DatabaseSync } from "node:sqlite";
import type { ChangeCursor, RecordChange, Workspace } from "@apet97/clockify115-sdk";
import { createSQLiteChangeStore } from "@apet97/clockify115-sdk/changes";

async function catchUp(
    ws: Workspace,
    after: ChangeCursor | null,
    applyAndCheckpoint: (change: RecordChange) => Promise<void>,
) {
    const db = new DatabaseSync("reporting.sqlite");
    try {
        const storage = createSQLiteChangeStore(db, "reporting-owner");
        for await (const change of ws.changes({ storage, after, mode: "once" })) {
            await applyAndCheckpoint(change);
        }
    } finally {
        db.close();
    }
}
```

Pass `null` to start from the beginning. Save the **whole cursor** after handling each event, including events your filter skips. Pass it back in `after` to resume strictly after that change, even halfway through a revision. Every consumer needs a separate checkpoint. The SDK has no way to know whether your application finished processing an event.

Commit each application update and its cursor in one transaction. The [offline example](../examples/changes.mjs) does both in a single SQL statement. For external work, use the pair `(stream, sequence)` as an idempotency key or enqueue it transactionally. A crash after a side effect and before its checkpoint can cause redelivery.

To bootstrap an index from current state, call `await feed.reconcile()` followed by `const snapshot = await feed.snapshot()`. Install `snapshot.records` and `snapshot.cursor` together. Open a new feed on the same storage with `after: snapshot.cursor`. The snapshot reads records and the matching cursor together, even with another writer. Before initialization it returns an empty array and a null cursor. A scan result's cursor covers every change it published. Use that cursor only when the whole corresponding state is already accounted for.

## Delivery and recovery

| Mode | Behavior |
|---|---|
| `follow` (default) | Read available history, reconcile on startup and keep waiting for changes. Repair every 15 minutes by default. |
| `once` | Run a full reconciliation, deliver through its committed cursor and finish. Suitable for scheduled jobs. |
| `replay` | Read through the local head seen on the first pull, then finish. Requires storage and makes no Clockify requests. |

Suppose replay starts with sequence 103 at the head and a writer commits 104 while you process the first page. This replay stops at 103. Pass its last cursor in `after` to a new reader on the same store to pick up 104.

Attach the receiver to the same feed that your application reads. Configure the webhook in Clockify and route requests for just this workspace to that receiver. The SDK does not register subscriptions for you.

```ts
const feed = ws.changes({ storage, after, signal });
const receiver = feed.webhooks({
    expectedToken: webhookSecret,
    onError(error) {
        console.error("Refresh failed", error instanceof Error ? error.name : "unknown");
    },
});
// In a Fetch route, return receiver.fetch(request).
// In a Node HTTP handler, await receiver.node(request, response).
try {
    for await (const change of feed) await applyAndCheckpoint(change);
} finally {
    await feed.close();
}
```

The receiver checks the webhook token and bounds the body size. Use a dedicated token and route for each workspace. Some event shapes omit the workspace ID. A conflicting ID on a recognized event fails the refresh. The receiver uses [the same scopes as sync](./sync.md#receive-updates). It never builds a request path directly from a delivery ID or copies delivery fields into the mirror. Unknown events have no immediate effect. A delayed delete can result in an update if the API returns a newer value.

A successful response for a recognized event waits for the refresh to finish. Duplicate hints can cause more reads. Hints that arrive during an active read trigger another scan. A failed refresh returns HTTP 500 and can be retried. Keep the periodic scan enabled to repair missed or failed deliveries.

For example, two `NEW_TAG` deliveries may arrive after the initial scan has read the tag list. If the tag is visible on the next read, the feed emits a single `created` change with source `webhook`. Its name comes from the fresh list, even if the delivery still contains an earlier name.

When a task or time entry disappears from one parent, the feed checks the other visible parents before publishing a removal. A move keeps the same ID and produces one update. A webhook refresh can read only the known parent when it still lists the row. A duplicate under an unread parent can go undetected until reconciliation. If one scan returns conflicting copies under two parents, the refresh fails and leaves the previous cursor and mirror intact. An empty page marked `Last-Page: false` also aborts the refresh. The feed checks each row against the requested archived or task status filter. This prevents a repeated active page from erasing archived records.

The timer runs while the iterator waits. A paused reader checks for overdue reconciliation between pages as it resumes. Set `intervalMs: false` to drive later scans with `await feed.reconcile()` yourself. Writes from a different process become visible on the next storage read. Only refreshes on the same feed can wake a sleeping reader immediately. One iterator serializes its pulls. Use separate readers for independent consumers.

A failed automatic scan rejects the pending read and ends the iterator. Recover by opening a feed with the last acknowledged cursor. A failed explicit `reconcile()` rejects its own promise and leaves the feed available for retry. Aborting `signal` rejects a pending read with the abort reason and interrupts HTTP requests. Breaking the loop or calling `await feed.close()` stops the reader. A blocked storage read cannot delay cancellation of `next()`. The feed still waits for that read during shutdown. Give custom storage operations a timeout and let close finish before closing storage. A transaction already in progress may finish and its changes remain replayable.

## Storage and retention

The SQLite adapter uses Node's built-in `DatabaseSync`. It creates `clockify_change_streams`, `clockify_change_records` and `clockify_change_log` in the main database. It leaves connection settings and lifetime to the caller. Use it outside caller-owned transactions. The current mirror and history advance in one transaction. A competing write forces a fresh scan, with at most three attempts. The feed uses separate tables from `createSync`. Use the feed's own snapshot when you need both a current mirror and replay.

History includes earlier values of updated and removed records. Restrict access to the database and backups. Once **all** consumers have acknowledged a cursor, call `await storage.pruneThrough(ws.workspaceId, cursor)` to remove history through that position. The mirror and sequence survive pruning. A new consumer then needs a current snapshot or a retained checkpoint.

`ChangeCursorError` from `@apet97/clockify115-sdk/changes` distinguishes an invalid cursor, a different stream (`foreign`), a position beyond the head (`ahead`), an expired checkpoint and a gap. A wrong cursor never silently jumps to the latest event. Check workspace, scope and database first. For expired history, rebuild from a snapshot. Investigate missing rows or storage damage before resuming.

A custom `ChangeStorage` must never lower the sequence at the head of a stream. If a reader sees that the log shrank between pages, it stops before requesting more data. The store must provide consistent `load` and `read` results and an atomic conditional `commit`. When `load(workspaceId, after)` receives a checkpoint, reject an expired position in the same read that returns the mirror. This lets a writer without a checkpoint keep working after pruning and stops a reader with an expired checkpoint before any further API requests. Return contiguous rows through the requested limit or head and reject missing history. Within each revision, keep the keys `kind/id` in strictly increasing text order across pages. The reader checks adjacent changes it receives, including across page boundaries. A resume cursor alone contains no previous key. Check the expected cursor even on a no-op. On contention, return false without publishing anything. Keep the stream identity stable until the store is reset.

## Scope and evidence

The scanner covers the [eight sync collections](./sync.md#first-scan). It omits active and default workspace preferences from users and normalizes known unordered settings and role assignments. A full scan lists tasks per project and time entries per user. Choose a credential that can read all those collections and [pace requests](../wrapper/README.md#staying-under-the-rate-limit). A denied page, invalid scope, repeated page or `maxPages` truncation aborts the scan. Workspace and list reads require HTTP 200 without `Content-Range`. The workspace must arrive as a single record. A list cannot exceed the requested page size, even if the server marks the response as final. A partial reply leaves both the snapshot and the cursor unchanged. Page size defaults to 200. Scans hold the visible dataset in memory. The default in-memory feed also retains unread changes until the consumer advances. Use durable storage and a retention policy for long-running consumers.

Removal can reflect a visibility change. The SDK reads each collection separately, so concurrent edits during pagination can leave drift until another scan. Records created and removed between reads can be invisible. The [experimental entity operations](../wrapper/docs/resources/entityChangesExperimental.md) expose separate date-range queries for creations, updates and deletions. The [Clockify OpenAPI](../spec/official/clockify.official.openapi.yaml) describes exclusions when creation and a later update or deletion fall in the same window. The feed uses ordinary list reads and its own cursor. It cannot reconstruct a complete audit trail.

The [emulator integration test](../wrapper/tests/changes-emulator.test.ts) sends a tag
notification before the tag is readable, then loses two acknowledgements. Three
deliveries publish one creation. A later reconciliation picks up the rename
without a notification. Resuming from the creation cursor returns only that rename.

The [offline replay test](../wrapper/tests/changes-replay.test.ts) consumes all 64 requests from the [recorded sync run](../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json). The recording ends after reading the original user's empty entry list. The test then uses [nine synthetic responses](../wrapper/tests/sync-replay-fixture.ts) for the extra roster and entry checks. After 332 initial records, it observes a creation, a rename, two repairs in one revision and a final removal. Duplicate delivery adds no change. These delivery hints were simulated. The [storage tests](../wrapper/tests/changes-storage.test.ts) cover restart, contention and rollback locally.

To check recovery after missed deliveries and reopening SQLite, build the SDK and run
`node scripts/check-change-recovery.mjs` on Node 22.13 or later. The
[recovery check](../scripts/check-change-recovery.mjs) applies the same 80 rounds
of tag edits to the emulator and to the local mock server with five-item pages.
A separate reader uses the saved cursor to rebuild the tag names from changes
alone. After every round it compares those names with the successful writes.
Every fourth round omits all notifications. Every fifth round closes and
reopens SQLite before the reader resumes. Multiple edits between observations
can produce one visible change.
