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
resource modules, with typed requests and responses, and works from ESM and
CommonJS.

Requires Node.js `>=22.13.0`.

- `createClockifyClient()` — single-import factory, env-var
  fallback (`CLOCKIFY_API_KEY` / `CLOCKIFY_ADDON_TOKEN`), no
  user-visible workaround casts
- `clockifyDiagnostics()` — no-network readiness receipt for auth,
  runtime, workspace ID, base URL overrides, warnings, and next steps
- Pagination — per-resource `iterAll` + page-envelope `iterPages`;
  `iterPages` consumes the `Last-Page` response header where the
  server emits it
- Webhooks — signature verification (`Clockify-Signature` header), a typed
  receiver for Fetch and Node servers, signed test deliveries, and a reader
  for deliveries Clockify could not complete
- Observability — `User-Agent` + `X-Request-Id` auto-injection,
  lifecycle hooks (`beforeRequest` / `afterResponse` / `onError`
  / `onRetry`), configurable retry policy (`Retry-After` and
  `X-RateLimit-Reset` aware)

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

This is an **unofficial, community-built** package (not affiliated with
CAKE.com or Clockify); the `-115` suffix is deliberate trademark distance.

### Runtime support

Node.js >= 22.13 and Cloudflare Workers are tested runtimes. The
`/create-client` and `/webhooks` entries bundle for browsers and Workers
without `nodejs_compat`. Webhooks use Node's `timingSafeEqual` when available.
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

`createClockifyClient` is the recommended entry. It accepts at
most one of `apiKey` or `addonToken` (or reads from env when both
are omitted), wraps `fetch` with `composedFetch` for
`User-Agent` + `X-Request-Id` injection, and routes through your
hooks / retry policy.

## Authentication

Clockify exposes two mutually-exclusive auth schemes:

| Scheme                  | Header          | When to use                                                                                                            |
| ----------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Personal API key        | `X-Api-Key`     | Server scripts, CI, agents acting as you. Token at [Clockify profile settings](https://app.clockify.me/user/settings). |
| Marketplace addon token | `X-Addon-Token` | Code running inside a Clockify addon you authored. Token from the install JWT.                                         |

`createClockifyClient` enforces exactly-one at compile time and
runtime — the discriminated-union type rejects passing both:

```typescript
const personal = createClockifyClient({ apiKey: "..." });
const addon = createClockifyClient({ addonToken: "..." });

// ❌ Compile error: both fields can't be set together.
const broken = createClockifyClient({ apiKey: "a", addonToken: "t" });
```

### Env-var fallback

If you omit both, the factory reads from the environment:

| Env var                | Used as      | Precedence (priority)  |
| ---------------------- | ------------ | ---------------------- |
| `CLOCKIFY_API_KEY`     | `apiKey`     | 1 (highest)            |
| `CLOCKIFY_ADDON_TOKEN` | `addonToken` | 2                      |

Explicit options always win. Empty-string env values are treated
as absent. Throws if both env vars are also unset.

```typescript
const client = createClockifyClient(); // reads env
```

`apiKey` and `addonToken` accept any `Supplier<string>` — a
string, `Promise<string>`, or sync/async function. Use a function
for tokens that get rotated:

```typescript
const client = createClockifyClient({
    apiKey: () => fetchTokenFromVault(),
});
```

### Service routing

`routing` is a typed, validated way to select a per-service base URL from the
[H02-ROUTING-approved](https://github.com/apet97/clockify-ts-sdk/blob/main/spec/surface/service-routing-matrix.json) profile set,
instead of the single blanket `environment`/`baseUrl` override (the two are
mutually exclusive — pass one or the other, never both — and an invalid
`routing` value throws synchronously, before the client is constructed).

`routing` is applied at request dispatch: the factory
resolves it into a sparse per-service base-URL map that the generated request
runtime consults per operation. Precedence is `baseUrl` > `environment` > the
routing service URL > the operation's own `servers` override > the default
host, so a `custom` profile naming only `regular` leaves `reports`/`audit` on
their own routes. Only the `global` profile is live-confirmed: every regional
and `subdomain` profile requires `acknowledgeUnconfirmedRegion: true` (and
`custom` requires `allowCustomHttpsHosts: true`), so treat non-`global`
routing as unproven for data residency until it is live-confirmed against a
real regional workspace.

The generated runtime's `serviceBaseUrls` map is intentionally not accepted by
`createClockifyClient`; use `routing` so host validation and regional
acknowledgement cannot be bypassed.

```typescript
import { createClockifyClient, type ClockifyRoutingOptions } from "@apet97/clockify115-sdk/create-client";

const routing: ClockifyRoutingOptions = { profile: "global" };
const client = createClockifyClient({ routing }); // auth from env
```

### Allowed hosts

A client sends its credential only over HTTPS and only to these hosts, so a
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

By default each generated attempt has 180 seconds for GET, HEAD or OPTIONS and
30 seconds for other methods. The deadline covers headers and the typed response body.
Set `timeoutInSeconds` on the client or use `withRequestTimeout(seconds)` for one call.
Allow extra time for long reports. The SDK stops reading a typed body above 32 MiB
and limits 429 bodies to 64 KiB.

For a raw response or binary stream, use `boundedFetch` from
`@apet97/clockify115-sdk/bounded-fetch` as the client's `fetch`. Its `deadlineMs`
continues through the last decoded byte. Exceeding `maxResponseBytes` cancels
the body and raises `ResponseTooLargeError`. The defaults are 180 s for reads,
30 s for writes and 32 MiB. `parseRetryAfterMs` accepts seconds or a future HTTP date.

### Add-on scopes

Use `scopesForOperations` from `@apet97/clockify115-sdk/addon-scopes` to list required
scopes. Check `unreachable` and `unverified` too. `OperationPolicy` gives TypeScript
the scope evidence and effect of each operation. A required scope alone cannot
establish that a role or plan permits the call.

### Advanced (custom auth, no auth)

Bypass the factory and construct `ClockifyApiClient` directly for
non-header auth (mock client, custom OAuth, addon-token-from-JWT):

```typescript
import { ClockifyApiClient } from "@apet97/clockify115-sdk";

const client = new ClockifyApiClient({
    apiKey: "...",
    auth: false, // or a custom AuthProvider / function
});
```

`createClockifyClient` intentionally rejects its generated `auth` option: the
factory owns the top-level `apiKey` / `addonToken` pair and environment fallback,
so accepting a second provider there would make credential precedence ambiguous.

The generated client models `apiKey` and `addonToken` as mutually
exclusive. `createClockifyClient` remains the recommended entry because
it adds env fallback, request IDs, user-agent headers, hooks, and retry
configuration.

### Authenticated raw requests

`ClockifyApiClient.fetch()` is the authenticated escape hatch for an endpoint
that is not yet represented by a generated method. Relative targets resolve
against the configured base path; absolute strings, `URL` values, and
`Request` inputs must have the same origin as that base. Base suppliers resolve
in `baseUrl` → `environment` → default order and are validated before
authentication. Non-loopback HTTP is always rejected, and a non-Clockify HTTPS
host requires `allowNonClockifyHttpsHost: true`.

```typescript
const response = await client.fetch("workspaces/ws-id/example", {
    method: "PUT",
    body: JSON.stringify({ enabled: true }),
});
```

Input `Request` properties are preserved unless `init` overrides them. Header
precedence is input Request → client defaults → `init` → request options → SDK
authentication, so callers cannot replace the configured auth header. With
configured authentication disabled (`auth: false`), an add-on token can be
supplied in the raw call's request options. If a configured provider emits
`X-Api-Key` or `X-Addon-Token`, that scheme wins and the alternate Clockify
auth header is removed. The final merged headers are also checked, so manual
`auth: false` requests cannot carry both schemes. Query
overrides replace existing values; arrays become ordered repeated values and an
empty array removes the key. Signal precedence is request options → `init` →
input Request. Timeout precedence is request options → client options; retry
precedence is request options → client options → two retries. Because
`fetch()` returns the raw `Response`, `timeoutInSeconds` bounds only the wait
for response headers; the caller's abort signal keeps cancelling the body read
(`response.text()`, `response.json()`, the stream) after `fetch()` resolves.

Only `GET`, `HEAD` and `OPTIONS` retry by default, for status `408`, `429`,
`500`, `502`, `503` or `504`. A write that got an answer, a 429 included, is
never sent again (AM-4); see [Retries](#retries).
Retry and timeout controls are
validated before dispatch. Retryable bodies must be cloneable: the SDK builds
one finalized `Request` template, preflights replayability, and dispatches a
fresh clone for every attempt. Caller abort reasons are preserved, retryable
response bodies are cancelled before abort-aware backoff, and authenticated
requests never follow redirects (`redirect: "follow"` is rejected). A 3xx
answer is never retried: it surfaces once as `RedirectNotAllowedError`
(`err.name === "RedirectNotAllowedError"`, with `.status` and `.location`).

## No-network diagnostics

Use `clockifyDiagnostics()` before constructing a client when you want a
local readiness receipt without contacting Clockify. It never returns raw
tokens; auth values are reported only as configured/redacted. Pair it with
`client.health()` for the first live credential probe.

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

The diagnostics receipt includes `checks`, `warnings`, and `next` fields
for operator runbooks and support bundles. It checks `CLOCKIFY_API_KEY`,
`CLOCKIFY_ADDON_TOKEN`, `CLOCKIFY_WORKSPACE_ID`, Node.js 22.13+, and base URL
overrides without creating network traffic.

### Live health check

`clockifyHealth(client)` makes one current-user request. It checks connectivity
and authentication, measures latency, and reads the server `Date` header when
the header is available. The function does not throw. Check `ok`, then read
`user`, `latencyMs`, `serverTime`, or `error` from its result. `ok` means a 2xx
answer. `userState` says whether that answer named a user: `identified`, or
`unavailable` (for example an empty 204).

This health check does not confirm access to `CLOCKIFY_WORKSPACE_ID`. Make a
separate workspace-scoped request when you must verify the pinned workspace, as
shown in the compile-checked
[first health-check example](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/first-health-check.ts).
`client.health()` is a shortcut for the same check.

## Resource modules

One sub-client per OpenAPI tag (33 modules). Two name shapes
co-exist; the table summarises which is which.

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

`iterPages` checks reported positions and remembers at most 5,000 page fingerprints.
Inspect `reason.kind` for `skipped-page`, `repeated-page` or `page-limit`. A repeat
also matches `RepeatedPageError`. Earlier rows may already have reached the caller.
Import the error classes and `PageIntegrityReason` from `@apet97/clockify115-sdk/iter`.

For workspace display settings, `workspaceProfile(client, workspaceId)` from
`@apet97/clockify115-sdk/workspace-profile` reads the current user and workspace.
It identifies the source of fallback values and reports unknown facts explicitly.

For a resource without a scoped iterator (or to walk across
workspaces), call `iterAll` directly with a bound fetcher:

```typescript
import { createClockifyClient, iterAll } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const listProjects = client.projects.list.bind(client.projects);

for await (const project of iterAll(listProjects, { workspaceId: "..." })) {
    console.log(project.name);
}
```

> `.bind(client.projects)` preserves the implicit `this` and the
> method's full type signature. Bare references lose `this`; arrow
> wrappers lose type inference.

### `wrapResource` — scope a resource module directly

A scoped `Workspace` builds `ws.tags`, `ws.projects`, and every other
sub-client with `wrapResource` internally: it injects `workspaceId`
into the first argument of each call. Call `wrapResource` yourself to
get that behavior on a bare resource client, or on any object that
takes the same single-request-object shape (e.g. a third-party client
with matching method signatures):

```typescript
import { createClockifyClient, wrapResource } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const tags = wrapResource(client.tags, "...");

// workspaceId is injected automatically — no need to repeat it.
const list = await tags.list({});
```

Scoping supplies only `workspaceId`. A call such as `ws.projects.create({ name })`
still requires its project fields.

An explicit `workspaceId` passed in the request is still overridden by
the scoped value — the same rule `Workspace` uses.

### Expense date filtering

Clockify's expense-list route ignores `start` and `end`. Use the exported
`listExpensesFiltered` helper instead of forwarding those inert query keys. It
walks the typed `{expenses:{expenses:[...]}}` envelope across bounded pages,
applies inclusive date-only or RFC3339 bounds (up to nine fractional digits) with an explicit `Z`/offset
client-side, and returns a warning plus lossless continuation metadata:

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

`limit` is the total returned-record cap; `pageSize` controls each wire
request. `Last-Page` is authoritative when present. Without it, the helper
uses page length plus the required bounded `maxPages` fallback. To resume,
pass `meta.nextPage`, `meta.nextOffset`, and `meta.nextMaxPages`; the offset
preserves records when the total limit stops inside a filtered page, while the
continuation-specific page bound stays runnable near the supported ceiling.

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

`paginatedList(fetcher, baseRequest, options)` wraps `iterAll` /
`iterPages` into one value you can return from a function or store in
state, then iterate, collect, or page through later:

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

This is purely additive to `iterAll` / `iterPages` above — use
whichever fits. `iterAll` is lighter weight when a bound method is
already at hand; `paginatedList` is preferable for a single value to
pass around (return from a function, store in state, call `.toArray()`
on later).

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
| `ConflictError`           | 409    | Idempotency / uniqueness conflict (e.g. duplicate tag).           |
| `RateLimitError`          | 429    | Rate limit exceeded. Carries `retryAfterMs` + `rateLimitResetAt`. |
| `InternalServerError`     | 500    | Upstream failure.                                                 |
| `ServiceUnavailableError` | 503    | Backend overloaded or maintenance.                                |
| `ClockifyApiTimeoutError` | —      | `timeoutInSeconds` elapsed before a response.                     |
| `AddonTokenRestrictionError` | 401 | Add-on-token request hit an endpoint outside the add-on token's reach (body says "API is not accessible"), regardless of manifest scopes. Map a raw add-on-token 401 with `mapAddonTokenRestriction`; API-key 401s stay raw. |

`code` (from `classifyClockifyError`, see [Error codes](#error-codes) below)
and `body` (the raw server response) are the error contract: match on those
for retry logic, error routing, or user-facing messages. `message` is a
generic, generated string (`"BadRequestError\nStatus code: 400"`) that does
not vary with the failure reason and is not documented per-code — it is a
debugging aid, not a machine-readable signal.

HTTP error classes and SDK timeouts share per-class `Symbol.for` markers
across compatible ESM and CommonJS builds in the same JavaScript agent.
An object with a matching status or name alone fails the HTTP error guards.
Code with access to the symbol registry can deliberately forge a marker.

If reading an HTTP error body fails, `rawResponse` retains the status and
headers (including `Retry-After`) and `cause` carries the read failure.
Caller cancellation and the request timeout still take precedence.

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

`getRequestIdFromError` returns the request ID from the raw error response
when the server echoes `X-Request-Id`, or the server-side `x-amz-cf-id`
correlation ID when it does not. Clockify currently uses the latter response
header, so the helper gives logs a useful server correlation value without
pretending the request ID was echoed.

`promoteApiError(err)` is a no-op on values it doesn't recognise, so
it's safe to drop into any existing catch. Type-guard predicates
(`isClockifyApiError`, `isRateLimitError`, `isConflictError`,
`isInternalServerError`, `isServiceUnavailableError`) are exported
too if you prefer narrowing without re-allocating the error.
They classify by status, so they also match the base `ClockifyApiError`;
`retryAfterMs` / `rateLimitResetAt` exist only on a promoted `RateLimitError`,
and `getRateLimitFromError(err)` reads the same window off an unpromoted error.

```typescript
try { await client.tags.list({ workspaceId }); }
catch (err) {
    if (!isClockifyApiError(err)) throw err; // not from the SDK
    if (isRateLimitError(err)) {
        const resetAt = getRateLimitFromError(err)?.resetAt;
        await sleep(resetAt != null ? Math.max(0, resetAt.getTime() - Date.now()) : 1000);
    }
    logger.error({ status: err.statusCode, requestId: getRequestIdFromError(err) });
}
```

`getRateLimitFromError` reads the window off a failed request, and
`getRateLimit` reads it off the headers `withResponse` exposes. Both find
only the headers that Clockify sends, and it documents none: no response
in this project's evidence has an `X-RateLimit-*` header, and a 429 seen
on a Trial-plan workspace in production had neither `Retry-After` nor
`X-RateLimit-*`. Expect `undefined`, keep to the plan's documented rate
(20 requests a second on TRIAL, BASIC, STANDARD and PRO), and let the
client's retry back off exponentially when no window is given:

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

Non-HTTP failures have three distinct paths:

| Value | Cause | Caller action |
| ----- | ----- | ------------- |
| `ClockifyConnectionError` after `promoteApiError` | The underlying `fetch` failed before getting a response (DNS, TLS, ECONNRESET, `TypeError: fetch failed`), or the connection dropped while the body of a 2xx was read (`TypeError: terminated`). In the second case `statusCode` and `rawResponse` keep the status the server sent. | Retry with backoff; surface as an offline state. Check `classifyWriteOutcome` before repeating a write. |
| The exact `AbortSignal.reason` (`AbortError` for a default `controller.abort()`) | The caller cancelled the operation. | Do not retry. |
| `ClockifyApiTimeoutError` | The request exceeded `timeoutInSeconds`. | Retry with backoff when appropriate. |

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
    if (isConnectionError(e)) {
        // backoff and retry, or fail fast
    }
    throw e;
}
```

The generated request keeps `signal.reason` unchanged. `isAbortError`
recognizes the default `AbortError` shape and `ClockifyAbortError`.
If you call `controller.abort(customReason)`, compare the caught value
with `controller.signal.reason`; an arbitrary custom value cannot be
identified as an abort without the signal that supplied it.

### Error codes

Use `classifyClockifyError(err)` when you want the same stable
recovery vocabulary used by the CLI and MCP surfaces:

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

`classifyClockifyError` returns `{ code, recovery, retryable,
statusCode?, serverCode?, message }`. The stable `code` comes from
`spec/surface/error-codes.json`; `serverCode` preserves any Clockify
body-level code.

Use `getStableErrorCode(err)` when only the shared stable code is
needed. Use `getErrorCode(err)` when you specifically want the
server-side body code from Clockify:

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

`getErrorCode` reads `body.code` first, then `body.error.code`;
returns `undefined` when neither is present.

## Retries

By default the SDK retries GET, HEAD and OPTIONS up to **2 times** on 408, 429,
500, 502, 503 or 504. It uses `Retry-After` or `X-RateLimit-Reset` when present.
Otherwise the delay starts at 1 s and doubles up to 60 s with ±20% jitter.

Writes are never sent again after an answer, including a 429 with Clockify's
`Too many requests!` message (AM-4). A timeout, lost connection, 5xx or any 429
ends the write, and adding a status to `retryableStatusCodes` cannot change that.
`retryMutationMethods` (and `PUT` or `DELETE` in `retryPolicy.retryableMethods`)
allows a repeat only for an operation whose behaviour-model evidence shows that
repeating it is harmless for the caller's token type. No operation has that
evidence today, so the option repeats nothing, and a raw `client.fetch` write is
never repeated. After a 429 on a write, read the record back before you send it
again.

A connection that drops while the body of a 2xx is read is a transport failure
too. A `GET`, `HEAD` or `OPTIONS` is sent again, like one that failed before
the response headers, from the same budget as its status retries: `maxRetries`,
or the `maxRetries` of a `retryPolicy`, whose `composedFetch` reads a typed
call's body ahead while a retry remains. So is a read whose 2xx body outlasts
`timeoutInSeconds`.

A `PUT` or `DELETE` that received a 2xx status is never sent again, by either
retry layer, opted in or not: the 2xx says the server applied it. That holds
whatever ends the call after the status: a body cut off, a timeout while an
`afterResponse` hook still runs, or a timeout while the body is read. A cut
rejects as a connection error that keeps the status; a timeout rejects with the
`ClockifyApiTimeoutError`, whose `statusCode` keeps the 2xx. Both read
`possibly-committed`. A body the SDK hands over as a stream,
from `client.fetch()` or a binary operation, is never read ahead, so a cut
there is the caller's own read error.

The two retry layers take the same opt-in for PUT and DELETE, which today
changes nothing because no operation has harmless-repeat evidence:

- For generated methods, `retryMutationMethods: true` on the client or on one request.
- For `composedFetch`, `"PUT"` or `"DELETE"` in `retryPolicy.retryableMethods`.

`POST`/`PATCH` are never auto-retried by either layer, regardless
of these options — they are not idempotent enough to retry blindly. Supplying
either method in `retryPolicy.retryableMethods` throws synchronously instead of
creating a policy that contradicts this guarantee.

When you pass `retryPolicy`, including `false`, the factory sets the generated
client's client-level `maxRetries` to `0`. A policy object uses the
`composedFetch` retry layer, while `false` also disables that layer. A positive
per-request `maxRetries` overrides the client setting and can re-enable
generated retries, so do not combine it with `retryPolicy`. Omit `retryPolicy`
when you want the generated client's `maxRetries` option to apply.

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

No option resends it. Read the record back, then decide:

```typescript
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";

const result = await runWrite(() => client.tags.update(request));
if (result.status === "possibly-committed") {
    // result.cause is "rate-limited" (with retryAfterMs) for a 429: read the tag back
    // and send the update again only if it did not apply.
}
```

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

`isClockifyRateLimitBody` tells Clockify's own 429 (a JSON object whose own `message`
is exactly `Too many requests!` or `Too many requests`, complete valid UTF-8 JSON
within 64 KiB) from a proxy's, such as `Rate exceeded`. It changes how long a read
waits, not the write outcome: either kind of 429 leaves a write uncertain, and
`runWrite` reports it with cause `rate-limited`. An empty 404 after
`workspaces.addLimitedUsersWithInfo` can also mean the member was added.
Read back the member before acting.

Known Node connection failures such as `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`,
`UND_ERR_CONNECT_TIMEOUT` and refused certificate codes can prove that nothing
was sent. A reset, an unknown connection code or a missing code leaves the write
uncertain. See [queue timeouts](#staying-under-the-rate-limit) for the pacer exception.

Save a unique marker before creating a record. `runWrite` from
`@apet97/clockify115-sdk/write-outcome` calls the write function once and returns
`created`, `refused` or `possibly-committed`. A typed create that returns a new record
requires a nonblank string `id`. For a custom promise, provide `extractId` for
another shape or `extractId: false` for a write without an ID.

```typescript
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";

const result = await runWrite(() => client.timeEntries.create({ workspaceId, body }));
if (result.status === "possibly-committed") {
    console.warn("Check the saved marker before continuing.", result.cause);
}
```

Supply `readBack` or call `resolveUncertainWrite` to search for the marker.
A search can report `found`, `absent` or `unreadable`. Only a complete search
can establish absence. The SDK checks an empty search once more and never
resends the write. `createClockifyLag` from `@apet97/clockify115-sdk/lag`
provides bounded waits for delayed records and stale rates. Set `scale: 0`
in tests to keep the reads and skip the waits. For a time entry from this run,
pass `settlement: { kind: "current-run-time-entry", writtenAt, writeDeadlineMs }`.
The first search waits twice the write deadline from the uncertain answer.

## Staying under the rate limit

The SDK can retry a read after a 429. It never sends a write again after a
429, whatever the message: the write may have taken effect, so check the record
before proceeding. A bulk job using
`mapBounded` with concurrency 4 and 100 ms latency sends about 40 requests
per second, twice the rate measured with a Trial key.

`createRequestPacer` spaces requests evenly so a job stays under the limit instead of finding it
through 429s. It is opt-in: pass its `fetch` to the client. Use it for imports, exports, syncs and
anything else that sends many requests to one workspace; single interactive calls do not need it.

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
  the upstream `fetch`: the pacer reads the clock in the same synchronous step that makes the
  call. So neither a timer that fires late on a busy event loop nor a busy turn between a request's
  slot and its call lets two start closer. Idle time is not saved up, so a pacer that sat idle does
  not release a burst.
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

Share one pacer per workspace. Every client, worker and helper that calls the same workspace with
the same credential passes the same `pacer.fetch`; two pacers at 15/s send 30/s. The Trial probe
used one key on one workspace, so whether that limit counts per key or per workspace is not
measured; Clockify documents the add-on limit per workspace.

With `mapBounded`, concurrency caps the requests in flight and the pacer caps how many start each
second, so a job runs at about the smaller of concurrency / latency and `requestsPerSecond`.
Concurrency of rate × latency is enough (15/s × 0.1 s = 1.5, so the default 4 covers it). More
concurrency adds no throughput: the extra calls wait in the pacer's queue, and their latency and
their `timeoutInSeconds` include that wait.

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

Timeouts throw `ClockifyApiTimeoutError`. Caller aborts reject with the
effective signal's exact `reason` (including custom `Error` or primitive
reasons), so cancellation remains distinguishable from SDK timeouts.

### Whole-operation deadlines

`timeoutInSeconds` starts when the client hands a request to `fetch`, so the wait
in a [request pacer](#staying-under-the-rate-limit)'s queue counts against it. Async suppliers of headers,
credentials (`authProvider`) and the base URL run before that, bounded only by
the abort signal. For a deadline from the call to the parsed result, pass
`AbortSignal.timeout(ms)`, combined with your own signal when you have one:

```typescript
const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);

await client.projects.list({ workspaceId: "..." }, { abortSignal: deadline });
```

The deadline rejects with the signal's `TimeoutError`, and the caller's abort
with its own reason. Keep `timeoutInSeconds` too when each attempt of a retried
request needs its own limit.

### `timeoutMs` shorthand

The axioms doc and most of the JS ecosystem use **milliseconds**
(`setTimeout(ms)`, `AbortSignal.timeout(ms)`). The generated per-call
option is `timeoutInSeconds`. The conversion is straightforward:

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

We don't ship a `timeoutMs` field on `RequestOptions` because
adding a generated-client-overlapping field would create two ways to spell the
same thing — small ergonomic gain, real risk of "set both,
which one wins?" footguns. The conversion is a single division
when you want it.

## Per-request options

The generated client already takes per-call options as its last argument
(`maxRetries`, `timeoutInSeconds`, `abortSignal`, `queryParams`, `headers`).
The `request-options` subpath gives them a stable public type and small
builders so you never reach into generated internals:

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

`ClockifyRequestOptions` omits `addonToken` — auth belongs on the client, not
on individual calls. Header values are stringified; `withRequestTimeout`
rejects non-positive timeouts and `withIdempotencyKey` rejects empty keys
(see [Idempotency keys](#idempotency-keys)).

## Operation receipts

`toOperationReceipt()` wraps a generated call in the same receipt vocabulary
the CLI and MCP surfaces emit — `status`, `headers`, `requestId`, `rateLimit`,
`changed`, `warnings`, `next` — without swallowing errors:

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

Errors still throw. Catch them and call `toOperationErrorReceipt()` for the
matching error receipt with a stable `code`, `retryable` flag, and `recovery`
hints. For a write, pass `{ write: true }` and decide on `replaySafe`.
If a write may have applied, both `replaySafe` and `retryable` are false.
Read the record back by its marker. A create receipt requires the created record's ID.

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

Most Clockify updates replace the whole record: a field you leave out is reset.
`@apet97/clockify115-sdk/updates` reads the current record, merges your change and
sends the complete body. It sends nothing when every field you give already has
that value; a reordered list counts as a change, and so does a policy's
`hasExpiration`, which no read returns. It throws `UnsafeUpdateError`
when the record cannot be written back, for example because it lacks a field that
the update would reset, and `TypeError` for a field it does not know or a value of
the wrong type.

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
`expenseCategoryUpdate`, `holidayUpdate`, `invoiceUpdate`, `projectUpdate`,
`tagUpdate`, `taskUpdate`, `timeEntryUpdate`, `timeOffPolicyUpdate` and
`webhookUpdate`. Use `update.changed(record, patch)` and
`update.body(record, patch)` to preview a change or to send it yourself.

A list in the patch replaces the list. An object is merged: the parts of a
policy's `approve`, `automaticAccrual`, `automaticTimeEntryCreation` and
`negativeBalance` and of a holiday's `datePeriod` that you leave out stay as they
are. `timeOffPolicyUpdate` needs `hasExpiration` in every patch, because Clockify
never returns it. It never returns the color of a holiday either, so pass `color`
to `holidayUpdate` if it has one.

`invoiceUpdate` adds `TAX` to `visibleZeroFields` when the invoice has a tax, and
refuses an invoice with an item that would lose or gain a tax, unless the patch
sets `taxPercent`: the update would make every item apply only the first tax.

Another write between the read and the update is overwritten: Clockify has no
conditional writes. An invoice is read back after its update. If only that fails,
the error says that the invoice was updated.

## Lookups and the running timer

Some records have no route of their own. `@apet97/clockify115-sdk/lookup` finds
them in their list: `findCustomField`, `findExpenseCategory`, `findHoliday`,
`findTimeOffRequest` and `findUserGroup`. `undefined` means that every page was
read. `listGroupMembers` reads every member of a user group.

`@apet97/clockify115-sdk/timer` finds and stops the running timer of one user. The
documented routes for a group's members and for stopping a timer do not work, so
the client has no method for them.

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

`@apet97/clockify115-sdk/operations` describes every operation of the API as data:
method, path, host, effect, JSON schema of the input, and the MCP tool and CLI
command that cover it. Use it to find an operation, check input before sending
it, and call an operation chosen at run time. Import `/operations` to use
the catalog directly. The workspace's `plan` and `apply` methods also load
it on demand.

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

`createClockifyClient` still wraps your `fetch` with
`composedFetch` for `User-Agent` + `X-Request-Id` injection. Pass
`userAgent: false` or `requestId: false` to opt out if your proxy
already does that.

## Webhooks

After verifying the delivery, use `decodeWebhookPayload(event, payload, { workspaceId })`
from `@apet97/clockify115-sdk/webhook-codecs`. The optional workspace check requires a
matching top-level `workspaceId`. On success the decoder returns the original payload
and its evidence level. A failure reports `invalid-payload`, `event-mismatch` or
`workspace-mismatch`. `WEBHOOK_PAYLOAD_EVIDENCE` covers all 51 events. Two shapes
have recorded deliveries, three have constructed examples and 46 remain unverified.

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
        tagIds: [],
        userId: "65a3a1c8e8a31234567890ab",
        billable: true,
        taskId: null,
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

Both accept headers as `Headers`, `Map<string,string>`,
`Record<string, string|string[]>`, or `Array<[name, value]>`, and accept several
secrets so a secret can be rotated without rejecting deliveries. They also accept
the older header name `Clockify-Signature-Token`. The scheme is a **shared
secret**, not an HMAC over the body: treat it as a credential, and use HTTPS.

Deliveries are at least once and can repeat: a retry carries the same body and a
different `Idempotency-Key`, so deduplicate by the entity in the body, not by
that header. Find the deliveries your endpoint missed in the last seven days with
`undeliveredWebhookEvents`. It reads every page, and throws when `maxPages` stops
it before the end:

```typescript
import { undeliveredWebhookEvents } from "@apet97/clockify115-sdk/webhooks";

for await (const missed of undeliveredWebhookEvents(client, { workspaceId, webhookId })) {
    console.log(missed);
}
```

The payload types describe what Clockify documents and what was recorded from
live deliveries. `constructEvent` does not validate the payload at runtime.

## Hooks and middleware

`createClockifyClient` accepts lifecycle hooks for observability
piping (Datadog, Honeycomb, structured logs, retry telemetry):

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

Hooks are best-effort: a hook that throws is logged via
`console.warn` but never blocks the request. Hooks may be sync or
return a Promise.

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

To reuse the composed fetch outside the SDK (e.g. wrap another SDK
with the same observability layer):

```typescript
import { composedFetch } from "@apet97/clockify115-sdk/composed-fetch";

const myFetch = composedFetch({
    hooks: { beforeRequest: ({ method }) => console.debug(method) },
    retryPolicy: { maxRetries: 5 },
});
```

### OpenTelemetry spans

`@apet97/clockify115-sdk/otel-hooks` turns the same lifecycle hooks into
OpenTelemetry HTTP semantic-convention (v1.27, stable) span
attributes. Bring your own tracer — the SDK does not depend on
`@opentelemetry/api` at runtime, only on the convention strings:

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

`otelHooks(...)` returns a plain hooks object, so it composes with any
other hook set from the section above.

## Idempotency keys

Clockify's server does not currently honor `Idempotency-Key`
headers. The SDK still lets you set the
header on any write — the value passes through unchanged so that:

- Observability layers (CDNs, edge proxies) can use it for
  client-side dedup.
- Code is future-ready if/when Clockify adds server-side
  idempotency support.

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { randomUUID } from "node:crypto";

const client = createClockifyClient();

const tag = await client.tags.create(
    { workspaceId, name: "weekly-review" },
    { headers: { "Idempotency-Key": randomUUID() } },
);
```

The header threads through the generated client's `RequestOptions.headers` and is
sent on the wire as `Idempotency-Key: <uuid>`. See
`examples/pass-idempotency-key.ts` for a runnable script.

## ESM and CommonJS

```javascript
// ESM
import { createClockifyClient } from "@apet97/clockify115-sdk";
```

```javascript
// CommonJS
const { createClockifyClient } = require("@apet97/clockify115-sdk");
```

Both module systems resolve via the modern dual-tier `exports`
map (`import`/`require`, each `{ types, default }`). TypeScript picks the correct `.d.ts` per consumer's
`moduleResolution`. Subpaths (`@apet97/clockify115-sdk/iter`,
`/webhooks`, `/composed-fetch`, `/create-client`, `/diagnostics`,
`/with-response`) work in both. The
`/with-response` subpath ships the `withResponse(...)` helper for
lifting `HttpResponsePromise` into a flat `{ data, response, headers,
requestId, status }` shape:

```typescript
import { createClockifyClient, withResponse } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const { data: tags, requestId, status, headers } = await withResponse(
    client.tags.list({ workspaceId: "..." }),
);

console.log(`request ${requestId} returned ${status} with ${tags.length} tags`);
console.log(`last page: ${headers.get("Last-Page")}`);
```

Use `withResponse` when the parsed body alone is not enough — status,
headers, or a correlation ID for logs. Plain `await client.tags.list(...)`
stays the right shape for the common case (body only). Errors thrown
by the wrapped method propagate unchanged; `withResponse` only
restructures the success path.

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
| List a user's time entries that start in a window, however Clockify reads the bounds (it read them as the user's wall-clock time) | `entriesStartingIn(timeEntries, userId, window)` (pages and filters for you), or by hand `entryListBounds` (the bounds to send, 14 hours wider on each side), `entryStartsIn` (keep the rows in the window), `startOfDayIn` (a day's first instant in a time zone) | `@apet97/clockify115-sdk/dates` |
| Build typed report filters + narrow report responses | `summaryFilter`, `detailedFilter`, `detailedEntries` | `@apet97/clockify115-sdk/reports` |
| Run a bounded-parallel bulk operation with collected failures (`ok` is in completion order, without indexes) | `mapBounded` | `@apet97/clockify115-sdk/bulk` |
| Run a bulk job over an array or a stream with one outcome per item, its index, cancellation and bounded memory; see [Bulk work](#bulk-work) | `mapBoundedStream` | `@apet97/clockify115-sdk/bulk` |

Archive/delete helpers take an `ArchiveThenDeleteAdapter<TCurrent>` with typed
`getCurrent`, `archive`, and `delete` callbacks; see the compile-checked
[`SDK Helper Cookbook`](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/cookbook.md#archive-then-delete). Clients must preserve editable
state in the replacement-body archive request; see the compile-checked
[`client adapter example`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/archive-then-delete-client-adapter.ts).

The `ensure` helpers are pure (you inject `list`/`create`/`archive`/`delete`),
so they reuse instead of duplicating on a re-run — Clockify does not enforce
name uniqueness, so a naive create silently makes a second "Acme".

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

Every started item yields exactly one outcome, except when your loop exits early. Then the outcomes the loop has not
read are dropped: those of the items in flight, which are aborted and awaited, and those of items that had already
finished and were waiting to be read, up to `concurrency` items in all. So after an early exit an item that was never
yielded may have run to the end, and a write it made may have been applied. After the stream ends on its own, after
`stopOnError` or after an abort, an item that was never yielded was never started.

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
