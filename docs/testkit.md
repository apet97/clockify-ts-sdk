# Clockify115 Testkit

Build with `npm run build -w testkit` and run `node examples/testkit.mjs`. The [example](../examples/testkit.mjs) records one request against a loopback server, closes the listener, replays the request, and checks that no rows remain. See the [package README](../testkit/README.md) to install the tarball in a separate project.

## Select a workspace

```ts
import { seedWorkspace } from "@apet97/clockify115-testkit/scenarios";

const mock = seedWorkspace({
    role: "team_manager",
    scenarios: ["dst", "multiple-currencies"],
    seed: { tags: [{ name: "Support" }] },
});
try {
    const base = await mock.listen();
    const result = await fetch(base + "/workspaces/" + mock.workspaceId + "/tags");
    console.log((await result.json()).length);
} finally {
    await mock.close();
}
```

Each call clones its own data. Names and generated IDs repeat across fresh seeds. Supply `now` as an ISO date or timestamp with offset. Select one role by name or in the scenario list. The owner, team manager, project manager and member use the [historical matrix](../spec/evidence/role-access-matrix.json), with profiles `a` through `i`. The seeder uses the same server as `scripts/mock-clockify-server.mjs`. Existing low-level tests can also import `createMockClockifyServer` from the package's `/server` entry point.

