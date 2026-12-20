# Plan and apply

Use a stable key from each source row. Planning validates the entire list before looking up records and sends no writes. Run [the example](../examples/plan.mjs) with `node examples/plan.mjs` after building the SDK. It applies five of twelve changes, reopens a [SQLite journal](../examples/plan-journal.mjs) and finishes the remaining seven in a new client.

```ts
import type { WorkspaceChange } from "@apet97/clockify115-sdk/plan";
import { loadWorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";

const caller = await loadWorkspaceCaller(client, workspaceId);
const ws = client.workspace(workspaceId).withContext(caller.context);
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

To try it without a key, pass `fetch: local.fetch` from the [twin](./testkit.md) to `createClockifyClient`.
The twin applies these three changes.

Before each write, `apply` reads the record again and stops with `stale` if it changed since the
review. Only fields the update can write count. Clockify computes the others, such as a project's
`duration`, and they change with the plan's own earlier steps: the entry created above adds an hour
to the project it then renames.

Each item carries the prior record, proposed request and changed field names. Actions combine `timeEntries`, `projects`, `clients`, `tags` or `tasks` with `.create`, `.update` or `.delete`. A create takes a generated body. Supply a task's parent project in `path`. Entry creates require a start and end instant. Updates take a path and patch, using the SDK's safe replacement helpers. A delete takes the record path. No implicit archival or cascading action is added by the planner. Use one change per existing record. Plans require plain JSON data. Omit unset fields.

For JSON input, `parseWorkspaceChanges(value)` from `/plan` validates the array and returns a
frozen copy before you select a workspace. Planning then checks for repeated keys, duplicate
targets and unsafe replacements. Caller discovery uses fresh workspace and role reads. If roles
are hidden or mixed, the SDK can still enforce plan restrictions.

## Review from the CLI or MCP

The [CLI](../cli/README.md#review-and-apply-changes) takes the same array in
`clk115 plan @changes.json` and writes the full SDK snapshot by default. Review it privately,
then pass it to `clk115 apply @plan.json --budget 3 --journal changes.sqlite`. Keep the same
journal across attempts. A failed or uncertain result has a nonzero exit code.

The [MCP server](../mcp/README.md#check-access-and-review-a-batch) accepts the array as
`clockify_plan_change.changes`. It returns the proposed fields, counts and plan ID. Preview and
confirm `clockify_apply_plan` with the exact changes and budget. The server reconstructs the
SDK plan and compares the digest at each stage. Its client-local journal does not persist across
restarts. Check the recorded progress before planning any outstanding work.

## Review and execution

Running entries and entries without a verifiable end have separate risks. The [completed-entry controls](../spec/evidence/cassettes/elevation/capabilities-time-entries-20261213052308810.json) apply only to completed entries. When the original interval is incomplete or a replacement would omit its end, the plan cannot assume the observed update or deletion permission. An unsafe replacement can still fail validation.

For a new time entry linked to a task, supply both IDs. Planning and applying each read the task under its project and check the current status. Changes sharing a task reuse that read within one pass. The SDK refuses a locked entry without a known exception. It will not use an observation for a taskless entry to authorize a task. For an existing entry, bind the actor's `userId` so preflight can compare it with the owner on the fetched record.

For a team manager editing another person's time, specify `entity.managedUser` on each
change. A workspace-level assignment also needs `entity.userId` matching the entry's
owner. A plan that references two employees cannot assume that the manager oversees
both. Changing a bound caller's user ID or role is for local comparisons only. Use the
intended caller's client for both planning and applying. A saved comparison that conflicts
with the client's region or token type, or selects a named historical case, makes
both methods reject with code `scope` before dispatch.

Inspect the diff and use a budget you have chosen independently. Each planned mutation counts once, including committed changes on resume. Unchanged items and reads cost zero. A plan over budget or with a known restriction stops before its first write. Supply known entity state on the change, such as `entity: { approved: true }`, for checks that need information beyond the record. An enabled approval feature does not establish approval of an individual entry.

Inspect `item.capability.evidence` to distinguish a documented plan restriction from a measured
refusal. A documented exclusion includes the required plan, features and an upgrade suggestion.
For example, creating a private project on Free requires Basic. Changing an existing project's
visibility uses the requested visibility in the patch. Updating an unrelated field on the
project does not request a visibility change. See the [feature conditions](./capabilities.md#plans-and-regions).

The recorded project creations contained no tasks. The recorded task writes used unassigned
tasks. The planner leaves permission unknown for a project with embedded tasks or a task
with user or group assignments, including their removal. A documented plan restriction can
still exclude such a request.

A time entry replacement that changes billability gets a plan check even when it links to a
project or moves between projects. The role controls for that particular change cover only
projectless entries. Clearing a task or tag also differs from retaining it. A local required-field
rule can still block an edit whose permission is unknown.

An unknown capability stays visible for review. Check `item.restriction` as well. Local safeguards can block an unmeasured change. For example, an earlier project archive, visibility edit or task status change can affect a later entry. The planner checks the proposed state and refuses to proceed if permission in that state is unknown. Apply verifies the affected project or task again before writing the dependent item. A resume checks the current state of completed dependencies. See the [plan tests](../wrapper/tests/testkit-plan-entry-state.test.ts).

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

A reservation is saved before dispatch. A crash or uncertain response leaves a `pending` or `reconcile` record. The SDK does not repeat that create. Confirm that no sender is still active. A pending record keeps its reservation time: its worker sends only within the 30 s write deadline of it, so `ws.apply(plan, { recoverPending: true })` reads back a pending item only once it is older than that deadline plus the 5 s lag wait. Check Clockify against the original request and resolve only if the outcome can be established.

Read-back never adopts a record for an uncertain create, because Clockify cannot show whether this create or another client made an identical record. When a settled search finds exactly one new match, the item stays `reconcile`, the journal keeps the match, and `row.candidate` names that record. The create is never sent again, by this plan or a new one, until you adopt the candidate (`applied`) or reject it (`not-applied`). Adopt it only if you know it is yours:

```ts
import { resolveMutation } from "@apet97/clockify115-sdk/plan";

