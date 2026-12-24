# Plan and apply

`ws.plan(changes)` checks a whole list, reads the records and sends no write. `ws.apply(plan)` writes what you reviewed and can resume. Run the [example](../examples/plan.mjs) with `node examples/plan.mjs` after you build the SDK: it applies five of twelve changes, reopens a [SQLite journal](../examples/plan-journal.mjs) and finishes the other seven in a new client.

```ts
import { loadWorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";

const caller = await loadWorkspaceCaller(client, workspaceId);
const ws = client.workspace(workspaceId).withContext(caller.context);
const plan = await ws.plan([
  // Add `billable: true` for time that you invoice. Without it, the entry is not billable, also on a billable project.
    { key: "hours-42", action: "timeEntries.create", body: {
        projectId, start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z", description: "Planning",
    } },
    { key: "rename-3", action: "projects.update", path: { projectId }, patch: { name: "Handover" } },
    { key: "old-tag-8", action: "tags.delete", path: { tagId } },
]);
for (const item of plan.items) {
    console.log(item.change.key, item.kind, item.changed, item.capability.status, item.restriction);
}
console.log(plan.counts);
```

To try it without a key, pass `fetch: local.fetch` of the [twin](./testkit.md) to `createClockifyClient`. The twin applies these three changes.

## Changes

Give each source row a stable `key`. A key stands for one change that is made one time: with the same journal, a later plan with the same key and content is `skipped` and the result is `complete`, also when a person changed the record back since then. A job that repairs a workspace each night therefore needs a new key for each run, such as `rename-3/2026-12-23`; `report: true` shows the difference as `drift`. Each item of a plan has the earlier record, the proposed request and the changed field names.

- Actions are `timeEntries`, `projects`, `clients`, `tags` or `tasks` with `.create`, `.update` or `.delete`.
- A create takes the generated body; give the parent project of a task in `path`. An entry create needs start and end.
- An update takes `path` and `patch`, and uses the safe replacement helpers of the SDK. A delete takes `path`.
- The planner adds no archive or cascade. Use one change for each existing record.
- A plan takes plain JSON data; omit unset fields. `parseWorkspaceChanges(value)` from `/plan` validates JSON input and returns a frozen copy. Planning then rejects repeated keys, duplicate targets and unsafe replacements.

## Review from the CLI or MCP

