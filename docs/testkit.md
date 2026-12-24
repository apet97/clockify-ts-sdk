# Clockify115 Testkit

The behaviour of the twin (the emulator) in detail. The [package README](../testkit/README.md) has the installation and the API options. In a checkout, `npm run build -w testkit`, then `node examples/testkit.mjs`: the [example](../examples/testkit.mjs) records a request against a loopback server, replays it and checks that no rows remain.

## Emulate a workspace

| Function | Use |
|---|---|
| `createClockifyEmulator` | Test your code: change a workspace and read it again |
| `seedWorkspace` | The older mock server, only for the [scenarios](#select-a-workspace) `dst` and `multiple-currencies` and for `reportRounding` |
| `createReplay` | Replay one recording in order |

The [agreement report](./emulator-agreement.md) measures the emulator against the [role matrix](../spec/evidence/role-access-matrix.json) and the [registered recordings](../spec/evidence/live-probe-ledger.json). The [coverage table](./twin-coverage.md) shows which of the 175 operations have a recorded reply behind the answer, for which roles, and why others do not.

```js
import assert from "node:assert/strict";
import { createClockifyEmulator, emulatorSettings } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator({
    role: "member",
    settings: { ...emulatorSettings(), forceDescription: true },
});
const entries = "/workspaces/" + local.workspaceId + "/time-entries";
const minute = { start: "2026-12-01T09:00:00Z", end: "2026-12-01T09:01:00Z" };
const create = (input) => local.fetch(entries, { method: "POST", body: JSON.stringify(input) });
assert.equal((await create(minute)).status, 400);
assert.equal((await create({ ...minute, description: "Estimate" })).status, 201);
assert.equal(local.requests.at(-1).kind, "observed");
```
Each instance is an isolated workspace with a primary caller: by default an owner on the measured trial profile, with an API key. No key is read. Pass `fetch: local.fetch` to the SDK. For an HTTP client, use the URL of `await local.listen()` and call `await local.close()` in a `finally` block. The [end-to-end example](../examples/emulator.mjs) uses an injected fetch and the SDK webhook receiver.

`emulatorSettings()` returns a fresh copy of the default unlocked workspace. The 0.12 matcher uses the [registered](../spec/evidence/live-probe-ledger.json) 64-field snapshot `capabilities-sweep-full-baseline-20261214001756817.json`; a checkout with only SDK 0.11 evidence uses its [30-field snapshot](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022839566.json).

To replace the snapshot, pass the caller's own `workspaceSettings` as `settings`. The emulator never fills gaps from its defaults. The matcher can ignore a missing setting that recorded comparisons show to not affect permission, but the reply can need it: a name-only project create needs a measured default visibility, and a member's project duration needs the project status visibility switch. If such a value is missing, the transport returns a local 501 and changes nothing.

For a compact SDK 0.11 receipt, set the marker on the emulator options or prediction context (it stays out of the HTTP reply):

```js
import { createClockifyEmulator, emulatorSettings, predictClockifyRequest } from "@apet97/clockify115-testkit/emulator";

const replay = { recordedSettings: "0.11" };
const settings = emulatorSettings(replay);
const local = createClockifyEmulator({ ...replay, role: "member", settings });
const request = { method: "GET", path: "/workspaces/" + local.workspaceId + "/tags" };
const prediction = predictClockifyRequest(request, {
    ...replay, role: local.role, workspaceId: local.workspaceId, settings,
});
console.log(prediction.http);
```
- Use the same marker with `predictClockifyResponse` for a compact context. Leave it out for current workspace reads: SDK 0.12 does not select the legacy projection for an unmarked partial response.
- Expanded settings take precedence over a marker. Built-in lock scenarios select their recorded compact snapshot and expose `local.recordedSettings`; if you replace their settings, you also replace this format choice.
- The agreement benchmark checks the recorder digest and exact legacy keys of the earlier owner snapshot before it marks a replay. A caller's own earlier read must also have the compact shape to keep the marker.

### Roles, targets and fixtures

- Put separate role controls in `scope`: `teamManagerCreation`, `managerBillableEdit`, `managerEntryVisibility`, `managedUser`. Never infer a missing manager grant from a role name.
- The fixture starts with `kiosk: false`, an active public project with a task, two completed entries without projects and no visible custom fields.
- A time entry for another user needs an active roster record. A deleted account, inactive membership or a target ID of another workspace has no control, and the entry list stays unchanged.
- For a team manager who writes another person's time or expense, bind the relationship with `scope: { userId: targetId, managedUser: true }` (`false` for a confirmed unassigned target). A write to an expense needs it only while `canManagerEditUsersTime` is true. While it is false, the answer is 403 for the expense of every other person. For a person whom they do not manage, the setting changes nothing: a team manager reads one expense by its ID, and gets 403 for the list and for every write. The outer `userId` still names the caller. The binding is checked against the requested user or the saved entry or expense; a supplied assignment list must agree and name active users directly. Another target, a conflicting roster or an ambiguous group assignment gives the unknown result.
- Set `forceProjects`, `forceTasks`, `forceTags` and `forceDescription` on the settings copy. The [field controls](./capabilities.md) tested required tasks together with required projects. For one visible field use `scenarios: ["required-custom-fields"]` and a `customFieldType`. A timer can start with a missing value and fail at stop; the original timer keeps running.
- `scenarios: ["locked"], lockSchedule: "weekly"` (or another [lock schedule](#select-a-workspace)) applies the cutoff to the original entries, `seed.entries` and new writes. An entry that starts at the cutoff is unlocked. An advance of the local clock does not recompute a historical cutoff.
- `scenarios: ["approved"]` approves the week of the other person, not the caller's: read `local.fixtures.entries.other.id`. To test how a member is refused, send the PUT or DELETE of that entry through `local.asUser(local.fixtures.otherUserId, { settings: emulatorSettings() })`. All four roles could read the [approved billable project task entry](../spec/evidence/cassettes/elevation/capabilities-approved-entry-20261213052620101.json), and an unchanged PUT was refused. In an approved week the twin refuses a member's PUT and DELETE of an own entry and the owner's PUT with 403, code 4005, "Can't edit approved time entry.", as measured on 2026-12-10 (`role-access-matrix.json` rows 163, 347 and 348) and, without a recording, on 2026-12-18. A member can add a finished entry (row 349). Every other write there gets a 501, also the owner's DELETE: more cannot be measured, because it needs an approval and Clockify keeps an approved request for good.

### Predict without state

- For a decision without a change, call `predictClockifyResponse(action, context)` with the SDK's [capability context](./capabilities.md).
- For a wire request, use `predictClockifyRequest({ method, path, query, body }, { role, settings, workspaceId, userId, seed, scope })`. The path has actual fixture IDs. Give the original profile and case for a historical permission lookup, apart from the current settings.
- The predictors return `status`, `http`, `code` and, when known, a source, with the SDK's match details and recovery advice. A null `http` means that no HTTP answer was observed; a documented plan restriction does not give a server status.
- `emulatorEvidence().sources` lists recording paths and SHA-256 digests. The packaged model needs no checkout, connection or SDK installation.

### What the transport models

It creates, reads, edits and deletes measured clients, tags, projects and tasks, and supports selected completed entry, timer, batch, workspace, user, approval-related entry, list and webhook requests. Clients, tags, user groups and custom fields answer as the [directory recordings](../spec/evidence/recordings/directory-clients.json) show for the owner, admin, team manager and member: refusals, list parameters and the records that a delete changes. No one is a project manager in that workspace, so that role gets only the answers that another workspace shows. A local 501 answers where a hidden permission of a team manager decides (`scope.teamManagerCreation`), and a body value of a JSON type that no recorded write has. Generated IDs, fixture data and simulated reply bodies are local; a supported permission alone gives no unmeasured body or transition.

Projects and tasks:

- Project creation tells apart `isPublic: true`, `false` and a name alone. A name-only create needs a receipt for the same `isProjectPublicByDefault` setting and uses its visibility. The creator gets an active membership. Only the owner's public project setups measured an explicit `billable` flag.
- The [public project controls](../spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-core-20261214090310707.json) also varied `defaultBillableProjects`: without `billable`, a public POST of each of the four roles inherited the default. The emulator needs that setting and a matching request variant. In the recorded archive PUTs, omitting `billable` returned false, also on a billable project.
- An owner can create a project together with its tasks, assign a task to a person and log time on it. Any other role gets the unknown result for a project with tasks. Every role but the administrator can create a task with assignees. With an update, an owner, an administrator and a project manager can assign a task, and a team manager and a member get the recorded 403. An owner and an administrator can also take the last assignee away, and so can a project manager in a project that they manage; for others that is unknown. With `decisions: "model"` an owner and an administrator get an answer to all of these.
- Project durations are the sum of the completed local entries, zero after the last deletion; give the full set in `seed.entries`. With `onlyAdminsSeeProjectStatus: true`, the duration is hidden on a member's project reads and creates and on individual task reads and writes (where the controls exist). The measured task list was empty, so a populated list then is unknown.
- Weekly report admission needs the measured seven-day range with an inclusive end to the millisecond; a one-day weekly request can fail. The request predictor checks the range and the access.

Entries and timers:

- A time of an entry ends in `Z` or in an offset such as `+02:00`, and may have a part of a second. A new entry and a stop drop that part, so a timer can stop in the second of its start, with the duration `PT0S`. The update of one entry keeps it in the start unless it sends an `end` that has one ([recording](../spec/evidence/recordings/live-update-part-of-a-second.json)), and a bulk edit keeps it in both times ([recording](../spec/evidence/recordings/live-same-second.json)). An impossible date, and a stop in the second of a start that kept such a part, are unknown. The [Compact stop controls](./capabilities.md#timer-duration) are outside the measured exact writes.
- `timeEntries.startTimer` is a [bulk PUT](../scripts/live/elevation-time.mjs): its measured input edits one completed entry and omits tags. To start a running timer, use `timeEntries.create` without an end. The [paired operations](../scripts/live/elevation-batch.mjs) need two distinct confirmed entries of the same person.
- Invoice PATCH receipts confirm acceptance or refusal; follow-up reads showed no invoiced flag, so the field stays absent.
- A running entry has a null `end` and `duration`. An administrator reads the one of everybody, and another role its own and, by its ID, the one of another person on a public project. `onlyAdminsSeeAllTimeEntries` hides only the lists.
- A null in a field of a write to an entry, a project or a task counts as left out. In the update of a project, null as `clientId`, `hourlyRate` or `costRate` takes the value away. A bulk edit needs an `end` in every entry.
- A create without a description answers `description: null`, with or without a project ([recording](../spec/evidence/recordings/entry-rules-2026-12-22.json)), and every later read shows `""`.

Missing and deleted records:

- With an add-on installation token, a read of an ID that never existed gets 400, code 501, as the [scope recording](../spec/evidence/recordings/addon-scopes.json) shows: one client, tag, project, task, invoice, expense or time entry, the task list, custom fields or scheduling totals of a missing project, and the export or payments of a missing invoice. A task read needs both IDs missing. A missing scope answers 401 first. The recording has no message: for an invoice or expense the emulator sends the API key's message, for others "Record doesn't belong to Workspace", as the [API behavior guide](./api-behavior.md#errors-and-limits) describes for a wrong ID.
- With an API key, a read of an entry that was deleted or never existed gets 400, code 501, "Time entry doesn't belong to Workspace", for each role ([recording](../spec/evidence/recordings/entry-rules-2026-12-22.json)).

These requests also return the unknown result:

- A read of one task of a missing project with the API key of a team manager, project manager or member. The task list of such a project gets 403, "Access Denied".
- The task list of a private project for a project manager who joined it and does not manage it. A member who did not join the `hidden` fixture project gets the recorded 403.
- Each request with a user token whose person lost the role of the token (the exchange included), and each after the roster gives the emulator's own user another role. Also each request but `GET /user` with the user token of the add-on's own user.
- The exchange with an add-on token and an API key together, or for a 24-character ID that is not lower-case hexadecimal.
- A user token when the manifest lacks the scope of the operation, except for the owner and a member on nine list reads; the message names the scope. The installation token gets the recorded 401.
- With the user token of a project manager, an operation that Clockify closes to add-ons. With every other user token, and with the installation token of an add-on that has a scope, such an operation on a plan that does not have it. With a user token also `POST /workspaces`. The other answers are [recorded](../spec/evidence/recordings/addon-user-tokens-closed.json): a wrong body gets its 400, a person without the right gets 403, and an owner or admin gets 401 "API is not accessible."
- Each request with a user token of an add-on that is inactive or still answers `INSTALLED`. The installation token gets 401 with code 4017. A new emulator starts with an installed, active add-on.

### Filter local lists

Filters run before pagination; seed the values that the query reads ([list tests](../testkit/test/emulator-list.test.mjs)).

- [Users](../spec/official/clockify.official.openapi.yaml#L8103): `account-statuses` selects account states; the default includes active, pending email verification and unregistered. A workspace `status` such as `ACTIVE` reads the membership. The two default users and each `asRole` user have one active membership, so `GET /users?status=ACTIVE` answers on the default seed. A seeded user needs one `memberships` item with `membershipType: "WORKSPACE"`, `targetId` equal to the workspace ID and its `membershipStatus`, else the filter answers 501 and names what is missing. An active account can have an inactive membership: request `memberships: "WORKSPACE"` to see it, and `"include-roles": true` for roles.
- [Entries](../spec/official/clockify.official.openapi.yaml#L7735): combine one project, task and tag ID with a description or a required linked project or task. A repeated `tags` parameter lists entries with every tag. Write a time bound as `2024-03-04T08:00:00Z` or with an offset such as `+02:00`; `+0200` or a date alone gets Clockify's 400. Bounds are wall-clock time in the caller's [time zone](./api-behavior.md#dates-and-time-zones). If that zone is unknown and an entry starts within 14 hours of a bound, the answer is 501. `get-week-before` lists the 168 hours before its instant and replaces the other filters and the page number. `hydrated=true` returns project, task, tags and user as records; a caller who is no administrator sees less of them in another user's entry, and a project manager gets 501. Of two entries with the same start, the later-created one comes first (last with `hydrated=true`). Clockify gives two entries of the same creation second in either order: a test must not rely on it.
- Also: task activity, project visibility, template status, billable projects, archived records, one excluded tag ID and time-off policy status.

A query that needs absent data, an ambiguous case comparison, repeated scalar parameters or an unmodeled sort is unknown: HTTP 501, without use of the request budget. `page-size` works up to the largest that Clockify accepted: 5000 for time entries, projects, tasks, clients, tags, users and groups, 200 for time-off policies; above that, these get Clockify's 400. A list without a recorded maximum answers up to 200 ([list rules](./api-behavior.md#lists)). A successful basic project GET does not establish the hydrated reply, and unsupported detail query options are declined. Linked records stay when the effects of a parent delete are not modeled (such as a task with saved time). For more than ten running timers, pass a page size: the schema and the description of `timeEntries.listInProgress` in the [corrected OpenAPI](../spec/corrected/clockify.corrected.openapi.yaml) disagree on the default.

### Unpublished assignments

The [assignment probe](../scripts/live/elevation-assignment.mjs) measured a self-assigned draft on an active public project without a client. Create the project, then call `scheduling.createRecurring`:

```js
const draft = {
    userId: local.userId, projectId: project.id, note: project.name, hoursPerDay: 1,
    start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z",
    recurringAssignment: { repeat: false, weeks: 1 },
};
```
On the owner profile a new draft inherits the billable flag of the project. With `seriesUpdateOption: "THIS_ONE"` you can set two hours, copy or delete it. The [workflow test](../testkit/test/emulator-assignments.test.mjs) also shows the first-page window scan and a request that keeps repetition off. Only the recorded projection is returned; the list omits the masked client ID. Nothing is published or notified. Other dates, repeat schedules and writes for other users are untested.

### Expense categories

The emulator creates, renames, prices, archives, restores and deletes categories as the [recorded requests](../spec/evidence/recordings/money-expenses.json) show. An update sets every field: an omitted field returns to its default. An archived category takes no update and no new expense. Only an archived category can be deleted, also when an expense uses it. `priceInCents` is in cents, and a price needs a `unit` when `hasUnitPrice` is true. Seed with `seed.expenseCategories` (ID, name, explicit archive flag). Lists return `{ count, categories }` in the order of the names, or against it with `sort-order` `DESCENDING`; `name` matches inside a name in any case, and a list without `archived` has both kinds.

### Expenses

Use the SDK, or send `FormData` through `local.fetch` or the loopback server. The request `amount` is in whole currency units, and the reply `total` is in cents, rounded half up. With a category unit price, `amount` counts units and `total` is the count times `priceInCents`.

```js
import assert from "node:assert/strict";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator();
const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false })
    .workspace(local.workspaceId);
const category = await ws.expenseCategories.create({ name: "Transit" });
const fields = {
    categoryId: category.id, userId: local.fixtures.otherUserId,
    amount: 12.5, billable: false, notes: "Airport bus", date: "2026-12-16T11:50:00Z",
};
const { id: expenseId } = await ws.expenses.create(fields);
const expense = await ws.expenses.get({ expenseId });
assert.equal(expense.quantity, 1);
assert.equal(expense.total, 1250);
await ws.expenses.update({ ...fields, expenseId, notes: "Return trip", changeFields: ["NOTES"] });
await ws.expenses.delete({ expenseId });
assert.equal(local.state.expenses.length, 0);
```
- On the default profile the owner can create an expense for a member, who can read and delete it but gets 403 on create or edit ([shared workspace tests](../testkit/test/emulator-expenses.test.mjs)).
- An update changes only the fields of `changeFields`, but each body needs `userId`, `amount`, `date` and `categoryId`. `PROJECT` needs a project, so an update cannot remove the project. A read of a deleted or unknown expense answers 400.
- A list has the expenses of one user (without `user-id`, the caller), newest date first. With an add-on token, a list without `user-id` has everybody's, as [recorded](../spec/evidence/recordings/addon-user-tokens-expenses.json); the user token of a team manager or member gets 403 for it. `dailyTotals` and `weeklyTotals` cover each week that the page touches, from the caller's `weekStart`. Without a category unit price, `quantity` in the list is the total in cents.
- Receipts are PNG or PDF. Clockify checks the declared type and the content, and refuses plain text with code 4015. An empty PNG, JPEG or PDF is accepted, and no file is stored. A download is `application/octet-stream`. Do not compare its bytes with the upload: Clockify writes each file again. In [live-expense-receipts.json](../spec/evidence/recordings/live-expense-receipts.json) a PNG kept its length with other bytes, a PDF of 327 bytes came back with 473 bytes and a PDF without any object came back empty. The twin returns that empty file, and the uploaded bytes for other receipts.
- Unknown results: a write while `lockTimeEntries` or `automaticLock` is set, a write to a locked or submitted expense, another receipt type, and a write for a user without an active role.
- Other recordings: [money-expenses.json](../spec/evidence/recordings/money-expenses.json), [money-expense-lists.json](../spec/evidence/recordings/money-expense-lists.json), [money-roles.json](../spec/evidence/recordings/money-roles.json).

### Invoices

Every invoice amount is in cents. A line `quantity` is in hundredths (1.5 hours are 150), and a percentage is stored in hundredths of a percent. No invoice is sent to anybody.

```js
import assert from "node:assert/strict";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator({ rateLimit: false });
const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false })
    .workspace(local.workspaceId);
const { id: clientId } = await ws.clients.create({ name: "Billing" });
const { id: invoiceId } = await ws.invoices.create({
    clientId, currency: "USD", number: "INV-01",
    issuedDate: "2026-12-16T11:50:00Z", dueDate: "2099-12-23T12:00:00Z",
});
await ws.invoiceItems.create({
    invoiceId, description: "Design", itemType: "Service", quantity: 150, unitPrice: 8000, applyTaxes: "NONE",
});
await ws.invoices.updateStatus({ invoiceId, invoiceStatus: "SENT" });
await ws.invoicePayments.create({ invoiceId, amount: 5000, paymentDate: "2026-12-17T09:00:00Z" });
const invoice = await ws.invoices.get({ invoiceId });
assert.equal(invoice.amount, 12000);
assert.equal(invoice.balance, 7000);
assert.equal(invoice.status, "PARTIALLY_PAID");
```
The recordings show behaviour that an add-on must expect:

- **Update.** A PUT replaces the header: an omitted field such as `subject` or `companyId` is removed. Only the client stays.
- **Status.** A payment moves the invoice to `PARTIALLY_PAID` or `PAID`. A status change removes every payment. A later added line does not change the status, so a `PAID` invoice can have a balance. A `SENT` invoice is `OVERDUE` from the UTC day after its due date. A `VOID` invoice takes no update, payment or import.
- **Payment without an amount.** Clockify answers 500 and stores the payment all the same, with the amount `null`. The invoice does not change.
- **Copies.** A copy takes the number after the newest invoice of the workspace, not after the copied one. Two invoices can have the same number.
- **Lists.** Both lists order by invoice number, as text in any case; this is also the order of column `ID`. The filter reads the two bounds of `issueDate` as wall-clock times, without their offset, and includes both. One bound alone, or a start after the end, filters nothing.
- **Import.** Bounds are wall-clock times in the caller's time zone: `Z` is ignored and the upper bound is exclusive. An empty `ids` list filters nothing.
- **Imported records.** A later change or deletion of an imported entry or expense changes no invoice line or amount. `timeEntries.markInvoiced` with `invoiced: false` takes an entry off its invoice, but the line stays, so a second import adds the time again. An entry that is marked with `invoiced: true` is in no import. A `VOID` invoice releases its time entries and expenses.
- **Taxes.** `visibleZeroFields` decides whether a tax is charged: `taxAmount` and `amount` count the ones that it names, on the lines that have them. A charged tax beside a discount, or with another tax type than `SIMPLE`, answers 501.
- **Settings.** Workspace settings give a new invoice its subject, note, taxes and company. A settings PUT with only `labels` resets the defaults and export fields. A PUT accepts the body of a settings read, which names the total label `totalAmount`; to change that label, send `totalAmountDue`.
- **Export.** A small PDF as `application/octet-stream`, in place of the document, whose content is not recorded.

Seeded invoices can omit fields. The payments of a seeded invoice with a `paid` amount are unknown, so its payment list, new payments and deletions are unknown. A seeded invoice whose `amount` differs from its lines and discount can be read and paid, but takes no header or line write. These are also unknown:

- `companies` or an unknown filter field, `timeViewMode` in a create, the deletion of a payment
  while the invoice has one without an amount
- a value of another JSON type than recorded, such as `1` for a flag
- a percentage such as 8.2, whose hundredths have no exact binary value
- a copy when the newest invoice has no number or a number that ends in more than three digits
- an import that groups or rounds in an unrecorded way, mixes currencies or takes an expense whose category now has another unit price

The recordings are the `money-*.json` files in [the recordings folder](../spec/evidence/recordings), and the [replay test](../testkit/test/money-recordings.test.mjs) compares every reply with them.

### Custom field workflows

Exercise one field at a time on a fresh emulator. The [field tests](../testkit/test/emulator-fields.test.mjs) cover workspace creation, rename, deletion, project reads, overrides and role refusals. A non-owner can read the optional text field of a public project but gets 403 on edit. Clockify ignores `page` and `page-size` in workspace and project field lists, as does the emulator; for pagination tests with small pages use the [seeded mock server](../testkit/README.md).

With the full settings sweep, a create with `required: true` saved the field as **optional**. Enable it with a second request:

```js
import assert from "node:assert/strict";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator();
const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false })
    .workspace(local.workspaceId);
const field = { name: "Purchase order", type: "TXT", required: true, status: "VISIBLE", onlyAdminCanEdit: false };
const created = await ws.customFields.createForWorkspace({ ...field, entityType: "TIMEENTRY" });
assert.equal(created.required, false);
const customFieldId = created.id;
const enabled = await ws.customFields.updateForWorkspace({ customFieldId, ...field });
assert.equal(enabled.required, true);
await assert.rejects(ws.timeEntries.create({
    start: "2026-12-01T08:00:00Z", end: "2026-12-01T08:01:00Z", description: "Estimate",
}), error => error.statusCode === 400);
await ws.customFields.updateForWorkspace({ customFieldId, ...field, required: false });
await ws.customFields.deleteForWorkspace({ customFieldId });
```
- The [entry field controls](../scripts/live/elevation-entry-field.mjs) cover `TXT`, `NUMBER`, `LINK`, `CHECKBOX`, `DROPDOWN_SINGLE` and `DROPDOWN_MULTIPLE`. For a dropdown, send two distinct `allowedValues` at create and keep them at update. An empty checkbox starts with default false, which the requirement clears. A running timer without a required value fails to stop and keeps running.
- [Project-specific text field](../scripts/live/elevation-crud.mjs): create a `TIMEENTRY` field with a name, `type: "TXT"`, `status: "INACTIVE"`, `required: false`. Call `updateForProject` on an active public project with field and project IDs, `status: "VISIBLE"` and a text `defaultValue`. The project list then has the field with its workspace status and an override in `projectDefaultValues`. Removal of the assignment keeps the workspace field; removal of a globally visible field with an override gave 400.
- Extra owner controls need a matching trial settings snapshot. A profile field uses `entityType: "USER"`, a visible optional text field and an explicit `onlyAdminCanEdit`. Workspace reads support the [documented filters](../spec/official/clockify.official.openapi.yaml#L1379) (name, status, one entity type). The emulator abstains on ambiguous name case, multiple fields, edits during a running timer, changes to fields that entries reference and unmeasured entry defaults.
- With [one visible optional USER text field](../testkit/test/emulator-member-profiles.test.mjs), an owner can set a value with PUT and replace it with PATCH. Seed a value with `memberProfiles: [{ id: userId, customFieldId, value }]`, the roster and the field. The measured profile fields are returned. `users.list` omits saved values, a denied edit keeps them and field deletion drops them. Built-in profile changes, repeated values, multiple fields and mixed edits are declined.

### Completed entries

A complete manual POST has a description, a public project, an active unassigned task of it, one active tag and both timestamps. The emulator checks project and task billing flags and tells an omitted `billable` from `false`. In the recorded member workspace with `onlyAdminsCanChangeBillableStatus: true`, an omitted flag on a billable project and task saved a billable entry; the baseline saved a nonbillable one. Other combinations need their own [controls](../testkit/test/emulator-entry-controls.test.mjs).

Extra owner DELETEs apply after that owner read or edited a completed nonbillable entry. Local fetch remembers the confirmed entries of each caller; the target must match the snapshot in the same settings profile. A create or another caller's read does not show the owner's visibility, a successful edit by any caller drops the snapshot and a failed DELETE keeps the entry. With `predictClockifyRequest`, give `entryReceipt: { method: "GET", status: 200, entry }` (or a confirmed PUT or PATCH) with the same entry in `seed.entries`. Prediction and request log cite the recorded DELETE in `source` and the earlier read or edit in `entryReceiptSource`. This applies only to measured owner requests on the trial; the SDK permission rules still apply.

### Force timer

With the [timer comparison](../testkit/test/emulator-force-timer.test.mjs) in the evidence, set `timeTrackingMode: "STOPWATCH_ONLY"` to test Force timer. The measured start had a description, an active public project, an active unassigned task and one active tag. Use the caller's own unlocked, unapproved time.

```js
import assert from "node:assert/strict";
import { createClockifyEmulator, emulatorSettings } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator({
    role: "member",
    settings: { ...emulatorSettings(), timeTrackingMode: "STOPWATCH_ONLY" },
});
const second = Math.floor(local.now() / 1000) * 1000;
const start = instant => local.fetch("/workspaces/" + local.workspaceId + "/time-entries", {
    method: "POST",
    body: JSON.stringify({
        start: new Date(instant).toISOString(),
        description: "Review",
        projectId: local.fixtures.projects.public.id,
        taskId: local.fixtures.tasks.public.id,
        tagIds: [local.state.tags[0].id],
    }),
});
const earlier = await start(second - 65000);
assert.equal(earlier.status, 403);
assert.equal((await earlier.json()).code, 4030);
assert.equal((await start(second)).status, 201);
```
All four roles got these results; under `DEFAULT` both starts succeeded. The experiment fixed two exact UTC seconds on the client clock, not a cutoff: other offsets get 501. `predictClockifyRequest` needs the dispatch instant in `now` (such as `new Date(local.now()).toISOString()`) and never reads the system clock. Builds with only compact 0.11 recordings abstain.

### One-minute time reports

The settings sweep has reports over single one-minute entries, for each role and report setting. The emulator [computes the same replies](#detailed-reports) from its records: seed an entry with `hourlyRate` and `costRate` and request the report. In a weekly report with `HIDE_AMOUNT`, a caller who may not see rates gets a null currency on the day with time and no amount in the groups. With `EARNED`, `COST` or `PROFIT` and zero rates, the total and the child's day keep the minute, and the days of the totals and of the parent group show zero.

### Detailed reports

The twin computes `POST /reports/detailed`, `summary`, `weekly`, `attendance` and the expense report from local records, also for an add-on with `REPORTS_READ`. Time reports read entries through the `timeEntries` visibility delay. The rules come from whole recorded replies over known records (`spec/evidence/recordings/report-surface-*.json` and `live-*.json`). Anything else answers 501 `emulator_unknown`, with the field and the missing fact in the message.

- **Range.** Both bounds are wall-clock times in the request `timeZone`, else the caller's; `Z` is ignored. An entry counts if it starts in the range, bounds included. A running entry is in no time report.
- **Filters.** `users`, `userGroups`, `clients`, `projects`, `tasks`, `tags` take `ids` and `contains`. Also recorded: `billable`, `description`, `withoutDescription`, `archived`, `approvalState`, `invoicingState`, one custom field. An empty list with `DOES_NOT_CONTAIN` excludes nothing; with `CONTAINS` it selects nothing for clients, projects and tasks and changes nothing for people, groups and tags. No filter selects an entry type: breaks and time off count as work.
- **Approvals.** The approval request of the week decides what is approved, not the entry. `approvalState: "UNAPPROVED"` keeps submitted, withdrawn and rejected time. Detailed and expense reports show state, approver and dates.
- **Rows.** Newest start first, or by `sortColumn` and `sortOrder`, with the fields of Clockify's reply. Only the colours that Clockify picks are invented.
- **Amounts.** `amountShown` is `EARNED` (default), `COST`, `PROFIT` or `HIDE_AMOUNT`; `amounts` lists several. Income is hours times the hourly rate of a billable entry, else zero. Cost is hours times the cost rate. A report uses the rates stored in the entry. A call that creates an entry stores the member's rate on the project, else the project's, else the member's in the workspace. A seeded entry needs `hourlyRate` and `costRate`.
- **Totals.** `totals[0]` covers every page, unrounded. Currencies are added separately, never converted. `totalBillableTime` is 0 unless `EARNED` is shown.
- **Pages and rounding.** `Last-Page` is `true` once `page × pageSize` reaches the entry count; a later page is empty. `rounding: true` rounds each duration by the workspace `round` rule (recorded: nearest 10, nearest 15, up 15, down 15 minutes), moves the end and prices the rounded time.
- **Roles.** With `onlyAdminsSeeBillableRates` on, anyone but an owner or admin gets the recorded 403 for a report with amounts and needs `HIDE_AMOUNT`. `onlyAdminsSeeAllTimeEntries` and `onlyAdminsSeePublicProjectsEntries` decide whose entries others see.

### Summary reports

`POST /reports/summary` takes `summaryFilter: { groups }`, not `detailedFilter`: one to three of `PROJECT`, `CLIENT`, `TASK`, `USER`, `USER_GROUP`, `TAG`, `DATE`, `WEEK`, `MONTH`, `TIMEENTRY`. `TASK` and `TIMEENTRY` cannot come first. Groups are in descending name order, or by `sortColumn` `DURATION` or `AMOUNT`.

### Weekly, attendance and expense reports

- `POST /reports/weekly` groups seven days by `USER` or `PROJECT`, with `subgroup: "TIME"`. The range ends from 23:59:00 of the seventh day to 00:00:01 of the next.
- `POST /reports/attendance` has one row per person and day, in the request time zone. Of the filters only `users` and `userGroups` count; Clockify ignores the others. Capacity comes from the member profile, else the workspace, less approved time off and holidays (seed `timeOffRequests`, `holidays`). Owner and admin get every active person, a team manager himself and the people he manages, a member himself. With `overtimeCalculationPeriod: "WEEKLY"` the report needs whole weeks from any weekday and has one row per week with its overtime.
- The expense report (`expenseReport.generateDetailedReportV1`) needs a known user and category and a `total` for each seeded expense. It counts an expense on its day in UTC, whatever `timeZone` says.

### Empty groups and private reports

- Name-only group create, list, rename and removal are modeled. For a known empty group supply `seed.groups` with an empty `userIds`. An assigned user or team manager blocks these controls.
- The [project controls](../testkit/test/emulator-project-controls.test.mjs) start with a new public project of its only active member and an empty group. There `projects.setMembers` with `remove: false`, no user IDs and one group **adds** the group. On a separate fresh project, `projects.updateMemberships` with an empty membership list and one group **replaces** the owner's membership. Both replies put the group ID in the `userId` slot. The workspace roster stays. Use an explicit empty `teamManagers` on a seeded group. Other membership edits are unsupported.
- A project template switch is not the deprecated personal time-entry template. Use `seed: { templates: [] }` only when the personal lists are empty for all callers; `seed.templates` can hold templates, which `decisions: "model"` reads, renames and deletes. A list permission can be known although local fetch has no list. Hiding a member's zero USD rate keeps the owner's copy.
- Time off, holidays, approval requests and member profiles are checked in Clockify's order: body, caller role, record. The [tests](../testkit/test/emulator-people.test.mjs) replay recorded requests, from policy creation to request withdrawal, and compare the whole reply. An undecided request gets 501 with the reason: for example time off over two periods of a balance that expires, a user who does not work Monday to Friday, a caller with two roles. A refusal message with `unknown:` marks a text that the recording lacks. These replies have `X-Clockify-Emulator-Evidence: inferred`: the balances of a person whom a team manager manages, a list of policies that leaves out one for such people only, what a manager whose seeded role has no `entities` gets of a policy with other people, a request that waits for an approval on a policy whose balances expire, a list of requests asked with `null` in a field, and a list with a seeded policy that leaves out a field such as `approve`.
- A team manager needs a seeded role with the managed users (`roles: [{ role: "TEAM_MANAGER", entities: [{ id }] }]`). Remove a group from its policies, holidays and projects before you edit or delete it.
- The approval request list has one item per request: `approvalRequest`, its `entries` and sums; without `status` only pending ones. The holiday list has no pages. Seed a member schedule with `seed.memberProfiles` (`weekStart`, `workCapacity`, `workingDays`). A profile without one of the three has the label `inferred`. Give null for the first two to say that a person has no own value. Seed requests and balances with `seed.timeOffRequests` and `seed.balanceAssignments`.
- A workspace can approve the time by the week, the month or the half month (`settings.approvalSettings.approvalPeriod`), and the expenses by the week. It can also approve both by the month. While the two periods differ, submit with `approvals.submitWithType`, `TIMESHEET` for the time and `EXPENSE` for the expenses: Clockify refuses a person's own request without a type. When you change the period of the time, the twin withdraws the pending requests. Another pair of periods answers 501, and so do expenses that are not approved beside a month.
- The [private report controls](../scripts/live/elevation-calendar.mjs) cover seven-day `SUMMARY` reports grouped by `USER`, with `exportType: "JSON_V1"` and `isPublic: false`; send only `name`, `type`, `isPublic` and `filter`, on the workspace routes (create, list, rename, delete). Recorded create and update replies had null audience lists; the list route had empty arrays and no creator or workspace ID.
- Role, billable rate visibility and report ownership matter. Use the caller's own settings: a manager can receive another `onlyAdminsSeeBillableRates` than the owner. For another user's report, supply `seed.sharedReports` with its creator's `userId`, private status and both empty audience lists. The model never shares a report, gets a public link or contacts a recipient. The [four-role tests](../testkit/test/emulator-sharing.test.mjs) have the request bodies and recorded permissions.

### Answer markers

Each reply has the header `X-Clockify-Emulator`, and `local.requests` records it for recognized operations with a valid caller.

| Marker | Meaning |
|---|---|
| `observed` | A recorded HTTP outcome. With `X-Clockify-Emulator-Evidence: inferred`, part of the body is not recorded. Examples are a list of people with a project manager (its `formatterRoleName` and `entities`), one with a manager whose seeded role has no `entities`, which the list then leaves out, and a member profile whose schedule the seed leaves out. A write of a project's members has the mark when no recording shows what happens to the tasks of a person or group that leaves; a later read of the task has no mark. |
| `synthetic` | No recording has this answer to this request, for example a clock control or the local caller identity. With `X-Clockify-Emulator-Evidence: inferred`, the twin concludes it from recordings of similar requests. An example is the 403 of a member, a team manager or a project manager who changes their own role, status or rate: the recordings have it only for another person. |
| `unknown` | HTTP 501 with code `emulator_unknown`, not the same as a recorded 400 with Clockify code 501. [The package README](../testkit/README.md#emulate-a-workspace) lists the fields of the refusal. |

Of several wrong values, Clockify names one at random, or all of them in no fixed order. The twin gives one of the recorded texts, always the same one, and no marker tells you so. Compare the `code` of such a refusal, not its `message`. In the recordings its status changes only for a member's rate in a project with a malformed ID (400 or 404).

An unsupported request never falls through to a permissive mock or a live transport. A plain `GET /user` returns the caller's ID and any seeded name and email; it uses one request, the roster gives roles separately, other query variants are rejected and the predictor does not take it as evidence.

### Use multiple callers

`asUser` binds another active member of the local roster, with its own SDK transport, request budget and record of confirmed reads. Callers share records, clock, webhook deliveries and request log; `role` and `userId` of a log entry name the caller.

```js
import assert from "node:assert/strict";
import { createClockifyEmulator, emulatorSettings } from "@apet97/clockify115-testkit/emulator";

const owner = createClockifyEmulator();
const member = owner.asUser(owner.fixtures.otherUserId, { settings: emulatorSettings() });
const path = "/workspaces/" + owner.workspaceId + "/time-entries";
const created = await member.fetch(path, {
    method: "POST",
    body: JSON.stringify({
        start: "2026-12-01T08:00:00Z", end: "2026-12-01T08:00:30Z", billable: false, description: "Review",
    }),
});
assert.equal(created.status, 201);
const { id } = await created.json();
const read = await owner.fetch(path + "/" + id);
assert.equal(read.status, 200);
assert.equal((await read.json()).userId, member.userId);
```
- The primary caller starts with a synthetic roster entry for the chosen role. If `seed.users` replaces it, it must name an active user with the matching assignment.
- The recorded owner, and so the default owner, has `WORKSPACE_OWN` and `WORKSPACE_ADMIN`. A seed may write `OWNER` for `WORKSPACE_OWN`, which Clockify never answers. Only one active owner is allowed. An `admin` has only `WORKSPACE_ADMIN`.
- Managers can have `TEAM_MANAGER`, `PROJECT_MANAGER` or both (`role: "team_manager+project_manager"` and two grants). Say in the seed whom a team manager manages: `{ role: "TEAM_MANAGER", entities: [{ id: userId }] }`. Without `entities`, `GET /users/{userId}/managers` names him for everybody, and a request that needs to know it answers 501.
- Members have an explicit empty roles list; a missing list leaves the role unverified. Secondary callers also need a name. The loopback server uses the primary caller.
- With workspace memberships in the roster, the caller needs exactly one active membership here. A conflicting user ID, inactive membership or duplicate binding also invalidates an existing caller. A roster without membership data uses account and role.
- Pass each caller's settings and `scope` to `asUser`; a compact replay needs `recordedSettings: "0.11"` on each binding. A changed assignment invalidates the earlier transport; a rebind of a secondary user with other settings or scope clears its confirmed reads. An invalid caller gets 501 before quota or records change.
- For private projects, use the project's active user memberships and the caller's assignments; flags such as `projectMember` and `managed` on a shared project do not say which caller they mean.

### Clock, quotas and visibility

`local.now()` gives epoch milliseconds, and `await local.advance(ms)` adds a nonnegative integer; wall time and sleeps have no effect. The default [request limits](./api-behavior.md#errors-and-limits) are 30 per hour (Free), 20 per second (Trial through Pro) and 50 per second (Enterprise or add-on token); a quota setting grants no permission.

Each user has one rolling window that a rebind keeps. Modeled replies, refusals and read delays included, use a slot; an unsupported request returns 501 and uses none, also at an exhausted quota. An over-budget modeled request gets a synthetic 429 before it changes state or queues a webhook. Use `rateLimit: false` for a long test, or `rateLimit: { limit: 2, windowMs: 1000 }` to force the limit. Window, charging rules and 429 body are local choices.

Writes are visible at once by default. `visibilityDelayMs: { clients: 1000, tags: 250 }` (also `projects`, `tasks`, `timeEntries`) makes direct and list reads show the old version until the delay ends; a new record that is not yet visible gives a synthetic 400, code 501. The [external migration report](./api-behavior.md#errors-and-limits) describes a miss of up to a second after client creation; its figures are separate from local measurements.

The [agreement report](./emulator-agreement.md) lists each completed timed experiment: creates, missed reads and the range of first successful reads. A successful first GET fits immediate visibility; the interval includes client pacing and network time. Some [interrupted runs](../spec/evidence/live-probe-ledger.json) failed a read right after a create; untimed requests give no duration. The [example](../examples/emulator.mjs) prints the registered timing sources.

| Option | Effect |
|---|---|
| `readAfterWrite: "upper-bound"` | Creates only. Waits to the last possible point of each observed interval, one measured sample per resource in recording order; an inserted miss is synthetic. Explicit delays take precedence. Needs a completed timing run ([recordings](./emulator-agreement.md)). |
| `readAfterWrite: "actor-upper-bound"` | A separate cycle of measured entry delays per writing role (the reader was the owner; the delay applies to the shared read view of every caller). Other resources use the owner series. Needs the four-writer recording. |
| `totalVisibility: "upper-bound"` | Project and task totals, from completed one-minute entry measurements (`emulatorEvidence().totals` lists writes, read rows and samples). Needs one completed measurement. |

`emulatorEvidence().timing` links each capture to its samples and zero-based rows; `parseReadAfterWrite(recording)` checks a completed capture and extracts them. The lower bound is zero if the first GET found the record, else the dispatch of the last missed GET minus the receipt of the POST; the upper bound is the receipt of the first confirmed GET minus that receipt. These give no exact propagation delay or distribution. A minute that never appeared is `unfinished`, with the last check and a lower bound; a zero after deletion of an unseen minute cannot time the deletion, and neither sets a delay. The current recordings time direct reads only, so leave `totalVisibility` unset until a [total measurement](./workspace-evidence.md#task-billing-and-time-totals) is complete; project totals are otherwise computed from entries at once.

### Local webhooks

Register `NEW_TAG` on the workspace webhook route and pass `onWebhook(request)`; it takes a local Request and returns a Response. The registered URL is never called. The [delivery recording](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213051338138.json) confirms this event, its payload and one successful status; the [retry recording](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213050547452.json) has a RETRYING status.

- After you create a tag, `await local.advance(0)` delivers the payload. Each attempt has the local hook token, `Clockify-Webhook-Event-Type`, the [recorded tag action URL](../wrapper/tests/fixtures/webhook-events/new-tag.json) (a header value, never opened) and a fresh `Idempotency-Key`. A missing handler is an unreachable receiver.
- A failed attempt follows the [measured schedule](./api-behavior.md#webhooks) (`MEASURED_RETRY_MS` in `testkit/emulator-webhooks.mjs`: 60 s, 11 minutes, 31 minutes), then repeats the last gap to 24 hours after the first attempt and marks `FAILED`. The 24-hour window is owner-stated, not measured (claim `delivery.redelivery-window`, `REDELIVERY_WINDOW_MS`): Clockify sends nothing after it. How often Clockify redelivers inside it is unknown; the repeated 31-minute gap is the twin's choice.
- `webhookRetryMs: [100, 500]` retries exactly that often; `[]` disables retries. See attempts in `local.events` or the log route, and each event's latest outcome in the status route; a scheduled event's `dueAt` is its virtual run time.
- Only enabled subscriptions with a local token queue deliveries (a redacted seed has none). A webhook in `seed.webhooks` needs `webhookEvent: "NEW_TAG"`, `triggerSourceType: "WORKSPACE_ID"`, `triggerSource: []`, `enabled: true` and an `authToken`. A rename needs `enabled`, `deliveryEnabled` and `planEnabled` true on the saved hook, else it is unmodeled. Deleting a hook cancels its pending deliveries and retries at once; if the handler deletes it during delivery, that attempt is recorded and no retry is scheduled.
- The log route has one row per attempt and the status route one row per event with its latest attempt, [as recorded](../spec/evidence/recordings/webhook-redelivery.json). `webhookEventStatusId` of a log row names the event; `webhookLogId` of an event names its latest log row. `retryCount` counts attempts after the first. A row stays [seven days](./api-behavior.md#webhooks) on the virtual clock; older events stay in `local.events`. `responseBody` is null when nobody answered; recordings have no answer text, so it is omitted otherwise.
- The [log search](../spec/official/clockify.official.openapi.yaml#L30309) takes a JSON object with exclusive UTC `from` and `to`, such as `2026-12-16T12:00:00Z` or `2026-12-16T12:00:00.500Z`; newest first, or oldest if `sortByNewest` is false. `status` is `ALL`, `SUCCEEDED` or `FAILED`; `FAILED` lists each refused attempt, also of an event [still in retry](../spec/evidence/recordings/live-webhooks.json). A search for one of the two returns 501 while an event has a refused and an accepted attempt.
- The [status route](../spec/official/clockify.official.openapi.yaml#L9025) takes one `statuses` value of `SUCCEEDED`, `RETRYING` or `FAILED`, oldest latest attempt first. Both routes take `page` from 1 (0 is also the first) and `size` 1 through 5000. Unsupported filters get 501.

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
Each call clones its data; names and generated IDs repeat across fresh seeds. `now` is an ISO date or timestamp with offset. Give one role by name or in the scenario list; owner, team manager, project manager and member use the [historical matrix](../spec/evidence/role-access-matrix.json), profiles `a` through `i`. The server is that of `scripts/mock-clockify-server.mjs`; `createMockClockifyServer` of the `/server` entry also stays.

| Scenario | Content |
|---|---|
| `dst` | A two-hour Los Angeles spring interval and a one-hour fall interval that starts and ends at 01:30 local; both match the [four-role recording](../spec/evidence/cassettes/elevation/intent-dst-20261213080659368.json), which also has an entry at the second 01:30. IDs and descriptions are synthetic. |
| `approved` | An approved week for the caller's entry (`createClockifyEmulator` approves [the other person's](#roles-targets-and-fixtures)); the matrix has approved-period refusals. |
| `locked` | Entries on both sides of the [recorded cutoff](../spec/evidence/cassettes/elevation/intent-lock-20261213024449612.json). Completed own writes without a task follow [the role probe](../spec/evidence/cassettes/elevation/capabilities-locked-20261213022453367.json). |
| `multiple-currencies` | Synthetic USD and EUR clients, projects and billable hours with separate hourly rates |
| `archived` | Archived clients, tags and a public project; the [public project run](../spec/evidence/cassettes/elevation/capabilities-entities-public-entries-20261213055206598.json) verified visibility again after the archive update. |
| `required-custom-fields` | A visible time entry field with a synthetic example on the caller's entry; `customFieldType` is `TXT` (default), `NUMBER`, `LINK`, `DROPDOWN_SINGLE`, `DROPDOWN_MULTIPLE` or `CHECKBOX`. The [four-role tests](../testkit/test/entry-fields.test.mjs) compare with the [recorded field controls](./capabilities.md#visible-time-entry-fields), on an active public project or none. |

- For a completed entry, give a description and no task. To give a value, use the per-user route with the caller ID and `customFields: [{ customFieldId, sourceType: "WORKSPACE", value }]`. Sample choices are `"Alpha"` (single) and `["Alpha", "Beta"]` (multi); checkboxes take booleans, `false` included; links are never fetched. An entry outside the fixture gets a 404 `not_found`, and `mock.requests.at(-1).derived` is `unmeasured_custom_field`.
- For a recording with the 30-field SDK 0.11 format, bind `(await ws.withSettings(role)).withContext({ recordedSettings: "0.11" })`, also for the earlier archived, locked and required-field fixtures; leave the marker out of live lookups. [Workspace capabilities](./capabilities.md) says how partial responses change decisions.
- Composed scenarios are synthetic and the mock covers part of the catalog: use the SDK capability table for observed outcomes, not a fixture for production permissions. A custom host needs no region hint for capability lookups; an explicit region must agree with a bound regional client.
- Lock controls: `seedWorkspace({ role: "member", scenarios: ["locked"], lockSchedule: "weekly" })`. `workspaceSettings.lockTimeEntries` has the recorded instant. Schedules are `fixed`, `weekly`, `monthly`, `older-than-months`, `older-than-weeks`, `older-than-days` (the last three use six units); cutoffs stay if you change `now`. The [offline example](../examples/lock-schedules.mjs) shows refusals and the exact boundary. These profiles cover a completed own entry with a description on an active public project, without a task or with an active one, starting two minutes before, at or two minutes after the cutoff; any other entry gets a 404 `not_found`, and `mock.requests.at(-1).derived` is `unmeasured_lock_control`. The [tests](../testkit/test/lock-schedules.test.mjs) compare all 144 recorded requests.
- `reportRounding: "nearest-15"` (or `nearest-10`, `up-15`, `down-15`) applies an [observed rounding control](./report-query.md) to summary and detailed requests with `rounding: true`.
- For a weekly report, use a recorded response or the USD fixture in [the report tests](../testkit/test/report-rounding.test.mjs): seed owner, public project and two entries of the [one-hour pair](../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json) or [short pair](../spec/evidence/cassettes/elevation/reports-measures-rounded-20261213091208931.json), set `reportRounding: "nearest-15"` and select that owner and project for seven UTC days, grouping `USER` / `TIME`. Use `rounding: false` for either pair; the short pair also takes `true`. The controls cover 36 combinations of summary, detailed and weekly reports with `HIDE_AMOUNT`, `EARNED`, `COST`, `PROFIT`. A synthetic `not_found` for unmeasured cost or profit inputs is a mock limit. The owner's weekly groups and days carry amounts also with `HIDE_AMOUNT`, apart from the member and manager scenarios.
- Checked IDs of [the domain module](./domain.md) keep their types in seeder and emulator; plain strings work. The testkit has no SDK dependency.

## Record and replay

`createRecorder({ workspaceId, fetch, role, plan })` from `/cassettes`: inject its `fetch` as the client transport. No request is made until you send one. It records JSON on scoped global Clockify and loopback routes; pass a scoped, paced transport for a live capture. Each recorder handles one call at a time. Inspect the redacted JSON before you save `recorder.cassette()`.

- The projection drops headers, replaces IDs with stable synthetic IDs, masks names and descriptions (except test labels) and drops unlisted properties; the last-page flag is kept separately. It also recognizes the nonbillable expense forms of the [fixture tests](../testkit/test/finance-cassettes.test.mjs). Binary downloads keep only the status; the guarded live receipt test verifies the synthetic image in memory and discards it.
- **Dates, amounts and test labels can still be sensitive. Put no private data in fixtures.**
- `createReplay(tape)` loads the JSON. Use the IDs, bodies and query strings of the projected tape; `{ workspaceId }` maps the recorded workspace to a local alias. Requests match in order; a mismatch keeps the expected row, transport failures throw and `assertDone()` finds missed requests. The three original single-operation fixtures also load. There is no fallback transport.

## Reproduce the evidence

- The [round trip](../scripts/live/elevation-testkit.mjs) created, read and removed a test tag and repeated it offline through the SDK; its [recording](../spec/evidence/cassettes/elevation/testkit-roundtrip-20261213031629901.json) has the first workspace read, and the [ledger](../spec/evidence/live-probe-ledger.json) has failed setup attempts too.
- Custom field probe, on the pinned test workspace only:
  1. Run `node scripts/live/elevation-custom-fields.mjs` one time and keep the printed name. Creating the TXT field with `required: true` returned [a non-required field](../spec/evidence/cassettes/elevation/testkit-custom-fields-20261213032141542.json).
  2. In the browser, the required checkbox was disabled while Kiosk was on. If needed, disable Kiosk, require only that test field in Time tracking and run the script with its printed name. The second pass reads the field back, measures omission, removes the fixtures and verifies deletion.
  3. Restore the Kiosk state and register the captures with `node scripts/live/elevation-evidence.mjs --register <pool>`, one pool at a time. Choose the pool before recording: `derive` builds rules, `heldOut` verifies, `timing` is timed, `interrupted` is incomplete, `other` stays sealed.
- The [entry field probes](../scripts/live/elevation-entry-field.mjs) use a separate disposable field and check the update with a fresh list. Each actor starts a new timer; the script confirms the entry before the stop, reads it back and removes only that entry. The stop addresses a user: keep other timer activity paused.
- The [recorded stop tests](../testkit/test/entry-fields.test.mjs) cover all six field types, with and without a public project: all 48 missing required values left the timer running after a 400 with code 501, and all 48 optional controls stopped it. The [offline field example](../examples/entry-fields.mjs) counts warnings and checks that an explicit false value survives a readback.
- `make testkit-check` checks generated fixtures, declarations, tests and the standalone install (empty npm cache, no API key, offline install, both module systems, exact tarball file list).
