# Workspace sync

For individual changes with typed before and after values, use the [workspace change feed](./changes.md). It shares the scanner and webhook rules with sync and keeps its own mirror and replay log.

Mirror the records visible to one workspace credential. Follow the [offline setup](../examples/README.md#offline-workspace-examples) and run `node examples/sync.mjs` to [try it offline](../examples/sync.mjs). The example writes 24 local records, processes two deliveries for the same tag, and repairs a missed deletion. It requires no API key.

## First scan

```ts
import { DatabaseSync } from "node:sqlite";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createSync } from "@apet97/clockify115-sdk/sync";
import { createSQLiteAdapter } from "@apet97/clockify115-sdk/sync-sqlite";

const db = new DatabaseSync("workspace.sqlite");
const client = createClockifyClient({ apiKey });
const ws = client.workspace(workspaceId);
const sync = createSync(ws, createSQLiteAdapter(db), { pageSize: 100 });
const first = await sync.full();
console.log(first.revision, first.total);
const snapshot = await sync.snapshot();
const projects = snapshot.records.filter((row) => row.kind === "projects");
```

Keep the database open while using the engine. Close it with `db.close()` when finished. The SQLite adapter uses Node's built-in `DatabaseSync`. Call it outside transactions you control. It initializes `clockify_sync_revisions` and `clockify_sync_records` in the main database, preserves your pragmas, and uses bounded retries for SQLite busy errors.

The eight collections are `workspace`, `users`, `projects`, `clients`, `tags`, `tasks`, `timeEntries` and `customFields`. The scanner reads the workspace, lists users with role details and all statuses, checks both archive filters for projects, clients and tags, reads active and inactive tasks per project, lists entries per visible user without date bounds, and lists workspace custom fields. It paginates through the SDK and issues requests serially. Configure the [client rate limiter](../wrapper/README.md#staying-under-the-rate-limit) for the credential and workload.

The mirror contains the returned list data. Account-level active and default workspace references are omitted from user records. Role assignments, feature lists, working days and approval roles can arrive in different orders. The engine sorts these lists and retains duplicates. Array order elsewhere remains significant. Each row exposes a `kind`, `id` and JSON `data`. The data can contain personal information and rates. Restrict access to the database and its backups.

The scan is limited to these collections and the API caller's visibility. Other resources such as invoices, expenses, approvals and files are outside this mirror. Use a separate store for each visibility boundary. A successful scan with a less privileged credential can remove formerly visible records. A permission error, malformed record, inconsistent pagination or a failed page aborts the scan before any local changes are published. `maxPages` can cap pages per query. Hitting the cap with more available aborts the scan. The default page size is 200. Scans keep an in-memory index of the workspace and operate on snapshots. Budget memory for the full visible dataset.

## PostgreSQL

Supply your application's `pg.Pool` to the optional PostgreSQL entry point. The adapter needs permission to initialize the two tables in a consistent schema on the pool's search path. Use `pool.end()` when the application is done with the pool.

```ts
import { Pool } from "pg";
import { createPostgresAdapter } from "@apet97/clockify115-sdk/sync-postgres";
import { createSync } from "@apet97/clockify115-sdk/sync";

const pool = new Pool();
try {
    const sync = createSync(ws, createPostgresAdapter(pool));
    const result = await sync.reconcile();
    console.log(result.created.length, result.updated.length, result.removed.length);
} finally {
    await pool.end();
}
```

No database driver is a dependency of the SDK. A custom `SyncStorage` implements `load(workspaceId)` for a consistent snapshot and `commit(workspaceId, expectedRevision, batch)` for an atomic conditional write. Revision zero is an empty, uninitialized workspace. Apply all upserts and removals and advance the revision once on success. Return `false` on a version conflict without applying any changes. Keys are unique within a workspace and kind. The engine serializes local work and rescans after contention, for at most three attempts. A matching snapshot causes no write.

## Receive updates

```ts
const receiver = sync.webhooks({
    expectedToken: webhookSecret,
    onResult(result) {
        console.log(result.revision, result.created.length, result.updated.length, result.removed.length);
    },
    onError(error) {
        console.error("Sync delivery failed", error instanceof Error ? error.name : "unknown");
    },
});
// In the route for this workspace, return receiver.fetch(request).
// For a Node server, call receiver.node(request, response).
```

The engine uses the SDK's [webhook receiver](../wrapper/webhooks.ts). Configure a dedicated endpoint and token for each workspace. Some [event shapes](../wrapper/webhook-events.ts) omit the workspace ID. A conflicting workspace ID is rejected. The receiver checks the expected token in `fetch`, `node` and `receive`. It treats events as signals to refresh a collection. It never applies payload fields directly. A first delivery can initialize the mirror.

- Entry and timer events refresh the known user's entries. Task events refresh the known project's tasks. Unknown or changed parents trigger a broader scan. When a task or entry disappears from one list, the engine checks all visible parents for a move. A refresh of a single parent cannot detect a second copy elsewhere. If one scan returns the same ID under two different parents, the scan fails and preserves the previous mirror.
- User events refresh the roster and its entries. Project events refresh projects and tasks. Client and tag events refresh their corresponding collections.
- Other event names have no immediate effect. Workspace settings and custom fields refresh on reconciliation.

Duplicate or out-of-order deliveries can trigger additional reads. The SDK makes no exactly-once guarantee. In particular, a late deletion signal cannot directly delete a newer local record. Records leave the visible snapshot only after a complete successful read of their scope. A departure alone cannot prove physical deletion. Changes during a multi-page remote scan, partial visibility and missed deliveries can still leave drift.

## Repair drift

Call `await sync.reconcile()` from a job runner or start an optional in-process timer. A tick begins after the interval and waits for the previous tick and its callbacks. Stop the timer before closing the database. From inside a callback, request cancellation with `void schedule.stop()` and return. Await shutdown from outside the callback because `stop()` waits for the active handler to finish. A failed error handler stops the schedule and is surfaced by `stop()`.

```ts
const schedule = sync.schedule({
    intervalMs: 15 * 60 * 1000,
    onResult(result) { console.log(result.revision, result.total); },
    onError(error) { console.error(error instanceof Error ? error.name : "unknown"); },
});
// During application shutdown
await schedule.stop();
```

## Evidence and verification

The [SQLite capture](../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json) covers 332 records, including 300 entries. A duplicate tag notification did not publish another revision. A delayed delete notification preserved the live rename. Reconciliation repaired an omitted entry creation and tag deletion. A separate entry read confirmed the repaired fields. Both test records were removed. This run simulated deliveries locally through the receiver. The offline test replays the 64 recorded requests, then uses [nine synthetic responses](../wrapper/tests/sync-replay-fixture.ts) to check for a move after the final deletion.

The [PostgreSQL run](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213051338138.json) received one live `NEW_TAG` callback through a temporary HTTPS relay. The [receiver](../scripts/live/elevation-receiver.mjs) verified the token, event, tag ID and name. Sync fetched the tags from Clockify and committed the new tag. Clockify recorded `SUCCEEDED`, HTTP 200 and zero retries. The [probe](../scripts/live/elevation-delivery.mjs) then removed the subscription and deleted the tag. A fresh engine on the same database found the stored tag with `await reopened.snapshot()`. Calling `await reopened.reconcile()` removed it and brought the count back to 332.

That check covers one event type with the owner key. In an [earlier attempt](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213050547452.json), Clockify reported `RETRYING` and the receiver saw no verified callback. On the [next attempt](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213050943766.json), the tag persisted but the status query timed out. Check both the delivery history and the database when investigating a missed update.

The [first read comparison](../spec/evidence/cassettes/elevation/sync-stability-20261213033914031.json) and [metadata probe](../spec/evidence/cassettes/elevation/sync-metadata-20261213034111408.json) isolated ordering changes. The [subsequent comparison](../spec/evidence/cassettes/elevation/sync-stability-20261213034158890.json) produced zero changes. The [offline replay test](../wrapper/tests/sync-replay.test.ts) consumes the original 64 requests. The local [PostgreSQL test](../scripts/sync-postgres.test.mjs) uses a disposable loopback Docker container and the repository's existing development driver. After building the SDK and caching the image pinned in its [isolation helper](../scripts/lib/isolate-sync-postgres.mjs), run `node scripts/sync-postgres.test.mjs --docker`. The test covers concurrent commits, consistent reads, rollback, duplicate delivery and missed-delete repair.
