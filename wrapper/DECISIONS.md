# SDK decisions

Each row gives a reason that the code alone does not show.

## Client, helpers and write guard

| Part | Decision and evidence |
| --- | --- |
| `bulk.ts` `PullState` | 0: no pull runs. 1: the input `next()` is pending. 2: `next()` answered, and the pull still holds what it read. The states are numbers because string names add 20 bytes to the bulk subpath, whose size is limited. |
| `bulk.ts` default concurrency | The default 4 stays a literal in `positiveConcurrency` and `mapBounded`: with a named constant the `bulk` entry was 1,264 B, over its 1,250 B limit of that time, and with the literal 1,242 B. |
| `changes.ts` `Projected` | The sync recording keeps names and status. It omits user email, project color and the project template flag. These fields stay optional in change values, and replay never makes them up. |
| `changes.ts` `ReplaceFields` | `Workspace` has an index signature, so `Omit` would erase its known properties. A mapped replacement keeps the known properties and their optionality. |
| `changes.ts` `CreationRule` | A workspace read can return a creation policy as its name alone. The type also keeps the documented object form with its optional list of creators. |
| `create-client.ts` `createClockifyClient` | The client keeps the bound routing region for the context checks of `can()`. A custom host alone (`baseUrl`, `environment` or a custom routing profile) does not establish a region, so the client binds none. |
| `ensure.ts` `flightKeyFor` | `includeArchived ?? false` puts an omitted flag and `false` in one flight. Each mutant of that expression merges two partitions that the flight-key tests keep apart. |
| `ensure.ts` `findOrCreate` | The `finally` block deletes the key only while the key holds the settling flight. A `list` callback can ensure the same scoped name before the outer flight is stored, and the outer flight must stay joinable (test "keeps a flight joinable when its list callback ensured the same name before the flight was stored"). |
| `invoice-body.ts` `invoiceUpdateBodyFromExisting` | It applies the same tax guard as `invoiceUpdate` (`keepInvoiceTaxes`). Its refusal stays a `TypeError`, as do all errors of this helper. |
| `write-guard.ts` kept facts | The guard reads the workspace and caller once per workspace and keeps them for 60 seconds. It refuses only on facts that it read for that call: an old fact can let a write through (Clockify then answers) but cannot refuse one. The 60 seconds are for the one problem that Clockify does not answer at once: it starts a timer without a required field, then refuses to stop it. A field that became required within that minute gets no warning. A failed read is kept too: the client already repeated it, and a key that can never read the caller would pay three requests per write. A custom-field or role write of the same client drops the kept facts, because it changes them. |
| `write-guard.ts` `matchOperation` | A `client.fetch` write is judged as the operation whose method and path template it fits. Two templates fit some paths of `approvals.resubmit`, `approvals.resubmitForUser` and `invoiceSettings.update`; Clockify serves the one with fewer parameters, because a literal segment wins over a parameter (tests/write-guard.test.ts judges every write operation both ways). A write that fits no template, or whose body is not JSON text or a form, is sent unchecked. |
| `iter.ts` `iterPages` repeated-page scan | `same` compares all four words of each earlier page, and the walk makes it once per page. A first-word shortcut left an equivalent mutant. A new closure for each comparison made a walk of 200 pages of 200 rows about 4 % slower (CPU time, 2026-12-17). |

## Dates and durations

| Part | Decision and evidence |
| --- | --- |
| `dates.ts` `startOfDayIn` | Two offset passes find midnight. If midnight was skipped, or occurs twice and the passes found the second one, a binary search finds the first millisecond of the day between 17 hours before and 41 hours after midnight UTC. UTC offsets stay within 16 hours. |
| `dates.ts` `preciseInstant`, `compareInstants` | `preciseInstant` splits an ISO 8601 instant into whole milliseconds (NaN when it does not parse) and the fraction digits after them. `compareInstants` is negative, zero or positive when left is before, at or after right, and NaN when either does not parse. No bound accepts NaN. |
| `internal/duration.ts` `parseDurationSeconds` | A fraction multiplies its digits by the unit before it divides by 10^digits, so the result stays exact: nine digits times 86,400 is still a safe integer. |

