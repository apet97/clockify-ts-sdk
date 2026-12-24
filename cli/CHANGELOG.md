# Changelog

All notable changes to `@apet97/clockify115-cli` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

Next release: 1.0.0, released with SDK 1.0.0, because of the breaking changes below. [`docs/migration-1.0.md`](../docs/migration-1.0.md) collects them with what to change.

### Breaking changes

- `webhooks list` prints `enabled: false` for a webhook that Clockify has stopped, and why in the new last column `disabledReasons`. Clockify leaves its own `enabled` true then, for example after many failed deliveries. Migration: read `disabledReasons` to tell a stopped webhook from one that somebody switched off.
- `reports summary` and `reports weekly` have a `client` column before `project`. Two clients can have a project with the same name, and the rows looked the same. Migration: a script that reads CSV by column number must count the new column.
- `shared-reports update` refuses a `--type` or a `--filter` that is not the stored one, before anything is sent, and names the part, such as `filter.dateRangeStart`. Clockify keeps both for the life of a shared report and answers 200 to other values ([`live-link-parts.json`](../spec/evidence/recordings/live-link-parts.json), rows 17 to 77), so the command reported a change that had not happened. Times are compared as instants. A filter also counts as different when Clockify does not show you the stored one, as for somebody else's private report. Migration: leave out `--type` and `--filter`, which are optional now. For another filter, create a new shared report with `clk115 shared-reports create`.
- `batch` sends a write again when Clockify refuses it for its own rate limit (a 429 whose `message` is "Too many requests!" or "Too many requests"), which Clockify answers before applying it: after the `Retry-After` or 1 s doubling to 10 s, plus jitter, at most 10 times, through the SDK's `resendRefusedWrite`. A write refused every time is `rejected` (not applied) and stops the batch. A write answered with any other 429 is still `unknown`. Every other write command (including `api` and `operations call`) does the same: a raw `api` answer is Clockify's own refusal only with a complete JSON body of at most 64 KiB; refused every time, the write reports `stage: "dispatched_rejected"`, `replaySafe: true`.
- `batch --on-error continue` no longer continues past a write that was answered with an error: a write answered with another 429, or with another 4xx, has the outcome `unknown` and stops the batch. Before, a 4xx was `rejected`. A read waits out any 429 (1, 2, 4 s or a `Retry-After` up to 60 s, three times). `rejected` now means that the write was not applied: it was never sent, or Clockify's rate limit refused it every time. Raw `api` and `operations call` writes answered with another 4xx or 429 report `stage: "dispatched_unknown"`, `replaySafe: false`. `scheduling create --publish` reports `published: "unknown"` after a publish error reply. Migration: read the record back before you send the row again.
- `rejected` changed meaning in `batch` output: it now means that the write was not applied. A 4xx answer, which was `rejected` before, is now `unknown`. Scripts that counted `rejected` rows as safe to resend, or `--on-error continue` runs that expected to finish past a 4xx, must read the record back before sending the row again.
- An option with an empty or blank value is a usage error (exit 2), and nothing is sent. `clk115 --workspace "$SANDBOX" tags create x` with an unset variable wrote to the default workspace, and `log --project ""` logged time without a project. Only `--note`, `--notes`, `--description`, `--address` and the two `--visible-to-…` lists of `shared-reports update` can be empty. Migration: leave the option out when you have no value for it.
- `webhooks create` refuses `--trigger-source` without `--trigger-source-type`. It dropped the IDs without a word, and the webhook sent the events of the whole workspace to the URL. Migration: add the type, such as `--trigger-source-type PROJECT_ID`. Check with `clk115 webhooks list` the webhooks that you created with IDs and without a type: they have the type `WORKSPACE_ID`.
- `timeoff list` without `--status` lists the requests of every status. It listed the pending ones only and did not say so, so an approved request was missing from the list that the receipt of `timeoff submit` names. Migration: add `--status PENDING` for the pending ones.
- `log` and `start` make time on a billable project billable (with a task, when the task is billable too) without a flag. Clockify saves such an entry as not billable, so the time was on no invoice. The new `--no-billable` keeps it off. Migration: pass `--no-billable` for time that stays off.
- `reports summary`, `detailed` and `weekly` print a table and CSV for people: one row for each group or entry with names, decimal hours (up to four decimals, so that a column adds up to the total) and one amount for each currency, and a total below the table. A cell held nested JSON, and a table was one cell. `--fields` picks from the new columns. JSON and NDJSON stay as they were. Migration: read IDs, seconds and minor units from `--json`.
- The tables of `invoices list` and `expenses list` show an amount in major units, `607.86`. They showed `60786` beside the currency. JSON, NDJSON and CSV keep Clockify's minor units, and the help of both commands says so. Migration: a script reads `totalMinor` of `--json`.
- `reports summary`, `detailed` and `weekly` print a table and CSV for people: one row for each group or entry with names, decimal hours and one amount for each currency, and a total below the table. A cell held nested JSON, and a table was one cell. `--fields` picks from the new columns. JSON and NDJSON stay as they were. Migration: read IDs, seconds and minor units from `--json`.
- The table of `entries list` shows the name of the project and the task, the start and end as `2026-12-02 00:30` in your Clockify time zone, and a duration such as `1h30m`. It showed IDs and UTC, so an entry just after midnight had the date of the day before. The columns keep their names. JSON, NDJSON and CSV are the same. Migration: a script reads IDs and instants from `--json`.
- The tables of `invoices list` and `expenses list` show an amount in major units, `607.86`. They showed `60786` beside the currency. Their CSV has the same `amount`, as the CSV of a report has; it is empty when there is no total. JSON and NDJSON keep Clockify's minor units, and the help of both commands says so. Migration: a script reads `totalMinor`, in CSV and in `--json`.
- `expenses create --project` makes an expense on a billable project billable (with a task, when the task is billable too) without a flag. Clockify saves such an expense as not billable, so the import into an invoice left it out. It warns when the project cannot be read. Migration: pass `--no-billable` for a cost that stays off an invoice.
- `projects delete`, `clients delete` and `tasks delete` ask on a terminal before they delete an active record, and show its name. A wrong ID deleted a project in use without a question. With `--json` or `--output ndjson`, or when standard input or standard error is not a terminal, as in CI or cron, they delete at once as before. Migration: pass `--yes` in a script that somebody starts on a terminal.

