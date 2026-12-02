# Changelog

All notable changes to `@apet97/clockify-cli-115` are documented here.

## [Unreleased]

- Internal: a test no longer checks that `docs/api-behavior.md` cites entries of the evidence ledger, which is gone. The test that the doc names helpers and fields that exist stays.
- Internal: lint rejects `as never` and an assertion to a request type in `src`. It replaces the consumer cast budget, a release-only analyzer of request casts that missed `as never` on `tags.create`.
- Internal: `tsconfig.json` extends the shared `tsconfig.base.json` at the repository root, which holds the strictness flags of all three packages. The tsconfig parity gate that kept three copies equal is gone. The resolved compiler options and the build output are unchanged.
- Internal: the ESLint config extends the shared `eslint.base.mjs` at the repository root and keeps only its own parser project, ignores and rule exceptions. The lint config gate and its allowlist contract, which kept three copies aligned, are gone. `eslint --print-config` gives the same result for sampled files, and lint visits the same files.
- Internal: `eslint`, `typescript-eslint`, `eslint-plugin-import-x`, `tsx`, `vitest`, `@vitest/coverage-v8` and `@types/node` are declared once, in the root `package.json`, so a bump touches one manifest. `typescript` stays here. The published `package.json` lists fewer `devDependencies`, and nothing else in the package changes.

## [8.0.0] — 2026-12-02

- Internal: the mutation run finds the CLI tests again. vitest resolved the test setup file against the working directory, and Stryker starts from the repository root, so since 7.0.0 every CLI test file failed to load there and the run stopped with "No tests were executed".
- **BREAKING** The package root no longer exports `globalFlags` and `resolveFlags`. They are helpers of the command program, and nothing in this repository imports them from the package root.
- Internal: lint finds import cycles again. The rule was on, but it could not resolve `./x.js` to `./x.ts`. One cycle between two command modules is gone.

## [7.0.0] — 2026-12-01