## Sync and change feed

| Part | Decision and evidence |
| --- | --- |
| `sync-postgres.ts` `initialize` | `pg_advisory_xact_lock` serializes the first-use DDL across adapters, also when processes start at the same time. |
| `sync-postgres.ts` `createPostgresAdapter` load | `revision::double precision` is exact: the table constraint keeps each revision between 1 and 9007199254740991, which a JS number holds. |
| `sync-postgres.ts` `createPostgresAdapter` commit | Only the successful INSERT (expected revision 0) or the conditional UPDATE (matching expected revision) owns the workspace until commit. Without that claim, commit returns false. |
| `sync.ts` `CollectionKey`, `CollectionRecord` | These distribute over `SyncKind`, so the compiler checks each ID against its kind in batches and scan results that mix kinds. |
| `internal/change-feed.ts` publication | Each published change is asserted as `RecordChange`. The scanner stores normalized JSON from the generated list type of that collection. |
| `internal/change-feed.ts` `createChangeFeed` scan | A scan commits also an empty publication. The commit checks the current head, because a concurrent writer can make a scan that found no changes invalid. |
| `internal/change-sqlite.ts` `createSQLiteChangeStore` commit | `commit` runs in `BEGIN IMMEDIATE`, so the writer lock covers the head comparison and all writes. |
| `internal/change-storage.ts` `checkedSnapshot` | Record data in a stored snapshot is validated like fresh data, because stored parent IDs can become path parameters during a scoped refresh. |
| `internal/change-storage.ts` `checkChanges` | A contiguous sequence alone does not find reordered or duplicate keys, so the key order is checked too. The check uses only changes that were read (the same page, or the last change of the previous page), never a key inferred for a pruned change. |
| `internal/sync-scan.ts` `groups`, `scopeForDelivery` | Only the event names in `webhook-events.ts` map to a refresh scope. A notification only invalidates: an ID from a webhook never goes into a URL, and fields from a payload that can be stale are never applied. |
| `internal/sync-scan.ts` `ordered`, `roleAssignments`, `rowFor` | Clockify can shuffle the rows of a role assignment list between two reads, and the workspace settings in sync-metadata-20261213034111408 have unordered arrays. The scanner sorts role rows (by canonical JSON) and the `features`, `adminOnlyPages`, `workingDays` and `approvalRoles` lists, and keeps duplicates, so only a change of values or counts is an update. `rowFor` removes `defaultWorkspace` and `activeWorkspace` from user records, because account preferences can refer to other workspaces. |

## Domain types

| Part | Decision and evidence |
| --- | --- |
| `internal/domain-brand.ts` | Brands are namespaced phantom properties (`@apet97/clockify115/unit`, `@apet97/clockify115/id`). They keep ESM, CJS and the dependency-free testkit structurally compatible. `UnbrandedNumber` and `UnbrandedString` make the brand an optional `never`: a plain input keeps its meaning, and a value with a different brand cannot use the raw alternative. |
| `internal/domain-duration.ts` `roundDuration` | Rounding uses the remainder (`seconds % step`) and never divides first: near `MAX_SAFE_INTEGER`, a division can turn a value just below the midpoint into a tie. |
| `internal/domain-ids.ts` `parseId` | `looksLikeClockifyId`, the check of the name resolver, trims its input. `parseId` requires the original length of 24 before it uses the value. |
| `internal/domain-money.ts` `checkedMinor` | A second check on the original decimal catches values just below a half cent that become an exact tie when scaled: 0.024999999999999998 × 100 is 2.5. |
| `internal/domain-money.ts` `magnitude` | `String(number)` uses scientific notation for tiny numbers. `magnitude` expands the exponent for the comparison with the incoming decimal text, without rounding to a fixed precision. |

## Intents

