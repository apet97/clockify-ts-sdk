# Workspace sync

Sync mirrors the records that one workspace credential can see. For each change with typed before and after values, use the [workspace change feed](./changes.md): it shares the scanner and webhook rules and keeps its own mirror and replay log.

After the [offline setup](../examples/README.md#offline-workspace-examples), run `node examples/sync.mjs` to [try it](../examples/sync.mjs) without an API key. It writes 24 local records, processes two deliveries for one tag and repairs a missed deletion.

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

Keep the database open while you use the engine, then `db.close()`. The adapter uses Node's `DatabaseSync`; call it outside your own transactions. It creates `clockify_sync_revisions` and `clockify_sync_records` in the main database, keeps your pragmas and retries a busy database a bounded number of times.

The eight collections are `workspace`, `users`, `projects`, `clients`, `tags`, `tasks`, `timeEntries` and `customFields`. The scanner reads:

- the workspace;
- the users, with role details, active and inactive. The scan does not ask for limited users (`account-statuses: LIMITED`). Clockify's documentation says that the list then leaves them out, so expect no limited user and none of their entries in the mirror. No recording has one;
- projects, clients and tags, both archived and not, in one list of each kind;
- the tasks of each project, both active and done, in one list;
- the entries of each visible user, without date bounds;
- the workspace custom fields. They need the PRO plan or a higher one: on another plan the scan stops with 403 `Access Denied`.

It reads all pages, one request at a time. Set the [client rate limiter](../wrapper/README.md#staying-under-the-rate-limit) for the credential and workload.

The mirror has the list data. Each row has `kind`, `id` and JSON `data`; user records have no active or default workspace references. Role assignments, feature lists, working days and approval roles can arrive in any order, so the engine sorts them and keeps duplicates; the order of other arrays is significant. The data can have personal information and rates: **restrict access to the database and its backups**.

- Invoices, expenses, approvals, files and other resources are not mirrored.
- Use one store for each visibility boundary. A scan with a less privileged credential removes records it cannot see.
- When a list of more than one page changes during the scan, the engine reads that list again. A record that it knows leaves the snapshot only if a second read does not find it either.
- A permission error, a malformed record, inconsistent pagination or a failed page stops the scan before it publishes a change.
- `maxPages` caps the pages of each query; reaching it with more pages stops the scan. The default page size is 200.
- A scan holds an index of the whole visible workspace in memory. Each webhook also reads the whole mirror from the store and checks it, and the process answers nothing else in that time. The time grows with the number of records, up to seconds for 200,000. Run a large mirror in a process of its own.

## PostgreSQL

Pass your `pg.Pool`. The adapter needs permission to create its two tables in one schema on the search path of the pool.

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

The SDK depends on no database driver. A custom `SyncStorage` implements `load(workspaceId)`, a consistent snapshot, and `commit(workspaceId, expectedRevision, batch)`, an atomic conditional write:

- Revision zero is an empty workspace that was not initialized.
- On success, apply all upserts and removals and advance the revision one time.
- On a version conflict, apply nothing and return `false`.
- A key is unique in one workspace and kind.
- The optional `revision(workspaceId)` gives the revision alone. Without it, a scan that finds no change loads the snapshot twice.

The engine runs local work in series and scans again after contention, for at most three attempts. A matching snapshot writes nothing.

## Receive updates

```ts
const receiver = sync.webhooks({
    expectedToken: webhookSecrets, // the authToken of each webhook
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

Use one endpoint for each workspace. Clockify gives each webhook its own token (`authToken`), also in one workspace, so keep them all and pass them as a list. The receiver is the SDK's [webhook receiver](../wrapper/webhooks.ts): `fetch`, `node` and `receive` check the token. Some [event shapes](../wrapper/webhook-events.ts) have no workspace ID; a conflicting one is rejected. An event only tells the engine to read a collection again: **payload fields are never applied**. A first delivery can initialize the mirror.

| Event | What is read again |
| --- | --- |
| Entry, timer | The entries of the known user |
| Task | The tasks of the known project |
| User | The roster and its entries |
| Project | Projects and tasks |
| Client, tag | That collection |
| Other | Nothing. Workspace settings and custom fields refresh on reconciliation. |

An unknown or changed parent gives a broader scan. If a task or entry leaves one list, the engine checks all visible parents for a move; a refresh of one parent cannot find a second copy elsewhere. If one scan has the same ID under two parents, it fails and keeps the earlier mirror.

Deliveries for the same list (the entries of one user, the tasks of one project, or one collection) that wait for a read share it: `onResult` runs one time, and each of them gets the status of that read. When one of them needs the broader scan, such as a deletion, that scan also answers every waiting delivery for the same collections. A duplicate or out-of-order delivery can cause more reads. There is no exactly-once guarantee. A late deletion event cannot delete a newer local record: a record leaves the snapshot only after a complete read of its scope, and that does not prove a physical deletion.

## Repair drift

Changes during a multi-page scan, partial visibility and missed deliveries can leave drift. Call `await sync.reconcile()` from a job runner, or start a timer:

```ts
const schedule = sync.schedule({
    intervalMs: 15 * 60 * 1000,
    onResult(result) { console.log(result.revision, result.total); },
    onError(error) { console.error(error instanceof Error ? error.name : "unknown"); },
});
// During application shutdown
await schedule.stop();
```

A tick starts after the interval and after the earlier tick and its callbacks end. Stop the timer before you close the database. `stop()` waits for the active handler, so inside a callback use `void schedule.stop()` and return. If an error handler fails, the schedule stops and `stop()` reports it.

## Evidence

| Recorded check | Result |
| --- | --- |
| [SQLite capture](../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json), 332 records with 300 entries, deliveries simulated through the local receiver | A duplicate tag notification made no new revision. A late delete notification kept the live rename. Reconciliation repaired a missed entry creation and tag deletion. |
| [PostgreSQL run](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213051338138.json), one live `NEW_TAG` callback with the owner key | Clockify recorded `SUCCEEDED`, HTTP 200, zero retries. Sync read the tag and committed it. After the subscription and tag were removed, a new engine on the same database found the tag with `await reopened.snapshot()`, and `await reopened.reconcile()` removed it, back to 332. |
| [Earlier attempt](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213050547452.json) | Clockify reported `RETRYING` and no verified callback arrived. |
| [Next attempt](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213050943766.json) | The tag was saved, but the status query timed out. |

If an update is missing, check the delivery history and the database. Only one event type with the owner key was checked live.

The order of some arrays differs between reads ([comparison](../spec/evidence/cassettes/elevation/sync-stability-20261213033914031.json), [probe](../spec/evidence/cassettes/elevation/sync-metadata-20261213034111408.json)); a [later comparison](../spec/evidence/cassettes/elevation/sync-stability-20261213034158890.json) had zero changes.

The [offline replay test](../wrapper/tests/sync-replay.test.ts) consumes the 64 recorded requests, then [nine synthetic responses](../wrapper/tests/sync-replay-fixture.ts) for a move after the last deletion. For the [PostgreSQL test](../scripts/sync-postgres.test.mjs) (concurrent commits, consistent reads, rollback, duplicate delivery, missed delete), build the SDK, cache the image pinned in the [isolation helper](../scripts/lib/isolate-sync-postgres.mjs) and run `node scripts/sync-postgres.test.mjs --docker`.
