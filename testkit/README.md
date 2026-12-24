# Clockify115 Testkit

Emulate a local Clockify workspace, test an add-on offline, seed a role scenario or replay a redacted HTTP capture. The package runs on Node.js 22.13 or newer, ships ESM and CommonJS with TypeScript declarations, and has no runtime dependencies. It is unofficial and unaffiliated with CAKE.com.

Build the package from the repository root.

```sh
npm ci
make sdk-codegen
npm pack -w testkit
```

Copy the tarball to your project and run `npm install --save-dev ./apet97-clockify115-testkit-*.tgz`. The [0.4.0 release](https://github.com/apet97/clockify-ts-sdk/releases/tag/clockify115-testkit-v0.4.0) has the scenarios and replay, but no emulator.

The root module includes `/addon`, `/emulator`, `/scenarios`, `/server` and `/cassettes`. The [guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#emulate-a-workspace) describes what the twin emulates.

## Emulate a workspace

```js
import assert from "node:assert/strict";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

// No rate limit: the clock moves only with `advance`, so 20 requests would be the limit of the whole test.
const local = createClockifyEmulator({ role: "member", rateLimit: false, visibilityDelayMs: { tags: 250 } });
const url = "/workspaces/" + local.workspaceId + "/tags";
const created = await local.fetch(url, { method: "POST", body: JSON.stringify({ name: "Research" }) });
assert.equal(created.status, 201);
const item = url + "/" + (await created.json()).id;
assert.equal((await local.fetch(item)).status, 400);
await local.advance(250);
assert.equal((await local.fetch(item)).status, 200);
assert.equal((await local.fetch(item, { method: "DELETE" })).status, 403);
```

The 250 ms delay is a test choice, not a Clockify value. Pass `local.fetch` to the SDK, or call `await local.listen()` for a loopback base URL. Each emulator has its own state, clock, quota and webhook queue. A request without enough evidence, or an unsupported state change, gets a synthetic HTTP 501 with `X-Clockify-Emulator: unknown`. It changes no record.

The body of a 501 has `code: "emulator_unknown"`, a `message` and four fields:

| Field | Content |
|---|---|
| `operation` | The operation, such as `timeEntries.listForUser`. It is `null` when the request matches no operation. The `X-Clockify-Emulator-Operation` header repeats it. |
| `parameter` | What decided the refusal, when one thing did: `query.<name>`, `body.<field>`, `path.<name>`, `header.<name>`, `settings.<key>`, `scope.<key>`, `seed.<table>`, `role` or `plan`. Otherwise `null`. |
| `reason` | What the emulator has a recording for, and what in this request is outside it. |
| `closest` | What the emulator answers instead, for example the query parameters that a list accepts. Present only when a table of the emulator gives it. |

The `message` names the operation and the parameter, then the reason and the closest answer. `local.requests` holds each refusal with `kind: "unknown"` and these fields as `refusal`:

```js
const refused = local.requests.filter((request) => request.kind === "unknown").map((request) => request.refusal);
// [{ operation: "timeEntries.listForUser", parameter: "query.consider-duration-format", reason: "The twin does not answer ...", closest: ["query.page", ...] }]
```

Set `CLOCKIFY_TWIN_PROBE_QUEUE` to a file name to collect these refusals over a test run. Each different one adds a JSON line with the operation, method, path template, query keys, body field types, role, parameter and reason, but no request value.

- `GET /user` answers the bound caller from the local roster: ID, name, email and display settings. `?include-memberships=true` adds memberships. This synthetic reply is no permission evidence.
- `local.asUser(local.fixtures.otherUserId, { settings: local.settings })` gives the fetch of a second caller on the same records and clock. Each user has its own request budget. See [multiple callers](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#use-multiple-callers).
- `emulatorSettings()` returns a fresh copy of the recorded unlocked workspace. Change it and pass it as `settings`. Builds with the 0.12 matcher use the full 64-field snapshot.
- `local.asRole(role)` returns the `fetch` of a roster member with that role, and adds a member if there is none.

See the [SDK example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/emulator.mjs) and the [agreement report](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/emulator-agreement.md). The report separates agreement on measured requests from coverage of all recorded attempts. For report endpoints, see [detailed](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#detailed-reports), [summary](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#summary-reports), and [weekly, attendance and expense reports](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#weekly-attendance-and-expense-reports).

### Creation options

All options of `createClockifyEmulator` are optional. `emulateAddon` takes them too, except `region` and `tokenType`.

| Option | Default | Values and effect |
| --- | --- | --- |
| `role` | `"owner"` | The role of the primary caller: `owner`, `admin`, `team_manager`, `project_manager`, `member` or `team_manager+project_manager` |
| `plan` | `"TRIAL"` | A plan name, as in the [switch `plan`](#switch-the-environment) |
| `settings` | The recorded unlocked workspace, or the recorded lock settings with the `locked` scenario | The `workspaceSettings` of a workspace. They replace the default as a whole. |
| `recordedSettings` | None | `"0.11"`, only for a compact recording of SDK 0.11 |
| `seed` | `{}` | Records to add to the built-in ones, by table, for example `{ tags: [{ name: "Support" }] }` |
| `scenarios` | `[]` | `locked`, `approved`, `archived` and `required-custom-fields`. See [fixtures](#choose-fixtures). |
| `lockSchedule`, `customFieldType` | None, `"TXT"` | The kind of lock and of required field in these scenarios |
| `now` | `"2026-12-16T12:00:00Z"` | The start of the clock, as a UTC date or a timestamp with an offset. Only `advance` moves the clock. |
| `timeZone`, `currency` | `"UTC"`, `"USD"` | The IANA zone of the primary caller and the default currency of the workspace |
| `workspaceId`, `userId` | Fixed test IDs | The IDs of the workspace and of the primary caller |
| `region`, `tokenType` | `"global"`, `"apiKey"` | The region of the workspace and the kind of credential, `apiKey` or `addonToken` |
| `scope` | `{ kiosk: false }` | Rights that the settings do not show, for example `managerEntryVisibility` |
| `entryReceipt` | None | A recorded read or update of an entry by the primary caller, which some predictions need |
| `rateLimit` | The quota of the plan, for example 20 requests per second on `TRIAL` | `false` turns the limit off, and `{ limit, windowMs }` sets your own. The clock stands still until you call `advance`, so the default is 20 requests for the whole test, and the next one gets a 429. In `emulateAddon` the default is 50 per second on every plan, the quota of an add-on token. |
| `planGates` | `"refuse"` | What a missing plan feature gives. See the [switch `planGates`](#switch-the-environment). |
| `decisions` | `"recorded"` | How the twin answers a context that no recording has. See the [switch `decisions`](#switch-the-environment). |
| `visibilityDelayMs` | 0 for each resource | A read lag in milliseconds per resource |
| `readAfterWrite`, `totalVisibility` | None | A [measured read lag](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#clock-quotas-and-visibility) in place of your own |
| `faults` | `[]` | [Faults](#inject-a-fault) that are in the queue from the start |
| `onWebhook` | None, so each delivery fails | The local receiver of webhook deliveries: a function from a Request to a Response |
| `webhookRetryMs` | The measured waits of 1, 11 and 31 minutes, then the documented 72 hours | The wait before each retry in milliseconds. `[]` turns retries off. |

## Test an add-on offline

Pass a Clockify manifest and a Fetch handler. The handler gets signed lifecycle, component and webhook requests. Verify them with `local.publicKeyPem`, or get the key set with `await local.fetch(local.jwksUrl)`; after `await local.listen()` the loopback server also serves it. Use `local.fetch` for the Clockify client.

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

**Keys and lifecycle**

- The instances of one process sign with one RSA-2048 key. `ownKeyPair: true` gives an instance its own key, to test a token that a foreign key signed.
- Verify `x-addon-lifecycle-token` against the manifest key. Read the service URLs from the verified `authToken` of the installation or the `auth_token` of the component. The lifecycle signature has none.
- Call `sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" })`, `sendLifecycle("SETTINGS_UPDATED", { settings: [{ id: "sync", name: "Sync", value: true }] })` or `sendLifecycle("DELETED")`. A deletion ends the issued credentials, whatever the add-on answers. A new emulator starts with an installed, active add-on, so its token works before you call `sendLifecycle("INSTALLED")`. While the add-on is inactive, or still answers `INSTALLED`, the installation token gets 401 with code 4017, and a user token the local 501.

**Components**

- `sendComponent("/sidebar", { theme: "DARK", language: "EN", timezone: "UTC" })` selects a path and viewer preferences. The token has `timezone` only when you pass it, because the Clockify component token has none.
- `sendFromComponent("/actions/save", { method: "POST", body: { page: 2 } })` sends what the script of the component sends: `sec-fetch-site: same-origin`, a fresh viewer token in `x-addon-token` and, on POST only, the add-on origin. The default method is GET, and only POST takes a body.
- In both, `role: "member"` makes a member the viewer.

**Webhooks**

- The manifest accepts the 51 SDK webhook event names. A matching write delivers the first webhook before it returns.
- `dispatchTimeoutMs` limits each delivery, from 1 to 30,000 ms (the default).
- Read `local.events` and call `await local.advance(ms)` for retries. `dueAt` of an event is the virtual time of its next attempt. For an exact replay, pass the same event, payload and idempotency key. Add `path` if the event has several destinations.
- A delivery sends the headers of a real add-on webhook: `action-url`, `clockify-signature`, `clockify-webhook-event-type`, `content-type`, `idempotency-key`, `traceparent` and `user-agent`. A lifecycle call sends `content-type`, `traceparent`, `user-agent` and `x-addon-lifecycle-token`, with no `clockify-signature`.
- The action URL and user agents are the values recorded in the developer environment. The idempotency key is the attempt ID or your key, not the 48-character form of Clockify. A time-entry body has the recorded fields at each level.
- `local.act("timeEntries.split", { timeEntryId, at })` splits a finished entry or a running timer. `local.act("timeEntries.restore", { timeEntryId })` brings a deleted entry back, as a user does in Clockify. A split delivers `TIME_ENTRY_UPDATED`, `TIME_ENTRY_SPLIT` and `NEW_TIME_ENTRY`, and a restore delivers `TIME_ENTRY_RESTORED` and `NEW_TIME_ENTRY`. The [webhook notes](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#webhooks) say which entry each one holds.

**Check what is not recorded**

`local.unrecorded()` lists what the twin could not base on a recording. A test that relies on one of these proves nothing about Clockify. An answer from the behavior model or by inference is not in this list. Its reply header says so: `X-Clockify-Emulator-Decision: model` or `X-Clockify-Emulator-Evidence: inferred`.

- `kind: "request"`: a refused request.
- `kind: "delivery"`, with the event, change and reason: the twin made up the body or a part of it, sent the event by the rule of another route, or the add-on was not both installed and active.
- `event: null`, for an add-on with a webhook: a change whose events no recording shows, such as a changed task rate. The twin sends none, and Clockify can send one. This also applies when `act` splits an entry, or restores an entry or expense, in the week of an approval request.

The other deliveries are compared with recorded ones. `ADDON_EMULATOR_EVENTS` names the events of each change.

**Addresses**

- The default HTTPS addresses work with the SDK bridge. Set `region` to `eu`, `us`, `uk` or `au`, or `developer: true`. The injected fetch serves all these hosts from the local workspace.
- For HTTP tests, call `await local.listen()` **before** the installation. Then use `local.backendUrl`, `local.reportsUrl` and `await local.close()`.
- To serve the add-on, its pages and the emulator from one origin, set `serviceOrigin` to a bare loopback HTTP origin. Credentials then carry `<origin>/api`, `<origin>/report` and `<origin>/pto`, and your server passes those requests to `local.fetch`. The add-on must accept the origin as `parentOrigin` and `localEmulatorOrigin` in developer mode.
- To deliver to an add-on server, replace `handler` with a loopback HTTP `addonUrl`. Redirects fail.

**Tokens and permissions**

- The bundled scope map applies to requests with `X-Addon-Token`. An unknown or expired token gets 401 with code 4017. With the installation token, a missing scope or a closed operation gets 401, and the message names the scope. On a closed operation, a wrong body gets its 400 first, and a plan that does not have the operation gets the local 501, unless the manifest has no scope at all. With a user token, a missing scope gets the recorded answer for the owner and a member on nine list reads, and else the local 501. A closed operation gets 400 for a wrong body, 403 for a person without the right and 401 for an owner or admin, as recorded, and the local 501 for a project manager. Unverified operations go on to the normal emulator checks. Use `tokenTtlSeconds` or advance the clock to test expiry.
- A user token acts as its viewer, with the rights of that role. The installation token acts as the workspace owner. So an add-on that passes a member token on gets the Clockify refusal, and an add-on that uses the installation token must check the rights of the viewer itself.
- `role` picks a viewer with that role, `user` names one, and both together must agree. A viewer who is not an active member with one known role throws `TypeError`: a seeded person needs a `name`, `status: "ACTIVE"` and `roles` (`[]` for a member). The token has `workspaceRole` `OWNER`, `ADMIN` or `REGULAR_USER`. Read a manager role from the API.
- `POST {backendUrl}/addon/user/{userId}/token` with the installation token answers the user token of that person as text. `backendUrl` is the token claim, without `/v1`.
- Two answers to a user token differ from the answers to the API key of that person. Without `user-id`, `expenses.list` lists all expenses to an owner or admin and refuses a team manager and a member. An operation that is closed to add-ons, such as `webhooks.list`, answers `API is not accessible.` to an owner or admin. [Who an add-on token acts as](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#add-on-token-access) lists the measurements. The SDK `canPerform` uses API-key observations for role checks.

## Inject a fault

Both emulators accept `faults` at creation, or `local.inject({ kind: "after-write", operation: "tags.create", remaining: 1 })` later.

- Queue up to 100 controls. Each one takes 1 to 10,000 matching requests.
- `operation` limits a refusal, write failure or page fault to one SDK operation.
- `caller: "addon"` hits only requests with `X-Addon-Token`, `caller: "user"` only requests without it, such as an API key or `asUser(...).fetch`. The default `"any"` takes the next match. In an add-on test, aim faults at the add-on, so your simulated users do not get them: `local.inject({ kind: "clockify-429", caller: "addon", remaining: 1 })`.
- `local.clearFaults(match)` drops the matching controls, or all, and returns the count.
- Each fault reply has `X-Clockify-Emulator-Fault: <kind>`.

| Kind | Effect |
| --- | --- |
| `not-visible` | Set `resource` to `clients`, `projects`, `tags`, `tasks` or `timeEntries`. Detail reads of the next written ID return 404 with an empty body. Set `status: 400` for the workspace error. |
| `stale-rates` | The owner's next project or project-member rate edit changes state immediately. Project detail reads return the previous rates until the count runs out. |
| `clockify-429` | Return Clockify's 429 body. Set `retryAfter` in seconds to include `Retry-After`. |
| `proxy-429` | Return 429 with `{"message":"Rate exceeded"}`. |
| `before-write`, `after-write` | Return `status` (500–599, default 503). Only `after-write` stores the write and triggers its hooks. |
| `disconnect-after-write` | Store the write, then reject fetch or close the socket. The request log shows status 0. |
| `repeat-page`, `skip-page` | Return the previous list page or an empty page with `Last-Page: false`. Set `page` to target a page. The default starts at page 2. |
| `partial-page` | Return a short page with `Last-Page: false`. `rows` sets its size (default half the page size, always less than a full page). The next page starts after a full page, so the other rows are lost. No recording shows such an answer. `iterAll` reads on and calls `onPartialPage`. Throw there, or report that rows can be missing. |
| `server-error` | Return `status` (500–599, default 500) for any admitted request, read or write. Nothing is stored. |
| `timeout-after-write` | Store the write, then reject fetch with a `TimeoutError`. Over the loopback server the reply never arrives, so the client's own deadline fires. |
| `expired-token` | Return 401 before admission, quota or any other fault. Nothing is stored. |

## Switch the environment

`local.configure(patch)` changes a live emulator. It checks the whole patch first and changes nothing if a part is invalid. `local.environment()` returns the current values.

| Switch | Effect |
| --- | --- |
| `plan` | `FREE`, `TRIAL`, `BASIC`, `STANDARD`, `PRO` or `ENTERPRISE`, or a name with a period such as `ENTERPRISE_YEAR_2021`, as `featureSubscriptionType` shows it. Changes the plan gates, the `features` list (recorded for `FREE` and `ENTERPRISE`, else from the documented tiers) and, unless the test set `rateLimit`, the quota (not in `emulateAddon`). Quotas and the 429 text come from the behavior model. |
| `planGates` | `refuse` (default) or `abstain` (a local 501 for each request that the plan refuses). Also a creation option. See [plan gates](#plan-gates). |
| `settings` | Merged into the primary caller's workspace settings. |
| `currencies` | Replace the workspace currencies, for example `[{ code: "EUR", isDefault: true }]`. New projects and clients use the default. A general report prices each currency separately and adds `totalAmount` without conversion. It abstains for a rate in a currency that the workspace does not have. A stored rate keeps its currency. |
| `timeZone` | The primary caller's IANA zone. Entries it writes carry it in `timeInterval.timeZone`, as recorded replies do. |
| `lag` | Read lag in milliseconds per resource, for example `{ tags: 500 }`. Zero turns it off. Writes commit immediately. |
| `token` | `expired` refuses every request with 401 until set back to `valid`. |
| `decisions` | `recorded` (default) answers only recorded contexts, else a local 501. `model` also answers others from the behavior model: it takes the observed outcomes for the role and plan that agree with the local records, and answers when the most specific ones agree on a status. Such a reply is `synthetic` with `X-Clockify-Emulator-Decision: model`. The body of a report is not for the model: a report that no recording covers stays a 501. Also a creation option. |

### Plan gates

With `refuse`, the header `X-Clockify-Emulator-Plan` names the lowest plan that has the feature.

| Case | Answer |
| --- | --- |
| A [recorded refusal of this request on `FREE`](../spec/model/plans.md#recorded-on-the-free-plan) | As recorded (`X-Clockify-Emulator-Evidence: recorded`) |
| Another plan, role or add-on token for it, another request of the feature, or a request that lacks two features | The same refusal as recorded for the feature, marked `inferred` |
| No recorded refusal of the feature, or recorded refusals that differ (billable rates) | A local 501 that names the feature and plan |

The twin reads the request: `billable: true` on a project create is refused on `FREE`, and an update only for a value that it changes. A project update on `FREE` must also send `isPublic: true`, or it is refused. An update that sends back a rate, break or custom field value that the record already has gets a local 501, because no recording shows the answer.

## Run a test without a key

Save the following as `workspace.test.mjs` and run `node --test workspace.test.mjs`.

```js
import assert from "node:assert/strict";
import test from "node:test";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

test("a member logs one hour", async (t) => {
    const local = createClockifyEmulator({ role: "member", rateLimit: false });
    t.after(() => local.close());
    const base = await local.listen();
    const response = await fetch(base + "/workspaces/" + local.workspaceId + "/time-entries", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ start: "2026-12-16T09:00:00Z", end: "2026-12-16T10:00:00Z", description: "Planning" }),
    });
    assert.equal(response.status, 201);
    const { id } = await response.json();
    assert.equal(local.state.entries.find((entry) => entry.id === id).description, "Planning");
});
```

The listener binds a free port on 127.0.0.1, and the URL includes `/api/v1`. Use a new emulator for each test. Assert on `local.state`, `local.fixtures` and `local.requests`. Extra `seed` records add projects, clients, tags, tasks, entries or custom fields.

Do not test your code against `createMockClockifyServer`, the older mock server: it accepts requests that Clockify refuses, such as a second tag with the same name. Use `seedWorkspace`, the same server with seeded records, only for what `createClockifyEmulator` does not have: the scenarios `dst` and `multiple-currencies`, and `reportRounding`. It does not follow all recordings: it refuses a member's report with amounts in other words than Clockify.

Seeded dates are relative to the UTC day of `now`. `seedWorkspace` and `createClockifyEmulator` pin `now` to `2026-12-16T12:00:00Z`. `createMockClockifyServer({ roleProfile })` without `roleProfile.now` reads the wall clock. A test that asserts dates passes `now`, for example `roleProfile: { matrix, role: "owner", now: "2026-12-16T12:00:00Z" }`. Here `matrix` is the content or the path of [`role-access-matrix.json`](https://github.com/apet97/clockify-ts-sdk/blob/main/spec/evidence/role-access-matrix.json), which the package does not contain. `seedWorkspace({ role, now })` needs no matrix.

## Choose fixtures

- Roles: `owner`, `team_manager`, `project_manager` or `member`, and in `createClockifyEmulator` also `admin`. The role matrix defaults to profile `a`.
- `scenarios`: `approved`, `locked`, `archived` and `required-custom-fields`, and in `seedWorkspace` also `dst` and `multiple-currencies`. Combinations are synthetic. A mock reply is no permission evidence for a real account.
- `multiple-currencies` has two one-hour billable entries on 2026-12-14 UTC: USD 10,000 and EUR 7,500 in minor units in summary and detailed reports. For weekly reports and server time zone or rounding behavior, use replay. See the [reports example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/report-query.mjs).
- `locked` with a `lockSchedule` of `fixed`, `weekly`, `monthly`, `older-than-months`, `older-than-weeks` or `older-than-days` tests one-minute boundaries. Use the returned cutoff. The observed offset stays across daylight-saving changes.
- `reportRounding` of `nearest-15`, `nearest-10`, `up-15` or `down-15`, with `rounding: true` in a summary or detailed request.
- `required-custom-fields` with `customFieldType`: `TXT` (default), `NUMBER`, `LINK`, `DROPDOWN_SINGLE`, `DROPDOWN_MULTIPLE` or `CHECKBOX`. The sample entry of the caller has a synthetic value, and a checkbox can be false. The dropdowns use the first choice or both. No link is opened.

The seeder accepts plain IDs and the checked workspace and user IDs of the SDK [domain module](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/domain.md). TypeScript catches an ID of the wrong kind. The testkit also works without the SDK.

The owner report fixture covers 36 recorded USD results of summary, detailed and weekly reports, with two pairs of billable and nonbillable entries and the measured limits of `HIDE_AMOUNT`.

## Capture and replay

```js
import { createClockifyEmulator, createRecorder, createReplay } from "@apet97/clockify115-testkit";

const local = createClockifyEmulator();
const url = (await local.listen()) + "/workspaces/" + local.workspaceId;
const recorder = createRecorder({ workspaceId: local.workspaceId, fetch });
try {
    await recorder.fetch(url);
} finally {
    await local.close();
}
const replay = createReplay(recorder.cassette());
console.log((await replay.fetch(url)).status);
replay.assertDone();
```

Recording needs an explicit transport. It keeps selected JSON fields, removes headers, replaces entity IDs and masks free text. Review a capture before you share it. For replay, supply the synthetic IDs and projected data. Requests must arrive in order and match method, path, query and body. Replay calls no network.
