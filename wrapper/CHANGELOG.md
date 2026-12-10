# Changelog

All notable changes to `@apet97/clockify115-sdk` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `role_access_restricted` in `@apet97/clockify115-sdk/error-codes`. The MCP server raises it when a name cannot be
  looked up because the role may not list that kind of record.
- `PartialOperationError` and the `PartialOperation` type in `@apet97/clockify115-sdk/errors` and the package root.
  `operation` says which steps Clockify acknowledged, which step failed, and whether that step may still have been
  applied.

### Changed

- `archiveThenDeleteProject` and `archiveThenDeleteClient` throw a `PartialOperationError` when the archive succeeded
  and the delete failed. It wraps the delete's error: `cause` is that error, and every `instanceof` check and
  `statusCode` that matched it still match. An adapter whose own delete error carries a `cause` finds it one level
  deeper, at `error.cause.cause`. Its message leaves the response body out, as `err.message` does elsewhere. An
  error that cannot serve as a prototype, such as a `DOMException`, is the `cause` of a plain `PartialOperationError`
  that keeps its `name`.
- `invoiceUpdate.apply` throws a `PartialOperationError` (`applied: ["update"]`, `failed: "read-back"`) when the
  update was acknowledged and reading the invoice back failed. The message is unchanged.

## [0.1.0] — 2026-12-02

First release.
