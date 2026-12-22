# @apet97/clockify115-sdk

[![CI](https://img.shields.io/github/actions/workflow/status/apet97/clockify-ts-sdk/ci.yml?branch=main&label=CI)](https://github.com/apet97/clockify-ts-sdk/actions/workflows/ci.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/apet97/clockify-ts-sdk/codeql.yml?branch=main&label=CodeQL)](https://github.com/apet97/clockify-ts-sdk/actions/workflows/codeql.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/LICENSE)

**Reference docs:** <https://apet97.github.io/clockify-ts-sdk/>

Browse the [operation behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/) for recorded role checks, settings and API quirks.

- API behavior the specification does not state: <https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md>
- SDK Helper Cookbook: <https://github.com/apet97/clockify-ts-sdk/blob/main/docs/cookbook.md>
- Runnable examples: <https://github.com/apet97/clockify-ts-sdk/tree/main/wrapper/examples>
- [Offline workspace examples](https://github.com/apet97/clockify-ts-sdk/tree/main/examples#offline-workspace-examples)
- Per-resource method docs: <https://github.com/apet97/clockify-ts-sdk/tree/main/wrapper/docs/resources>
- Repo documentation index: <https://github.com/apet97/clockify-ts-sdk/tree/main/docs>
- Changelog: <https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/CHANGELOG.md>

TypeScript SDK for the [Clockify](https://clockify.me) REST API. It covers
all 175 operations of the API as `client.<resource>.<verb>()` methods in 33
resource modules, with typed requests and responses. It works from ESM and
CommonJS. It needs Node.js `>=22.13.0`.

| Feature | What it gives |
| --- | --- |
| `createClockifyClient()` | One-import factory with env-var fallback (`CLOCKIFY_API_KEY`, `CLOCKIFY_ADDON_TOKEN`) and no workaround casts |
| `clockifyDiagnostics()` | A no-network readiness receipt: auth, runtime, workspace ID, base URL overrides, warnings, next steps |
| Pagination | Per-resource `iterAll` and page-envelope `iterPages`. `iterPages` reads the `Last-Page` response header when the server sends it. |
| Webhooks | Signature verification (`Clockify-Signature` header), a typed receiver for Fetch and Node servers, signed test deliveries, a reader for deliveries Clockify could not complete |
| Observability | Automatic `User-Agent` and `X-Request-Id`, hooks (`beforeRequest`, `afterResponse`, `onError`, `onRetry`), a retry policy that reads `Retry-After` and `X-RateLimit-Reset` |
| Plan and role checks | `planGuard` refuses a call the workspace plan or settings would refuse, before it is sent; `checkRole` gives the measured answer for a role; `writeGuard` runs both for every write of a client |
| Safe updates | Update builders that carry every field Clockify resets when a PUT or PATCH leaves it out |
| Rate-limit resends | `runWrite` sends a write again only after Clockify's own 429 refusal, which Clockify answers before applying the write |

---

See the [MCP host compatibility guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/mcp-host-compatibility.md) for client setup and Reports App support.

## Table of contents

- [Install](#install)
- [Quick start](#quick-start)
- [Authentication](#authentication)
- [Resource modules](#resource-modules)
- [No-network diagnostics](#no-network-diagnostics)
    - [Live health check](#live-health-check)
- [Pagination](#pagination)
- [Error handling](#error-handling)
    - [Connection failures and aborts](#connection-failures-and-aborts)
    - [Error codes](#error-codes)
- [Retries](#retries)
- [Staying under the rate limit](#staying-under-the-rate-limit)
- [Timeouts and abort signals](#timeouts-and-abort-signals)
- [Per-request options](#per-request-options)
- [Operation receipts](#operation-receipts)
- [Safe updates](#safe-updates)
- [Plan and role checks](#plan-and-role-checks)
- [Lookups and the running timer](#lookups-and-the-running-timer)
- [Workspace capabilities](#workspace-capabilities)
- [Workspace intents](#workspace-intents)
- [Plan and apply](#plan-and-apply)
- [Workspace testkit](#workspace-testkit)
- [Workspace sync](#workspace-sync)
- [Workspace change feed](#workspace-change-feed)
- [Report queries](#report-queries)
- [Domain types](#domain-types)
- [Operation catalog](#operation-catalog)
- [Logging](#logging)
- [Custom fetch and proxies](#custom-fetch-and-proxies)
- [Webhooks](#webhooks)
- [Hooks and middleware](#hooks-and-middleware)
- [Idempotency keys](#idempotency-keys)
- [ESM and CommonJS](#esm-and-commonjs)
- [Bulk work](#bulk-work)
- [Supported runtimes](#supported-runtimes)
- [Changelog and issues](#changelog-and-issues)

---

## Install

```bash
npm install @apet97/clockify115-sdk
```

This is an unofficial community package. It is not affiliated with CAKE.com or
Clockify. The `-115` suffix keeps a distance from the trademark.

### Runtime support

The tested runtimes are Node.js >= 22.13 and Cloudflare Workers. The
`/create-client` and `/webhooks` entries bundle for browsers and for Workers
without `nodejs_compat`. Webhooks use Node `timingSafeEqual` when it exists.
Other runtimes compare all bytes of equal-length tokens with XOR.

## Quick start

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";

// Reads CLOCKIFY_API_KEY (or CLOCKIFY_ADDON_TOKEN) from env.
const client = createClockifyClient();

const tags = await client.tags.list({
    workspaceId: process.env.CLOCKIFY_WORKSPACE_ID!,
});

for (const tag of tags) console.log(tag.id, tag.name);
```

Use `createClockifyClient`. It takes at most one of `apiKey` and `addonToken`.
Without both, it reads the environment. It wraps `fetch` with `composedFetch`,
which adds `User-Agent` and `X-Request-Id`, and it applies your hooks and retry policy.

## Authentication

Clockify has two auth schemes. Use one, not both:

| Scheme                  | Header          | When to use                                                                                                            |
| ----------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Personal API key        | `X-Api-Key`     | Server scripts, CI, agents that act as you. Get the key in [Clockify profile settings](https://app.clockify.me/user/settings). |
| Marketplace addon token | `X-Addon-Token` | Code in a Clockify add-on that you wrote. The token comes from the install JWT.                                         |

`createClockifyClient` requires exactly one, at compile time and at runtime.
The discriminated-union type rejects both:

```typescript
const personal = createClockifyClient({ apiKey: "..." });
const addon = createClockifyClient({ addonToken: "..." });

// ❌ Compile error: both fields can't be set together.
const broken = createClockifyClient({ apiKey: "a", addonToken: "t" });
```

### Env-var fallback

Without both, the factory reads the environment:

| Env var                | Used as      | Precedence (priority)  |
| ---------------------- | ------------ | ---------------------- |
| `CLOCKIFY_API_KEY`     | `apiKey`     | 1 (highest)            |
| `CLOCKIFY_ADDON_TOKEN` | `addonToken` | 2                      |

Explicit options win. An empty env value counts as absent. If both env vars
are also unset, the factory throws.

```typescript
const client = createClockifyClient(); // reads env
```

`apiKey` and `addonToken` take any `Supplier<string>`: a string, a
`Promise<string>`, or a sync or async function. Use a function for a token that rotates:

```typescript
const client = createClockifyClient({
    apiKey: () => fetchTokenFromVault(),
});
```

### Service routing

`routing` selects a validated base URL per service from the
[H02-ROUTING-approved](https://github.com/apet97/clockify-ts-sdk/blob/main/spec/surface/service-routing-matrix.json) profile set.
It replaces the single `environment` or `baseUrl` override. Do not pass `routing`
together with either of them. An invalid `routing` value throws synchronously,
before the client exists.

The factory turns `routing` into a sparse base-URL map per service. The generated
runtime reads it for each operation. Precedence: `baseUrl` > `environment` > the
routing service URL > the `servers` override of the operation > the default host.
So a `custom` profile that names only `regular` leaves `reports` and `audit` on
their own routes.

The regional profiles (`eu`, `us`, `uk`, `au`), `subdomain` and `developer`
follow the base URLs that Clockify documents in the
[API URLs section](https://docs.clockify.me/#section/API-URLs) of the API docs and on
[Data regions](https://clockify.me/help/getting-started/data-regions): the regular API
at `https://{euc1|use2|euw2|apse2}.clockify.me/api/v1` and reports at the same host
under `/report/v1`, or under the workspace subdomain for a `subdomain` profile. They
need no acknowledgement; `acknowledgeUnconfirmedRegion` is still accepted and ignored.
Only the `global` profile has also been checked live. Choosing a data region needs
Pro or Enterprise. `custom` names URLs that Clockify does not document, so it still
needs `allowCustomHttpsHosts: true`.

An add-on should not pick a profile at all: the installation token's `backendUrl`
and `reportsUrl` claims name the workspace's own hosts
([Environments](https://dev-docs.marketplace.cake.com/clockify/build/environments-and-regions.html)).

`createClockifyClient` does not accept the `serviceBaseUrls` map of the generated
runtime. Use `routing`, so that host validation and the regional acknowledgement
always apply.

```typescript
import { createClockifyClient, type ClockifyRoutingOptions } from "@apet97/clockify115-sdk/create-client";

const routing: ClockifyRoutingOptions = { profile: "global" };
const client = createClockifyClient({ routing }); // auth from env
```

### Allowed hosts

A client sends its credential only over HTTPS and only to these hosts. So a
changed environment variable or config file cannot redirect it:

- `api.clockify.me`, `reports.api.clockify.me`, `auditlog-api.api.clockify.me`
  and `developer.clockify.me`;
- the regional hosts `euc1.clockify.me`, `use2.clockify.me`,
  `euw2.clockify.me` and `apse2.clockify.me`;
- a workspace subdomain with one label;
- loopback addresses, also over plain HTTP, for tests.

Pass `allowNonClockifyHttpsHost: true` only for a proxy you trust with the
credential. Plain HTTP stays rejected.

### Timeouts

By default, each generated attempt has 180 seconds for GET, HEAD and OPTIONS,
and 30 seconds for other methods. The deadline covers the headers and the typed
response body. Set `timeoutInSeconds` on the client, or use
`withRequestTimeout(seconds)` for one call. Give long reports more time. The SDK
stops reading a typed body above 32 MiB, and limits 429 bodies to 64 KiB.

For a raw response or a binary stream, set `boundedFetch` from
`@apet97/clockify115-sdk/bounded-fetch` as the client `fetch`. Its `deadlineMs`
lasts until the last decoded byte. A body above `maxResponseBytes` is cancelled
and raises `ResponseTooLargeError`. The defaults are 180 s for reads, 30 s for
writes and 32 MiB. `parseRetryAfterMs` takes seconds or a future HTTP date.

### Add-on scopes

`scopesForOperations` from `@apet97/clockify115-sdk/addon-scopes` lists the required
scopes. Also check `unreachable` and `unverified`. `OperationPolicy` gives TypeScript
the scope evidence and the effect of each operation. A required scope does not
prove that a role or plan permits the call.

### Advanced (custom auth, no auth)

For auth that is not a header (a mock client, custom OAuth, an add-on token from a JWT),
construct `ClockifyApiClient` directly:

```typescript
import { ClockifyApiClient } from "@apet97/clockify115-sdk";

const client = new ClockifyApiClient({
    apiKey: "...",
    auth: false, // or a custom AuthProvider / function
});
```

`createClockifyClient` rejects the generated `auth` option. The factory owns the
`apiKey` and `addonToken` pair and the env fallback. A second provider would make
the credential precedence ambiguous.

The generated client also accepts only one of `apiKey` and `addonToken`. Prefer
`createClockifyClient`: it adds the env fallback, request IDs, user-agent headers,
hooks and retry configuration.

### Authenticated raw requests

`ClockifyApiClient.fetch()` sends an authenticated request to an endpoint that
has no generated method. A relative target resolves against the configured base
path. An absolute string, a `URL` or a `Request` must have the same origin as that
base. The base resolves in the order `baseUrl`, `environment`, default, and is
validated before authentication. Non-loopback HTTP is always rejected. A
non-Clockify HTTPS host needs `allowNonClockifyHttpsHost: true`.

```typescript
const response = await client.fetch("workspaces/ws-id/example", {
    method: "PUT",
    body: JSON.stringify({ enabled: true }),
});
```

`init` overrides the properties of an input `Request`. The SDK keeps the others.

| Setting | Precedence, lowest to highest or first to last |
| --- | --- |
| Headers | input Request, client defaults, `init`, request options, SDK authentication. A caller cannot replace the configured auth header. |
| Signal | request options, then `init`, then input Request |
| Timeout | request options, then client options |
| Retries | request options, then client options, then two retries |

With `auth: false`, you can pass an add-on token in the request options of the
raw call. If a configured provider sends `X-Api-Key` or `X-Addon-Token`, that
scheme wins and the SDK removes the other Clockify auth header. The SDK also
checks the final merged headers, so an `auth: false` request cannot carry both
schemes. A query override replaces the existing value. An array becomes ordered
repeated values. An empty array removes the key.

`fetch()` returns the raw `Response`. So `timeoutInSeconds` limits only the wait
for the response headers. After `fetch()` resolves, the caller's abort signal
still cancels the body read (`response.text()`, `response.json()`, the stream).

By default, only `GET`, `HEAD` and `OPTIONS` retry, for status `408`, `429`,
`500`, `502`, `503` or `504`. The transport never sends a raw write again,
whatever the answer or the retry options (AM-4). To send one again after
Clockify's own rate-limit refusal, and after no other answer, wrap the call in
`runWrite`. See [Retries](#retries).

- The SDK validates retry and timeout controls before dispatch.
- A retryable body must be cloneable. The SDK builds one final `Request` template,
  checks that it can be replayed, and sends a fresh clone for each attempt.
- The SDK keeps the caller's abort reason. It cancels a retryable response body
  before the abort-aware backoff.
- Authenticated requests never follow redirects. `redirect: "follow"` is rejected.
- A 3xx answer is never retried. It raises `RedirectNotAllowedError` once
  (`err.name === "RedirectNotAllowedError"`, with `.status` and `.location`).

## No-network diagnostics

`clockifyDiagnostics()` gives a local readiness receipt before you construct a
client. It does not contact Clockify. It never returns raw tokens. It reports auth
values only as configured or redacted. Then use `client.health()` for the first live
credential check.

```typescript
import { clockifyDiagnostics, clockifyHealth, createClockifyClient } from "@apet97/clockify115-sdk";

const diagnostics = clockifyDiagnostics();
if (!diagnostics.ok) {
    console.error(diagnostics.readiness, diagnostics.next);
    process.exit(1);
}

const client = createClockifyClient();
const health = await clockifyHealth(client);
```

The receipt has `checks`, `warnings` and `next` fields for runbooks and support
bundles. It checks `CLOCKIFY_API_KEY`, `CLOCKIFY_ADDON_TOKEN`,
`CLOCKIFY_WORKSPACE_ID`, Node.js 22.13+ and base URL overrides, with no network traffic.

### Live health check

`clockifyHealth(client)` sends one current-user request. It checks connectivity
and authentication, measures latency, and reads the server `Date` header when it
exists. It does not throw. Check `ok`, then read `user`, `latencyMs`,
`serverTime` or `error`. `ok` means a 2xx answer. `userState` says whether the
answer named a user: `identified`, or `unavailable` (for example, an empty 204).
`client.health()` is a shortcut for the same check.

The check does not confirm access to `CLOCKIFY_WORKSPACE_ID`. To verify the pinned
workspace, send a separate workspace-scoped request, as the compile-checked
[first health-check example](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/first-health-check.ts) does.

## Resource modules

There is one sub-client for each OpenAPI tag (33 modules). The table shows the name shapes.

| Cohort              | Modules                                                                                                                                                                                                                                                                     | Verbs                                                                                       |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Pure CRUDL          | `tags`, `clients`, `projects`, `tasks`, `holidays`, `sharedReports`, `timeOffPolicies`, `userGroups`, `webhooks`, `expenses`, `expenseCategories`                                                                                                               | `list`, `create`, `get`, `update`, `delete` (only the verbs the API supports)               |
| CRUDL + action      | `expenseCategories.archive`                                                                                                                                                                                                          | + an action verb                                                                            |
| Partial CRUDL       | `timeEntries`, `invoiceItems`, `invoicePayments`, `balanceAssignment` (`create` / `update` / `delete` / `get`, no top-level list)                                                                                                                                                                                                                            | Limited to what the API actually exposes (e.g. no top-level workspace LIST for timeEntries) |
| Workflow verbs      | `approvals` (`submit` / `resubmit` / `updateStatus`), `timeOff` (`submit` / `withdraw` / `changeTimeOffRequestStatus`, the last operationId-derived), `scheduling` (`publish` / `copy` / recurring family)                                                                                                              | State-machine verbs that match upstream semantics                                           |
| Mixed               | `invoices` (CRUDL + `filter` / `duplicate` / `export` / `updateStatus`), `reports` (`attendance` / `detailed` / `summary` / `weekly`)                                                                                                                                       | CRUDL plus workflow actions; reports use family-name verbs                                  |
| Scoped naming       | `customFields` (`listForWorkspace` / `listForProject` / etc.)                                                                                                                                                                                                               | The module covers two surfaces; suffix disambiguates                                        |
| OperationId-derived | `files.uploadImage`, `expenseReport.generateDetailedReportV1`, per-user `workspaces.updateUser*`, plus a handful of action verbs inside the stamped modules (`timeEntries.deleteMany`, `scheduling.changeRecurringPeriod`, `webhooks.getWebhookEventStatusesWithLatestLog`) | Already verb-noun; rename buys nothing                                                      |

All 175 generated SDK operations are listed in
[`docs/resources/`](https://github.com/apet97/clockify-ts-sdk/tree/main/wrapper/docs/resources), one page per module.

## Pagination

Clockify list endpoints accept `page` (1-based, default 1) and
`page-size` (default 50). Responses are bare JSON
arrays. Most paginated endpoints emit a `Last-Page` header the wrapper
consumes as an authoritative end-of-pages signal.

### `iterAll` — for "give me every record"

A scoped `Workspace` exposes `iterProjects` / `iterTags` /
`iterClients`, which wrap `iterAll` with the `workspaceId` and the
fetcher wired for you — no `.bind` ritual:

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";

const ws = createClockifyClient().workspace("...");

for await (const project of ws.iterProjects({})) {
    console.log(project.name);
}
```

`iterAll(fetcher, baseRequest, options?)` follows `Last-Page`. Without a valid header,
a full page triggers another request. `pageSize` defaults to 50 and `startPage` to 1.
A `pageSize` above 200 throws a `RangeError`. That limit is the SDK's: Clockify
[answered larger pages](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#lists)
on the time-entry, project, client and tag lists.
Every walk has a 5,000-request safety limit (`MAX_WALK_PAGES`).
If another page is needed, the walk throws `IncompletePagesError`. A `maxPages` of 5,000 or less
permits truncation and calls `onTruncated` when more pages remain.
A page with `Last-Page: false` and fewer rows than `pageSize` does not stop the walk, but rows may be missing.
The walk calls `onPartialPage` for it, and `paginatedList(...).collect()` sets `partial: true`. Throw in
`onPartialPage` before you delete the records that a list does not show. No recording shows such a page.

`iterPages` checks reported positions and remembers at most 5,000 page fingerprints.
Inspect `reason.kind` for `skipped-page`, `repeated-page` or `page-limit`. A repeat
also matches `RepeatedPageError`. Earlier rows may already have reached the caller.
Import the error classes and `PageIntegrityReason` from `@apet97/clockify115-sdk/iter`.

For workspace display settings, `workspaceProfile(client, workspaceId)` from
`@apet97/clockify115-sdk/workspace-profile` reads the current user and workspace.
It names the source of each fallback value and reports unknown facts as unknown.

For a resource without a scoped iterator, or to walk across workspaces, call
`iterAll` with a bound fetcher:

```typescript
import { createClockifyClient, iterAll } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const listProjects = client.projects.list.bind(client.projects);

for await (const project of iterAll(listProjects, { workspaceId: "..." })) {
    console.log(project.name);
}
```

> `.bind(client.projects)` keeps the implicit `this` and the full type
> signature. A bare reference loses `this`. An arrow wrapper loses type inference.

### `wrapResource` — scope a resource module directly

A scoped `Workspace` builds `ws.tags`, `ws.projects` and the other sub-clients
with `wrapResource`. It adds `workspaceId` to the first argument of each call.
Call `wrapResource` yourself to get the same behavior on a bare resource client,
or on any object whose methods take one request object:

```typescript
import { createClockifyClient, wrapResource } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const tags = wrapResource(client.tags, "...");

// workspaceId is injected automatically — no need to repeat it.
const list = await tags.list({});
```

Scoping supplies only `workspaceId`. A call such as `ws.projects.create({ name })`
still needs its project fields. The scoped value replaces an explicit
`workspaceId` in the request, as in `Workspace`.

### Expense date filtering

The Clockify expense-list route ignores `start` and `end`. Do not send them. Use
`listExpensesFiltered`. It walks the typed `{expenses:{expenses:[...]}}` envelope
across bounded pages. It applies inclusive bounds on the client: a date, or
RFC3339 with up to nine fractional digits and an explicit `Z` or offset. It
returns a warning and lossless continuation metadata:

```typescript
import { createClockifyClient, listExpensesFiltered } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const result = await listExpensesFiltered(
    client.expenses.list.bind(client.expenses),
    { workspaceId: "..." },
    {
        start: "2026-06-01",
        end: "2026-06-30T23:59:59Z",
        limit: 100,
        pageSize: 50,
        maxPages: 20,
    },
);

console.log(
    result.items,
    result.warnings,
    result.meta.nextPage,
    result.meta.nextOffset,
    result.meta.nextMaxPages,
);
```

`limit` caps the total returned records. `pageSize` sets each wire request.
When `Last-Page` is present, it decides. Without it, the helper uses the page
length and the required `maxPages` bound. To resume, pass `meta.nextPage`,
`meta.nextOffset` and `meta.nextMaxPages`. The offset keeps the records when the
limit stops inside a filtered page. The continuation page bound stays runnable
near the supported ceiling.

### `iterPages` — for per-page envelopes

```typescript
import { iterPages } from "@apet97/clockify115-sdk";

const listTags = client.tags.list.bind(client.tags);

for await (const { items, page, hasNextPage } of iterPages(
    listTags,
    { workspaceId: "..." },
    { pageSize: 100 },
)) {
    console.log(`page ${page}: ${items.length} tags (more: ${hasNextPage})`);
    if (!hasNextPage) break;
}
```

### `paginatedList` — a single passable handle

`paginatedList(fetcher, baseRequest, options)` wraps `iterAll` and `iterPages`
in one value. Return it from a function or store it, then iterate, collect or
page through it later:

```ts sdk-include=paginated-list-basic.ts
import { createClockifyClient, paginatedList } from "@apet97/clockify115-sdk";

async function main(): Promise<void> {
    const client = createClockifyClient();
    const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID!;

    const allProjects = paginatedList(
        client.projects.list.bind(client.projects),
        { workspaceId },
        { pageSize: 50 },
    );

    for await (const project of allProjects) {
        console.log(project.name);
    }

    const first100 = await allProjects.toArray({ limit: 100 });
    console.log(`first ${first100.length} projects`);

    for await (const page of allProjects.pages()) {
        console.log(`page ${page.page}: ${page.items.length} items (more: ${page.hasNextPage})`);
        if (!page.hasNextPage) break;
    }
}
```

Use `iterAll` when you have a bound method. Use `paginatedList` when you
need one value to pass around and call `.toArray()` on later.

### Manual loop

```typescript
for (let page = 1; ; page++) {
    const records = await client.users.list({
        workspaceId: "...",
        "include-roles": false,
        page,
        "page-size": 50,
    });
    if (records.length === 0) break;
    for (const u of records) handle(u);
    if (records.length < 50) break;
}
```

## Error handling

Every non-2xx throws a typed error:

| Class                     | Status | When                                                              |
| ------------------------- | ------ | ----------------------------------------------------------------- |
| `ClockifyApiError`        | (any)  | Base. Carries `statusCode`, `body`, `rawResponse`, `cause`.       |
| `BadRequestError`         | 400    | Malformed request body / query.                                   |
| `UnauthorizedError`       | 401    | Missing or invalid `X-Api-Key` / `X-Addon-Token`.                 |
| `ForbiddenError`          | 403    | Authenticated but not permitted.                                  |
| `NotFoundError`           | 404    | Resource doesn't exist or doesn't belong to this workspace.       |
| `MethodNotAllowedError`   | 405    | Wrong verb (rare).                                                |
| `ConflictError`           | 409    | Conflict with the record's state. A duplicate name answers 400.   |
| `RateLimitError`          | 429    | Rate limit exceeded. Carries `retryAfterMs` + `rateLimitResetAt`. |
| `InternalServerError`     | 500    | Upstream failure.                                                 |
| `ServiceUnavailableError` | 503    | Backend overloaded or maintenance.                                |
| `ClockifyApiTimeoutError` | —      | `timeoutInSeconds` elapsed before a response.                     |
| `AddonTokenRestrictionError` | 401 | Add-on-token request hit an endpoint outside the add-on token's reach (body says "API is not accessible"), regardless of manifest scopes. Map a raw add-on-token 401 with `mapAddonTokenRestriction`; API-key 401s stay raw. |

The error contract is `code` (from `classifyClockifyError`, see
[Error codes](#error-codes)) and `body` (the raw server response). Match on them
for retry logic, error routing and user messages. `message` is a generic
generated string (`"BadRequestError\nStatus code: 400"`). It does not change with
the failure reason. Use it only for debugging.

HTTP error classes and SDK timeouts share a `Symbol.for` marker per class across
compatible ESM and CommonJS builds in the same JavaScript agent. An object with
only a matching status or name fails the HTTP error guards. Code with access to
the symbol registry can forge a marker on purpose.

If the SDK cannot read an HTTP error body, `rawResponse` keeps the status and
headers (`Retry-After` included), and `cause` holds the read failure. Caller
cancellation and the request timeout still take precedence.

Use `instanceof` to handle a specific class:

```typescript
import {
    ClockifyApiError,
    NotFoundError,
    RateLimitError,
    promoteApiError,
    getRequestIdFromError,
} from "@apet97/clockify115-sdk";

try {
    await client.tags.get({ workspaceId: "...", tagId: "deleted-tag-id" });
} catch (raw) {
    // 429/409/500/503 are not in the OpenAPI spec per endpoint, so
    // the generated client throws the base ClockifyApiError. `promoteApiError` swaps
    // it for the matching subclass when one exists.
    const err = promoteApiError(raw);
    if (err instanceof NotFoundError) console.log("tag is gone");
    else if (err instanceof RateLimitError) await sleep(err.retryAfterMs ?? 1000);
    else if (err instanceof ClockifyApiError) {
        console.error(
            `request ${getRequestIdFromError(err)} failed with ${err.statusCode}:`,
            err.body,
        );
        throw err;
    }
}
```

`getRequestIdFromError` returns the `X-Request-Id` that the server echoes. If the
server does not echo it, the function returns the `x-amz-cf-id` correlation ID.
Clockify sends the second header, so logs get a server correlation value. The
helper does not claim that the request ID was echoed.

`promoteApiError(err)` returns a value that it does not recognize unchanged, so
you can add it to any catch. The type guards `isClockifyApiError`,
`isRateLimitError`, `isConflictError`, `isInternalServerError` and
`isServiceUnavailableError` narrow without a new error object. They classify by
status, so they also match the base `ClockifyApiError`. Only a promoted
`RateLimitError` has `retryAfterMs` and `rateLimitResetAt`.
`getRateLimitFromError(err)` reads the same window from an unpromoted error.

```typescript
try { await client.tags.list({ workspaceId }); }
catch (err) {
    if (!isClockifyApiError(err)) throw err; // a timeout (isConnectionError) or not from the SDK
    if (isRateLimitError(err)) {
        const resetAt = getRateLimitFromError(err)?.resetAt;
        await sleep(resetAt != null ? Math.max(0, resetAt.getTime() - Date.now()) : 1000);
    }
    logger.error({ status: err.statusCode, requestId: getRequestIdFromError(err) });
}
```

`getRateLimitFromError` reads the window from a failed request. `getRateLimit`
reads it from the headers that `withResponse` returns. Both find only the headers
that Clockify sends, and Clockify documents none. No response in the evidence of
this project has an `X-RateLimit-*` header. A 429 on a production Trial-plan
workspace had no `Retry-After` and no `X-RateLimit-*`. So expect `undefined`.
Keep to the documented plan rate (20 requests a second on TRIAL, BASIC, STANDARD
and PRO). When no window is given, the client retry backs off exponentially:

```typescript
import { createClockifyClient, withResponse, getRateLimit } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const result = await withResponse(client.tags.list({ workspaceId: "..." }));
const rl = getRateLimit(result.headers);

if (rl.remaining !== undefined && rl.remaining < 5) {
    console.warn(`${rl.remaining}/${rl.limit} requests remaining; resets at ${rl.resetAt}`);
}
```

### Connection failures and aborts

A non-HTTP failure has one of three forms:

| Value | Cause | Caller action |
| ----- | ----- | ------------- |
| `ClockifyConnectionError` after `promoteApiError` | The underlying `fetch` failed before getting a response (DNS, TLS, ECONNRESET, `TypeError: fetch failed`), or the connection dropped while the body of a 2xx was read (`TypeError: terminated`). In the second case `statusCode` and `rawResponse` keep the status the server sent. | Retry with backoff; surface as an offline state. Check `classifyWriteOutcome` before repeating a write. |
| The exact `AbortSignal.reason` (`AbortError` for a default `controller.abort()`) | The caller cancelled the operation. | Do not retry. |
| `ClockifyApiTimeoutError` | The request exceeded `timeoutInSeconds`. Clockify may still have done it. | Repeat a read with backoff. Check `classifyWriteOutcome` before repeating a write. |

```typescript
import {
    createClockifyClient,
    isAbortError,
    isConnectionError,
    promoteApiError,
} from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const controller = new AbortController();

try {
    await client.tags.list({ workspaceId }, { abortSignal: controller.signal });
} catch (err) {
    const e = promoteApiError(err);
    if (isAbortError(e)) return; // default abort reason or promoted abort
    if (isConnectionError(e)) { // a failed connection or the client's timeout
        // This is a read: back off and repeat it, or fail fast.
    }
    throw e;
}
```

`isConnectionError` is true for each error that `classifyClockifyError` calls
`connection_error`: a failed connection, a lost body and `ClockifyApiTimeoutError`.
`isClockifyApiError` is false for a timeout, because the timeout has no reply. A
handler that catches Clockify's failures asks both.

Repeat only a read after such an error. Clockify may have done a write whose
answer was lost: ask [`classifyWriteOutcome`](#classifying-write-outcomes), and
read the record back unless it says `definitely-failed`.

The generated request keeps `signal.reason` unchanged. `isAbortError` knows the
default `AbortError` shape and `ClockifyAbortError`. After
`controller.abort(customReason)`, compare the caught value with
`controller.signal.reason`. Without the signal, a custom value cannot be identified
as an abort.

### Error codes

`classifyClockifyError(err)` gives the stable recovery codes that the CLI and MCP use:

```typescript
import { classifyClockifyError } from "@apet97/clockify115-sdk";

try {
    await client.tags.create({ workspaceId, name });
} catch (err) {
    const classified = classifyClockifyError(err);
    if (!classified) throw err;

    if (classified.code === "rate_limited" && classified.retryable) {
        // back off, then retry
        return;
    }

    console.error(classified.code, classified.recovery);
    throw err;
}
```

`classifyClockifyError` returns `{ code, recovery, retryable, statusCode?,
serverCode?, message }`. The stable `code` comes from
`spec/surface/error-codes.json`. `serverCode` keeps the Clockify body code.

`getStableErrorCode(err)` returns only the stable code. `getErrorCode(err)`
returns the Clockify body code:

```typescript
import { getErrorCode, isClockifyApiError } from "@apet97/clockify115-sdk";

try {
    await client.tags.create({ workspaceId, name });
} catch (err) {
    // Clockify sends `code` as a JSON number; `getErrorCode` returns its
    // string form. 501 is the catch-all validation code, which a duplicate
    // name lands on — check the message to tell duplicates from other 501s.
    if (isClockifyApiError(err) && getErrorCode(err) === "501") {
        // graceful dedup
        return;
    }
    throw err;
}
```

`getErrorCode` reads `body.code`, then `body.error.code`. It returns `undefined`
when both are absent.

## Retries

By default the SDK retries GET, HEAD and OPTIONS up to **2 times** on 408, 429,
500, 502, 503 or 504. It uses `Retry-After` or `X-RateLimit-Reset` when present.
Otherwise the delay starts at 1 s and doubles up to 60 s with ±20% jitter.

By default the transports never send a write again (AM-4). A timeout, a lost
connection, a 5xx or a 429 ends the write there. Adding a status to
`retryableStatusCodes` does not change that. A write is sent again in two cases:

- Clockify refused it for its own rate limit, and the caller is `runWrite`,
  `resendRefusedWrite` or a helper that uses them (see
  [After a write is answered 429](#after-a-write-is-answered-429)).
- You opted in with `retryMutationMethods`, or with `PUT` or `DELETE` in
  `retryPolicy.retryableMethods`, and the behaviour model has evidence that a
  repeat is harmless for the caller's token type: an observed `safe` repeatSafe
  claim, measured by sending the write twice in the developer workspace. Such a
  write is retried like a read, also after a 429 or a 5xx.

Operations measured `unsafe` (a time entry, expense or invoice create,
`invoiceItems.delete`, `balanceAssignment.updateBalanceAssignment`) are never
repeated by the transports. If a repeated attempt fails, `classifyWriteOutcome`
reads the call as `possibly-committed`. A raw `client.fetch` write is never
repeated by the transport.

A connection that drops while the SDK reads a 2xx body is also a transport
failure. A `GET`, `HEAD` or `OPTIONS` is then sent again, as after a failure
before the response headers. It uses the same budget as the status retries:
`maxRetries`, or the `maxRetries` of a `retryPolicy`. While a retry remains,
`composedFetch` reads the body of a typed call ahead. A read whose 2xx body
outlasts `timeoutInSeconds` is also sent again.

Neither retry layer sends a `PUT` or `DELETE` again after a 2xx status, with or
without the opt-in. The 2xx says that the server applied it. This holds whatever
ends the call after the status: a cut body, a timeout while an `afterResponse`
hook runs, or a timeout while the body is read. A cut rejects as a connection
error that keeps the status. A timeout rejects with `ClockifyApiTimeoutError`,
whose `statusCode` keeps the 2xx. Both classify as `possibly-committed`. The SDK
never reads ahead a body that it returns as a stream, from `client.fetch()` or a
binary operation. A cut there is the caller's own read error.

Both retry layers take the same opt-in for PUT and DELETE. It applies only to
operations with observed harmless-repeat evidence:

- For generated methods, `retryMutationMethods: true` on the client or on one request.
- For `composedFetch`, `"PUT"` or `"DELETE"` in `retryPolicy.retryableMethods`.

Neither layer retries `POST` or `PATCH`, whatever the options. `POST` or `PATCH`
in `retryPolicy.retryableMethods` throws synchronously.

When you pass `retryPolicy`, `false` included, the factory sets the client-level
`maxRetries` of the generated client to `0`. A policy object uses the
`composedFetch` retry layer. `false` turns that layer off too. A positive
per-request `maxRetries` overrides the client setting and can turn generated
retries on again, so do not combine it with `retryPolicy`. To use the generated
`maxRetries` option, omit `retryPolicy`.

### Override

```typescript
const client = createClockifyClient({
    retryPolicy: {
        maxRetries: 5,
        initialDelayMs: 500,
        maxDelayMs: 30_000,
        jitter: 0.3,
        retryableStatusCodes: [500, 502, 503, 504],
        retryableMethods: ["GET", "HEAD", "OPTIONS"],
    },
});
```

### After a write is answered 429

Clockify's own rate-limit refusal, a 429 whose body `message` is
`Too many requests!` or `Too many requests`, comes before the write is applied.
`runWrite` sends such a write again:

- It waits the refusal's `Retry-After` (at most 60 s), or else 1 s doubled per
  resend up to 10 s, plus a random jitter of up to half that wait.
- It resends at most 10 times (`rateLimitRetries`; 0 sends once).
- `beforeResend` runs before each resend. Check a job's lease or fence there, and
  check that the record that the body was built from has not changed;
  what it throws ends the write. `signal` ends a wait.
- A start or a stop of a timer and the delete of an invoice line do not name the
  record that they change (see [`currentRecord`](#operation-catalog)). Read that
  record in `beforeResend`, or send the write once with `rateLimitRetries: 0`.
- A write refused on every send is `refused` with reason `rate-limited`. Nothing
  was applied, so you can send it later. For a start, a stop or a line delete,
  read the record again first.

A 429 with any other body, a timeout and a 5xx are never resent: the write may
have been applied. `runWrite` reports them as `possibly-committed`. Read the
record back before you decide.

```typescript
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";

const result = await runWrite(() => client.tags.update(request), {
    beforeResend: () => lease.check(), // throws when this worker lost the job
});
if (result.status === "refused" && result.reason.kind === "rate-limited") {
    // Refused every time: nothing was applied. Send it in a later run.
} else if (result.status === "possibly-committed") {
    // Another 429, a timeout or a 5xx: read the tag back before sending again.
}
```

`resendRefusedWrite(send, options)` from the same entry is the loop alone: it
resolves with the write's value or rejects with the last error. Plan `apply` and
`reconcile`, `stopRunningEntry`, the CLI batch command, the MCP write tools and
the add-on SDK use it. `isClockifyRateLimitRefusal(error)` from
`@apet97/clockify115-sdk/errors` tells Clockify's own refusal from any other 429.

### Disable

```typescript
const client = createClockifyClient({ retryPolicy: false });
```

### Custom delay

```typescript
const client = createClockifyClient({
    retryPolicy: {
        computeDelay: (attempt, response) => {
            // Replaces the built-in delay, Retry-After handling included:
            // the header is either whole seconds or a date.
            const header = response?.headers.get("Retry-After")?.trim();
            if (header) {
                const wait = /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
                if (wait >= 0) return Math.min(wait, 60_000);
            }
            return Math.min(1000 * 2 ** attempt, 30_000);
        },
    },
});
```

### Per-request override

```typescript
await client.tags.list({ workspaceId: "..." }, { maxRetries: 0 });
```

### Classifying write outcomes

`classifyWriteOutcome(err)` classifies a failure without sending another request.

| Classification | When to expect it |
| --- | --- |
| `"possibly-committed"` | Any answered write: a 429 (with or without Clockify's rate-limit message), another 4xx, a 3xx or 5xx; also a timeout or abort after dispatch, a lost connection, or an oversized or unreadable answer. Read the record back. |
| `"definitely-failed"` | Proof the call never went out (for example a known connect failure or a timeout before dispatch). An answered write, a 429 or other 4xx included, is never `definitely-failed` (AM-4). |
| `"unknown"` | An error the SDK cannot classify. Investigate before sending another write. |

`isClockifyRateLimitBody` tells a Clockify 429 from a proxy 429, such as
`Rate exceeded`. A Clockify 429 is complete valid UTF-8 JSON within 64 KiB: an
object whose own `message` is exactly `Too many requests!` or `Too many requests`.
`classifyWriteOutcome` calls either kind `possibly-committed`, because it looks
at one answer. `runWrite` resends a write after Clockify's own 429 and reports a
write refused every time as `refused`; another 429 is `possibly-committed` with
cause `rate-limited`. An empty 404 after `workspaces.addLimitedUsersWithInfo`
can also mean that the member was added. Read back the member before you act.

Known Node connection failures such as `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`,
`UND_ERR_CONNECT_TIMEOUT` and refused certificate codes can prove that nothing
was sent. A reset, an unknown connection code or a missing code leaves the write
uncertain. See [queue timeouts](#staying-under-the-rate-limit) for the pacer exception.

Save a unique marker before you create a record. `runWrite` from
`@apet97/clockify115-sdk/write-outcome` calls the write function, calls it again
only after Clockify's own rate-limit refusal, and returns
`created`, `refused` or `possibly-committed`. A typed create that returns a new
record needs a nonblank string `id`. For a custom promise, give `extractId` for
another shape, or `extractId: false` for a write without an ID.

```typescript
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";

const result = await runWrite(() => client.timeEntries.create({ workspaceId, body }));
if (result.status === "possibly-committed") {
    console.warn("Check the saved marker before continuing.", result.cause);
}
```

To search for the marker, give `readBack` or call `resolveUncertainWrite`. A
search reports `found`, `absent` or `unreadable`. Only a complete search proves
absence. The SDK checks an empty search once more. It never sends the write
again. `createClockifyLag` from `@apet97/clockify115-sdk/lag` gives bounded waits
for delayed records and stale rates. In tests, set `scale: 0` to keep the reads
and skip the waits. For a time entry from this run, pass
`settlement: { kind: "current-run-time-entry", writtenAt, writeDeadlineMs }`. The
first search then waits twice the write deadline after the uncertain answer.

## Staying under the rate limit

The SDK can retry a read after a 429. A write is sent again only by `runWrite`,
and only after Clockify's own rate-limit refusal. Any other 429 may follow an
applied write, so check the record first. A bulk job with `mapBounded`, concurrency 4 and 100 ms latency sends about
40 requests per second. That is twice the rate measured with a Trial key.

`createRequestPacer` spaces requests evenly, so a job stays under the limit and
gets no 429s. To use it, pass its `fetch` to the client. Use it for imports,
exports, syncs and other jobs that send many requests to one workspace. Single
interactive calls do not need it.

```typescript
import { createClockifyClient, createRequestPacer, mapBounded } from "@apet97/clockify115-sdk";

const workspaceId = "your-workspace-id";
const names = ["Acme", "Globex", "Initech"];

const pacer = createRequestPacer({
    requestsPerSecond: 15,
    onWait: ({ waitedMs }) => {
        if (waitedMs > 5_000) console.warn(`waited ${waitedMs} ms for a request slot`);
    },
});
const client = createClockifyClient({ apiKey: process.env.CLOCKIFY_API_KEY!, fetch: pacer.fetch });

const { ok, failures } = await mapBounded(names, (name) => client.clients.create({ workspaceId, name }), {
    concurrency: 4,
});
console.log(ok.length, failures.length, pacer.stats());
```

How it behaves:

- Requests start at least `1000 / requestsPerSecond` ms apart, measured between the calls to
  the upstream `fetch`. The pacer reads the clock in the same synchronous step that makes the
  call. So a late timer on a busy event loop, or a busy turn between the slot and the call, cannot
  make two requests start closer. Idle time is not saved, so an idle pacer does not release a burst.
- The queue holds up to 5,000 requests. A full queue rejects the next request before dispatch.
- Every attempt waits for a slot, the SDK's own retries included. The pacer never retries anything
  and does not change the retry settings.
- After a 429 answer it halves its rate for `cooldownMs` (default 30000), then restores it. A
  request that is waiting when the cooldown ends goes at the full rate.
- A request still waiting for its slot rejects with its signal's reason as soon as the signal aborts,
  and takes no slot.
- Queue time counts against `timeoutInSeconds`. Allow time for the wait.
  A timeout before dispatch is `"definitely-failed"` when the client sees the
  pacer's unsent mark. With `retryPolicy` the pacer receives a copy. The client
  cannot see the mark on that copy, so the outcome stays `"possibly-committed"`.
  A frozen request also cannot carry the mark.
- `onWait` receives each request's local queue time as it leaves the queue, and `stats()` returns
  `started`, `waiting`, `waitedMs`, `maxWaitMs`, `rateLimited` and the `requestsPerSecond` in
  force. The `durationMs` that hooks report includes the queue time, because the pacer sits inside
  the client's `fetch`; subtract `waitedMs` to get the time spent upstream.
- It uses only timers and `AbortSignal`, so it runs in Node, Bun, Deno and Workers. It paces one
  process or isolate: two processes with a pacer each send twice the rate.

Rates to start from:

| Credential | Limit | `requestsPerSecond` | Evidence |
| --- | --- | --- | --- |
| API key, Trial workspace | 20 requests per second, reads and writes counted together | 15 | Measured against production: a steady 20/s drew 4-11% 429s, 15/s drew none, and the 429s carried no `Retry-After` or `X-RateLimit-*` header. |
| Add-on token | 50 requests per second per add-on per workspace | 40 | Documented by Clockify; not measured. 40 leaves a margin close to the Trial one (80% of the limit against 75%). |
| API key, paid plans | Not measured | 15 | Start from the Trial figure and raise it while `stats().rateLimited` stays 0. |

Share one pacer per workspace. Every client, worker and helper that calls the same workspace
with the same credential passes the same `pacer.fetch`. Two pacers at 15/s send 30/s. The Trial
probe used one key on one workspace. So it did not measure whether the limit counts per key or
per workspace. Clockify documents the add-on limit per workspace.

With `mapBounded`, concurrency caps the requests in flight and the pacer caps how many start each
second. A job runs at about the smaller of concurrency / latency and `requestsPerSecond`. A
concurrency of rate × latency is enough: 15/s × 0.1 s = 1.5, so the default 4 covers it. More
concurrency adds no throughput. The extra calls wait in the pacer queue, and that wait counts in
their latency and their `timeoutInSeconds`.

## Timeouts and abort signals

```typescript
const client = createClockifyClient({ timeoutInSeconds: 10 });

const ctrl = new AbortController();
setTimeout(() => ctrl.abort(), 5000);

await client.projects.list(
    { workspaceId: "..." },
    { timeoutInSeconds: 3, abortSignal: ctrl.signal },
);
```

A timeout throws `ClockifyApiTimeoutError`. A caller abort rejects with the exact
`reason` of the signal, a custom `Error` or a primitive included. So you can tell
a cancellation from an SDK timeout.

### Whole-operation deadlines

`timeoutInSeconds` starts when the client gives a request to `fetch`. So the wait in
a [request pacer](#staying-under-the-rate-limit) queue counts against it. Async
suppliers of headers, credentials (`authProvider`) and the base URL run before
that. Only the abort signal limits them. For a deadline from the call to the
parsed result, pass `AbortSignal.timeout(ms)`, combined with your own signal if you have one:

```typescript
const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);

await client.projects.list({ workspaceId: "..." }, { abortSignal: deadline });
```

The deadline rejects with the `TimeoutError` of the signal. The caller's abort
rejects with its own reason. When each attempt of a retried request needs its own
limit, also keep `timeoutInSeconds`.

### `timeoutMs` shorthand

JavaScript APIs such as `setTimeout(ms)` and `AbortSignal.timeout(ms)` use
milliseconds. The generated per-call option is `timeoutInSeconds`. Convert:

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";

const client = createClockifyClient();

// 5-second timeout, expressed two equivalent ways:
await client.tags.list({ workspaceId }, { timeoutInSeconds: 5 });
await client.tags.list({ workspaceId }, { timeoutInSeconds: 5_000 / 1_000 });

// Or define a one-line helper at your call site if you prefer ms:
const ms = (n: number) => ({ timeoutInSeconds: n / 1_000 });
await client.tags.list({ workspaceId }, ms(5_000));
```

`RequestOptions` has no `timeoutMs` field. A second field for the same value
would make it unclear which one wins when both are set.

## Per-request options

The generated client takes per-call options as its last argument
(`maxRetries`, `timeoutInSeconds`, `abortSignal`, `queryParams`, `headers`). The
`request-options` subpath gives them a stable public type and small builders, so
you do not use generated internals:

```typescript
import {
    createClockifyClient,
    requestOptions,
    withHeaders,
    withRequestTimeout,
} from "@apet97/clockify115-sdk";

const client = createClockifyClient();

await client.tags.list(
    { workspaceId },
    requestOptions({
        ...withRequestTimeout(10),
        ...withHeaders({ "X-Request-Id": "tags-page-1" }),
    }),
);
```

`ClockifyRequestOptions` has no `addonToken`. Set auth on the client, not on a
call. Header values become strings. `withRequestTimeout` rejects a timeout that
is not positive. `withIdempotencyKey` rejects an empty key (see
[Idempotency keys](#idempotency-keys)).

## Operation receipts

`toOperationReceipt()` wraps a generated call in the receipt fields that the CLI
and MCP return: `status`, `headers`, `requestId`, `rateLimit`, `changed`,
`warnings` and `next`. Errors still throw:

```typescript
import { createClockifyClient, toOperationReceipt } from "@apet97/clockify115-sdk";

const client = createClockifyClient();

const receipt = await toOperationReceipt(client.tags.list({ workspaceId }), {
    action: "tags.list",
    changed: false,
    next: ["Use iterAll for a full paginated walk."],
});

console.log(receipt.status, receipt.requestId, receipt.data);
```

Catch an error and call `toOperationErrorReceipt()` to get an error receipt with
a stable `code`, a `retryable` flag and `recovery` hints. For a write, pass
`{ write: true }` and decide on `replaySafe`. If the write could have applied,
`replaySafe` and `retryable` are both false. Read the record back by its marker.
A create receipt needs the ID of the created record.

```typescript
import { toOperationErrorReceipt } from "@apet97/clockify115-sdk";

try {
    await toOperationReceipt(client.tags.list({ workspaceId }), { action: "tags.list" });
} catch (error) {
    const receipt = toOperationErrorReceipt("tags.list", error);
    console.error(receipt.code, receipt.recovery);
}

try {
    await toOperationReceipt(client.tags.create({ workspaceId, name }), { action: "tags.create" });
} catch (error) {
    const receipt = toOperationErrorReceipt("tags.create", error, [], { write: true });
    if (receipt.replaySafe) {
        console.error("Clockify refused the write:", receipt.code, receipt.recovery);
    } else {
        console.error("The write may have applied:", receipt.recovery); // read back first
    }
}
```

## Safe updates

Most Clockify updates replace the whole record. A field that you leave out is
reset. `@apet97/clockify115-sdk/updates` reads the current record, merges your
change and sends the complete body. It sends nothing when every field that you
give already has that value. A reordered list counts as a change. So does the
`hasExpiration` of a policy, which no read returns. It throws `UnsafeUpdateError`
when it cannot write the record back, for example when the record lacks a field
that the update would reset. It throws `TypeError` for an unknown field or a
value of the wrong type.

```typescript
import { clientUpdate } from "@apet97/clockify115-sdk/updates";

const { entity, changed } = await clientUpdate.apply(
    client,
    { workspaceId, clientId },
    { note: "Invoices go to accounting." }, // the CC list, address and e-mail are kept
);
console.log(changed); // ["note"]
```

There is one for each entity: `clientUpdate`, `customFieldUpdate`,
`expenseCategoryUpdate`, `expenseUpdate`, `holidayUpdate`, `invoiceUpdate`,
`projectCustomFieldUpdate`, `projectUpdate`, `recurringAssignmentUpdate`, `sharedReportUpdate`,
`tagUpdate`, `taskUpdate`, `timeEntryUpdate`, `timeOffPolicyUpdate` and
`webhookUpdate`. Use `update.changed(record, patch)` and
`update.body(record, patch)` to preview a change or to send it yourself.

Measured on Clockify, an update that leaves a field out resets or clears it for most of these records, even on a `PATCH` (the `clears` claims of each update in `behavior()`, from `@apet97/clockify115-sdk/behavior`). The builders, including `expenseUpdate`, `recurringAssignmentUpdate` (a recurring assignment is found in the `start`–`end` window its ref names), `sharedReportUpdate` and `projectCustomFieldUpdate` (a project's custom-field default, which an update without `defaultValue` clears), carry each such field from the record.

The bulk time-entry `PUT` (`timeEntries.startTimer`) clears the description, the task and the tags of every entry that is
sent without them, and gives no error. `timeEntriesBulkUpdate.apply(client, { workspaceId, userId }, entries)` reads an
entry first when you leave out its description, project, task or tags, and sends the stored value;
`timeEntriesBulkUpdate.body(records, entries)` does the same from records you already hold. To clear one, send it
empty: `tagIds: []` or `description: ""`. An entry that you move to another project leaves its task behind. Clockify
refuses an archived tag in this request (404), also one that the entry has already. Take the tag out of the archive first,
or give `tagIds` without it: the entry then loses it. No recording shows if the other entries of that request are changed,
so read them again. For a member or a team manager it also drops a task that is done, without an error: the reply then has
`taskId: null`.

A list in the patch replaces the list. An object is merged. The parts that you
leave out stay as they are, in the `approve`, `automaticAccrual`,
`automaticTimeEntryCreation` and `negativeBalance` of a policy and the
`datePeriod` of a holiday. `timeOffPolicyUpdate` needs `hasExpiration` in every
patch, because Clockify never returns it. Clockify also never returns the color
of a holiday, so pass `color` to `holidayUpdate` if the holiday has one.

`invoiceUpdate` adds `TAX` to `visibleZeroFields` when the invoice has a tax. It
refuses an invoice with an item that would lose or gain a tax, unless the patch
sets `taxPercent`. The reason: the update makes every item apply only the first tax.

`projects.updateMemberships` replaces the member set: a member left out loses
the project, and a member sent without a rate loses its project rate.
`projectMembershipsBody(project, body)` keeps every current member and each
member's stored rates. Pass `{ replace: true }` to send the list as the whole
member set. `projectEstimateBody(project, patch)` does the same for
`projects.updateEstimate`, which turns off an estimate left out.

```typescript
import { projectMembershipsBody } from "@apet97/clockify115-sdk/updates";

const project = await client.projects.get({ workspaceId, projectId });
const body = projectMembershipsBody(project, { memberships: [{ userId: newMemberId }] });
await client.projects.updateMemberships({ workspaceId, projectId, body }); // existing members stay
```

On the Free plan a project update must send `isPublic: true`; Clockify answers
403 to one without it. Pass the plan, for example the workspace's
`featureSubscriptionType`: `projectUpdate.body(project, patch, { plan })` and
`projectUpdate.apply(client, ref, patch, { plan })` then send `isPublic: true`,
and an explicit `isPublic: false` throws `FreePlanProjectError` before sending.

Clockify has no conditional writes. So the update overwrites another write
between the read and the update. The SDK reads an invoice back after its update.
If only that read fails, the error says that the invoice was updated.

## Plan and role checks

`planGuard(client, workspaceId)` reads the workspace's plan, `features` and
`workspaceSettings` once. `check(action, input)` then throws before anything is
sent, and `call(action, input)` checks and sends:

- `PlanUnavailableError` (`code: "plan_feature_unavailable"`) when the plan
  lacks a feature the call needs. It carries `requiredPlan`, `features`,
  `recovery` and `answer`, what Clockify would reply: `recorded` for this
  request on this plan; `inferred` for another request or plan, when every
  recorded request of the feature got the same reply, and when the request
  lacks two features; undefined when no recording shows it. Billable rates have
  a reply of their own for each kind of request, so another request has none.
- `SettingsConflictError` (`code: "settings_conflict"`) when a workspace setting
  refuses the call: a switched-off feature, an end time on a new entry of the
  caller under Force timer, or a finished entry without a project, task, tag,
  description or custom field the workspace requires. For the custom fields the
  guard reads the workspace custom fields once, before a `timeEntries.create` or
  `timeEntries.createForUser` on a plan that has them. The error then has
  `reason: "required-custom-field"` and `setting: "customFields.<id>.required"`.
  Fields that are inactive, inactive on the entry's project, or have a default
  value are not checked. If the custom-field read is refused (401 or 403, such as
  an add-on token without `CUSTOM_FIELDS_READ`), only this check is skipped.

Clockify starts a timer without a required field, and then refuses to stop it
until the field is set. So `check` does not refuse this start. It returns a
`TimerWarning`: `missing` lists the fields, and `text` says what Clockify will
refuse. Set the fields with `timeEntries.update` before you stop the timer.

```typescript
import { PlanUnavailableError, SettingsConflictError, planGuard } from "@apet97/clockify115-sdk";

const guard = planGuard(client, workspaceId);
try {
    await guard.check("timeEntries.create", { body: { start: new Date().toISOString(), projectId } });
} catch (error) {
    if (error instanceof PlanUnavailableError) console.log(error.requiredPlan, error.recovery);
    else if (error instanceof SettingsConflictError) console.log(error.setting, error.reason, error.recovery);
    else throw error;
}
```

`checkPlan`, `checkSetting` and `checkSettings` are the same rules on facts you
already have (`workspacePlanFacts(workspace)`); pass the workspace custom fields
as the fourth argument of `checkSettings` to check required ones. The plan matrix is
`spec/model/plans.json` in the repository.

`checkRole(operation, role, settings)` returns the measured answer for a role
without a request: `allow`, `deny`, `varies` or `unknown`, with the recorded
refusal and its source. `deny` needs a recording that shows the role or a
setting as the cause. A refusal without one gives `varies`, which has `ok: true`.
An `unknown` cell has `ok: true` and a `warning`; the SDK does not block it. Run
the plan check first. Owner and admin get the same answers, except that an admin
cannot deactivate other admins or the owner.

```typescript
import { checkRole } from "@apet97/clockify115-sdk";

const workspace = await client.workspaces.get({ workspaceId });
const answer = checkRole("tags.create", "member", workspace.workspaceSettings);
if (!answer.ok) console.log(answer.denial);
```

[What each role can do](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/roles-and-permissions.md)
lists every measured answer, generated from `spec/model/roles.json`.

### Guard every write of a client

A client can run these checks itself, before each write it sends. Pass
`writeGuard` as the client's `writePolicy`. The `clk115` CLI and the MCP server
create their clients this way.

```typescript
import { createClockifyClient, writeGuard, type ClockifyClient } from "@apet97/clockify115-sdk";

const client: ClockifyClient = createClockifyClient({
    apiKey,
    // The guard reads the workspace and the caller through this same client, at the first write.
    writePolicy: writeGuard(() => client, { onWarning: (warning) => console.warn(warning) }),
});
// Throws PlanUnavailableError, SettingsConflictError or RoleDeniedError, and sends nothing.
await client.invoices.create({ workspaceId, body });
```

- The client calls the policy once for each call that is not a read: every
  client method and every `client.fetch` write. It does not call it again when
  the SDK repeats a request. A refused write was never sent:
  `classifyWriteOutcome(error)` is `definitely-failed`.
- The guard reads the plan, the settings, the caller's role and the custom
  fields once for each workspace and keeps them for 60 seconds, or until the
  client changes a custom field or a role. It refuses only on facts that it
  read for that call: when kept facts refuse, it reads them again and judges
  again. Kept facts that allow a write that Clockify now refuses let it
  through, and Clockify answers.
- A fact that cannot be read does not refuse a write. This holds for a failed
  read (kept for the same 60 seconds), a hidden or unmeasured role, two roles
  at once and an unmeasured role cell. `onWarning` gets each such cell once.
- A timer that Clockify starts and then refuses to stop is sent, and `onWarning`
  gets a text for each one. This is a timer without a field the workspace
  requires, or one from before a lock date that binds the caller. The second
  argument is the `TimerWarning`, with the fields to set in `missing`.
- A `client.fetch` write is judged as the operation whose method and path it
  matches. It is sent unchecked when it matches no operation or its body is not
  JSON text or a form.

`writePolicy` takes any function `(write: WriteRequest) => void | Promise<void>`;
what it throws refuses the write. `decideWrite(operation, input, facts)` is the
guard's decision on facts you already have.

## Lookups and the running timer

Some records have no route of their own. `@apet97/clockify115-sdk/lookup` finds
them in their list: `findCustomField`, `findExpenseCategory`, `findHoliday`,
`findTimeOffRequest` and `findUserGroup`. `undefined` means that every page was
read. `listGroupMembers` reads every member of a user group.

`@apet97/clockify115-sdk/timer` finds and stops the running timer of one user. The
documented routes for the members of a group and for stopping a timer do not
work, so the client has no method for them.

```typescript
import { stopRunningEntry } from "@apet97/clockify115-sdk/timer";

const stopped = await stopRunningEntry(client, { workspaceId, userId });
console.log(stopped.running ? `stopped ${stopped.entry.id}` : "no timer was running");
```

## Workspace capabilities

Use the same caller lookup as the CLI and MCP server to check an action. It reads
your identity, the workspace and a filtered list of roles with your client.

```ts
import { loadWorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";

const { context, roles } = await loadWorkspaceCaller(client, workspaceId);
const caller = client.workspace(workspaceId).withContext(context);
console.log(roles, caller.can("projects.create"));
```

`loadWorkspaceCaller` sets `context.role` for one known role, including `admin`, or
`context.roles` for several grants. A recorded combination takes precedence.
Otherwise the SDK checks each role. A grant can override a role refusal, but a
conflict with a lock or required field leaves the answer `unknown`. A hidden,
incomplete or unrecognized role list still allows independent plan checks.

If you already know the credential role, pass it to `withSettings` for one workspace read.
Then check an action or take a snapshot locally.

```ts
const ws = await client.workspace(workspaceId).withSettings("member");
const decision = ws.can("invoices.list");
const snapshot = ws.capabilities();
console.log(decision.status, decision.evidence, Object.keys(snapshot).length);
if (decision.status === "unknown") console.log(decision.match.blockedSettings);
if (decision.requiredPlan) console.log(decision.requiredPlan, decision.recovery);
```

A missing plan feature returns `restricted` with `evidence: "documented"`. Trial observations apply to Pro and to the same features on Enterprise. A region selects the endpoint.

`decision.match.ignoredSettings` lists differences that comparisons found irrelevant for the action across all four base roles or for this caller’s role alone. `decision.match.mediatedSettings` lists lock differences explained by the entry’s known lock state. A derived refusal names its `rule` and links the recorded evidence in `derivedFrom`.

Missing evidence returns `unknown`. Use `withContext` for an offline context and pass entity state when an action depends on it. The [capabilities guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/capabilities.md) covers settings, roles, historical cases and the [runnable example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/capabilities.mjs).

Different callers can see different workspace settings. If you change the role or replace a
known user ID on a workspace returned by `withSettings`, supply the other caller's own
settings, ID and role-specific facts for comparisons. For planning, applying and intents,
use that caller’s client. A context override cannot switch the credential.

For a project entry, distinguish a taskless request from a task whose status is known. This example checks a completed time entry against the current settings without sending a write.

```ts
const permission = ws.can("timeEntries.create", {
    entity: {
        mode: "manual", subject: "self", approved: false, locked: false, project: true,
        visibility: "public", archived: false, task: true, taskStatus: "ACTIVE",
    },
});
console.log(permission.status, permission.reason, permission.source);
```

On a workspace with [Force timer](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/capabilities.md#force-timer),
`timeEntries.create` with `mode: "timer"` has separate controls for the current UTC second
(`timerStart: "current"`) and a start 65 seconds earlier (`timerStart: "backdated"`).
Omit the hint for other offsets. The `timeEntries.startTimer` method sends a bulk replacement.

For measured private projects, also supply `projectMember`. On report requests the selected `measure` and `subject` can change the outcome. A different cutoff, missing task status or untested combination can leave the answer unknown.

Clockify can return the same workspace settings for different manager permissions. For reads of another person’s time when `onlyAdminsSeeAllTimeEntries` is true, include the manager’s `managerEntryVisibility` (`"all"`, `"public"` or `"own"`) in `entity`. For billable edits when `onlyAdminsCanChangeBillableStatus` is true, use `managerBillableEdit` (`true` or `false`). Check each role in Roles & permissions. Omit those manager fields for the owner and regular member. The [visibility examples](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/capabilities.md#visibility-of-another-persons-entries) show why a direct lookup and a report can give different answers.

From a checkout, `node scripts/capability-evidence.mjs tasks.update member` lists observed contexts and their source rows offline. The [workspace evidence guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/workspace-evidence.md) explains coverage and keeps historical observations separate. For required custom fields, [this example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/entry-fields.mjs) shows how to check a missing value and preserve an explicit false.

## Workspace intents

Bind the credential's role and timezone to log a local calendar date. A string refers to an exact name. Pass `{ id }` for an explicit identifier.

```ts
const bound = await client.workspace(workspaceId).withSettings("member");
const ws = bound.withContext({ userId, timeZone: "America/Los_Angeles" });
const project = await ws.projects.ensure("Handover");
const log = await ws.work.log({
    project: { id: project.resolved.id }, duration: "2h", date: "2026-03-08", time: "01:30",
});
console.log(log.sent.input.start, log.sent.input.end, log.warnings);
```

Use `ws.work.start()` and `ws.work.stop()` for the caller's timer. Projects, clients and tags support `ensure(name)`. Every receipt identifies the resolved values, the mutation sent (or `null`), the response and warnings. Import `IntentResolutionError` and `IntentRefusedError` from `@apet97/clockify115-sdk/intents`. See the [intent guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/intents.md) and [offline example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/intents.mjs).

## Plan and apply

Review changes to time entries, projects, clients, tasks or tags before writing. Each change needs a stable key. An update uses a patch and reads the current record to preserve existing values.

```ts
const ws = await client.workspace(workspaceId).withSettings("owner");
const plan = await ws.plan([{ key: "import-42-row-1", action: "timeEntries.create", body: {
    start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z", projectId,
} }]);
console.log(plan.counts, plan.items[0]?.capability);
const result = await ws.apply(plan, { budget: 1, onProgress(row) { console.log(row.status); } });
console.log(result.complete, result.applied, result.skipped);
```

The in-memory journal belongs to the client. To resume across restarts, persist the reviewed JSON plan and supply a durable journal. An interrupted or ambiguous create waits for reconciliation. See the [plan guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/plan.md), [SQLite journal](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/plan-journal.mjs) and [offline recovery example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/plan.mjs).

## Workspace testkit

For offline SDK tests, the [Clockify emulator](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md#emulate-a-workspace) in testkit 0.5 accepts requests through its own `fetch`. The [example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/emulator.mjs) delivers a webhook in memory, advances a delayed read and checks a required entry field. Check [agreement by operation](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/emulator-agreement.md) before relying on a particular response.

Use the [standalone testkit](https://github.com/apet97/clockify-ts-sdk/tree/main/testkit) in Node.js tests. It comes with four role fixtures, six scenario families and a cassette transport. The SDK has no dependency on the server.

```ts
import { seedWorkspace } from "@apet97/clockify115-testkit";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

const mock = seedWorkspace({ role: "member", scenarios: ["locked", "dst"] });
try {
    const client = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
    const ws = await client.workspace(mock.workspaceId).withSettings("member");
    console.log((await ws.projects.list({})).length);
} finally {
    await mock.close();
}
```

The [testkit guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md) covers redaction, offline replay, custom fields and evidence limits. Set `lockSchedule: "weekly"` with `scenarios: ["locked"]` to replay the captured December cutoff. Run [the six lock cases](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/lock-schedules.mjs) to check how many requests a refused entry sends.

## Workspace sync

Use `createSync(ws, storage)` from `@apet97/clockify115-sdk/sync` to mirror the caller's visible workspace data. A scan covers workspace settings, users, projects, clients, tasks, tags, time entries and workspace custom fields. SQLite and PostgreSQL adapters are optional imports. You supply and close the database connection or pool.

```ts
import { DatabaseSync } from "node:sqlite";
import { createSync } from "@apet97/clockify115-sdk/sync";
import { createSQLiteAdapter } from "@apet97/clockify115-sdk/sync-sqlite";

const db = new DatabaseSync("workspace.sqlite");
try {
    const mirror = createSync(ws, createSQLiteAdapter(db));
    const first = await mirror.full();
    console.log(first.total, first.revision);
    const changes = await mirror.reconcile();
    console.log(changes.created.length, changes.updated.length, changes.removed.length);
} finally {
    db.close();
}
```

See the [sync guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/sync.md) for PostgreSQL, verified webhook delivery, scheduled repair, and visibility limits.

## Workspace change feed

Use `ws.changes()` to follow the same eight collections as sync. A verified webhook triggers a fresh read.
Periodic reconciliation catches missed changes. The first scan emits each visible record as a creation.
Subsequent scans emit only observed changes, in local commit order. For a scheduled job, use
`mode: "once"` with your workspace, saved cursor and checkpoint function.

```ts
import { DatabaseSync } from "node:sqlite";
import type { ChangeCursor, Workspace } from "@apet97/clockify115-sdk";
import { createSQLiteChangeStore } from "@apet97/clockify115-sdk/changes";

async function checkBillableEdits(
    ws: Workspace,
    after: ChangeCursor | null,
    saveCursor: (cursor: ChangeCursor) => Promise<void>,
) {
    const db = new DatabaseSync("changes.sqlite");
    try {
        const storage = createSQLiteChangeStore(db, "reporting-owner");
        for await (const change of ws.changes({ storage, mode: "once", after })) {
            if (change.kind === "timeEntries" && change.type === "updated" &&
                change.before.billable !== change.after.billable) {
                console.log("Billable status changed at sequence", change.cursor.sequence);
            }
            await saveCursor(change.cursor);
        }
    } finally {
        db.close();
    }
}
```

Supply the last saved cursor or `null` for a new consumer. In production, save the cursor together with the
work it acknowledges. Give each credential and visibility boundary its own storage scope. A removal
means the record left the caller's visible data. Changes between reads can go unseen.
See the [feed guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/changes.md) and
[offline restart example](../examples/changes.mjs).

## Report queries

Build an immutable query from inclusive calendar dates and a time zone. Use `ws` from `client.workspace(workspaceId)`.

```ts
import { reportQuery } from "@apet97/clockify115-sdk/report-query";

const week = reportQuery(ws, {
    from: "2026-11-29", through: "2026-12-05", timeZone: "America/Los_Angeles",
}).where({ users: [userId] }).groupBy("PROJECT", "USER");

const { totals, amounts } = await week.summary();
console.log(totals.seconds, amounts.byCurrency);
for await (const row of week.entries({ pageSize: 100 })) console.log(row.timeInterval?.duration);
const check = await week.reconcile("weekly");
console.log(check.time, check.money, check.differences);
```

`pages()` and `entries()` fetch on demand. The totals on a page cover the full query. Read `amounts.byCurrency` once and inspect `amounts.unknown` for unlabeled or conflicting data. Reconciliation compares durations and the selected earned, cost or profit measure per currency. Missing rates can leave money unknown. A rounding difference can trigger a second report request with rounding disabled.

Use `week.amounts("COST").reconcile("summary", { compareEarned: true })` to investigate zero billable time with an extra earnings request when the other time totals match. See the [report guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/report-query.md) and [offline comparison](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/report-measures.mjs).

## Domain types

Use `/domain` to validate values before a write. Brands keep money, seconds and entity kinds distinct in TypeScript. At runtime they are ordinary numbers and strings.

```ts
import {
    durationSeconds, majorToMinor, parseDuration, parseMajorUnits, projectId, roundDuration,
} from "@apet97/clockify115-sdk/domain";

const hourly = majorToMinor(parseMajorUnits("12.34")); // 1234 minor units
const duration = roundDuration(parseDuration("1h 7m 30s"), durationSeconds(900));
const receipt = await ws.work.log({
    project: { id: projectId(rawId) }, date: "2026-12-07", timeZone: "UTC", duration,
});
console.log(hourly, duration, receipt.returned.id);
```

Use `parseId("project", value)` for unknown input. The ID check validates 24 hexadecimal characters, including the observed `group`, `template`, `sharedReport` and `approvalRequest` identifiers. Use `parseReceiptFileId(value)` for a dotted expense attachment key and `parsePaymentId(value)` for the alphanumeric payment IDs shown in the corrected spec. A bare intent string is a name, so pass a checked ID inside `{ id }`. The generated operations still accept their original inputs. See the [domain guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/domain.md) for precision, zero durations and report rounding.

## Operation catalog

`@apet97/clockify115-sdk/operations` describes every API operation as data:
method, path, host, effect, the JSON schema of the input, and the MCP tool and CLI
command for it. Use it to find an operation, to check input before you send it,
and to call an operation chosen at run time. Import `/operations` to use the
catalog directly. The `plan` and `apply` methods of a workspace load it on demand.

```typescript
import { callOperation, findOperation, operationInputProblems, searchOperations } from "@apet97/clockify115-sdk/operations";

const [operation] = searchOperations("archive a client");
if (operation) {
    console.log(operation.name, operation.effect, operation.replacedBy); // clients.update business_write clientUpdate
    operationInputProblems(operation, { workspaceId, path: { clientId } }); // ['body.name is missing']
}

const tags = await callOperation(client, "tags.list", { workspaceId, query: { archived: false } });
```

`findOperation` accepts the SDK name (`tags.list`), the operationId or the exact
MCP name. `callOperation` is typed by the name, goes through the same client as
a generated method, and throws `OperationInputError` before any request when the
input does not match the schema. `effect` is `read`, `business_write`,
`external_side_effect`, `privileged` or `destructive`. `replacedBy` names the
merge-safe function on `/updates` for an operation that replaces the record.
`matchOperation(method, path)` finds the operation of a raw request.

`actsOnCurrent` marks a write that does not name the record that it changes: a
start or a stop of a timer, and the delete of an invoice line, which it names by
its position. Clockify takes the record that is there when the request arrives.
`currentRecord(operation, input)` answers for one request: `running timer`,
`invoice line` or `undefined`. A time entry with an `end` is no timer.

```typescript
import { currentRecord, findOperation } from "@apet97/clockify115-sdk/operations";

const create = findOperation("timeEntries.create")!;
currentRecord(create, { body: { start } }); // running timer
currentRecord(create, { body: { start, end } }); // undefined
```

After a pause, the running timer or the line at that position can be another one.
So read it again before you send such a write once more, also when Clockify
refused the first one for its rate limit.

## Logging

Feed a structured logger from `hooks`:

```typescript
const client = createClockifyClient({
    hooks: {
        afterResponse: ({ method, response, durationMs, requestId }) =>
            console.info("clockify.response", { method, status: response.status, durationMs, requestId }),
        onRetry: ({ method, nextAttempt, delayMs, requestId }) =>
            console.warn("clockify.retry", { method, nextAttempt, delayMs, requestId }),
        onError: ({ method, error, durationMs, requestId }) =>
            console.error("clockify.error", { method, error: String(error), durationMs, requestId }),
    },
});
```

Every HTTP status reaches `afterResponse`, 4xx and 5xx included. `onError`
reports an attempt that got no usable response: a transport failure, an abort or
a blocked redirect. Hooks receive the live `ctx.headers`, which carry `X-Api-Key`
or `X-Addon-Token`, and the unredacted `ctx.url`. Redact both if you log them.
For a wired Pino-shaped logger see
[`examples/structured-logging.ts`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/structured-logging.ts).

During development, `debug` prints one `console.debug` line per request,
response, error and retry. It logs no headers and redacts credential-shaped
query values:

```typescript
const client = createClockifyClient({ debug: true });
```

A retry event needs a `retryPolicy`. Without one the generated client retries on
its own, and each retry reads as one more request and response.

The client also accepts a `logging` option. The SDK sends it no request events,
so a logger passed there stays silent.

## Custom fetch and proxies

This Node.js example uses the optional `undici` package for its proxy dispatcher.

```typescript
import { ProxyAgent } from "undici";

const dispatcher = new ProxyAgent("http://proxy.local:8080");
const client = createClockifyClient({
    fetch: (input, init) => {
        const options = { ...init, dispatcher };
        return fetch(input, options);
    },
});
```

`createClockifyClient` still wraps your `fetch` with `composedFetch`, which adds
`User-Agent` and `X-Request-Id`. If your proxy adds them, pass `userAgent: false`
or `requestId: false`.

## Webhooks

After verifying the delivery, use `decodeWebhookPayload(event, payload, { workspaceId })`
from `@apet97/clockify115-sdk/webhook-codecs`. The optional workspace check requires a
matching top-level `workspaceId`. On success the decoder returns the original payload
and its evidence level. A failure reports `invalid-payload`, `event-mismatch` or
`workspace-mismatch`. `WEBHOOK_PAYLOAD_EVIDENCE` covers all 51 events. 43 shapes
have recorded deliveries (redacted copies in `spec/evidence/webhook-deliveries/` and
`spec/evidence/webhook-log/`) and 8 remain unverified. A time-entry delivery names its task and
tags as records (`entry.task`, `entry.tags`); only `TIME_ENTRY_SPLIT` also has `taskId` and `tagIds`. Recorded invoice and user-status deliveries (`NEW_INVOICE`,
`INVOICE_UPDATED`, `USER_ACTIVATED_ON_WORKSPACE`, `USER_DEACTIVATED_ON_WORKSPACE`) carry no
top-level `workspaceId`. With the `workspaceId` option the decoder accepts a missing field for
those four and for `USER_JOINED_WORKSPACE`, `USER_DELETED_FROM_WORKSPACE`, `USER_EMAIL_CHANGED` and
`USER_UPDATED`, which share the user payload (inferred, not recorded), and still refuses a different one.

Clockify sends a webhook's 32-character signing secret in the
`Clockify-Signature` header and the event name in
`Clockify-Webhook-Event-Type`. The body is the entity itself, without an
envelope. `createWebhookReceiver` checks the secret before it reads the body,
limits the body size and calls one typed handler per event:

```typescript sdk-include=webhook-express.ts
import { createTestDelivery, createWebhookReceiver } from "@apet97/clockify115-sdk/webhooks";

const token = process.env.CLOCKIFY_WEBHOOK_TOKEN ?? "demo-token-32-chars-aaaaaaaaaaaa";

export const receiver = createWebhookReceiver({
    expectedToken: token,
    handlers: {
        NEW_TIME_ENTRY: (entry) => console.log("new entry:", entry.id, entry.timeInterval.start),
        TIMER_STOPPED: (entry) => console.log("timer stopped:", entry.id),
    },
    onUnhandled: ({ event }) => console.log("no handler for", event),
    onError: (error) => console.error("delivery failed:", error),
});

const { headers, body } = createTestDelivery({
    event: "NEW_TIME_ENTRY",
    payload: {
        id: "65f7c3a4b8e8a31234567891",
        description: "Support",
        userId: "65a3a1c8e8a31234567890ab",
        billable: true,
        projectId: null,
        timeInterval: {
            start: "2026-05-24T10:00:00Z",
            end: "2026-05-24T11:00:00Z",
            duration: "PT1H",
        },
        workspaceId: "0123456789abcdef01234567",
        isLocked: false,
        hourlyRate: null,
        costRate: null,
        customFieldValues: [],
    },
    token,
});
const post = (init: RequestInit) =>
    receiver.fetch(new Request("http://localhost/clockify", { method: "POST", ...init }));

console.log("signed:", (await post({ headers, body })).status);
console.log("unsigned:", (await post({ body })).status);
```

`receiver.fetch` takes a web `Request` and returns a `Response`.
`receiver.node` is a Node request listener:

```typescript
import { createServer } from "node:http";

createServer(receiver.node).listen(8080);
```

| Status | Meaning |
| ------ | ------- |
| `200`  | Accepted. Without a handler or an event header it goes to `onUnhandled` |
| `400`  | The body is not JSON or could not be read |
| `401`  | The secret is missing or wrong |
| `405`  | The method is not `POST` |
| `413`  | The body is larger than `maxBodyBytes` (1 MiB by default) |
| `500`  | A handler failed; Clockify delivers the event again |

To verify a delivery yourself, use `verifyClockifyWebhook` (boolean) or
`constructEvent` (throws, returns the typed payload):

```typescript
import { verifyClockifyWebhook } from "@apet97/clockify115-sdk";

if (!verifyClockifyWebhook({ headers: req.headers, expectedToken: secret })) {
    return res.status(401).send("invalid");
}
```

Both take headers as `Headers`, `Map<string,string>`,
`Record<string, string|string[]>` or `Array<[name, value]>`. Both take several
secrets, so you can rotate a secret without rejecting deliveries. Both also take
the older header name `Clockify-Signature-Token`. The scheme is a shared secret,
not an HMAC over the body. Treat it as a credential and use HTTPS.

Delivery is at least once, so a delivery can repeat. A retry has the same body and
a different `Idempotency-Key`. Deduplicate by the entity in the body, not by that
header. `undeliveredWebhookEvents` finds the deliveries that your endpoint missed
in the last seven days. It reads every page. It throws when `maxPages` stops it
before the end:

```typescript
import { undeliveredWebhookEvents } from "@apet97/clockify115-sdk/webhooks";

for await (const missed of undeliveredWebhookEvents(client, { workspaceId, webhookId })) {
    console.log(missed);
}
```

The payload types describe what Clockify documents and what was recorded from
live deliveries. `constructEvent` does not validate the payload at runtime.

## Hooks and middleware

`createClockifyClient` takes lifecycle hooks for observability (Datadog,
Honeycomb, structured logs, retry telemetry):

```typescript
const client = createClockifyClient({
    hooks: {
        beforeRequest: ({ method, url, requestId }) =>
            logger.info({ method, url, requestId }, "→ request"),
        afterResponse: ({ response, durationMs, requestId }) =>
            metrics.histogram("clockify.duration", durationMs, {
                status: response.status,
                requestId,
            }),
        onError: ({ error, durationMs, requestId }) =>
            logger.error({ error, durationMs, requestId }, "× request failed"),
        onRetry: ({ nextAttempt, delayMs, requestId }) =>
            logger.warn({ nextAttempt, delayMs, requestId }, "↻ retrying"),
    },
});
```

A hook that throws is logged with `console.warn`. It never blocks the request.
A hook can be sync or return a Promise.

A response body can be read once. A hook that needs it must read a clone, so
the caller can still read the original:

```typescript
const client = createClockifyClient({
    hooks: {
        afterResponse: async ({ response }) => {
            console.log(await response.clone().json());
        },
    },
});
```

To use the composed fetch outside the SDK, for example to wrap another SDK with
the same observability layer:

```typescript
import { composedFetch } from "@apet97/clockify115-sdk/composed-fetch";

const myFetch = composedFetch({
    hooks: { beforeRequest: ({ method }) => console.debug(method) },
    retryPolicy: { maxRetries: 5 },
});
```

### OpenTelemetry spans

`@apet97/clockify115-sdk/otel-hooks` turns the same hooks into span attributes of
the OpenTelemetry HTTP semantic conventions (v1.27, stable). Bring your own
tracer. At runtime, the SDK does not depend on `@opentelemetry/api`, only on the
convention strings:

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { otelHooks, type OtelLikeSpan } from "@apet97/clockify115-sdk/otel-hooks";
import { trace } from "@opentelemetry/api";

const tracer = trace.getTracer("my-app");

const client = createClockifyClient({
    hooks: otelHooks({
        startSpan: (name, attrs) => {
            const span = tracer.startSpan(name);
            if (attrs) for (const [k, v] of Object.entries(attrs)) span.setAttribute(k, v);
            return span as unknown as OtelLikeSpan;
        },
    }),
});
```

`otelHooks(...)` returns a plain hooks object, so you can combine it with other hooks.

## Idempotency keys

The Clockify server ignores `Idempotency-Key`. You can still set the header on
any write. The SDK sends the value unchanged, so that:

- CDNs and edge proxies can use it for client-side deduplication.
- Your code works if Clockify adds server-side idempotency.

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { randomUUID } from "node:crypto";

const client = createClockifyClient();

const tag = await client.tags.create(
    { workspaceId, name: "weekly-review" },
    { headers: { "Idempotency-Key": randomUUID() } },
);
```

The header goes through `RequestOptions.headers` of the generated client and is
sent as `Idempotency-Key: <uuid>`. `examples/pass-idempotency-key.ts` is a runnable script.

## ESM and CommonJS

```javascript
// ESM
import { createClockifyClient } from "@apet97/clockify115-sdk";
```

```javascript
// CommonJS
const { createClockifyClient } = require("@apet97/clockify115-sdk");
```

Both module systems resolve through the dual `exports` map (`import` and
`require`, each `{ types, default }`). TypeScript picks the `.d.ts` for the
consumer's `moduleResolution`. The subpaths (`@apet97/clockify115-sdk/iter`,
`/webhooks`, `/composed-fetch`, `/create-client`, `/diagnostics`,
`/with-response`) work in both. `/with-response` has `withResponse(...)`, which
turns an `HttpResponsePromise` into a flat `{ data, response, headers, requestId,
status }`:

```typescript
import { createClockifyClient, withResponse } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const { data: tags, requestId, status, headers } = await withResponse(
    client.tags.list({ workspaceId: "..." }),
);

console.log(`request ${requestId} returned ${status} with ${tags.length} tags`);
console.log(`last page: ${headers.get("Last-Page")}`);
```

Use `withResponse` when you need the status, the headers or a correlation ID
for logs. When you need only the body, use `await client.tags.list(...)`.
`withResponse` changes only the success path. Errors propagate unchanged.

### Which helper do I use?

| You want to… | Use | Subpath |
|---|---|---|
| Turn a name/"me" into a real id (or a grounded "did you mean?") | `resolveEntityRef`, `resolveUserRef`, `matchByName` | `@apet97/clockify115-sdk/resolve` |
| Resolve a **list** of user/group/tag names (or a single user filter) to ids in one call | `resolveUserRefs`, `resolveGroupRefs`, `resolveTagRefs`, `resolveUserFilter` | `@apet97/clockify115-sdk/resolve` |
| Create a tag/project/client only if it does not already exist | `ensureTag`, `ensureProject`, `ensureClient` (or `ws.ensureTag`/`ensureProject`/`ensureClient` on a scoped client) | `@apet97/clockify115-sdk/ensure` |
| Delete a project/client the way the live API allows (GET name → archive → delete; clients use the body-envelope archive quirk) | `archiveThenDeleteProject`, `archiveThenDeleteClient` | `@apet97/clockify115-sdk/ensure` |
| Encode Clockify's non-uniform money units | `toMinor`, `toMajor`, `expenseAmountToWire`, `invoiceItemToWire`, `invoiceItemFromWire` | `@apet97/clockify115-sdk/money` |
| Change an invoice and keep the rest of it, its taxes included | `invoiceUpdate` | `@apet97/clockify115-sdk/updates` |
| Resolve relative dates server-side ("yesterday", periods) and validate weekly windows | `resolveRelativeDay`, `resolvePeriod`, `parseWeeklyDateTime`, `isExactWeeklyRange` | `@apet97/clockify115-sdk` (or `@apet97/clockify115-sdk/dates`) |
| Work in a user's own day, week or month: "today", "this week" from their week start, "this month" in their time zone | `localPeriod(day, { timeZone, period, weekStart })` (local days for `reportQuery` and UTC instants for entry lists), `dayIn(instant, timeZone)` (the local day of an instant) | `@apet97/clockify115-sdk/dates` |
| Submit the approval period that holds a day, for yourself or for another person | `approvalPeriod(day, { timeZone, weekStart }, period)`: the `periodStart` to send, and the days and instants that the request covers. A week begins on the person's own `weekStart` (`users.getCurrentUser`, `memberProfiles.get`), not on the workspace's | `@apet97/clockify115-sdk/dates` |
| List the time entries that start in a window or period, however Clockify reads the bounds (it reads them as wall-clock time in the caller's time zone) | `workspace.entries.inPeriod({ users, period })` for several users (`entriesInPeriod`), `entriesStartingIn(timeEntries, userId, window)` for one (both page and filter for you), or by hand `entryListBounds` (the bounds to send, 14 hours wider on each side), `entryStartsIn` (keep the rows in the window), `startOfDayIn` (a day's first instant in a time zone) | `@apet97/clockify115-sdk/dates` |
| Build typed report filters + narrow report responses | `summaryFilter`, `detailedFilter`, `detailedEntries` | `@apet97/clockify115-sdk/reports` |
| Run a bounded-parallel bulk operation with collected failures (`ok` is in completion order, without indexes) | `mapBounded` | `@apet97/clockify115-sdk/bulk` |
| Run a bulk job over an array or a stream with one outcome per item, its index, cancellation and bounded memory; see [Bulk work](#bulk-work) | `mapBoundedStream` | `@apet97/clockify115-sdk/bulk` |

The archive and delete helpers take an `ArchiveThenDeleteAdapter<TCurrent>` with
typed `getCurrent`, `archive` and `delete` callbacks. See the compile-checked
[`SDK Helper Cookbook`](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/cookbook.md#archive-then-delete).
For a client, the archive request replaces the body, so it must keep the editable
state. See the compile-checked
[`client adapter example`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/archive-then-delete-client-adapter.ts).

The `ensure` helpers are pure: you inject `list`, `create`, `archive` and `delete`.
On a rerun they reuse the record. Clockify does not enforce unique names, so a
plain create makes a second "Acme" without an error.

## Bulk work

`mapBounded(items, fn, { concurrency, continueOnError })` runs `fn` over an array with at most `concurrency` calls at
once. Its `ok` array is in completion order and has no index. With `concurrency` above 1 you cannot tell which input
produced a value. With `continueOnError: false` it rejects with the first error, drops the values of the other calls
in flight and does not say which items never started. Use `mapBoundedStream` when a job must account for every item,
such as a migration or a sync.

`mapBoundedStream(items, fn, { concurrency, signal, stopOnError })` takes an array, any iterable or an async iterable,
such as `iterAll(...)`. It yields one outcome per started item, in completion order:

```typescript
type BulkOutcome<T, R> =
    | { status: "fulfilled"; index: number; item: T; value: R }
    | { status: "rejected"; index: number; item: T; error: unknown };
```

- `index` is the position of `item` in the input.
- `concurrency` defaults to 4. A value that is not a positive integer throws a `RangeError` when you call the function.
- The input is read only when there is room. An item starts only while fewer than `concurrency` items are running or
  waiting for the consumer. A consumer that pauses pauses the work, so memory depends on `concurrency`, not on the
  size of the input.
- `fn(item, index, signal)` gets its own `AbortSignal`. Pass it to the SDK call as `{ abortSignal: signal }` so that a
  cancel reaches the request.
- A rejection or a synchronous throw in `fn` is a `rejected` outcome. A rejected write may still have been applied.
  Use [`classifyWriteOutcome`](#classifying-write-outcomes) on `error` to find out.
- With `stopOnError: true`, nothing new starts after the first rejection. The items in flight finish and are yielded.
  Then the stream ends without an error. Exactly: an item starts only if no `fn` promise has rejected before that
  start, however many `await`s or timers the rejection took. To hold to that, the stream waits one event-loop turn
  (a zero-delay `setTimeout`) before each start while other items run, so its starts lag by that turn, and under fake
  timers they wait until the timers advance. An `fn` that rejects after the next item started does not stop that
  item: it runs and is yielded.
- When `signal` aborts, nothing new starts and the signal of each item in flight aborts, including an item whose `fn`
  caused the abort. Their outcomes are yielded. Then the stream throws `signal.reason`, even if the input's `return()`
  throws. An error thrown by the input ends the stream the same way: the items in flight are yielded, then the error is
  thrown.
- When your loop exits early (`break`, `return` or a throw), the signal of each item in flight aborts. The loop exits
  only after every started `fn` has settled, so no work runs after it. The stream calls `return()` on the input.

Every started item yields exactly one outcome, unless your loop exits early. Then the stream drops the outcomes
that the loop did not read, up to `concurrency` items in all: the items in flight, which are aborted and awaited, and
the finished items that waited to be read. So after an early exit, an item that was never yielded can have run to the
end, and its write can have been applied. When the stream ends on its own, after `stopOnError` or after an abort, an
item that was never yielded never started.

The SDK keeps no state between runs. To resume a job, record each outcome in your own store, and skip the recorded
items on the next run. Stop with the signal rather than `break`, so that every started item is yielded and recorded:

```typescript
import { createClockifyClient, mapBoundedStream } from "@apet97/clockify115-sdk";

declare const rows: { key: string; name: string }[];
declare const store: { done(key: string): Promise<boolean>; record(key: string, outcome: unknown): Promise<void> };

const client = createClockifyClient();
const workspaceId = "...";
const shutdown = new AbortController();
process.once("SIGTERM", () => shutdown.abort());

async function* pending() {
    for (const row of rows) if (!(await store.done(row.key))) yield row;
}

for await (const outcome of mapBoundedStream(
    pending(),
    (row, _index, signal) => client.tags.create({ workspaceId, name: row.name }, { abortSignal: signal }),
    { concurrency: 4, signal: shutdown.signal },
)) {
    await store.record(outcome.item.key, outcome);
}
```

After a `SIGTERM` the loop records the items in flight, then throws the abort reason. The rows it never yielded are
not in the store, so the next run starts them.

## Supported runtimes

The SDK requires Node 22.13 or newer and is tested on Node 22.13, 24, and 26.

| Runtime    | Minimum                                                             | Tested               |
| ---------- | ------------------------------------------------------------------- | -------------------- |
| Node.js    | **22.13.0** (global `fetch`, `AbortSignal.timeout`, `randomUUID`)   | 22.13, 24, 26 (CI)   |
| TypeScript | **5.0** (published types are verified under `moduleResolution: "Bundler"`, a TypeScript 5.0 mode) | 7.x (workspace dev dependency), 5.x consumer contract      |
| Bun        | expected to work; not exercised in CI                               | not in CI            |
| Deno       | expected to work via `npm:` specifier; not exercised in CI          | not in CI            |
| Browsers   | read-only flows work; **do NOT ship `apiKey` to a browser**         | not in CI            |

## Changelog and issues

- Changelog: [`CHANGELOG.md`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/CHANGELOG.md).
- Issues: [github.com/apet97/clockify-ts-sdk/issues](https://github.com/apet97/clockify-ts-sdk/issues).

## License

MIT — see [LICENSE](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/LICENSE).
