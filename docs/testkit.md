# Clockify115 Testkit

Build with `npm run build -w testkit` and run `node examples/testkit.mjs`. The [example](../examples/testkit.mjs) records one request against a loopback server, closes the listener, replays the request, and checks that no rows remain. See the [package README](../testkit/README.md) to install the tarball in a separate project.

## Emulate a workspace

Use `createClockifyEmulator` for tests that change a workspace and inspect it again. Use `seedWorkspace` for the original named scenarios and `createReplay` to replay a specific recording in order. The [agreement report](./emulator-agreement.md) measures the emulator against the [role matrix](../spec/evidence/role-access-matrix.json) and the [registered recordings](../spec/evidence/live-probe-ledger.json). It counts unanswered requests in coverage and separates held-out results from agreement with training data. The [coverage table](./twin-coverage.md) lists all 175 operations: which ones the emulator answers with a recorded reply behind the answer, for which roles, and why the others are missing.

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

Each instance represents an isolated workspace with a primary caller. It defaults to an owner on the measured trial profile, with an API key as the credential type. No key is read. Pass `fetch: local.fetch` to the SDK. For an HTTP-only client, use the URL returned by `await local.listen()` and close it with `await local.close()` in a finally block. The [end-to-end example](../examples/emulator.mjs) uses an injected fetch and the SDK webhook receiver.

`emulatorSettings()` returns a fresh copy of the same unlocked workspace used by default. The 0.12 matcher uses the [registered](../spec/evidence/live-probe-ledger.json) 64-field `capabilities-sweep-full-baseline-20261214001756817.json` snapshot. A checkout with only SDK 0.11 evidence uses its [30-field snapshot](../spec/evidence/cassettes/elevation/capabilities-baseline-20261213022839566.json).

Pass the caller’s own `workspaceSettings` as `settings` to replace the snapshot. The emulator never fills gaps from its defaults. The matcher can ignore a missing setting when recorded comparisons establish that it does not affect permission. The local reply may still need that field. For example, a name-only project create needs a measured default visibility, and a member’s project duration needs the project status visibility switch. If either value is needed and missing, the transport returns a local 501 and leaves the project unchanged.

For a compact SDK 0.11 receipt, pass the format separately. The marker belongs on the emulator options or prediction context. It stays out of the HTTP workspace response.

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

Use the same marker with `predictClockifyResponse` for a compact context. Leave it out for current workspace reads. An unmarked partial response cannot select the legacy projection in SDK 0.12. Expanded settings take precedence even if a marker is present. Built-in lock scenarios select their recorded compact snapshot and expose `local.recordedSettings`. Replacing their settings also replaces this choice of recording format. The offline agreement benchmark checks the earlier owner snapshot’s recorder digest and exact legacy keys before marking a replay. A caller’s own earlier read must also have the compact shape to keep that marker.

Supply separate role controls in `scope` when needed. These include `teamManagerCreation`, `managerBillableEdit`, `managerEntryVisibility` and `managedUser`. The local fixture starts with `kiosk: false`. Never infer a missing manager grant from a role name. The original seed data supplies an active public project and a task on it. The emulator starts with two completed entries without projects and no visible custom fields.

Supply an active local roster record for a time entry on another user's behalf.
A deleted account, inactive membership or a target ID that belongs to another workspace
has no matching control. The emulator leaves the entry list unchanged.

For a team manager writing another person's time or expense, bind the relationship to the target with `scope: { userId: targetId, managedUser: true }`. Use `false` for a confirmed unassigned target. The outer `userId` still identifies the caller. The emulator checks the binding against the requested user or the saved entry or expense. A supplied assignment list must agree and identify active users directly. A different target, a conflicting roster or an ambiguous group assignment leaves the request unknown.