### Added

- `entries update <id>` corrects a time entry: `--description`, `--project`, `--task`, `--tag`, `--billable`, `--start` and `--end`, with names or IDs. The other fields stay. It warns when a move to another project took the task off, when the billable flag no longer fits the project, and when Clockify dropped an archived tag. Before, a finished entry could only be deleted and logged again.
- `log --end` takes a time on the clock of your Clockify profile: `17:00` for today, or `2026-12-01T17:00`. It took only a time with `Z` or an offset, and a person who put a `Z` on the local time booked the wrong hours. A time that daylight saving skips or shows twice is a usage error, and so is a `HH:mm` that is still to come today.
- Every option that points to a client, project, task, person, expense category or time-off policy takes a name, as `log` and `start` do: in `projects`, `tasks`, `expenses`, `invoices create`, `scheduling create`, `timeoff` and `approvals submit-for-user-with-type`. A person is also found by email. `projects list --client Acme` said `(no rows)` for a client with projects, and the other commands ended with "doesn't belong to Workspace". The record that a command reads, changes or deletes is still given by ID.
- `approvals list` shows who waits for an approval, with the period, for time and for expenses. Before, only `api GET` could read it, and that leaves out the requests for expenses alone.
- `shared-reports create` takes `projects` and `users` in `--filter`. It refused both, so every shared report, also a public one for one client, showed the time of the whole workspace.
- `shared-reports update` takes `--fixed-date`, `--no-fixed-date`, `--visible-to-users` and `--visible-to-user-groups`, and `--name` is optional. What a call leaves out stays as it is stored.
- Every write of every command passes the SDK's write guard before it is sent, because the CLI creates its client with `writeGuard` as the client's write policy: also `batch`, `apply`, `scheduling create`, `shared-reports create`/`update`/`delete`, and an `api` write whose method and path match one operation. A write the plan lacks (`feature_unavailable`, naming the required plan), the settings refuse (`invalid_request`), or the measured role table denies (`role_access_restricted`) is refused before dispatch (`stage: before_dispatch`; a `batch` row is `rejected`). The workspace and the caller are read once for a command, not once for each write. An unknown role cell prints one warning on stderr.
- `start` and every other command that starts a timer print a warning on stderr when Clockify will refuse to stop it. For a timer without a field that the workspace requires, the warning names the field and the command that sets it: `clk115 stop --project <project>` sets it and stops the timer in one step, and `clk115 operations call timeEntries.update` sets a custom field. The other case is a timer from before a lock date that binds the caller's role.
- `entries list` says on stderr when the page was full, as `reports detailed` does: `Page 1 is full (25 entries). Read on with --page 2.`
- `reports attendance` and `shared-reports view` take `--page` and `--page-size`, and `shared-reports list` takes `--limit` and `--page`.
- `expenses list --user <id>` lists the expenses of another person. Without it the list has your own expenses only, and the help and the README now say so. They promised the expenses of the workspace.
- `users list --email <text>` finds a person by the email address.

