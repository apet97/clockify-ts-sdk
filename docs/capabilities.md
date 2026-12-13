# Workspace capabilities

Use `await client.workspace(workspaceId).withSettings("member")` to read one workspace and bind a known role. Use `ws.withContext({ role, plan, settings })` for a saved workspace response. Pass the raw `workspaceSettings` field. The optional factory methods return new workspaces. Refresh the context when settings or permissions change.

```ts
const ws = await client.workspace(workspaceId).withSettings("member");
const invoices = ws.can("invoices.list");
const entry = ws.can("timeEntries.create", {
    entity: { subject: "self", mode: "manual", approved: false, locked: false, project: false },
});
console.log(invoices.status, entry.status, entry.recovery);
```

The role is supplied by the caller. The SDK does not look up the account, scan other workspaces, or test a write. Supported roles are `owner`, `team_manager`, `project_manager`, and `member`. The client supplies its credential type and routing region. A custom host needs an explicit region to compare against a fixture. Conflicting routing or token claims yield `unknown`.

`ws.can(action, context?)` and `ws.capabilities(context?)` are synchronous. The snapshot covers all 175 action names, including actions with no evidence. Results include a status and evidence grade. Observed results carry a repository path and row or case. Restrictions include a reason and recovery suggestion. An allowed HTTP response does not prove what data will be visible, that a new payload is valid, or that the write will succeed now.

For a hypothetical lookup, import `canPerform`, `capabilityActions` or `capabilitySnapshot` from `@apet97/clockify115-sdk/capabilities` and pass the full context, including `tokenType` and `region`. The `Action` type aliases the generated operation name union.

## Choosing an entity

- For the workspace-wide probes of project creation and invoice, invoice settings and webhook reads, omit `entity`.
- For task writes on the observed public project, supply `{ archived: false, visibility: "public", managed: false }` for the three non-owner roles. The owner managed the project.
- For completed entries, supply the subject, mode, approval and lock state, and whether a project was supplied. For an entry with a project, include `archived` and `visibility`. A timer uses the same route but has a different mode.
- An unobserved state, role combination, plan, settings profile, credential type or region yields `unknown`. Treat that result as a lack of evidence. Never infer approval from a false `isLocked` flag.

## Evidence and reproduction

The [ledger](../spec/evidence/live-probe-ledger.json) indexes the redacted [captures](../spec/evidence/cassettes/elevation/). The two role measurement runs covered different unlocked settings. After a fixed lock was removed, the workspace kept its lock timezone. All observed switches must match, including false and null values. Lists of role names and admin-only pages compare without regard to order. A conflicting observation excludes that combination. The separate validation run is held out of compilation.

In this trial, requiring a project changed a completed entry with no project from HTTP 201 to 400 for all four roles. A fixed lock refused the three non-owner roles before the cutoff with HTTP 403 and code 1003. The owner succeeded on the [recorded taskless entries](../spec/evidence/cassettes/elevation/capabilities-locked-20261213022453367.json). A task-linked entry is a different case. Its outcome is unknown and the SDK refuses a locked intent or plan unless an exact observation supports it. Those results are tied to the settings probes, including the recorded cutoff. A new cutoff is a different profile.

The [earlier matrix](../spec/evidence/role-access-matrix.json) records named cases in a separate workspace. To reproduce one, use a context with `role`, `plan: "TRIAL"`, `region: "global"`, `tokenType: "apiKey"` and `historical: { profile: "a", case: "entry.update_in_approved_week" }` on `timeEntries.update`. Supplying modern settings or entity state alongside a historical case yields `unknown`.

Run `node examples/capabilities.mjs` after building to count covered actions offline. `node scripts/generate-capabilities.mjs` compiles registered observations and `npm run build -w wrapper` checks the generated table. The workspace-only live lane reads the ignored root environment file, checks both pins, takes the live lock, and spaces calls with a shared SDK request pacer. Run `node scripts/live/elevation-capabilities.mjs` for measurements or append `--verify` for a fresh comparison. For the UI-controlled cases run `node scripts/live/elevation-settings.mjs baseline`, `required`, or `locked` under the corresponding settings. Restore the original settings afterwards. Register new captures with `node scripts/live/elevation-evidence.mjs --register`. The original campaign approval continues to cover its original manifest and receipt.

## Required custom text field

The [testkit measurement](../spec/evidence/cassettes/elevation/testkit-custom-fields-20261213032246937.json) covers a visible, required workspace time entry text field omitted from a completed entry. Supply `requiredCustomField: true, kiosk: false, task: false` alongside the normal entity facts. Use `ws.withContext({ entity: { requiredCustomField: true, kiosk: false } })` after confirming the field and Kiosk state to have the work and plan APIs supply the task flag. These two settings are independent of the ordinary workspace settings projection. The generated entry creation body does not expose custom field values. Complete that entry in Clockify. Other field types, supplied values and timer behavior are unmeasured.
