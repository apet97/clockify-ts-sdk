# Plan and apply

Use a stable key from each source row. Planning validates the entire list before looking up records and sends no writes. Run [the example](../examples/plan.mjs) with `node examples/plan.mjs` after building the SDK. It applies five of twelve changes, reopens a [SQLite journal](../examples/plan-journal.mjs) and finishes the remaining seven in a new client.

```ts
import type { WorkspaceChange } from "@apet97/clockify115-sdk/plan";

const ws = (await client.workspace(workspaceId).withSettings("member")).withContext({ userId });
const changes: WorkspaceChange[] = [
    { key: "hours-42", action: "timeEntries.create", body: {
        projectId, start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z", description: "Planning",
    } },
    { key: "rename-3", action: "projects.update", path: { projectId }, patch: { name: "Handover" } },
    { key: "old-tag-8", action: "tags.delete", path: { tagId } },
];
const plan = await ws.plan(changes);
for (const item of plan.items) {
    console.log(item.change.key, item.kind, item.changed, item.capability.status, item.restriction);
}
console.log(plan.counts);
```

Each item carries the prior record, proposed request and changed field names. Actions combine `timeEntries`, `projects`, `clients`, `tags` or `tasks` with `.create`, `.update` or `.delete`. A create takes a generated body. Supply a task's parent project in `path`. Entry creates require a start and end instant. Updates take a path and patch, using the SDK's safe replacement helpers. A delete takes the record path. No implicit archival or cascading action is added by the planner. Use one change per existing record. Plans require plain JSON data. Omit unset fields.

## Review and execution

Inspect the diff and use a budget you have chosen independently. Each planned mutation counts once, including committed changes on resume. Unchanged items and reads cost zero. A plan over budget or with a known restriction stops before its first write. An unknown capability is visible for review and can be attempted. Supply known entity state on the change, such as `entity: { approved: true }`, for checks that need information beyond the record. An enabled approval feature does not establish approval of an individual entry.

```ts
const result = await ws.apply(plan, {
    budget: 3, journal,
    onProgress(row) { console.log(row.position, row.total, row.key, row.status); },
});
if (!result.complete) console.log(result.results.at(-1)?.status);
```

The SDK checks the workspace, bound user, content digest, journal and current outstanding diff. It refreshes settings and checks for changed records. An outdated plan raises `MutationPlanError` with code `stale`. Review a new plan. The reads and writes are separate HTTP calls, so another writer can still change a record in between. Changes run in order. A partial run leaves completed writes in place. A progress callback may throw after a durable outcome to stop the loop. Storage errors throw `PlanJournalError`. The result stops at the first failed or uncertain write. Its entry includes the key, state and any available error. Only a definite rejection allows another attempt on the next explicit apply.

## Recovery

The default `ws.planJournal` lives in memory for that SDK client. For process restarts, save the reviewed plan privately as JSON before applying it. Pass the same durable `PlanJournal` on every attempt and reload the exact plan. Plan records can contain business data. The SHA-256 digest detects accidental changes and cannot establish authorship. Accept plans only from a trusted source.

Scope a journal to one principal. Keys are hashed with workspace ID and optional bound user ID. A key with different change content is refused. Retain committed records while an import can be resumed. An adapter must implement atomic `compareAndSet` across workers and acknowledge only durable changes. Use an absent revision for a new key. Each subsequent record increments the revision. The SQLite example uses Node's built-in module outside the SDK.

A reservation is saved before dispatch. A crash or uncertain response leaves a `pending` or `reconcile` record. The SDK does not repeat that create. Confirm that no sender is still active. Check Clockify against the original request and resolve only if the outcome can be established.

```ts
import { resolveMutation } from "@apet97/clockify115-sdk/plan";

const row = result.results.at(-1);
if (row?.status === "reconcile" && row.record && verifiedEntryId) {
    await resolveMutation(journal, row.journalKey, row.record, {
        outcome: "applied", entityId: verifiedEntryId,
    });
}
```

Use `{ outcome: "not-applied" }` only after confirming the write never took effect. Leave an inconclusive outcome unresolved. A new apply skips committed changes and can continue after a decision.

## Verification

The [live import](../spec/evidence/cassettes/elevation/plan-resume-20261213030117276.json) refused a budget of 51, paused after 17 of 52 entries and reopened the SQLite journal. The remaining 35 writes produced 52 distinct entries. Reapplying the completed plan sent zero requests. All 52 were removed. A [second run](../spec/evidence/cassettes/elevation/plan-mixed-20261213030408880.json) verified one update, one deletion and one unchanged entry. [Offline child-process tests](../scripts/plan-recovery.test.mjs) exercise actual process exits both after a commit and after server acceptance before the response reaches the SDK.