| Part | Decision and evidence |
| --- | --- |
| `internal/intent-guard.ts` `checkEntry` | The refusal of a locked or approved period when permission is not "supported" is a local safety policy. It is not a claim about an unobserved role or a plan exception. |
| `internal/intent-lookup.ts` `resolveIntentRef` | A literal name search (also upsert) records matches that exist only in the archive, so a not-found result tells an absent name from an archived one. An active match has priority. Legacy command references ignore rows without a usable ID or name. A literal name search marks its result incomplete for such rows and never infers absence from them. |
| `internal/intent-resolve.ts` `collect` | Pages are read through the SDK iterator to keep its last-page handling. Repeated IDs across changing pages also make a list unreliable. |
| `internal/intent-resolve.ts` `readEmbeddedTasks` | Role matrix profile b: the task list can be closed while a project read carries its tasks. When no read gives tasks, the result has none. History can suggest an ID, but it cannot prove that no other task has this name. |
| `internal/intent-resolve.ts` `resolveWorkRefs` | A project reference by ID also lists archived projects: an explicit ID can name an archived project, and the permission check needs its state. |
| `internal/intent-time.ts` `localStart` | Offsets are read one day before, at, and one day after the wall time, so a transition on either side is found, also one that is shorter or longer than an hour. |
| `internal/work-intents.ts` `checkStopTime` | The saved end is compared with the requested stop to the second, because Clockify truncates milliseconds. A Compact timer can move into another second or minute even on HTTP 200, so the stop checks the returned interval and warns. |
| `internal/work-intents.ts` `workIntents` stop | A saved custom field value, also `false`, rules out the omission control (`customFieldSupplied`). The SDK never infers from the value which field it belongs to. |

## Plan and apply

| Part | Decision and evidence |
| --- | --- |
| `internal/plan-diff.ts` `BodyFields` | The overlay covers only fields with known units or entity kinds. It keeps the generated optionality, enum literals and arbitrary JSON in custom field values. Only task bodies have a bare `id`. |
| `internal/plan-diff.ts` `checkFields` | Some body schemas of the catalog are open, so a plan accepts only the fields that its generated request type exposes, also inside arrays. A polymorphic custom field value can hold arbitrary JSON. A body reference can become a path during preflight: the empty string stays valid as the clear value of a replacement body, but an empty path or list element is refused. |
| `internal/plan-diff.ts` `checked` | Only a patch can omit fields that a PUT requires. The full replacement is checked after the GET. |
| `internal/plan-diff.ts` `parseWorkspaceChanges` | A confirmation or a file formatter can reorder object fields. Parsing keeps the batch and array order and sorts object keys, so the list of changed fields has a stable order. |
| `internal/plan-digest.ts` `canonical` | Keys are sorted at serialization, so integer-like names also use lexical order. |
| `internal/plan-engine.ts` `applyPlan` | The full outstanding diff is verified before the first mutation. Journaled items are skipped, so a resumed batch never needs a GET of a record that it deleted. Dependencies remember journaled parents too, but only project writes that did not run are projected: resumed items use the state that the workspace shows now. Each later item that is not a create is confirmed again before dispatch, because another writer or an earlier change of the plan can make its replacement wrong. |
| `internal/plan-journal.ts` `MemoryPlanJournal.compareAndSet` | The revision check and the update stay synchronous. The record is copied before control returns to the caller. |
| `internal/plan-journal.ts` `reserveMutation` | When a racing writer wins, the winner is read once. A broken or contended adapter ends in a "conflict" error, never in a retry loop. |
| `internal/plan-preflight.ts` `requestedFeatures` | A PUT can echo rates, billable flags and estimates that the record already had. Paid features come from the requested changes, not from these kept fields or from a stale caller hint. |
| `internal/plan-preflight.ts` `taskFacts` | The entry controls used tasks open to anyone with project access. A user or group assignment puts a task outside the controls, because the actor ID alone cannot resolve a group assignment. |
| `internal/plan-preflight.ts` `preflight` task read | The task ID is checked before the read, because a DELETE takes the ID from the GET without the validation of a replacement body. A linked task is read again only when a hint would otherwise select an observation. An unrelated plan exclusion needs no task access. |
| `internal/plan-preflight.ts` `preflight` entry owner | A workspace hint about one user does not become evidence about another when the change (or the entry GET) selects another owner. The current owner from the GET has priority over a stale hint. It goes to `can()` as `userId`, so `can()` compares IDs and malformed or case-ambiguous identities stay unknown. |
| `internal/plan-preflight.ts` `preflight` approved entry | A standalone GET of an approved entry can omit `approvalRequestId`. Only an explicitly verified approved state can select the identical-PUT control. |
| `internal/plan-preflight.ts` `preflight` entry update | The description controls kept the same project and `billable: false`. Only the projectless controls also changed the billable flag. A change of task or tags stays unconfirmed, because presence flags cannot tell a kept link from a new target. |
| `internal/plan-preflight.ts` `preflight` completed entries | The update and delete controls in capabilities-time-entries-20261213052308810 covered only completed entries. A missing end cannot establish that state, even when the caller supplies a completion time in the patch or in a stale hint. |
| `internal/plan-preflight.ts` `verifiedSubject` | A different target or payload makes the recorded operation invalid, but independent role limits still apply to a verified subject. |

