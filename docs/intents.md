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

## References and receipts

A string or `{ name }` must match the full visible name after the SDK's Unicode normalization, trimming and case folding. Use `{ id }` to choose an ID, even for a name that looks like an ID. A task with a project is resolved inside that project. Without a project the SDK can search all active projects and infer the task's parent. Scope the task when possible to reduce reads. Repeated tags appear once.

An ambiguous match raises `IntentResolutionError` with candidate IDs, names and any known parent IDs. A missing match has kind `not-found`. A truncated or unverifiable search has kind `incomplete`. Choosing a candidate is up to the caller. The visible set depends on the credential. A failed API call may still throw its ordinary SDK error.

`ws.projects.ensure(name)`, `ws.clients.ensure(name)` and `ws.tags.ensure(name)` reuse an active match or create one. On a create conflict the SDK checks again for a unique match. Concurrent identical calls on one client and workspace share the create. A receipt gives `resolved`, `sent` (the scoped mutation and its input), `returned` and `warnings`. An ensure receipt also reports `created`. Reads are omitted from `sent`, which is null when the call issued no mutation. Receipts contain business data. Treat them as private.

## Time, timers and preflight checks

A duration is a positive integer number of elapsed seconds or a string such as `1h 30m` or `PT1H30M`. A duration alone ends now. Use `start` with a UTC offset or `Z` for an instant. For a local `date`, use `time` in HH:mm or HH:mm:ss format or omit it for the start of the day. Zone precedence is the input, then the workspace context, then the bound user's settings if visible in the workspace directory. Set the context to the team's IANA zone when it should override the user's preference. Unknown zones, nonexistent hours and ambiguous local times are rejected. A repeated hour requires an explicit instant.

Pass the authenticated user's ID through `withContext` or on a timer call. `ws.work.start({ project, description })` checks for an existing timer and refuses to replace it. `ws.work.stop()` checks the running entry, then sends the end time. If there is no running timer both `sent` and `returned` are null. Avoid concurrent timer changes since another device can modify a timer between the read and the write.

Bind fresh settings before an import. A work call without settings loads the workspace before writing. The SDK checks required project, task, tag and description fields, including on timer starts as a local precaution. It compares the start instant with a fixed lock cutoff. With the date's zone and settings already bound a measured member refusal needs no HTTP call. The SDK requires observed support for a known locked or approved period. If you know a period is approved, pass `entity: { approved: true }` through `withContext`. A workspace approval switch alone cannot identify an approved timesheet. Automatic lock schedules and custom-field policies outside the [observed context](./capabilities.md) remain unknown. Other unmeasured permissions add a warning and Clockify decides the request.

## Live evidence

The [normal run](../spec/evidence/cassettes/elevation/intent-normal-20261213024322531.json) recorded the project and task IDs, tag, timer, duplicate project names under two clients and the Los Angeles spring transition. The two-hour shift started at 09:30 UTC and ended at 11:30 UTC. The [lock run](../spec/evidence/cassettes/elevation/intent-lock-20261213024449612.json) recorded settings reads for the owner and member. The harness verified that the refused log issued zero calls. A [final read](../spec/evidence/cassettes/elevation/intent-restore-20261213025053454.json) confirmed the lock was removed.
