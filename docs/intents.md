# Workspace intents

Intents look up names, convert local time and check known restrictions before they write. Run the [offline example](../examples/intents.mjs) with `node examples/intents.mjs` after you build the SDK.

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

## Names and IDs

A string or `{ name }` must match the whole visible name, after Unicode normalization, trim and case folding. Use `{ id }` for an ID, also for a name that looks like one.

- `IntentResolutionError` has `kind`: an ambiguous match gives the candidate IDs, names and known parent IDs; `not-found` is a missing match; `incomplete` is a search that was cut or could not be verified. You choose the candidate.
- What is visible depends on the credential. A failed API call can throw its ordinary SDK error.
- A task with a project is resolved inside it. Without a project, the SDK searches all active projects and infers the parent. Give the project to read less. A repeated tag counts once.

## Resolve one reference

`resolveIntentRef` returns an ID and writes nothing. The CLI and MCP server use the same search.

```ts
import { resolveIntentRef } from "@apet97/clockify115-sdk/intents";

const project = await resolveIntentRef(client, workspaceId, {
    kind: "project", name: "Handover", clientId,
});
const task = await resolveIntentRef(client, workspaceId, {
    kind: "task", value: "Review", projectId: project.id,
});
```

- Kinds: projects, clients, tasks, tags, users, time-off policies and expense categories.
- A `value` that looks like a Clockify ID passes without a read. A `name` is always a literal name, also 24 hexadecimal characters.
- The term is trimmed, and Unicode spellings are compared locally, so a server filter cannot hide an equal accented name. Two matching IDs need a choice.
- Archived records are skipped. `includeArchived: true` lets an archived record that the list returns match; it does not extend the server's list. If a lookup with `name` matches only archived records, the result is `not-found` with those candidates; a lookup with `value` gives no candidates then. The MCP work package stops before it creates or reuses that name.
- For a task, pass its project ID. A search of the whole workspace stops after five pages and reports incomplete coverage.
- `readProjectTasks(client, workspaceId, projectId)` tells a refused project read from a verified list. A partial result does not show that a new record is necessary.
- A missing ID never selects a record whose name equals the ID. If a requested client cannot be created, the work package does not reuse the project of another client by name.

## Ensure and receipts

`ws.projects.ensure(name)`, `ws.clients.ensure(name)` and `ws.tags.ensure(name)` reuse an active match or create one. After a create conflict the SDK looks again for one match. Identical concurrent calls on one client and workspace share the create.

A receipt has `resolved`, `sent` (the mutation and its input), `returned` and `warnings`; an ensure receipt also has `created`. `sent` leaves out reads and is null if nothing was written. **Receipts have business data: keep them private.**

## Time, timers and preflight checks

A duration is a positive whole number of elapsed seconds, or text such as `1h 30m` or `PT1H30M`. A duration alone ends now. For an instant, give `start` with a UTC offset or `Z`. For a local `date`, give `time` as HH:mm or HH:mm:ss, or omit it for the start of the day. The time zone is the input, else the workspace context, else the bound user's setting if the directory shows it. Set the context to the team's IANA zone to override the user's preference. An unknown zone, a nonexistent hour and an ambiguous local time are rejected; for a repeated hour, give an instant.

**Each `ws.work.log` call writes a new entry.** For a script that can run twice, read the entries of the day first, as [`bulk-import.ts`](../wrapper/examples/bulk-import.ts) does, or use a [plan](./plan.md) with a stable key and a durable journal.

A field that a method does not know is refused with a `TypeError` before any request, because the entry would be saved without it. For `projectId` in `ws.work.log` the text says `Use project: { id }.` An unknown field inside a reference, such as `clientId` in `project`, is refused before the write.

Pass the authenticated user's ID through `withContext` or on a timer call. A log and a start save time for the owner of the credential, so they compare the two (`GET /user`, once) and refuse another person's ID. For another person, use `timeEntries.createForUser`.

