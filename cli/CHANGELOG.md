# Changelog

All notable changes to `@apet97/clockify115-cli` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `clk115 stop --id <entryId>` stops the timer only if it is that entry. The `next` command of `clk115 start` uses it.
- `clk115 stop` takes `--project`, `--task`, `--tag` and `--description`, sets them on the running entry and stops it.
  A new project without a task removes the old project's task.
  A stop refused for a field the workspace requires names every missing field and prints the `clk115 stop` command
  that sets them.
- `clk115 reports summary|detailed|weekly` run once more without amounts when the role may not see them, with a
  warning that says so; the time totals are complete.

### Changed

- These changes need the next `@apet97/clockify115-sdk` release, which ships the error classification they use:
  `entry_approved` for code 4005 and the write outcomes of the next entry. The peer range moves to that release with
  it.
- From the SDK's write outcomes: a write whose connection was never made (refused, a failed DNS lookup, a connect
  timeout or a refused certificate) fails with `stage: "dispatched_rejected"` and `replaySafe: true`, because nothing
  reached Clockify. A write whose timeout fires after Clockify answered 2xx fails with that `status`, such as 200, and
  `stage: "applied_render_failed"`: read the records back instead of repeating the command. See `classifyWriteOutcome`
  and `ClockifyApiTimeoutError.statusCode` in the SDK changelog.
- Behaviour change: a 403 is `entry_approved` only with Clockify's code 4005. The same words without that code, or
  with another code, stay `auth_or_permission`.
- `clk115 skill install` copies each skill with the references that its `SKILL.md` links to, and asks for `--force` when
  any file of the skill differs.
- The `clockify-mcp` skill is a short entrypoint with the decisions agents most often get wrong, and one reference per
  task: setup, time entries, approvals, reports, invoices, time off and scheduling, and admin. The `clockify-cli` skill says
  which tasks cost fewer tokens on the command line. The `clockify-sdk` skill states the retry policy exactly.
- A name that several projects, clients, tags or tasks share is answered with their IDs and a `list --name` command
  that shows them; when the task list is closed to the role, the IDs come from the project and no list is suggested.
- Follow-up commands name the host even when it is the default (`--region global`), and the commands in a failure carry
  the profile, workspace and host of the run, as receipts do. `clk115 tasks create` suggests `clk115 tasks get`.
- A refusal that the CLI explains keeps Clockify's `status` and `serverCode`.
- `clk115 doctor` derives its next steps from the checks that failed: a region, subdomain or base URL it cannot use is
  named, and `clk115 status` is suggested only once nothing failed.
- A task name resolves through the project when Clockify refuses the task list to the role (Access projects
  information off).

### Fixed

- A write refused because the entry is in an approved period (403 code 4005) reports the code `entry_approved` and
  the step to withdraw the approval first, instead of `auth_or_permission` and a hint about the API key.
- The `clockify-mcp` skill says that an omitted `date` or `week_start` means today in the account's time zone (UTC if
  unknown), as the server does. It said the UTC day.
- The `clockify-mcp` skill gives `clockify_invoices_items_add` its units: `quantity` in units or hours and `unitPrice` in
  minor units (1 hour at 50.00 is `quantity: 1, unitPrice: 5000`). It said `unitPrice` was minor units times 100, which
  priced an item 100 times too high. A test checks the example against `invoiceItemToWire` and the measured item.
- The `clockify-mcp` skill says that `clockify_users_set_member_rate`, `clockify_projects_set_member_rate` and
  `clockify_tasks_set_rate` take major units, as their schemas do. It said rates were minor units, which set a rate
  100 times too high.
- The `clockify-mcp` skill tells new time in an approved period, which is accepted (201) and then resubmitted, from an
  edit or delete of an approved entry, which is refused (403, code 4005, `entry_approved`). It said the period was
  refused even to the owner.
- The `clockify-mcp` skill gives both ends a weekly report takes: the next midnight, or day seven inclusive. It said
  the bounds were exactly seven days apart.
- The `clockify-sdk` skill says that the client waits at most a minute for a rate limit.
- A report run again without amounts says that its totals cover the time entries the user is allowed to see, with the
  amounts left out, instead of calling them complete.
- The `next` commands of a receipt carry the `--profile`, `--workspace` and host options of the run that printed them,
  so they address the same workspace when they run later in a shell with other defaults. An explicit `--workspace` is
  kept over the profile's own workspace. `clk115 stop`, `clk115 log` and `clk115 tags create|update` point at the
  entry or tag they wrote.
- `clk115 projects delete` and `clk115 clients delete` keep the HTTP status and the `archived` stage in the error of a
  delete that failed after the archive, now that the SDK wraps that error.
- `clk115 auth login` puts the previous key back when reading the new key back from the keychain fails, not only when
  it reads back a different value, and says whether the previous key is back or the store may still hold the new one.
  It reads the previous key back before saying so, and it does not repeat the store's own messages.
- `clk115 operations call approvals.resubmit` and `approvals.resubmitForUser` refuse a body without `type` before
  sending it, and `clk115 operations show` lists the field. Clockify answers 400 without it.

## [0.1.0] — 2026-12-02

First release.