- **[CLI](../cli/README.md#review-and-apply-changes):** `clk115 plan @changes.json` writes the full SDK snapshot. Review it privately, then `clk115 apply @plan.json --budget 3 --journal changes.sqlite`. Keep the same journal for each attempt. A failed or uncertain result exits non-zero.
- **[MCP server](../mcp/README.md#check-access-and-review-a-batch):** pass the array as `clockify_plan_change.changes`. Preview and confirm `clockify_apply_plan` with the exact changes and budget; the server builds the plan again and compares the digest. Its journal does not survive a restart: check the recorded progress before you plan the rest.

## Review and execution

```ts
const result = await ws.apply(plan, {
    budget: 3, journal,
    onProgress(row) { console.log(row.position, row.total, row.key, row.status); },
});
if (!result.complete) console.log(result.results.at(-1)?.status);
```

- **Budget.** Choose it yourself. Each planned write counts one, committed changes on resume included; unchanged items and reads count zero. A plan over budget, or with a known restriction, stops before the first write.
- **Stale records.** Before each write, `apply` reads the record again and stops with `stale` if it changed since the review. Only fields that the update can write count: a project's `duration`, for example, changes when the plan's own earlier step adds an entry. `apply` also checks workspace, bound user, digest, journal and settings. An outdated plan raises `MutationPlanError` with code `stale`: review a new plan.
- **Not atomic.** Another writer can change a record between the read and the write. Changes run in order, and a partial run keeps its completed writes. The result stops at the first failed or uncertain write, with key, state and error. The next apply sends a rejected write again. For an uncertain one, see [Recovery](#recovery).
- A progress callback can throw after a durable outcome to stop. A storage error throws `PlanJournalError`.

### Permissions in a plan

`item.capability.evidence` separates a documented plan restriction from a measured refusal. A documented exclusion gives the required plan, features and an upgrade suggestion: a private project on Free needs Basic. A visibility change uses the requested visibility of the patch; another project field requests none ([feature conditions](./capabilities.md#plans-and-regions)).

Supply known entity state on the change, such as `entity: { approved: true }`: an enabled approval feature does not show that an entry is approved.

- **Running or endless entries** have their own risks. The [completed-entry controls](../spec/evidence/cassettes/elevation/capabilities-time-entries-20261213052308810.json) apply to completed entries only. A replacement without an end cannot use the observed update or delete permission.
- **Entry with a task.** Give both IDs. Plan and apply read the task under its project (one time per pass) and check its status. A locked entry without a known exception is refused, and an observation of an entry without a task does not authorize a task.
- **Existing entry.** Bind the caller's `userId`, so preflight can compare it with the owner of the record.
- **Team manager for another person.** Set `entity.managedUser` on each change; a workspace assignment also needs `entity.userId` equal to the owner. A plan with two employees does not assume that the manager oversees both.
- **Caller.** A change of the bound user ID or role is for local comparisons only: plan and apply with the client of the intended caller. A saved comparison with another region or token type, or a named historical case, makes both methods reject with `scope` before any request.
- **Assignments.** The recorded project creations had no tasks and the task writes used unassigned tasks. A project with tasks, or a task with user or group assignments (their removal included), is `unknown`, unless a plan restriction excludes it.
- **Billability** of an entry that has or gets a project is checked against the plan; the role controls of that change cover entries without a project only. To clear a task or tag differs from keeping it. A required-field rule can block an edit with unknown permission.
- For a completed entry without a project, the planner reads the current `billable` and derives `changesBillable`, also from a serialized plan. A stale flag or claimed actor does not override the verified owner and body. Supply the caller ID and the approval state; with member edits off, the two manager roles also need `entity.managerBillableEdit` ([billable controls](./capabilities.md#billable-status-on-an-existing-entry)).

An `unknown` capability stays visible for review; also read `item.restriction`, because a local safeguard can block an unmeasured change. An earlier archive, visibility edit or task status change of the same plan can affect a later entry: the planner checks the proposed state and refuses if permission there is unknown, apply verifies the project or task again, and a resume checks completed dependencies ([tests](../wrapper/tests/testkit-plan-entry-state.test.ts)).

## Recovery

The default `ws.planJournal` is in the memory of that client. To survive a restart, save the reviewed plan as JSON before you apply it, pass the same durable `PlanJournal` on each attempt and load the exact plan again. **Plans can hold business data, and the SHA-256 digest does not show who made them: accept plans from a trusted source only.**

A journal belongs to one principal. Keys are hashed with the workspace ID and the bound user ID; a key with other content is refused. Keep committed records while an import can resume. A custom adapter needs an atomic `compareAndSet` across workers, acknowledges only durable changes, uses an absent revision for a new key and raises the revision on each record.

A reservation is saved before the request. A crash or an uncertain response leaves a `pending` or `reconcile` record.

By default `apply` reads Clockify after an uncertain answer (`readBack`). For a create: if a settled, complete search finds no new match, it sends the create one more time. If it finds one or more, or cannot read, it does not send again. An update that still shows its old values, or a delete whose record is still there, is also sent once more. An update that a read cannot show, such as a new `since` of the same rate, is not sent again: the item stays `reconcile`, also when Clockify refused it: `reason` names the field and says what to check, and `error` has the answer. If an update or a delete still has no effect after the second attempt, the item is `failed`, with the answer in `error`, such as `entry_approved` for an entry in an approved period. Remove the cause and apply again, or make a new plan without this change and keep the journal. With `readBack: false` it neither reads nor sends.

To settle an item yourself:

1. Check that no sender is still active. A worker sends a pending item only within the 30 s write deadline of its reservation, so `ws.apply(plan, { recoverPending: true })` reads back only an item older than that plus the 5 s lag wait. The age comes from the clock of the computer: if workers on several machines share a journal, keep their clocks within a few seconds of each other. A worker whose clock is 40 s ahead takes a write that is still under way as abandoned and can send it a second time.
2. Compare Clockify with the original request.
3. Resolve the item only if you can establish the outcome.

A read-back never adopts a record for an uncertain create, because Clockify cannot show which client made an identical record. If a settled search finds exactly one new match, the item stays `reconcile` and `row.candidate` names the record. No plan sends that create again until you adopt the candidate (`applied`) or reject it (`not-applied`). Adopt it only if you know that it is yours:

```ts
import { resolveMutation } from "@apet97/clockify115-sdk/plan";

const row = result.results.at(-1);
if (row?.status === "reconcile" && row.record && row.candidate && isOurs(row.candidate)) {
    await resolveMutation(journal, row.journalKey, row.record, {
        outcome: "applied", entityId: row.candidate,
    });
}
```

Use `{ outcome: "not-applied" }` only after you confirmed that the write did not apply. Leave an inconclusive outcome open. A new apply skips committed changes and continues after a decision.

## Evidence

- `make workflow-parity` [compares the three clients](../scripts/check-workflow-parity.mjs) on one local emulator: complete permission answers, two plan IDs (one project with fields in another order), an MCP preview and confirmation, and a separate plan applied through the CLI. A new CLI process reopens the journal and writes nothing. A tool and a command also rename, finish and delete tasks as owner, admin and project manager.
- [All roles enabled](../spec/evidence/cassettes/elevation/capabilities-validation-billable-everyone-20261213082450108.json), [member edits off](../spec/evidence/cassettes/elevation/capabilities-validation-billable-managers-20261213082326614.json), [owner only](../spec/evidence/cassettes/elevation/capabilities-validation-billable-admins-only-20261213082216657.json) and [billable entries at the start](../spec/evidence/cassettes/elevation/capabilities-validation-billable-from-true-20261213091401505.json) matched all 32 billable edit predictions. The [plan tests](../wrapper/tests/testkit-plan-billable.test.ts) replay the 28 accepted replacements and check that the four restricted plans stop before a request. A read of an entry without tags can change `tagIds` from `null` to `[]`; the tests check both.
- A [live import](../spec/evidence/cassettes/elevation/plan-resume-20261213030117276.json) refused a budget of 51, paused after 17 of 52 entries, reopened the SQLite journal and wrote 52 distinct entries. A second apply sent no request. A [mixed run](../spec/evidence/cassettes/elevation/plan-mixed-20261213030408880.json) verified one update, one deletion and one unchanged entry.
- [Child-process tests](../scripts/plan-recovery.test.mjs) exit the process after a commit, and after the server accepted but before the SDK got the response.