Without `billable`, time on a billable project is billable, and with a task the task has to be billable too. `sent.input` shows it. Clockify itself saves an entry without the flag as not billable.

- `ws.work.start({ project, description })` refuses to replace a running timer.
- `ws.work.stop()` reads the running entry, then sends the end. With no timer, `sent` and `returned` are null.
- Another device can change a timer between the read and the write.
- **Check `warnings` and `returned.timeInterval` of a stop receipt.** HTTP 200 can still save another end under [Compact duration](./capabilities.md#timer-duration). The SDK compares whole seconds, keeps request and response, and sends no second write.

Before a write, the SDK checks:

- **The caller.** Use the client of the intended caller. After `withSettings` binds a caller, work and ensure methods reject another role or user ID; a local comparison cannot change who sends a write. A conflicting region or token type also raises `IntentRefusedError` before any request.
- **Settings.** Bind fresh settings before an import. Without them, a work call loads the workspace first. Work and project intents need a current workspace; only a name-only client or tag ensure can replay a named historical case without settings or entity facts.
- **Required fields.** Project, task, tag and description, on timer starts too as a local precaution. Include `entity: { kiosk: false }` if it matches your workspace and you need the required tag and description observations.
- **The request itself** ([capability check](./capabilities.md#reading-a-decision)). A name-only project ensure uses the [visibility default](./capabilities.md#creation-switches) of the workspace and ignores a visibility or rate of an earlier operation; a work log does not inherit a break type of an earlier lookup. A documented plan restriction stops the write even if the role is unknown.
- **Task assignments.** The entry controls used tasks without individual or group assignments, so a task with one gives a warning that permission is unknown.
- **Locks and approval.** The SDK compares the start with the current `lockTimeEntries` and computes no next cutoff. With date zone and settings bound, a measured member refusal needs no HTTP call. A known locked or approved period needs a matching observed success. A locked entry with a task also needs the task state: pass `entity: { taskStatus: "ACTIVE" }`. Pass `entity: { approved: true }` for an approved period; the approval switch alone does not identify an approved timesheet.
- **Visible time entry fields.** Bind the field type and Kiosk state ([cases](./capabilities.md#visible-time-entry-fields)). If the start succeeds but a stop without a value is restricted, `ws.work.start` warns. A saved value, a false checkbox included, is outside the measured case and Clockify decides.
- **Billable.** `billable: true` is checked on a manual log and a timer start; a stop uses the saved value. If unmeasured, `can` returns `unknown`. A billable request with an unknown answer still stops locally for a locked or approved interval, or if Clockify refused the request without the flag or the matching nonbillable stop. Otherwise the receipt warns. A start can also warn about a missing field that would block the stop ([tests](../wrapper/tests/testkit-intent-billable.test.ts)).

Schedules, custom field policies outside the observed context and other unmeasured permissions add a warning, and Clockify decides.

## Live evidence

- [Daylight saving](../spec/evidence/cassettes/elevation/intent-dst-20261213080659368.json): 12 saved intervals of four roles in `America/Los_Angeles`. On March 8, 2026, two elapsed hours from 01:30 ended at 04:30. On November 1, `01:30-07:00` and `01:30-08:00` started two different one-hour entries. With the time zone bound, the SDK refused all eight ambiguous or nonexistent local times before a request ([replay tests](../wrapper/tests/testkit-dst.test.ts)).
- [Public-project timers](../spec/evidence/cassettes/elevation/capabilities-project-timers-20261213065831388.json): all four roles started and stopped their own timers in four combinations with and without a tag and an active task, and logged completed tagged entries in both task states. For an exact stop lookup, supply the verified project visibility and archive state, and the task status, through `withContext({ entity })`.
- [Normal run](../spec/evidence/cassettes/elevation/intent-normal-20261213024322531.json): duplicate project names under two clients, and the Los Angeles spring change (a two-hour shift from 09:30 to 11:30 UTC).
- [Lock run](../spec/evidence/cassettes/elevation/intent-lock-20261213024449612.json): the refused log sent zero calls.
