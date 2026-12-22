# Clockify115 Testkit

Emulate a local Clockify workspace, seed a historical role scenario or replay a redacted HTTP capture. The package runs on Node.js 22.13 or newer, ships ESM and CommonJS with TypeScript declarations, and has no runtime dependencies. It is unofficial and unaffiliated with CAKE.com.

Build a package with the emulator from the repository root.

```sh
npm ci
npm pack -w testkit
```

Copy the resulting tarball to the consuming project and install it with `npm install --save-dev ./apet97-clockify115-testkit-*.tgz`. The [0.4.0 release](https://github.com/apet97/clockify-ts-sdk/releases/tag/clockify115-testkit-v0.4.0) supports the historical scenarios and replay. It predates the emulator.

## Emulate a workspace

```js
import assert from "node:assert/strict";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

const local = createClockifyEmulator({ role: "member", visibilityDelayMs: { tags: 250 } });
const url = "/workspaces/" + local.workspaceId + "/tags";
const created = await local.fetch(url, { method: "POST", body: JSON.stringify({ name: "Research" }) });
assert.equal(created.status, 201);
const item = url + "/" + (await created.json()).id;
assert.equal((await local.fetch(item)).status, 400);
await local.advance(250);
assert.equal((await local.fetch(item)).status, 200);
assert.equal((await local.fetch(item, { method: "DELETE" })).status, 403);
```

Pass `local.fetch` to the SDK or call `await local.listen()` for a loopback base URL. The 250 ms delay above is a test choice. Each emulator has its own state, clock, quota and queue of local webhook deliveries. Requests with insufficient evidence or unsupported state transitions receive a synthetic HTTP 501 with `X-Clockify-Emulator: unknown`. They do not change local records.

Each 501 says what the emulator could not answer. The body holds `code: "emulator_unknown"`, a `message` and four structured fields:

| Field | Content |
|---|---|
| `operation` | The operation, such as `timeEntries.listForUser`. It is `null` when the request matches no operation. The `X-Clockify-Emulator-Operation` header repeats it. |
| `parameter` | What decided the refusal, when one thing did: `query.<name>`, `body.<field>`, `path.<name>`, `header.<name>`, `settings.<key>`, `scope.<key>`, `seed.<table>`, `role` or `plan`. Otherwise `null`. |
| `reason` | What the emulator has a recording for, and what in this request is outside it. |
| `closest` | What the emulator answers instead, for example the query parameters that a list accepts. Present only when a table of the emulator gives it. |

The `message` names the operation and the parameter, then gives the reason and the closest answer. `local.requests` holds each refusal with `kind: "unknown"` and the structured fields as `refusal`, so a test can list them:

```js
const refused = local.requests.filter((request) => request.kind === "unknown").map((request) => request.refusal);
// [{ operation: "timeEntries.listForUser", parameter: "query.consider-duration-format", reason: "The twin does not answer ...", closest: ["query.page", ...] }]
```

Set the environment variable `CLOCKIFY_TWIN_PROBE_QUEUE` to a file name to collect these questions over a whole test run. Each different refusal adds one JSON line with the operation, method, path template, query keys, body field types, role, parameter and reason. A line holds no value of the request.

Use `GET /user` to identify the bound caller. The ID, name, email and display settings come from the local roster. Add `?include-memberships=true` to include memberships.
This synthetic reply has no permission evidence. A workspace role still needs a separate check.

Use `local.asUser(local.fixtures.otherUserId, { settings: local.settings })`
to get a second caller’s fetch against the same records and clock. Supply that caller’s
own settings if they differ. Role assignments come from the local roster. Each user
gets a separate request budget. See the [two-caller example](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#use-multiple-callers).

`emulatorSettings()` returns a fresh copy of the recorded unlocked workspace. Builds with the 0.12 matcher use the full 64-field snapshot. Supply the caller's own `workspaceSettings` as `settings` to replace it. Only for a compact SDK 0.11 recording, also pass `recordedSettings: "0.11"` on the options or predictor context. The built-in `locked` scenario selects the matching compact recording automatically when no settings are supplied.

See the [guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#emulate-a-workspace), [SDK example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/emulator.mjs) and [agreement report](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/emulator-agreement.md). The report distinguishes agreement on measured requests from coverage of all recorded attempts.

### Detailed reports

The twin computes the replies of `POST /reports/detailed`, `summary`, `weekly` and `attendance`, and of the expense report, from its local records, also for an add-on with `REPORTS_READ`. Time reports read entries through the `timeEntries` visibility delay. The rules come from whole recorded replies over known records (`spec/evidence/recordings/report-surface-*.json` and `live-*.json`). A request or a record outside them answers 501 `emulator_unknown`, and the message names the field and the missing fact.

- **Range.** Both bounds are wall-clock times in the `timeZone` of the request, or in the caller's own time zone without one; the trailing `Z` is ignored. An entry counts when it starts in the range, both bounds included. A running entry is in no time report.
- **Filters.** `users`, `userGroups`, `clients`, `projects`, `tasks` and `tags` take `ids` and `contains`. Also recorded are `billable`, `description`, `withoutDescription`, `archived`, `approvalState`, `invoicingState` and one custom field. An empty list with `DOES_NOT_CONTAIN` leaves nothing out; with `CONTAINS` it selects nothing for clients, projects and tasks, and changes nothing for people, groups and tags. No filter selects a type of entry: breaks and time off count like work.
- **Approvals.** The approval request of the week says what is approved, not the entry. `approvalState: "UNAPPROVED"` keeps submitted, withdrawn and rejected time. The detailed report and the expense report show the state, who decided and the dates.
- **Rows.** Newest start first, or by `sortColumn` and `sortOrder`. Each row has the fields of Clockify's reply. Only the colours that Clockify picks itself are invented.
- **Amounts.** `amountShown` is `EARNED` (the default), `COST`, `PROFIT` or `HIDE_AMOUNT`; `amounts` lists several. Income is hours times the hourly rate of a billable entry, and zero otherwise. Cost is hours times the cost rate. A report uses the rates that the entry stores. An entry that a call creates stores the rate of the member on the project, else the project's, else the member's in the workspace. A seeded entry needs its own `hourlyRate` and `costRate`.
- **Totals.** `totals[0]` covers every page, with unrounded sums. Each currency is added separately and never converted. `totalBillableTime` is 0 unless the report shows `EARNED`.
- **Pages and rounding.** `Last-Page` is `true` once `page × pageSize` reaches the entry count, and a page past the last one is empty. `rounding: true` rounds each duration by the workspace's `round` rule (recorded: nearest 10, nearest 15, up 15 and down 15 minutes), moves the end and prices the rounded time.
- **Roles.** While `onlyAdminsSeeBillableRates` is on, anyone but an owner or admin gets the recorded 403 for a report with amounts, and needs `HIDE_AMOUNT`. The settings `onlyAdminsSeeAllTimeEntries` and `onlyAdminsSeePublicProjectsEntries` decide whose entries the others see.

### Summary reports

`POST /reports/summary` takes `summaryFilter: { groups }` with one to three of `PROJECT`, `CLIENT`, `TASK`, `USER`, `USER_GROUP`, `TAG`, `DATE`, `WEEK`, `MONTH` and `TIMEENTRY` in place of `detailedFilter`. `TASK` and `TIMEENTRY` cannot come first. Groups follow their names in descending order, or `sortColumn` `DURATION` or `AMOUNT`.

### Weekly, attendance and expense reports

- `POST /reports/weekly` groups seven days by `USER` or `PROJECT`, with `subgroup: "TIME"`. The range ends from 23:59:00 of the seventh day to 00:00:01 of the next one.
- `POST /reports/attendance` has a row for each person and day, in the time zone of the request. The capacity comes from the person's member profile, then from the workspace, less approved time off and holidays (seed `timeOffRequests`, `holidays`). An owner or admin gets every active person, a team manager gets himself and the people he manages, and a member himself. With `overtimeCalculationPeriod: "WEEKLY"` the report needs whole weeks from any weekday and has a row for each week, with the overtime of the week.
- The expense report (`expenseReport.generateDetailedReportV1`) needs a known user, a known category and a `total` for each seeded expense.

## Test an add-on offline

Pass a Clockify manifest and a Fetch handler. The handler receives signed lifecycle, component and webhook requests. Give your add-on verifier `local.publicKeyPem` or get the public key set with `await local.fetch(local.jwksUrl)`. After `await local.listen()`, the loopback server also serves `local.jwksUrl` over HTTP. Use `local.fetch` for the Clockify client.

```js
import assert from "node:assert/strict";
import { emulateAddon } from "@apet97/clockify115-testkit/addon";

const received = [];
const local = emulateAddon({
    manifest: {
        key: "example.tags",
        scopes: ["TAG_WRITE"],
        lifecycle: [{ type: "INSTALLED", path: "/install" }],
        components: [{ path: "/sidebar" }],
        webhooks: [{ event: "NEW_TAG", path: "/tags" }],
    },
    handler(request) {
        received.push(request);
        return new Response(null, { status: 204 });
    },
});
await local.sendLifecycle("INSTALLED");
const installation = await received[0].json();
await local.sendComponent();
const created = await local.fetch(local.backendUrl + "/workspaces/" + local.workspaceId + "/tags", {
    method: "POST",
    headers: { "X-Addon-Token": installation.authToken },
    body: JSON.stringify({ name: "Review" }),
});
assert.equal(created.status, 201);
const hook = received[2];
assert.equal(hook.headers.get("clockify-signature"), installation.webhooks[0].authToken);
await local.sendWebhook("NEW_TAG", await created.json(), { idempotencyKey: hook.headers.get("idempotency-key") });
assert.equal(await received[3].text(), await hook.text());
```

- The instances of one process sign with one RSA-2048 key. `ownKeyPair: true` gives an instance its own, for a test with a token that a foreign key signed. Verify `x-addon-lifecycle-token` against the manifest key. Read the service URLs from the verified installation `authToken` or the component's `auth_token`. The lifecycle signature has no service URLs.
- Use `sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" })`, `sendLifecycle("SETTINGS_UPDATED", { settings: [{ id: "sync", name: "Sync", value: true }] })` or `sendLifecycle("DELETED")`. A deletion ends the issued API credentials, whatever the add-on answers. `sendComponent("/sidebar", { theme: "DARK", language: "EN", timezone: "UTC" })` selects a viewer path and preferences. The token signs `timezone` only when you pass it, since Clockify's own component token has none.
- `sendFromComponent("/actions/save", { method: "POST", body: { page: 2 } })` sends what the component's own script sends to an action or view: `sec-fetch-site: same-origin`, a fresh viewer token in `x-addon-token` and, on POST only, the add-on origin. A browser omits `Origin` on a same-origin GET. It uses GET by default and accepts a body only with POST. In either method, `role: "member"` makes a member the viewer.
- The manifest accepts the 51 SDK webhook event names. A matching write delivers the first webhook before the write returns. Set `dispatchTimeoutMs` to limit each delivery to 1 through 30,000 ms. The default is 30,000 ms. Inspect `local.events` and use `await local.advance(ms)` for retries; an event's `dueAt` is the virtual time of its next scheduled attempt. Reuse the same event, payload and idempotency key for an exact replay. Webhook deliveries send the headers of real add-on webhooks: `action-url`, `clockify-signature`, `clockify-webhook-event-type`, `content-type`, `idempotency-key`, `traceparent` and `user-agent`. Lifecycle calls send `content-type`, `traceparent`, `user-agent` and `x-addon-lifecycle-token`, with no `clockify-signature`. The action URL and user agents are the values recorded in the developer environment. The idempotency key is the attempt ID or your key, not the 48-character form Clockify sends. The body of a time-entry delivery has the recorded fields at each level. Add `path` to the options if the event has multiple destinations.
- `local.unrecorded()` lists what the twin could not base on a recording: each request it refused (`kind: "request"`) and each delivery that no recording shows (`kind: "delivery"`, with the event, the change and the reason): the twin made up its body or a part of it, sent the event by the rule of another route, or the add-on was not both installed and active at that moment. For an add-on with a webhook it also names each change whose events no recording shows, such as a changed task rate, with `event: null`: the twin sends none, and Clockify may send one. It does the same when `act` splits an entry, or restores an entry or an expense, in the week of an approval request, because no recording shows what the request holds then. A test that relies on any of these proves nothing about Clockify. The other deliveries are compared with recorded ones, and `ADDON_EMULATOR_EVENTS` names the events of each change.
- `local.act("timeEntries.split", { timeEntryId, at })` splits a finished entry or a running timer, and `local.act("timeEntries.restore", { timeEntryId })` brings a deleted entry back, as a user does on Clockify's page. A split delivers `TIME_ENTRY_UPDATED`, `TIME_ENTRY_SPLIT` and `NEW_TIME_ENTRY`, and an undo delivers `TIME_ENTRY_RESTORED` and `NEW_TIME_ENTRY`. The [webhook notes](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#webhooks) say which entry each one holds.
- The default HTTPS addresses work with the SDK bridge. Set `region` to `eu`, `us`, `uk` or `au`, or set `developer: true`. The injected fetch uses the local workspace for all these hosts. For HTTP tests, call `await local.listen()` **before** installation, then use `local.backendUrl`, `local.reportsUrl` and `await local.close()`. To serve the add-on, its pages and the emulator from one local origin, set `serviceOrigin` to that bare loopback HTTP origin instead. Credentials then carry `<origin>/api`, `<origin>/report` and `<origin>/pto`, and your server passes those requests to `local.fetch`. The add-on must accept the origin as `parentOrigin` and `localEmulatorOrigin` in developer mode. To deliver requests to an add-on server, replace `handler` with a loopback HTTP `addonUrl`. Redirects fail.
- The bundled scope map applies to requests with `X-Addon-Token`. Unknown and expired tokens return 401 with code 4017. With the installation token, a missing scope and an inaccessible operation return 401, and the message names the scope. With a user token both return the local 501, because no recording shows them, except `webhooks.list` for an owner, an admin and a member. Unverified operations continue to normal emulator checks. Use `tokenTtlSeconds` or advance the clock to test expiry.
- A request acts as the token says. A user token (`sendComponent`, `sendFromComponent`) acts as its viewer, with the rights that this person's role gives. The installation token acts as the workspace owner. So an add-on that passes a member's token on and checks nothing itself gets Clockify's refusal, and an add-on that uses the installation token must check the viewer's rights itself.
- `role` picks a viewer who holds that role, `user` names one, and both together must agree. A viewer who is no active member with one known role is refused with a `TypeError`: a seeded person needs a `name`, `status: "ACTIVE"` and `roles`, which is `[]` for a member. The token's `workspaceRole` is `OWNER`, `ADMIN` or `REGULAR_USER`; read a team manager's or a project manager's role from the API.
- `POST {backendUrl}/addon/user/{userId}/token` with the installation token answers with the user token of that person, as text. `backendUrl` is the claim of the token, without `/v1`.
- Two answers to a user token differ from the answers to that person's API key. Without `user-id`, `expenses.list` lists everybody's expenses to an owner or an admin and refuses a team manager and a member. `webhooks.list` answers `API is not accessible.` to an owner or an admin. [Who an add-on token acts as](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#add-on-token-access) lists the measurements. The SDK's `canPerform` uses API-key observations for role checks.

## Inject a fault

Both emulators accept `faults` at creation or `local.inject({ kind: "after-write", operation: "tags.create", remaining: 1 })` later. Queue up to 100 controls. Each consumes 1 to 10,000 matching requests. Use `operation` to limit a refusal, write failure or page fault to one SDK operation. `local.clearFaults(match)` drops the queued controls that match, or all of them, and returns how many it dropped, for example to end a rate limit once virtual time has passed it.

Use `caller` to choose whose requests a fault may hit. `caller: "addon"` hits only requests that send `X-Addon-Token`, that is the add-on's own installation or user tokens. `caller: "user"` hits only requests without one, such as a person's API key or `asUser(id, options).fetch`. The default, `"any"`, takes the next matching request from either. In an add-on test, aim faults at the add-on so the test's own simulated users never receive them: `local.inject({ kind: "clockify-429", caller: "addon", remaining: 1 })`.

| Kind | Effect |
| --- | --- |
| `not-visible` | Set `resource` to `clients`, `projects`, `tags`, `tasks` or `timeEntries`. Detail reads of the next written ID return 404 with an empty body. Set `status: 400` for the workspace error. |
| `stale-rates` | The owner's next project or project-member rate edit changes state immediately. Project detail reads return the previous rates until the count runs out. |
| `clockify-429` | Return Clockify's 429 body. Set `retryAfter` in seconds to include `Retry-After`. |
| `proxy-429` | Return 429 with `{"message":"Rate exceeded"}`. |
| `before-write`, `after-write` | Return `status` (500–599, default 503). Only `after-write` stores the write and triggers its hooks. |
| `disconnect-after-write` | Store the write, then reject fetch or close the socket. The request log shows status 0. |
| `repeat-page`, `skip-page` | Return the previous list page or an empty page with `Last-Page: false`. Set `page` to target a page. The default starts at page 2. |
| `partial-page` | Return a short page with `Last-Page: false`. `rows` keeps that many rows (default half the page size, always fewer than a full page). The next page starts where a full page would have ended, so the dropped rows are lost. An add-on can see only that the page has fewer rows than its `page-size` while `Last-Page` is `false`. No recording shows Clockify answering so, and `iterAll` reads on without an error and calls `onPartialPage`. The add-on must never report such a list as complete: throw in `onPartialPage`, or say that rows may be missing. |
| `server-error` | Return `status` (500–599, default 500) for any admitted request, read or write. Nothing is stored. |
| `timeout-after-write` | Store the write, then reject fetch with a `TimeoutError`. Over the loopback server the reply never arrives, so the client's own deadline fires. |
| `expired-token` | Return 401 before admission, quota or any other fault. Nothing is stored. |

Every injected fault reply carries `X-Clockify-Emulator-Fault: <kind>`.

## Switch the environment

`local.configure(patch)` changes a live emulator. It validates the whole patch first and changes nothing when any part is invalid. `local.environment()` returns the current values.

| Switch | Effect |
| --- | --- |
| `plan` | `FREE`, `TRIAL`, `BASIC`, `STANDARD`, `PRO` or `ENTERPRISE`, or a name with a billing period such as `ENTERPRISE_YEAR_2021`. A real workspace shows the long name in `featureSubscriptionType`, so use it to test code that compares the plan. Changes the plan gates, the workspace's `features` list (recorded for `FREE` and `ENTERPRISE`, derived from the documented tiers for the others) and, unless the test set `rateLimit` itself, the quota. Quotas and the 429 text come from the behaviour model (`emulator-behavior.generated.mjs`). |
| `planGates` | `refuse` (default) answers a request that the plan refuses; the header `X-Clockify-Emulator-Plan` names the lowest plan that has the feature. Three cases: a [recorded refusal of this request on `FREE`](../spec/model/plans.md#recorded-on-the-free-plan) is sent as recorded (`X-Clockify-Emulator-Evidence: recorded`); another plan, role or an add-on token gets the same refusal, another request gets the refusal that every recorded request of the feature got, and a request that lacks two features gets one of them, because no recording shows which one Clockify checks first (`inferred`); a feature without a recorded refusal, or whose recorded requests got different refusals (billable rates), gets a local 501 that names the feature and its plan. The twin reads the request: `billable: true` on a project create is refused on `FREE`, and an update is refused only for a value that it changes. An update that sends back a rate, a break or a custom field value that the record already has gets a local 501, because no recording shows whether Clockify accepts it. `abstain` answers a local 501 to all of them. Also a creation option. |
| `settings` | Merged into the primary caller's workspace settings. |
| `currencies` | Replace the workspace currencies, for example `[{ code: "EUR", isDefault: true }]`. New projects and clients use the default. A general report prices a single default currency; with several it abstains. A stored rate keeps its currency. |
| `timeZone` | The primary caller's IANA zone. Entries it writes carry it in `timeInterval.timeZone`, as recorded replies do. |
| `lag` | Read lag in milliseconds per resource, for example `{ tags: 500 }`. Zero turns it off. Writes commit immediately. |
| `token` | `expired` refuses every request with 401 until set back to `valid`. |
| `decisions` | `recorded` (default) answers only contexts a recording covers and otherwise returns a local 501. `model` also answers other contexts: it reads entity facts from local state, finds the behaviour model's observed outcomes for the role and plan that agree with them, and answers when the most specific ones agree on a status. A success then runs the normal state transition; a refusal returns that status and code. These replies are `synthetic` and carry `X-Clockify-Emulator-Decision: model`. Also a creation option. |

`local.asRole(role)` binds a roster member that holds `role`, adding one when the roster has none, and returns its `fetch`.

## Run a test without a key

Save the following as `workspace.test.mjs` and run `node --test workspace.test.mjs`.

```js
import assert from "node:assert/strict";
import test from "node:test";
import { seedWorkspace } from "@apet97/clockify115-testkit";

test("my local rates use two currencies", async (t) => {
    const mock = seedWorkspace({ role: "member", scenarios: ["dst", "multiple-currencies"] });
    t.after(() => mock.close());
    const base = await mock.listen();
    const response = await fetch(base + "/workspaces/" + mock.workspaceId);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).currencies.map((c) => c.code), ["USD", "EUR"]);
});
```

The default listener binds to an available port on 127.0.0.1. The returned URL includes `/api/v1`. Use fresh fixtures for each test. Inspect `mock.state`, `mock.fixtures`, and `mock.requests` in assertions. Extra `seed` records can append projects, clients, tags, tasks, entries or custom fields.

Seeded dates, such as an approval's `status.updatedAt`, are relative to the UTC day of `now`. `seedWorkspace` and `createClockifyEmulator` pin `now` to `2026-12-16T12:00:00Z` by default, but `createMockClockifyServer({ roleProfile })` without `roleProfile.now` reads the wall clock at seed time, so its dates move at UTC midnight. A test that asserts dates passes `now`, for example `roleProfile: { matrix, role: "owner", now: "2026-12-16T12:00:00Z" }`.

## Choose fixtures

Select one of `owner`, `team_manager`, `project_manager` or `member`. The historical role matrix defaults to profile `a`. Combine `dst`, `approved`, `locked`, `multiple-currencies`, `archived` and `required-custom-fields` with the `scenarios` array. Combinations are synthetic test data. A mock response is insufficient evidence for a permission on a real account.

The `multiple-currencies` fixture includes two one-hour billable entries on 2026-12-14 UTC. Summary and detailed reports expose USD 10,000 and EUR 7,500 in minor units. Use cassette replay for weekly reports and server-specific time zone or rounding behavior. See the [reports example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/report-query.mjs).

The seeder accepts plain IDs and preserves checked workspace and user IDs from the SDK's [domain module](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/domain.md). TypeScript catches a supplied ID of the wrong kind. The testkit remains usable without the SDK.

For field checks use `seedWorkspace({ role: "member", scenarios: ["required-custom-fields"], customFieldType: "NUMBER" })`. The standalone scenario supports `TXT` (default), `NUMBER`, `LINK`, `DROPDOWN_SINGLE`, `DROPDOWN_MULTIPLE` and `CHECKBOX`. The caller’s sample entry contains a synthetic value. A supplied checkbox can be false. The two dropdown controls use the first choice and both choices in configured order. No link is opened. See the [field scenarios](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md) for supported requests and the mock-only response for unmeasured variants.

## Capture and replay

```js
import { createRecorder, createReplay, seedWorkspace } from "@apet97/clockify115-testkit";

const mock = seedWorkspace();
const url = (await mock.listen()) + "/workspaces/" + mock.workspaceId;
const recorder = createRecorder({ workspaceId: mock.workspaceId, fetch });
try {
    await recorder.fetch(url);
} finally {
    await mock.close();
}
const replay = createReplay(recorder.cassette());
console.log((await replay.fetch(url)).status);
replay.assertDone();
```

Recording requires an explicit transport. It projects JSON to selected fields, removes headers, replaces entity IDs and masks ordinary free text. Review any capture before sharing it. Supply the synthetic IDs and projected request data when replaying. Requests must arrive in order and match the recorded method, path, query and body. Replay never calls a network transport.

For one-minute boundary checks, combine `scenarios: ["locked"]` with a `lockSchedule` of `fixed`, `weekly`, `monthly`, `older-than-months`, `older-than-weeks` or `older-than-days`. Use the returned cutoff instant. The fixtures preserve the observed offset even across daylight-saving changes. For summary and detailed reports, select a `reportRounding` of `nearest-15`, `nearest-10`, `up-15` or `down-15` and request `rounding: true`.

The [owner report fixture](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md) covers 36 recorded USD results across summary, detailed and weekly reports. It includes two pairs of billable and nonbillable entries and the measured limits of `HIDE_AMOUNT`.

The root module includes `/addon`, `/emulator`, `/scenarios`, `/server` and `/cassettes`. See the [guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md) for coverage and limitations.
