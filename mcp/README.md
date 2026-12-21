# @apet97/clockify115-mcp

TypeScript MCP server for Clockify, built on
`@apet97/clockify115-sdk`. Local stdio
serves one user and one pinned `CLOCKIFY_WORKSPACE_ID`; the optional remote
binary accepts each caller’s Clockify API key over stateless HTTP. Both keep
workflow tools first and domain CRUD second.

Requires Node.js `>=22.13.0`.

This checkout ships MCP `2026-07-28`, the remote HTTP/admin service, and the
Reports App. Remote mode is self-hosted. An internet-facing API-key deployment needs a TLS proxy with per-IP rate limiting.
Operators can also use an existing OAuth issuer with PostgreSQL.

This package ships 167 tools: 25 workflow, orientation and discovery tools plus 142
domain tools. The default list stays fixed. Use a listed workflow directly, or
call `clockify_tools_search` with a task and invoke the returned entry point.
The full curated catalog is available with `CLOCKIFY_MCP_TOOLS=full`.

The server uses the stable MCP `2026-07-28` protocol through the v2 TypeScript
server/node packages and `@modelcontextprotocol/ext-apps` v2. The stdio and HTTP
transports retain legacy clients through the SDK's dual-era handlers. On
`2026-07-28`, cacheable responses carry security-scoped SEP-2549 cache hints
(`public` / 300 s for `server/discover`, static prompts, static resource listings,
static guides, and the Reports App bundle). Per-caller `tools/list` uses a
private 300 s hint for a deployment-static selection and a private 0 ms hint
when the HTTP request supplies `x-clockify-tool-categories`. Live
`resources/read` defaults to private / 0 ms. The
stateless remote HTTP surface advertises `listChanged: false` while refusing
`subscriptions/listen` in-band. Five read-only report tools can render the
single `ui://clockify115/reports-dashboard` MCP App; all other tools are
model-only. Paged reports fetch the canonical App page only for a direct call
from a UI-capable host. Plain and delegated calls return the requested report page.

Product posture: keep it workflow-first, easy to install, and
strict about receipts (`ids`, `changed`, `next`, stable errors,
recovery).

`clockify_entity_changes_list` is an explicitly experimental read surface. Its
required `changeType` selects exactly one created, updated, or deleted generated
endpoint per call; responses are returned unchanged with an experimental API
warning, not merged into a synthetic audit timeline.

See the [MCP host compatibility guide](../docs/mcp-host-compatibility.md) for client setup and Reports App support.

## Install

The fastest working path is npm. A one-click bundle and a manual MCP-client
config follow for other setups.

### npm (recommended)

```sh
npm i -g @apet97/clockify115-mcp
```

Unofficial, published under the personal `@apet97` scope. It installs
`clockify115-mcp`, `clockify115-mcp-http`, and `clockify115-mcp-admin`.

### One-click bundle

