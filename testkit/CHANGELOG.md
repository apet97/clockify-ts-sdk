# Changelog

## [Unreleased]

### Added

- The two files of measured entry lists that the twin's test replays (`spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json` and `time-entry-list-bound-edges-2026-12-21.json`) have a row form: `rows` in place of `lists`, each row with its `case`, caller and time zones. The behaviour model cites these rows for the time-window rule of the entry list. The test reads the new form; no answer of the twin changes.
- Each HTTP 501 of the twin now says what it could not answer. The body keeps `code: "emulator_unknown"` and `message`, and gains `operation` (such as `timeEntries.listForUser`, or `null` when the request matches no operation), `parameter` (what decided the refusal: `query.<name>`, `body.<field>`, `path.<name>`, `header.<name>`, `settings.<key>`, `scope.<key>`, `seed.<table>`, `role` or `plan`), `reason`, and `closest` where a table of the twin gives it (the query parameters that a list accepts, the body fields that a write accepts). The `message` names the operation and the parameter first, and the `X-Clockify-Emulator-Operation` header holds the operation. The three sentences that explained nothing are gone ("No modeled response body or state transition for this request.", "The request or seed lacks a verified target or falls outside a recorded control.", "No measured response for this request."): each place that gives up now says which query parameter, body field, seed record, role or setting is outside the recordings. Every refusal is in `local.requests` with `kind: "unknown"` and the structured fields as `refusal`, also the refusals that return early (no matching operation, another workspace, a body that cannot be read or is past 1 MiB, a caller whose role changed, an error of the twin). The types are `EmulatorRefusal` and `EmulatorRefusalBody`. A caller that matched a whole 501 `message` must match its end, or read `reason`.
- A refusal that one of the twin's own measured rules decides (an empty write body, an ID that names no record, an input limit, a workspace setting, a report check, a page size past the limit, a read of a missing record) now names its evidence: the request log's `source` is the first recording row under `spec/evidence/recordings/`, `role-rows/` or `samples/` that shows Clockify answering that operation with the same status and body code (`emulator-measured-refusals.generated.mjs`, 400 refusals). Before, the log carried the source of an unrelated recorded decision or none. The replies themselves do not change.
- The twin follows the plan matrix (`spec/model/plans.json`). The workspace carries the plan's `features` list; `configure({ settings })` refuses, before anything changes, a value that needs a feature the plan lacks (for example `timeTrackingMode: "STOPWATCH_ONLY"` below Pro). A call whose feature the plan lacks answers with the recorded feature-off body (403 code 501 Access Denied for approvals, time off, expenses, invoicing, scheduling, task rates and cost rates; header `X-Clockify-Emulator-Evidence: inferred`), else the documented `Wrong subscription plan` (`documented-text`). As Clockify does, the body is validated first: a gated write missing a field the official schema requires answers 400 code 501 `<Field> is required` (`inferred`). On Free a project PUT without `isPublic: true` answers the private-projects refusal (`X-Clockify-Emulator-Plan: BASIC`, evidence `owner-stated`), as the SDK guard does.

Next release: 1.0.0, released with SDK 1.0.0, because of the breaking changes below. [`docs/migration-1.0.md`](../docs/migration-1.0.md) collects them with what to change.

### Breaking changes

Each item below is also listed, in context, with the change that made it. A test that asserted the old answer fails.

