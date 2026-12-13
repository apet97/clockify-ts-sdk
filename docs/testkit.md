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

- `dst` provides Los Angeles spring and fall intervals. The [spring interval](../spec/evidence/cassettes/elevation/intent-normal-20261213024322531.json) was measured. The repeated-hour pair is synthetic.
- `approved` adds an approved week for the caller's existing time entry. The historical matrix includes approved-period refusals.
- `locked` adds entries on opposite sides of the [recorded cutoff](../spec/evidence/cassettes/elevation/intent-lock-20261213024449612.json). Completed own writes without a task reflect [the role probe](../spec/evidence/cassettes/elevation/capabilities-locked-20261213022453367.json).
- `multiple-currencies` links synthetic USD and EUR clients to projects and billable hours with separate hourly rates.
- `archived` adds archived clients, tags and a public project. The [baseline](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022839566.json) covers a completed own entry on that kind of project.
- `required-custom-fields` provides one visible, required time entry text field and a sample value. The [four-role run](../spec/evidence/cassettes/elevation/testkit-custom-fields-20261213032246937.json) observed HTTP 400 with code 501 on omission, with and without a new public project. In both cases the entry had an end, a description and no task. Omission on a timer, supplying a value, other field types and interactions with locks remain unknown.

Composed scenarios are synthetic. The mock covers a subset of the catalog. Use the SDK capability table for observed outcomes and avoid using a fixture to assert production permissions. A custom host requires an explicit `region: "global"` to compare with global observations.

TypeScript users can pass checked workspace and user IDs from [the domain module](./domain.md). The seeder retains those types. Plain strings work as before. The testkit has no dependency on the SDK.

## Record and replay

Use `createRecorder({ workspaceId, fetch, role, plan })` from `/cassettes`. Inject the returned `fetch` as the client's transport. No requests are made until a caller explicitly sends one. Recording accepts JSON on scoped global Clockify and loopback routes. Pass a scoped, paced transport for a live capture. Each recorder handles one call at a time. Persist `recorder.cassette()` only after inspecting the redacted JSON.

The projection discards headers, replaces IDs with stable synthetic IDs, masks names and descriptions except for test labels, and drops unlisted properties. The last-page flag is retained separately where present. This loses data by design. Dates, numeric amounts and test labels can still be sensitive. Avoid putting private data in fixtures.

Load the resulting JSON with `createReplay(tape)`. Use the IDs, request bodies and query strings in the projected tape. The optional `{ workspaceId }` maps the recorded workspace ID to a local alias. Other entities keep their synthetic IDs. Requests match in order. A mismatch leaves the expected row in place, transport failures throw, and `assertDone()` detects missed requests. The three original single-operation fixtures are also accepted. Replay has no fallback transport.

## Reproduce the evidence

The workspace-only [round trip](../scripts/live/elevation-testkit.mjs) created, read and removed a test tag and then repeated the three steps offline through the SDK. Its [recording](../spec/evidence/cassettes/elevation/testkit-roundtrip-20261213031629901.json) includes the initial workspace read. The [ledger](../spec/evidence/live-probe-ledger.json) includes unsuccessful setup attempts as well.

For the custom field probe, use the pinned test workspace only. Run `node scripts/live/elevation-custom-fields.mjs` once and keep the printed name. Creating the TXT field with `required: true` returned [a non-required field](../spec/evidence/cassettes/elevation/testkit-custom-fields-20261213032141542.json). In the browser the required checkbox was disabled while Kiosk was on. Temporarily disable the Kiosk feature if necessary, require just that test field in Time tracking, and run the same script with its printed name as the argument. The second pass reads the field back, measures omission, removes the fixtures, and verifies deletion. Restore the original Kiosk state. Register the captures using `node scripts/live/elevation-evidence.mjs --register`.

Run `make testkit-check` to check generated fixtures, declarations, tests and the standalone installation. The consumer uses an empty npm cache, no API key, an offline install, both module systems, and an exact tarball file list.
