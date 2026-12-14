# Workspace intents

Use these calls when you want the SDK to look up names, convert local time and check known restrictions before a write. Run `node examples/intents.mjs` after building the SDK for an [offline example](../examples/intents.mjs).

```ts
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { IntentRefusedError, IntentResolutionError } from "@apet97/clockify115-sdk/intents";

const client = createClockifyClient({ apiKey });
const workspace = await client.workspace(workspaceId).withSettings("member");
const ws = workspace.withContext({ userId, timeZone: "America/Los_Angeles" });
try {
    const receipt = await ws.work.log({
        project: "Handover", task: "Review", duration: "1h 30m", date: "2026-03-08",
        time: "01:30", description: "Weekly review", billable: false, tags: ["Internal"],
    });
    console.log(receipt.returned.id, receipt.warnings);
} catch (error) {
    if (error instanceof IntentResolutionError) console.log(error.kind, error.noun, error.candidates);
    else if (error instanceof IntentRefusedError) console.log(error.action, error.reason, error.recovery);
    else throw error;
}
```

## Resolve one reference

Use the read-only resolver when you need an ID for a separate call. The CLI and MCP adapters
share this search. A `value` that looks like a Clockify ID passes through without a read.
A `name` always means a literal name, including a string of 24 hexadecimal characters.
The resolver trims the search term. It compares Unicode spellings locally so a literal
server filter cannot hide an equivalent accent. Two matching IDs require a choice.

Names skip returned archives by default. With `includeArchived: true` an archive
returned by the list can also match. The option does not expand a server’s list.
When a literal name matches only archived records in the results, the default
lookup reports `not-found` with those candidates. The MCP work package stops
before creating or reusing that name. Choose an active record by ID or another name.

```ts
import { resolveIntentRef } from "@apet97/clockify115-sdk/intents";

const project = await resolveIntentRef(client, workspaceId, {
    kind: "project", name: "Handover", clientId,
});
const task = await resolveIntentRef(client, workspaceId, {
    kind: "task", value: "Review", projectId: project.id,
});
```

The resolver supports projects, clients, tasks, tags, users, time-off policies and expense
categories. Give a task its project ID to avoid searching hydrated project lists. The
workspace-wide task search stops after five pages and reports incomplete coverage.
`readProjectTasks(client, workspaceId, projectId)` distinguishes a refused project read
from a verified list. Partial results cannot prove that a new object is needed.
A missing ID cannot select someone whose name happens to match the ID. If a requested
client could not be created, the work package will not reuse another client’s project
by name.

## References and receipts

A string or `{ name }` must match the full visible name after the SDK's Unicode normalization, trimming and case folding. Use `{ id }` to choose an ID, even for a name that looks like an ID. A task with a project is resolved inside that project. Without a project the SDK can search all active projects and infer the task's parent. Scope the task when possible to reduce reads. Repeated tags appear once.

An ambiguous match raises `IntentResolutionError` with candidate IDs, names and any known parent IDs. A missing match has kind `not-found`. A truncated or unverifiable search has kind `incomplete`. Choosing a candidate is up to the caller. The visible set depends on the credential. A failed API call may still throw its ordinary SDK error.

`ws.projects.ensure(name)`, `ws.clients.ensure(name)` and `ws.tags.ensure(name)` reuse an active match or create one. On a create conflict the SDK checks again for a unique match. Concurrent identical calls on one client and workspace share the create. A receipt gives `resolved`, `sent` (the scoped mutation and its input), `returned` and `warnings`. An ensure receipt also reports `created`. Reads are omitted from `sent`, which is null when the call issued no mutation. Receipts contain business data. Treat them as private.

## Time, timers and preflight checks

A duration is a positive integer number of elapsed seconds or a string such as `1h 30m` or `PT1H30M`. A duration alone ends now. Use `start` with a UTC offset or `Z` for an instant. For a local `date`, use `time` in HH:mm or HH:mm:ss format or omit it for the start of the day. Zone precedence is the input, then the workspace context, then the bound user's settings if visible in the workspace directory. Set the context to the team's IANA zone when it should override the user's preference. Unknown zones, nonexistent hours and ambiguous local times are rejected. A repeated hour requires an explicit instant.

Pass the authenticated user's ID through `withContext` or on a timer call. `ws.work.start({ project, description })` checks for an existing timer and refuses to replace it. `ws.work.stop()` checks the running entry, then sends the end time. If there is no running timer both `sent` and `returned` are null. Avoid concurrent timer changes since another device can modify a timer between the read and the write.

