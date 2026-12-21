# @apet97/clockify115-cli

Command-line interface for [Clockify](https://clockify.me/), built on
top of `@apet97/clockify115-sdk`.

Requires Node.js `>=22.13.0`.

Two binaries, identical behavior:

- `clockify115` — full name
- `clk115` — short alias

```sh
npm i -g @apet97/clockify115-cli
clk115 auth login                # or: export CLOCKIFY_API_KEY=... and CLOCKIFY_WORKSPACE_ID=...

clk115 status
clk115 projects list --limit 5
clk115 start "WIP refactor" -p "Acme Corp"
clk115 stop
```

See the [MCP host compatibility guide](../docs/mcp-host-compatibility.md) for client setup and Reports App support.

## Credentials

`clk115 auth login` reads the API key from stdin or a hidden prompt, checks it with Clockify, and keeps it in the OS
keychain (macOS keychain, or the Secret Service through `secret-tool` on Linux). Other platforms have no store: set
`CLOCKIFY_API_KEY` there. A key is never read from an argument and never written to a file.

```sh
clk115 auth login                                   # the first profile becomes the current one
clk115 auth login --profile sandbox --workspace 64c777ddd3fcab07cfbb210c
clk115 auth use sandbox
clk115 auth status --json                           # which key is used, checked with Clockify
clk115 auth exec -- clockify115-mcp                 # run a program with the credential in its environment
```

- `CLOCKIFY_API_KEY` in the environment wins over the current profile. An explicit `--profile` wins over the whole
  environment: no `CLOCKIFY_*` key, workspace or route applies. `CLOCKIFY_API_KEY` and `CLOCKIFY_PROFILE` together are
  an error.
- A stored key belongs to one profile and one route: the region and subdomain, or the scheme, host and port of
  `--base-url`. With another route it is not found, so it is never sent there. A route without `--base-url` has up to three hosts, all of them Clockify's: the API,
  the reports, and the audit log, which Clockify serves for every region from one host.
- `auth login` takes the route from its flags or from the profile it replaces, not from the environment or the top of
  the rc file. A new profile uses the global host unless you pass `--region`, `--subdomain` or `--base-url`.
- `auth exec` gives the program the route that the key was stored for, whatever its own environment or rc file says.
  Ctrl-C in a terminal reaches the program directly. SIGTERM and SIGHUP are passed on to it; a SIGINT sent to `clk115`
  alone is passed on only without a terminal, because it would reach a program in the same terminal twice.
- `auth logout` deletes the key from the keychain. It stays valid in Clockify until you replace it there.
- Any program that runs as you can ask the keychain for the key. The gain over a shell profile is that the key is
  encrypted at rest and appears in no file, argument or host configuration.

## Configuration

In precedence order (highest wins):

1. **Command-line flags:** `--workspace`, `--base-url`, `--region`, `--subdomain`, `--profile`
   (credentials are never accepted on argv)
2. **Environment variables:** `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID`,
   `CLOCKIFY_PROFILE`,
   optional `CLOCKIFY_BASE_URL` for mock/replay or private gateway tests,
   optional `CLOCKIFY_REGION`/`CLOCKIFY_SUBDOMAIN` for regional routing
3. **Rc file:** `clockifyrc.json`, then `.clockifyrc.json`, both looked up in
   `$CLOCKIFY_HOME` when it is set and in your home directory otherwise

`--region` (`global`, `eu`, `us`, `uk`, `au`, or `developer`) selects a Clockify
routing profile; `--subdomain` selects a workspace subdomain and requires
`--region` to be `eu`/`us`/`uk`/`au`. Both are mutually exclusive with
`--base-url`/`CLOCKIFY_BASE_URL`. Every profile follows the base URLs in
Clockify's [API docs](https://docs.clockify.me/#section/API-URLs); only `global`
has also been checked live, and the CLI notes any other profile on stderr.

Rc file shape:

```json
{
    "workspaceId": "65b382b6…",
    "region": "eu",
    "subdomain": "acme",
    "profile": "sandbox",
    "profiles": { "sandbox": { "workspaceId": "64c777dd…" } }
}
```

`auth login`, `auth use` and `auth logout` maintain `profile` and `profiles`. A selected profile uses its own workspace
and route, not the ones beside it in the file.

A route in the rc file or the profile is used as a whole. When a flag or a variable names a base URL or a region,
`baseUrl`, `region` and `subdomain` of the file do not apply. A subdomain alone (`--subdomain`, `CLOCKIFY_SUBDOMAIN`)
refines that route. Flags and variables combine: `--region us` with `CLOCKIFY_SUBDOMAIN=acme` is `acme` in the US.

For each unknown rc-file key, the CLI writes one warning to stderr, names the
nearest known key, ignores the unknown key, and continues.

An rc file that contains `apiKey` is rejected. Remove the secret and
set `CLOCKIFY_API_KEY` in the process environment instead.

Do not set `baseUrl` for normal Clockify use. It exists so tests can
point the CLI at `make mock-clockify` or a replay gateway without
touching production credentials.

## Output modes

- **Default:** human-friendly tables via `cli-table3`. The `plan` command prints a complete JSON snapshot by default.
- **`--output <mode>`:** `table`, `json`, `ndjson`, or `csv`. `--json` is a
  shortcut for `--output json`.
- **`--fields <a,b.c>`:** print only these fields, in this order; dots reach nested fields. Works in every mode. A field
  that no record has prints as null (empty in a table or CSV), with a warning. Where the fields do not depend on what
  Clockify answers (`batch`, `operations`, `webhooks listen`, `doctor` and others), an unknown one is a usage error
  before anything is sent.
- **`--compact`:** single-line JSON without indentation.
- **`--select <path>`:** print a dot-path (e.g. `--select data.id` or
  `--select 0.name`) before emitting JSON or NDJSON. An unknown path is treated like an unknown field.

With `--output ndjson`, the CLI writes each array item as one JSON value on its
own line, without a wrapping array; a non-array result is one line.

With `--output csv`, quoting follows RFC 4180, and text that a spreadsheet would run as a formula (it starts with `=`,
`+`, `-`, `@`, the full-width form of one of them, a tab or a line break) gets a leading `'`. Every line break in a cell
is written as a line feed, and an empty cell that is alone on its line as `""`. `clk115 reports` prints the rows of a
report, one entry or group each; other commands print what Clockify answers, one line per record. `reports detailed`
reads one page, and warns when that page is full.

Output that cannot be written exits 1 with `fatal: the output could not be written`. A reader that closes the pipe
(`| head -1`) ends the command quietly, except where that would hide something: `batch` and `webhooks listen` stop and
exit 1.

In `json` and `ndjson` modes, errors go to stderr as `{"ok": false, "error":
"...", "code": "...", "recovery": "...", "retryable": true|false}`. An API
failure also carries `"status"` (the HTTP status) and, when Clockify returned
one, `"serverCode"` (its numeric body code, e.g. `403` with `4030`); usage and
local errors omit both. Mutation failures also report `stage` and `replaySafe`.
A failed prerequisite read can be retried when `retryable` is true. After an
ambiguous or applied write, read the record back before taking further action.
A raw response that cannot be rendered exits 1 with its HTTP status.
Successful single-record write commands in JSON and NDJSON include receipt fields:
`ok`, `action`, `entity`, `ids`, `changed`, `warnings`, and `next`.
Top-level fields such as `id` are also present for simple shell scripts.
Read-only commands (e.g. `status`, `entries list`) print the requested
object or array directly, with no `ok` wrapper. `--no-color` disables
ANSI codes, and color is off when a stream is not a TTY unless `FORCE_COLOR`
enables it.

A failed delete can follow a successful update. For tasks, clients and projects,
the error includes `completedStage` (`marked_done` or `archived`) and a `next`
command to inspect the resource. The command exits 1 and leaves concurrent
edits intact after the delete attempt. `completedStage` names the state the
resource had reached. For clients and projects, `archiveAction` says who brought
it there: `archived_by_call`, or `already_archived` before this command ran.

`status` reports `timerState`. An `unavailable` state carries `timerStateReason`:
`user_id_missing`, `response_unrecognized` or `workspace_not_set`. Only a list
that Clockify returned and that holds no running entry of yours is `idle`.

Scheduling with `--publish` publishes all drafts for the selected user in the
start/end window. The receipt identifies that window in `publishScope`.
A create response that identifies no assignment exits 1 and publishes nothing.
The write may have applied, so the error has `replaySafe: false` and gives the
command that lists the window.
When a scheduling publish response is lost, the CLI reads the assignment back.
A verified publication exits 0. A refused publish or verified draft exits 1
with the created assignment ID and publish request. If the read cannot verify
publication, the receipt says `published: "unknown"` and gives a read-back
command to run before retrying.

`expenses list` prints a JSON array, one expense per NDJSON line, or a table.
Reaching `--limit` returns the requested prefix. Reaching `--max-pages` first
can leave matching expenses unexamined. In either case the command exits 0
and warns on stderr, or exits 1 with `--require-complete`. To continue, keep
the same filters and page size and append the printed
`--page N --offset M --max-pages K` flags. At the last supported page the
warning says when there is no further cursor.

Add `--with-meta` for machine-readable scan metadata. JSON then returns
`{"items":[…],"meta":{…}}`. NDJSON appends one final `{"meta":{…}}` line,
even for zero expenses. With NDJSON, `--select` applies to the expense rows.
Complete scans report `meta.hasMore: false`. When a cursor is available,
`nextPage`, `nextOffset` (defaults to zero), and `nextMaxPages` provide the
three continuation values.

### Money units

Clockify's wire units are not uniform. The CLI's amount fields use these units:

- `expenses create --amount` and `expenses update --amount` accept major
  currency units, so `42.50` means 42.50 in the selected currency. An amount
  above 9007199254740991 exits 2, because the number sent could differ from the
  one typed.
- `expenses list` exposes the response total as `totalMinor` in minor units
  (42.50 is `4250` for a two-decimal currency), with `amountSource: "total"`.
  An omitted total gives `totalMinor: null`, `amountSource: "unavailable"`, and
  an em dash in the table. The JSON `amount` field falls back to the per-unit
  amount, quantity or zero.
- Invoice `amount` values from `invoices list` and `invoices create` receipts
  are also minor units. `invoices list` adds `totalMinor` and `amountSource` with
  the same rules: an omitted amount gives `totalMinor: null`,
  `amountSource: "unavailable"`, and an em dash in the table, while the JSON
  `amount` field stays `0`.
- `reports summary|detailed|weekly` run once more without amounts when the role
  may not see them, with a warning; the time totals cover the entries the user
  may see.

Use an emitted `currency` value when present; otherwise apply the workspace or
entity currency. The raw `api` command always returns Clockify's response
without unit conversion.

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
| `clk115 start [description] [-p project] [-t task] [--tag tag…] [--billable]` | Start a timer. Resolves project, task, and tag names to IDs. |
| `clk115 stop [--id entryId] [-p project] [-t task] [--tag tag…] [-d description]` | Stop the running timer for the current user. `--id` stops it only if it is that entry; the other options set fields the workspace requires before the stop. |
| `clk115 log <duration> <description> [-p project] [-t task] [--tag tag…] [--billable] [--end iso]` | Log a finished entry. Resolves project, task, and tag names to IDs. Duration accepts `1h30m`, `90m`, or `PT1H30M`. |
| `clk115 entries list [--limit N] [--page N] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--description text] [--time-view-mode mode]` | List time entries for the current user. |
| `clk115 entries get-many --ids id1,id2 [--hydrated]` | Look up several time entries by ID. Hydrated rows include project, task and tag detail. |
| `clk115 entries delete <id>` | Delete a time entry. |
| `clk115 projects list [--limit N] [--page N] [--name text] [--archived] [--client id]` | List projects. |
| `clk115 projects create <name> [--client id] [--color hex] [--billable]` | Create a project. |
| `clk115 projects get <id>` | Get one project by ID. |
| `clk115 projects update <id> [--name text] [--client id] [--color hex] [--note text] [--billable\|--no-billable] [--archived\|--no-archived]` | Update a project. |
| `clk115 projects delete <id>` | Delete a project (archives first; an active project cannot be deleted). |
| `clk115 clients list [--limit N] [--page N] [--name text] [--archived]` | List clients. |
| `clk115 clients create <name> [--note text]` | Create a client. |
| `clk115 clients get <id>` | Get one client by ID. |
| `clk115 clients update <id> [--name text] [--note text] [--address text] [--archived\|--no-archived]` | Update a client. |
| `clk115 clients delete <id>` | Delete a client (archives first; an active client cannot be deleted). |
| `clk115 tasks list <projectId> [--limit N] [--page N] [--name text]` | List tasks for a project. |
| `clk115 tasks create <projectId> <name> [--billable] [--estimate iso] [--assignee id…]` | Create a task under a project. |
| `clk115 tasks get <projectId> <id>` | Get one task by project ID and task ID. |
| `clk115 tasks update <projectId> <id> [--name text] [--status ACTIVE\|DONE] [--estimate iso] [--billable\|--no-billable] [--assignee id…]` | Update a task. |
| `clk115 tasks delete <projectId> <id>` | Delete a task (marks DONE first; an active task cannot be deleted). |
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
| `clk115 invoices create --client id --number N --currency USD --issued YYYY-MM-DD --due YYYY-MM-DD [--time-view-mode mode]` | Create an invoice draft. |
| `clk115 expenses list [--limit N] [--page-size N] [--max-pages N] [--page N] [--offset N] [--with-meta] [--require-complete] [--start date] [--end date]` | List workspace expenses; date bounds are applied client-side across bounded pages. |
| `clk115 expenses get <id>` | Get one expense by ID. |
| `clk115 expenses create --amount N --category id --date YYYY-MM-DD [--user id] [--project id] [--task id] [--notes text] [--billable\|--no-billable]` | Create an expense (scalar body; --user defaults to the API-key owner). |
| `clk115 expenses update <id> --amount N --category id --date YYYY-MM-DD --user id [--project id] [--task id] [--notes text] [--billable\|--no-billable]` | Update an expense (full replace of amount, category, date). |
| `clk115 expenses delete <id>` | Delete an expense. |
| `clk115 timeoff list [--page N] [--limit N] [--start date] [--end date] [--status APPROVED,PENDING,…] [--user ids]` | List time-off requests. |
| `clk115 timeoff submit --policy id --start date (--end date \| --days N) [--note text] [--half-day --half-day-period FIRST_HALF\|SECOND_HALF]` | Submit a time-off request against a policy. Provide --end (HOURS-unit policies) or --days (DAYS-unit policies). |
| `clk115 timeoff balance-assignment list --user id --policy id` | List a user's balance assignments for one policy. |
| `clk115 timeoff balance-assignment create --policy id --user ids --balance amount [--note text] [--start YYYY-MM-DD] [--end YYYY-MM-DD]` | Add balance for one or more users on a policy. The API adds to an existing assignment and creates one when absent. |
| `clk115 timeoff balance-assignment update --id id --user id --policy id --change amount [--note text] [--start YYYY-MM-DD] [--end YYYY-MM-DD]` | Apply a balance delta to one assignment. The change adds to the current balance. |
| `clk115 timeoff balance-assignment delete --id id --user id --policy id --note text` | Delete a balance assignment. The API requires a note. |
| `clk115 scheduling list --from date --to date [--limit N] [--page N] [--name text]` | List scheduling assignments. |
| `clk115 scheduling create --user id --project id --start date --end date --hours-per-day N [--task id --note text --billable --include-non-working-days --publish]` | Create a scheduling assignment. Drafts by default; pass `--publish` to publish. |
| `clk115 audit-log search --start RFC3339 --end RFC3339 --actions A,B,… [--authors ids --authors-mode CONTAINS\|DOES_NOT_CONTAIN --page N --limit N]` | Search the workspace audit log. Window must be ≤ 31 days. |
| `clk115 reports summary [--period p] [--from date] [--to date] [--groups PROJECT,TASK] [--billable] [--project name\|id…] [--client name\|id…] [--time-view-mode mode]` | Summary report totals over a date range, grouped per --groups. Read-only. |
| `clk115 reports detailed [--period p] [--from date] [--to date] [--page N] [--page-size N] [--time-view-mode mode]` | Detailed report listing individual time entries over a date range. Read-only. |
| `clk115 reports weekly [--period p] [--from date] [--to date] [--group USER\|PROJECT] [--subgroup TIME] [--time-view-mode mode]` | Weekly report over exactly one seven-calendar-day window. Read-only. |
| `clk115 reports attendance [--period p] [--from date] [--to date] [--time-view-mode mode]` | Attendance report of clock-in/out activity over a date range. Read-only. |
| `clk115 shared-reports list` | List the workspace's shared (public-link) reports. Read-only. |
| `clk115 shared-reports view <id> [--export-type JSON_V1\|JSON\|CSV] [--time-view-mode mode]` | View a shared report's text-safe rendered data by ID (not workspace-scoped). XLSX/PDF are rejected before the request until output-file streaming exists. Read-only. |
| `clk115 shared-reports create --name X --type T --filter json [--public\|--no-public]` | Create a shared (public-link) report. |
| `clk115 shared-reports update <id> --name X --type T --filter json [--public\|--no-public]` | Replace a shared report by ID (full replace of name, type, and filter). |
| `clk115 shared-reports delete <id>` | Delete a shared report. |
| `clk115 users me` | Show the current authenticated user (the API-key owner). Read-only. |
| `clk115 users list [--limit N] [--page N] [--name text]` | List members of the workspace. Read-only. |
| `clk115 users invite <email> [--no-send-email]` | Invite (add) a user to the workspace by email. |
| `clk115 users update-profile <userId> [--name text] [--image-url url] [--remove-image] [--week-start day] [--work-capacity iso] [--working-days days…]` | Update one user's member profile. |
| `clk115 api <method> <path> [-q key=value…] [-H key=value…] [--body json\|@file\|-] [--all] [--page-size N] [--max-pages N] [--require-complete] [--include-headers]` | Call a Clockify API path directly through the SDK client. Fills {workspaceId} from --workspace or CLOCKIFY_WORKSPACE_ID. |
| `clk115 approvals submit-with-type --type TIMESHEET\|EXPENSE --period-start date [--period WEEKLY\|SEMI_MONTHLY\|MONTHLY]` | Submit the current user's approval request with an explicit type. |
| `clk115 approvals submit-for-user-with-type --user id --type TIMESHEET\|EXPENSE\|TIMESHEET_AND_EXPENSE --period-start date [--period WEEKLY\|SEMI_MONTHLY\|MONTHLY]` | Submit another user's approval request with an explicit type. |
| `clk115 completion [zsh\|bash\|fish]` | Print a shell completion script for zsh, bash, or fish. |
| `clk115 help [command]` | Print per-command help. |
| `clk115 --version` | Print CLI version. |
<!-- END generated:cli-commands -->

## Examples

Start a timer with project / task by name:

```sh
clk115 start "fix flaky test" -p "ACME Backend" -t "QA" --tag urgent
```

Log a 90-minute entry that ended now:

```sh
clk115 log 1h30m "RFC review"
```

Log a 30-minute entry ending at a specific UTC time, in JSON for
piping into `jq`:

```sh
clk115 --json log 30m "Daily standup" --end 2026-05-25T17:00:00Z | jq .id
```

List the 50 most recent entries, filtered by description:

```sh
clk115 entries list --limit 50 --description deploy
```

The scripts in [`examples/`](./examples) are ready to run with `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` set:
`status.sh`, `list-projects.sh`, `log-time.sh [project]`, `daily-timesheet.sh [day]`, and `export-json.sh [directory]`,
which never leaves a partial export behind its final name. `mock-run.sh` needs no key: start `make mock-clockify` in the
repository first.

## Every operation

When no command fits, search the catalog of all public API operations, read the schema, and call it. `list` and `show`
need no credentials. The input of `call` is checked before anything is sent.

```sh
clk115 operations list archive a project
clk115 operations show projects.update --json
clk115 operations call tags.list -q archived=false --output csv --fields id,name
clk115 operations call tags.create --body '{"name":"focus"}' --dry-run
clk115 operations call invoices.export -p invoiceId=64c777ddd3fcab07cfbb210c -q userLocale=en-US --output-file invoice.pdf
```

A file goes to `--output-file`, which must not exist yet, or to a redirected stdout, byte for byte. `operations call`
and `batch` leave out a webhook's signing token, and show nothing of an answer that may hold one and is not JSON.

`clk115 commands --json` describes every command, with its options, defaults and risk: `read`, `local` (changes only
this machine), `write` or `destructive`.

## Check a permission

Use the SDK operation name with `can`. The CLI reads the signed-in user, current workspace and visible role assignments.
It never calls the operation you are checking. Supply only known facts about that operation in `--entity`, as JSON,
`@file` or `-` for stdin.

```sh
clk115 can projects.create --entity '{"visibility":"private"}' --json
clk115 can timeEntries.createForUser --entity '{"subject":"other"}'
clk115 can auditLogReport.search
```

A successful lookup exits 0 for all three answers. Check `status` for `supported`, `restricted` or `unknown`.
The `evidence` field distinguishes observations, inferences, documented exclusions and missing evidence.
Use `--json` for the sources, plan normalization, matched and ignored settings, and `match.blockedSettings`.
Hidden or mixed roles can leave an answer unknown. A documented plan exclusion still applies.
See [capability evidence and limits](../docs/capabilities.md).

## Review and apply changes

Use a JSON array of [SDK workspace changes](../docs/plan.md). Give every logical change a stable, unique key.
For example, save this as `changes.json` in a private directory.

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

Both commands accept `-` in place of `@file` for stdin. Planning only reads data. It supports `.create`, `.update`
and `.delete` for `timeEntries`, `projects`, `clients`, `tags` and `tasks`. Use `body` on create, `path` and `patch` on update,
and `path` on delete. Task creates also take `path.projectId`. Supply IDs in the path. A time entry create requires
start and end timestamps with offsets. Rate amounts use the SDK's minor currency units. Deletes do no implicit archival.

Use `--output table` for a summary. Save the complete JSON, without projections, to apply it later. It contains original
records and proposed requests. Keep it private and only accept plans from a trusted source. The digest detects edits
but cannot authenticate the author. Review every item's `capability`, `restriction` and `request`. An unknown capability
can still be attempted by an explicit apply. SDK safeguards including locks and required fields can block it.

Apply rechecks the workspace, caller, settings and outstanding records before sending changes. Choose a
nonnegative integer budget that covers the entire plan, including completed mutations on resume. Reads and
unchanged items cost zero. A scope mismatch, insufficient budget or known restriction stops the run before writing.
The JSON result gives `complete`, `applied`, `skipped`, `unchanged` and a `results` array of per-change outcomes.
The CLI stops on the first failed or uncertain write and exits 1. Read stdout for progress and stderr for recovery.

- Reuse the same plan, budget and journal on resume. Committed changes are skipped. A definite `failed` write
  can be attempted again on a later explicit apply.
- For `reconcile` or a pending reservation after a crash, ensure no other writer is active. Compare the original
  request with Clockify. Follow [SDK recovery](../docs/plan.md#recovery) with the compatible
  [SQLite journal adapter](../examples/plan-journal.mjs), using `journalKey` and `record` from the result.
  Leave the record unresolved if the outcome remains uncertain. Switching to a fresh journal could duplicate work.
- Choose a persistent filename in a private directory. The journal stores fingerprints, revisions, states and record
  IDs. On POSIX systems, new files use mode `0600` and must remain private to the owner. The CLI rejects linked
  files. On Windows, use a directory restricted to your account.

## Batches

`batch` runs one operation per NDJSON row. Every row is checked before the first request, so one bad row means that
nothing is sent (exit 2).

```sh
echo '{"operation":"tags.create","body":{"name":"focus"},"id":"row-1"}' | clk115 batch --dry-run
clk115 batch @rows.ndjson --on-error continue > results.ndjson
```

Each row gets one result line with its `index`, `id`, `operation`, `outcome` and `data` or `error`:

| Outcome | Meaning |
|---|---|
| `ok` | Clockify answered with success. |
| `rejected` | Nothing changed: the write was never sent (for example the connection was refused), or Clockify refused it for its rate limit on every send. |
| `unknown` | The write may have applied. Read the record back before you send the row again. |
| `failed` | A read failed. |
| `skipped` | The row was not sent. |

A read is retried after a 429. A write is sent again only after Clockify's own rate-limit refusal (a 429 whose
`message` is "Too many requests!" or "Too many requests"), which comes before the write is applied: after the asked
wait, or 1 s doubling to 10 s, at most 10 times; refused every time, it is `rejected`. A write answered with another
429, or with another 4xx, has an `unknown` outcome: it may have applied, so it is never sent again and the batch
stops (AM-4). A read permits up to three
waits of at most a minute each.
A longer rate limit or an uncertain write stops the batch even with `--on-error continue`. Interrupting the batch (Ctrl-C, SIGTERM, or a terminal that closes) lets the
requests in flight finish. Interrupting it again gives them up, and a write that was given up is `unknown`. When the
output cannot be written the batch stops, and every result goes to stderr; so it does when nobody reads the output
within a second after the second interrupt. Each way, every row is reported. Requests run one at a time unless
`--concurrency` says otherwise (8 at most). `--max-requests` (1000) guards against a wrong file.

## Webhooks on this machine

`webhooks listen` verifies deliveries on a loopback port, prints each one as a JSON line, and can pass it to a local
handler. Clockify delivers to public `https://` URLs only, so put your own tunnel in front. A delivery that cannot be
printed or handed on is answered with 500, so that Clockify sends it again. `--max` counts what was printed. `--forward`
passes on the bytes that arrived. An interrupt finishes the deliveries that have arrived in full, and drops the others.
`webhooks trigger` sends a signed delivery to a local handler, and `webhooks recover` reads what Clockify could not
deliver in the last 7 days. The signing secret comes from Clockify (`--webhook`) or from stdin (`--secret-stdin`), and
goes to loopback addresses only.

## Agent skills

`clk115 skill install` copies the skills that come with this version, each with the references that its `SKILL.md`
links to, to `.claude/skills` (`--personal` for your home, `--dir` for another agent). It refuses a skill directory, its
`references` directory or one of its files that is a symbolic link; the directories above may be links. In Claude Code the skills and the MCP server also come as one plugin:
`/plugin install clockify115 --marketplace apet97/clockify-ts-sdk`.

## The raw API

Call a path directly through the SDK client:

```sh
clk115 api GET '/workspaces/{workspaceId}/tags' --query page-size=20 --output json
clk115 api GET '/workspaces/{workspaceId}/projects' --all --page-size 50 --output ndjson
clk115 api POST '/workspaces/{workspaceId}/tags' --body '{"name":"billable"}' --include-headers
```

`{workspaceId}` is filled from `--workspace` or `CLOCKIFY_WORKSPACE_ID`.
`--all` walks `page`/`page-size` until a short or empty page (bounded by
`--max-pages`), and `--body` also accepts `@file` or `-` for stdin. If the walk
stops because it hit `--max-pages`, the collection is incomplete and a `WARN`
line goes to **stderr**; stdout stays byte-identical either way. A script that
must not continue with a partial collection adds `--require-complete`: the rows
are printed and the command exits 1.

An exact duplicate of the previous page stops the walk before adding its rows.
The warning identifies an endpoint that ignores pagination. Raw HTTP errors
use the same Clockify body-code classification as curated commands. A failed
response whose body cannot be read keeps its HTTP status, and `--include-headers`
prints it with `data: null` and the read failure as `bodyError`.

### Binary responses

For binary exports, redirect stdout to a file or pipe it to another program.
The CLI writes the response bytes verbatim. A terminal, JSON/NDJSON mode,
`--include-headers` and `--all` cannot carry them. An `Accept` header that names
only binary types then fails before any request is sent (exit 2). Without one,
the CLI learns the type from the response and fails after the request was sent
(exit 1), so a write may already have applied.

## Shell completion

`clk115 completion <shell>` prints a completion script for `bash`, `zsh`, or
`fish` to stdout (it contacts nothing). Install it once into your shell's
completion location:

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

With `--json` or `--output ndjson`, the completion script is one JSON string.

For a one-off in the current shell: `source <(clk115 completion bash)`. The
`clockify115` binary accepts the same subcommand.

## Exit codes

- `0` — success, including `--help` and `--version`
- `1` — runtime or API failure (missing credentials, HTTP errors, network failures)
- `2` — usage or local input validation error (unknown flag, missing required argument, invalid enum, date or filter). Nothing was changed: only reads, such as a name lookup, can have been sent before it.

`auth exec` exits as the program it ran, with `128` plus the signal number when a signal ended it. `batch`,
`webhooks recover` and `webhooks listen --max` exit with `129` (SIGHUP), `130` (SIGINT) or `143` (SIGTERM) exactly when
an interrupt cut their work short, and report what they did. Any other command that a signal ends prints nothing more: a
write that was in flight may have applied.

## License

MIT