- `auth login|status|list|use|logout|exec` keep API keys in the OS keychain, one per named profile. `--profile` and `CLOCKIFY_PROFILE` select one. A stored key belongs to one route (a base URL, or a region and subdomain) and is never sent to another. `CLOCKIFY_API_KEY` still wins over the current profile.
- `operations list|show|call` search, describe and call every public API operation from the SDK's catalog. The input is checked before anything is sent.
- `batch` runs NDJSON rows. Every row is checked before the first request, and each gets one result with an `outcome`. A row is sent again only after a 429, after a wait of at most a minute. A write with an unknown outcome stops the batch and is never retried. An interrupt lets the requests in flight finish, a second one gives them up, and an output that cannot be written, or that nobody reads after the second interrupt, stops the batch. Each way every row is reported.
- `commands --json` describes every command with its options, defaults and risk.
- `webhooks events|listen|trigger|recover` receive, send and recover deliveries on this machine.
- `skill list|show|install` bring agent skills. The package also contains them as a Claude Code plugin.
- `--output csv` and `--fields` work for every command that prints records. A field or a `--select` path that no record has prints as null with a warning. It is a usage error before anything is sent where the fields do not depend on the answer. `clk115 reports` prints its rows as CSV.
- A route in the rc file is used as a whole. When a flag or a variable names a base URL or a region, the rc file's `baseUrl`, `region` and `subdomain` no longer apply. They were merged key by key, so `CLOCKIFY_REGION=eu` kept the rc file's subdomain.
- Output that cannot be written exits 1 with one `fatal:` line. It was an unhandled exception, and a file that took only a part of the output exited 0.
- `--body -` waits for a slow pipe and reads one of any length. It failed with EAGAIN.
- `reports` commands print an answer without a body, or one that is no report, as it is.
- A region that Clockify does not have, a subdomain without one, and a region together with a base URL exit 2, as the README says of invalid values. They exited 1.
- `reports detailed` warns when its page is full.
- An API key that no request header can carry is refused before anything is sent (exit 2).
- `completion --output csv` prints the script. `doctor` prints one row for each check as CSV, and `--fields` picks their columns there and in the table.
- `api --all --require-complete` and `expenses list --require-complete` print the rows and exit 1 when the collection is not known to be complete. Without the flag both still exit 0 and warn.
- `api --all` reads lists whose first page is 0 or whose page size has another name (entity changes, a webhook's delivery log, shared reports). It left out the first page of the first two and could stop early on the third, as on any list without `Last-Page` when `--page-size` was above 200.
- `doctor` names the profile as the source of the key, and no longer reports environment variables that an explicit `--profile` ignores.
- `tags`, `clients`, `projects` and `tasks update`, and `tasks delete`, refuse to replace a record whose current state is incomplete. A tag read without `archived` was silently un-archived.
- `webhooks create` refuses a trigger source that contains the workspace ID when its type is not `WORKSPACE_ID`.
- A build starts from an empty `dist`, as in the SDK and the MCP server, so the package cannot carry a module that was removed.
- Requires `clockify-sdk-ts-115 ^7.0.0`: it imports `/error-codes`, `/lookup`, `/operations`, `/timer` and `/updates`, which SDK 6.0.0 does not have.

## [6.0.0] — 2026-11-29

- **BREAKING** The published SDK peer floor is now `^6.0.0`.
- A bare date in `entries list --to` includes its final second by sending the following midnight (`9999-12-31` has none and keeps 23:59:59). An RFC3339 bound excludes that instant.
- Mutation errors expose `stage` and `replaySafe`. Ambiguous, applied and partial writes set `retryable: false` and direct callers to read back the affected records.
- A raw API response that cannot be rendered exits 1 and preserves its HTTP status. An incompatible explicit binary Accept header fails locally with exit 2.
- Doctor uses the SDK diagnostic URL display and the client's routing validation, including the subdomain label and query/fragment restrictions.
- Output flag conflicts exit 2 before configuration or credentials are read.
- Scheduling publish help and receipts disclose the user, window and effect on other drafts.
- Expense list rows add nullable `totalMinor` and `amountSource`. The legacy numeric `amount` retains its fallback. Tables show an em dash for missing totals.
- Name lookups expose `lookupState` on failure. They refuse a capped search and stop at the second distinct active exact match.
- Status adds `timerState`. If the current user ID is missing, it reports that the lookup was skipped and still exits 0.
- Status reports an unrecognized response to the timer lookup as `timerState: "unavailable"` instead of `idle`, and gives every unavailable state a `timerStateReason`.
- `scheduling create` exits 1 and publishes nothing when the response identifies no created assignment. It no longer prints a receipt with an empty ID.
- Failed client and project deletes add `archiveAction`: `archived_by_call` or `already_archived`. `completedStage` keeps its value and names the state reached.
- `api` keeps the HTTP status, headers and page of a failed response whose body cannot be read. `--include-headers` reports the read failure as `bodyError`.
- `expenses create` and `expenses update` refuse an `--amount` above 9007199254740991 with exit 2 before any request.
- Invoice list rows add nullable `totalMinor` and `amountSource`. Legacy `amount` is unchanged. Tables show an em dash for a missing amount.
- `expenses list` fails when Clockify repeats a page, instead of counting its rows twice.
- The README separates a binary `Accept` conflict (exit 2, nothing sent) from a binary response discovered after dispatch (exit 1).
- Failed task, client and project deletes disclose completed writes and a
  read-back command. Failed task deletes preserve concurrent edits.
- Scheduling publish receipts verify ambiguous writes and report unknown
  publication when verification is inconclusive.
- Audit events display the supplied user.
- Hydrated batch entries include project, task and tag details.
- Raw API pagination stops at repeated pages.
- Piped binary responses preserve every byte.
- Raw API failures retain Clockify body codes.
- `expenses list` keeps its JSON array, NDJSON rows and table for all scan
  outcomes. A stderr warning identifies the row limit or page cap and gives
  the available continuation flags. `--with-meta` requests a JSON
  `{items, meta}` envelope or one final NDJSON `{meta}` line, including on
  complete scans. Invalid local scan options exit 2.
- Shell completion honors JSON and NDJSON output, encoding the script as one string.
- Doctor detects conflicting routing settings.
- The audit search, time-off submission and shared-report update help examples pass local validation.

### Added

- JSON and NDJSON error envelopes carry `status` (the HTTP status) and
  `serverCode` (Clockify's numeric body code, e.g. `403` / `4030`) when the
  failure has them; usage and local errors omit both.

- `--time-view-mode <mode>` (`TIME_SENSITIVE_VIEW` | `AGGREGATED_TIME_VIEW`,
  case-insensitive) on `entries list`, `reports summary`, `reports detailed`,
  `reports weekly`, `reports attendance`, and `shared-reports view`. An unknown
  value exits `2` before any request; omitting the flag sends nothing (server
  default). `invoices create` shares the same validator, and shell completions
  offer both values.

### Changed

- Startup no longer loads the generated SDK client, zod, or `cli-table3`
  before argv is parsed: `--version` and `--help` drop from roughly 190 ms to
  roughly 92 ms (median of 10 runs on the same machine), and `dist/index.js`
  shrinks from 8,365 to 6,288 bytes. A static-import-graph test keeps heavy
  dependencies out of the startup path.
- Shell completions for zsh, bash, and fish are now generated from the live
  command tree, so every command, subcommand, and flag (including closed value
  sets such as `--output` and `--region`) completes without a hand-kept list.
  `completion <shell>` rejects an unknown shell at parse time (exit 2).
- **Exit-code change:** input rejected locally before any request (bad
  durations, dates, enum values, missing update fields, malformed `api`
  arguments, invalid `shared-reports` filters) now exits `2` with
  `code: "invalid_request"` and a `clk115 <command> --help` hint, matching the
  documented usage-error contract. These previously exited `1`. Runtime, API,
  credential, and rc-file failures still exit `1`. Most commands now run these
  checks before reading credentials; `users update-profile` day values and the
  `webhooks create` trigger-source check still run after.
- Usage errors print one concise error (plus the JSON envelope in machine
  modes) instead of the error followed by the full help text.
- `--select` and `--compact` now imply `--output json` instead of being
  silently ignored by the table renderer; combining either with an explicit
  `--output table` is a usage error. `--select` on an array projects a
  non-index segment over its elements (`--select id` yields the list of ids).
- Color honors `NO_COLOR` and `FORCE_COLOR`, and stdout and stderr are decided
  independently, so `2> err.log` no longer captures escape codes because stdout
  is a terminal.
- `api -H` also accepts curl-style `'Key: value'`.

### Fixed

- `status` and `stop` no longer fail with 403 code 501 "Access Denied" for
  project managers, team managers, and regular users when the workspace sets
  `onlyAdminsSeeAllTimeEntries=true`: the running timer is looked up through the
  self-scoped `timeEntries.listForUser` (`in-progress=true`, `page-size=1`),
  which every role may call, instead of walking the workspace-wide
  `listInProgress`.
- A pipeline such as `clk115 … | head -1` exits cleanly on `EPIPE` or macOS `ENOTCONN`.

- **Untrusted text can no longer drive the terminal.** Table cells, table
  headers, and table-mode `ERR`/`WARN` lines strip CSI, OSC, DCS/SOS/PM/APC and
  other `ESC` sequences (whole, so an OSC 52 clipboard payload or OSC 8 link
  target never prints) plus the remaining C0 (except tab and newline), DEL and
  C1 controls. A Clockify entity name could otherwise write the clipboard or
  clear the screen. The CLI's own colors are unaffected.
- Force-timer and locked-period refusals report `manual_time_tracking_disabled` and `entry_locked`. Active policy/category deletes report `active_resource_delete_blocked`. Settings-gated time views, Breaks, rates, off-plan exports and plan quotas report `feature_unavailable`.
- Plan-gated endpoints (HTTP 401/403 `"Wrong subscription plan"`) report
  `feature_unavailable` instead of `auth_or_permission`. Only a standalone
  `Wrong subscription plan` line matches, so a message that quotes the phrase
  (`no project named "Wrong subscription plan" (not found)`) keeps `not_found`.
- A mistyped `--api-key=<secret>` (or any `--flag=value` unknown option) no
  longer echoes the value in the usage error; it prints `--api-key=<redacted>`.
- The rc file rejects any credential-shaped key (`api_key`, `addonToken`,
  `CLOCKIFY_API_KEY`, `password`, …), not only `apiKey`, and rejects JSON that
  is not an object instead of failing with a `TypeError`. A blank
  `CLOCKIFY_HOME` no longer resolves the rc file from the current directory.
- `api` refuses `X-Api-Key` / `X-Addon-Token` headers (the SDK silently
  replaced them), header names that are not HTTP tokens, CR/LF/NUL in header
  values, scheme-relative `//host` paths, a `--body` on `GET` (previously
  dropped under `--all`), invalid JSON in a default-typed `--body`, and
  `--page-size` / `--max-pages` without `--all` (previously ignored). Help now
  states that paths resolve against the regular API base and that
  reports-host endpoints need `--base-url https://reports.api.clockify.me/v1`.
- `entries list --from/--to`, `expenses create --date`, and
  `tasks update --status` reject a bad value before the current-user or
  current-task request instead of after it.
- The live sandbox suite is armed only by `CLOCKIFY_RUN_LIVE_E2E=1` (set by
  the root live orchestrator), so `npm test` with ambient `CLOCKIFY_API_KEY` /
  `CLOCKIFY_WORKSPACE_ID` in the shell skips it instead of failing collection.
  Once armed, missing credentials, prefix, or workspace confirmation still fail
  closed.
- The Mutation run also executes the existing tests that reach the mutated modules (33 files, was 4).

## [5.0.4](https://github.com/apet97/clockify-ts-sdk/compare/cli-v5.0.3...cli-v5.0.4) - 2026-09-05

### Fixed

- The published SDK peer floor is now `^5.2.0`, matching the shared `./dates`
  parser used by weekly report validation instead of admitting SDK 5.0.x.
- Weekly report bounds now validate exact seven-calendar-day windows before the
  SDK call. Date-only bounds are promoted to valid full-second report timestamps;
  explicit weekly timestamps retain the reports host's accepted `T`/`t` spelling
  and optional uppercase `Z`.

## [5.0.3](https://github.com/apet97/clockify-ts-sdk/compare/cli-v5.0.2...cli-v5.0.3) - 2026-08-24

### Fixed

- `api --include-headers` now keeps its raw status-bearing response on stdout
  while returning exit code 1 for HTTP failures, without printing a second
  error envelope.
- Repeated raw query keys are preserved for exploded array filters. With
  `--all`, the pager owns `page` and `page-size`, and an empty page always ends
  the walk even if a contradictory `Last-Page: false` header is present.
- `scheduling create --publish` now reports the created draft ID,
  `warningCode: "publish_failed"`, and the exact publish request when creation
  succeeds but publication fails. It exits 1 without duplicate stderr and
  provides a stdin-based publish-only recovery command.
- Expense list rows now read the project ID from the hydrated nested project.
- Approval period timestamps and balance-assignment date-only windows reject
  invalid or impossible dates locally before a write.
- The `shared-reports create` help example now contains every required filter
  field and can be run as shown.

### Documentation

- Documented the API's mixed money units without renaming the CLI's stable
  `amount` output fields: expense writes use major units, while expense and
  invoice read-side amounts use minor units.

## [5.0.2](https://github.com/apet97/clockify-ts-sdk/compare/cli-v5.0.1...cli-v5.0.2) - 2026-08-11

### Added

- Every CLI leaf command (`clk115 <command> --help`) now shows an
  `Examples:` block with runnable invocations, alongside the generated
  usage/options text. `docs/cli-contract.json`'s wiring extended
  (`scripts/check-cli-contract.mjs`) to fail closed naming any leaf that
  loses its examples block.

### Fixed

- The output guide now defines NDJSON framing for array and non-array results.
- For each unknown rc-file key, the CLI writes one warning to stderr, names the
  nearest known key, ignores the unknown key, and continues.

## [5.0.1](https://github.com/apet97/clockify-ts-sdk/compare/cli-v5.0.0...cli-v5.0.1) - 2026-08-09

### Fixed

- Suggested `clients create` follow-up commands now shell-quote API-returned
  client names and IDs. Pasting a command keeps shell syntax as literal text.
- `--select` now reads only own object properties. Prototype names such as
  `toString` produce JSON `null` instead of invalid `undefined` output.
- Duration parsing now rejects whitespace that joins digits or decimal parts.
  Valid token spacing such as `2 h` and `1h 30m` still works.
- Date inputs now enforce their documented formats and reject impossible
  calendar values. Valid RFC3339 offsets and fractional seconds remain valid.

## [5.0.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v4.0.0...cli-v5.0.0) - 2026-08-09

### Fixed

- `clk115 stop` and `clk115 status` now walk every page of the paginated,
  workspace-wide in-progress list before they report "no timer was running" /
  "(no timer running)". Reading only page 1 could silently leave a real
  timer ticking when more than one page of timers ran concurrently.

- `tags update <id> --name X` no longer silently un-archives an archived tag.
  The tag `PUT` is a full replace and omitting `archived` resets it to
  `false` (live-proven 2026-08-09, `tags.update.replace-resets-archived`);
  the command now reads the tag first and sends the complete body.
- `users update-profile` with zero flags now errors ("needs a change") instead
  of sending an empty `{}` PATCH and printing success, matching the
  `clients update` guard.
- `timeoff list --start/--end` now promote bare `YYYY-MM-DD` dates to RFC3339
  day edges and reject unparseable values locally, as `entries list` already
  did — junk no longer reaches the wire as a 400.
- `timeoff submit` rejects `--end` together with `--days`: the two encode the
  same period edge for different policy units, and sending both let the server
  pick one silently.
- `timeoff balance-assignment delete` rejects an empty or whitespace `--note`
  locally; the help always said the API rejects it.
- Durations must be positive: `parseDuration("0s")` (and `0`, `PT0S`) now
  errors instead of logging a zero-length entry that records nothing.
- Two receipt `next` commands now run as pasted: `scheduling create` suggests
  `scheduling list` with the required `--from`/`--to` window, and
  `clients create` no longer suggests a literal `<name>` placeholder that
  created a project named "<name>".
- `doctor` no longer reports `ready_for_status` while printing "The client will
  reject it". A base URL outside the host allowlist now counts against the
  configuration verdict, as the `baseUrl` check already said it should.
- The `name_reserved_after_delete` recovery no longer claims the list call hides
  archived rows. It returns archived and active rows unless `archived=false` is
  sent (live probe 2026-08-09).
- The shared-report attendance filter rebuilds its `users` sub-filter key by
  key instead of forwarding the parsed value wholesale. `SharedAttendanceFilter.users`
  is now a typed shape rather than `Record<string, unknown>`, and under
  `exactOptionalPropertyTypes` an omitted key may not be present-and-`undefined`.
  No change to the request sent: `JSON.stringify` already dropped those keys.

## [4.0.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v3.0.0...cli-v4.0.0) - 2026-08-08

### Fixed

- `clients update` no longer clears the client's CC email addresses. A client
  update is a replacing `PUT`, and until now no client request schema declared
  `ccEmails`, so the reconstructed body could not carry it: changing a note
  destroyed the address list and reported success. The schema declares it as of
  4.0.0 and the replacement body preserves it (live-probed 2026-08-08).

### Changed

- Coordinated 4.0.0 release. The SDK peer range moves to
  `clockify-sdk-ts-115 ^4`; install the SDK first. No command, flag or output
  shape changed.
- Error output now goes through the SDK's `clockifyErrorDetail`, so it keeps
  Clockify's upstream explanation ("Client name is required") and the stable
  error code stays correctly classified. `ClockifyApiError.message` no longer
  embeds the response body in 4.0.0; without this the CLI would have printed a
  bare status line and demoted every API error to the catch-all code.
- The client replacement body no longer sends `currencyCode`. Clockify ignored
  it on both verbs, and the currency survives omission, so nothing changes on
  the wire that the API was acting on.

## [3.0.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v2.0.0...cli-v3.0.0) - 2026-08-08

## [2.0.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v1.0.1...cli-v2.0.0) - 2026-08-07

### Changed

- Removed a stray `apet97-clockify-cli-115-2.0.0.tgz` from the package
  directory. `make pack-smoke` writes one there and deletes it again; a
  `git add -A` in between had committed it. It was never published —
  package.json's `files` list already excluded it.

- Coordinated 2.0.0 release. The SDK peer range moves to
  `clockify-sdk-ts-115 ^2`; install the SDK first. No command, flag or output
  shape changed.

### Fixed

- `name_reserved_after_delete`'s meaning and recovery were wrong. A name is
  held for as long as the entity exists — including while it is archived, which
  the default list call hides — and deleting releases it immediately
  (live-probed 2026-08-07 on clients and tags). The old text described a
  post-delete reservation window and told callers to wait for it, which never
  expires because it does not exist. The code keeps its identifier for
  compatibility; it is a misnomer and now says so.

- `examples/daily-timesheet.sh` invoked `clk115 review day` (no `review`
  command exists) and `entries list --date` (the flag is `--from`/`--to`).
  Rewritten against the real command surface. The examples-contract gate
  now also covers `cli/examples/*.sh`: `bash -n` plus a command-existence
  scan of every `clk115 …`/`clockify115 …` invocation against
  `spec/surface/cli-commands.json`.

- Removed dead `printSuccess` (`{"ok": true, "message": "..."}"`) — zero
  production callers since write commands moved to receipt-shaped output.
  Corrected the README's output-modes section, which still documented the
  now-nonexistent shape as what "success-only commands" emit.

- `--limit`/`--page`/`--amount`/`--hours-per-day`/`--balance`/`--change` and
  every other numeric flag reject trailing garbage instead of silently
  truncating it. `Number.parseInt("1abc", 10)` and
  `Number.parseFloat("1.5abc")` only consume the leading numeric run, so
  `entries list --limit 1abc` used to reach the wire as `--limit 1` (exit 0)
  instead of failing with a clean usage error. The shared parser now
  requires the whole trimmed value to be numeric, while still accepting the
  decimal forms it always accepted (`.5`, `1e3`, leading/trailing
  whitespace) and rejecting two forms `Number()` would otherwise newly
  accept: an empty/whitespace-only value, and `0x10`/`0o17`/`0b101`
  numeric-literal syntax, which the old radix-10 `parseInt`/`parseFloat`
  parsers never understood.

- `errorCodeForMessage` (`src/error-codes.ts`, generated identically into
  the wrapper and MCP packages by `scripts/generate-error-docs.mjs`) now
  matches a status-less upstream/gateway failure as the retryable
  `clockify_upstream_error` before the generic "invalid" validation token —
  a message that merely quotes a downstream failure previously classified
  as non-retryable `invalid_request`. The match is word forms only
  (`upstream`, `gateway`, `service unavailable`, `internal server error`),
  deliberately not a bare `500`/`502`/`503`/`504`: an early draft that also
  matched the bare number misclassified a message like "amount must be at
  most 500" as upstream just because it shared a digit string with an HTTP
  status code.

### Changed

- `spec/surface/cli-commands.json` is now cross-checked against the real
  Commander tree (`check-cli-contract.mjs`), not just README
  self-consistency: every documented command path and `--flag` must
  match a real registered command/option, in both directions.

- Dropped `cli/tests/sdk-narrow.test.ts` (duplicated the same `entityId`
  test already covered by the wrapper's `operation-receipt.test.ts`).

- `cli/tests/mutation-leaves.test.ts` behaviorally proves 5 more leaves
  (`approvals submit-with-type`, `approvals submit-for-user-with-type`, and
  `timeoff balance-assignment create`/`update`/`delete`) that shipped with
  `scripts/contracts/cli-write-safety-contract.json` already claiming `mutatingLeaves: 35`
  while the suite's own pinned count stayed at 30 -- a gap invisible to
  `scripts/check-cli-write-safety.mjs` because it only checked the suite's
  exit status, which stays 0 as long as the suite agrees with itself. The
  checker now also cross-checks the suite's pinned `toHaveLength(N)` against
  the contract's `expected.mutatingLeaves` directly.

## [1.0.1](https://github.com/apet97/clockify-ts-sdk/compare/cli-v1.0.0...cli-v1.0.1) - 2026-08-06

### Changed

- `REGIONAL_PREFIXES` and `KNOWN_REGIONS` are exported so a test can pin them
  to the SDK's `ClockifyRegion` union. Both lists were hand-written here and in
  the MCP package with nothing comparing them to each other or to the union
  that decides which values actually route, so the two surfaces could drift
  apart, or drift from the SDK, with every gate green. Internal to the package;
  the `clk115`/`clockify115` command surface is unchanged.

### Added

- The CLI names the resolved routing profile on stderr when it is not
  `global`. `--region`/`--subdomain` supply `acknowledgeUnconfirmedRegion`
  automatically, and `region` can arrive from `CLOCKIFY_REGION` or
  `~/.clockifyrc.json` rather than the command line, so an inherited setting
  previously routed authenticated traffic to an unproven host silently.
  stdout is untouched; it carries command output.

## [1.0.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.6.1...cli-v1.0.0) - 2026-08-05

First stable release, alongside `clockify-sdk-ts-115` 1.0.0. The 66
commands and their `--output`/`--compact`/`--select` contract are frozen
under semantic versioning.

### Changed

- The `clockify-sdk-ts-115` peer range moves from `>=0.15.1 <1` to `^1`.
  Install the SDK 1.0.0 or later.

- Strict TypeScript is complete: `noImplicitReturns`,
  `noFallthroughCasesInSwitch`, `noUnusedLocals` and `noUnusedParameters`
  are on, and ESLint runs `strictTypeChecked`.

### Fixed

- `--color` now reports a non-terminal stream correctly. `process.stdout.isTTY`
  is declared as a required boolean but Node leaves it `undefined` off a TTY,
  so the check runs through a helper that states that.

- `CLOCKIFY_REGION` unset is rejected explicitly instead of through a
  non-null assertion that relied on `includes(undefined)` returning false.

- Build with TypeScript 7. No emitted output or public surface changes.

## [0.6.1](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.6.0...cli-v0.6.1) - 2026-08-05

### Fixed

- Raised the `clockify-sdk-ts-115` peer floor from `>=0.13.0` to `>=0.15.1`.
  The 0.6.0 commands for the 7 new operations call SDK methods that first
  exist in 0.15.1, so a consumer that resolved an older SDK got a
  `TypeError` instead of a clear peer-range error at install time.

## [0.6.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.5.1...cli-v0.6.0) - 2026-08-05

### Added

- `entries get-many --ids id1,id2 [--hydrated]`: look up several time
  entries by ID in one call. The endpoint omits IDs it cannot resolve, so
  the response can be shorter than the request.
- `timeoff balance-assignment list|create|update|delete`: manage a user's
  time-off balance for one policy. Live-verified semantics: `create` adds
  to an existing assignment and creates one only when absent; `update`
  applies `--change` as a delta, not a replacement value; `delete`
  requires a note.
- `approvals submit-with-type` and `approvals submit-for-user-with-type`:
  submit an approval request with an explicit `TIMESHEET` or `EXPENSE`
  type. The `approvals` group ships these two typed variants only.

## [0.5.1](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.5.0...cli-v0.5.1) - 2026-08-04

### Fixed

- `shared-reports view --export-type XLSX|PDF` now rejects before making a
  request. The CLI has no output-file streaming contract, so downloading the
  full binary response merely to discard its bytes was wasteful and could not
  produce a usable file. `JSON_V1`, `JSON`, and `CSV` remain unchanged; use
  `shared-reports list` and open the returned link for binary downloads.
- The executable now identifies direct invocation by the exact resolved entry
  module, so importing the package from another `index.js` has no CLI side
  effects. Successful commands also let stdout drain before setting the final
  exit status, preventing large JSON output from being truncated.
- `timeoff list` now unwraps Clockify's `{ count, requests }` response envelope,
  webhook listing uses the live `USER_CREATED` / `SYSTEM` / `ADDON` values, and
  report summaries accept the live `TAG` grouping.
- Weekly reports default to `last_week` and reject ranges that are not exactly
  one exact seven-day interval (exclusive end, or inclusive end-of-day) before
  making an SDK call; timestamps that merely touch seven calendar dates are rejected.
- Project updates and archive-before-delete carry forward the current
  `billable` / `public` state so Clockify's mixed PUT omission semantics cannot
  silently reset those fields.

## [0.5.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.4.0...cli-v0.5.0) - 2026-08-01

### Changed

- **zod 3 → 4** (`^3.25.0` → `^4.4.3`). `z.record(V)` now needs an explicit key
  type and `z.ZodIssueCode.invalid_enum_value` is gone, folded into
  `invalid_value` — the shared-report `--type` classifier matches the new code,
  so `Unknown --type "…"` is unchanged.
  **Behavior change — two `--filter` validation messages are reworded**, because
  zod 4's own wording would have regressed them:
  - a non-integer `page`/`pageSize` now reads `provide a whole integer`. zod 4
    words it "Invalid input: expected int, received number"; "int" is jargon in
    a message a CLI user reads, and zod 3 said "integer".
  - `summaryFilter.groups` outside 1–3 now reads `provide 1-3 of: …` /
    `provide at most 3 of: …`. This one was a real defect, not just wording:
    zod 4 says "Too big: expected array to have <=3 items", which matches **no**
    token in `errorCodeForMessage` and so classified as the maintainer-facing
    catch-all `error` instead of `invalid_request` — the same class of bug the
    recent taxonomy passes fixed. Verified: all three messages classify as
    `invalid_request`.

### Fixed

- `clk115 shared-reports view --export-type XLSX|PDF` no longer emits a
  corrupted blob. The response is binary, but every export type ran through
  `TextDecoder`, which replaces each invalid UTF-8 byte with U+FFFD — so
  `--export-type PDF > out.pdf` wrote irreversible mojibake, not a PDF. The two
  binary types now return `{ exportType, bytes, note }` pointing at the shared
  report's download `link`; `JSON_V1` / `JSON` / `CSV` keep the decode path
  unchanged. **Behavior change:** an empty-bodied XLSX/PDF response now yields
  that descriptor with `bytes: 0` instead of `{ body: "" }`.
- `clk115 --json stop` emits the same `timer.stop` receipt shape whether or not
  a timer was running. The no-op arm previously printed a bare
  `{ ok, message }` with no `action`, `entity`, `ids`, `changed`, `warnings`, or
  `next`, so a script switching on `payload.action === "timer.stop"` silently
  mishandled it. It was the CLI's only `printSuccess` call site; the MCP twin
  already returned the same shape on both arms.
- The legacy rc-file secret guard is no longer swallowed by the surrounding
  `catch`. A file containing `apiKey` read and parsed fine, yet its
  security-relevant message was rewrapped as `failed to read Clockify rc file
  <path>: …`, making it indistinguishable from genuinely malformed JSON. Only
  the read+parse is wrapped now. The malformed-JSON message is unchanged.
- Nine more local rejections classify as `invalid_request` instead of the
  maintainer-facing catch-all `error` code: the three `parseDuration` failures,
  the three `reports` group/subgroup validators the round-4 pass missed, and the
  two `buildRoutingOptions` routing-config errors. Message text only.
  **Behavior change:** the duration messages now read "could not parse …" /
  "duration is missing …", and the weekly group/subgroup messages read
  "Unknown --group/--subgroup for the weekly report. Provide one of: …".
- An invalid `--output <mode>` now exits **2**, the documented usage-error code
  in `docs/cli-contract.json`, instead of 1. The flag gained a commander
  parse-arg validator, so a bad value is rejected at parse time like every other
  bad flag value (`--limit 0` already exited 2). **Behavior change:** the exit
  code for `clk115 --output bogus …` moves 1 → 2, and the message is now
  commander's (`error: option '--output <mode>' argument 'bogus' is invalid.
  Provide one of: table, json, ndjson.`).
- `shared-reports create/update` gained `--no-public`, so a public link can be
  turned OFF. `--public` could only ever send `isPublic: true` or omit the field
  entirely, even though `update` is a documented full-replace PUT and the MCP
  twin has always been able to send `false`. Omitting both flags still omits
  `isPublic`, so no existing invocation changes its request body.
- `clk115 doctor` renders one table row per check instead of stringifying the
  whole nested `checks` object into a single ~560-character cell, which buried
  the per-check recovery hints the command exists to surface. `--json` /
  `--ndjson` payloads are byte-identical.
- A missing or unreadable `--body @file` in `clk115 api` now reports
  `invalid_request` with an actionable recovery and names the flag, instead of
  surfacing a bare `ENOENT` that matched no error-code token and landed in the
  maintainer-facing catch-all `error` code.
- `entries list --from/--to` help now says `(YYYY-MM-DD or RFC3339)`, matching
  what the handler actually accepts (it routes both through
  `promoteDateBoundary`) and what `spec/surface/cli-commands.json` advertises.
  Conversely `scheduling create --start/--end` help drops the bare-date form it
  wrongly promised: those values are forwarded to the wire verbatim, and the
  endpoint requires `yyyy-MM-ddThh:mm:ssZ`.
- `spec/surface/cli-commands.json` (and the generated README table) now show
  `scheduling list` with its `--from`/`--to` required options; the documented
  invocation could not be run as printed.
- `clk115 api --all` now warns on **stderr** when the walk stops because it hit
  `--max-pages`, instead of returning a truncated collection that looks exactly
  like a complete one. A script consuming the output previously had no way to
  tell a full walk from a cut-off one and would silently process partial data.
  stdout is unchanged — byte-identical, so `| jq` pipelines keep working — and
  no warning is emitted when the walk ends because the server said so (a short
  page or `Last-Page: true`), including when that happens to land exactly on
  `--max-pages`.
- `shared-reports list` now prints one row per report instead of dumping the raw
  `{count, reports}` envelope into a two-cell table whose `reports` cell was the
  whole array JSON-stringified into one column. **Output change:** `--json` now
  emits a row array (`id`, `name`, `type`, `isPublic`, `link`) like every other
  list command, so the envelope's `count` is no longer present.
- `audit-log search --actions` now accepts lowercase action names, matching every
  other closed-set enum flag in the CLI; the canonical uppercase form is what
  reaches the wire.
- `clk115 start` no longer makes an unused `GET /user` call before creating the
  timer. The fetched id was never sent — `timeEntries.create` is
  workspace-scoped — so the round-trip only added latency and a spurious failure
  mode when `/user` was slow or unreachable.
- `clk115 api --page-size` / `--max-pages` now use the shared `parseIntArg`
  commander parser, so a bad value fails at parse time with the documented usage
  exit code 2 and the `invalid_request` taxonomy instead of exiting 1 with the
  developer-facing `error` recovery — and is rejected even when `--all` is
  absent, the arm the action-time guard never reached. **Parse change:**
  `Number.parseInt` semantics now apply (`"5.5"` -> 5, `"0x10"` rejected),
  matching every other numeric flag.
- `tasks delete` no longer masks the delete failure with the rollback failure.
  The command flips the task to DONE first; if the DELETE threw and the rollback
  PUT then threw too, the rollback error propagated and the actionable delete
  error was never re-thrown. The rollback is now best-effort.
- `clk115 doctor` no longer reports a false green on Node 22.0–22.12. It checked
  only the major version while `engines.node` is `>=22.13.0` — and doctor's own
  recovery string, `nextSteps`, and the README all say 22.13. npm's engines check
  is a warning by default and the CLI also runs via npx or a bundled node, so the
  window was reachable.
- Roughly 30 local validation messages now classify as the stable
  `invalid_request` code instead of the catch-all `error`. Users who mistyped a
  flag were shown `error`'s developer-taxonomy recovery ("Preserve the message
  and request ID … then classify the failure into a stable code") rather than
  "Fix the request fields …". Affected: the six no-op/unchanged update guards,
  the closed-set enum rejections, the date/timestamp validators, and the two
  ambiguous-name resolution errors. Message text only — no thrown type, exit
  code, or control flow changed, and every existing message pin still matches.

### Internal

- `reports summary --client` gained the two tests its `--project` sibling
  already had (name resolution and 24-hex passthrough); the whole
  `req.clients = idFilter(ids)` branch was previously unexercised.
- Regional routing is now covered end-to-end in tests: `--region eu` is
  asserted to dispatch against `euc1.clockify.me`, and `buildRoutingOptions`
  has direct per-shape assertions. No behavior change.

### Added

- `invoices list` now supports `--limit` (default 25, clamped to the 200
  page-size ceiling) and `--page` — previously only the first default page
  was ever reachable, although the wire honors pagination.
- Local at-least-one-field guards for `projects update` and `tags update`:
  a zero-flag invocation now errors before issuing an empty replace-PUT,
  matching the existing `clients update` / `tasks update` behavior.

### Fixed

- `invoices create --time-view-mode` is now validated against the wire enum
  (`TIME_SENSITIVE_VIEW`, `AGGREGATED_TIME_VIEW`) and uppercased first. The
  option help previously recommended `DETAILED_TIME_VIEW`, which is not a
  member of that enum and produced an opaque upstream 400.
- The `projects update` / `tags update` at-least-one-field guards now use the
  same truthiness test as their body builds, so `--name ""` alone can no longer
  slip past the guard and still send the empty replace-PUT it exists to prevent
  (also closes `--client ""` / `--color ""` on `projects update`).
- `shared-reports view` no longer requires a configured workspace. The
  operation is keyed only by the shared-report id (reports host, not
  workspace-scoped), so it now resolves the base context like `api`, `status`,
  and `users me`.
- `users update-profile --week-start` / `--working-days` are now validated
  against the day-of-week enum (uppercased first) instead of forwarding raw
  strings to the wire, matching the MCP twin. The option help lists the set.
- `audit-log search --start/--end` now accept a bare `YYYY-MM-DD` and are
  promoted to the two RFC3339 window edges via the shared `promoteDateBoundary`
  helper, matching every other range filter in the CLI; an unparseable value
  fails locally instead of round-tripping to a 400.
- `api ... --all --include-headers` now fails with an explicit message instead
  of silently dropping `--include-headers`: each page's status and headers are
  consumed by the pagination walk.
- `timeoff list --status` help now names the accepted set
  (PENDING, APPROVED, REJECTED, ALL) — WITHDRAWN was documented but has
  always been rejected by both the CLI validator and the live wire; the
  accepted-but-undocumented ALL is now listed. Status values are also
  uppercased before validation (`--status pending` now works).
- `audit-log search --limit` help no longer promises "max 200": the value
  is clamped to 50 because the audit-log server caps page size.
- `audit-log search --authors-mode` now validates its value (uppercasing
  first) instead of silently coercing any non-`DOES_NOT_CONTAIN` string —
  including typos like `DOESNT_CONTAIN` — to `CONTAINS`.
- `invoices create --issued/--due` now validate calendar dates locally via
  the shared `promoteDateBoundary` helper: impossible dates
  (`2026-13-45`) and non-dates reject with a clear `--flag`-prefixed error
  instead of 400ing opaquely upstream.
- `shared-reports view --export-type` validates against the known set
  (JSON_V1, JSON, CSV, XLSX, PDF) before the wire call.
- `timeoff submit --half-day-period` validates against
  FIRST_HALF/SECOND_HALF/NOT_DEFINED (uppercasing first) instead of
  forwarding arbitrary strings to the wire.
- `users invite` no longer presents the workspace id as the created
  member's id in `changed.created[0].id` — `workspaces.addUser` returns
  the workspace DTO, so the id is left empty and the email remains the
  identifying `name`.

### Changed

- Dev-dependency refresh: `eslint` `^10.5.0` -> `^10.8.0`, `typescript-eslint`
  `^8.64.0` -> `^8.65.0`, and `tsx` `^4.19.2`/`^4.22.3` -> `^4.23.1`. Build-time
  only; no published runtime or type surface change. All three packages now
  declare one `tsx` range, and `tsx` is additionally declared at the workspace
  root -- root-level gates run `node --import tsx` with the repo root as cwd,
  so they need it resolvable there rather than relying on npm hoisting a
  workspace copy.
- Narrowed seven module-local types to module scope (`CliEntityRef`,
  `CliChangeSet`, `CliNextAction`, `BaseContext`, `ClassifiedLeafCommand`,
  `CompletionShell`, `ResolvedFlags`). Each was `export`ed but imported by
  nothing outside its defining file. The CLI ships no public type surface, so
  this is internal hygiene with no consumer impact.

### Fixed

- Documentation only: `README.md` stated a `clockify-sdk-ts-115 >=0.12.0 <1`
  peer range in two places after the published manifest had moved to
  `>=0.13.0 <1`. The new derived `versionProse` gate checks every occurrence,
  not just the first, which is what let the second mention stay stale. No
  command, flag, or output change.

## [0.4.0](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.3.3...cli-v0.4.0) - 2026-07-27

### Added

- `--region` and `--subdomain` global flags (and `CLOCKIFY_REGION`/
  `CLOCKIFY_SUBDOMAIN` env vars, plus rc-file `region`/`subdomain` fields)
  select a Clockify routing profile, following the same flag > env > rc
  precedence as `--workspace`/`--base-url`. Mutually exclusive with
  `--base-url`/`CLOCKIFY_BASE_URL`. `clk115 doctor` reports region/subdomain
  source attribution, redacting the subdomain value.

## [0.3.3](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.3.2...cli-v0.3.3) - 2026-07-24

### Changed

- Bump the `commander` runtime dependency `^12.1.0` -> `^15.0.0`. Command,
  option, and help-text surfaces are unchanged; the full CLI suite (395 tests)
  plus manual `--help`, `--version`, unknown-option, and missing-credential
  smokes were re-verified against the new major.

## [0.3.2](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.3.1...cli-v0.3.2) - 2026-07-23

### Added

- Add the GitHub-only CLI mutation target for command-risk, reference-resolution,
  and receipt behavior; its initial zero floors are calibration-only and not a
  measured quality claim.
- Exact-artifact release proof: `prepublishOnly` now ends with the shared
  pack-consumer-smoke engine in `--package=cli` mode, which packs the wrapper
  and CLI tarballs, prints their names and sha512 integrity digests, installs
  them into a temporary consumer, and runs the installed binary
  (`dist/index.js --version`) before any publish.

### Changed

- Narrowed `defaultServices` to a module-local binding; `buildProgram` still
  accepts an injected `Services` seam for tests.
- Project/client delete commands now adapt their exact generated request types
  to the SDK's generic archive-then-delete callback contract; command behavior
  and archive-before-delete ordering are unchanged.

### Fixed

- Expense updates now use the corrected generated request type directly instead
  of casting scalar requests around a stale required `file` field.
- `expenses list --limit` now caps total returned records instead of wire page
  size; `--page-size` and `--max-pages` control the shared bounded client-side
  date-filter scan and the command emits the live-contract warning. Explicitly
  empty bounds now fail before a request, and help names the accepted
  date-only/RFC3339-with-zone forms.
## [0.3.1](https://github.com/apet97/clockify-ts-sdk/compare/cli-v0.3.0...cli-v0.3.1) - 2026-07-14

### Fixed

- Aligned the root coverage provider with Vitest 4.1.10 so clean-workspace coverage proof
  resolves the matching provider
  ([e5795e0](https://github.com/apet97/clockify-ts-sdk/commit/e5795e0e71311370527669da3d7a770e9bb746b1)).

### Changed

- Refreshed compatible test and lint tooling (`@vitest/coverage-v8` and Vitest 4.1.10,
  `eslint-plugin-import-x` 4.17.1, and `typescript-eslint` 8.64), including a
  root-aligned coverage provider for reproducible clean-workspace proof, without changing
  runtime behavior.

## [0.3.0] - 2026-07-12

### Breaking

- Require Node.js 22.13 or newer.
- Require `clockify-sdk-ts-115 >=0.12.0 <1`.
- Removed `--api-key` and rc-file `apiKey`; credentials are accepted only from
  `CLOCKIFY_API_KEY`, and legacy rc secrets fail with migration guidance.

### Fixed

- Runtime version output is generated from the package manifest.
- Task replacement writes accept Clockify's live `null` value for the deprecated optional
  `assigneeId` field as absent while continuing to reject malformed non-string values.
- Audit actions validate locally against the SDK enum and page size is capped at 50.
- Full type checking now includes CLI tests; builds use a source-only build config.
- The tag release workflow builds the SDK workspace dependency before checking the CLI
  in its clean checkout and pins the release runtime to Node.js 22.13.0.
- Replace-style client and task writes reconstruct current state before mutation;
  reports, shared reports, expenses, and webhooks now use typed operation requests
  with local validation instead of request-body type escapes.

### Changed

- Classify all 57 executable command leaves as read, write, or destructive.
  The classification is internal and keeps writes deterministic and scriptable;
  behavioral tests now prove success and structured failure for all 30 mutating
  leaves.
- Live sandbox proof now covers timer, tag, client/project/task, invoice, and audit flows with
  prefixed resources and SDK cleanup in `finally`.

## [0.1.1] - 2026-06-29

### Changed

- Renamed the package to `@apet97/clockify-cli-115` (was `@clockify115/cli`) and
  enabled tag-triggered npm publish on a pushed `cli-v*` tag. Unofficial,
  community-built; the `clockify115` / `clk115` binaries are unchanged.

### Added

- The shared error registry (`error-codes.ts`) gained the `setup_required` code
  (regenerated copy) for the MCP graceful no-credential startup path; no CLI
  behavior changed.

### Fixed

- Dropped the stale `dist/sdk-narrow.js` entry from the committed `cli/.packsnapshot`
  (there is no `cli/src/sdk-narrow.ts`, so a clean build never produces it); the
  published tarball contents are unchanged.
- Adversarial-review pass (plan 011):
  - `expenses list --start/--end` now apply a client-side date-range filter on the
    fetched page (they were silent no-ops).
  - `clk115 status` reports a running timer's `elapsed` from wall-clock instead of
    always `0s`.
  - `--select` with a missing path now emits `null` instead of literal `undefined`
    (which produced invalid JSON) in `--output json`/`ndjson`.
  - Corrected the inverted `--archived` help text on `projects`/`clients`/`tags list`.
  - `log --end` is canonicalized to full RFC3339 before the wire (no more
    start-canonical/end-raw asymmetry).
  - `shared-reports --type` allowlist synced to the 19-member generated wire union.
  - The "workspace ID not set" setup error now classifies as `auth_or_permission`.
- `clk115 api --all` now honors Clockify's `Last-Page` response header when it
  is present, so a full final page stops cleanly and a short non-final page
  continues instead of truncating scripted reads.
- Name-based `start`/`log` resolution now walks bounded pages for projects,
  clients, tasks, and tags. Large workspaces no longer miss an exact name match
  beyond the first 200 rows, while ambiguous exact matches still fail before a
  write.
- `clk115 shared-reports create`/`update --public` now sends `isPublic` on the wire. It
  previously sent `public`, which the live API silently ignores, so `--public` was a
  no-op (the report stayed private). The flag name is unchanged.

### Changed

- Repointed `clk115 scheduling create` to the live recurring endpoint
  (`scheduling.createRecurring`): the bare `POST /scheduling/assignments` 404s on live
  Clockify and was removed from the 2026-06-23 corrected spec. Flags are unchanged (a
  one-off assignment when no recurrence is given); `--publish` now maps to the separate
  range-based publish op. `createRecurring` returns an array (one entry per occurrence) —
  the command reads the first occurrence for the receipt id — and `--publish` narrows the
  publish range to the just-assigned user via `userFilter`. `users member-profile update`
  retypes its body to `UpdateMemberProfilesRequest` (the dead `PUT /member-profile`
  request type was removed).

### Added

- `clk115 expenses create` — closes the CLI/MCP parity gap (the MCP
  `clockify_expenses_create` tool and the SDK `expenses.create` already created
  expenses). Posts a scalar body (`--amount`, `--category`, `--date`, optional
  `--user`/`--project`/`--task`/`--notes`/`--billable`); `--user` defaults to the
  API-key owner via `getCurrentUser`, and `--category` takes a raw id (the CLI does
  not resolve category names, matching `expenses update`). The CLI now ships **59
  commands** (was 58).

### Fixed

- `clk115 entries` / `scheduling` date-range flags now reject an impossible or
  silently-rolled-over `--from`/`--to` value. `promoteDateBoundary` matched a bare
  `YYYY-MM-DD` by regex alone, so `2026-13-45` (impossible) and `2026-02-30` (rolls
  over to 2026-03-02) reached the wire as a real timestamp; they now raise a clear
  local "not a valid calendar date" error before the request is built.
  `promote-date-boundary.test.ts` covers the valid, impossible, rollover,
  RFC3339-passthrough, and non-date cases.
- `clk115 expenses create`/`update` now promote a date-only `--date`
  (`YYYY-MM-DD`) to RFC3339 (`…T00:00:00Z`). The expense endpoint requires
  `yyyy-MM-ddThh:mm:ssZ` and 400s on a bare date (live-verified), so the
  `--date YYYY-MM-DD` the help text advertises previously failed on the wire
  (a pre-existing bug in `update`, and would have shipped in the new `create`).
- `clk115 reports attendance` now sends the required `attendanceFilter` (empty
  object). The attendance report 400s "Please provide filters." without it
  (live-verified), so the command was broken on every invocation and diverged
  from the MCP attendance tool.
- `--amount` (expenses update), `--hours-per-day` (scheduling create) and
  `--days` (timeoff submit) now parse through the shared `parseFloatArg` /
  `parseIntArg` guards, so a non-numeric or non-positive value raises a clean
  commander usage error (exit 2) at parse time instead of serializing `NaN`/
  `null` to the wire. `--days abc` no longer trips the misleading
  "provide --end or --days" message for a value the user did supply.

### Changed

- Corrected the `expenses` command header comment: it claimed `expenses create`
  was omitted because the endpoint "expects a multipart upload (a receipt file)",
  but the create endpoint accepts a scalar body (`ExpenseCreateRequestFlattened.
  file` is optional) and both the MCP tool and the SDK create expenses without a
  file. The CLI `expenses create` is now framed as a deliberate (unshipped)
  surface expansion, not a wire limitation.
- `cli/tsconfig.json` now sets `removeComments: true`, so the
  `cli/dist/index.js` byte budget measures emitted code rather than JSDoc prose
  (adding a doc comment no longer reds `make performance-budgets`). The build
  emits no declarations or sourcemaps and tsc preserves the shebang.
- Internal refactor (no behavior change): list commands clamp `--limit` /
  `--page-size` through a shared `clampPageSize(value, max)` helper. The former
  per-command `Math.max(1, …)` lower-clamp was dead (`parseIntArg` already rejects
  `<= 0` at parse time), so only the upper `Math.min(…, max)` survives (200 for
  list ops, 1000 for the detailed report).
- Internal refactor (no behavior change): `splitList` (comma-split → trimmed,
  non-empty) and `rootProgram` (commander root walk) now live once in
  `commands/helpers.ts`; `timeoff`/`auditlog`/`webhooks` and `doctor` reuse them
  instead of redefining byte-identical copies.
- Internal refactor (no behavior change): the `reports`
  summary/detailed/weekly/attendance handlers bind the generated union request
  types directly and drop the `wireBody<…>()` typed-escape cast — the emitted
  request bodies are byte-for-byte identical.

### Tests

- Added `cli/tests/crud-create-get.test.ts` covering the tags/tasks/clients
  create/get/update subcommands (including the tags `--no-archived` boolean
  branch) that previously had thin coverage.
- Raised the cli branch-coverage floor 79->80 (`vitest.config.ts` +
  `scripts/contracts/coverage-contract.json`) after this session's new behavior tests.

### Fixed

- Subcommand usage errors now honor the documented exit-2 contract and the JSON
  error envelope. `main()` applied `exitOverride()` only to the root program after
  the subcommands were already built, so commander's children kept
  `_exitCallback=null` and called `process.exit(1)` directly on a usage error
  (e.g. `tags list --limit 0`, a missing required `scheduling list --from/--to`),
  bypassing both the exit-2 mapping and `--output json` envelope. `exitOverride()`
  is now applied recursively across the whole command tree.
- `clk115 scheduling list` now requires `--from`/`--to` and sends them as the
  `start`/`end` query range. The underlying `GET .../scheduling/assignments/all`
  400s (code 3001) without `start` (live-verified), so the command was previously
  non-functional; a bare `YYYY-MM-DD` is promoted to the day's start/end edge. The
  `promoteDateBoundary` helper moved to `commands/helpers.js`, shared with `entries`.
- An invalid `--output` value no longer crashes the CLI's own error path: the
  happy-path `resolveMode` throw is reported as before, but `main()`'s catch
  block now resolves output flags through a non-throwing fallback
  (`{ mode: "table", color }`) so formatting that error can't re-throw and
  escape as an uncaught exception. The CLI exits with a clean non-zero code.
- Non-numeric or non-positive `--limit` / `--page` on `projects`/`users`/
  `expenses`/`entries list` (and the inline callbacks they shared) now raise a commander
  usage error instead of forwarding `NaN`/`<=0` to the wire
  (`page-size: Math.max(1, NaN) === NaN`). A new shared `parseIntArg` option
  parser (in `commands/helpers.js`) mirrors `api`'s `parsePositiveInteger`.
  The same `parseIntArg` guard now also covers the seven list commands that
  still used the raw `(v) => Number.parseInt(v, 10)` parser:
  `scheduling`/`auditlog`/`clients`/`tags`/`tasks`/`timeoff list` and the
  `reports detailed --page`/`--page-size` path.
- `clk115 expenses list` now shows the expense **total** (`total ?? amount ??
  quantity`) in the amount column instead of the per-unit quantity, so the
  figure reflects what the expense actually costs.
- `clk115 entries list --from/--to` now promotes a bare `YYYY-MM-DD` to the
  day's RFC3339 edges (`T00:00:00Z` / `T23:59:59Z`) instead of forwarding a
  date-only value the endpoint rejects; a full RFC3339 value still passes
  through unchanged, and an unparseable value fails locally with a clear error
  (mirroring `log`'s `--end` guard).
- `clk115 completion` now offers the `reports`, `shared-reports`, and `users`
  command groups, which the shell-completion list previously omitted. A new
  contract test asserts every top-level group in `spec/surface/cli-commands.json`
  appears in the completion `COMMANDS` list.
- `printError` classifies a `400` "X doesn't belong to Workspace/Project" body
  as `not_found` (the id is wrong) instead of `invalid_request`, and the
  status/message classification is now computed once.
- `timeoff submit` makes `--end` optional and requires one of `--end` / `--days`:
  DAYS-unit policies want `--days` (a `{start,end}` submit 400s "number of days is
  not allowed"); HOURS-unit policies want `--end`.

### Changed

- Dev-dependency bump: `vitest` and `@vitest/coverage-v8` `2.x` -> `4.x`
  (`^4.1.4` / `^4.1.9`), unifying the vitest major across all three workspace
  packages (wrapper was already on 4.x). No CLI source or behavior change. The
  vitest 4 v8 (AST-aware) coverage provider counts functions/branches more
  granularly than v2; rather than rebaseline down, new behavior tests for the
  `timeoff`, `entries`, and `invoices` commands lifted the honest v4 coverage
  (functions 79->88, branches 70->80), so the `cli` floors in `vitest.config.ts`
  and `scripts/contracts/coverage-contract.json` are pinned to the new measured baseline
  (lines 90, functions 87, branches 79, statements 88 — lines and statements now
  exceed the old v2 floors).
- `clk115 projects delete` and `clk115 clients delete` now call the SDK helpers
  `archiveThenDeleteProject` / `archiveThenDeleteClient`
  (`clockify-sdk-ts-115/ensure`) for the live-allowed GET-name → archive → DELETE
  sequence, instead of hand-copying the steps (incl. the clients body-envelope
  archive quirk and empty-name guard). Behavior is unchanged.
- Reduced the consumer `as never` cast residue after the corrected-OpenAPI
  re-snapshot. The `users invite` (`workspaces.addUser`) cast is gone — the
  regenerated `AddUserWorkspacesRequestFlattened` now matches the literal exactly.
  The `expenses`, `webhooks`, and `timeoff` list commands now bind their request
  through the sanctioned typed `wireBody<T>` escape instead of bare `as never`
  (the generated list request still drops `--start`/`--end` or narrows
  `--type`/`--status` to a literal union the CLI surfaces as free-form). No
  command surface or behavior change.

### Added

- Measured code coverage: `@vitest/coverage-v8` (v2, version-matched) wired
  into `vitest.config.ts` over `src/**`. New `npm run test:coverage` script;
  floors pinned in `scripts/contracts/coverage-contract.json` and enforced by
  `make coverage`.
- Commands now use the SDK's `entityId()` helper (from the
  `clockify-sdk-ts-115/operation-receipt` subpath) for safe single-id
  extraction instead of inline `as { id?: string }` response casts. CLI source
  also enables `exactOptionalPropertyTypes`, and clean list requests use
  generated `ClockifyApi.List*Request` types instead of bare `as never` casts.
- Expanded shared error-code registry coverage for CLI JSON output and generated
  troubleshooting docs: rate-limit headers, add-on-token scope, host routing,
  active-delete, dead-route, and delete-name-reservation failures now have
  stable vocabulary.
- Enforced `cli/.packsnapshot` tarball-content drift in CI, replacing the old
  print-only pack file list.

### Fixed

- `clk115 webhooks create` now rejects unsafe callback URLs (non-HTTPS,
  loopback, private/link-local, metadata, and embedded-credential hosts) before
  making a Clockify API call.
- `clk115 stop` now stops the running timer through the live, bound route: it detects a
  running timer via `timeEntries.listInProgress` and stops it via
  `timeEntries.updateForUser` (`{ end }`, live-verified 2026-06-17) instead of the dead
  `/stop` suffix route (`stopTimer`, 404 code 3000). "No timer was running" now comes
  from an empty in-progress list, so a real running timer is never silently left ticking.
- `parseDuration` no longer silently drops trailing/interior garbage when a space
  precedes the unit (e.g. `"2 h x"` used to parse as `2h`); such input now throws.
  Whitespace-tolerant forms like `"2 h"` and `"1h 30m"` still parse.
- `clk115 api` no longer emits a malformed double-`?` when the path already carries a
  query: an existing path query and `--query` flags are now merged into one search string.
- `loadConfig` treats a blank/whitespace env var as absent, so `CLOCKIFY_API_KEY=''` (the
  deterministic-gate convention) no longer shadows a real `~/.clockifyrc.json` value.
- Name→id resolution (`start` / `log`) now requests `page-size: 200` when listing
  projects/tasks/tags by name, matching the MCP resolver, so a name lookup in a large
  workspace is no longer capped at the first page.

### Documentation

- `clk115 log`'s usage string and `examples/log-time.sh` now state that it resolves
  project/task/tag **names** (not just IDs), matching the shipped behavior — the docs
  previously steered users away from the feature by claiming `log` "takes IDs".

### Changed

- `clk115 users list` renamed its `--page-size <n>` flag to `--limit <n>`
  (default 25, max 200), matching the page-size vocabulary used by the other
  read commands. The underlying `page-size` request field is unchanged.
- Internal id extraction now imports `entityId()` from
  `clockify-sdk-ts-115/operation-receipt`, keeping CLI receipt narrowing on the
  same public SDK helper used by MCP. The one-line `cli/src/sdk-narrow.ts`
  re-export shim was removed and its four command importers now import the
  helper from the SDK subpath directly.
- CLI object output now accepts concrete generated DTOs directly, so `get`
  commands no longer need display-boundary casts after the GOCLMCP required-field
  schema sync.
- The CLI now lazy-loads the SDK root only when a command actually builds a
  Clockify client, keeping cold paths like `--version` lighter.
- Test coverage: added focused reports, read-command, resolver, and status
  suites that exercise real request shapes, row mapping, and branch behavior;
  CLI coverage now measures above 80% for both branches and statements, and
  `vitest.config.ts` thresholds now mirror the raised floor in
  `scripts/contracts/coverage-contract.json`.
- Internal type-safety: create/update/delete/report/audit call sites now bind
  SDK requests through generated `ClockifyApi.*Request` types and the new
  `clockify-sdk-ts-115/requests` seam, cutting the remaining `as never`
  surface while preserving the existing wire shapes.
- Internal type-safety: dropped gratuitous `as unknown[]` result casts in name
  resolution and the `projects` command (the typed path yields the generated array),
  and removed an invented `clientId: string | null` that had drifted from the
  generated `Project` type (`clientId?: string`). No behavior change.

### Removed

- Two unreferenced internal helpers (`formatSeconds`, `completionShells`) with no call
  sites. The supported completion shells are still enforced by `parseCompletionShell`.

### Added

- CRUD round-out + P1-7 CLI mirror — the CLI grows 35 → 58 commands:
  - `clk115 projects {get,update,delete}`, `clk115 clients {get,update,delete}`,
    `clk115 tags {get,update,delete}`, `clk115 tasks {create,get,update,delete}`
    (project-scoped: `delete <projectId> <id>`), and `clk115 expenses {get,update,delete}`
    (no `create` — the live route is a multipart upload, intentionally omitted).
    `projects`/`clients` delete archive first (an active record cannot be deleted —
    400 live-verified; clients via the body-envelope replace-PUT), and `tasks` delete
    marks the task DONE first, mirroring the MCP domain tools byte-for-byte.
  - New `clk115 shared-reports {list,view,create,update,delete}` group — `view <id>` is
    keyed only by the shared-report id (reports host, not workspace-scoped).
  - `clk115 users invite <email> [--no-send-email]` and
    `clk115 users update-profile <userId> …` — mirror the P1-7 MCP tools
    (`clockify_users_invite`, `clockify_member_profile_update`); the member-profile
    write stays under the `users` group (no new top-level group).
- `clk115 reports {summary,detailed,weekly,attendance}` — read-only Clockify reports
  over a date range. The range comes from a named `--period` (default `this_month`)
  with `--from`/`--to` overrides (day, ISO, or period keyword), and `reports summary`
  resolves `--project` / `--client` names to ids. Built on the new
  `clockify-sdk-ts-115/reports` filter builders and `clockify-sdk-ts-115/dates`.
- `clk115 users me` (the API-key owner) and `clk115 users list [--page N]
  [--page-size N] [--name text]` — read-only user inspection. (CLI grows 29 → 35
  commands.)
- `clk115 log` now accepts project/task/tag NAMES, not just ids — resolving them the
  same way `clk115 start` does (a 24-hex id still passes straight through). The two
  sibling write commands now share one `resolve-refs` module so they can't drift apart.
- `clk115 doctor` now classifies a `CLOCKIFY_BASE_URL` override against the Clockify
  host allowlist (the same check the client enforces), so a host the client would
  reject is flagged at `doctor` time instead of failing on the next real command.
- `clk115 status` now degrades gracefully when `CLOCKIFY_WORKSPACE_ID` is unset: with
  just an API key it lists the workspaces you can reach (id + name) and how to set one,
  removing the only hard dead-end in the new-user journey.
- `clk115 completion` now includes the `api` command, and `--limit` help text across all
  list commands now states each command's default page size and the 200-item maximum.
- Added `cli/examples/daily-timesheet.sh` and `cli/examples/export-json.sh` —
  copy-paste recipes for a one-day review and a JSON/NDJSON export (read-only,
  sandbox/mock-safe).

- Added `clk115 api <method> <path>` for scriptable direct API calls through the
  generated SDK client's fetch layer, with `--query`, `--header`, `--body`
  (inline/`@file`/stdin), `--all` page/page-size walking, and `--include-headers`.
- Added `--output table|json|ndjson`, `--compact`, and `--select <dot-path>`
  output controls for automation. `--json` remains a shortcut for `--output json`.
- Added `CLOCKIFY_BASE_URL` and `--base-url` for deterministic mock/replay testing.
- Added `clk115 completion [zsh|bash|fish]` shell completion generation.
- Added `clk115 doctor` local diagnostics for config, runtime, base URL, and next-step readiness without contacting Clockify.
- Added generated CLI command table metadata.
- Added JSON error payloads with stable code, recovery, and retryability fields.
- Added exit-code contract tests for success, runtime errors, and commander usage errors.
- Added focused unit tests for the `audit-log search`, `start`, and `log` commands
  (required-field rejection, list splitting, authors-mode toggle, page bounds,
  name→ID resolution, and duration/end derivation).
- Return additive receipt fields for successful write commands in JSON and NDJSON output.

### Fixed

- `clk115 start --project/--task/--tag <name>` now matches names
  **case-insensitively** via the SDK's shared `matchByName` (previously a
  case-sensitive `===` missed `acme` for a project named `Acme`), and reports an
  ambiguous-name error instead of silently resolving the first duplicate. Drops
  the CLI's private id/name matchers in favour of `clockify-sdk-ts-115/resolve`.
- `clk115 api` now attaches the HTTP status to the error it throws on a non-2xx
  response, so the status-based classifier wins. A 404 whose body mentions a
  trigger word (e.g. "workspace") is no longer misclassified as
  `auth_or_permission`.
- `clk115 start --task <name>` without `--project` now throws a clear error
  (`--task requires --project`) instead of silently dropping the task. A task only
  exists within a project, so the name cannot be resolved without one; the previous
  behaviour started the timer with no task attached and no warning.
- `clk115 log --task <id>` without `--project` now throws the same
  `--task requires --project` error instead of sending an unscoped task entry that
  Clockify rejects with a 400. Mirrors the `start` guard so the invalid combination
  fails locally rather than as a server 4xx.

### Changed

- Human (table) mode errors now print the stable error code's recovery hint on a
  second `→` line, so the default output points at a next step instead of showing
  only the raw message. JSON/ndjson modes already carried `recovery`.
- Documented shell-completion install in the README (`clk115 completion bash|zsh|fish`
  into the shell's completion location, or `source <(...)` for the current shell).
- `--base-url` / `CLOCKIFY_BASE_URL` is now validated against the SDK Clockify host allowlist: only an official Clockify API host or a loopback host is accepted, arbitrary hosts are rejected with a clear message (strict by default — the CLI never opts in to insecure hosts). Help text updated.
- Commander usage errors now return exit code `2`, matching the documented CLI contract.
- Added `exports` field to the package manifest so consumers can use the package self-reference; only `./dist/index.js` is exposed.
- Migrated the SDK dev dependency from `file:../wrapper` to a workspace link (`"*"`). The peer dependency `clockify-sdk-ts-115 >=0.9.0` is unchanged for published consumers.
- Regenerated the shared error-code module to drop an unnecessary non-null assertion flagged by `typescript-eslint/no-unnecessary-type-assertion`.

### Internal

- Updated the CLI write-safety checker and receipt tests for receipt-shaped
  destructive delete output.
- Added an ESLint flat config (`eslint.config.mjs` + `tsconfig.lint.json`) and a
  `lint` script for the hand-written CLI surface, wired into `make lint`, CI, and
  `make perfect-fast`. Fixed what it surfaced: the table-cell formatter no longer
  risks `[object Object]` for unserializable values, and `start.ts` uses the
  exported `ClockifyClient` type directly instead of a type-only helper shim.
  The ESLint toolchain (`eslint`, `typescript-eslint`, `eslint-plugin-import-x`)
  is declared as explicit devDependencies rather than relying on workspace hoisting.
- Corrected the `eslint.config.mjs` header comment to describe the actual
  type-aware setup (`project: ["./tsconfig.lint.json"]`) instead of the stale
  `projectService: true` note.

## [0.1.0] - 2026-05-26

### Added

- Initial `@apet97/clockify-cli-115` package with `clockify115` and `clk115` binaries.
- Added Clockify status, list, create/update/delete, reporting-adjacent, and admin command groups on top of `clockify-sdk-ts-115`.
- Added JSON output mode for automation and human-readable table output for terminal use.