### Changed

- The `clockify-mcp` skill says that `clockify_projects_memberships_update` sets no rate: add the person first, then call `clockify_projects_set_member_rate`. The tool no longer takes a rate in cents.
- The next step of a connection error and the README say how to use a proxy: `NODE_USE_ENV_PROXY=1` beside `HTTPS_PROXY`. Node.js ignores `HTTPS_PROXY` alone, and the error said only to check the proxy.
- The README says that the Claude Code plugin does not install the CLI and the MCP server, and what to install first.
- The help of `entries list` names `reports detailed` for the time of other people.
- `approvals`, `log`, `start`, `stop` and `shared-reports list` read the ID of a record without a fallback for a missing one, because the SDK's types now require it. The output stays the same.
- An error for a name that exists has the `code` `name_reserved_after_delete` in JSON output. In 0.2.0 it was `invalid_request`.
- The CLI is built with TypeScript 7.1.2 (before: 7.0.2). The compiler writes the same JavaScript.
- `operations show` prints `replacedBy` for the four `PATCH` operations that clear or reset what their body leaves out: memberships, estimates and custom fields of a project, and recurring assignments.
- The help of `approvals submit-with-type` and `approvals submit-for-user-with-type` says which instant `--period-start` takes: the first day of the period at 00:00 UTC. A week begins on the person's own week start.
- The help of `scheduling list` says that a calendar date is a day in UTC. Clockify counts scheduled days in UTC.
- The error text of a refused call is Clockify's sentence alone, such as `Can't edit locked time entry.`, without the error class and the status line. JSON output keeps the status in `status`. `api --all` still names the page that failed: `HTTP 403 on page 2: …`.
- The README and the skills that `clk115 skill install` copies are shorter. The facts are the same. `clk115 skill install --force` replaces an installed copy.
- A command that writes reads the facts of the write guard (the plan, the settings and the caller's role) once before its first write and keeps them for 60 seconds, so `batch` sends a few GET requests before its first row.
- Paging defaults and caps, `api` body limits and deadline, and `batch` waits, concurrency and row limits are read from the SDK's generated behaviour policy (`@apet97/clockify115-sdk/behavior`). The values are the same.
- `batch` and `operations call` refuse an empty, blank or partly blank required ID list before the first request.
- Require SDK 0.15 for scope evidence and verified write refusals.
- Show add-on scope evidence for operations. A recorded scope is a requirement and cannot guarantee access.
- `status` reads the in-progress lookup only as a list, which is the form that the API returns. An object response is reported as unrecognized.
- `scheduling list` still shows a null task as an empty cell. The CLI builds against the SDK types that publish recorded nulls (`taskId: string | null` on scheduling assignments and the other fields in the SDK changelog).

### Fixed

- A command that Clockify refuses for its rate limit shows Clockify's whole answer, which names the limit, the period and the plan: `Too many requests! You have reached limit of 30 requests per hour allowed on Free plan.` It said only `Too many requests!`. A write that an hourly limit refused is not sent again, also with `clk115 api`.
- A command that gets a web page or a cut-off answer in place of JSON says so, and names the likely cause: a proxy or a login page. `clk115 tags list` stopped with `items.map is not a function`.
- The `clockify-sdk` skill names `createClockifyClient` and the import path of each function that it uses. `searchOperations`, `callOperation`, `resendRefusedWrite` and three more are no exports of the package root, so the obvious import failed.
- The README, the recipe and the marketplace text say that the Claude Code plugin starts an MCP server that you install first. They said that the plugin gives the server itself, so somebody who ran only `/plugin install` had a server that could not start.
- The `clockify-cli` skill gives the quota of a Free workspace, 30 requests an hour, at `rate_limited`. It stood at `rate_limited_retry_after`, a code that the recorded 429 of Clockify does not give, and without the number.
- The commands refuse a value that Clockify is known to refuse, such as a tag name of 101 characters or a time entry of more than 999 hours, before they send it, and say that it was not sent. They said that the write may have been applied.
- A table with thousands of rows appears in seconds. The time grew with the square of the rows, about half a minute for 20,000, and nothing was printed meanwhile.
- `apply` names each change whose content differs from what the journal has under its key, as after a correction in the source file, and says what to do: correct an applied record with an update under a new key. It said only "This journal key belongs to a different mutation.".
- `apply` prints no warning about SQLite on Node 22. It stood on stderr before the JSON error, so a script could not parse that. The README and the skill say that the error is the last line, after any warning.
- The example `daily-timesheet.sh` takes today from the computer's clock. It took the day in UTC, so an evening in America gave an empty timesheet.
- `reports summary`, `detailed` and `weekly` print the CSV header also for a period without time. The file had 0 bytes, and a program that reads the header stopped.
- A command other than `reports`, `shared-reports`, `audit-log`, `api`, `operations` and `batch` waits 30 s for an answer, and sends a read at most three times. When the server accepted the connection and never answered, `tags list` and `status` printed nothing for nine minutes.
- A write that was answered with a 2xx status but without a readable record, as a proxy or a login page answers, has `stage: "dispatched_unknown"`. The command said "The write succeeded." although nothing may have reached Clockify. The recovery of an uncertain and of an applied write is now the same: read the records back first.
- `reports weekly` with the date or the midnight seven days after `--from` as `--to` leaves out an entry that starts at that midnight. Clockify counts it, so its hours and money were in the total of both weeks ([`live-attendance-more.json`](../spec/evidence/recordings/live-attendance-more.json), rows 59 to 61).
- `clk115 help projects delete` prints the help of that command. It printed the help of `projects`, also for a word that does not exist. An unknown command after `help` is a usage error (exit 2).
- The help of `completion` writes the zsh script to a file in `fpath`. It said to append the script to `~/.zshrc`, where completion fails with `command not found: compdef` unless `compinit` ran before it.
- After a write that Clockify answered with a 4xx, the error gives the next step for that error after the advice to read the record back. For a name that exists it says to look for an archived holder of the name. A row of `batch` does the same. Both gave only the read-back.
- `scheduling create --publish` refuses the ID of a person who is not active before it creates anything. When the filter of a publication finds nobody, Clockify can publish the drafts of everybody.
- `webhooks recover` warns when Clockify has stopped the webhook, with the reason.
- `reports weekly` shows the hours of every day. Clockify gives 0 for a day whose time has no amount, so the days did not add up to the hours of the week. The command now adds up the days of the groups below ([`report-surface-summary-weekly.json`](../spec/evidence/recordings/report-surface-summary-weekly.json), rows 125 and 128).
- `stop` says what to do when Clockify refuses to stop a timer because its project was archived after the start: the timer still runs, and `clk115 stop --project <project>` sets another project and stops it. It printed only Clockify's sentence.
- `stop` with `--project`, `--task`, `--tag` or `--description` warns when Clockify took an archived tag off the timer. It does so for a member and a team manager, and answers 200.
- `timeoff submit --half-day-period FIRST_HALF` asks for half a day also without `--half-day`. It sent `isHalfDay: false`.
- `clk115 apply` names the change that stopped the plan and the reason, such as `Change "k1" was not applied (entry_approved).`, and says how to go on without it, also after a creation whose outcome stays uncertain. For a refused change it said only that it may have applied.
- The help of `webhooks recover` says that the deliveries of a recent outage, which Clockify still repeats, need `--status RETRYING`.
- The agent skills say what they left out or had wrong: how to read every page of a list, that a report in JSON is one document, that a resubmission works only for a pending approval request, and which other roles create a private shared report, decide time off or plan their own work. The SDK and MCP skills name the versions on npm.
- A name of a project, client, task or tag that is not found gets a "Did you mean" with the near names and their IDs.
- The README's install from a checkout works in a fresh clone: `make sdk-codegen` comes before the build. Without it, the build ended with TS2307 for `./src/core/index.js`.
- The README shows how to use the CLI without a Clockify account: `node examples/serve.mjs` serves the testkit's local Clockify.
- `clk115 operations list "add a tag to an entry"` gives `timeEntries.update` first, no longer `workspaces.addUser`. Many other plain requests to show, change or add something find the right operation too. The SDK changelog has the numbers.
- `clk115 stop --project` takes the rule that an entry leaves the task of its old project behind from the SDK. The result is the same.
- The MCP skill tells the agent to ask for an ID after `role_access_restricted` only when a name was looked up. The code also stands for a write that the role cannot make, and an ID does not help there.
- The help of `clk115 log` says that a plain number is minutes: `clk115 log 8 "note"` books 8 minutes, and `8h` is 8 hours.
- `clk115 operations list delete an invoice line` answers `invoiceItems.delete` first, no longer `invoices.delete`, and tested requests for other parts the same way. The SDK changelog names them.
- `invoices create` leaves out `status` and `amount` when Clockify's answer has none, which is so in every recording. It printed `"status": ""` and `"amount": 0`. Run `invoices list` to see them.
- The help of `reports summary`, `detailed` and `weekly` gives the units: durations in seconds, money in minor units.
- `tasks create --billable`, `tasks update --billable` and `--no-billable` warn when Clockify keeps another value. While the workspace setting `taskBillableEnabled` is off, a task follows its project, and Clockify answers 200 all the same. The warning is in `warnings` of the JSON answer and on stderr with every other output.
- The help of `expenses create` and `expenses update` and the README say what `--amount` means in a category with a unit price: the number of units. They called it money in every case, so 120 km at 0.45 could be entered as 54 and be recorded as 54 km.
- `timeoff submit` sends `halfDayPeriod` only when `--half-day-period` names a half. It sent `NOT_DEFINED` with every other request, a value that no recording shows Clockify accepting.
- `reports summary`, `detailed`, `weekly` and `attendance` count days, weeks and months in the time zone of your Clockify profile. Before, they counted them in UTC, but Clockify reads the bounds in your time zone: at 20:00 in Los Angeles `--period today` asked for tomorrow, and at 08:00 in Tokyo the default report left out the entries of the last hours. A timestamp with `Z` or an offset in `--from` or `--to` is now that instant, `this_week`, `last_week` and `next_week` start on your own week start, and each request names the time zone. When it cannot be read, the report runs in UTC and a warning says so. A script that relied on UTC days gets other bounds unless the profile is in UTC.
- `timeoff list` and `audit-log search` read a calendar date as a whole day in the time zone of your Clockify profile. Before, it was a day in UTC, so a list for one date could show the day off of the date before or after it. The command reads your profile once when a bound is a date. If it has no usable time zone, the dates are in UTC and a line on stderr says so. RFC3339 bounds are sent as before.
- `reports attendance` without dates, and with every period that runs until now, works: it ends with today. Before, Clockify refused it with 400, because an attendance report takes whole days only.
- The help of `api`, `batch` and `operations call` says what an update does with a field that the body leaves out: a finished time entry without `end` becomes a running timer, and a task without `assigneeIds` loses its assignees. The hint for a timer without a required custom field says to send the other fields too, because the update that it names clears them.
- The example in the help of `shared-reports create` sends whole times and a group. Clockify refuses the days that it had (`2026-07-01`) with 400.
- The `recovery` of `connection_error` and `clockify_upstream_error` says to repeat a read and to read a write back first. It said to retry with backoff, which could make a second record when Clockify had stored the first one and only the answer was lost. The `recovery` of `error` says what you can do: read the message, and report it with the request ID. The texts for a rate limit now say to read the record first before you repeat a timer start, a timer stop or an invoice line delete, because after the pause these three can act on another record.
- `operations list "start a timer"` gives `timeEntries.create` first. It gave `timeEntries.startTimer`, which starts no timer but replaces entries in bulk. Other plain requests lead to the right operation too, such as "update many entries", "request time off" and "remove a tag". A deletion comes first only when the words ask for one.
- `scheduling list` gives its pages in the order of the ID, so a walk with `--page` has each assignment once; without a sort, Clockify can repeat one and leave out another. The command that it proposes after an uncertain publication asks for the same order.
- `operations call` and `batch` send `null` in 291 request fields in which Clockify accepts it, such as `clientId` of a project update or `clients` and `tags` of a report. They refused it as a wrong input. The SDK changelog describes the fields.
- `api`, `operations call` and `batch` send a start or a stop of a timer, and the delete of an invoice line, once. Before, they sent such a write again after Clockify refused it for its rate limit. The repeat could end a timer that you started during the pause, or delete another line. Now the error says that nothing was applied and which record to read again; in `batch` the row is `rejected`, and with `--on-error continue` the other rows go on. A time entry with an `end` is no timer, so it is still sent again. `batch` sends the deletes of lines of one invoice one by one. After one that was not applied or has an unknown outcome, it rejects the later ones for that invoice (`conflict`) without a request, because their line numbers can name other lines. Before, a batch with `--on-error continue`, or with a `--concurrency` above 1, could delete another line.
- On Node 22.13 to 22.20 and on 23.0 to 24.6, `api` could show a refused write with an empty body and report its outcome as unknown. The SDK now keeps the body of such an answer. Node 22.21, 24.7 and later do not have the fault.
- `api --all` says that rows may be missing when a page before the last one holds fewer rows than asked for, and `--require-complete` fails. The note on a report without amounts says that its billable time of 0 proves nothing.
- An update that waits for the rate limit no longer undoes what a colleague changes during the pause (up to about 112 seconds).
  - `projects`, `clients`, `tasks`, `tags` and `shared-reports update`, the archive step of `projects`, `clients` and `tasks delete`, and the fields of `stop` read the record again and build the write again before each resend. When the new read fails, the reply says `dispatched_rejected`, because nothing was applied.
  - `stop` ends only the timer that it read first: when another one runs, or none, it stops nothing and says so.
  - `start` is sent again only when no timer runs, because a start ends the running timer: when one runs, it starts nothing and names the entry.
- `api GET /workspaces/{workspaceId}/entities/created --all` (also `updated` and `deleted`) starts at page 1 and prints every page. Clockify answers page 0 with the first page ([`live-entity-changes.json`](../spec/evidence/recordings/live-entity-changes.json), rows 19 to 30), so a walk from 0 repeated it, stopped after one page and warned that the endpoint ignores pagination.
- `api GET /workspaces/{workspaceId}/webhooks/{webhookId}/statuses --all` starts at page 1 and prints every page, for the same reason ([`live-webhooks.json`](../spec/evidence/recordings/live-webhooks.json), rows 47, 48, 58 and 59). It printed only the first page. `webhooks recover` also starts at page 1: it read the first page twice and stopped one page early.
- `timeoff balance-assignment create` refuses `--balance` 0 or less at once. Its help said "may be negative", but Clockify answers such an amount with 400 ([`live-balances.json`](../spec/evidence/recordings/live-balances.json), rows 112 and 113). To lower a balance, use `timeoff balance-assignment update --change`.
- The notice about a host that was not checked live no longer appears for `--region developer`. Most recorded answers come from that environment. For the other regions the notice names both hosts that were checked, `global` and `developer`.
- The `clockify-mcp` skill says that `clockify_time_off_balances_update` adds to the balance, and how to lower one. It said that the tool replaces the balance.
- `entries list` with an RFC3339 `--from` or `--to` lists the entries that start between those instants. Clockify reads the bounds as wall-clock time in the caller's time zone ([72 live lists](../spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json)), so outside UTC the window moved by the user's UTC offset. The command now asks for a window 14 hours wider on each side and keeps the entries that start in the given one. Each page holds `--limit` of these entries and only the last page is short, so a script that reads pages until a short one still gets them all. A page far into a long period takes more requests. A calendar date (`YYYY-MM-DD`) is unchanged: it is a day in your Clockify time zone.
- `changes apply` closes the plan journal also when the plan stops while the journal is still opening. A journal read after close fails with "The journal is closed."
- The `clockify-sdk` skill says how to list the entries of a period: `ws.entries.inPeriod`, or `entryListBounds` with `entryStartsIn`. It showed the entry list without this, and a plain `start` and `end` give the wrong hours to a user outside UTC.
- The clockify-sdk skill starts with the short calls: `ws.work.log` for time by name, `ws.plan` for an import, `ws.entries.inPeriod` for the entries of a period, and the twin for a test without a key. It named none of them, so an agent that started there wrote its own search for names and its own time zone code. The skill also says how to start a timer (`timeEntries.startTimer` starts none), and that an update without `end` makes a finished entry run again.
- A bad value of `--profile`, `--fields` or `--output` before `--json` gives its error as JSON, as every other order of the options does. It was text.
- Every command that reads one page says on stderr when the page is full, and how to read on: `projects`, `clients`, `tags`, `tasks`, `users`, `invoices`, `scheduling`, `timeoff` and `shared-reports list`, `audit-log search`, `reports attendance` and `shared-reports view`. They stopped at 25 or 50 rows with exit 0 and no word, so an attendance report for payroll had 50 of 278 days. `operations list` says how many matches it left out.
- The example `export-json.sh` writes every project, client and tag. Its three JSON files had 25 rows each.
- `audit-log search` prints `userId`, `content` and `previousContent`, which say what changed. It also reads the rows under `response`, as Clockify's API document has them; that answer looked like an empty log. No recording shows a successful answer yet.
- A name that only an archived project, client or tag has gives `project "Old Website" in workspace is archived` with its ID. It said that the record was not found in the workspace, the same as for a name that never existed.
- `timeoff list --start` without `--end` is a usage error that asks for `--end`. Clockify answers it with a 400 that did not help.
- `expenses update --user <id>` moves the expense when it belongs to another person. It reported success and kept the owner. The command reads the expense once before the write.
- The help of `users list --name` says that it filters by name. It promised the email address too, for which Clockify finds nobody. The help of `users update-profile` says that Clockify's API document allows a new name and image for limited users only.
- `auth use` warns, as `auth login` does, when `CLOCKIFY_API_KEY` or another variable wins over the new current profile. The next write went to the workspace of the variable.
- The error for a profile without a key for the given `--base-url` or `--region` says to leave the route out. It sent people to `auth login` again, which could not help. The help of `api` says that `--base-url` needs `CLOCKIFY_API_KEY`, and the refusal of a credential header no longer names `CLOCKIFY_ADDON_TOKEN`, which the CLI does not read.
- The help of `start` says that Clockify ends the timer that runs, and the help of `reports weekly --to` says that the date seven days after `--from` is not in the report.

## [0.3.0] — 2026-12-14

### Added

- `clk115 can` returns SDK capability evidence for the current workspace, with optional entity facts.
- `clk115 plan` emits a read-only SDK plan. `clk115 apply` takes a reviewed plan, a mutation budget and a private SQLite journal. It stops on a failed or uncertain write.

### Breaking changes

- This release requires SDK 0.14.x. Install the new peer version before upgrading.
- Names resolve through the SDK’s intent lookup. Ambiguous, incomplete and repeated results require clarification before a dependent write.

## [0.2.0] — 2026-12-11

### Added

- `clk115 stop --id <entryId>` stops the timer only if it is that entry. The `next` command of `clk115 start` uses it.
- `clk115 stop` takes `--project`, `--task`, `--tag` and `--description`, sets them on the running entry and stops it.
  A new project without a task removes the old project's task.
  A stop refused for a field the workspace requires names every missing field and prints the `clk115 stop` command
  that sets them.
- `clk115 reports summary|detailed|weekly` run once more without amounts when the role may not see them, with a
  warning that says so; the time totals are complete.

### Changed

- The README says that `reports summary|detailed|weekly` run once more without amounts, with a warning, when the role
  may not see them.
- Name lookups, follow-up selectors and the `api` write check drop redundant guards; their output is unchanged.
- Requires `@apet97/clockify115-sdk` `^0.3.0`, which ships the error classification these changes use:
  `entry_approved` for code 4005 and the write outcomes of the next entry.
- From the SDK's write outcomes: a write whose connection was never made (refused, a failed DNS lookup, a connect
  timeout or a refused certificate) fails with `stage: "dispatched_rejected"` and `replaySafe: true`, because nothing
  reached Clockify. A write whose timeout fires after Clockify answered 2xx fails with that `status`, such as 200, and
  `stage: "applied_render_failed"`: read the records back instead of repeating the command. See `classifyWriteOutcome`
  and `ClockifyApiTimeoutError.statusCode` in the SDK changelog.
- `clk115 skill install` copies each skill with the references that its `SKILL.md` links to, and asks for `--force` when
  any file of the skill differs.
- The `clockify-mcp` skill is a short entrypoint with the decisions agents most often get wrong, and one reference per
  task: setup, time entries, approvals, reports, invoices, time off and scheduling, and admin. It says that an omitted
  `date` or `week_start` means today in the account's time zone (UTC if unknown), as the server does. It gives
  `clockify_invoices_items_add` its units, `quantity` in units or hours and `unitPrice` in minor units (1 hour at 50.00
  is `quantity: 1, unitPrice: 5000`), and a test checks the example against `invoiceItemToWire` and the measured item.
  It says that `clockify_users_set_member_rate`, `clockify_projects_set_member_rate` and `clockify_tasks_set_rate` take
  major units, as their schemas do. It tells new time in an approved period, which is accepted (201) and then
  resubmitted, from an edit or delete of an approved entry, which is refused (403, code 4005, `entry_approved`). It
  gives both ends a weekly report takes: the next midnight, or day seven inclusive. The `clockify-cli` skill says which
  tasks cost fewer tokens on the command line. The `clockify-sdk` skill states the retry policy exactly, including that
  the client waits at most a minute for a rate limit.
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
  the step to withdraw the approval first, instead of `auth_or_permission` and a hint about the API key. Only
  Clockify's code 4005 gives `entry_approved`: the same words without that code, or with another code, stay
  `auth_or_permission`.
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
