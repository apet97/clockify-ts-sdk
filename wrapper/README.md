# @apet97/clockify115-sdk

[![CI](https://img.shields.io/github/actions/workflow/status/apet97/clockify-ts-sdk/ci.yml?branch=main&label=CI)](https://github.com/apet97/clockify-ts-sdk/actions/workflows/ci.yml)
[![CodeQL](https://img.shields.io/github/actions/workflow/status/apet97/clockify-ts-sdk/codeql.yml?branch=main&label=CodeQL)](https://github.com/apet97/clockify-ts-sdk/actions/workflows/codeql.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/LICENSE)

TypeScript SDK for the [Clockify](https://clockify.me) REST API. It has all 175 operations as
`client.<resource>.<verb>()` methods in 33 resource modules, with typed requests and responses. It works from ESM and
CommonJS on Node.js `>=22.13.0`. It is an unofficial community package, not affiliated with CAKE.com or Clockify.
The `-115` suffix keeps a distance from the trademark.

| You need | Read |
| --- | --- |
| The first call | [Install](#install), [Quick start](#quick-start), [Authentication](#authentication) |
| All records of a list | [Pagination](#pagination) |
| A failed request | [Error handling](#error-handling), [Retries](#retries), [Rate limit](#staying-under-the-rate-limit), [Timeouts](#timeouts-and-abort-signals) |
| A safe write | [Safe updates](#safe-updates), [Plan and role checks](#plan-and-role-checks), [Operation receipts](#operation-receipts) |
| Events from Clockify | [Webhooks](#webhooks) |
| Workspace features | [Intents, plan and apply, sync, reports and more](#workspace-features) |

Other documents:

- [Reference docs](https://apet97.github.io/clockify-ts-sdk/) and the [operation behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/) (role checks, settings, API quirks)
- [One page per resource module](https://github.com/apet97/clockify-ts-sdk/tree/main/wrapper/docs/resources): the 175 generated SDK operations
- [Runnable examples](https://github.com/apet97/clockify-ts-sdk/tree/main/wrapper/examples) and [offline workspace examples](https://github.com/apet97/clockify-ts-sdk/tree/main/examples#offline-workspace-examples)
- [API behavior that the specification does not state](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md)
- [Cookbook](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/cookbook.md), [all guides](https://github.com/apet97/clockify-ts-sdk/tree/main/docs), [changelog](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/CHANGELOG.md), [issues](https://github.com/apet97/clockify-ts-sdk/issues)
- [MCP host compatibility](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/mcp-host-compatibility.md): client setup and Reports App support

## Install

```bash
npm install @apet97/clockify115-sdk
```

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout, then `npm install` the `.tgz` files (with `-g` for the CLI or MCP server, together with the SDK file).

| Runtime | Minimum | Tested |
| --- | --- | --- |
| Node.js | **22.13.0** (global `fetch`, `AbortSignal.timeout`, `randomUUID`) | 22.13, 24, 26 (CI) |
| Cloudflare Workers | `/create-client` and `/webhooks` bundle without `nodejs_compat` | tested |
| TypeScript | **5.0** (types verified under `moduleResolution: "Bundler"`) | 7.x, and a 5.x consumer contract |
| Bun, Deno (`npm:` specifier) | expected to work | not in CI |
| Browsers | read-only flows work; **do NOT ship `apiKey` to a browser** | not in CI |

The `/create-client` and `/webhooks` entries also bundle for browsers. Webhooks use Node `timingSafeEqual` when it
exists. Other runtimes compare all bytes of equal-length tokens with XOR.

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

`createClockifyClient` wraps `fetch` with `composedFetch`, which adds `User-Agent` and `X-Request-Id`, and applies your
hooks and retry policy.

## Authentication

Give one of `apiKey` and `addonToken`, never both. The types reject both at compile time, and the factory also at
runtime.

| Scheme | Header | Use |
| --- | --- | --- |
| Personal API key (`apiKey`) | `X-Api-Key` | Server scripts, CI, agents that act as you. Get the key in [Clockify profile settings](https://app.clockify.me/user/settings). |
| Marketplace add-on token (`addonToken`) | `X-Addon-Token` | Code in your Clockify add-on. The token comes from the install JWT. |

```typescript
const personal = createClockifyClient({ apiKey: "..." });
const addon = createClockifyClient({ addonToken: "..." });
```

Both take any `Supplier<string>`: a string, a `Promise<string>`, or a sync or async function. Use a function for a token
that rotates: `apiKey: () => fetchTokenFromVault()`.

### Env-var fallback

Without both options, the factory reads `CLOCKIFY_API_KEY`, then `CLOCKIFY_ADDON_TOKEN`. An explicit option wins. An
empty value counts as absent. If both are unset, the factory throws.

### Service routing

`routing` selects a validated base URL for each service, from the
[approved profile set](https://github.com/apet97/clockify-ts-sdk/blob/main/spec/surface/service-routing-matrix.json).

```typescript
import { createClockifyClient, type ClockifyRoutingOptions } from "@apet97/clockify115-sdk/create-client";

const routing: ClockifyRoutingOptions = { profile: "global" };
const client = createClockifyClient({ routing }); // auth from env
```

| Profile | Note |
| --- | --- |
| `global`, `developer` | Checked live: the behavior model has values measured in production and in the developer environment |
| `eu`, `us`, `uk`, `au` | The [documented](https://docs.clockify.me/#section/API-URLs) [data regions](https://clockify.me/help/getting-started/data-regions): `https://{euc1,use2,euw2,apse2}.clockify.me/api/v1`, reports under `/report/v1`. A data region needs Pro or Enterprise. |
| `subdomain` | Documented. It puts reports under the workspace subdomain. |
| `custom` | URLs that Clockify does not document. It needs `allowCustomHttpsHosts: true`. |

- Do not pass `routing` with `environment` or `baseUrl`. An invalid value throws before the client exists.
- Precedence for each operation: `baseUrl`, then `environment`, the routing URL of the service, the `servers` override
  of the operation, the default host. So a `custom` profile that names only `regular` leaves `reports` and `audit` on
  their own routes.
- `acknowledgeUnconfirmedRegion` is still accepted and ignored.
- The factory does not accept the `serviceBaseUrls` map of the generated client, so host checks always apply.
- In an add-on, pick no profile. The `backendUrl` and `reportsUrl` claims of the installation token name the hosts of the
  workspace ([Environments](https://dev-docs.marketplace.cake.com/clockify/build/environments-and-regions.html)).

### Allowed hosts

A client sends its credential only over HTTPS and only to these hosts. So a changed environment variable or config file
cannot redirect it:

- `api.clockify.me`, `reports.api.clockify.me`, `auditlog-api.api.clockify.me` and `developer.clockify.me`;
- the regional hosts `euc1.clockify.me`, `use2.clockify.me`, `euw2.clockify.me` and `apse2.clockify.me`;
- a workspace subdomain with one label;
- loopback addresses, also over plain HTTP, for tests.

Pass `allowNonClockifyHttpsHost: true` only for a proxy that you trust with the credential. Plain HTTP stays rejected.

### Add-on scopes

`scopesForOperations` from `@apet97/clockify115-sdk/addon-scopes` lists the required scopes. Also read `unreachable`
and `unverified`. `OperationPolicy` types the scope evidence and the effect of each operation. A scope does not prove
that a role or plan permits the call.

### Custom auth and raw requests

For auth that is not a header (a mock client, custom OAuth, an add-on token from a JWT), construct `ClockifyApiClient`
with `auth: false` or a custom provider. `createClockifyClient` rejects the generated `auth` option. It also adds the
env fallback, request IDs, hooks and retry settings, so prefer it.

`client.fetch()` sends an authenticated request to an endpoint that has no method:

```typescript
const response = await client.fetch("workspaces/ws-id/example", {
    method: "PUT",
    body: JSON.stringify({ enabled: true }),
});
```

- A relative target resolves against the base: `baseUrl`, then `environment`, then the default. An absolute string,
  `URL` or `Request` must have the same origin. The host rules above apply before authentication.
- `init` overrides the properties of an input `Request`.
- Headers, lowest to highest: input `Request`, client defaults, `init`, request options, SDK authentication. A caller
  cannot replace the configured auth header.
- Signal, first wins: request options, `init`, input `Request`. Timeout and retries: request options, then client
  options, then two retries.
- With `auth: false`, you can pass an add-on token in the request options. A configured `X-Api-Key` or `X-Addon-Token`
  provider wins over it. One request never carries both headers.
- A query override replaces the value. An array gives repeated values in order. An empty array removes the key.
- `fetch()` returns the raw `Response`, so `timeoutInSeconds` limits only the wait for the headers. Your abort signal
  still cancels the body read.
- Only `GET`, `HEAD` and `OPTIONS` retry (408, 429, 500, 502, 503, 504). The transport never sends a raw write again,
  whatever the answer or the options. To resend after Clockify's own 429, wrap the call in [`runWrite`](#after-a-write-is-answered-429).
- A retried body must be cloneable. The SDK sends a fresh clone for each attempt, keeps your abort reason and cancels a
  retried response body before the wait.
- The SDK checks timeout and retry options before it sends.
- No authenticated request follows a redirect, and `redirect: "follow"` is rejected. A 3xx raises
  `RedirectNotAllowedError` once, with `.status` and `.location`.

### No-network diagnostics

`clockifyDiagnostics()` checks `CLOCKIFY_API_KEY`, `CLOCKIFY_ADDON_TOKEN`, `CLOCKIFY_WORKSPACE_ID`, Node.js 22.13+ and
base URL overrides without a request. It never returns a token and is also on the `/diagnostics` subpath. `clockifyHealth(client)`, or `client.health()`, sends
one current-user request:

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

The diagnostics receipt also has `checks` and `warnings`. The health check does not throw. Read `ok` (a 2xx answer that is
JSON or empty), `userState` (`identified`, or `unavailable`, for example for an empty 204), `user`, `latencyMs`,
`serverTime` and `error`. It does not check `CLOCKIFY_WORKSPACE_ID`. For that, send a workspace request, as the
[first health-check example](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/first-health-check.ts) does.

## Pagination

Most list endpoints take `page` (from 1, default 1) and `page-size` (default 50) and answer a bare JSON array. Most send
a `Last-Page` header, which the SDK trusts.

A scoped workspace has `iterProjects`, `iterTags` and `iterClients`:

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";

const ws = createClockifyClient().workspace("...");

for await (const project of ws.iterProjects({})) {
    console.log(project.name);
}
```

For another list, give `iterAll` a bound method. A method without `.bind` loses `this`, and an arrow function loses the
types.

```typescript
import { createClockifyClient, iterAll } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const listProjects = client.projects.list.bind(client.projects);

for await (const project of iterAll(listProjects, { workspaceId: "..." })) {
    console.log(project.name);
}
```

The lists of invoices, expenses, expense categories, webhooks, time-off requests, time-off balances and shared reports
answer an object that holds the rows. Take the rows out with `mapPage`:

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { iterAll, mapPage } from "@apet97/clockify115-sdk/iter";

const client = createClockifyClient();
const listInvoices = (request: { workspaceId: string; page?: number; "page-size"?: number }) =>
    mapPage(client.invoices.list(request), (data) => data.invoices ?? []);

for await (const invoice of iterAll(listInvoices, { workspaceId: "..." })) {
    console.log(invoice.number);
}
```

`iterAll(fetcher, baseRequest, options?)` and its limits:

| Option or case | Behavior |
| --- | --- |
| `pageSize` | Default 50. Above 200 throws `RangeError`. The limit is the SDK's: Clockify [answered larger pages](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#lists) on some lists. |
| `startPage` | Default 1 |
| No valid `Last-Page` | A full page starts one more request |
| 5,000 requests (`MAX_WALK_PAGES`) | `IncompletePagesError` if another page is needed |
| `maxPages` of 5,000 or less | Stops there and calls `onTruncated` when pages remain |
| `Last-Page: false` with fewer rows than `pageSize` | The walk continues, but rows can be missing. It calls `onPartialPage`, and `paginatedList(...).collect()` sets `partial: true`. Throw in `onPartialPage` before you delete records that the list does not show. No recording shows such a page. |

Clockify counts a page from the start of the list at the time of the request. So do not delete or archive the records of a
list while you walk through it: each later row moves up, and the next page starts after rows that you never saw. A loop
that deleted nine tags in pages of three left four. Read the whole list first, then change the records:

```typescript
import { createClockifyClient } from "@apet97/clockify115-sdk";

const ws = createClockifyClient().workspace("...");
const old: { id: string }[] = [];

for await (const tag of ws.iterTags({})) if (tag.name.startsWith("tmp ")) old.push(tag);
for (const tag of old) await ws.tags.delete({ tagId: tag.id });
```

`iterPages` yields `{ items, page, hasNextPage }` for each page:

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

It checks the page positions that the server reports and keeps at most 5,000 page fingerprints. An error has
`reason.kind` `skipped-page`, `repeated-page` or `page-limit`, and a repeat also matches `RepeatedPageError`. Earlier
rows can have reached you already. Import the error classes and `PageIntegrityReason` from `@apet97/clockify115-sdk/iter`.

`paginatedList(fetcher, baseRequest, options)` is one value that you can pass on, then iterate, collect or page through:

```ts sdk-include=paginated-list-basic.ts
import { createClockifyClient, paginatedList } from "@apet97/clockify115-sdk";

async function main(): Promise<void> {
    const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
    if (!process.env.CLOCKIFY_API_KEY || !workspaceId) {
        console.error("Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID to run this example.");
        process.exit(1);
    }
    const client = createClockifyClient();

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

A loop of your own also works:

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

### Scoped resources

`client.workspace(id)` has `ws.tags`, `ws.projects` and the other modules. `wrapResource(client.tags, "...")` does the
same for one module, or for any object whose methods take one request object. The scope adds `workspaceId` and replaces
one that you give. The other fields stay yours.

### Expense date filtering

The Clockify expense list ignores `start` and `end`. Do not send them. `listExpensesFiltered` reads the pages and applies
inclusive bounds itself: a date, or RFC3339 with `Z` or an offset and up to nine fraction digits.

```typescript
import { createClockifyClient, listExpensesFiltered } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const result = await listExpensesFiltered(
    client.expenses.list.bind(client.expenses),
    { workspaceId: "..." },
    { start: "2026-06-01", end: "2026-06-30T23:59:59Z", limit: 100, pageSize: 50, maxPages: 20 },
);
console.log(result.items, result.warnings, result.meta.nextPage, result.meta.nextOffset, result.meta.nextMaxPages);
```

`limit` (default 50, at most 10,000) caps the returned records, `pageSize` sets each request, and `maxPages` (default
100) caps the requests. When `meta.hasMore` is true, more records may match. To get them, call again with
`meta.nextPage`, `meta.nextOffset` and `meta.nextMaxPages`. The offset keeps the records when the limit stops inside a
page.

## Error handling

Each non-2xx answer throws a typed error:

| Class | Status | When |
| --- | --- | --- |
| `ClockifyApiError` | any | Base class. Has `statusCode`, `body`, `rawResponse`, `cause`, `request`. |
| `BadRequestError` | 400 | Malformed body or query |
| `UnauthorizedError` | 401 | Missing or wrong `X-Api-Key` or `X-Addon-Token` |
| `ForbiddenError` | 403 | Not permitted |
| `NotFoundError` | 404 | No such route or record. Most wrong or deleted IDs answer 400 instead, so match on the code `not_found`. |
| `MethodNotAllowedError` | 405 | Wrong verb |
| `ConflictError` | 409 | Conflict with the state of the record. A duplicate name answers 400. |
| `RateLimitError` | 429 | Has `retryAfterMs` and `rateLimitResetAt` |
| `InternalServerError` | 500 | Upstream failure |
| `ServiceUnavailableError` | 503 | Overload or maintenance |
| `ClockifyApiTimeoutError` | none | `timeoutInSeconds` elapsed |
| `AddonTokenRestrictionError` | 401 | The add-on token cannot use this endpoint, whatever the scopes (body says "API is not accessible"). `mapAddonTokenRestriction` makes it from a raw add-on-token 401. |

Match on `code` (from `classifyClockifyError`, see [Error codes](#error-codes)) and on `body`, the raw server response.
`message` is generated text such as `"BadRequestError\nStatus code: 400"`, for debugging only.

The client throws these classes itself, so test with `instanceof`:

```typescript
import {
    ClockifyApiError,
    RateLimitError,
    classifyClockifyError,
    getRequestIdFromError,
} from "@apet97/clockify115-sdk";

try {
    await client.tags.get({ workspaceId: "...", tagId: "deleted-tag-id" });
} catch (err) {
    if (classifyClockifyError(err)?.code === "not_found") console.log("tag is gone");
    else if (err instanceof RateLimitError) await sleep(err.retryAfterMs ?? 1000);
    else if (err instanceof ClockifyApiError) {
        console.error(`request ${getRequestIdFromError(err)} failed with ${err.statusCode}:`, err.body);
        throw err;
    }
}
```

- The guards `isClockifyApiError`, `isRateLimitError`, `isConflictError`, `isInternalServerError` and
  `isServiceUnavailableError` classify by status, so they also match a `ClockifyApiError` that you made yourself.
  `promoteApiError` gives such an error its class. It returns every other value unchanged.
- `err.request` names the failed call, also after a timeout or a lost connection:
  `{ method: "GET", path: "/workspaces/{workspaceId}/tags" }`. It holds no ID and no query. An error of the raw
  `client.fetch` does not have it.
- `getRequestIdFromError` returns the `X-Request-Id` that the server echoes. Else it returns `x-amz-cf-id`, which Clockify sends.
- An answer of 2xx that is not JSON throws `ClockifyResponseDecodeError`: a proxy or a login page may have answered. For a
  write, that answer proves nothing. To get such text instead, pass `{ jsonDecoding: "tolerant" }` with the call.
  `"strict"` also refuses an empty body.
- If the SDK cannot read an error body, `rawResponse` keeps the status and headers (`Retry-After` included) and `cause`
  holds the read failure. Your abort and the timeout still take precedence.
- The error classes share a `Symbol.for` marker across ESM and CommonJS copies. An object with only a matching name or
  status fails the guards. Code with access to the symbol registry can forge the marker.

`getRateLimitFromError(err)` reads the `X-RateLimit-*` window from an error, and `getRateLimit(headers)` from the headers
of `withResponse`. Clockify documents no such header, no response in the evidence of this project has one, and a 429 on
a Trial workspace had no `Retry-After`. So expect `undefined`, and keep to the plan rate (20 requests a second on TRIAL,
BASIC, STANDARD and PRO).

### Connection failures and aborts

| Value | Cause | Caller action |
| --- | --- | --- |
| `ClockifyConnectionError` | `fetch` failed before a response (DNS, TLS, ECONNRESET, `fetch failed`), or the body of a 2xx dropped (`terminated`; `statusCode` and `rawResponse` keep the status) | Retry a read with backoff |
| `ClockifyApiTimeoutError` | `timeoutInSeconds` elapsed | Retry a read with backoff |
| The exact `AbortSignal.reason` | You cancelled | Do not retry |

Repeat only a read. Clockify may have done a write whose answer was lost:
[classify the write](#classifying-write-outcomes) and read the record back unless the result is `definitely-failed`.

`isConnectionError` is true for each error that `classifyClockifyError` calls `connection_error`, a timeout included.
`isClockifyApiError` is false for a timeout. `isAbortError` knows the default `AbortError` and `ClockifyAbortError`.
After `controller.abort(customReason)`, compare the caught value with `controller.signal.reason`.

### Error codes

`classifyClockifyError(err)` returns `{ code, recovery, retryable, statusCode?, serverCode?, message }`, or nothing for
another value. The CLI and MCP server use the same stable codes. The
[error code list](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/error-codes.md) has each code, and
[troubleshooting](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/troubleshooting.md) each recovery.

```typescript
import { classifyClockifyError } from "@apet97/clockify115-sdk";

try {
    await client.tags.create({ workspaceId, name });
} catch (err) {
    const classified = classifyClockifyError(err);
    if (!classified) throw err;
    console.error(classified.code, classified.recovery);
}
```

`retryable` is about the code and not about your call. It is also true for a write that Clockify stored and whose answer was
lost, so repeat only a read on it. For a write, use [`classifyWriteOutcome`](#classifying-write-outcomes), or
`toOperationErrorReceipt(err, { write: true })`, where `retryable` is false if the write could have applied.

`getStableErrorCode(err)` returns only the stable code. `getErrorCode(err)` returns the Clockify body code (`body.code`,
then `body.error.code`, as a string, or `undefined`). `serverCode` holds the same. Body code `501` is the catch-all
validation code. A duplicate name answers it too, so read the message.

## Retries

By default, a read retries up to **2 times** on 408, 429, 500, 502, 503 or 504. A read is a `GET`, `HEAD` or `OPTIONS`,
or a `POST` that only reads, such as a report. The wait follows
`Retry-After` or `X-RateLimit-Reset`. Without them it starts at 1 s and doubles up to 60 s, with ±20% jitter. A
connection that drops during a 2xx body, or a body that outlasts `timeoutInSeconds`, is also retried for a read, from
the same budget.

A write is not sent again (AM-4). A timeout, a lost connection, a 5xx or a 429 ends it, whatever
`retryableStatusCodes` holds. There are two exceptions:

- Clockify refused it for its own rate limit, and the caller is `runWrite`, `resendRefusedWrite` or a helper that uses
  them. See [After a write is answered 429](#after-a-write-is-answered-429).
- You opted in for `PUT` or `DELETE`, and the behavior model measured a repeat of that operation as harmless for your
  token type. Such a write is retried like a read. Opt in with `retryMutationMethods: true` (client or request). On a
  client with a `retryPolicy`, use `retryPolicy.retryableMethods` instead: there, `retryMutationMethods` works only on a
  call that also sets `maxRetries`.

Operations measured unsafe are never repeated by the transports: a time entry, expense or invoice create,
`invoiceItems.delete`, `balanceAssignment.updateBalanceAssignment`. Neither layer retries another `POST` or `PATCH`,
and `retryPolicy.retryableMethods` with one of them throws. Neither sends a `PUT` or `DELETE` again after a 2xx status: the
server applied it. A later cut or timeout then keeps that status and classifies as `possibly-committed`.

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

- `retryPolicy: false` turns retries off. One request: pass `{ maxRetries: 0 }`.
- `computeDelay: (attempt, response) => ms` replaces the built-in wait, `Retry-After` handling included ([example](#custom-delay)).
  `parseRetryAfterMs` from `/bounded-fetch` reads that header.
- With any `retryPolicy`, the factory sets `maxRetries` of the generated client to `0`. Both layers share one budget for
  each call, and a per-request `maxRetries` fixes it: `maxRetries: 3` in the policy and `1` on the call give 2 requests.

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

### After a write is answered 429

Clockify's own rate-limit refusal is a 429 whose body `message` is `Too many requests!` or `Too many requests`. It comes
before the write is applied, so `runWrite` sends the write again:

- It waits for `Retry-After` (at most 60 s), or 1 s doubled for each resend up to 10 s, plus random jitter of up to half
  that wait.
- It resends at most 10 times (`rateLimitRetries`; 0 sends once). When Clockify names a limit for each hour, as on a Free
  workspace, it does not resend: the wait can be an hour.
- `beforeResend` runs before each resend. Check a job lease and that the record behind the body did not change. A throw
  ends the write. `signal` ends a wait.
- A start or a stop of a timer and the delete of an invoice line do not name the record that they change (see
  [`currentRecord`](#operation-catalog)). Read that record in `beforeResend`, or send the write once with
  `rateLimitRetries: 0`.
- A write refused on every send is `refused` with reason `rate-limited`. Nothing was applied, so you can send it later.
  For a start, a stop or a line delete, read the record again first.

A 429 with another body, a timeout or a 5xx is never resent: the write can have been applied. The result is
`possibly-committed`. Read the record back.

```typescript
import { runWrite } from "@apet97/clockify115-sdk/write-outcome";

const result = await runWrite(() => client.tags.update(request), {
    beforeResend: () => lease.check(), // throws when this worker lost the job
});
if (result.status === "refused" && result.reason.kind === "rate-limited") {
    // Refused every time: nothing was applied.
} else if (result.status === "possibly-committed") {
    // Read the tag back before you send again.
}
```

The result is `created`, `refused` or `possibly-committed`. A typed create must return a nonblank string `id`. For a
custom promise, give `extractId`, or `extractId: false` for a write without an ID. Give `extractId: false` with `readBack`
also for a typed method that returns no record, such as `timeEntries.markInvoiced`. The `Response` of a raw
`client.fetch` is `created` when it is ok, and you read the ID in its body. `resendRefusedWrite(send, options)`
is the loop alone: it resolves with the value or rejects with the last error. A raw `Response` that is still refused
after the last send is its value, so check `ok`. Plan `apply` and `reconcile`,
`stopRunningEntry`, the CLI batch command, the MCP write tools and the add-on SDK use it.
`isClockifyRateLimitRefusal(error)` from `/errors` tells Clockify's refusal from another 429.

### Classifying write outcomes

`classifyWriteOutcome(err)` judges one failure and sends nothing.

| Result | When |
| --- | --- |
| `possibly-committed` | Any answered write (429, another 4xx, 3xx, 5xx), a timeout or abort after dispatch, a lost connection, an oversized or unreadable answer. Read the record back. |
| `definitely-failed` | Proof that the call never went out: `ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_CONNECT_TIMEOUT`, a refused certificate, a timeout before dispatch, a missing path parameter or another input or option that the SDK rejects, a credential that could not be supplied, a full pacer queue. An answered write is never in this class. |
| `unknown` | The SDK cannot classify the error. Investigate before another write. |

A reset or an unknown or missing connection code leaves the write uncertain. `isClockifyRateLimitBody` tells a Clockify
429 (complete UTF-8 JSON within 64 KiB with one of the two exact messages) from a proxy 429 such as `Rate exceeded`.
After `workspaces.addLimitedUsersWithInfo`, an empty 404 can also mean that the member was added.

Save a unique marker before you create a record. To search for it, give `readBack` to `runWrite` or call
`resolveUncertainWrite`. The search reports `found`, `absent` or `unreadable`. Only a complete search proves absence,
and the SDK checks an empty one once more. It never sends the write again. For a time entry of this run, pass
`settlement: { kind: "current-run-time-entry", writtenAt, writeDeadlineMs }`: the first search then waits twice the
write deadline. `createClockifyLag` from `/lag` waits for delayed records and stale rates. In tests, `scale: 0` keeps the
reads and skips the waits.

## Staying under the rate limit

`createRequestPacer` spaces requests evenly, so that a bulk job draws no 429. Use it for imports, exports and syncs, not
for single calls. Without it, `mapBounded` with concurrency 4 and 100 ms latency sends about 40 requests a second, twice
the rate measured with a Trial key.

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

| Credential | Limit | `requestsPerSecond` | Evidence |
| --- | --- | --- | --- |
| API key, Trial workspace | 20 a second, reads and writes together | 15 | Measured on production: a steady 20/s drew 4-11% 429s, 15/s drew none, and the 429s had no `Retry-After` or `X-RateLimit-*`. |
| API key, Free workspace | 30 an hour | none helps | Documented by Clockify, seen in two runs. The error text names the limit (`clockifyErrorDetail`). |
| Add-on token | 50 a second per add-on per workspace | 40 | Documented by Clockify, not measured. 40 leaves a margin. |
| API key, paid plans | not measured | 15 | Raise it while `stats().rateLimited` stays 0. |

On a Free workspace, read time with `client.reports.detailed`: up to 1,000 entries a page, and at most 31 days a
request (documented by Clockify, not measured). In both runs the reports host still answered after the API host had
refused. That was observed, and Clockify does not promise it.

Share one `pacer.fetch` among all clients and workers that use one workspace with one credential. Two pacers at 15/s
send 30/s, and two processes each send their full rate. The probe used one key on one workspace, so it does not show
whether the limit counts per key or per workspace. A concurrency of rate × latency fills the rate (15/s × 0.1 s = 1.5),
so more adds only queue time.

- Requests start at least `1000 / requestsPerSecond` ms apart, measured between the upstream `fetch` calls. Idle time
  is not saved, so no burst follows it.
- The queue holds 5,000 requests. A full queue rejects the next one before it is sent.
- Each attempt takes a slot, the SDK's retries included. The pacer retries nothing.
- After a 429 it halves its rate for `cooldownMs` (default 30000).
- A waiting request rejects as soon as its signal aborts.
- Queue time counts against `timeoutInSeconds`. A timeout before dispatch and a full queue are `definitely-failed` when
  the client sees the unsent mark of the pacer. With `retryPolicy`, or on a frozen request, it cannot, and the result
  stays `possibly-committed`.
- `onWait` gets the queue time of each request. `stats()` returns `started`, `waiting`, `waitedMs`, `maxWaitMs`,
  `rateLimited` and `requestsPerSecond`. The `durationMs` of hooks includes the queue time.
- It uses only timers and `AbortSignal`, so it also runs in Bun, Deno and Workers.

## Timeouts and abort signals

Each attempt has 180 s for a [read](#retries), a report included, and 30 s for a write, headers and typed body included.
For a long report, set `timeoutInSeconds` on the client or on one call. The generated options have no `timeoutMs`; divide by 1000.

```typescript
const client = createClockifyClient({ timeoutInSeconds: 10 });

const ctrl = new AbortController();
setTimeout(() => ctrl.abort(), 5000);

await client.projects.list(
    { workspaceId: "..." },
    { timeoutInSeconds: 3, abortSignal: ctrl.signal },
);
```

A timeout throws `ClockifyApiTimeoutError`. Your abort rejects with the exact `reason` of the signal.

`timeoutInSeconds` can also give a write more than 30 s. A write of a
[plan](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/plan.md) still ends within 30 s.

`timeoutInSeconds` starts when the request goes to `fetch`, so queue time of a
[pacer](#staying-under-the-rate-limit) counts. Async suppliers of headers, credentials (`authProvider`) and the base URL
run before it.

The SDK stops a typed body above 32 MiB and a 429 body above 64 KiB. For a raw or binary response, set the client
`fetch` to `boundedFetch` from `/bounded-fetch`. Its `deadlineMs` lasts until the last decoded byte, and a body above
`maxResponseBytes` raises `ResponseTooLargeError`. Defaults: 180 s for a `GET`, 30 s for a `POST` or another write, 32 MiB.

### Whole-operation deadlines

For a deadline on the whole call, pass a signal:

```typescript
const deadline = AbortSignal.any([callerSignal, AbortSignal.timeout(10_000)]);

await client.projects.list({ workspaceId: "..." }, { abortSignal: deadline });
```

### Per-request options

The last argument of each method takes `maxRetries`, `timeoutInSeconds`, `abortSignal`, `queryParams` and `headers`.
The builders give these a stable type:

```typescript
import { createClockifyClient, requestOptions, withHeaders, withRequestTimeout } from "@apet97/clockify115-sdk";

const client = createClockifyClient();

await client.tags.list(
    { workspaceId },
    requestOptions({
        ...withRequestTimeout(10),
        ...withHeaders({ "X-Request-Id": "tags-page-1" }),
    }),
);
```

`ClockifyRequestOptions` has no `addonToken`: set auth on the client. Header values become strings.
`withRequestTimeout` rejects a value that is not positive, and `withIdempotencyKey` an empty key.

## Operation receipts

`toOperationReceipt(promise, { action, changed, next })` returns the receipt that the CLI and MCP server return:
`status`, `headers`, `requestId`, `rateLimit`, `changed`, `warnings`, `next` and `data`. Errors still throw.
`toOperationErrorReceipt` turns a caught error into a receipt with `code`, `retryable` and `recovery`. For a write, pass
`{ write: true }` and decide on `replaySafe`. If the write could have applied, `replaySafe` and `retryable` are false, so
read the record back by its marker. A create receipt needs the ID of the new record.

```typescript
import { createClockifyClient, toOperationErrorReceipt, toOperationReceipt } from "@apet97/clockify115-sdk";

const client = createClockifyClient();

try {
    const receipt = await toOperationReceipt(client.tags.create({ workspaceId, name }), { action: "tags.create" });
    console.log(receipt.status, receipt.requestId, receipt.data);
} catch (error) {
    const receipt = toOperationErrorReceipt("tags.create", error, [], { write: true });
    if (receipt.replaySafe) console.error("Clockify refused the write:", receipt.code, receipt.recovery);
    else console.error("The write may have applied:", receipt.recovery); // read back first
}
```

## Safe updates

Most Clockify updates replace the record, so a field that you leave out is reset, also on a `PATCH`. The builders on
`@apet97/clockify115-sdk/updates` read the record, merge your change and send the complete body:

```typescript
import { clientUpdate } from "@apet97/clockify115-sdk/updates";

const { entity, changed } = await clientUpdate.apply(
    client,
    { workspaceId, clientId },
    { note: "Invoices go to accounting." }, // the CC list, address and e-mail are kept
);
console.log(changed); // ["note"]
```

The builders are `clientUpdate`, `customFieldUpdate`, `expenseCategoryUpdate`, `expenseUpdate`, `holidayUpdate`,
`invoiceUpdate`, `projectCustomFieldUpdate`, `projectUpdate`, `recurringAssignmentUpdate`, `sharedReportUpdate`,
`tagUpdate`, `taskUpdate`, `timeEntryUpdate`, `timeOffPolicyUpdate` and `webhookUpdate`.
`update.changed(record, patch)` previews a change and `update.body(record, patch)` gives the body. The `clears`
claims of each update in `behavior()`, from `/behavior`, show what Clockify resets.

- A plain `timeEntries.update` without `end` turns a finished entry into a running timer, and `tasks.update` without
  `assigneeIds` removes the assignees. `timeEntryUpdate` and `taskUpdate` keep them. `end: null` in `timeEntryUpdate`
  starts the timer again.
- For a team manager or a member, Clockify drops an archived tag in a time-entry update without an error, also one that
  the entry has already and that `timeEntryUpdate` carries. Compare `tagIds` in the answer. The owner and an admin keep it.
- Nothing is sent when each given field already has that value. A reordered list counts as a change, and so does
  `hasExpiration`, which no read returns.
- A list in the patch replaces the list. An object is merged: `approve`, `automaticAccrual`,
  `automaticTimeEntryCreation` and `negativeBalance` of a policy, and `datePeriod` of a holiday.
- `users` or `userGroups` in the patch of a policy or a holiday that is for everyone limits it to them. The update then
  also sends `everyoneIncludingNew: false` and names nobody in the other list. Give `everyoneIncludingNew: true` beside
  the list to leave it for everyone.
- `UnsafeUpdateError` means that the record cannot be written back, for example when it lacks a field that the update
  would reset. `TypeError` means an unknown field or a wrong type.
- `timeOffPolicyUpdate` needs `hasExpiration` in each patch. Clockify does not return the color of a holiday, so pass
  `color` to `holidayUpdate` if the holiday has one.
- Clockify charges a tax of an invoice only while `visibleZeroFields` names it (`TAX`, `TAX_2`), and adds a tax that it
  starts to charge to every item. So `invoiceUpdate` leaves that field as it is and adds the name of a tax only when the
  patch changes its percentage. A patch that only adds the name is refused when an item does not have that tax.
- Clockify ignores another `type` or `filter` in the update of a shared report and answers 200, so `sharedReportUpdate`
  takes neither. `sharedReportConflicts` names the parts that differ from the stored ones.
- `recurringAssignmentUpdate` finds the assignment in the `start`-`end` window that its reference names.
  `projectCustomFieldUpdate` keeps the project default, which an update without `defaultValue` clears.
- On the Free plan, a project update must send `isPublic: true`, or Clockify answers 403. Pass `{ plan }`, for example the
  `featureSubscriptionType` of the workspace, to `projectUpdate.body` or `apply`. It then sends it, and an explicit
  `false` throws `FreePlanProjectError`.
- Clockify has no conditional writes, so a write between the read and the update is lost. The SDK reads an invoice back
  after its update. If only that read fails, the error says that the invoice was updated.

Three more calls replace a set:

- The bulk time-entry `PUT` (`timeEntries.startTimer`) clears the description, the task and the tags of each entry sent
  without them, and gives no error. `timeEntriesBulkUpdate.apply(client, { workspaceId, userId }, entries)` reads an
  entry first when you leave out its description, project, task or tags, and sends the stored value.
  `.body(records, entries)` does the same from records that you hold. To clear one, send it empty: `tagIds: []`. An entry
  that you move to another project leaves its task behind.
  - Clockify refuses an archived tag here (404), also one that the entry has already. Take the tag out of the archive
    first, or give `tagIds` without it: the entry then loses it. No recording shows if the other entries of that request
    are changed, so read them again.
  - For a member or a team manager it drops a task that is done, without an error: the reply then has `taskId: null`.
- `projects.updateMemberships` replaces the member set. A member left out loses the project, and a member without a rate
  loses the project rate. `projectMembershipsBody(project, body)` keeps current members and their rates. `{ replace: true }`
  sends your list as the whole set.
- `projects.updateEstimate` turns off an estimate that is left out. `projectEstimateBody(project, patch)` keeps it.
  Clockify keeps a new amount only with `active: true` and `type: "MANUAL"` and drops it otherwise, with a 200. The
  helper sends `MANUAL` for you and throws when the amount would be lost. That includes an active budget whose amount
  Clockify hides from you (`null`): without its amount, the update would set it to 0.

```typescript
import { projectMembershipsBody } from "@apet97/clockify115-sdk/updates";

const project = await client.projects.get({ workspaceId, projectId });
const body = projectMembershipsBody(project, { memberships: [{ userId: newMemberId }] });
await client.projects.updateMemberships({ workspaceId, projectId, body }); // existing members stay
```

## Plan and role checks

`planGuard(client, workspaceId)` reads the plan, the `features` and the settings once. `check(action, input)` throws
before anything is sent, and `call(action, input)` checks and sends.

- `PlanUnavailableError` (`code: "plan_feature_unavailable"`): the plan lacks a feature. It has `requiredPlan`,
  `features`, `recovery` and `answer`, what Clockify would reply: `recorded` for this request on this plan, `inferred`
  from the other recorded requests of the feature (also when two features are missing), or undefined without a recording.
  Billable rates answer each kind of request differently, so nothing is inferred for them.
- `SettingsConflictError` (`code: "settings_conflict"`): a setting refuses the call, for example a switched-off feature,
  an end time under Force timer, or a finished entry without a required project, task, tag, description or custom field.
  A required custom field gives `reason: "required-custom-field"` and `setting: "customFields.<id>.required"`. The guard
  reads the fields once, before `timeEntries.create` or `createForUser`, and skips inactive fields and fields with a
  default. A 401 or 403 on that read (an add-on without `CUSTOM_FIELDS_READ`) skips only this check.
- Clockify starts a timer without a required field and then refuses to stop it. So `check` returns a `TimerWarning` with
  `missing` and `text`. Set the fields with `timeEntryUpdate` before you stop the timer: a plain
  `timeEntries.update` clears the other fields of the timer.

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

`checkPlan`, `checkSetting` and `checkSettings` apply the same rules to facts that you have
(`workspacePlanFacts(workspace)`). The fourth argument of `checkSettings` takes the custom fields. The plan matrix is
`spec/model/plans.json` in the repository.

`checkRole(operation, role, settings)` gives the measured answer for a role without a request:

```typescript
import { checkRole } from "@apet97/clockify115-sdk";

const workspace = await client.workspaces.get({ workspaceId });
const answer = checkRole("tags.create", "member", workspace.workspaceSettings);
if (!answer.ok) console.log(answer.denial);
```

The answer is `allow`, `deny`, `varies` or `unknown`. `deny` needs a recording that shows the role or a setting as the
cause. A refusal without one is `varies`. `varies` and `unknown` have `ok: true`, and `unknown` adds a `warning`. With
`ownOnly: true` the role may do this about the caller and not for another person. With `ownRefused: true` it may not do
this about the caller, and nobody recorded it for a person of the caller's team. Run the plan check first. Owner and
admin mostly get the same answers. An admin cannot remove the admin role of another admin, or deactivate another admin
or the owner, and [a few measured cells differ](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/roles-and-permissions.md#what-each-role-can-do).
[Roles and permissions](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/roles-and-permissions.md) lists every answer.

### Guard every write of a client

Pass `writeGuard` as `writePolicy`, and the client runs both checks before each write. It also compares the body with
the measured input limits, as `callOperation` does. The `clk115` CLI and the MCP server do this.

```typescript
import { createClockifyClient, writeGuard, type ClockifyClient } from "@apet97/clockify115-sdk";

const client: ClockifyClient = createClockifyClient({
    apiKey,
    // The guard reads the workspace and the caller through this client, at the first write.
    writePolicy: writeGuard(() => client, { onWarning: (warning) => console.warn(warning) }),
});
// Throws PlanUnavailableError, SettingsConflictError, RoleDeniedError or OperationInputError, and sends nothing.
await client.invoices.create({ workspaceId, body });
```

- The policy runs once for each call that is not a read, `client.fetch` writes included, not again for a retry. A refused
  write was never sent, so it classifies as `definitely-failed`.
- The guard keeps the plan, settings, role and custom fields of a workspace for 60 seconds, or until the client changes a
  custom field or role. It refuses only on facts read for that call: when kept facts refuse, it reads again. When kept
  facts allow a write that Clockify now refuses, Clockify answers.
- A fact that cannot be read does not refuse a write: a failed read (also kept 60 seconds), a hidden or unmeasured role,
  two roles at once, an unmeasured role cell. `onWarning` gets each such cell once.
- A timer that Clockify starts and then refuses to stop is sent, and `onWarning` gets the text and the `TimerWarning`.
  This is a timer without a required field, or one from before a lock date that binds the caller.
- A `client.fetch` write is judged as the operation with its method and path. It is sent unchecked when none matches or
  its body is not JSON text or a form.
- `writePolicy` takes any `(write: WriteRequest) => void | Promise<void>`; a throw refuses the write. `decideWrite(operation,
  input, facts)` is the decision of the guard alone. `operation` is any name that `findOperation` takes, or the official
  operationId that `checkRole` gives, such as `deleteUser`.

## Webhooks

Clockify sends the 32-character signing secret of a webhook in the `Clockify-Signature` header and the event name in
`Clockify-Webhook-Event-Type`. The body is the record itself. `createWebhookReceiver` checks the secret before it reads
the body, limits the size and calls one typed handler for each event:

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

`receiver.fetch` takes a web `Request` and returns a `Response`. `receiver.node` is a Node request listener:
`createServer(receiver.node).listen(8080)`.

| Status | Meaning |
| --- | --- |
| `200` | Accepted. Without a handler or an event header it goes to `onUnhandled`. |
| `400` | The body is not JSON or could not be read |
| `401` | The secret is missing or wrong |
| `405` | The method is not `POST` |
| `413` | The body is larger than `maxBodyBytes` (1 MiB by default) |
| `500` | A handler failed; Clockify delivers the event again |

To verify a delivery yourself, use `verifyClockifyWebhook` (boolean) or `constructEvent` (throws, returns the typed
payload, does not validate it):

```typescript
import { verifyClockifyWebhook } from "@apet97/clockify115-sdk";

if (!verifyClockifyWebhook({ headers: req.headers, expectedToken: secret })) {
    return res.status(401).send("invalid");
}
```

- Both take `Headers`, `Map`, a record or an array of pairs, and several secrets, so you can rotate a secret. Both also
  take the older header `Clockify-Signature-Token`.
- The scheme is a shared secret, not an HMAC of the body. Treat it as a credential and use HTTPS.
- Delivery is at least once. A retry has the same body and another `Idempotency-Key`, so deduplicate by the record.
- `undeliveredWebhookEvents(client, { workspaceId, webhookId })` from `/webhooks` yields the deliveries of the
  last seven days that have the status `FAILED`. It reads each page and throws if `maxPages` stops it first.
- Clockify documents four repeats of a delivery: after 12 seconds, 10 minutes, 30 minutes and 72 hours. Only the first
  three are measured. A delivery that Clockify still repeats has the status `RETRYING`. So after an outage of more than about 40 minutes, pass
  `status: "RETRYING"` too: the default then yields nothing, although events were missed. To drop repeats, remember a
  delivery for more than 73 hours.

`webhooks.create` and `webhooks.update` send the callback URL as you give it. For a URL from a user, call
`assertSafeWebhookUrl(url)` from `/webhooks` first: it throws for a URL without HTTPS, with credentials or with a private
address.

`decodeWebhookPayload(event, payload, { workspaceId })` from `/webhook-codecs` checks a payload after verification.
It returns the payload and its evidence level, or `invalid-payload`, `event-mismatch` or `workspace-mismatch`.
`WEBHOOK_PAYLOAD_EVIDENCE` covers all 51 events: 43 shapes have recorded deliveries (redacted copies in
`spec/evidence/webhook-deliveries/` and `spec/evidence/webhook-log/`) and 8 do not.

- A time-entry delivery names its task and tags as records (`entry.task`, `entry.tags`). Only `TIME_ENTRY_SPLIT` also has
  `taskId` and `tagIds`.
- `NEW_INVOICE`, `INVOICE_UPDATED`, `USER_ACTIVATED_ON_WORKSPACE` and `USER_DEACTIVATED_ON_WORKSPACE` carry no top-level
  `workspaceId`. The decoder accepts that for them, and for `USER_JOINED_WORKSPACE`, `USER_DELETED_FROM_WORKSPACE`,
  `USER_EMAIL_CHANGED` and `USER_UPDATED`, which share the payload (inferred). It still refuses a different ID.

## Lookups and the running timer

`@apet97/clockify115-sdk/lookup` finds records that have no route of their own: `findCustomField`,
`findExpenseCategory`, `findHoliday`, `findTimeOffRequest` and `findUserGroup`. `undefined` means that every page was
read. `listGroupMembers` reads the members of a group. `@apet97/clockify115-sdk/timer` finds and stops the running timer
of a user. `timeEntries.updateForUser` with an `end` also stops it, but answers 404 when no timer runs.

```typescript
import { stopRunningEntry } from "@apet97/clockify115-sdk/timer";

const stopped = await stopRunningEntry(client, { workspaceId, userId });
console.log(stopped.running ? `stopped ${stopped.entry.id}` : "no timer was running");
```

## Workspace features

| Feature | Entry | Guide and example |
| --- | --- | --- |
| Can this caller do this action? | `ws.can`, `ws.capabilities`, `loadWorkspaceCaller` | [Capabilities](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/capabilities.md), [example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/capabilities.mjs), [required fields](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/entry-fields.mjs), [evidence](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/workspace-evidence.md) |
| Log time, start and stop by name | `ws.work`, `ws.projects.ensure`. A number as `duration` is seconds; `"1h 30m"` works too. | [Intents](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/intents.md), [example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/intents.mjs) |
| Review changes before they are written | `ws.plan`, `ws.apply` | [Plan and apply](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/plan.md), [SQLite journal](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/plan-journal.mjs), [recovery](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/plan.mjs) |
| Mirror a workspace in SQLite or PostgreSQL | `createSync` on `/sync` | [Sync](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/sync.md) |
| Follow changes | `ws.changes` | [Change feed](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/changes.md), [restart example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/changes.mjs) |
| Reports by calendar date | `reportQuery` on `/report-query` | [Report queries](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/report-query.md), [comparison](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/report-measures.mjs) |
| Checked money, durations and IDs | `/domain` | [Domain types](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/domain.md) |
| Display settings of the workspace | `workspaceProfile` on `/workspace-profile` | It names the source of each fallback value and reports unknown facts as unknown. |
| Tests without a Clockify account | `@apet97/clockify115-testkit` | [Testkit](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md), [package](https://github.com/apet97/clockify-ts-sdk/tree/main/testkit), [lock cases](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/lock-schedules.mjs) |

`ws` is `client.workspace(workspaceId)`. `loadWorkspaceCaller(client, workspaceId)` from `/workspace-access` reads your
roles and returns `context.role`, or `context.roles` for several grants. With the role of the credential, `withSettings`
reads the workspace once:

```ts
const ws = await client.workspace(workspaceId).withSettings("member");
const decision = ws.can("invoices.list");
console.log(decision.status, decision.evidence);
if (decision.requiredPlan) console.log(decision.requiredPlan, decision.recovery);

const plan = await ws.plan([{ key: "import-42-row-1", action: "timeEntries.create", body: {
    start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z", projectId,
} }]);
console.log(plan.counts);
const result = await ws.apply(plan, { budget: 1 });
console.log(result.complete, result.applied, result.skipped);
```

## Operation catalog

`@apet97/clockify115-sdk/operations` describes each API operation as data: method, path, host, effect, input JSON
schema, MCP tool and CLI command.

```typescript
import { callOperation, findOperation, operationInputProblems, searchOperations } from "@apet97/clockify115-sdk/operations";

const [operation] = searchOperations("archive a client");
if (operation) {
    console.log(operation.name, operation.effect, operation.replacedBy); // clients.update business_write clientUpdate
    operationInputProblems(operation, { workspaceId, path: { clientId } }); // ['body.name is missing']
}

const tags = await callOperation(client, "tags.list", { workspaceId, query: { archived: false } });
```

`findOperation` takes the SDK name, the operationId or the exact MCP name. `callOperation` throws `OperationInputError`
before any request when the input does not match the schema. `effect` is `read`, `business_write`,
`external_side_effect`, `privileged` or `destructive`. `replacedBy` names the builder on `/updates` for a `PUT` or
`PATCH` that clears or resets what its body leaves out.
`matchOperation(method, path)` finds the operation of a raw request.

`actsOnCurrent` marks a write that does not name the record that it changes: a start or a stop of a timer, and the delete
of an invoice line, which it names by its position. Clockify takes the record that is there when the request arrives.
`currentRecord(operation, input)` answers for one request: `running timer`, `invoice line` or `undefined`. A time entry
with an `end` is no timer.

```typescript
import { currentRecord, findOperation } from "@apet97/clockify115-sdk/operations";

const create = findOperation("timeEntries.create")!;
currentRecord(create, { body: { start } }); // running timer
currentRecord(create, { body: { start, end } }); // undefined
```

After a pause, the running timer or the line at that position can be another one. Read it again before you send such a
write once more, also when Clockify refused the first one for its rate limit.

## Hooks, logging and custom fetch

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

- The hooks are `beforeRequest`, `afterResponse`, `onError` and `onRetry`. Each can be sync or async. A hook that throws
  is logged with `console.warn` and does not block the request.
- Each HTTP status reaches `afterResponse`. `onError` is for an attempt without a usable response: transport failure,
  abort or blocked redirect.
- Hooks get the live `ctx.headers` with `X-Api-Key` or `X-Addon-Token`, and the unredacted `ctx.url`. Redact both before
  you log them.
- Read a clone of the response, as in `await response.clone().json()`, or the caller cannot read the body.
  Read or cancel each clone that you make: while one is unread, `await response.body.cancel()` does not end, and the
  connection stays open as long as somebody holds the answer.
- `onRetry` runs before the wait for the next attempt. The attempts of one call share a `requestId` and count from
  `attempt: 0`.
- `otelHooks({ startSpan })` from `/otel-hooks` gives span attributes of the OpenTelemetry HTTP conventions (v1.27,
  stable) with your tracer. The SDK does not depend on `@opentelemetry/api`.
- `composedFetch({ hooks, retryPolicy })` from `/composed-fetch` adds the same layer to another client.
- Examples: [structured logging](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/structured-logging.ts),
  [Datadog](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/middleware-datadog.ts).

During development, `debug` prints one `console.debug` line for each request, response, error and retry, without headers
and with redacted credential-like query values:

```typescript
const client = createClockifyClient({ debug: true });
```

### Custom fetch and proxies

This Node.js example uses the optional `undici` package.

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

The factory still wraps your `fetch` with `composedFetch`. If your proxy adds `User-Agent` or `X-Request-Id`, pass
`userAgent: false` or `requestId: false`.

## Idempotency keys

Clockify ignores `Idempotency-Key`, so the header does not prevent a second record. To run a job again, read the existing
records and skip them, as
[`bulk-import.ts`](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/bulk-import.ts) does for time
entries. `ensureTag`, `ensureProject` and `ensureClient` do it by name. `ws.apply` with a journal continues a
[plan](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/plan.md) after a stop.

The SDK sends the header unchanged when you set it, for a proxy that deduplicates:
`client.tags.create(request, withIdempotencyKey(randomUUID()))`.

## ESM, CommonJS and response headers

```javascript
// ESM
import { createClockifyClient } from "@apet97/clockify115-sdk";
```

```javascript
// CommonJS
const { createClockifyClient } = require("@apet97/clockify115-sdk");
```

Each subpath works in both, also for the types of a CommonJS project on TypeScript 5 with its default `moduleResolution`.
`import type { Project } from "@apet97/clockify115-sdk/api"` gives one record type; the root has the same types as
`ClockifyApi.Project`. `withResponse` from `/with-response` returns `{ data, response, headers, requestId, status }`
when you need more than the body. Errors pass unchanged.

```typescript
import { createClockifyClient, withResponse } from "@apet97/clockify115-sdk";

const client = createClockifyClient();
const { data, requestId, headers } = await withResponse(client.tags.list({ workspaceId: "..." }));
console.log(requestId, data.length, headers.get("Last-Page"));
```

## Helpers

Subpaths below `@apet97/clockify115-sdk`:

| You want to | Use | Subpath |
| --- | --- | --- |
| Turn a name or "me" into an ID, or get "did you mean?" | `resolveEntityRef`, `resolveUserRef`, `matchByName` | `/resolve` |
| Resolve a list of user, group or tag names, or a user filter | `resolveUserRefs`, `resolveGroupRefs`, `resolveTagRefs`, `resolveUserFilter` | `/resolve` |
| Create a tag, project or client only if it does not exist | `ensureTag`, `ensureProject`, `ensureClient` (also on a scoped client) | `/ensure` |
| Delete a project or client as the API allows (archive, then delete) | `archiveThenDeleteProject`, `archiveThenDeleteClient` | `/ensure` |
| Convert money units | `toMinor`, `toMajor`, `expenseAmountToWire`, `invoiceItemToWire`, `invoiceItemFromWire` | `/money` |
| Resolve "yesterday" or a period in UTC, check a weekly window | `resolveRelativeDay`, `resolvePeriod`, `parseWeeklyDateTime`, `isExactWeeklyRange` | `/dates` |
| Get a day, week or month in a user's time zone | `localPeriod(day, { timeZone, period, weekStart })`, `dayIn(instant, timeZone)` | `/dates` |
| Submit the approval period of a day | `approvalPeriod(day, { timeZone, weekStart }, period)`. Use the `weekStart` of the person, not of the workspace. | `/dates` |
| List entries that start in a window. Clockify reads the bounds as wall-clock time of the caller. | `workspace.entries.inPeriod({ users, period })` (`entriesInPeriod`) with `period: localPeriod("2026-12-15", { timeZone, period: "month" })`. The bounds are instants, `end` is exclusive, and a plain date is refused. Also `entriesStartingIn(timeEntries, userId, window)`, or `entryListBounds` (14 hours wider on each side), `entryStartsIn`, `startOfDayIn` | `/dates` |
| Build report filters and narrow responses | `summaryFilter`, `detailedFilter`, `detailedEntries` | `/reports` |
| Run bulk work | `mapBounded`, `mapBoundedStream` ([Bulk work](#bulk-work)) | `/bulk` |
| Compute the same metrics from entries, report rows and feed rows. An unknown value is never zero. | `entryFacts`, `reportRowFacts`, `measure`, `entryMetric`, `reportMoney`; feeds: `feedRow`, `feedRowFacts`, `feedCsv`, `FEED_COLUMNS`; `money`, `addMoney`, `presentMoney`, `CurrencyMismatchError`, `dayOf`; definitions: `SEMANTIC_CATALOG` | `/semantic` |
| Check a body against Clockify's measured limits before you send it | `inputLimitRefusal`, `inputLimitProblems`, `INPUT_LIMIT_OPERATIONS`; for visible custom fields: `visibleCustomFieldRefusal`, `VISIBLE_CUSTOM_FIELD_LIMIT` | `/input-limits` |
| Show, store and settle a plan ([Workspace features](#workspace-features)) | `describePlan` (approval text), `parseWorkspaceChanges`, `previousPlanValues` (old values); journals: `createSQLitePlanJournal`, `MemoryPlanJournal`; `resolveMutation`, `MutationPlanError`, `PlanJournalError` | `/plan` |

The [cookbook](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/cookbook.md#archive-then-delete) has examples. The `ensure` helpers take your `list`, `create`, `archive` and `delete`. A rerun reuses the record. They
compare names without letter case and skip archived records unless `includeArchived: true`. For a plain create, Clockify
refuses a second tag, client or project (of one client) with the same name (400, code `501`), also when the first is
archived, and accepts the name in another letter case. The archive helpers take an
`ArchiveThenDeleteAdapter<TCurrent>` with `getCurrent`, `archive` and `delete`. For a client, the archive request replaces the body, so keep its editable state, as
the [client adapter example](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/examples/archive-then-delete-client-adapter.ts) does.

## Bulk work

`mapBounded(items, fn, { concurrency, continueOnError })` runs `fn` over an array. Its `ok` array is in completion order
without indexes, so above concurrency 1 you cannot tell which input gave a value. With `continueOnError: false` it
rejects with the first error, drops the values of calls in flight and does not say which items never started.

Use `mapBoundedStream(items, fn, { concurrency, signal, stopOnError })` when a job must account for each item. It takes
an array, iterable or async iterable such as `iterAll(...)` and yields one outcome per started item, in completion order:
`{ status: "fulfilled", index, item, value }` or `{ status: "rejected", index, item, error }`.

- `index` is the input position. `concurrency` defaults to 4, and a value that is not a positive integer throws
  `RangeError`.
- When `fn` deletes or archives the records of the list, give it an array: a walk with `iterAll(...)` would
  [miss rows](#pagination).
- An item starts only while fewer than `concurrency` items run or wait to be read, so memory does not grow with the input.
- Pass the `signal` that `fn(item, index, signal)` gets to the SDK call as `abortSignal`.
- A rejection or throw in `fn` is a `rejected` outcome. Such a write can have been applied:
  [classify it](#classifying-write-outcomes).
- With `stopOnError: true`, nothing starts after the first rejection, and the items in flight finish. For this the stream
  waits one event-loop turn (`setTimeout` 0) before each start while others run; fake timers must advance.
- When `signal` aborts, nothing starts and each item in flight gets an abort. The stream yields their outcomes, then
  throws `signal.reason`. An error of the input ends the stream the same way.
- A `break`, `return` or throw in your loop aborts the items in flight, waits for them and calls `return()` on the input.
  Up to `concurrency` outcomes are then dropped, so such an item can have completed its write. Without an early exit, an
  item that was not yielded never started.

The SDK keeps no state between runs. Record each outcome and skip recorded items. Stop with the signal, not with `break`:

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

## License

MIT. See [LICENSE](https://github.com/apet97/clockify-ts-sdk/blob/main/wrapper/LICENSE).