Download the `clockify115-mcp-<version>.mcpb` asset from the
[latest `mcp-v*` release](https://github.com/apet97/clockify-ts-sdk/releases)
and open it with Claude Desktop, or build the bundle from a clone:

```sh
make mcpb
```

This writes `mcp/clockify115-mcp-<version>.mcpb`, a self-contained bundle you can
open with Claude Desktop the same way. The bundle intentionally contains
only local stdio plus the Reports App. It excludes HTTP, admin, OAuth,
PostgreSQL, migrations, and their remote-only dependencies; use the npm package
or its source-built container image for remote mode.

### Manual MCP client config

If your MCP client reads an `mcpServers` config instead of an `.mcpb`, use the
JSON block in [Configure local stdio](#configure-local-stdio). Note that `"command": "clockify115-mcp"`
requires the binary to be on your `PATH` first, so install the package globally. Otherwise point `command` at an
absolute executable path, or use `"command": "node", "args": ["/absolute/path/to/mcp/dist/index.js"]`.

### Where to get your two values

- **API key**: Clockify -> Profile -> **API**, then generate a key.
- **Workspace id**: the 24-character id in your Clockify URL after
  `/workspaces/`.

### Verify it works

Ask your assistant to call `clockify_status`. It should report your user, your
workspace, and any running timer.

## Configure local stdio

The `clockify115-mcp` local stdio server reads `CLOCKIFY_API_KEY` and
`CLOCKIFY_WORKSPACE_ID` from
its process environment. `CLOCKIFY_BASE_URL` is optional and should
only be used for mock/replay gateways or private test environments.
Code that calls `loadContext()` directly can opt into a trusted non-Clockify
HTTPS proxy with `allowNonClockifyHttpsHost: true`; cleartext non-loopback
destinations remain rejected.

Optional `CLOCKIFY_REGION` (`global`, `eu`, `us`, `uk`, `au`, or `developer`)
selects a Clockify routing profile; optional `CLOCKIFY_SUBDOMAIN` selects a
workspace subdomain and requires `CLOCKIFY_REGION` to be `eu`/`us`/`uk`/`au`.
Both are mutually exclusive with `CLOCKIFY_BASE_URL`. Every profile follows
the base URLs in Clockify's [API docs](https://docs.clockify.me/#section/API-URLs);
only `global` has also been checked live, and the server notes any other
profile on stderr at startup.

Set `CLOCKIFY_MCP_TOOLS` to `lean` (default), `full`, or a comma-separated
selection such as `lean,reports,tags`. Categories and resource groups add
direct tools. Bare names retain their category and group meanings. Use
`group:reports` for the five interactive report tools and `category:reports`
to include shared-report management. The desktop bundle selects `lean,group:reports`.
Ordinary lean clients can execute the same reports.
Search returns risk, confirmation policy, input schema and entry point. Pass
`{tool, arguments}` to `clockify_tools_read` or `clockify_tools_write`.
Search returns three matches by default and accepts an explicit limit up to eight.
If a match contains `describe`, search that exact name for its complete schema.

Set `CLOCKIFY_MCP_READ_ONLY=true` for a deployment that must not change
anything. Write tools are then absent from the listing and from search, results,
guides and prompts name none of them, and a call that reaches a write by any other
route is refused before a request is sent. General advice on writes, and SDK and
CLI examples, stay. Any value other than `true` or `false`
(or `1`, `yes`, `on`, `0`, `no`, `off`), an empty one included, stops the server
from starting. The setting
applies to every caller of an HTTP deployment. It limits this server, not the
API key, so use a key whose Clockify role matches what the agent may do.

A direct `tools/call` for a hidden tool returns JSON-RPC error `-32602`, for
example `Tool clockify_projects_list disabled`. Search the exact name, then
call its `entryPoint`. For this example, call `clockify_tools_read` with
`{"tool":"clockify_projects_list","arguments":{}}`. Hidden writes use
`clockify_tools_write` with the same argument shape.

Claude Code can load definitions on demand. Every surface marks
`clockify_status`, `clockify_tools_search`, `clockify_tools_read` and
`clockify_tools_write` with `_meta["anthropic/alwaysLoad"] = true` so the
host can load the entry points upfront. [Claude Code MCP tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search)

HTTP uses the same `CLOCKIFY_MCP_TOOLS` selector. Host operators can add
more groups per request with `x-clockify-tool-categories`. API-key HTTP
authenticates the key with `GET /user` before discovery or previews and reuses a successful
check for 60 seconds by default. Search and execution work
with the original headers throughout.

```json
{
    "mcpServers": {
        "clockify": {
            "command": "clockify115-mcp",
            "env": {
                "CLOCKIFY_API_KEY": "your_key_here",
                "CLOCKIFY_WORKSPACE_ID": "your_workspace_id_here"
            }
        }
    }
}
```

## Exact API operations

Search `clockify_tools_search` with an OpenAPI operation ID, a method and path, or
a task prefixed with `raw API`. The result includes the tool name, input schema,
and entry point. Use `clockify_tools_read` or `clockify_tools_write` with
`{tool, arguments}`. For example, search for `getWorkspaceProjects` and pass
`{"query":{"page-size":25}}` as the target arguments. The server supplies the
authorized workspace. Account-level operations use the caller's credential.

Every exact write requires `dry_run: true`. Inspect the method, host, path,
query and body, then repeat the business arguments with the one-use
`confirm_token`. The receipt's `data` holds a JSON response; a binary response
is an embedded resource. A response over 1 MiB fails with an error that names
its size. For `uploadImage`, supply
`body.filename`, `body.contentType` and `body.dataBase64`. For an expense attachment,
pass base64 in the documented `body.file` string.

Lean and full keep their curated listings. Set `CLOCKIFY_MCP_TOOLS=full,group:api`
to advertise all exact operations as well. HTTP callers can request `group:api`
in `x-clockify-tool-categories`. Discovery and execution also work with the default listing.

## Reports App

MCP Apps-capable hosts can render one self-contained, adaptive time ledger for
these tools:

- `clockify_reports_summary`
- `clockify_reports_detailed`
- `clockify_reports_weekly`
- `clockify_reports_attendance`
- `clockify_reports_expense`

The dashboard resource is
`ui://clockify115/reports-dashboard` with MIME type
`text/html;profile=mcp-app`. It has empty external connection, resource, and
frame allowlists, requests no host permissions, and loads no external fonts or
scripts. Its app-only model is capped at 64 KiB; the normal text and structured
receipt remain meaningful in hosts without Apps support. Summary charts rank groups
separately by time and amount. Report amounts are integer minor units in the tool
receipt, which states `meta.amountUnit`, the currency and a major-unit total; the
ledger shows major units with the currency code.

The App may repeat only those five read-only report calls. It fixes detailed,
attendance, and expense pages at 50 rows, and weekly regrouping preserves the
exact week. Date changes, incompatible report switches, complex filters, and
save/share requests are handed back to the host with `sendMessage`. The App
never calls Clockify or shared-report writes directly.

## Remote HTTP service

Install the package, build and link this checkout, or use the source-built
container image. Then run:

```sh
clockify115-mcp-http --help
clockify115-mcp-admin --help
```

The default HTTP deployment accepts `POST /mcp` with a caller-owned Clockify key
in `Authorization: Bearer <key>` or `X-Api-Key`. Pin each request with
`X-Clockify-Workspace-Id` or `?workspace_id=<workspace>`. Each request gets a fresh
SDK client and MCP context. Clockify enforces the caller’s permissions. Keep
`CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` absent from the service environment.

API-key HTTP uses the global Clockify API hosts. Regional and subdomain accounts
should use the stdio server, which supports `CLOCKIFY_REGION`, `CLOCKIFY_SUBDOMAIN`
and `CLOCKIFY_BASE_URL`. Leave all three absent from the API-key service environment.

Use the [single-service Compose deployment](../deploy/mcp-remote/compose.yaml)
behind HTTPS. Monitor `GET /healthz` and `GET /readyz` with an allowed Host.
Confirmation tokens expire after five minutes and live on one replica. Route a
caller’s preview and confirmation to that replica, or repeat the preview.

For the advanced service with OAuth metadata, encrypted credentials and
cross-replica confirmations, set `CLOCKIFY_MCP_AUTH_MODE=oauth`. Deployment, client configuration,
proxy requirements, admin procedures and rollback are in the
[remote operations guide](../docs/mcp-remote-operations.md).

Programmatic deployments can import the transport without starting a process:

```ts
import {
  createClockifyMcpHttpHandler,
  PrincipalNotProvisionedError,
} from "@apet97/clockify115-mcp/http";
```

An injected `resolveContext` can throw `PrincipalNotProvisionedError` to return
the documented sanitized 403 outcome. The same export exposes
`ingressRequestIdFromAuth` for request correlation without importing concrete
PostgreSQL or OAuth modules.

Local and embedded callers can construct an explicit credential/routing
context with `createContext(ClockifyContextConfig)` from the package's
`./client` export. Request authorization is optional there; omitting it retains
the local behavior.

## Workflow Tools

<!-- BEGIN generated:mcp-workflow-tools -->
| Tool | Purpose |
|---|---|
| `clockify_status` | Confirm user, workspace, and running timer. |
| `clockify_doctor` | Live preflight: validate the API key, workspace pin, base-URL posture, and clock skew (read-only). |
| `clockify_tools_guide` | Show workflow groups and when to use domain tools. |
| `clockify_tools_search` | Search by task or exact name for schemas, risk, confirmation and execution routes. |
| `clockify_tools_read` | Execute a read-only target by name. |
| `clockify_tools_write` | Execute a write using its own authorization and confirmation protocol. |
| `clockify_plan_change` | Suggest steps offline or review SDK changes and their permission checks. |
| `clockify_docs_search` | Search compact SDK/CLI/MCP guidance for agents (read-only). |
| `clockify_operation_guide` | Map a task, operation, or tool to recommended paths (read-only). |
| `clockify_sdk_snippet` | Return a compact SDK, CLI, or MCP snippet for a task (read-only). |
| `clockify_create_work_package` | Create or reuse client, project, task, and tag objects. |
| `clockify_log_work` | Log a finished time entry from names or IDs. |
| `clockify_start_work` | Start a running work timer. |
| `clockify_stop_work` | Stop the current running timer. |
| `clockify_switch_work` | Stop current work and start another timer. |
| `clockify_review_day` | Review daily totals, running timers, and missing fields. |
| `clockify_review_week` | Review weekly totals and issues. |
| `clockify_fix_entry` | Find one entry and update selected fields. |
| `clockify_invoice_client_work` | Create a draft invoice for a client. |
| `clockify_record_expense` | Prepare or record an expense with resolved names. |
| `clockify_request_time_off` | Create a time-off request from a policy name or ID. |
| `clockify_schedule_work` | Create a scheduling assignment from user/project names or IDs. |
| `clockify_setup_webhook` | Create a validated HTTPS webhook subscription. |
| `clockify_demo_seed` | Create deterministic demo objects. |
| `clockify_demo_cleanup` | Clean deterministic demo entries and objects by prefix. |
<!-- END generated:mcp-workflow-tools -->

## Workflow Examples

### Check access and review a batch

Use `clockify_tools_search` for `clockify_can` or `clockify_apply_plan`. In lean mode the returned
entry point wraps the arguments below. In full mode call the tools directly.

`clockify_can` accepts a dotted operation such as `projects.create` and optional `entity` facts.
It reads the signed-in caller, workspace and visible roles. It returns the SDK decision, grade,
sources and match details without calling the requested operation. A hidden or combined role can
leave the answer unknown. A known plan exclusion still applies. `clockify_status` and
`clockify_doctor` use the same engine for a set of common examples. Check the entity and evidence
on each statement. Cached switches are for display only.

Use `clockify_plan_change` with a free-text `goal` to choose tools offline. For a real diff,
supply `changes` instead. This example reads the workspace without writing.

```json
{
  "name": "clockify_plan_change",
  "arguments": {
    "changes": [
      { "key": "project-71", "action": "projects.create", "body": { "name": "Handover", "isPublic": true } },
      { "key": "tag-44", "action": "tags.create", "body": { "name": "Review" } }
    ]
  }
}
```

The [SDK planner](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/plan.md) supports create,
update and delete on projects, tasks, clients, tags and completed time entries. Use a stable key
for each intended change. An update takes a record `path` and a `patch`. A deletion needs its path.
A task creation also needs its parent project in `path`. An unknown permission remains uncertain.
Review the proposed values and resolve restrictions before continuing.

1. Inspect `data.plan_id`, the caller, the diffs and the number of mutations. A restricted batch has no apply step.
2. Preview `clockify_apply_plan` with the same `changes`, `plan_id`, your chosen `budget` and `dry_run: true`.
   The budget covers the entire plan. The suggested action uses the mutation count.
3. Review the preview, then replace `dry_run` with the one-use `confirm_token`. The server checks the
   caller, diff, tool policy and SDK restrictions again. Replan if a record changed.
4. If execution stops, inspect `plan.results` and `changed` in the error. A `reconcile` step may have
   taken effect. Read the affected records before making a new plan.

The SDK's in-memory journal belongs to the current client. Another process or a new client, including
a stateless request, can have a new journal. Confirmation tokens prevent reusing one preview.
For restartable jobs use [CLI apply](https://github.com/apet97/clockify-ts-sdk/blob/main/cli/README.md#review-and-apply-changes)
with a persistent journal. Keep plans and previews private because they contain workspace data.

### Resolve work by name

CLI and MCP name lookups use the SDK's intent resolver. An exact ID can avoid a name search.
If a task list is closed, the resolver checks the parent project's tasks. A name seen only in
time-entry history produces a clarification. Verify and pass the task ID to proceed. An incomplete
or ambiguous search cannot authorize creating or modifying a record.

### Create work objects

Create reusable work objects:

```json
{
    "name": "clockify_create_work_package",
    "arguments": {
        "client": "Acme",
        "project": "Website",
        "task": "Implementation",
        "tag": "Deep Work",
        "billable": true
    }
}
```

Log finished work:

```json
{
    "name": "clockify_log_work",
    "arguments": {
        "start": "2026-05-26T09:00:00Z",
        "end": "2026-05-26T10:15:00Z",
        "description": "Implemented Clockify workflow tools",
        "project_id": "PROJECT_ID",
        "task_id": "TASK_ID",
        "tag_ids": ["TAG_ID"]
    }
}
```

Start, stop, and switch timers (each line is a separate call):

```jsonl
{ "name": "clockify_start_work", "arguments": { "project": "Website", "description": "Bugfixing" } }
{ "name": "clockify_stop_work", "arguments": {} }
{ "name": "clockify_stop_work", "arguments": { "task": "Implementation", "description": "Done" } }
{ "name": "clockify_switch_work", "arguments": { "project": "API", "description": "Review" } }
```

Review and fix (one call per line):

```jsonl
{ "name": "clockify_review_day", "arguments": { "date": "2026-05-26", "include_entries": true } }
{ "name": "clockify_review_week", "arguments": { "week_start": "2026-05-26" } }
{ "name": "clockify_fix_entry", "arguments": { "entry_id": "ENTRY_ID", "new_description": "Corrected description" } }
```

Every tool publishes a risk class at
`_meta["io.github.apet97.clockify115/risk"]` and its confirmation mode at
`_meta["io.github.apet97.clockify115/confirmation"]`. Read and routine writes
remain one-call operations. Business writes, external side effects, privileged
writes, and destructive writes are two-step operations: run with `dry_run:true`
first, then re-run the same business arguments with the short-lived, single-use
`confirm_token`. The token executes the exact stored preview instead of resolving
or rebuilding it again.

A preview of an update that replaces a whole record (an invoice, a webhook, a
holiday, a time-off policy, an expense category, a project's members or
estimates, the archive step before a project, client or task delete, and the
archive steps of `clockify_demo_cleanup`) stores the full body and the record
as it was read. Before sending it, the confirmed call reads the record again;
when someone changed it after the preview, also in a field the call itself sets,
nothing is sent and the call answers `conflict`: run `dry_run` again and
confirm the new token. Clockify's routes take no version or `If-Match`, so
this re-read narrows the window for a lost edit to the moment between the read
and the write; it does not close it.

Cancellation propagates to the active Clockify request, and a multi-step tool
does not start its next request after cancellation. A request cancelled before
execution begins does not consume its confirmation token. Once a confirmed
mutation may have begun, however, its single-use token stays consumed because
the remote outcome can be ambiguous; read back the affected records, then run a
fresh `dry_run`.

```json
{
    "name": "clockify_invoice_client_work",
    "arguments": {
        "client": "Acme",
        "currency": "USD",
        "issued_date": "2026-05-26",
        "due_date": "2026-06-09",
        "dry_run": true
    }
}
```

```json
{
    "name": "clockify_record_expense",
    "arguments": {
        "amount": 42.5,
        "category": "Travel",
        "project": "Website",
        "notes": "Taxi to customer site",
        "dry_run": true
    }
}
```

```json
{
    "name": "clockify_request_time_off",
    "arguments": {
        "policy": "Vacation",
        "start": "2026-06-01",
        "end": "2026-06-03",
        "note": "Family trip",
        "dry_run": true
    }
}
```

```json
{
    "name": "clockify_schedule_work",
    "arguments": {
        "user": "alice@example.com",
        "project": "Website",
        "start": "2026-05-27",
        "end": "2026-05-31",
        "hours_per_day": 6,
        "dry_run": true
    }
}
```

```json
{
    "name": "clockify_setup_webhook",
    "arguments": {
        "name": "Time entry audit",
        "url": "https://example.com/clockify",
        "webhook_event": "NEW_TIME_ENTRY",
        "dry_run": true
    }
}
```

Demo fixture helpers (one call per line):

```jsonl
{ "name": "clockify_demo_seed", "arguments": { "run_id": "smoke" } }
{ "name": "clockify_demo_cleanup", "arguments": { "run_id": "smoke", "dry_run": true } }
{ "name": "clockify_demo_cleanup", "arguments": { "run_id": "smoke", "confirm_token": "TOKEN_FROM_PREVIEW" } }
```

`clockify_demo_seed` creates only prefix-namespaced objects, and `clockify_demo_cleanup` requires a
stored-preview confirmation token and publishes `destructiveHint:true` so a
client surfaces it as destructive before execution.

The seed receipt includes cleanup arguments for the seeded day. Standalone
cleanup scans entries during the 30 UTC calendar days ending at tomorrow’s
midnight. Supplying one bound anchors that 30-day interval. Supply both bounds
to select an explicit range. If a deletion fails, the receipt records any
completed archive or task status update and identifies the object to verify.

## Dates and time zones

Clockify reads a time-entry list window as a **wall clock in the caller's time zone**
(the zone of the account whose key makes the call), not as the UTC instant the `Z` suffix
denotes. The listed user's zone has no effect. A window with a numeric offset is turned
into UTC first and then read the same way ([API behavior](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#dates-and-time-zones)). On time-entry lists the start is
inclusive, the end is exclusive, and both are truncated to whole seconds. Three
consequences:

- **Whole days are correct.** `clockify_review_day` and `clockify_review_week`
  require both `start` and `end` for a custom range. By default they
  review the account's local day: they ask for it 14 hours wider on each side
  and keep the entries whose start instant falls inside it.
- **The default day is the account's today.** An omitted `date` / `week_start`
  resolves to today in the account's time zone (UTC when the zone is unknown).
- **Report bounds and results follow `timeZone`.** All five report tools pass
  the requested zone through without browser reinterpretation. Their
  `dateRangeStart`/`dateRangeEnd` values are read in that zone and results are
  rendered in it. Pass `"UTC"` for literal UTC bounds. Attendance uses an
  inclusive end instant; a whole UTC day ends at `23:59:59.999Z`, not the next
  midnight.
  The same instant is `2026-08-07T22:15:00Z` from the core host and
  `2026-08-08T10:15:00+12:00` from the reports host under `Pacific/Auckland` — a
  different calendar date, so never take a day by slicing a report timestamp.

An impossible day such as `2026-02-30` is rejected. It is not rolled forward.

## Resources and Prompts

The server exposes seven resources: six guide and diagnostic resources for
agent discovery, plus the Reports App:

- `clockify://guide/axioms` — product axioms and safety boundaries.
- `clockify://guide/workflows` — workflow-first guidance and tool sequencing.
- `clockify://guide/safety` — write-safety rules including dry_run and confirm_token.
- `clockify://guide/agent-mode` — when to use the read-only discovery tools.
- `clockify://guide/which-tool` — intent → first-tool decision tree across time tracking, billing, and admin.
- `clockify://mcp/doctor` — No-network diagnostics checklist for local readiness.
- `ui://clockify115/reports-dashboard` — self-contained Reports App resource.

The read-only `clockify_docs_search`, `clockify_operation_guide`, and
`clockify_sdk_snippet` tools help an agent pick the smallest correct SDK, CLI,
or MCP path before touching live data.

Prompts:

- `clockify-workflow-plan` — interactive workflow plan for time tracking and admin flows.
- `clockify-getting-started` — first-run setup walkthrough from API key and workspace to your first logged entry.

## Naming

Tools follow two grammars. **Workflow tools** read as action
verb-phrases (`clockify_log_work`, `clockify_review_day`,
`clockify_create_work_package`) so an agent picks them by intent.
**Domain tools** follow `clockify_<group>_<action>`
(`clockify_projects_create`, `clockify_entries_delete`) to mirror the
underlying Clockify resource. The workspace group also exposes `clockify_can` and
`clockify_apply_plan` for SDK operations spanning resources.

## Domain Tools

<!-- BEGIN generated:mcp-domain-tools -->
| Resource group | Count | Tools |
|---|---:|---|
| `clients` | 5 | list, get, create, update, delete |
| `projects` | 11 | list, get, create, update, delete, set_member_rate, memberships_list, memberships_update, estimates_update, templates_list, templates_mark |
| `tasks` | 6 | list, get, create, update, delete, set_rate |
| `tags` | 5 | list, get, create, update, delete |
| `entries` | 7 | list, get, get_many, log, update, delete, mark_invoiced |
| `timer` | 2 | start, stop |
| `invoices` | 14 | list, get, create, update, delete, update_status, import_time, info, items_list, items_add, items_delete, payments_list, payments_create, payments_delete |
| `expenses` | 10 | expense list/get/create/update/delete; category CRUD plus archive |
| `webhooks` | 7 | list, get, delivery_diagnose, create, update, delete, events |
| `custom_fields` | 7 | workspace CRUD plus project field list/update/remove |
| `time_off` | 18 | requests (incl. for another user), policies, balance reads/update, and balance assignments |
| `users` | 8 | list, member_profile_get, grant_role, revoke_role, set_status, set_member_rate, invite, member_profile_update |
| `scheduling` | 8 | assignments list/create/update/delete/copy plus publish and capacity |
| `reports` | 5 | summary, detailed, weekly, attendance, expense |
| `shared_reports` | 5 | list, view, create, update, delete |
| `groups` | 8 | CRUD plus membership tools |
| `holidays` | 5 | list/create/update/delete |
| `approvals` | 6 | list, submit, submit with type, submit for user with type, update state, resubmit |
| `audit_log` | 1 | search |
| `entity_changes` | 1 | list (experimental, changeType-routed) |
| `workspace` | 3 | settings, clockify_can (read-only), clockify_apply_plan (confirmation required) |
<!-- END generated:mcp-domain-tools -->

## Result Envelope

Every tool returns JSON in both `content[0].text` and
`structuredContent`. Every advertised tool carries a compact output schema requiring `ok` and `action`. The server validates successful structured results against the complete envelope.

Invalid arguments return `isError: true`, `ok: false`, and `error.code` set to
`invalid_request` on direct and executor calls. The message identifies the
fields and recovery points to the target’s schema in `clockify_tools_search`.
All listed and search-returned input schemas are fully inlined.

After a possibly committed write, recovery sets `retryable: false` and asks
the caller to read the affected state before repeating the operation.
Multi-step receipts retain acknowledged changes, including a stopped timer
or an archived object. Scheduling create and copy receipts list every distinct
created assignment ID. When create succeeds but the publish response is lost,
the tool reads back the assignments. If publication cannot be verified,
`meta.published` is `"unknown"` and the next step is verification.

The curated `clockify_shared_reports_view` accepts `JSON_V1` and `JSON`.
For a PDF or spreadsheet, use the corresponding exact API operation. It returns
the file as an embedded resource, up to 1 MiB.

Success:

```json
{
    "ok": true,
    "action": "clockify_create_work_package",
    "entity": "work_package",
    "ids": { "workspaceId": "...", "projectId": "...", "taskId": "..." },
    "data": {},
    "meta": { "workspaceId": "..." },
    "changed": {
        "created": [{ "type": "project", "id": "...", "name": "Website" }],
        "reused": [{ "type": "tag", "id": "...", "name": "Deep Work" }]
    },
    "next": [
        {
            "tool": "clockify_log_work",
            "args": { "project_id": "...", "task_id": "..." },
            "reason": "Log finished work against this package."
        }
    ]
}
```

Name resolution (`clarification`): when a name is passed where a
user/group/project id is expected and it is ambiguous or unknown, the
tool returns a success-shaped receipt that asks for disambiguation
instead of calling Clockify. `candidates` carries the real ids the
agent should pick from.

```json
{
    "ok": true,
    "action": "clockify_groups_add_member",
    "clarification": {
        "question": "Multiple users match \"Bob\". Which one?",
        "field": "userId",
        "candidates": [
            { "type": "user", "id": "...", "name": "Bob Lee" },
            { "type": "user", "id": "...", "name": "Bob Ng" }
        ]
    }
}
```

Recoverable error (API failures also include optional HTTP `status` and numeric
Clockify `serverCode` when present):

```json
{
    "ok": false,
    "action": "clockify_log_work",
    "error": { "code": "invalid_request", "message": "end is required" },
    "recovery": {
        "hint": "Check entry, project, task, tag, and time fields; use returned IDs or exact names.",
        "tool": "clockify_review_day"
    }
}
```

Stable error codes:

| Code | Meaning |
|---|---|
| `invalid_request` | Local validation or Clockify 400. |
| `auth_or_permission` | Clockify 401/403. |
| `feature_unavailable` | Plan-gated feature, disabled workspace setting (e.g. Original time view, Breaks, rates), or plan quota (codes 4000, 4033, 40999). |
| `not_found` | Missing ID or unresolved exact match. |
| `conflict` | Clockify 409. |
| `rate_limited` | Clockify 429. |
| `clockify_upstream_error` | Clockify 5xx. |
| `connection_error` | Could not reach Clockify before any HTTP response (network/DNS/TLS), or a write's timeout fired after Clockify answered 2xx (`status` set; read back before repeating). |
| `aborted` | The caller cancelled the request. |
| `rate_limited_retry_after` | Clockify 429 that named a `Retry-After` / `X-RateLimit-Reset` window. |
| `addon_token_restricted` | Add-on-token 401 on an endpoint outside the token's allowed surface. |
| `active_resource_delete_blocked` | Clockify 400 refusing a bare DELETE of an active project, task, client, expense category, or time-off policy. |
| `manual_time_tracking_disabled` | Workspace enforces Force timer (`STOPWATCH_ONLY`, 403 code 4030). |
| `entry_locked` | Time entry or expense falls inside a locked period (403 codes 1003 / 1006). |
| `role_access_restricted` | A name lookup needs a list the role may not read; the recovery names the workspace switch and who can change it. |
| `entry_approved` | Time entry falls inside an approved timesheet period (403 code 4005, every role); the approval must be withdrawn first. |
| `error` | Unknown local/runtime error. |
| `setup_required` | Server started without `CLOCKIFY_API_KEY` / `CLOCKIFY_WORKSPACE_ID`. |

The generated registry ([`docs/error-codes.md`](../docs/error-codes.md)) is the full list.

## Telemetry

`loadContext()` accepts SDK `composedFetch` hooks, so hosted callers or
tests can wire OpenTelemetry without forking the MCP server:

```ts
import { buildServer } from "@apet97/clockify115-mcp/server";
import { loadContext } from "@apet97/clockify115-mcp/client";
import { otelHooks } from "@apet97/clockify115-sdk/otel-hooks";

const ctx = loadContext(process.env, {
    hooks: otelHooks({
        startSpan: (name, attrs) => tracer.startSpan(name, { attributes: attrs }),
    }),
});

const server = buildServer(ctx);
```

## Check the tool count

```sh
clockify115-mcp <<<'{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}' \
  | jq '.result.tools | length'
```

The default list contains 25 advertised tools. Full mode lists all 167.
Direct and delegated confirmation tokens are interchangeable for the same
target, workspace and arguments within the same confirmation store.

## License

MIT