- The time-entry list reads `start` and `end` as wall-clock time in the **caller's** time zone, for the caller's own entries and for another user's, as Clockify did in 72 live lists on 2026-12-21 (`spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json`). An add-on's calls are read in the installing user's zone. Before, the listed user's zone decided for an own list, and another user's list outside UTC answered 501 when an entry started within 14 hours of a bound. A test of a team report can now run offline with users in any zone; to see a window shift, set the caller's `settings.timeZone`.
- The time-entry list's `end` is exclusive: an entry that starts exactly on `end` is no longer listed, as Clockify did in 36 live lists on 2026-12-21 (`spec/evidence/drift/time-entry-list-bound-edges-2026-12-21.json`). The same lists showed how Clockify reads a bound in an hour that the caller's zone skips or has twice at a clock change: with the UTC offset in force before the change. The twin now answers such a list instead of 501, so `entries.inPeriod`, `entriesStartingIn` and a widened window work on every day of the year. A bound written with a numeric offset (`+02:00`) is answered like its `Z` form, as measured, instead of 501. A test replays all 108 measured lists against the twin.
- An owner's (API key or add-on installation) write past a measured input limit, or with a name an existing tag, client, project without a client, task or custom field already holds (trimmed, archived ones included, same case; a project's name only under the same client, and the refusal names the client), now answers Clockify's measured 400 instead of being stored. Names of tags, clients, projects, tasks and expense categories are stored trimmed, and a create whose name another record holds only in another case, or a project of another client holds, is accepted instead of abstaining. A new time entry whose end equals its start is stored with duration `PT0S`, as Clockify did, instead of abstaining. The limits are the SDK's `@apet97/clockify115-sdk/input-limits`, measured live (spec/evidence/recordings/input-limits.json, input-limits-more.json).
- On Free, Basic and Standard the twin answers like the measured Pro-feature trial where the plan has the role and the feature, instead of a local 501; a feature the plan lacks now gets the documented 403 `Wrong subscription plan` by default (`planGates` defaults to `refuse`). Sources: [Who can do what](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [Manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role), [pricing](https://clockify.me/pricing). A role the plan lacks, such as a Team manager on Basic, still answers 501. Migration: pass `planGates: "abstain"` for the old 501 on a plan gate.
- Without `webhookRetryMs`, a refused webhook delivery is now redelivered on the schedule measured live on 2026-12-19 (`MEASURED_RETRY_MS`: 60 s, 11 minutes, 31 minutes, then every 31 minutes as the twin's own choice, since the frequency inside the window is unknown) until 24 hours after the first attempt (`REDELIVERY_WINDOW_MS`, read from the owner-stated claim `delivery.redelivery-window`), then `FAILED`; before, one retry after 34 s. Migration: advance the clock by `MEASURED_RETRY_MS[0]` for the first redelivery, or pass `webhookRetryMs` for an exact schedule.
- Add-on tokens follow the claims measured on developer.clockify.me on 2026-12-20 (`spec/evidence/recordings/addon-token.json`): the installation token's `user` is the add-on's own user, now `addonUserId` (exposed on the emulator) instead of the workspace user, and the `INSTALLED` body sends it as `addonUserId`; without `tokenTtlSeconds` an installation token lives 100 years and a component token 30 minutes, instead of one hour each; with `developer: true` the signed `backendUrl`, `reportsUrl` and `INSTALLED` `apiUrl` have no `/v1` (the emulator's own `backendUrl` keeps it). Migration: compare an installation token's `user` with `addonUserId`, and pass `tokenTtlSeconds` for a fixed lifetime.
- A component token carries no `timezone` claim unless the caller passes `timezone`, as measured for the owner on 2026-12-20; the time zone stays in the caller's profile. `INSTALLED` after `DELETED` gets a new `addonId` (the emulator's `addonId` follows it) for the same add-on user, and the old installation token stays revoked, as measured on 2026-12-20. Migration: pass `timezone` to `sendComponent` or `sendFromComponent` when a test needs one, and read `addonId` after a reinstall instead of keeping the first value.
- An add-on token's 429 reads `Too many requests` (claim `rate.addon.message`), not `Too many requests!`; quotas come from the generated `RATES` table and `rateLimit` follows a plan switch unless the test set it. Migration: match the message per token type, or match the status 429 alone.
- A webhook create or update no longer needs `url` and `triggerSource`; a missing URL is stored as `null` instead of being refused. Migration: a test that expected the refusal should assert the stored `null`, or validate the input itself.
- Deleting an archived project also deletes its tasks and assignments, where the twin abstained before. Migration: read tasks and assignments of the project again after the delete; expect them gone.
- In `decisions: "model"`, scheduling assignments are answered from local state: list and per-project reads filter by period, and create, update, copy, delete and publish succeed on any admitted input. Default admission is unchanged. Migration: seed the assignments a model-mode test reads, or keep the default admission.
- A non-admin `GET /workspaces/{id}` shows member `costRate` as `null`, and member `hourlyRate` as `null` when `onlyAdminsSeeBillableRates` is on. Migration: read rates as an admin, or handle `null`.
- Entry writes stamp the caller's zone in `timeInterval.timeZone`; new projects carry `costRate: null`, null member rates and, for an admin creator, a zero `hourlyRate`; new tasks carry `userGroupIds: []` and null rates; new clients carry the default `currencyId` and `currencyCode`. Migration: compare these records with the new fields, or pick the fields a test asserts.
- Local replay reports name rows `body-not-retained` and `request-withheld` instead of `status-only` and `no-request`, and every dispatched row needs an ISO UTC timestamp, a valid role and known settings. Migration: rename the two labels in report consumers.
- Lifecycle calls send only `content-type`, `traceparent`, `user-agent` and `x-addon-lifecycle-token`, and webhook deliveries no longer send `clockify-webhook-signature`, as recorded live. Migration: verify a lifecycle call by its `x-addon-lifecycle-token` and a delivery by its `clockify-signature`.
- A user's own entry list with `start` or `end` outside UTC reads each bound as the wall-clock time of its UTC instant in the user's zone instead of answering 501 when an entry started within 14 hours of a bound. Migration: send a local window's bounds as wall-clock times (`entryListBounds`), or widen the window and filter by `timeInterval.start`.

### Changes

- The 501 that the twin answers to `users.list` with `status` or `memberships`, when a seeded user holds no workspace membership, now names the parameter and says what the seed needs (one `WORKSPACE` membership of this workspace with a `membershipStatus`). Before, it said only "No modeled response body or state transition for this request." The default users hold no membership, so `GET /users?status=ACTIVE` meets this refusal.
- The twin answers an API key over its quota with Clockify's own rate-limit body as app.clockify.me sent it (2026-11-18): `{"message":"Too many requests!","code":429,"rateLimitCode":null,"customMessage":"You have reached limit of 20 requests per second allowed on Trial plan."}`, with the plan's limit and name. The add-on token's answer is not measured and keeps `{"message":"Too many requests","code":429}`.
- The add-on emulator's `act(change, input)` makes the changes a workspace user makes in Clockify's app, or that the twin does not answer over REST, and delivers their webhooks: submit and approve an approval request (`NEW_APPROVAL_REQUEST`, `APPROVAL_REQUEST_STATUS_UPDATED`), approve, reject, edit or start a time-off request, invite, join, add limited, activate, deactivate, remove a user or change their email, split or restore a time entry and restore an expense (`ADDON_EMULATOR_CHANGES`). Time-off submit and withdraw, balance updates and schedule publishing over REST now deliver `TIME_OFF_REQUESTED`, `TIME_OFF_REQUEST_WITHDRAWN`, `BALANCE_UPDATED` and `ASSIGNMENT_PUBLISHED`. These payloads are built to the SDK webhook codecs, not recorded. Webhook payloads follow the live deliveries recorded on 2026-12-20 (`spec/evidence/webhook-deliveries`) where one exists: user and invoice deliveries carry no `workspaceId` and invoices no `clientName`; approval requests add `creator`, `type`, `timeEntries` and `owner.timeZone`; time-off requests add `recipients`, `changedForUserName` and the half-day period fields; `BALANCE_UPDATED.value` reads like `+5d` and `updatedBy` names the user; assignments, expenses, rates, clients, tasks, projects and entry intervals gain the recorded fields (`expenseId` and `assignmentId` are gone). `act` does not check plan or role; ask `canPerform` first.
- An owner (API key or viewer token) or installation-token PUT of a visible tag, client, task or time entry whose body omits `name` (`start` for an entry), or sends an empty tag name, answers Clockify's measured 400 with code 501 (`Tag name is required`, `Client name is required`, `Task name is required`, or the `[start]` validation message) and changes nothing, instead of 501 `emulator_unknown`. Other roles still abstain.
- `GET /workspaces/{id}` answers the workspace `costRate` as `{ amount: 0, currency: "USD" }` instead of `null`; every recorded workspace read that kept the field showed an object. Stopping a timer (`PATCH /user/{id}/time-entries`) answers a string `description` (`""` for a timer started without one), as all 1,399 recorded successful stops did.
- Twin replay covers developer-workspace recordings (`scripts/live/developer-sessions.mjs`): time-off policies, balances and requests, report variants (detailed, summary groupings, weekly, attendance, expense), project templates, scheduling and holidays. Their outcomes now feed the derived behaviour model with `observed` and `inferred` labels.

- Behaviour change: a user's list of their own time entries (`GET /workspaces/{id}/user/{userId}/time-entries` with `start` or `end`) outside UTC reads each bound as the wall-clock time of its UTC instant in the user's zone, as `lists-readonly-20261218021147869` measured, instead of answering 501 whenever an entry started within 14 hours of a bound. A bound whose wall-clock time is skipped or happens twice in that zone still answers 501, and so does another user's list outside UTC when an entry starts near a bound (unmeasured). So `entryListBounds` with `entryStartsIn`, and `entriesStartingIn`, now work in the twin in any zone, and a list that sends a local window's own instants gets Clockify's shifted rows.
- Behaviour change: a seeded project without `public` takes the visibility that Clockify measured for a project created without `isPublic` under the workspace's `isProjectPublicByDefault` (public by default in the twin), so `projects.get` and project-filtered entry lists answer for it instead of 501.
- Behaviour change: in `decisions: "model"`, a summary report with no matching entries answers `{ totals: [], groupOne: [] }` for every `amountShown`, the shape recorded with `HIDE_AMOUNT`, instead of a 501. Recorded decisions still abstain for measures other than `HIDE_AMOUNT`.
- Add `local.clearFaults(match?)`: drop the queued faults that match, or every queued fault, and return how many were dropped.
- Add `dueAt` to each `local.events` item while an attempt is scheduled: the virtual epoch milliseconds of its next delivery or redelivery. A test can advance the clock to it to let every pending Clockify redelivery happen. The retry schedule itself is unchanged.
- Add `caller` to every fault: `"addon"` hits only requests that send `X-Addon-Token` (the add-on's own installation or user tokens), `"user"` only requests without one (API keys, `asUser(...).fetch`), and `"any"`, the default and the previous behaviour, either. An add-on test can now aim a rate limit or write failure at the add-on without its simulated users receiving it. New type `EmulatorFaultCaller`.
- Behaviour change: time entry replies carry `approvalStatus`, `detailedApprovalStatus` and `currentApprovalLevel` (null unless stored; an update reply reports both statuses as `UNSUBMITTED` while later reads report the stored value), and, beside a known `timeInterval.timeZone`, `zonedStart` and `zonedEnd` as wall-clock text in that zone without an offset (`zonedEnd` is null on a running entry). This follows the developer workspace replies recorded on 2026-12-19. State is unchanged; an owner delete accepts a confirming read in either the stored or the reply form, and entry webhooks take approval statuses from the stored entry.

- Twin fidelity 80.88% -> 89.75% (163,658 of 182,340; held-out 76.46% -> 82.30%; status alone 87.61% -> 94.94%; abstentions 22,451 -> 7,190). The comparable set shrank by 6,031 rows: the twin now answers them with the recorded status, but the recording kept no body, so they leave the score instead of counting as declines. Over the previous 188,371 rows the matches are 86.88%.
  - In `decisions: "model"`, these families are answered from local state: time-off policies, requests, balances and balance assignments; deprecated templates; user filters and team managers; holidays in a period; scheduling capacity and project totals; expense lists and the expense report totals; invoice lists, settings and items; approval lists; entity change lists (from a journal of record writes); member, task and estimate rate writes; project updates with client, billable, colour and note; weekly reports (USER or PROJECT groups) and summary reports grouped by PROJECT and TASK or with projectless entries, computed from entries; general reports by non-admin roles and without a `timeZone` (the caller's profile zone). Manager reads whose role permission is not recorded are left to the observed outcomes when those agree. Default admission and replies are unchanged.
  - Behaviour change: a non-admin `GET /workspaces/{id}` shows member `costRate` as `null`, and member `hourlyRate` as `null` when `onlyAdminsSeeBillableRates` is on, as the recorded non-admin reads show.
  - Replay: recorded IDs are bound in singular query keys (`project`, `task`, `tag`, `user`, `assigned-to`), and workspace rates are seeded only from an administrator's read.

- Twin fidelity 65.67% -> 80.88% (152,359 of 188,371; held-out 71.38% -> 76.46%; status alone 77.36% -> 87.61%):
  - Replay (`scripts/twin/`): derive, interrupted and timing sessions seed the twin from their own earlier, already-scored replies (workspace rates and memberships; projects, clients, tags, tasks, custom fields, webhooks and entries; a complete unfiltered admin list also drops records the workspace did not show). Held-out and other sessions are never seeded. The creator of a recorded entry is bound to the local actor; records created as one-item lists bind their IDs. Recorded plan and owner-settings switches go through `local.configure()`, so no recorded context is unrepresentable now. Expense writes are rebuilt as multipart forms from the recorded fields with a placeholder for the withheld notes.
  - Behaviour change: a webhook create or update no longer needs `url` and `triggerSource` (a missing URL is stored as `null`).
  - Behaviour change: in `decisions: "model"`, scheduling assignments are answered from state: list and per-project reads filter by period, and create, update, copy, delete and publish work on any admitted input. Default admission is unchanged.
  - Behaviour change: deleting an archived project also deletes its tasks and assignments instead of abstaining.

- Add live environment switches: `local.configure({ plan, settings, currencies, timeZone, lag, token, planGates })` and `local.environment()`. A patch is validated whole before anything changes. `local.asRole(role)` binds a roster member with that role.
- Add faults `server-error` (reads too), `timeout-after-write` (commits, then fetch rejects with `TimeoutError`; a loopback reply never arrives), `expired-token` (401 before admission and quota) and `partial-page` (a short page with `Last-Page: false`). Injected fault replies carry `X-Clockify-Emulator-Fault`.
- Behaviour change: quotas and the 429 text come from the generated behaviour tables (`RATES`). An add-on token's 429 now reads `Too many requests` (claim `rate.addon.message`), not `Too many requests!`. `rateLimit` follows a plan switch unless the test set it.
- Behaviour change: entry writes stamp the caller's zone in `timeInterval.timeZone`; new projects carry `costRate: null`, null member rates and, for an admin creator, a zero `hourlyRate` in the default currency; new tasks carry `userGroupIds: []` and null rates; new clients carry the default `currencyId`, and reads and creates add its `currencyCode`; group lists keep `teamManagers`; the time entry batch read keeps rates. Each follows the recorded replies.
- General reports price each workspace currency separately (per-currency `amountByCurrency`, a scalar `totalAmount` added without conversion, `numOfCurrencies` counting workspace currencies, each row and summary group in its rate's currency), accept a `description` filter, and give totals the recorded `_id`. A rate outside the workspace currencies still abstains.
- A member's project read hides a zero rate on every project when `onlyAdminsSeeBillableRates` is on, not only on public ones.
- Add `decisions: "model"` (creation option and switch): answer contexts no recording covers from the behaviour model's observed outcomes (generated `OUTCOMES` table) and facts read from local state. The replay uses it.
- `npm run twin:fidelity` replays every recorded exchange and prints the fidelity score, status agreement, coverage, unavailable evidence and the top mismatch families.

- `emulator-behavior.generated.mjs` holds the twin's paging defaults, modeled error statuses and message matchers, generated by `npm run model:generate` from the behaviour model. Do not edit it.
- Add `user` to the component options of `emulateAddon`, so `sendComponent` and `sendFromComponent` can sign a viewer token for another member of the workspace roster. A user outside the roster throws `TypeError` before dispatch. The default stays the emulator's user.
- Add `currency` and `timeZone` to `createClockifyEmulator` and `emulateAddon`, and `timeZone` to `seedWorkspace`. `currency` makes a three-letter code the workspace default and relabels seeded amounts in the previous default without converting them; rate writes now use the workspace default currency instead of a fixed USD. `timeZone` sets the primary caller's profile zone and the default `timezone` claim of component tokens. Both default to the previous USD and UTC behaviour.

- Identify dispatches after missing outcomes, and count selected files lacking extended keys. Update consumers of local replay reports to use `body-not-retained` and `request-withheld` in place of `status-only` and `no-request`. Require ISO UTC timestamps, valid roles and known settings on every dispatched row.

- Report all unsealed shape differences and split pure extra-field mismatches by recorder date. Identify missing numeric error codes as missing fields. Correct the first JSON artifact hash and retain the original summary hash.

- Require cited pre-send input for credit on a probe-rewritten request.
- Check the last measured counts and exact report digest with `npm run twin:baseline:history`.

- Show per-group ceilings and disagreement counts in Markdown. Detect measurement failures when the entry point is accessed through a symlink.

- Report the measurable ceiling, file and family counts by pool, status agreement and projection hashes. A failed baseline measurement exits 2.

- Exclude fixture-dependent response bodies from replay credit and identify rewritten requests. Preserve wrong status and unsupported context as mismatches.

- Check the probe rewrite inventory against assignments in the live scripts during `npm run twin:baseline:test`.

- Show held-out and unclassified results only as counts. Separate owner reads that supplied their own settings and report code and pagination differences.

- Measure the baseline with `npm run twin:baseline`. Its denominator includes status-only observations and historical cases without requests. The summary and JSON row results are local outputs.

- Replay recordings in isolation using one local workspace per recording, including switches between named users. The scorer rejects a list summary in place of a real array.

- Check the receipt-specific fields retained by the original probes. Reject a changed list length even when the recorder saved only a length.

- Bind the replay baseline to one inventory of recorded inputs. Check the captured webhook deliveries separately from HTTP responses.

- Check the offline fidelity measurement with `npm run twin:baseline:test` at the workspace root. It compares projected JSON shapes recursively and gives no credit for missing bodies or unsupported calls.

- List repository checks with `npm run proofs` and run the testkit checks with `npm run verify:testkit` from the repository root.

- Answer an add-on installation that reads a client, tag, project, task, invoice or expense ID that never existed with 400 and code 501, as the scope recording shows, also for the task list, custom fields and scheduling totals of a missing project and the export and payments of a missing invoice. A task read needs both IDs missing. A missing scope still answers 401 first. A deleted record and an API-key read of a missing ID still return `emulator_unknown`, because no capture shows them.
- Name the unrecorded key when a report's `users`, `projects` or `clients` filter has one, for example `status` in a `projects` filter. Such a request still returns `emulator_unknown`.
- Return `emulator_unknown` for a report body or filter key named `""`, which was modeled as a recorded report. Messages quote the unrecorded key.
- Return `emulator_unknown` for a holiday update whose name is longer than 50 characters, the update limit in the API behavior guide, instead of saving it. A `not-visible` fault answers 404 with an empty body, without the code 404 that the recorded 404 after a create did not have.
- Name what is unrecorded when a report request sends `amounts`. The read-only recordings keep only its totals, so rows, groups and per-currency amounts are unknown and every such request still returns `emulator_unknown`. The README states the recorded totals rules.
- Order several summary groups at one level by descending name, as recorded over four projects and four users. On that data, descending project IDs give the same project order. Two groups with one name at one level return `emulator_unknown`.
- Answer an empty `EARNED` detailed report, also with the default measure, as `{ totals: [null], timeentries: [] }`, as recorded. An empty `COST` or `PROFIT` report still returns `emulator_unknown`.
- Store the recorded rates on a created entry. With no workspace, member, project or task rate set, the owner reads `{ amount: 0, currency: "USD" }` for `hourlyRate` and `costRate`. With only a project rate set, the entry takes the project's rates, and the hourly rate only when it is billable. Write replies leave both fields out, and a role without rate access reads them as null while `onlyAdminsSeeBillableRates` is on, as recorded. Priced reports over created entries now answer. Any other rate source leaves the fields out, so a priced report names the missing rate.
- Read one time entry as recorded. The owner, and an admin by the owner's rule, reads a running entry with a null `end` and `duration`. An add-on installation that reads an ID that never existed gets 400 with code 501. A deleted entry, an API-key read of a missing ID and other roles' reads of a running entry return `emulator_unknown`, because no capture shows them. A seeded entry with an `end` reads back with `timeInterval.duration` in ISO 8601 form, or null when `end` is null.
- Compute `POST /reports/summary` from local entries for `groups: ["PROJECT"]` and `["PROJECT", "USER"]`, with the request rules, totals and permissions of detailed reports. Entries without a project and other groupings return `emulator_unknown`, because no single-currency recording shows their shape.
- Send the headers of real add-on calls, recorded in the developer environment. Webhook deliveries add `action-url`, `traceparent` and `user-agent` and no longer send `clockify-webhook-signature`. Lifecycle calls send only `content-type`, `traceparent`, `user-agent` and `x-addon-lifecycle-token`, so an add-on that checks a lifecycle call's `clockify-signature` fails here as it does live.
- Compute `POST /reports/detailed` from local entries, also for add-on tokens with `REPORTS_READ`. Filter by users, projects and clients, read the range as wall-clock time in the request `timeZone`, apply the recorded rounding rules, price all four measures with unrounded totals, and page with `Last-Page`. Each request outside the recorded rules returns `emulator_unknown` with a message that names the missing fact. The mock's owner report fixture uses the same pricing and totals. The emulator agreement now compares these reports, including reports without a users filter.
- Set `serviceOrigin` on `emulateAddon` to sign service URLs on a bare loopback HTTP origin without opening a port. One local server can then serve the add-on, its pages and the emulator.
- Send a time-entry delivery with the top-level fields of the recorded `NEW_TIME_ENTRY` delivery: the entry's `project`, `task`, `tags` and `user`, `currentlyRunning`, and null `kioskId`, approval and `projectCurrency` fields. Leave out `tagIds` and `taskId` when the entry has none, and send `description: null` for an entry created without one. The emulator agreement now compares nested fields and lists the ones that still differ, with the two extra headers.
- Use `emulateAddon` from `/addon` to exercise installation, component, webhook and deletion requests with a local signing key. Test scope refusals, delayed reads, rate limits, write failures and page faults without a Clockify account.
- Send a component's action POST or view GET with `sendFromComponent`, with same-origin metadata, a fresh viewer token in `x-addon-token` and the add-on origin on POST only, as a browser sends them. Set `role` on either send method to change one viewer token's `workspaceRole` claim.
- Replay an admin or a combined team and project manager. An inferred HTTP reply identifies its recording in `httpSource`. Derived refusals retain the rule and anchors and leave HTTP status and code unset.
- Admin reports can use the owner’s recorded rate visibility. Stale-rate faults and synthetic rate edits remain owner-only.
- Return `unknown` for malformed or conflicting emulator roles. Count only SDK observations in `emulatorEvidence().cases`, excluding supplementary HTTP replies.
- Keep a running timer unlocked when it starts before the cutoff. Apply the lock on a successful stop.
- Source comments that restated the code are removed; a few short comments keep a reason the code cannot show. The other reasons are in `DECISIONS.md`, in names and types, and in test names and assertion messages. The behavior is the same.
- The emulator reads each observed status of the SDK capability data as a number and changes it to `supported` or `restricted`. The bundled and gzipped `./emulator` entry is approximately 17 kB smaller. The behavior is the same.

## [0.5.0] — 2026-12-14

- Add `createClockifyEmulator` and the `/emulator` export for isolated HTTP tests through injected fetch or a loopback server. The standalone package bundles the SDK permission matcher with checked HTTP outcomes and evidence references.
- Use the full recorded workspace by default with the 0.12 matcher. Replay compact SDK 0.11 settings with `recordedSettings: "0.11"`. Built-in lock controls carry their own recording format.
- Identify the bound local caller with a synthetic `GET /user` response on both transports.
- Model required entry fields, measured lock cutoffs, billable edits, project visibility, empty groups and private summary reports. Unmeasured requests stop with an explicit emulator response.
- Model a self-assigned draft on a public project, including hours, billability, single-occurrence copies and deletion.
- Apply supported [list filters](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#filter-local-lists) before pagination. Separate a user's account state from their workspace membership. Decline ambiguous or incomplete projections.
- Create, rename, archive and delete unused expense categories. Compare active and archived lists to recorded counts and category fields.
- Create, inspect, annotate and delete empty USD invoice drafts locally. Check empty payments, the unchanged `UNSENT` status and a client filter after deletion. Compare retained draft fields and page contents against recordings.
- Create, read, edit notes and delete nonbillable expenses for a selected user. Accept measured multipart forms on both local transports. Check retained expense reads separately from redacted writes in the agreement report.
- Exercise one disposable workspace field through the SDK. Model the separate required-field update, project overrides and measured role refusals. Compare retained field definitions and list contents in the agreement report.
- Return summary, detailed and weekly reports for the measured one-minute UTC entry. Preserve hidden amounts and require explicit zero USD entry rates for visible measures.
- Use the virtual clock for the two recorded Force timer starts. Keep other start ages, assigned tasks and project requests with nested tasks outside the measured controls.
- Distinguish omitted and explicit billability for complete manual entries. Support measured owner deletions after that owner's successful read or edit and expose both evidence references. Invalidate earlier confirmations when another caller changes the entry.
- Share a local workspace across roster roles with `asUser`. Keep request limits and confirmed reads separate. Use `readAfterWrite: "actor-upper-bound"` for entry timing samples by writing role.
- Check both primary and secondary callers against explicit roster roles. Supply compact replay markers per caller. Bind `scope.managedUser` to its target with `scope.userId`.
- Advance a virtual clock to exercise delayed reads, quota windows and local `NEW_TAG` deliveries. Inspect timing bounds separately from configured delays.
- Cancel queued deliveries and retries on webhook deletion. Skip local delivery for redacted hook seeds without a usable token.
- Filter the seven-day webhook log by response time and delivery status. Unsupported requests leave the local quota untouched, and measured lock cutoffs apply to seeded entries as well as writes.
- Publish an [agreement report](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/emulator-agreement.md) with coverage, HTTP outcomes and response field comparisons for recorded requests.

### Changed

- The locked, archived and required-custom-fields scenarios now return their recorded settings without extra defaults from the older role matrix. A partial mixture of the two profiles cannot establish permissions with SDK 0.12.

## [0.4.0] — 2026-12-13

- Replay six observed lock schedules and four report rounding profiles through the workspace seeder.
- Match the owner's summary, detailed and weekly amounts for two recorded USD entry pairs. Keep the rounded currency amounts and fractional totals separate.
- Select text, number, link, checkbox or either dropdown type for the standalone required-field scenario. Replay four-role omissions and saved per-user values. Preserve the difference between false and a missing value.
- Preserve report measures and workspace settings in cassettes. Support scoped expense forms, invoice line numbers, repeated entry IDs and webhook operations. Leave file content and signing values out of the recordings.
- Verify offline replay of the expanded workspace recordings, including failed requests.

## [0.3.0] — 2026-12-13

### Added

- Preserve supplied workspace and user ID types in the seeder. Reject swapped SDK ID brands at compile time while continuing to accept ordinary string fixtures. No SDK dependency.

### Fixed

- Keep client selection and archive status in project-list cassettes. Apply the empty-description filter in multi-currency report fixtures.

## [0.2.0] — 2026-12-13

### Added

- Record and replay report filters, weekly dates, rates and per-currency totals with fractional precision.
- Calculate separate USD and EUR earnings on summary and detailed reports in the multiple-currencies scenario.

### Fixed

- Preserve the observed own-row restriction for a member using historical role profile d.

## [0.1.0] — 2026-12-13

### Added

- A standalone Clockify loopback server, workspace seeder, role fixtures, named scenarios and redacted cassette recording and replay.
- Reproduce the observed refusal for an omitted required time entry text field.