## Reports

| Part | Decision and evidence |
| --- | --- |
| `report-query.ts` `body` | The reports endpoint reads `dateRangeStart` and `dateRangeEnd` as wall times in `timeZone`, even with a `Z`. Evidence: reports-shape-20261213035458398, cases utc, la-wall and la-instant. |
| `internal/report-pages.ts` `LAST_PAGE` | The page limit is 2,147,483,647, because `DetailedFilter.page` has format int32 in the corrected OpenAPI contract. |
| `internal/report-reconciliation.ts` `prorate` | `divide` divides a safe integer directly, to prevent double rounding (for example 6000/3600). 3600 = 225 × 16, so a remainder that is a multiple of 225 has an exact binary fraction if the integer part leaves enough bits (for example 2^46 + 1/2), and the quotient must give back that remainder exactly. An inexact quotient can round back to the input while its neighbor gives the same double, so both neighbors must divide to different values. |
| `internal/report-reconciliation.ts` `compute` | reports-measures-20261213050121455 includes the cost of nonbillable time, and PROFIT subtracts that cost too. The subtraction uses exact integer rate products before any division. |
| `internal/report-reconciliation.ts` `filteredCurrencyMatch` | reports-rates-20261213035604129, filter-clients-tags: the workspace declares two currencies, but both explicit breakdowns hold only the filtered EUR entries. A scalar or a partial page alone never gives this exception. The nested check `consistent` goes 5 levels deep: up to three group levels, each with possible measure and currency children. |
| `internal/report-reconciliation.ts` `safeDelta` | FastTwoSum (larger magnitude first) recovers the rounding error of the sum. Normal binary noise is allowed, a lost half rate-second is not. |
| `internal/report-reconciliation.ts` `matchesCombinedRounding` | One rate lets the check cover both totals without a guess about how single entries were rounded. In reports-rounding-nearest-15-20261213044720622 the control had a fractional TOTAL and an integral EARNED, so both equalities must hold in each report with no residual. |
| `internal/report-reconciliation.ts` `earnedComparison` | reports-measures-20261213050121455 returned zero billable seconds for COST and PROFIT. The same query is read with EARNED before this equality is described. |
| `internal/report-reconciliation.ts` `compareReport` | In domain-verify-20261213041224797 TOTAL kept half a cent while EARNED matched explicit rounding. An explanation describes the equality that holds and never forces one. |

## Tests

