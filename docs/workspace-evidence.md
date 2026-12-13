# Workspace evidence

An observed result describes one request under recorded conditions. It can answer a narrower question than “may a team manager call this endpoint?” Changing the project, actor, required fields, lock cutoff or requested measure can change the answer. Use [the capability guide](./capabilities.md) when deciding which facts to pass to the SDK.

## Find a reproducible case

Run these from a checkout with its development dependencies installed. They use the [ledger](../spec/evidence/live-probe-ledger.json) and the same [compiler](../scripts/generate-capabilities.mjs) as the SDK. They do not read API keys or send requests.

```sh
node scripts/capability-evidence.mjs
node scripts/capability-evidence.mjs projects.create team_manager
node scripts/capability-evidence.mjs timeEntries.updateForUser member
```

The first command counts distinct action, role, settings and entity combinations. The other two return JSON. Each entry in `cases` contains a `context` you can pass to `canPerform(action, context)`, its observed `status` and a `source` pointing to a zero-based row of a redacted recording. `historical` contains separately addressable cases from the [earlier role matrix](../spec/evidence/role-access-matrix.json). A match in that array cannot establish the current workspace’s permissions.

The SDK 0.11.0 snapshot contains 2,520 decisions across 25 workspace settings profiles and 351 separate historical cases. Each of the 138 actions with current observations has at least one case for each of the four roles. Their settings and entity facts can differ. The operation catalog contains 175 actions. Of the 37 without a current observation, 29 have a historical case and eight lack a usable case in either table. A lookup returns `unknown` whenever the supplied facts do not match a case.

## Fresh comparisons and cleanup

The final ten comparison runs below checked 556 predictions using fresh records and reads. All matched. The runs are excluded from the compiled table.

| What was compared | Predictions |
| --- | ---: |
| [Public project reads](../spec/evidence/cassettes/elevation/capabilities-validation-access-public-entry-20261213085718980.json) and [other-user reads](../spec/evidence/cassettes/elevation/capabilities-validation-access-20261213085816278.json) | 64 |
| [Workspace operations](../spec/evidence/cassettes/elevation/capabilities-validation-access-20261213085916640.json) | 148 |
| [Report access](../spec/evidence/cassettes/elevation/reports-measures-subjects-verify-20261213090156438.json) | 60 |
| [Policy and approval reads](../spec/evidence/cassettes/elevation/capabilities-validation-counterparts-20261213090328873.json) and [receipts](../spec/evidence/cassettes/elevation/capabilities-validation-receipt-20261213090410940.json) | 16 |
| [Project timers and logs](../spec/evidence/cassettes/elevation/capabilities-validation-project-timers-20261213090430908.json) | 40 |
| Change history with [single](../spec/evidence/cassettes/elevation/capabilities-validation-changes-20261213090712466.json) and [repeated](../spec/evidence/cassettes/elevation/capabilities-validation-changes-combined-20261213091027180.json) type filters | 216 |
| [Initially billable entries](../spec/evidence/cassettes/elevation/capabilities-validation-billable-from-true-20261213091401505.json) | 12 |

Through this snapshot, 261 recordings contain 11,200 requests. The expansion after SDK 0.10.0 accounts for 226 recordings and 10,313 requests. Three webhook status reads ended without a response. They count as attempts and provide no permission evidence.

The [final inventory](../spec/evidence/cassettes/elevation/capabilities-validation-restored-20261213091450912.json) checked the recorded workspace settings and currencies, searched 11 collections for remaining fixtures and found no active webhook. The [record checks](../spec/evidence/cassettes/elevation/capabilities-validation-restored-records-20261213091509378.json) scanned entries for eight users, templates, draft assignments in the test window, expenses and invoices. They found no matching fixtures. Neither inventory stored the contents of the records it searched.

## Limits of the measurements

- The workspace pin rules out account-wide user and workspace discovery, workspace creation, image uploads outside a workspace path and access by a public report link. The [catalog](../spec/surface/operation-parity.json) records those paths.
- Measurements cover the trial plan, API keys and the global endpoint. Other plans, add-on tokens, add-on webhook listings and other regions remain outside these measurements.
- The audit-log service returned HTTP 401 for the [owner](../spec/evidence/cassettes/elevation/capabilities-access-20261213044148188.json), [team manager](../spec/evidence/cassettes/elevation/capabilities-audit-team-manager-20261213085634869.json), [project manager](../spec/evidence/cassettes/elevation/capabilities-audit-project-manager-20261213085650581.json) and [member](../spec/evidence/cassettes/elevation/capabilities-audit-member-20261213085618556.json). Each request ended its run. Those keys worked on the workspace API. The responses establish neither a role restriction nor the cause of the rejection.
- No membership invitations, account access changes, approval transitions, leave requests, balance assignments or changes to real users’ group memberships were needed for the measured cases. These actions can affect people or send notifications. The probes instead used [empty groups](../scripts/live/elevation-empty-group.mjs), controlled synthetic records and [approval reads](../scripts/live/elevation-policy.mjs).
- The [limited-user request](../spec/corrected/clockify.corrected.openapi.yaml#L19461) accepts a name, but the [workspace removal operation](../spec/corrected/clockify.corrected.openapi.yaml#L12575) is deprecated and documented as nonfunctional. Cleanup would require an account page outside the sandbox. Both [balance assignment](../spec/corrected/clockify.corrected.openapi.yaml#L16237) and [balance updates](../spec/corrected/clockify.corrected.openapi.yaml#L22673) require user IDs, so an empty group cannot serve as a control.
- The [invoice controls](../scripts/live/elevation-finance.mjs) used unsent invoices. They did not record payments, change invoice defaults or edit workspace-wide or individual member rates. Disposable projects with their own rates supplied the [report controls](./report-query.md). No billing or subscription changes were required.

## Check the recordings

```sh
node scripts/live/elevation-evidence.mjs
node scripts/generate-capabilities.mjs --check
make cassettes-run
```

The first command checks the pins, recorded metadata, scoped request paths, redaction and file digests. The second detects a stale generated table. The last runs the offline probe tests, including the [cross-check of every context against its recorded source](../scripts/generate-capabilities.test.mjs).

The ledger counts requests, including fixture setup, cleanup, unsuccessful responses and interrupted attempts. The table counts distinct decisions. The [held-out checks](../scripts/live/elevation-capabilities.mjs) compare predictions with fresh requests. The compiler excludes those validation runs. Some successful responses were empty, and some validation errors named no cause. The [custom field controls](./capabilities.md#visible-time-entry-fields) show how a paired readback or a second configuration can narrow that uncertainty.