- Set `forceProjects`, `forceTasks`, `forceTags` and `forceDescription` on the settings copy. The [field controls](./capabilities.md) exercised required tasks together with required projects. Use `scenarios: ["required-custom-fields"]` and a `customFieldType` for one visible field. A timer can start with a missing value and fail when stopped. The failed stop leaves the original timer running.
- Use `scenarios: ["locked"], lockSchedule: "weekly"` or another [recorded lock schedule](#select-a-workspace). The emulator applies the workspace cutoff to the original entries, additional `seed.entries` and new writes. An entry that starts at the cutoff is unlocked. Advancing the local clock never recalculates a historical cutoff.
- With `scenarios: ["approved"]`, read `local.fixtures.entries.other.id`. All four roles could read the [approved, billable project task entry](../spec/evidence/cassettes/elevation/capabilities-approved-entry-20261213052620101.json). An unchanged PUT was refused. A changed description falls outside that control, and so does a DELETE: both return the local unknown result. In an unrecorded live run on 2026-12-18, the member's PUT and DELETE of their own entries in an approved period and the owner's PUT of them answered 403 with code 4005 and "Can't edit approved time entry.", 2 of 2 times each.
- For a decision without changing state, call `predictClockifyResponse(action, context)` with the SDK’s [capability context](./capabilities.md). For a wire request, use `predictClockifyRequest({ method, path, query, body }, { role, settings, workspaceId, userId, seed, scope })`. The path contains actual fixture IDs. The predictor derives facts from the input and known local records. Supply the original profile and case for a historical permission lookup, separately from current workspace settings.

The predictors return `status`, `http`, `code` and a source when available. They preserve the bundled SDK's match details and recovery advice. A null HTTP status means the model lacks an observed HTTP answer. Even a documented plan restriction does not establish a particular server status. `emulatorEvidence().sources` lists recording paths and SHA-256 digests. The packaged model needs no repository checkout, live connection or external SDK installation.

The HTTP transport models resource creation, reading, editing and deletion for measured clients, tags, projects and tasks. It also supports selected completed entry, timer, batch, workspace, user, approval-related entry, list and webhook requests. Clients, tags, user groups and custom fields answer each request as the [directory recordings](../spec/evidence/recordings/directory-clients.json) show, for the owner, admin, team manager and member: the refusals, the list parameters and the records that a delete changes. No one is a project manager in that workspace, so a project manager gets only the answers that another workspace shows. The emulator returns a local 501 where a hidden permission of a team manager decides (`scope.teamManagerCreation`), and for a body value of a JSON type that no recorded write has. Generated IDs, fixture data and simulated response bodies are local. A supported permission alone cannot supply an unmeasured response body or transition.

Project creation distinguishes explicit `isPublic: true`, explicit `false` and a name alone. A name-only create requires a receipt for the same `isProjectPublicByDefault` setting. The emulator uses the visibility returned in that receipt. The creator receives an active project membership. Only the owner's public project setups measured an explicit `billable` flag.

The [public project controls](../spec/evidence/cassettes/elevation/capabilities-sweep-default-billability-off-core-20261214090310707.json)
also varied `defaultBillableProjects`. With `billable` omitted, a public POST inherited the
default for each of the four roles. The emulator needs that setting and a matching request
variant to construct the project. In the recorded archive PUTs, omitting `billable` returned
false even on a previously billable project.

The project probes created tasks separately and left them unassigned. A project request with nested tasks, a task assigned to a user or group, or a write linked to an assigned task gets the local unknown response. Clearing an assignment or removing the link also depends on the previous state.

Project durations sum completed entries in the local state, including zero after the last deletion. Supply the complete entry set in `seed.entries` when checking a project total. Where the member project status controls are available, `onlyAdminsSeeProjectStatus: true` hides the duration on member project reads, project creates and individual task reads and writes. The measured task list was empty, so a populated list in that case gets an unknown result.

Weekly report admission uses the measured seven-day range with an inclusive end to the millisecond. A one-day weekly request can fail despite identical role and project facts. Use the request predictor to check the range as well as access.

Use whole UTC seconds for entry starts, manual ends and replacement intervals.
Both `Z` and `.000Z` forms are accepted. A [recorded timer stop](../spec/evidence/cassettes/elevation/intent-normal-20261213024322531.json)
saved a fractional end at the beginning of that second. The emulator applies this conversion
only to a stop that still yields a positive duration. Impossible dates and intervals that
would collapse to zero seconds return the local unknown result. The [Compact stop
controls](./capabilities.md#timer-duration) are outside the measured exact writes.

The catalog's `timeEntries.startTimer` is a [bulk PUT](../scripts/live/elevation-time.mjs). Its measured input edits one completed entry and omits tags. Use `timeEntries.create` without an end to start a running timer. The [paired operations](../scripts/live/elevation-batch.mjs) require two distinct, confirmed entries for the same person. The invoice PATCH receipts confirm acceptance or refusal. Follow-up reads did not expose an invoiced flag, so the emulator leaves that field absent.

The owner, and an admin by the owner's rule, reads a running entry with a null `end` and `duration`, as recorded. Other roles get the local unknown result for a running entry. An add-on installation token that reads an ID that never existed gets 400 with code 501, as the [scope recording](../spec/evidence/recordings/addon-scopes.json) shows. No capture reads a deleted entry or reads a missing ID with an API key, so both return the local unknown result. In an unrecorded check on 2026-12-18, a missing time-entry ID and a deleted project both answered 400 with code 501 and "doesn't belong to Workspace", as the [API behavior guide](./api-behavior.md#errors-and-limits) describes.

In the default workspace, a create without a description is modeled only on the public project. With no project or on
a private project it returns the local unknown result. Such an entry keeps `description: null` in local reads. Clockify
returns `null` in the
[create response](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-duplicates-20261214003724148.json#L32)
and a string in a [later read](../spec/evidence/cassettes/elevation/capabilities-sweep-reference-duplicates-20261214003724148.json#L50).
In an unrecorded check on 2026-12-18, two entries created without a description on a private project answered 201
with `description: null`, and every later read returned `""`.

With an add-on installation token, a read of an ID that never existed gets 400 with code 501 wherever the
[scope recording](../spec/evidence/recordings/addon-scopes.json) shows that answer: one client, tag, project, task,
invoice, expense or time entry, a missing project's task list, custom fields or scheduling totals, and a missing
invoice's export or payments. A task read needs both IDs missing, as recorded. A missing scope still answers 401 first.
The recording keeps no message. For an invoice or an expense the emulator sends the message that an API key gets. For
the others it sends "Record doesn't belong to Workspace", as the
[API behavior guide](./api-behavior.md#errors-and-limits) describes for a wrong ID. Only a deleted expense or invoice has
a recorded read.

These requests also return the local unknown result:

- A read of a task, or of the task list, of a project that does not exist, with the API key of a team manager, a project
  manager or a member.
- The task list of a private project for a team manager, project manager or member who joined it. A member who did
  not join the `hidden` fixture project gets the recorded 403.
- A request with a user token whose person has lost the role that the token was signed for, the exchange included, and
  every request with a user token after the roster gives the emulator's own user another role. Also every request but
  `GET /user` with the user token of the add-on's own user.
- The exchange with an add-on token and an API key together, or for an ID of 24 characters that is not lower-case
  hexadecimal.
- A request with a user token when the manifest lacks the scope of the operation. The message names the scope. The
  installation token gets the recorded 401.
- An operation that Clockify closes to add-ons, with a user token. Only `webhooks.list` was recorded, for an owner, an
  admin and a member.

### Filter local lists

The [list tests](../testkit/test/emulator-list.test.mjs) exercise the emulator through
`fetch`. Filters run before pagination. Seed the values the query will read.

- For [users](../spec/official/clockify.official.openapi.yaml#L8103), `account-statuses`
  selects an account state. The default includes active users, pending email verification
  and unregistered accounts. A workspace `status` such as `ACTIVE` reads each user's
  membership. The two default users, and a user that `asRole` adds, each hold one
  active membership, so `GET /users?status=ACTIVE` answers on the default seed. A
  user that you seed needs one `memberships` item with `membershipType: "WORKSPACE"`,
  `targetId` equal to the workspace ID and its `membershipStatus`; without it the
  filter answers 501 and names what the seed lacks. An active account can have
  an inactive membership. Request `memberships: "WORKSPACE"` to see it in the result.
  Request `"include-roles": true` to include roles.
- For [entries](../spec/official/clockify.official.openapi.yaml#L7735), combine a single
  project, task and tag ID with a description or a requirement for a linked project
  or task. A `tags` parameter sent more than once lists the entries that have every
  tag. Write a time bound as `2024-03-04T08:00:00Z` or with an offset such as `+02:00`;
  another form, such as `+0200` or a date alone, gets Clockify's 400. Clockify reads bounds
  as wall-clock time in the caller's [time zone](./api-behavior.md#dates-and-time-zones),
  and the emulator does the same. When the caller's zone is unknown and an entry starts
  within 14 hours of a bound, the emulator answers 501. `get-week-before` lists the
  168 hours before its instant and replaces the other filters and the page number.
  `hydrated=true` returns the project, task, tags and user as records; a caller who
  is no administrator sees less of them in another user's entry. A project manager gets
  the 501, because no recording shows such an entry to that role. Of two entries with the
  same start, the one created later comes first, and with `hydrated=true` it comes last. Clockify
  gives two entries that were created within the same second in either order, so a test must not
  rely on their order.
- Other supported filters include task activity, project visibility, template status,
  billable projects, archived records, a single excluded tag ID and time-off policy status.

A query requiring absent data, an ambiguous case comparison, repeated scalar
parameters or an unmodeled sort returns an unknown response.
An unknown local response uses HTTP 501 and does not consume the simulated request budget.
A `page-size` works up to the largest one that Clockify accepted for the list: 5000 for time entries, projects, tasks,
clients, tags, users and groups, and 200 for time-off policies. Above that, these lists get
Clockify's 400. A list without a recorded maximum answers up to 200 ([list rules](./api-behavior.md#lists)).
For example, a successful basic project GET does not establish the hydrated response.
The emulator declines unsupported detail query options. It also leaves linked records
intact when it cannot model the effects of deleting a parent, such as a task with saved time.
For more than ten running timers, pass an explicit page size. The [schema and
description](../spec/corrected/clockify.corrected.openapi.yaml#L9540) disagree on the default.

### Unpublished assignments

The [assignment probe](../scripts/live/elevation-assignment.mjs) measured a self-assigned draft on an active public project without a client. Create the project first. For `scheduling.createRecurring`, use the following input with the SDK.

```js
const draft = {
    userId: local.userId, projectId: project.id, note: project.name, hoursPerDay: 1,
    start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z",
    recurringAssignment: { repeat: false, weeks: 1 },
};
```

On the owner profile a new draft inherits the project's billable flag. Use `seriesUpdateOption: "THIS_ONE"` to update it to two hours, copy it, or delete it. The [workflow test](../testkit/test/emulator-assignments.test.mjs) also shows the first-page window scan and a request to keep repetition off. The emulator only returns the recorded projection. The list omits the masked client ID. It never publishes or notifies anyone. Other dates, repeating schedules and writes for other users are untested.

### Expense categories

The emulator creates, renames, prices, archives, restores and deletes categories as the [recorded requests](../spec/evidence/recordings/money-expenses.json) show. An update sets every field: a field that the body leaves out goes back to its default. An archived category takes no update and no new expense, and only an archived category can be deleted, also when an expense still uses it. `priceInCents` is in cents, and a price needs a `unit`.

Use `seed.expenseCategories` to add records with an ID, name and explicit archive flag. Lists return `{ count, categories }`. The `name` filter matches inside a name in any letter case, and a list without `archived` holds both kinds.

### Expenses

Use the SDK or send `FormData` through `local.fetch` or the loopback server. The request and the answer use different units. `amount` in the request is in whole currency units, and `total` in the answer is in cents, rounded half up. When the category has a unit price, `amount` counts units, and `total` is that count times `priceInCents`.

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

On the default profile the owner can create an expense for a member. That member can read and delete it, but receives 403 when creating or editing it. See the [shared workspace tests](../testkit/test/emulator-expenses.test.mjs) for the difference between the caller and the user on the expense.

An update changes only the fields that `changeFields` names, but `userId`, `amount`, `date` and `categoryId` must be in every body. `PROJECT` needs a project, so an update cannot remove the project of an expense. A read of a deleted or unknown expense answers 400.

A list holds the expenses of one user, the caller without `user-id`, with the newest date first. With an add-on token, a list without `user-id` holds everybody's, as [recorded](../spec/evidence/recordings/addon-user-tokens-expenses.json); the user token of a team manager or a member gets 403 for it. Its `dailyTotals` and `weeklyTotals` cover each week that the page touches, from the caller's `weekStart`. In the list, `quantity` is the total in cents when the category has no unit price.

Receipts can be PNG or PDF files. Clockify checks the declared type and the content, and refuses plain text with code 4015. A download has the type `application/octet-stream`. Do not compare its bytes with the upload in a test: Clockify writes each file again. In [live-expense-receipts.json](../spec/evidence/recordings/live-expense-receipts.json) a PNG kept its length and got other bytes, a PDF of 327 bytes came back with 473, and a PDF without any object came back empty. The twin gives that empty file too, and for every other receipt the uploaded bytes. The other recordings are [money-expenses.json](../spec/evidence/recordings/money-expenses.json), [money-expense-lists.json](../spec/evidence/recordings/money-expense-lists.json) and [money-roles.json](../spec/evidence/recordings/money-roles.json).

These requests return the local unknown result: a write while `lockTimeEntries` or `automaticLock` is set, a write to an expense that is locked or submitted, a receipt of another type, and a write for a user without an active role.

### Invoices

Every amount of an invoice is in cents. The `quantity` of a line is in hundredths, so 1.5 hours are 150. A percentage is stored in hundredths of a percent. No invoice is sent to anybody.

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

The recordings show some behavior that an add-on must expect:

- **Update.** A PUT replaces the header. A field that the body leaves out, such as `subject` or `companyId`, is removed. Only the client stays.
- **Status.** A payment moves the invoice to `PARTIALLY_PAID` or `PAID`. A status change removes every payment. A line that is added later does not change the status, so a `PAID` invoice can have a balance. A `SENT` invoice is `OVERDUE` from the UTC day after its due date. A `VOID` invoice takes no update, payment or import.
- **Copies.** A copy takes the next number after the newest invoice of the workspace, not after the invoice that it copies. Two invoices can have the same number.
- **Lists.** Both lists order by the number of the invoice, as text and in any letter case. That is also the order of the column `ID`.
- **Import.** The bounds are wall-clock times in the caller's time zone. The `Z` is ignored and the upper bound is exclusive. An empty `ids` list filters nothing.
- **Imported records.** A later change or deletion of an imported time entry or expense changes no line and no amount of the invoice. `timeEntries.markInvoiced` with `invoiced: false` takes an entry off its invoice, but the line stays, so a second import adds the same time again. An invoice that becomes `VOID` lets go of its time entries.
- **Taxes.** The answer keeps the percentages, but every tax amount is 0.
- **Settings.** The settings of the workspace give a new invoice its subject, note, taxes and company. A settings PUT with only `labels` puts the defaults and the export fields back to their first values. A PUT accepts the body of a settings read, which names the total label `totalAmount`. To change that label, send it as `totalAmountDue`.

An export answers a small PDF as `application/octet-stream`. It stands in for the document, whose content is not recorded.

Seeded invoices can leave fields out. The payments of a seeded invoice that has a `paid` amount are unknown, so its payment list, new payments and payment deletions return the local unknown result. A seeded invoice whose `amount` is not what its lines and discount give can be read and paid, but its header and lines take no write. These requests also return the local unknown result:

- `companies` or an unknown field in a filter, `timeViewMode` in a create, a payment without an amount, and a date without seconds
- a value of another JSON type than the recordings have, for example `"false"` for a flag
- a percentage such as 8.2, whose hundredths have no exact binary value
- a copy when the newest invoice has no number, or a number that ends in more than three digits
- `invoiced: false` for one of several time entries of an invoice, and the status `VOID` for an invoice with an imported expense
- an import that groups or rounds in a way that no recording shows, that mixes currencies, or that takes an expense whose category has another unit price now

The recordings are the `money-*.json` files in [the recordings folder](../spec/evidence/recordings), and the [replay test](../testkit/test/money-recordings.test.mjs) compares every answer with them.

### Custom field workflows

Use a fresh emulator to exercise one field at a time. The [field tests](../testkit/test/emulator-fields.test.mjs) cover workspace creation, renaming, deletion, project reads, overrides and role refusals. A non-owner can read a public project's optional text field yet receive HTTP 403 when editing it.

Clockify ignores `page` and `page-size` in workspace and project field lists, and the emulator does the same. Use the
[seeded mock server](../testkit/README.md) for a pagination test with smaller pages.

With the full settings sweep, creating a field with `required: true` saved it as **optional**. Enable it with a second request. This example uses the SDK and an entirely local transport.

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

The [entry field controls](../scripts/live/elevation-entry-field.mjs) cover `TXT`, `NUMBER`, `LINK`, `CHECKBOX`, `DROPDOWN_SINGLE` and `DROPDOWN_MULTIPLE`. For dropdowns send two distinct choices in `allowedValues` on creation and keep them unchanged on update. An empty checkbox initially has a false default. Enabling the requirement clears that default. A running timer with no required value can start and fail to stop. The failed stop leaves it running.

For a [project-specific text field](../scripts/live/elevation-crud.mjs), create a `TIMEENTRY` field with `type: "TXT"`, `status: "INACTIVE"`, `required: false` and a name. Call `updateForProject` on an active public project with the field and project IDs, `status: "VISIBLE"` and a text `defaultValue`. Its project list then includes the field with the original workspace status and a project override in `projectDefaultValues`. Removing this assignment leaves the workspace field intact. Attempting the same removal for a globally visible field with an override gave HTTP 400.

The extra owner controls require a matching trial settings snapshot. A profile field uses `entityType: "USER"`, a visible optional text field and an explicit `onlyAdminCanEdit` flag. Workspace reads support the [documented filters](../spec/official/clockify.official.openapi.yaml#L1379) for name, status and a single entity type. The emulator abstains on ambiguous name casing, multiple fields, edits during a running timer, changes to fields already referenced by entries and unmeasured defaults on time entries.

With [one visible, optional USER text field](../testkit/test/emulator-member-profiles.test.mjs), owners can initialize a value with PUT and replace it with PATCH. Seed an existing value with `memberProfiles: [{ id: userId, customFieldId, value }]` alongside the roster and field definition. The emulator returns the measured profile fields. It keeps saved values out of `users.list`, leaves them intact after a denied edit and discards them when the field is deleted. It abstains on changes to built-in profile attributes, repeated values, multiple fields or mixed edits.

### Completed entries

A complete manual POST uses a description, a public project, an active unassigned task on that project, one active tag and both timestamps. The emulator checks the project and task billing flags and distinguishes an omitted `billable` from explicit `false`. In the recorded member workspace with `onlyAdminsCanChangeBillableStatus: true`, omitting the flag on a billable project and task saved a billable entry. The baseline saved a nonbillable entry. Other combinations need their own [recorded controls](../testkit/test/emulator-entry-controls.test.mjs).

The expanded evidence covers additional owner DELETEs after that owner successfully reads or edits a completed, nonbillable entry. Local fetch remembers each caller's confirmed entries separately. The target must still match the snapshot in the same settings profile. A create or another caller's read cannot establish visibility for the owner. A successful edit by any caller invalidates the previous snapshot. A failed DELETE leaves the entry intact.

When using `predictClockifyRequest` directly, supply `entryReceipt: { method: "GET", status: 200, entry }` alongside the same entry in `seed.entries`. A confirmed PUT or PATCH can supply the corresponding receipt. The prediction and request log cite the recorded DELETE in `source` and its earlier read or edit in `entryReceiptSource`. This extra control applies only to measured owner requests on the trial. The ordinary SDK permission rules still apply independently.

### Force timer

With the [timer comparison](../testkit/test/emulator-force-timer.test.mjs) in the bundled evidence, use `timeTrackingMode: "STOPWATCH_ONLY"` to exercise Force timer. The measured start included a description, an active public project, an active unassigned task on that project and one active tag. Use the caller's own unlocked, unapproved time.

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

All four roles received those results. Under `DEFAULT`, both starts succeeded. The experiment established two exact UTC seconds on the client's clock. It did not measure a cutoff. Other offsets under Force timer get the local 501. The pure `predictClockifyRequest` function needs the dispatch instant in `now`, for example `new Date(local.now()).toISOString()`. It never consults the system clock. Builds with only compact 0.11 recordings abstain on Force timer requests.

### One-minute time reports

The settings sweep in the bundled evidence holds reports over single one-minute entries, for each role and report setting. The emulator [computes the same replies](../testkit/README.md#detailed-reports) from its records, so a test needs no special fixture: seed an entry with `hourlyRate` and `costRate`, and ask for the report.

In a weekly report with `HIDE_AMOUNT`, a caller who may not see rates gets a null currency on the day with time and no amount in the groups. With `EARNED`, `COST` or `PROFIT` and rates of zero, the total and the child's day keep the minute, while the days of the totals and of the parent group show zero.

### Empty groups and private reports

The emulator models name-only group creation, listing, renaming and removal. Supply an empty `userIds` array in `seed.groups` for a known empty group. An assigned user or a team manager blocks the measured empty-group controls.

The [project controls](../testkit/test/emulator-project-controls.test.mjs) start with a new public project owned by its only active member and an empty group. On this fixture, `projects.setMembers` with `remove: false`, no user IDs and one group **adds** the group. On a separate fresh project, `projects.updateMemberships` with an empty membership list and one group **replaces** the owner’s project membership. Both replies put the group ID in the `userId` slot. These operations leave the workspace roster intact. Use an explicit empty `teamManagers` array on a seeded group. Other membership edits remain unsupported.

A project template switch is separate from the deprecated personal time-entry templates. Use `seed: { templates: [] }` only when the personal lists are empty for all callers. `seed.templates` can also hold templates. With `decisions: "model"` the emulator reads, renames and deletes them. A list permission can be known even if the local fetch has no modeled list to return. The project read tests also check that hiding a member’s zero USD rate leaves the owner’s copy intact.

The twin answers time off, holidays, approval requests and member profiles in the order in which Clockify checks them: the body, the caller's role, then the record. The [tests](../testkit/test/emulator-people.test.mjs) replay recorded requests, from the creation of a policy to the withdrawal of a request, and compare the whole reply. A request that no recording decides gets HTTP 501 with the reason. Examples are a request for more than one day, a request for half a day, a request past the balance of a policy that does not allow a negative balance, a request of a user who does not work from Monday to Friday, an approval week of a user outside UTC, and a caller with two roles. A refusal message that starts with `unknown:` marks a text that the recording does not keep. A team manager needs a seeded role that lists the managed users (`roles: [{ role: "TEAM_MANAGER", entities: [{ id }] }]`). Remove a group from its policies, holidays and projects before you edit or delete it.

The list of approval requests has one item for each request: `approvalRequest`, its `entries` and their sums. Without `status` it has only the pending requests. The list of holidays has no pages. Seed the schedule of a member with `seed.memberProfiles` (`weekStart`, `workCapacity`, `workingDays`), and existing requests and balances with `seed.timeOffRequests` and `seed.balanceAssignments`.

The [private report controls](../scripts/live/elevation-calendar.mjs) cover seven-day `SUMMARY` reports grouped by `USER`, with `exportType: "JSON_V1"` and `isPublic: false`. Send only `name`, `type`, `isPublic` and `filter`. Use the workspace routes to create, list, rename or delete these reports. The recorded create and update replies used null for both audience lists. The list route used empty arrays and omitted the creator and workspace IDs.

The caller’s role, billable rate visibility and whether they own the report matter. Use the caller’s own workspace settings because a manager may receive a different value for `onlyAdminsSeeBillableRates` than the owner. For tests against another user’s report, supply `seed.sharedReports` with its creator’s `userId`, private status and both empty audience lists. The model never shares a report, retrieves a public link or contacts a recipient. See the [four-role tests](../testkit/test/emulator-sharing.test.mjs) for complete request bodies and the recorded permissions available in this version.

Read the `X-Clockify-Emulator` response header. Recognized operations with a valid caller also record the marker in `local.requests`. An `observed` result uses a recorded HTTP outcome. When it also has `X-Clockify-Emulator-Evidence: inferred`, the status is recorded and a part of the body is not. Examples are a list of people with a project manager (the `formatterRoleName` and the `entities` of that role), and one with a manager whose seeded role has no `entities`, which the list then leaves out. A `synthetic` result comes from a clock control or the local caller identity. An `unknown` result is a local HTTP 501 with code `emulator_unknown`. Its body names the `operation`, the `parameter` that decided the refusal (such as `query.status`, `body.memberships`, `path.projectId`, `settings.timeTrackingMode`, `seed.users` or `role`), the `reason`, and `closest` when the emulator knows what it answers instead. The `message` repeats them, and the `X-Clockify-Emulator-Operation` header holds the operation. Each refusal is in `local.requests` with the same fields as `refusal`. The [package README](../testkit/README.md#emulate-a-workspace) shows the body. In particular, the unknown marker differs from a recorded HTTP 400 with numeric Clockify code 501. Unsupported requests never fall through to a permissive mock or live transport.

A plain `GET /user` returns the bound local caller’s ID and any seeded name and email.
This synthetic reply consumes one request. The workspace roster supplies roles separately.
The emulator rejects other query variants. The predictor does not use the local identity
as a recorded response or as evidence of a permission.

### Use multiple callers

Use `asUser` to bind another active member of the local roster. Each caller has a
separate SDK transport, request budget and record of confirmed entry reads. They share
workspace records, the clock, webhook deliveries and the request log. Read the `role`
and `userId` fields of a log entry to identify the caller.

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

The primary caller starts with a synthetic roster entry for the selected role.
If you replace that entry through `seed.users`, it must identify an active user with
the matching assignment. The recorded owner has both `WORKSPACE_OWN` and
`WORKSPACE_ADMIN`, and so has the default owner. A seed may write `OWNER` for
`WORKSPACE_OWN`, but Clockify never answers that code. Only
one active owner is allowed. An `admin` has only `WORKSPACE_ADMIN`. Managers can
hold `TEAM_MANAGER`, `PROJECT_MANAGER` or both. Use `role: "team_manager+project_manager"`
for the combined caller and two separate grants in the roster. Say in the seed whom a
team manager manages: `{ role: "TEAM_MANAGER", entities: [{ id: userId }] }`. Without
`entities`, `GET /users/{userId}/managers` names him for everybody, and a request that
needs to know it answers 501. Members have an explicit empty roles list. A missing
list leaves the role unverified. Secondary callers also need a name. The loopback
server always uses the primary caller.

When a roster includes workspace memberships, the caller must have exactly one
active membership in this workspace. A conflicting user ID, an inactive membership
or duplicate bindings invalidate an existing caller too. A roster without workspace
membership data still uses the caller's account and role.

Pass each caller's own settings and any required `scope` to `asUser`. A compact
replay needs its own `recordedSettings: "0.11"` on each binding. A changed assignment
invalidates the previous transport. Rebinding a secondary user with different
settings or scope also clears their confirmed reads. An invalid caller gets the
local 501 before the emulator charges quota or changes records. For private projects,
use the project's active user memberships and the caller's project assignments.
Flags such as `projectMember` and `managed` on a shared project cannot identify
which caller they describe.

### Clock, quotas and visibility

Call `local.now()` for epoch milliseconds and `await local.advance(ms)` to advance by a nonnegative integer. Wall time and real sleeps have no effect. The default [request counts](./api-behavior.md#errors-and-limits) are 30 per hour for Free, 20 per second for Trial through Pro and 50 per second for Enterprise or an add-on token. A quota setting grants no permissions.

Each local user has one rolling window. Rebinding a user preserves the budget. Modeled replies, including permission refusals and read delays, consume a slot. An unsupported request always returns the local 501 and consumes no slot, even when the quota is exhausted. An over-budget modeled request returns a synthetic 429 before it can change state or queue a webhook. Set `rateLimit: false` for a long functional test, or pass `rateLimit: { limit: 2, windowMs: 1000 }` to force the boundary. The window, charging rules and 429 body are local simulation choices.

Writes normally become visible immediately. Set `visibilityDelayMs: { clients: 1000, tags: 250 }` for a deterministic stress test. Independent overrides also work on `projects`, `tasks` and `timeEntries`. With an override, direct and list reads see the previous version through a create, change or delete until the configured delay expires. A newly created record that has not appeared yet returns a synthetic 400 with code 501. The [external migration report](./api-behavior.md#errors-and-limits) describes a transient miss up to a second after client creation. Its figures are separate from the local measurements.

The [agreement report](./emulator-agreement.md) lists every completed timed experiment available to this build. For each resource it reports the number of creates, missed reads and the range of first successful read times. A successful first GET is consistent with immediate visibility. The interval from the POST receipt to the GET receipt includes client pacing and network time.

Some [interrupted runs](../spec/evidence/live-probe-ledger.json) had an immediate failed read after a successful create. Those untimed requests provide no duration estimate. The [example](../examples/emulator.mjs) prints the registered timing sources for the installed model.

For a package with [stamped visibility recordings](./emulator-agreement.md), set `readAfterWrite: "upper-bound"` to test waiting until the last possible point in each observed interval. Each resource cycles through its own measured create samples in recording order. A miss the emulator inserts before that point is synthetic. The mode affects creates only. Explicit per-resource delays take precedence. The option fails when the package has no completed timing run.

`readAfterWrite: "actor-upper-bound"` uses a separate cycle of measured entry delays
for each writing role. The reader in those recordings was the owner. The simulator
applies that delay to its shared read view for every caller. Other resource types use
the owner series. This option needs a build with the four-writer recording.

`emulatorEvidence().timing` links each capture to its samples and zero-based row numbers. `parseReadAfterWrite(recording)` checks a completed capture and extracts the same intervals. The lower bound is zero if the first GET found the new record. Otherwise it is the dispatch time of the last missed GET minus the receipt time of the POST. The upper bound is the receipt time of the first confirmed GET minus the receipt time of the POST. The observations cannot identify an exact server propagation delay or a probability distribution.

Project and task totals have a separate clock. `totalVisibility: "upper-bound"`
uses completed measurements for one-minute entries. `emulatorEvidence().totals`
lists the writes, read rows and samples used. If a minute never appeared during
the measurement, `unfinished` records the last check and a lower bound. A zero
after deleting an unseen minute cannot time the deletion. Neither read is used
to set a delay. The option requires at least one completed measurement.
The current recordings time direct reads only. Leave `totalVisibility`
unset until you have a completed [total measurement](./workspace-evidence.md#task-billing-and-time-totals).
The emulator otherwise calculates project totals from saved entries immediately.

### Local webhooks

Register `NEW_TAG` with the workspace webhook route and pass `onWebhook(request)` to the emulator. The handler receives a local Request and returns a Response. The registered URL remains inert. The [delivery recording](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213051338138.json) confirms this event, its payload and one successful status. The [retry recording](../spec/evidence/cassettes/elevation/sync-postgres-delivery-20261213050547452.json) includes a RETRYING status.

After creating a tag, call `await local.advance(0)` to deliver its original payload. Each attempt carries the local hook token, `Clockify-Webhook-Event-Type`, the [recorded tag action URL](../wrapper/tests/fixtures/webhook-events/new-tag.json) and a fresh `Idempotency-Key`. The action URL is a header value. The emulator never opens it. A missing handler behaves like an unreachable receiver. By default a failed attempt follows the [measured schedule](./api-behavior.md#webhooks) (`MEASURED_RETRY_MS` in `testkit/emulator-webhooks.mjs`: 60 s, 11 minutes, then 31 minutes), then repeats the last gap until 24 hours after the first attempt and marks the event `FAILED`. The 24-hour window is owner-stated, not measured (claim `delivery.redelivery-window`, `REDELIVERY_WINDOW_MS`): Clockify sends nothing after it. How often Clockify redelivers inside the window is unknown, so the repeated 31-minute gap is the twin's choice, not a Clockify fact. Configure a sequence such as `webhookRetryMs: [100, 500]` to retry exactly that often, or use an empty array to disable retries. Inspect `local.events` or the log route for each attempt and the status route for the latest outcome of an event. While an attempt is scheduled, its event's `dueAt` holds the virtual time it runs at, so a test can advance to the next redelivery.

Only enabled workspace subscriptions with a local token can queue deliveries.
A rename requires `enabled`, `deliveryEnabled` and `planEnabled` to be true on the saved hook.
An omitted or disabled switch leaves the rename unmodeled. A redacted seed cannot supply that token. Deleting a hook cancels pending deliveries and retries immediately. If the handler deletes the hook during delivery, the emulator records that attempt and schedules no retry.

The log route has one row for each attempt and the status route one row for each event with its latest attempt, both [as recorded](../spec/evidence/recordings/webhook-redelivery.json). `webhookEventStatusId` of a log row names the event, and `webhookLogId` of an event names its latest log row. `retryCount` counts the attempts after the first. A row stays for [seven days](./api-behavior.md#webhooks) after its attempt on the virtual clock. Older events remain in `local.events` for inspection. `responseBody` is null when nobody answered. The recordings hold no text of an answer, so the twin leaves the field out when somebody did.

The [log search](../spec/official/clockify.official.openapi.yaml#L30309) accepts a JSON object. Use `from` and `to` for exclusive UTC bounds such as `2026-12-16T12:00:00Z` or `2026-12-16T12:00:00.500Z`. Results start with the newest attempt, or with the oldest if `sortByNewest` is false. The `status` field accepts `ALL`, `SUCCEEDED` or `FAILED`. `FAILED` lists each refused attempt, also of an event that is [still in retry](../spec/evidence/recordings/live-webhooks.json). A search for one of the two returns the local 501 while an event has a refused and an accepted attempt, since no recording has such an event.

The [status route](../spec/official/clockify.official.openapi.yaml#L9025) accepts one `statuses` query value of `SUCCEEDED`, `RETRYING` or `FAILED`. Its list starts with the event whose latest attempt is the oldest. Both routes take a `page` from 1, where 0 is the first page too, and a `size` from 1 through 5000. Unsupported filters receive the local 501.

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

TypeScript users can pass checked workspace and user IDs from [the domain module](./domain.md). Both the seeder and the emulator retain those types. Plain strings work as before. The testkit has no dependency on the SDK.

## Record and replay

Use `createRecorder({ workspaceId, fetch, role, plan })` from `/cassettes`. Inject the returned `fetch` as the client's transport. No requests are made until a caller explicitly sends one. Recording accepts JSON on scoped global Clockify and loopback routes. Pass a scoped, paced transport for a live capture. Each recorder handles one call at a time. Persist `recorder.cassette()` only after inspecting the redacted JSON.

The projection discards headers, replaces IDs with stable synthetic IDs, masks names and descriptions except for test labels, and drops unlisted properties. The last-page flag is retained separately where present. The recorder also recognizes the narrow nonbillable expense forms in the [fixture tests](../testkit/test/finance-cassettes.test.mjs). Binary downloads preserve status only. The guarded live receipt test verifies the synthetic image in memory and discards its bytes. Dates, numeric amounts and test labels can still be sensitive. Avoid putting private data in fixtures.

Load the resulting JSON with `createReplay(tape)`. Use the IDs, request bodies and query strings in the projected tape. The optional `{ workspaceId }` maps the recorded workspace ID to a local alias. Other entities keep their synthetic IDs. Requests match in order. A mismatch leaves the expected row in place, transport failures throw, and `assertDone()` detects missed requests. The three original single-operation fixtures are also accepted. Replay has no fallback transport.

## Reproduce the evidence

The workspace-only [round trip](../scripts/live/elevation-testkit.mjs) created, read and removed a test tag and then repeated the three steps offline through the SDK. Its [recording](../spec/evidence/cassettes/elevation/testkit-roundtrip-20261213031629901.json) includes the initial workspace read. The [ledger](../spec/evidence/live-probe-ledger.json) includes unsuccessful setup attempts as well.

For the custom field probe, use the pinned test workspace only. Run `node scripts/live/elevation-custom-fields.mjs` once and keep the printed name. Creating the TXT field with `required: true` returned [a non-required field](../spec/evidence/cassettes/elevation/testkit-custom-fields-20261213032141542.json). In the browser the required checkbox was disabled while Kiosk was on. Temporarily disable the Kiosk feature if necessary, require just that test field in Time tracking, and run the same script with its printed name as the argument. The second pass reads the field back, measures omission, removes the fixtures, and verifies deletion. Restore the original Kiosk state. Register the captures using `node scripts/live/elevation-evidence.mjs --register <pool>`. Choose the pool before recording. Use `derive` to build rules, `heldOut` for independent verification, `timing` for timed probes, `interrupted` for incomplete runs or `other` to keep a capture sealed. Register one pool at a time.

The [entry field probes](../scripts/live/elevation-entry-field.mjs) use a separate disposable field and check the update with a fresh field listing. Each actor starts a new timer. The script confirms the exact running entry before the stop, reads it back after the attempt and removes only that entry by ID. The stop operation addresses a user, so keep other timer activity paused during a live check.

The [recorded stop tests](../testkit/test/entry-fields.test.mjs) cover all six field types, each with and without a public project. All 48 missing required values left the timer running after a 400 response with code 501. All 48 optional controls stopped the original timer. The [offline field example](../examples/entry-fields.mjs) counts warnings and checks that an explicit false value survives a readback.

Run `make testkit-check` to check generated fixtures, declarations, tests and the standalone installation. The consumer uses an empty npm cache, no API key, an offline install, both module systems, and an exact tarball file list.
