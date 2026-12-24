# @apet97/clockify115-cli

The command line for [Clockify](https://clockify.me/), built on `@apet97/clockify115-sdk`. It needs Node.js `>=22.13.0`.
The binaries `clockify115` and `clk115` are the same program.

```sh
npm i -g @apet97/clockify115-cli
clk115 auth login                # or: export CLOCKIFY_API_KEY=... and CLOCKIFY_WORKSPACE_ID=...

clk115 status
clk115 projects list --limit 5
clk115 start "WIP refactor" -p "Acme Corp"
clk115 stop
```

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout, then `npm install` the `.tgz` files (with `-g` for the CLI or MCP server, together with the SDK file).

For client setup and Reports App support, see the [MCP host compatibility guide](../docs/mcp-host-compatibility.md).

## Without a Clockify account

`node examples/serve.mjs` in a [checkout](../examples/README.md#offline-workspace-examples) serves the testkit's local
Clockify and prints three `export` lines. Run them in a second shell, and `clk115` works against that workspace.

## Credentials

`clk115 auth login` reads the API key from stdin or a hidden prompt, checks it with Clockify and keeps it in the OS
keychain: the macOS keychain, or the Secret Service through `secret-tool` on Linux. Other platforms have no store, so
set `CLOCKIFY_API_KEY` there. No command reads a key from an argument or writes it to a file.

```sh
clk115 auth login                                   # the first profile becomes the current one
clk115 auth login --profile sandbox --workspace 64c777ddd3fcab07cfbb210c
clk115 auth use sandbox
clk115 auth status --json                           # which key is used, checked with Clockify
clk115 auth exec -- clockify115-mcp                 # run a program with the credential in its environment
```

- `CLOCKIFY_API_KEY` in the environment wins over the current profile.
- An explicit `--profile` wins over the whole environment: no `CLOCKIFY_*` key, workspace or route applies.
- `CLOCKIFY_API_KEY` together with `CLOCKIFY_PROFILE` is an error.
- A stored key belongs to one profile and one route. A route is the region and subdomain, or the scheme, host and port
  of `--base-url`. With another route the key is not found, so it is never sent there.
- A route without `--base-url` has up to three hosts, all of them Clockify's: the API, the reports and the audit log.
  Clockify serves the audit log for every region from one host.
- `auth login` takes the route from its flags or from the profile that it replaces, not from the environment or the top
  of the rc file. A new profile uses the global host unless you pass `--region`, `--subdomain` or `--base-url`.
- `auth exec` gives the program the route of the stored key, whatever the program's environment or rc file says.
- `auth exec` passes SIGTERM and SIGHUP on to the program. Ctrl-C in a terminal reaches the program directly. A SIGINT
  that only `clk115` receives is passed on only without a terminal.
- `auth logout` deletes the key from the keychain. The key stays valid in Clockify until you replace it there.
- Any program that runs as you can ask the keychain for the key. Compared with a shell profile, the key is encrypted at
  rest and is in no file, argument or host configuration.

## Configuration

A higher item in this list wins:

1. **Flags:** `--workspace`, `--base-url`, `--region`, `--subdomain`, `--profile`. No flag takes a credential.
   A flag with an empty value, as from an unset shell variable, is a usage error. So is every other option with an
   empty value, except `--note`, `--notes`, `--description`, `--address` and the `--visible-to-…` lists.
2. **Environment variables:** `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID`, `CLOCKIFY_PROFILE`, `CLOCKIFY_BASE_URL`,
   `CLOCKIFY_REGION`, `CLOCKIFY_SUBDOMAIN`.
   Behind a proxy, also set `NODE_USE_ENV_PROXY=1` beside `HTTPS_PROXY`: Node.js 22.21 or later in version 22, or 24 or
   later, then uses the proxy.
3. **Rc file:** `clockifyrc.json`, then `.clockifyrc.json`, in `$CLOCKIFY_HOME` when it is set, otherwise in your home
   directory.

`--region` is `global`, `eu`, `us`, `uk`, `au` or `developer`. `--subdomain` selects a workspace subdomain and needs
`--region` `eu`, `us`, `uk` or `au`. Neither goes with `--base-url` or `CLOCKIFY_BASE_URL`. Each region follows the base
URLs in Clockify's [API docs](https://docs.clockify.me/#section/API-URLs). `global` and `developer` are checked live. For any
other region the CLI prints a notice on stderr.

Do not set `baseUrl` for normal Clockify use. It is for tests against a mock or a gateway on this machine, for example
[without a Clockify account](#without-a-clockify-account). The CLI accepts only a Clockify host or a loopback host there.

```json
{
    "workspaceId": "65b382b6…",
    "region": "eu",
    "subdomain": "acme",
    "profile": "sandbox",
    "profiles": { "sandbox": { "workspaceId": "64c777dd…" } }
}
```

- `auth login`, `auth use` and `auth logout` maintain `profile` and `profiles`.
- A selected profile uses its own workspace and route, not the ones beside it in the file.
- A route in the rc file or in a profile is used as a whole. When a flag or a variable names a base URL or a region, the
  file's `baseUrl`, `region` and `subdomain` do not apply.
- A subdomain alone (`--subdomain`, `CLOCKIFY_SUBDOMAIN`) refines the route. Flags and variables combine: `--region us`
  with `CLOCKIFY_SUBDOMAIN=acme` is `acme` in the US.
- For each unknown key, the CLI writes a warning with the nearest known key to stderr and ignores the key.
- The CLI refuses an rc file that contains `apiKey` or another secret. Remove it and set `CLOCKIFY_API_KEY`.

## Output modes

| Option | Effect |
|---|---|
| (default) | Tables. `plan` prints complete JSON instead. |
| `--output <mode>` | `table`, `json`, `ndjson` or `csv`. `--json` is `--output json`. |
| `--fields <a,b.c>` | Print only these fields, in this order. Dots reach nested fields. |
| `--compact` | JSON on one line. Implies `--output json`. |
| `--select <path>` | Print one dot path (`data.id`, `0.name`) as JSON or NDJSON. Implies `--output json`. |
| `--no-color` | No ANSI codes. |

- A `--fields` name that no record has prints as null (empty in a table or CSV), with a warning. An unknown `--select`
  path acts the same way. When the fields do not depend on Clockify's answer (`batch`, `operations`, `webhooks listen`,
  `doctor` and others), an unknown name is a usage error before anything is sent.
- `ndjson` writes one JSON value per array item and per line. A result that is not an array is one line.
- `csv` follows RFC 4180. Text that a spreadsheet would run as a formula gets a leading `'`: it starts with `=`, `+`,
  `-`, `@`, the full-width form of one of them, a tab or a line break. A line break in a cell is a line feed. An empty
  cell that is alone on its line is `""`.
- `clk115 reports` prints a table or CSV with one row for each entry or group, and a table has the total below it. The
  columns are names, `hours` as a number with up to four decimals and one amount for each currency, such as `amount USD`
  with `150.50`.
  With several `--groups`, each has a column and a row is one group of the last level. A project has its client in the
  column before it. `reports weekly` has the hours of
  each day. `reports attendance` prints Clockify's rows, with durations in seconds. Other commands print Clockify's answer, one line per record.
- With `--output json` or `ndjson`, a report is Clockify's answer as it is: a duration is in seconds and money is in minor
  units, so 5 hours is `18000` and 500.00 is `50000`. `reports detailed` has the duration inside `timeInterval`.
  For one line per row, add `--select timeentries`, or `--select groupOne` for `reports summary`.
- A list command, `reports detailed`, `reports attendance` and `shared-reports view` read one page. When it is full, a
  line on stderr says so and names the next `--page`. `clk115 api GET <path> --all` reads every page.
- Color is off when a stream is not a terminal, when `NO_COLOR` is set or `TERM` is `dumb`. `FORCE_COLOR` turns it on.
- When the output cannot be written, the command exits 1 with `fatal: the output could not be written`. When the reader
  closes the pipe (`| head -1`), the command ends quietly. `batch` and `webhooks listen` stop and exit 1.

### Results and errors

A single-record write in `json` or `ndjson` prints a receipt: `ok`, `action`, `entity`, `ids`, `changed`, `warnings` and
`next`. Top-level fields such as `id` are also there, for simple scripts. A read prints the object or array, with no `ok`.

In `json` and `ndjson`, an error goes to stderr as `{"ok": false, "error": "...", "code": "...", "recovery": "...",
"retryable": true|false}`. It is the last line: a warning, such as `WARN ...`, can stand before it.
Its fields:

- An API failure adds `status` (HTTP) and, when Clockify sent one, `serverCode` (its numeric body code, such as `403`
  with `4030`). Usage errors and local errors have neither.
- A failed write adds `stage` and `replaySafe`. After an ambiguous or applied write, read the record back first.
- `api`, `operations call` and `batch` send a start or a stop of a timer, and the delete of an invoice line, once. Such a
  write does not name the record that it changes, and after a pause that can be another one. When Clockify refuses it for
  its rate limit, nothing was applied: read the record that `recovery` names, then repeat the call.
- A failed read before a write can be retried when `retryable` is true.
- A raw response that cannot be printed exits 1 with its HTTP status.

`reports`, `shared-reports`, `audit-log`, `api`, `operations` and `batch` wait up to 180 s for the answer to a read. Every
other request waits 30 s. The CLI sends a read at most three times, then it says `Request timed out`.

On a terminal, the delete of an active project, client or task asks first, with the name. Every answer but `y` or `yes`
changes nothing and exits 1. With `--yes`, `--json` or `--output ndjson`, or when standard input or standard error is not
a terminal, it does not ask and deletes at once, as every other delete does. A script that you start on a terminal is
asked: pass `--yes` there.

The delete of a project, client or task first archives it or marks it done. If the delete then fails, the command exits
1. The error has `completedStage` (`archived` or `marked_done`) and a `next` command that shows the record. For clients
and projects, `archiveAction` is `archived_by_call` or `already_archived`. Your concurrent edits stay.

`status` reports `timerState`. It is `idle` only when Clockify returned a list with no running entry of yours. With
`unavailable`, `timerStateReason` is `user_id_missing`, `response_unrecognized` or `workspace_not_set`.

### Scheduling with `--publish`

`--publish` publishes all drafts of the selected user in the start/end window. The receipt names that window in
`publishScope`.

- If the create answer names no assignment, the command exits 1 and publishes nothing. The write can have applied:
  `replaySafe` is `false`, and the error gives the command that lists the window.
- If the publish answer is lost, the CLI reads the assignment back. A verified publication exits 0.
- A refused publish or a verified draft exits 1, with the assignment ID and the publish request.
- If the read cannot verify publication, the receipt has `published: "unknown"` and a command to run before you retry.

### Expense lists

`expenses list` has the expenses of the key's owner, or of the person in `--user`. Clockify has no list of everybody's
expenses. The command prints a JSON array, NDJSON lines or a table. When `--limit` is reached, you have the first matching
rows. When `--max-pages` is reached first, matching expenses can stay unread. In both cases the command warns on stderr
and exits 0, or exits 1 with `--require-complete`. To continue, keep the filters and the page size and add the printed
`--page N --offset M --max-pages K`. At the last supported page the warning says that there is no next cursor.

`--with-meta` adds the scan data: JSON is `{"items":[…],"meta":{…}}`, and NDJSON ends with one `{"meta":{…}}` line,
also for zero rows. `--select` then applies to the NDJSON rows. A complete scan has `meta.hasMore: false`. Otherwise
`nextPage`, `nextOffset` (default 0) and `nextMaxPages` are the values to continue with.

### Dates in reports

- `reports` counts days, weeks and months in the time zone of your Clockify profile, and a week starts on your own week
  start. One extra request reads both before the report.
- In `--from` and `--to`, a timestamp with `Z` or an offset is that instant. Without one it is the time in your time zone.
- When your time zone cannot be read, the report runs in UTC and a warning on stderr says so.
- `reports attendance` covers whole days, so a period that runs until now ends with today.

### Money units

- `expenses create --amount` and `expenses update --amount` take major currency units: `42.50` is 42.50. In a category
  with a unit price, amount is the number of units and Clockify computes the total. An amount above 9007199254740991
  exits 2, because the number that is sent could differ from yours.
- `expenses list` gives `totalMinor` in minor units (42.50 is `4250` for two decimals) with `amountSource: "total"`.
  Without a total it gives `totalMinor: null`, `amountSource: "unavailable"` and an em dash in the table. The JSON
  `amount` then is the per-unit amount, the quantity or zero.
- The tables and the CSV of `expenses list` and `invoices list` show `amount` in major units: `42.50`. JSON and NDJSON
  keep Clockify's minor units, and so does the column `totalMinor` of the CSV. Without a total, `amount` in the CSV is empty.
- `amount` from `invoices list` is also in minor units in JSON. `invoices create` gives no `status` and no `amount`, because
  Clockify's answer to a new invoice has none; run `invoices list` to see them. `invoices list` adds `totalMinor` and
  `amountSource` by the same rules, and its JSON `amount` stays `0` without a total.
- When the role cannot see amounts, `reports summary`, `detailed` and `weekly` run again without them and warn. The time
  totals cover the entries that the user can see.
- Use the `currency` value when there is one, otherwise the currency of the workspace or record.
- `api` returns Clockify's answer with no unit conversion.

## Commands

<!-- BEGIN generated:cli-commands -->
| Command | What it does |
|---|---|
| `clk115 status` | Print workspace, current user, and running timer. |
| `clk115 doctor` | Check local CLI configuration without contacting Clockify. |
| `clk115 auth login` | Check an API key with Clockify, then keep it in the OS keychain under a profile. The key is read from stdin or a hidden prompt. |
| `clk115 auth status` | Show which credential is used, and check it with Clockify. |
| `clk115 auth list` | List the profiles and whether each has a key in the keychain. |
| `clk115 auth use <profile>` | Make a profile the current one. |
| `clk115 auth logout` | Delete a profile and its key from the keychain. |
| `clk115 auth exec -- <command…>` | Run a program with the selected credential in its environment. |
| `clk115 operations list [words…] [--effect effect] [--tag tag] [--limit N] [--all]` | Search the catalog of every public API operation. Needs no credentials. |
| `clk115 operations show <operation>` | Print the method, path, effect and input schema of an operation. Needs no credentials. |
| `clk115 operations call <operation> [-p key=value…] [-q key=value…] [--body json] [--file path] [--output-file path] [--dry-run]` | Call any operation. The input is checked against its schema before anything is sent. |
| `clk115 batch [@file\|-] [--on-error stop\|continue] [--concurrency N] [--max-requests N] [--dry-run]` | Run many operations from NDJSON rows. Every row is checked before the first request. |
| `clk115 can <action> [--entity JSON\|@file\|-]` | Check one SDK action for the current workspace and caller, with evidence. |
| `clk115 plan <@file\|->` | Preview workspace changes and emit a complete SDK plan as JSON by default. |
| `clk115 apply <@file\|-> --budget N --journal path` | Apply a reviewed SDK plan in order, resuming from a private journal. |
| `clk115 commands` | List every command with its arguments, options and risk, for scripts and agents. |
| `clk115 skill list` | List the agent skills that come with this command line. |
| `clk115 skill show <name>` | Print an agent skill. |
| `clk115 skill install [names…] [--dir path] [--personal] [--force]` | Copy agent skills into a directory an agent reads. |
| `clk115 start [description] [-p project] [-t task] [--tag tag…] [--billable \| --no-billable]` | Start a timer, which ends the one that runs. Resolves project, task, and tag names to IDs. Without a flag it is billable when its project is, and its task if it has one. |
| `clk115 stop [--id entryId] [-p project] [-t task] [--tag tag…] [-d description]` | Stop the running timer for the current user. `--id` stops it only if it is that entry; the other options set fields the workspace requires before the stop. |
| `clk115 log <duration> <description> [-p project] [-t task] [--tag tag…] [--billable \| --no-billable] [--end time]` | Log a finished entry. Resolves project, task, and tag names to IDs. Without a flag it is billable when its project is, and its task if it has one. Duration accepts `1h30m`, `90m`, or `PT1H30M`. A plain number is minutes: `8` is 8 minutes, `8h` is 8 hours. `--end` is `HH:mm` today or `YYYY-MM-DDTHH:mm` in your Clockify time zone, or an instant with `Z` or an offset. |
| `clk115 entries list [--limit N] [--page N] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--description text] [--time-view-mode mode]` | List time entries for the current user. The table has names and the time in your Clockify time zone; JSON, NDJSON and CSV have IDs and UTC. For other people use `clk115 reports detailed`. |
| `clk115 entries get-many --ids id1,id2 [--hydrated]` | Look up several time entries by ID. Hydrated rows include project, task and tag detail. |
| `clk115 entries update <id> [-d description] [-p project] [-t task] [--tag tag…] [--billable \| --no-billable] [--start time] [--end time]` | Change fields of an entry; the others stay. `--tag` replaces the tags. Another project takes the old task off, unless `--task` names a new one. Times are read as `log --end` reads them, but need a date. |
| `clk115 entries delete <id>` | Delete a time entry. |
| `clk115 projects list [--limit N] [--page N] [--name text] [--archived] [--client name\|id]` | List projects. |
| `clk115 projects create <name> [--client name\|id] [--color hex] [--billable]` | Create a project. |
| `clk115 projects get <id>` | Get one project by ID. |
| `clk115 projects update <id> [--name text] [--client name\|id] [--color hex] [--note text] [--billable \| --no-billable] [--archived\|--no-archived]` | Update a project. |
| `clk115 projects delete <id> [--yes]` | Delete a project (archives first; an active project cannot be deleted). On a terminal it asks before it deletes an active one; `--yes` does not ask. |
| `clk115 clients list [--limit N] [--page N] [--name text] [--archived]` | List clients. |
| `clk115 clients create <name> [--note text]` | Create a client. |
| `clk115 clients get <id>` | Get one client by ID. |
| `clk115 clients update <id> [--name text] [--note text] [--address text] [--archived\|--no-archived]` | Update a client. |
| `clk115 clients delete <id> [--yes]` | Delete a client (archives first; an active client cannot be deleted). On a terminal it asks before it deletes an active one; `--yes` does not ask. |
| `clk115 tasks list <project> [--limit N] [--page N] [--name text]` | List tasks for a project. |
| `clk115 tasks create <project> <name> [--billable] [--estimate iso] [--assignee name\|id…]` | Create a task under a project. |
| `clk115 tasks get <project> <id>` | Get one task by its project and task ID. |
| `clk115 tasks update <project> <id> [--name text] [--status ACTIVE\|DONE] [--estimate iso] [--billable \| --no-billable] [--assignee name\|id…]` | Update a task. |
| `clk115 tasks delete <project> <id> [--yes]` | Delete a task (marks DONE first; an active task cannot be deleted). On a terminal it asks before it deletes an active one; `--yes` does not ask. |
| `clk115 tags list [--limit N] [--page N] [--name text] [--archived]` | List tags. |
| `clk115 tags create <name>` | Create a tag. |
| `clk115 tags get <id>` | Get one tag by ID. |
| `clk115 tags update <id> [--name text] [--archived\|--no-archived]` | Update a tag. |
| `clk115 tags delete <id>` | Delete a tag. |
| `clk115 webhooks list [--type type]` | List outbound webhooks. |
| `clk115 webhooks create --name X --url U --event E [--trigger-source-type T --trigger-source ids]` | Create a webhook subscription. |
| `clk115 webhooks delete <id>` | Delete a webhook subscription. |
| `clk115 webhooks events` | List the event names a webhook can subscribe to. |
| `clk115 webhooks listen --webhook id\|--secret-stdin [--port N] [--forward url] [--max N]` | Receive deliveries on a loopback port, verify each one and print it as a JSON line. |
| `clk115 webhooks trigger <event> --data json --webhook id\|--secret-stdin [--url url]` | Send a signed delivery to a handler on this machine. |
| `clk115 webhooks recover <id> [--status FAILED\|RETRYING] [--forward url] [--limit N]` | List the deliveries of a webhook that Clockify could not complete, and optionally hand them to a local handler. |
| `clk115 invoices list [--limit N] [--page N]` | List invoices in the workspace. |
| `clk115 invoices create --client name\|id --number N --currency USD --issued YYYY-MM-DD --due YYYY-MM-DD [--time-view-mode mode]` | Create an invoice draft. |
| `clk115 expenses list [--limit N] [--page-size N] [--max-pages N] [--page N] [--offset N] [--with-meta] [--require-complete] [--user name\|id] [--start date] [--end date]` | List your own expenses, or those of one person with `--user`; date bounds are applied client-side across bounded pages. |
| `clk115 expenses get <id>` | Get one expense by ID. |
| `clk115 expenses create --amount N --category name\|id --date YYYY-MM-DD [--user name\|id] [--project name\|id] [--task name\|id] [--notes text] [--billable \| --no-billable]` | Create an expense (scalar body; --user defaults to the API-key owner). Without a flag it is billable when its project is, and its task if it has one. |
| `clk115 expenses update <id> --amount N --category name\|id --date YYYY-MM-DD --user name\|id [--project name\|id] [--task name\|id] [--notes text] [--billable \| --no-billable]` | Update an expense (full replace of amount, category, date). |
| `clk115 expenses delete <id>` | Delete an expense. |
| `clk115 timeoff list [--page N] [--limit N] [[--start date] --end date] [--status APPROVED,PENDING,…] [--user names\|ids]` | List time-off requests of every status, or of the ones in `--status`. `--start` needs `--end`. |
| `clk115 timeoff submit --policy name\|id --start date (--end date \| --days N) [--note text] [--half-day] [--half-day-period FIRST_HALF\|SECOND_HALF]` | Submit a time-off request against a policy. Provide --end (HOURS-unit policies) or --days (DAYS-unit policies). |
| `clk115 timeoff balance-assignment list --user name\|id --policy name\|id` | List a user's balance assignments for one policy. |
| `clk115 timeoff balance-assignment create --policy name\|id --user names\|ids --balance amount [--note text] [--start YYYY-MM-DD] [--end YYYY-MM-DD]` | Add balance for one or more users on a policy. The API adds to an existing assignment and creates one when absent. |
| `clk115 timeoff balance-assignment update --id id --user name\|id --policy name\|id --change amount [--note text] [--start YYYY-MM-DD] [--end YYYY-MM-DD]` | Apply a balance delta to one assignment. The change adds to the current balance. |
| `clk115 timeoff balance-assignment delete --id id --user name\|id --policy name\|id --note text` | Delete a balance assignment. The API requires a note. |
| `clk115 scheduling list --from date --to date [--limit N] [--page N] [--name text]` | List scheduling assignments. |
| `clk115 scheduling create --user name\|id --project name\|id --start date --end date --hours-per-day N [--task name\|id --note text --billable --include-non-working-days --publish]` | Create a scheduling assignment. Drafts by default; pass `--publish` to publish. |
| `clk115 audit-log search --start RFC3339 --end RFC3339 --actions A,B,… [--authors ids --authors-mode CONTAINS\|DOES_NOT_CONTAIN --page N --limit N]` | Search the workspace audit log. Window must be ≤ 31 days. |
| `clk115 reports summary [--period p] [--from date] [--to date] [--groups PROJECT,TASK] [--billable] [--project name\|id…] [--client name\|id…] [--time-view-mode mode]` | Summary report totals over a date range, grouped per --groups. Read-only. |
| `clk115 reports detailed [--period p] [--from date] [--to date] [--page N] [--page-size N] [--time-view-mode mode]` | Detailed report listing individual time entries over a date range. Read-only. |
| `clk115 reports weekly [--period p] [--from date] [--to date] [--group USER\|PROJECT] [--subgroup TIME] [--time-view-mode mode]` | Weekly report over exactly one seven-calendar-day window. Read-only. |
| `clk115 reports attendance [--period p] [--from date] [--to date] [--page N] [--page-size N] [--time-view-mode mode]` | Attendance report of clock-in/out activity over a date range. Read-only. |
| `clk115 shared-reports list [--limit N] [--page N]` | List the workspace's shared (public-link) reports. Read-only. |
| `clk115 shared-reports view <id> [--export-type JSON_V1\|JSON\|CSV] [--page N] [--page-size N] [--time-view-mode mode]` | View a shared report's text-safe rendered data by ID (not workspace-scoped). XLSX/PDF are rejected before the request until output-file streaming exists. Read-only. |
| `clk115 shared-reports create --name X --type T --filter json [--public\|--no-public]` | Create a shared (public-link) report. |
| `clk115 shared-reports update <id> [--name X] [--public\|--no-public] [--fixed-date\|--no-fixed-date] [--visible-to-users ids] [--visible-to-user-groups ids] [--type T] [--filter json]` | Change the name of a shared report, its visibility, its locked dates or who sees it. The rest stays. Another type or filter than the stored one is refused, because Clockify cannot change them. |
| `clk115 shared-reports delete <id>` | Delete a shared report. |
| `clk115 users me` | Show the current authenticated user (the API-key owner). Read-only. |
| `clk115 users list [--limit N] [--page N] [--name text] [--email text]` | List members of the workspace. Read-only. |
| `clk115 users invite <email> [--no-send-email]` | Invite (add) a user to the workspace by email. |
| `clk115 users update-profile <userId> [--name text] [--image-url url] [--remove-image] [--week-start day] [--work-capacity iso] [--working-days days…]` | Update one user's member profile. |
| `clk115 api <method> <path> [-q key=value…] [-H key=value…] [--body json\|@file\|-] [--all] [--page-size N] [--max-pages N] [--require-complete] [--include-headers]` | Call a Clockify API path directly through the SDK client. Fills {workspaceId} from --workspace or CLOCKIFY_WORKSPACE_ID. |
| `clk115 approvals list [--status PENDING\|APPROVED\|WITHDRAWN_APPROVAL] [--limit N] [--page N]` | List the approval requests that you can decide on, for time and for expenses. The default is the pending ones. |
| `clk115 approvals submit-with-type --type TIMESHEET\|EXPENSE --period-start date [--period WEEKLY\|SEMI_MONTHLY\|MONTHLY]` | Submit the current user's approval request with an explicit type. |
| `clk115 approvals submit-for-user-with-type --user name\|id --type TIMESHEET\|EXPENSE\|TIMESHEET_AND_EXPENSE --period-start date [--period WEEKLY\|SEMI_MONTHLY\|MONTHLY]` | Submit another user's approval request with an explicit type. |
| `clk115 completion [zsh\|bash\|fish]` | Print a shell completion script for zsh, bash, or fish. |
| `clk115 help [command...]` | Print the help of a command, as in `clk115 help projects delete`. |
| `clk115 --version` | Print CLI version. |
<!-- END generated:cli-commands -->

## Examples

```sh
# Start a timer with project and task by name
clk115 start "fix flaky test" -p "ACME Backend" -t "QA" --tag urgent

# Log 90 minutes that end now
clk115 log 1h30m "RFC review"

# Log 30 minutes that end at a given time, and print the new ID
clk115 --json log 30m "Daily standup" --end 2026-05-25T17:00:00Z | jq .id

# The 50 newest entries with a description filter
clk115 entries list --limit 50 --description deploy
```

The scripts in [`examples/`](./examples) need `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID`: `status.sh`,
`list-projects.sh`, `log-time.sh [project]`, `daily-timesheet.sh [day]` and `export-json.sh [directory]`.
`export-json.sh` never leaves a partial export under its final name. `mock-run.sh` needs no key: first run
`make mock-clockify` in the repository.

## Every operation

When no command fits, search the catalog of all public API operations, read the schema and call the operation. `list`
and `show` need no credentials. `call` checks its input before it sends anything.

```sh
clk115 operations list archive a project
clk115 operations show projects.update --json
clk115 operations call tags.list -q archived=false --output csv --fields id,name
clk115 operations call tags.create --body '{"name":"focus"}' --dry-run
clk115 operations call invoices.export -p invoiceId=64c777ddd3fcab07cfbb210c -q userLocale=en-US --output-file invoice.pdf
```

- A file answer goes to `--output-file`, which must not exist yet, or to a redirected stdout, byte for byte.
- `operations call` and `batch` remove a webhook's signing token. They show nothing of an answer that is not JSON and
  can hold a token.
- `clk115 commands --json` describes every command: options, defaults and risk. The risk is `read`, `local` (changes
  only this machine), `write` or `destructive`.

## Check a permission

Give `can` an SDK operation name. It reads the signed-in user, the workspace and the visible role assignments. It never
calls the operation. Put only known facts in `--entity`, as JSON, `@file` or `-` for stdin.

```sh
clk115 can projects.create --entity '{"visibility":"private"}' --json
clk115 can timeEntries.createForUser --entity '{"subject":"other"}'
clk115 can auditLogReport.search
```

The command exits 0 for each answer. Read `status`: `supported`, `restricted` or `unknown`. `evidence` says whether this
is an observation, an inference, a documented exclusion or missing evidence. `--json` adds the sources, the plan
normalization, the matched and ignored settings and `match.blockedSettings`. Hidden or mixed roles can leave the answer
unknown. A documented plan exclusion still applies. See [capability evidence and limits](../docs/capabilities.md).

## Review and apply changes

Write a JSON array of [SDK workspace changes](../docs/plan.md) with a stable, unique `key` for each change. Keep it, for
example as `changes.json`, in a private directory.

```json
[
  { "key": "launch-42", "action": "projects.create", "body": { "name": "Launch" } },
  { "key": "review-42", "action": "tags.create", "body": { "name": "Needs review" } }
]
```

```sh
umask 077
clk115 plan @changes.json > plan.json
cat plan.json
# After reviewing both changes and choosing a budget of two
clk115 apply @plan.json --budget 2 --journal changes.sqlite --json
```

Both commands also take `-` for stdin. `plan` only reads. It supports `.create`, `.update` and `.delete` for
`timeEntries`, `projects`, `clients`, `tags` and `tasks`:

- A create takes `body`. A task create also takes `path.projectId`.
- An update takes `path` and `patch`. A delete takes `path`. Put IDs in `path`.
- A time entry create needs start and end timestamps with offsets.
- Rate amounts use the SDK's minor currency units.
- A delete archives nothing first.

`--output table` gives a summary. To apply later, save the complete JSON without projections. It holds original records
and requests: keep it private and accept plans only from a trusted source. The digest detects edits but cannot
authenticate the author. Before you apply, review each item's `capability`, `restriction` and `request`. `apply` can try
an unknown capability, and SDK safeguards such as locks and required fields can still stop it.

`apply` checks the workspace, caller, settings and open records again before it writes. `--budget` must cover every
change of the plan, the completed ones too. Reads and unchanged items cost nothing. A wrong scope, a small budget or a
known restriction stops the run before the first write. The result has `complete`, `applied`, `skipped`, `unchanged` and
`results`. The CLI stops at the first failed or uncertain write and exits 1: progress is on stdout, recovery on stderr.

- To resume, use the same plan, budget and journal. `apply` skips committed changes and can try a `failed` write again.
- After `reconcile`, or a pending reservation after a crash, make sure that no other writer is active. Compare the
  request with Clockify, then follow [SDK recovery](../docs/plan.md#recovery) with the
  [SQLite journal adapter](../examples/plan-journal.mjs) and the `journalKey` and `record` of the result. Leave the record
  unresolved if the outcome stays uncertain. A new journal can write twice.
- Keep the journal in a private directory. It holds fingerprints, revisions, states and record IDs. On POSIX, a new file
  has mode `0600` and must stay private to its owner, and the CLI refuses a linked file. On Windows, use a directory that
  only your account can open.

## Batches

`batch` runs one operation per NDJSON row. It checks every row first, so one bad row means that nothing is sent (exit 2).

```sh
echo '{"operation":"tags.create","body":{"name":"focus"},"id":"row-1"}' | clk115 batch --dry-run
clk115 batch @rows.ndjson --on-error continue > results.ndjson
```

Each row gets one result line with `index`, `id`, `operation`, `outcome` and `data` or `error`:

| Outcome | Meaning |
|---|---|
| `ok` | Clockify answered with success. |
| `rejected` | Nothing changed. The write was never sent (for example, the connection was refused, or an earlier delete of a line of the same invoice was not applied or is `unknown`), or Clockify refused each send for its rate limit. |
| `unknown` | The write can have applied. Read the record back before you send the row again. |
| `failed` | A read failed. |
| `skipped` | The row was not sent. |

- `--concurrency` sets the requests in flight: default 1, maximum 8. `--max-requests` (1000) guards against a wrong file.
- A read answered with 429 waits at most three times, at most one minute each.
- A write is sent again only after Clockify's own rate-limit refusal (a 429 with the `message` "Too many requests!" or
  "Too many requests"), which comes before the write applies. It waits as long as asked, or 1 s doubling to 10 s, at
  most 10 times. Then it is `rejected`. A write that does not name the record that it changes, such as the stop of a
  timer, is `rejected` at the first refusal, and with `--on-error continue` the other rows go on.
- A write answered with another 429, or with another 4xx, is `unknown`. It is never sent again and the batch stops.
- A longer rate limit or an uncertain write stops the batch, also with `--on-error continue`.
- Use `--on-error continue` only for rows that do not depend on each other. Deletes of lines of one invoice do, because
  each delete renumbers the lines after it. So `batch` sends them one by one, also with a higher `--concurrency`. After
  one that is `rejected` or `unknown`, the later ones for that invoice are `rejected` without a request. Read the invoice
  and send them again with the numbers that the lines have now.
- One interrupt (Ctrl-C, SIGTERM or a closed terminal) lets the requests in flight finish. A second one gives them up,
  and a write that was given up is `unknown`.
- When the output cannot be written, the batch stops and every result goes to stderr. The same happens when nobody reads
  the output within one second after the second interrupt. Every row is reported each way.

## Webhooks on this machine

- `webhooks listen` verifies deliveries on a loopback port, prints each one as a JSON line and can `--forward` the bytes
  to a local handler. Clockify delivers only to public `https://` URLs, so put your own tunnel in front.
- A delivery that cannot be printed or forwarded gets a 500, so Clockify sends it again. `--max` counts printed
  deliveries. An interrupt finishes the deliveries that arrived in full and drops the others.
- `webhooks trigger` sends a signed delivery to a local handler. `webhooks recover` reads what Clockify could not deliver
  in the last 7 days. It lists `FAILED` deliveries. After a recent outage, use `--status RETRYING`: Clockify still repeats them.
- The signing secret comes from Clockify (`--webhook`) or from stdin (`--secret-stdin`). Deliveries go only to loopback
  addresses.

## Agent skills

`clk115 skill install` copies the skills of this version, with the references that each `SKILL.md` links to, into
`.claude/skills`. `--personal` uses your home directory, `--dir` another directory, and `--force` replaces a changed
skill. The command refuses a skill directory, `references` directory or file that is a symbolic link. The directories
above can be links.

For Claude Code, one plugin has the skills and the connection to the MCP server, not the server itself. First install
`@apet97/clockify115-cli` and `@apet97/clockify115-mcp` and run `clk115 auth login`, as in
[Connect an agent](../docs/recipes.md#connect-an-agent). Then, in Claude Code:
`/plugin install clockify115 --marketplace apet97/clockify-ts-sdk`.

## The raw API

```sh
clk115 api GET '/workspaces/{workspaceId}/tags' --query page-size=20 --output json
clk115 api GET '/workspaces/{workspaceId}/projects' --all --page-size 50 --output ndjson
clk115 api POST '/workspaces/{workspaceId}/tags' --body '{"name":"billable"}' --include-headers
```

- `--workspace` or `CLOCKIFY_WORKSPACE_ID` fills `{workspaceId}`. `--body` also takes `@file` or `-` for stdin.
- `--all` reads pages until a short or empty page: `--page-size` 50 and `--max-pages` 20 by default. When it stops at
  `--max-pages`, a `WARN` line on stderr says that the result is incomplete, and stdout is the same. With
  `--require-complete`, the rows are printed and the command exits 1.
- A page that repeats the previous one stops `--all`, and a warning says that the endpoint ignores pagination.
- Errors use the same codes as the other commands. If the body of a failed response cannot be read, the HTTP status
  stays, and `--include-headers` prints `data: null` with the reason in `bodyError`.

### Binary responses

For a binary export, redirect stdout or pipe it. The CLI writes the bytes unchanged. A terminal, JSON or NDJSON,
`--include-headers` and `--all` cannot carry them. An `Accept` header with only binary types then fails before any request is sent (exit 2).
Without that header, the CLI learns the type from the response and fails after the request was sent (exit 1), so a write
can have applied.

## Shell completion

`clk115 completion <shell>` prints a script for `bash`, `zsh` or `fish` and contacts nothing. Both binaries accept it.

```sh
# bash (Linux)
mkdir -p ~/.local/share/bash-completion/completions
clk115 completion bash > ~/.local/share/bash-completion/completions/clk115

# zsh — add ~/.zfunc to fpath before running compinit in .zshrc
mkdir -p ~/.zfunc
clk115 completion zsh > ~/.zfunc/_clk115

# fish
mkdir -p ~/.config/fish/completions
clk115 completion fish > ~/.config/fish/completions/clk115.fish
```

For the current shell only: `source <(clk115 completion bash)`. With `--json` or `--output ndjson`, the script is one
JSON string.

## Exit codes

| Code | Meaning |
|---|---|
| `0` | Success, also `--help` and `--version`. |
| `1` | Runtime or API failure: missing credentials, HTTP errors, network failures. |
| `2` | Usage or input error: unknown flag, missing argument, invalid enum, date or filter. Nothing changed: only reads, such as a name lookup, can have been sent. |

`auth exec` exits with the code of the program, or 128 plus the signal number. `batch`, `webhooks recover` and
`webhooks listen --max` exit with `129` (SIGHUP), `130` (SIGINT) or `143` (SIGTERM) only when the interrupt cut their
work short, and they report what they did. When a signal ends another command, it prints nothing more, and a write in
flight can have applied.

## License

MIT