- `dst` provides a two-hour Los Angeles spring interval and a one-hour fall interval that begins and ends at 01:30 local time. Both match the [four-role recording](../spec/evidence/cassettes/elevation/intent-dst-20261213080659368.json), which also covers an entry starting at the second 01:30. IDs and descriptions are synthetic.
- `approved` adds an approved week for the caller's existing time entry. The historical matrix includes approved-period refusals.
- `locked` adds entries on opposite sides of the [recorded cutoff](../spec/evidence/cassettes/elevation/intent-lock-20261213024449612.json). Completed own writes without a task reflect [the role probe](../spec/evidence/cassettes/elevation/capabilities-locked-20261213022453367.json).
- `multiple-currencies` links synthetic USD and EUR clients to projects and billable hours with separate hourly rates.
- `archived` adds archived clients, tags and a public project. The [public project run](../spec/evidence/cassettes/elevation/capabilities-entities-public-entries-20261213055206598.json) verified visibility again after the archive update.
- `required-custom-fields` provides a visible time entry field with a synthetic example on the caller’s existing entry. For this scenario alone, select `customFieldType` from `TXT` (default), `NUMBER`, `LINK`, `DROPDOWN_SINGLE`, `DROPDOWN_MULTIPLE` or `CHECKBOX`. The [four-role tests](../testkit/test/entry-fields.test.mjs) compare responses against the [recorded field controls](./capabilities.md#visible-time-entry-fields) on an active public project or without a project.

For a completed entry include a description and no task. To supply a value, use the per-user route with the caller’s ID and `customFields: [{ customFieldId, sourceType: "WORKSPACE", value }]`. The sample choices are `"Alpha"` for single-select and `["Alpha", "Beta"]` for multi-select. Checkboxes accept booleans, including `false`. Links are never fetched. A synthetic HTTP 404 marked `unmeasured_custom_field` means the request falls outside the fixture.

For a recording with the 30-field SDK 0.11 settings format, bind the replay explicitly with
`(await ws.withSettings(role)).withContext({ recordedSettings: "0.11" })`. This also applies
to the earlier archived, locked and required-field fixtures. Leave the marker out of live lookups.
See [workspace capabilities](./capabilities.md) for how partial responses affect decisions.

Composed scenarios are synthetic. The mock covers a subset of the catalog. Use the SDK capability table for observed outcomes and avoid using a fixture to assert production permissions. A custom host needs no region hint for capability lookups. An explicit routing region must agree with a bound regional client.

For the measured one-minute lock controls, use `seedWorkspace({ role: "member", scenarios: ["locked"], lockSchedule: "weekly" })`. The API returns the recorded instant in `workspaceSettings.lockTimeEntries`. Choose `fixed`, `weekly`, `monthly`, `older-than-months`, `older-than-weeks` or `older-than-days`. The last three use six units. The cutoffs stay fixed even if you change `now`. The [offline example](../examples/lock-schedules.mjs) uses these fixtures to check local refusals and the exact boundary.

These profiles cover a completed own entry with a nonblank description on an active public project, with no task or with an active task. Start two minutes before the cutoff, at it, or two minutes after it. A synthetic 404 with the marker `unmeasured_lock_control` means a request is outside this fixture. The [tests](../testkit/test/lock-schedules.test.mjs) compare the outcomes against all 144 recorded requests.

Pass `reportRounding: "nearest-15"` to opt into one of the [observed rounding controls](./report-query.md). Other values are `nearest-10`, `up-15` and `down-15`. The mock applies these controls to summary and detailed requests with `rounding: true`.

For a weekly report, use a recorded response or the narrow USD fixture in [the report tests](../testkit/test/report-rounding.test.mjs). Seed the owner, public project and two entries from the [one-hour pair](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json) or [short pair](../spec/evidence/cassettes/elevation/reports-measures-rounded-20261213091208931.json) and use `reportRounding: "nearest-15"`. The requests select that owner and project for seven UTC days. Weekly grouping is `USER` / `TIME`. Use `rounding: false` for either pair. The short pair also supports `true`.

These controls cover 36 combinations across summary, detailed and weekly reports for `HIDE_AMOUNT`, `EARNED`, `COST` and `PROFIT`. A synthetic `not_found` for unmeasured cost or profit inputs describes a mock limit. The owner's recorded weekly groups and days carry amounts even with `HIDE_AMOUNT`. This case stays separate from scenarios for members and managers.

TypeScript users can pass checked workspace and user IDs from [the domain module](./domain.md). The seeder retains those types. Plain strings work as before. The testkit has no dependency on the SDK.

## Record and replay

Use `createRecorder({ workspaceId, fetch, role, plan })` from `/cassettes`. Inject the returned `fetch` as the client's transport. No requests are made until a caller explicitly sends one. Recording accepts JSON on scoped global Clockify and loopback routes. Pass a scoped, paced transport for a live capture. Each recorder handles one call at a time. Persist `recorder.cassette()` only after inspecting the redacted JSON.

The projection discards headers, replaces IDs with stable synthetic IDs, masks names and descriptions except for test labels, and drops unlisted properties. The last-page flag is retained separately where present. The recorder also recognizes the narrow nonbillable expense forms in the [fixture tests](../testkit/test/finance-cassettes.test.mjs). Binary downloads preserve status only. The guarded live receipt test verifies the synthetic image in memory and discards its bytes. Dates, numeric amounts and test labels can still be sensitive. Avoid putting private data in fixtures.

Load the resulting JSON with `createReplay(tape)`. Use the IDs, request bodies and query strings in the projected tape. The optional `{ workspaceId }` maps the recorded workspace ID to a local alias. Other entities keep their synthetic IDs. Requests match in order. A mismatch leaves the expected row in place, transport failures throw, and `assertDone()` detects missed requests. The three original single-operation fixtures are also accepted. Replay has no fallback transport.

## Reproduce the evidence

The workspace-only [round trip](../scripts/live/elevation-testkit.mjs) created, read and removed a test tag and then repeated the three steps offline through the SDK. Its [recording](../spec/evidence/cassettes/elevation/testkit-roundtrip-20261213031629901.json) includes the initial workspace read. The [ledger](../spec/evidence/live-probe-ledger.json) includes unsuccessful setup attempts as well.

For the custom field probe, use the pinned test workspace only. Run `node scripts/live/elevation-custom-fields.mjs` once and keep the printed name. Creating the TXT field with `required: true` returned [a non-required field](../spec/evidence/cassettes/elevation/testkit-custom-fields-20261213032141542.json). In the browser the required checkbox was disabled while Kiosk was on. Temporarily disable the Kiosk feature if necessary, require just that test field in Time tracking, and run the same script with its printed name as the argument. The second pass reads the field back, measures omission, removes the fixtures, and verifies deletion. Restore the original Kiosk state. Register the captures using `node scripts/live/elevation-evidence.mjs --register`.

The [entry field probes](../scripts/live/elevation-entry-field.mjs) use a separate disposable field and check the update with a fresh field listing. Each actor starts a new timer. The script confirms the exact running entry before the stop, reads it back after the attempt and removes only that entry by ID. The stop operation addresses a user, so keep other timer activity paused during a live check.

The [recorded stop tests](../testkit/test/entry-fields.test.mjs) cover all six field types, each with and without a public project. All 48 missing required values left the timer running after a 400 response with code 501. All 48 optional controls stopped the original timer. The [offline field example](../examples/entry-fields.mjs) counts warnings and checks that an explicit false value survives a readback.

Run `make testkit-check` to check generated fixtures, declarations, tests and the standalone installation. The consumer uses an empty npm cache, no API key, an offline install, both module systems, and an exact tarball file list.
