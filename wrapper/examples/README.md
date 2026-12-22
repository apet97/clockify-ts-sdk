# @apet97/clockify115-sdk examples

Each file imports from `@apet97/clockify115-sdk` by name, so it works unchanged in your project.

## Run an example

From the repository root, generate and build the SDK:

```bash
make sdk-codegen && npm run build -w wrapper
```

Then set `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` in the environment and run, from `wrapper/`:

```bash
npx tsx examples/paginate-all.ts
```

An example that calls Clockify exits with a message if a variable is missing.
**Examples that create or delete records do so in your workspace. Use a sandbox workspace, never production data.**

## Catalogue

### No call to Clockify

| Example | SDK surface | What it does |
| --- | --- | --- |
| [`archive-then-delete-adapter.ts`](./archive-then-delete-adapter.ts) | `ArchiveThenDeleteAdapter`, `archiveThenDeleteProject` | Compile-checked project adapter: typed current-state, archive and delete callbacks, with generated request shapes. |
| [`archive-then-delete-client-adapter.ts`](./archive-then-delete-client-adapter.ts) | `ArchiveThenDeleteAdapter`, `archiveThenDeleteClient` | Compile-checked client adapter that keeps the editable fields in the replacement body before the delete. |
| [`auth.ts`](./auth.ts) | `createClockifyClient` | Both auth modes (`apiKey`, `addonToken`) and a supplier function that rotates credentials. |
| [`verify-webhook.ts`](./verify-webhook.ts) | `verifyClockifyWebhook`, `constructEvent`, `createTestDelivery` | Verifies a locally signed delivery: the boolean check and the throwing variant. |
| [`middleware-datadog.ts`](./middleware-datadog.ts) | `composedFetch` hooks via `createClockifyClient` | `beforeRequest`, `afterResponse`, `onError` and `onRetry` hooks that feed a Datadog-style sink. |
| [`retry-custom.ts`](./retry-custom.ts) | `retryPolicy` | A retry policy with its own `computeDelay` (full jitter) and more retryable status codes. |
| [`sdk-helper-cookbook.ts`](./sdk-helper-cookbook.ts) | `ensure`, `resolve`, `money`, `dates`, `reports`, `bulk`, `compose` | Pure helpers: idempotent ensure, name resolution, money, date and report bodies, bounded bulk and composition. |
| [`handle-connection-error.ts`](./handle-connection-error.ts) | `isConnectionError`, `promoteApiError` | Forces a `ClockifyConnectionError` against `127.0.0.1:1` (the same class covers DNS and TLS failures). |
| [`handle-rate-limit.ts`](./handle-rate-limit.ts) | `retryPolicy`, `isRateLimitError`, `getRateLimitFromError` | A retry policy for 429, and how to read the reset window of a 429. |
| [`invoice-client.ts`](./invoice-client.ts) | `invoiceUpdate.body` from `/updates` | Builds an invoice `PUT` body that keeps tax and discount. |
| [`webhook-express.ts`](./webhook-express.ts) | `createWebhookReceiver`, `createTestDelivery` | A typed receiver with one handler per event, tried with a signed and an unsigned delivery. |

### Read only

| Example | SDK surface | What it does |
| --- | --- | --- |
| [`quickstart.ts`](./quickstart.ts) | `clockifyDiagnostics`, `client.health()` | Local diagnostics, a client, then a health probe. Set `CLOCKIFY_BASE_URL` to a mock or sandbox to run it with no live account. |
| [`paginate-all.ts`](./paginate-all.ts) | `iterAll`, `iterPages` | Reads every project with `iterAll`, then again with `iterPages` and prints the progress per page. |
| [`generate-report.ts`](./generate-report.ts) | `client.reports.*` | Reads a detailed report of the last 7 days and prints the first 10 entries. |
| [`typed-errors.ts`](./typed-errors.ts) | `isClockifyApiError`, `promoteApiError`, `isRateLimitError`, `getRateLimitFromError` | Three catch styles: type guard at the edge, promote then narrow, and direct guards. |
| [`structured-logging.ts`](./structured-logging.ts) | `hooks` | Request, response, error and retry events to a Pino-shaped logger. |
| [`handle-abort.ts`](./handle-abort.ts) | `isAbortError`, `promoteApiError`, `AbortController` | Catches `ClockifyAbortError` after `controller.abort()`, apart from server timeouts. |
| [`paginated-list-basic.ts`](./paginated-list-basic.ts) | `paginatedList`, `PaginatedList` | Async iteration, `.toArray({ limit })` and `.pages()` with page metadata. |
| [`first-health-check.ts`](./first-health-check.ts) | `clockifyHealth`, `client.projects.list` | Confirms authentication and read access to the workspace before anything else. |
| [`list-all-projects.ts`](./list-all-projects.ts) | `iterAll`, `client.projects.list` | Reads every page of projects. The SDK stops on the `Last-Page` header. |
| [`operation-catalog.ts`](./operation-catalog.ts) | `searchOperations`, `operationInputProblems`, `callOperation` | Finds an operation by words, checks the input against its schema and calls it by name. Runs against a mock. |
| [`nightly-export.ts`](./nightly-export.ts) | `resolvePeriod`, `detailedFilter`, `detailedEntries` | Writes each entry of yesterday's detailed report as NDJSON. Runs against a mock. |

### Write to the workspace

| Example | SDK surface | What it does |
| --- | --- | --- |
| [`log-time-entry.ts`](./log-time-entry.ts) | `client.timeEntries.*` | Creates a 1-minute time entry with a timestamp slug, then deletes it. |
| [`create-project.ts`](./create-project.ts) | `client.projects.*` | Creates a project, archives it, then deletes it. |
| [`upload-image.ts`](./upload-image.ts) | `client.files.uploadImage` | Uploads a 1-byte image to exercise the multipart format. |
| [`per-request-overrides.ts`](./per-request-overrides.ts) | `requestOptions` (timeout, maxRetries, abortSignal, headers) | A short timeout, no retries for one call, cancellation and one extra header. |
| [`idempotency.ts`](./idempotency.ts) | `Idempotency-Key` header + `ConflictError` | The `Idempotency-Key` pattern. Clockify does not honor the header today. |
| [`bulk-archive.ts`](./bulk-archive.ts) | `iterAll` + bounded parallelism + `promoteApiError` | Archives stale projects with concurrency 4 and isolates the error of each item. Dry run unless you pass `--apply`. |
| [`pass-idempotency-key.ts`](./pass-idempotency-key.ts) | `RequestOptions.headers` | Sets an `Idempotency-Key` header on one write. |
| [`start-stop-timer.ts`](./start-stop-timer.ts) | `client.timeEntries.create/delete`, `stopRunningEntry` | Starts a timer, stops it with `stopRunningEntry` from `/timer`, then deletes it. |
| [`safe-update.ts`](./safe-update.ts) | `projectUpdate`, `UnsafeUpdateError` | Changes one field of a project on a route that replaces the record. Runs against a mock. |
| [`bulk-import.ts`](./bulk-import.ts) | `iterAll`, `classifyWriteOutcome` | Imports NDJSON time entries and skips those already there, so you can run it again after a failure. Runs against a mock. Writes only with `--apply`. |