| Part | Decision and evidence |
| --- | --- |
| `tests/approvals-resubmit.test.ts` | Clockify adds later entries to a submitted period only when the body names the type of the request. Without it, each role got 400 "type is null but nullable is false" (spec/evidence/role-access-matrix.json). The role-aware mock gives the same answer. |
| `tests/bulk-stream.test.ts` | With `stopOnError` the stream waits one event-loop turn before each start while other items run, so a test ticks until three items have started. Item 1 is yielded while item 0 runs, and the next item is pulled and waits for its turn. |
| `tests/changes-values.test.ts` omitted description | The test replays the kept POST shape (capabilities-fields-baseline-20261213060435134, rows[7]) in a synthetic list, as the offline emulator can. The recording did not establish a null description on a live list. |
| `tests/domain-ids.test.ts` invoice payment examples | The two IDs are the `PaymentId` example (56p687e29ae1f428e7ebe456) and the `InvoicePaymentsResponse` ID (78a687e29ae1f428e7ebe303) in spec/corrected/clockify.corrected.openapi.yaml. |
| `tests/entry-window.test.ts` `ZONES`, `localDay` | `ZONES` holds UTC-12, UTC+14, zones whose midnight daylight saving skips (Santiago, Havana, Asuncion), repeats (the fall-back in Havana) or moves to the day before (the fall-back in Santiago), and zones that change at 00:00 or 02:00. `localDay` reads the local calendar day with its own `Intl.DateTimeFormat`, independently of the helpers under test. |
| `tests/entry-window.test.ts` repeated midnight | Havana set clocks back from 01:00 to 00:00 on 2024-11-03. Santiago set them back from 00:00 on 2024-04-07 to 23:00 the day before. East of UTC the first guess lands on the second midnight: Amman went from UTC+3 to UTC+2 at 01:00 on 2019-10-25, Magadan from UTC+12 to UTC+10 at 02:00 on 2014-10-26. Both days start at their first midnight. |
| `tests/entry-window.test.ts` 14 hours on each side | Measured 2026-12-10 and 2026-12-21: the list route reads start and end as wall-clock time in the caller's zone and ignores the `Z`. Zones go from UTC-12 to UTC+14, so a bound can land up to 14 hours on either side of the instant sent. |
| `tests/error-code-wiring.test.ts` `entry_approved` | Measured 2026-12-10: a member's PUT and DELETE of an own approved entry and the owner's PUT of it get 403 code 4005. The owner's DELETE was not measured. Only 403 code 4005 was measured, so the same words without that code, or with another code, are not this refusal. |
| `tests/generated-request-safety.test.ts` stalled 2xx body | A client built without `createClockifyClient` has no composed fetch that marks the attempt with its 2xx. Only the record of the status in the generated loop stops an opted-in PUT or DELETE from a second send after its timeout. The first answer is a 200 whose body never ends, and a later one is whole. The test advances 10 s, past the timeout and any retry delay. |
| `tests/money.test.ts` invoice item wire encoding | Measured 2026-12-10: `{quantity: 100, unitPrice: 5000}` prints QUANTITY 1.00, UNIT PRICE 50.00, AMOUNT 50.00 on the invoice, and `{quantity: 150, unitPrice: 123456}` has amount 185184. 9007199254740991 / 100 is the same number as 90071992547409.9, which would go back as 9007199254740990, so the encoder refuses that quantity. |
| `tests/plan-digest.test.ts` plan identity | The expected digest e421270d3e84132160d27b67cfae967e7fb0a88fd9a96058608b8b7e47d0f24b was computed independently from UTF-8 JSON with lexically sorted keys and no whitespace. |
| `tests/plan-linked-entry.test.ts` fixture | The linked PUT and DELETE of the full baseline used an active task without assignments. The tests keep the entry unchanged while they change the scoped task read or an earlier plan item. |
| `tests/report-measures.test.ts` trial capture | In measures-20261213050121455 the independent entry probe also supplied the project on the HTTP list, and the recorded list restricted the server to this project, so the tests and the replay fetch send the project too. A refused comparison is modeled with the recorded member refusal after the two reads of the owner. |
| `tests/report-money.test.ts` repeated totals | The report total is synthetic: one billable hour per currency, plus separate cost and profit figures. |
| `tests/sync-postgres.test.ts` | These tests inject failures at the pool boundary. The Docker test (`node scripts/sync-postgres.test.mjs --docker`) exercises the SQL and concurrent transactions. |
| `tests/sync-replay-fixture.ts` `recordedSyncWithSyntheticConfirmation` | The capture sync-sqlite-20261213033725648 ends with the empty page of the owner. The later move check is an offline simulation only. It repeats the last roster (rows[52]), the final page of the owner (rows[63]) and the last known pages of the seven other users (rows[54] to rows[60]). |
| `tests/testkit-capability-profiles.test.ts` `bind` | The one GET is the recorded workspace response. The SDK must find permissions locally, without the captured write responses. |
| `tests/testkit-intent-billable.test.ts` | A composed fixture simulates a server that accepts a billable timer without the required value: the standalone field scenario only replays timer starts that omitted the billable flag. A timer that becomes billable after the start is a simulated change, because the missing-field control measured only a timer that stayed nonbillable. |
| `tests/testkit-other-visibility.test.ts` | The four manager runs (manager-all-20261213223418320, manager-public-20261213223554033, manager-own-20261213223638107, manager-own-member-public-20261213223704042) cover the combinations that the first access study did not. The calls come from the seeded target, not from cassette paths or probe annotations. A holiday or capacity lookup can be empty. An empty entry or report response cannot establish that the seeded minute of the other user is visible, and a 200 without the seeded entry is inconclusive. |
| `tests/testkit-plan-billable.test.ts` recorded PUTs | The test replays the exact recorded PUT between the two independent readbacks of the owner. The probe did not send a full plan replacement, and approval comes from the probe, not from the standalone GET. The plan gives a wrong actor and wrong flags, so the read and the merged replacement must decide for each inherited flag. |
| `tests/testkit-plan-billable.test.ts` validation runs | capabilities-validation-billable-admins-only-20261213082216657, -managers-20261213082326614, -everyone-20261213082450108 and -from-true-20261213091401505 used the same full replacement as plan and apply. The replay compares every field on the wire and edits no recorded PUT. In the admins-only and managers runs only the control PUT of the owner changed `tagIds` from null to `[]`, and the next PUT omitted tags. A plan keeps `[]` on replacement, so the test replays that edit from the earlier GET of the same untagged entry. |
| `tests/testkit-plan-billable.test.ts` rechecks | The workspace-switch test models one entry under the two measured settings with recorded reads only, and has no PUT, also after the plan is restored. The mocked `can()` gives a recorded refusal only when apply refreshes both the workspace policy and the transition facts. |
| `tests/testkit-plan-entry-state.test.ts` fixture | The fixture seeds the measured workspace profile and serves stateful, in-memory answers to its scoped reads only. A successful PUT can omit its effect on purpose, to prove that apply reads the linked record before the POST. The task can change between plan and apply without a real write or a network request. |
| `tests/testkit-project-permissions.test.ts` fixture | The fixture replays the raw settings and only the observed GETs of this actor. A plan can read the same record again for another change, but an attempted mutation fails these tests. Redacted GETs omit contact, assignment and estimate fields, so the client, task and project patches supply explicit replacements. The project patch clears the client (`clientId: ""`), so a redacted `clientId` never goes into the PUT. |
| `tests/testkit-project-permissions.test.ts` older profile | That profile measured only an explicit public creation. The task GET omits estimates, so the task patch also requests a budget. A stale caller hint must not override the project and task states from the GET. While the parent exists, the recorded refusal for an active task applies. The DONE runs only read the task, so the test pairs them with the active project GET of the other capture, which has the same projected project ID. |
| `tests/testkit-project-timers.test.ts` recorded timer probes | A PATCH supplies only an end, so the test takes the links from the POST of the same entry, not from the capability annotation of the probe. The current timer supplies the IDs at stop, so the test binds the project and task facts known at start. |
| `tests/testkit-required.test.ts` stop of a running timer | Only a separate stop probe and its optional control establish the restricted stop outcome (sources entry-field-measure-stop- and entry-field-measure-project-stop-). |
| `tests/testkit-typed-fields.test.ts` | The text omission on the original route also covers the first legacy control, so the TXT case adds no typed field facts. When the user filled the CHECKBOX field after the start, no observed SDK refusal applies, and the mock gives its own response for an unmeasured control (404). |
| `tests/updates.test.ts` invoice readback | The write was acknowledged and only the verification failed. A caller reads that from the `PartialOperationError.operation` fields, not from the message text. |
| `tests/work-intents.test.ts` locked time on a public project | A measured exception for a public project cannot authorize another visibility, so a log to the joined project is refused. |