Check the stop receipt’s `warnings` and `returned.timeInterval`. An HTTP 200 can still
save a different end time under [Compact duration](./capabilities.md#timer-duration).
The SDK compares whole seconds, preserves the request and response and sends no
second write if the saved end differs or is missing.

The time entry controls used tasks without individual or group assignments. If the resolved
task has an assignment, the work intent warns that permission is unknown. Any documented
plan exclusion or local check still applies. A known locked or approved period needs a
matching success before an intent writes.

Use the intended caller's client. The work and ensure methods reject a different role
or user ID after binding that caller with `withSettings`. A local capability comparison
cannot change who sends a write. A conflicting region or token type also raises
`IntentRefusedError` before a request. Use a current workspace for work and project
intents. Only a name-only client or tag ensure can replay a named historical case
without current settings or entity facts.

Bind fresh settings before an import. A work call without settings loads the workspace before writing. The SDK checks required project, task, tag and description fields, including on timer starts as a local precaution. Include `entity: { kiosk: false }` in `withContext` if that matches your workspace and you need to compare against the required tag and description observations.

The [capability check](./capabilities.md#reading-a-decision) uses the request about to be sent.
For example, a name-only project ensure uses the [workspace visibility default](./capabilities.md#creation-switches)
and ignores a visibility or rate supplied for an earlier operation.
A regular work log cannot inherit a break type from
an earlier lookup. A documented plan restriction stops the write even if the role is unknown.

For fixed and automatic locks the SDK compares the start instant with Clockify's current `lockTimeEntries` value. It never calculates the next cutoff. With the date's zone and settings already bound, a measured member refusal needs no HTTP call. A locked entry with a task also needs a known task state for an exception. If you know the task is active, pass `entity: { taskStatus: "ACTIVE" }`. The resolved task still has to match.

The SDK requires observed support for a known locked or approved period. If you know a period is approved, pass `entity: { approved: true }` through `withContext`. A workspace approval switch alone cannot identify an approved timesheet. Schedules and custom-field policies outside the [observed context](./capabilities.md) remain unknown. Other unmeasured permissions add a warning and Clockify decides the request.

For [a visible time entry field](./capabilities.md#visible-time-entry-fields), bind the field type and Kiosk state before starting. When the recorded start succeeds but stopping without a value is restricted, `ws.work.start` returns a warning. A stop checks the current timer again. A saved value, including a false checkbox, takes the request outside the missing-value control. The SDK leaves that case to Clockify.

## Live evidence

The SDK checks `billable: true` separately on a manual log or a timer start. A stop uses the saved timer's value. If that combination is unmeasured, `can` returns `unknown`. An unknown billable request still stops locally for a locked or approved interval, or if Clockify refused the corresponding request without the flag or the matching nonbillable stop. Otherwise the receipt warns that permission is unknown. A timer start can also warn about a missing field that could prevent a later stop. See the [billable safeguards](../wrapper/tests/testkit-intent-billable.test.ts).

The [daylight saving check](../spec/evidence/cassettes/elevation/intent-dst-20261213080659368.json) verified 12 saved intervals across four roles using `America/Los_Angeles`. On March 8, 2026 two elapsed hours ran from 01:30 to 04:30. On November 1, `01:30-07:00` and `01:30-08:00` started two distinct one-hour entries. With the timezone bound, the SDK refused all eight ambiguous or nonexistent local times before sending a request. The [replay tests](../wrapper/tests/testkit-dst.test.ts) verify the saved intervals and the local refusals offline.

In the [public-project comparison](../spec/evidence/cassettes/elevation/capabilities-project-timers-20261213065831388.json), all four roles started and stopped their own timers in four combinations with or without a tag and an active task. Each role also logged completed tagged entries in both task states. Starts and logs resolve the project and task. A stop sees the running entry's IDs. Supply verified project visibility and archive state, plus the task's status when applicable, through `withContext({ entity })` for an exact stop lookup. Keep the original entry under your control between the read and stop.

The [normal run](../spec/evidence/cassettes/elevation/intent-normal-20261213024322531.json) recorded the project and task IDs, tag, timer, duplicate project names under two clients and the Los Angeles spring transition. The two-hour shift started at 09:30 UTC and ended at 11:30 UTC. The [lock run](../spec/evidence/cassettes/elevation/intent-lock-20261213024449612.json) recorded settings reads for the owner and member. The harness verified that the refused log issued zero calls. A [final read](../spec/evidence/cassettes/elevation/intent-restore-20261213025053454.json) confirmed the lock was removed.
