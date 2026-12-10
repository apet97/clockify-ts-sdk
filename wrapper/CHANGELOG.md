# Changelog

All notable changes to `@apet97/clockify115-sdk` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `@apet97/clockify115-sdk/dates` exports `entryListBounds`, `entryStartsIn` and `startOfDayIn`. Clockify's time-entry
  list read `start` and `end` as wall-clock time in the user's own time zone and ignored the Z (measured 2026-12-10);
  send `entryListBounds(window)`, 14 hours wider on each side, and keep the rows `entryStartsIn(entry, window)` accepts
  to get exactly the entries that start in the window whichever way Clockify reads the bounds.
- The error code `entry_approved`: Clockify answers 403 code 4005 "Can't edit approved time entry." to the edit or
  delete of an entry in an approved period, for every role, the owner included. Its recovery says to withdraw the
  approval first and who can.

### Fixed

- `classifyClockifyError` called that 4005 refusal `auth_or_permission` and told the caller to check the API key, the
  workspace ID and the role. It now says `entry_approved`.

- `approvals.resubmit` and `approvals.resubmitForUser` take `type`, `TIMESHEET` or `EXPENSE`, and send it from the flat
  form as well as from `body`. Clockify answers 400 "type is null but nullable is false" without it, so the request
  types now require it; a call without it never succeeded. `ClockifyApi.ResubmitApprovalRequestRequest` describes the body,
  and `callOperation` refuses a body without `type` before sending it. Submitting still needs no `type`.
- The README no longer suggests reading `X-RateLimit-Remaining`: Clockify documents no rate-limit header, and a 429 seen
  in production had none, so the client backs off exponentially.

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
