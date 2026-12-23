# Workspace change feed

`ws.changes()` compares trusted Clockify reads with its last committed mirror and gives you each difference. Use it to keep a local index, count billable entries or act when a project changes. Verified webhooks make it read again, and reconciliation finds changes that had no delivery.

Offline examples (see the [setup](../examples/README.md#offline-workspace-examples)):

- `node examples/changes.mjs` ([source](../examples/changes.mjs)) checkpoints a tag count, reopens SQLite after the first event and recovers a pending rename and a deletion that had no webhook.
- `node examples/emulator-changes.mjs` ([source](../examples/emulator-changes.mjs), needs the built SDK and testkit) passes a real HTTP `Request` to the receiver in memory: the emulator queues a `NEW_TAG` event, two scans find the rename and deletion, and the virtual clock resets the request quota between scans.

## Read the stream

Get `ws` from `client.workspace(workspaceId)`. Construction starts no request and no timer. Without a storage option, each feed starts empty in its own memory. The feed reads the custom fields, so the workspace needs the PRO plan or a higher one ([what a scan reads](./sync.md#first-scan)).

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

`RecordChange` is a discriminated union: narrow `kind` for the fields of a collection (`RecordChange<"tags">` has tag data) and `type` for the values. Row values are immutable.

| `type` | `before` | `after` | Meaning |
|---|---|---|---|
| `created` | `null` | Current | First seen in this mirror, the first scan included |
| `updated` | Previous | Current | Normalized values changed. A change of JSON key order is not one. |
| `removed` | Previous | `null` | A completed read of the scope no longer returned the row |

Each change has `workspaceId`, `kind`, `id` and a `source`: `initial` (the first snapshot), `webhook` or `reconcile`; `source === "initial"` separates the opening snapshot from later changes.

- One refresh commits all its changes at one `revision`, in the text order of the key `kind/id`. Each gets a unique, rising `cursor.sequence` in the same `cursor.stream`.
- This is the **order of local observation**. Events can share the local UTC `observedAt`. Clockify can deliver webhooks late or out of order.
- An unchanged read gives no event and keeps the revision and sequence. A rename from A to B and back gives two changes only if both reads happened.
- Snapshot records are in `kind/id` order.

Recorded lists can omit a user's email, a project's color or its template flag, so these fields are optional. Project and task durations and custom field descriptions can be `null`, as can cost and hourly rates on projects, project memberships and tasks. The scanner drops the active and default workspace preferences of users; a storage adapter must omit them from snapshots and from both sides of a change. The feed checks required fields before it publishes and when it reads storage: a tag without a name in a successful response fails the refresh and keeps the earlier mirror and cursor. A name that Clockify adds to a list of names, such as a task status, an entry type, a feature or a format, passes as it is. The types have the known names plus `string`, so give a `switch` a branch for the others.

## Resume with SQLite

Give the store a private, stable scope name for this credential and visibility. Workspace IDs are separate inside a scope. **Use another scope for another role, principal or visibility policy**, because the old log can have data that the new reader must not see. Scope names are stored as plain text: never use a credential as one.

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

`after: null` starts at the beginning. Save the **whole cursor** after each event, also after an event that your filter skips, and pass it as `after` to continue after that change, also in the middle of a revision. Each consumer needs its own checkpoint.

Commit your update and its cursor in one transaction, as the [offline example](../examples/changes.mjs) does. For external work, use `(stream, sequence)` as the idempotency key or enqueue it in a transaction: a crash after a side effect and before the checkpoint can deliver it again.

To start an index from the current state, call `await feed.reconcile()`, then `const snapshot = await feed.snapshot()`. Install `snapshot.records` and `snapshot.cursor` together, and open a new feed on the same storage with `after: snapshot.cursor`. The snapshot is consistent even with another writer; before initialization it has an empty array and a null cursor. The cursor of a scan result covers every change it published: use it only if you have the whole state.

## Delivery and recovery

| Mode | Behavior |
|---|---|
| `follow` (default) | Reads the history, reconciles at the start and waits for changes. Repairs every 15 minutes by default. |
| `once` | Reconciles fully, delivers through its committed cursor and ends. For scheduled jobs. |
| `replay` | Reads to the head that the first pull saw, then ends. Needs storage and sends no Clockify request. |

A replay that started at head 103 stops there, also if a writer commits 104 meanwhile. Pass the last cursor to a new reader to get 104.

Attach the receiver to the feed that your application reads. Register the webhook in Clockify yourself, and route the requests of this one workspace to the receiver.

```ts
const feed = ws.changes({ storage, after, signal });
const receiver = feed.webhooks({
    expectedToken: webhookSecrets, // the authToken of each webhook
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

- The receiver checks the token and limits the body size. Use one route for each workspace. Clockify gives each webhook its own token (`authToken`), also in one workspace, so keep them all and pass them as a list.
- It uses [the rules of sync](./sync.md#receive-updates). It never builds a request path from a delivery ID and never copies delivery fields into the mirror. An unknown event does nothing.
- A recognized event gets a success only after its refresh ends. A failed refresh returns HTTP 500 and can be retried. A conflicting workspace ID fails the refresh.
- A late delete event can give an update, if the API returns a newer value. Two `NEW_TAG` deliveries after a first scan give one `created` change, with the name from the fresh list.
- Keep the periodic scan on: it repairs missed and failed deliveries.

A task or entry that leaves one parent is checked in the other visible parents first; a move is one update. A webhook refresh reads only the known parent while it still lists the row, so a copy under another parent stays unseen until reconciliation. Conflicting copies under two parents in one scan fail the refresh. An empty page with `Last-Page: false` also stops it. Each row is checked against the requested archived or task status filter, so a repeated active page cannot erase archived records.

The timer runs while the iterator waits; a paused reader checks for a late reconciliation between pages. With `intervalMs: false`, call `await feed.reconcile()` yourself. A write of another process is visible at the next storage read; only refreshes of the same feed wake a sleeping reader at once. One iterator runs its pulls in series: use a reader for each independent consumer.

- A failed automatic scan rejects the pending read and ends the iterator. Open a feed with the last acknowledged cursor.
- A failed `reconcile()` rejects its own promise; the feed stays usable.
- An aborted `signal` rejects the pending read and stops HTTP requests. `break` or `await feed.close()` stops the reader.
- The feed waits for a blocked storage read at shutdown. Give custom storage operations a timeout, and close the storage after `close()` ends. A transaction in progress can finish, and its changes stay replayable.

## Storage and retention

The SQLite adapter uses Node's `DatabaseSync` and creates `clockify_change_streams`, `clockify_change_records` and `clockify_change_log` in the main database. You own the connection; do not use it inside your own transactions. Mirror and history advance in one transaction. A competing write causes a new scan, at most three attempts. The tables are not those of `createSync`.

The history has earlier values of updated and removed records: **restrict access to the database and backups**. After **all** consumers acknowledged a cursor, `await storage.pruneThrough(ws.workspaceId, cursor)` removes the history up to it. Mirror and sequence stay; a new consumer needs a snapshot or a retained checkpoint.

`ChangeCursorError` from `@apet97/clockify115-sdk/changes` says whether the cursor is invalid, from another stream (`foreign`), beyond the head (`ahead`), expired or followed by a gap. A wrong cursor never jumps to the latest event. Check the workspace, scope and database first. For expired history, rebuild from a snapshot; for missing rows, inspect the storage.

A custom `ChangeStorage` must:

- never lower the head sequence of a stream (a reader that sees a shorter log stops);
- give consistent `load` and `read` results and an atomic conditional `commit`;
- in `load(workspaceId, after)`, reject an expired position in the same read that returns the mirror;
- return contiguous rows through the limit or head, reject missing history, and keep the `kind/id` keys of a revision in rising text order across pages;
- check the expected cursor also for a no-op, and return `false` on contention without publishing;
- keep the stream identity until a reset.

## Scope and evidence

The scanner covers the [eight sync collections](./sync.md#first-scan). It drops the active and default workspace preferences of users and normalizes unordered settings and role assignments. A full scan lists tasks per project and time entries per user, so use a credential that can read them all and [pace requests](../wrapper/README.md#staying-under-the-rate-limit). A denied page, invalid scope, repeated page or `maxPages` cut stops the scan. Workspace and list reads need HTTP 200 without `Content-Range`, the workspace must be one record, and a list cannot exceed the page size. A partial reply changes neither snapshot nor cursor. The page size defaults to 200. A scan holds the visible data in memory, and the in-memory feed keeps unread changes: for a long-running consumer, use durable storage and retention.

A removal can be a change of visibility. Collections are read one at a time, so a concurrent edit can leave drift until the next scan, and a record created and removed between reads is never seen. The feed is not an audit trail. The [experimental entity operations](../wrapper/docs/resources/entityChangesExperimental.md) have date-range queries of creations, updates and deletions; the [Clockify OpenAPI](../spec/official/clockify.official.openapi.yaml) says what they leave out when a creation and a later change fall in one window.

Evidence:

- The [emulator test](../wrapper/tests/changes-emulator.test.ts): a tag notification arrives before the tag is readable and two acknowledgements are lost; three deliveries publish one creation, and reconciliation finds a later rename.
- The [replay test](../wrapper/tests/changes-replay.test.ts) consumes the 64 requests of the [recorded sync run](../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json), then [nine synthetic responses](../wrapper/tests/sync-replay-fixture.ts). After 332 first records it observes a creation, a rename, two repairs in one revision and a removal. A duplicate delivery adds no change. The deliveries were simulated.
- The [storage tests](../wrapper/tests/changes-storage.test.ts) cover restart, contention and rollback.
- The [recovery check](../scripts/check-change-recovery.mjs) (build the SDK, Node 22.13 or later, `node scripts/check-change-recovery.mjs`) applies 80 rounds of tag edits to the emulator and the mock server with five-item pages. A second reader rebuilds the names from changes alone and compares them after each round. Every fourth round sends no notification, and every fifth round reopens SQLite.