const row = result.results.at(-1);
if (row?.status === "reconcile" && row.record && row.candidate && isOurs(row.candidate)) {
    await resolveMutation(journal, row.journalKey, row.record, {
        outcome: "applied", entityId: row.candidate,
    });
}
```

Use `{ outcome: "not-applied" }` only after confirming the write never took effect. Leave an inconclusive outcome unresolved. A new apply skips committed changes and can continue after a decision.

## Verification

Run `make workflow-parity` to build and [compare all three clients](../scripts/check-workflow-parity.mjs)
on one local emulator. The test compares complete permission answers and two plan IDs,
including a project whose fields are in a different order. It runs an MCP preview and
confirmation, then applies a separate SDK plan through the CLI.
A fresh CLI process reopens the journal and makes no additional write.

For a completed, projectless entry, the planner reads the current `billable` value and compares it with the full replacement. It derives `changesBillable`, including when loading a serialized plan. Neither a stale flag nor a claimed actor overrides a verified owner and body. Supply the caller's ID and the known approval state. When member edits are disabled, the two manager roles also need `entity.managerBillableEdit` from the role settings. See the [billable controls](./capabilities.md#billable-status-on-an-existing-entry).

Fresh comparisons with [all roles enabled](../spec/evidence/cassettes/elevation/capabilities-validation-billable-everyone-20261213082450108.json), [member edits disabled](../spec/evidence/cassettes/elevation/capabilities-validation-billable-managers-20261213082326614.json), [only the owner enabled](../spec/evidence/cassettes/elevation/capabilities-validation-billable-admins-only-20261213082216657.json) and [initially billable entries](../spec/evidence/cassettes/elevation/capabilities-validation-billable-from-true-20261213091401505.json) matched all 32 edit predictions. The [plan tests](../wrapper/tests/testkit-plan-billable.test.ts) replay the 28 accepted replacements and check that the four restricted plans stop before dispatch. Two owner replays use an earlier read of the same untagged entry, because the second read changed `tagIds` from `null` to `[]`. The tests check both representations.

The [live import](../spec/evidence/cassettes/elevation/plan-resume-20261213030117276.json) refused a budget of 51, paused after 17 of 52 entries and reopened the SQLite journal. The remaining 35 writes produced 52 distinct entries. Reapplying the completed plan sent zero requests. All 52 were removed. A [second run](../spec/evidence/cassettes/elevation/plan-mixed-20261213030408880.json) verified one update, one deletion and one unchanged entry. [Offline child-process tests](../scripts/plan-recovery.test.mjs) exercise actual process exits both after a commit and after server acceptance before the response reaches the SDK.
