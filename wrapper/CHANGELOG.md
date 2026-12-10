# Changelog

All notable changes to `@apet97/clockify115-sdk` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `mapBoundedStream` and the `BulkOutcome` and `MapBoundedStreamOptions` types in `@apet97/clockify115-sdk/bulk` and
  the package root. It runs `fn` over an array, an iterable or an async iterable with at most `concurrency` items at
  once, and yields one outcome per started item with its `index` and `item`, in completion order. It reads the input
  only when there is room, so a consumer that pauses pauses the work. `fn` gets an `AbortSignal`. `signal` and
  `stopOnError` stop new work and still yield the items in flight. A loop that exits early aborts the items in flight
  and waits for them. `mapBounded` is unchanged; the README now says that its `ok` array is in completion order.

### Fixed

- The invoice item and time-entry docs state what Clockify measured on 2026-12-10: an item's `quantity` is ×100 on
  the wire (100 is 1.00) and `unitPrice` is in plain minor units (5000 is 50.00), and `timeEntries.listForUser` reads
  `start` and `end` as wall-clock time in the user's zone, ignoring the `Z`. The spec notes that said `unitPrice`
  was ×100 are corrected. `invoiceItemUnitPriceToWire` and `invoiceItemUnitPriceFromWire` still follow the old reading.
- `approvals.resubmit` and `approvals.resubmitForUser` take `type`, `TIMESHEET` or `EXPENSE`, and send it from the flat
  form as well as from `body`. Clockify answers 400 "type is null but nullable is false" without it, so the request
  types now require it; a call without it never succeeded. `ClockifyApi.ResubmitApprovalRequestRequest` describes the body,
  and `callOperation` refuses a body without `type` before sending it. Submitting still needs no `type`.
- The README no longer suggests reading `X-RateLimit-Remaining`: Clockify documents no rate-limit header, and a 429 seen
  in production had none, so the client backs off exponentially.

- A 2xx whose connection drops while its body is read rejects with an error that `promoteApiError` turns into
  `ClockifyConnectionError`, with `statusCode`, `rawResponse` and the transport error as `cause`.
  `classifyClockifyError` says `connection_error` and `classifyWriteOutcome` says `possibly-committed`. It used to
  escape as a bare `TypeError: terminated` that neither classified, and in strict decoding as
  `ClockifyResponseDecodeError("Invalid JSON response")`, which now means only a body that arrived and is not JSON. A
  `GET`, and an opted-in `PUT` or `DELETE`, retries it like a failure before the headers; `POST` and `PATCH` are
  sent once. With `retryPolicy` it is not retried.
- `classifyWriteOutcome` says `definitely-failed` for a connection that was never made: `ECONNREFUSED`, `ENOTFOUND`,
  `EAI_AGAIN`, `UND_ERR_CONNECT_TIMEOUT` or a TLS certificate error on the cause of the fetch error. A reset, a
  closed socket, a timeout and an error with no code stay `possibly-committed`.
- A typed call's connection error keeps the mark of an earlier ambiguous attempt, so a write sent again after a 5xx
  stays `possibly-committed` when its last attempt could not connect.

## [0.2.0] — 2026-12-10

### Added

- `role_access_restricted` in `@apet97/clockify115-sdk/error-codes`. The MCP server raises it when a name cannot be
  looked up because the role may not list that kind of record.
- `runTimeReport` and `HIDE_AMOUNT` in `@apet97/clockify115-sdk/reports` and the package root. `runTimeReport` runs a
  summary, detailed or weekly report once more without amounts when Clockify refuses it with 403 because the role may
  not see amounts, and says so in `amountsHidden`. It takes the filter flat or in a `body`, and keeps an amount
  choice made in either place.
- `requiredEntryFields`, `requiredFieldsNamed`, `refusedEntryFields`, `entryLacks` and the `RequiredEntryField` type
  in `@apet97/clockify115-sdk/timer`: the fields a workspace requires on every time entry, read from its settings or
  from Clockify's refusal, and the ones an entry lacks.
- `PartialOperationError` and the `PartialOperation` type in `@apet97/clockify115-sdk/errors` and the package root.
  `operation` says which steps Clockify acknowledged, which step failed, and whether that step may still have been
  applied.

### Changed

- The operation rows name `clk115 stop` as the CLI command for `workspaces.get` and `timeEntries.update`, which it
  now uses to repair a timer before it stops it.
- The README shows a whole-operation deadline: `timeoutInSeconds` starts when the request is sent, so suppliers of
  headers, credentials and the base URL are bounded with `AbortSignal.timeout`, combined with the caller's signal.
- `invoiceUpdateBodyFromExisting` applies the same tax guard as `invoiceUpdate`: a kept tax stays visible, and a
  record whose items a replacement would re-tax is refused with a `TypeError` unless the patch sets `taxPercent`.
- `PaginatedList.collect()` returns `limited: true` when the caller's `limit` stopped the walk before its last item,
  so a list cut by the caller is told apart from one read to its end (`truncated` stays for a page limit).
- `archiveThenDeleteProject` and `archiveThenDeleteClient` throw a `PartialOperationError` when the archive succeeded
  and the delete failed. It wraps the delete's error: `cause` is that error, and every `instanceof` check and
  `statusCode` that matched it still match. An adapter whose own delete error carries a `cause` finds it one level
  deeper, at `error.cause.cause`. Its message leaves the response body out, as `err.message` does elsewhere. An
  error that cannot serve as a prototype, such as a `DOMException`, is the `cause` of a plain `PartialOperationError`
  that keeps its `name`.
- `invoiceUpdate.apply` throws a `PartialOperationError` (`applied: ["update"]`, `failed: "read-back"`) when the
  update was acknowledged and reading the invoice back failed. The message is unchanged.

### Deprecated

- `invoiceUpdateBodyFromExisting`: use `invoiceUpdate.body` from `@apet97/clockify115-sdk/updates`, which also refuses a
  record without its client or with an invalid field. The cookbook and the invoice example use it now.

## [0.1.0] — 2026-12-02

First release.
