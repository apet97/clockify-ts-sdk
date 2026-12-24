# @apet97/clockify115-mcp

The MCP server for Clockify, built on `@apet97/clockify115-sdk`. It needs Node.js `>=22.13.0`.

- **stdio** (`clockify115-mcp`) serves one user and one workspace, pinned by `CLOCKIFY_WORKSPACE_ID`.
- **Remote HTTP** (`clockify115-mcp-http`, self-hosted) takes each caller's Clockify API key over stateless HTTP. An
  internet-facing API-key deployment needs a TLS proxy with a rate limit per IP address.

The package ships 167 tools: 25 workflow, orientation and discovery tools, and 142 domain tools. The default list is
fixed. Call a listed workflow tool directly, or call `clockify_tools_search` with a task and then call the entry point
that it returns. For client setup and Reports App support, see the
[MCP host compatibility guide](../docs/mcp-host-compatibility.md).

## Install

```sh
npm i -g @apet97/clockify115-mcp
```

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout, then `npm install` the `.tgz` files (with `-g` for the CLI or MCP server, together with the SDK file).

This installs `clockify115-mcp`, `clockify115-mcp-http` and `clockify115-mcp-admin`. The package is unofficial and is
published under the personal `@apet97` scope.

For Claude Desktop, you can use a bundle instead. Open the `clockify115-mcp-<version>.mcpb` asset of the
[latest `mcp-v*` release](https://github.com/apet97/clockify-ts-sdk/releases), or run `npm ci && make sdk-codegen && make mcpb` in a clone. That writes
`mcp/clockify115-mcp-<version>.mcpb`. The bundle has only local stdio and the Reports App: no HTTP, admin, OAuth,
PostgreSQL or migrations. For remote mode, use the npm package or its source-built container image.

## Configure local stdio

To try the server without a Clockify account, run `node examples/serve.mjs` in a
[checkout](../examples/README.md#offline-workspace-examples) and give the server the three values that it prints.

You need two values:

- **API key:** Clockify -> Profile -> **API**.
- **Workspace ID:** the 24-character ID after `/workspaces/` in your Clockify URL.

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

`clockify115-mcp` must be on your `PATH`: install the package globally. Otherwise, set `command` to an absolute path, or
use `"command": "node", "args": ["/absolute/path/to/mcp/dist/index.js"]`. To check the setup, ask the assistant to call
`clockify_status`. It reports your user, your workspace and any running timer.

| Variable | Effect |
|---|---|
| `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID` | Required. |
| `CLOCKIFY_BASE_URL` | Only for mock/replay gateways and private test environments. |
| `CLOCKIFY_REGION` | `global`, `eu`, `us`, `uk`, `au` or `developer`. |
| `CLOCKIFY_SUBDOMAIN` | A workspace subdomain. It needs `CLOCKIFY_REGION` `eu`, `us`, `uk` or `au`. |
| `CLOCKIFY_MCP_TOOLS` | The listed tools: `lean` (default), `full`, or `lean` plus groups and categories. |
| `CLOCKIFY_MCP_READ_ONLY` | `true` removes every write. |
| `CLOCKIFY_MCP_UNATTENDED` | `true` for runs without a person: no question before a delete or a privileged write. |

- `CLOCKIFY_REGION` and `CLOCKIFY_SUBDOMAIN` do not go with `CLOCKIFY_BASE_URL`. Each region follows the base URLs in
  Clockify's [API docs](https://docs.clockify.me/#section/API-URLs). `global` and `developer` are checked live. For any
  other region the server prints a notice on stderr at startup.
- Code that calls `loadContext()` can accept a trusted non-Clockify HTTPS proxy with `allowNonClockifyHttpsHost: true`.
  Cleartext destinations that are not loopback stay rejected.

### Listed tools

- A selection such as `lean,reports,tags` adds direct tools. A bare name selects a category or a resource group.
  `group:reports` is the five report tools with the App, and `category:reports` adds shared-report management. The
  desktop bundle uses `lean,group:reports`. Lean clients can run the same reports through search.
- `clockify_tools_search` returns the risk, confirmation policy, input schema and entry point of each match: three matches
  by default, at most eight with `limit`. If a match has `describe`, search for that exact name to get its full schema.
  `more` holds the names of the next five tools, for a search without `limit`. Search for one by name to get its schema.
- Pass `{tool, arguments}` to `clockify_tools_read` or `clockify_tools_write`.
- A direct `tools/call` of a hidden tool fails with JSON-RPC error `-32602`, for example
  `Tool clockify_projects_list disabled`. Call `clockify_tools_read` with
  `{"tool":"clockify_projects_list","arguments":{}}`. Hidden writes use `clockify_tools_write` in the same way.
- `clockify_status`, `clockify_tools_search`, `clockify_tools_read` and `clockify_tools_write` have
  `_meta["anthropic/alwaysLoad"] = true`, so [Claude Code tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search)
  loads them first. `clockify_entries_list`, `clockify_reports_detailed` and `clockify_tools_read` raise its limit for a text
  result to 100,000 characters.
- HTTP uses the same `CLOCKIFY_MCP_TOOLS`. A host can add groups per request with `x-clockify-tool-categories`.

### Read-only mode

Set `CLOCKIFY_MCP_READ_ONLY=true` when a deployment must not change anything. Write tools are then absent from the list
and from search, and no result, guide or prompt names them. A call that reaches a write by another route is refused before
a request is sent. General advice on writes and the SDK and CLI examples stay. The accepted values are `true`, `false`,
`1`, `0`, `yes`, `no`, `on` and `off`. Any other value, also an empty one, stops the server from starting. The setting
applies to every caller of an HTTP deployment. It limits this server, not the API key, so use a key whose Clockify role
matches what the agent can do.

## Exact API operations

Search `clockify_tools_search` with an OpenAPI operation ID, a method and path, or a task that starts with `raw API`. Call
the result through `clockify_tools_read` or `clockify_tools_write` with `{tool, arguments}`. For example, search for
`getWorkspaceProjects` and pass `{"query":{"page-size":25}}` as the arguments. The server supplies the authorized
workspace. Account-level operations use the caller's credential.

- Every exact write needs `dry_run: true`. Check the method, host, path, query and body. Then send the same business
  arguments with the one-use `confirm_token`.
- Most `PUT` and four `PATCH` operations clear or reset what their body leaves out. The server sends the stored values
  again and lists them in the preview (`carried`). A warning names each other field that the call changes, such as the task
  of an entry that moves to another project. A membership list is the whole member set: `removed` lists who loses the
  project.
- The receipt's `data` holds a JSON response. A binary response is an embedded resource. A response over 1 MiB fails with
  an error that names its size.
- For `uploadImage`, give `body.filename`, `body.contentType` and `body.dataBase64`. For an expense attachment, give base64
  in the `body.file` string.
- `CLOCKIFY_MCP_TOOLS=full,group:api` lists all exact operations too. HTTP callers can ask for `group:api` in
  `x-clockify-tool-categories`.

## Reports App

Hosts that support MCP Apps show one self-contained time ledger for `clockify_reports_summary`,
`clockify_reports_detailed`, `clockify_reports_weekly`, `clockify_reports_attendance` and `clockify_reports_expense`.

- The resource is `ui://clockify115/reports-dashboard`, MIME type `text/html;profile=mcp-app`. It allows no external
  connections, resources or frames, asks for no host permissions and loads no external fonts or scripts.
- Its app-only data is at most 64 KiB. Hosts without Apps support still get the full text and structured receipt.
- Report amounts in the receipt are integer minor units, with `meta.amountUnit`, the currency and a major-unit total. The
  ledger shows major units with the currency code. Summary charts rank groups by time and by amount separately.
- The App only repeats those five reports. Detailed, attendance and expense pages have 50 rows, and a weekly regrouping
  keeps the week. Date changes, other report types, complex filters and save or share requests go back to the host with
  `sendMessage`. The App never calls Clockify or writes a shared report.
- A paged report fetches the App's page size only for a direct call from a host with UI. Other calls get the page that they
  ask for. No other tool has an App.
- Over HTTP, a client of an earlier protocol than 2026-07-28 gets the App data of a detailed, attendance or expense report
  only when the call gives `page` and `pageSize: 50`. The server cannot see there whether the host has a UI.

## Protocol

- The server speaks MCP `2026-07-28` with the v2 TypeScript server and Node packages and `@modelcontextprotocol/ext-apps`
  v2. stdio and HTTP also serve legacy clients.
- Cache hints (SEP-2549): `server/discover`, static prompts, static resource lists, guides and the App bundle are
  `public` for 300 s. `tools/list` is `private` for 300 s, or 0 ms when the request has `x-clockify-tool-categories`. Live
  `resources/read` is `private` for 0 ms.
- Remote HTTP declares `listChanged: false` and refuses `subscriptions/listen` in-band.

## Remote HTTP service

Install the package or link this checkout, which gives you two commands:

```sh
clockify115-mcp-http --help
clockify115-mcp-admin --help
```

Or run the container image, which Compose builds from a checkout. From the root of the repository:

```sh
docker compose -f deploy/mcp-remote/compose.yaml up -d --wait
curl --fail http://127.0.0.1:3000/readyz
```

- The default deployment takes `POST /mcp` with the caller's Clockify key in `Authorization: Bearer <key>` or `X-Api-Key`.
  Give the workspace in `X-Clockify-Workspace-Id` or `?workspace_id=<workspace>`.
- Each request gets a new SDK client and MCP context, and Clockify enforces the caller's permissions. Keep
  `CLOCKIFY_API_KEY` and `CLOCKIFY_WORKSPACE_ID` out of the service environment.
- API-key HTTP uses the global Clockify hosts only. For regional and subdomain accounts, use stdio. Keep
  `CLOCKIFY_REGION`, `CLOCKIFY_SUBDOMAIN` and `CLOCKIFY_BASE_URL` out of the service environment.
- API-key HTTP checks the key with `GET /user` before discovery or previews, and reuses a successful check for 60 seconds by
  default.
- Run the [single-service Compose deployment](../deploy/mcp-remote/compose.yaml) behind HTTPS, and monitor `GET /healthz`
  and `GET /readyz` with an allowed Host.
- A confirmation token expires after five minutes and lives on one replica. Send a caller's preview and confirmation to the
  same replica, or preview again.

For OAuth metadata, encrypted credentials and confirmations across replicas, set `CLOCKIFY_MCP_AUTH_MODE=oauth`. The
[remote operations guide](../docs/mcp-remote-operations.md) has deployment, client setup, proxy requirements, admin
procedures and rollback.

### Embed the server

```ts
import {
  createClockifyMcpHttpHandler,
  PrincipalNotProvisionedError,
} from "@apet97/clockify115-mcp/http";
```

- These imports start no process. An injected `resolveContext` can throw `PrincipalNotProvisionedError` to answer a
  sanitized 403. `ingressRequestIdFromAuth` from the same export correlates requests without the PostgreSQL or OAuth
  modules.
- For an explicit credential and route, call `createContext(ClockifyContextConfig)` from the `./client` export. Without
  request authorization, it behaves as local use does.
- `loadContext()` accepts SDK `composedFetch` hooks, for example OpenTelemetry:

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
| `clockify_start_work` | Start a running work timer. Ends the timer that runs. |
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
| `clockify_demo_cleanup` | Clean deterministic demo entries and objects of one run, or by prefix. |
<!-- END generated:mcp-workflow-tools -->

## Workflow Examples

### Check access and review a batch

Find `clockify_can` or `clockify_apply_plan` with `clockify_tools_search`. In lean mode, the returned entry point wraps the
arguments below. In full mode, call the tools directly.

`clockify_can` takes a dotted operation such as `projects.create` and optional `entity` facts. It reads the signed-in
caller, the workspace and the visible roles, and returns the SDK decision, grade, sources and match details. It does not
call the operation. A hidden or combined role can leave the answer unknown. A known plan exclusion still applies.
`clockify_status` and `clockify_doctor` use the same engine for common examples. Check the entity and the evidence of each
statement. Cached switches are for display only.

`clockify_plan_change` with a free-text `goal` suggests tools and calls nothing. With `changes`, it reads the workspace and
returns a diff. It writes nothing.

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

The [SDK planner](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/plan.md) creates, updates and deletes projects,
tasks, clients, tags and completed time entries. Give each change its own key: a key that was used for another
change in the session, or for one that was undone since, is refused. An update takes a record `path` and a `patch`. A
delete needs `path`. A task create also needs the parent project in `path`. An unknown permission stays uncertain.

1. Read `data.plan_id`, the caller, the diffs and the number of mutations. Resolve restrictions: a restricted batch has no
   apply step.
2. Preview `clockify_apply_plan` with the same `changes`, the `plan_id`, a `budget` and `dry_run: true`. The budget covers
   the whole plan. The suggested action uses the mutation count.
3. Review the preview. Then replace `dry_run` with the one-use `confirm_token`. The server checks the caller, the diff, the
   tool policy and the SDK restrictions again. If a record changed, plan again.
4. If execution stops, read `plan.results` and `changed` in the error. A `reconcile` step can have taken effect. Read the
   affected records before you make a new plan.

The SDK journal is in memory and belongs to the client. A new process or client, also each stateless request, can have a
new journal. A confirmation token stops the reuse of one preview. For a job that must restart, use
[CLI apply](https://github.com/apet97/clockify-ts-sdk/blob/main/cli/README.md#review-and-apply-changes) with a persistent
journal. Plans and previews hold workspace data: keep them private.

### Resolve work by name

CLI and MCP name lookups use the SDK's intent resolver. An exact ID avoids a name search. When a task list is closed, the
resolver reads the tasks of the parent project. A name that is only in time-entry history gives a clarification: check it
and pass the task ID. An incomplete or ambiguous search cannot create or change a record.

### Time tracking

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

One call per line:

```jsonl
{ "name": "clockify_start_work", "arguments": { "project": "Website", "description": "Bugfixing" } }
{ "name": "clockify_stop_work", "arguments": {} }
{ "name": "clockify_stop_work", "arguments": { "task": "Implementation", "description": "Done" } }
{ "name": "clockify_switch_work", "arguments": { "project": "API", "description": "Review" } }
{ "name": "clockify_review_day", "arguments": { "date": "2026-05-26", "include_entries": true } }
{ "name": "clockify_review_week", "arguments": { "week_start": "2026-05-26" } }
{ "name": "clockify_fix_entry", "arguments": { "entry_id": "ENTRY_ID", "new_description": "Corrected description" } }
```

### Preview and confirm

Each tool gives its risk class in `_meta["io.github.apet97.clockify115/risk"]` and its confirmation mode in
`_meta["io.github.apet97.clockify115/confirmation"]`. Reads and routine writes are one call. Business writes, external side
effects, privileged writes and destructive writes are two calls:

1. Call with `dry_run: true`.
2. Send the same business arguments with the `confirm_token`. It is short-lived, works once and runs the stored preview
   exactly. Direct and delegated calls can use each other's token for the same target, workspace and arguments, in the same
   confirmation store.

For a destructive or privileged write, the second call also asks the person, if the host supports MCP form elicitation: the
server shows the stored preview and waits for a yes. After a no or a closed question, the call answers `aborted`, nothing was
sent, and the token is used up. A host without elicitation keeps the two calls alone. For a run without a person, set
`CLOCKIFY_MCP_UNATTENDED=true`. See [which hosts can ask](../docs/mcp-host-compatibility.md#deletes-ask-you-in-a-host-that-can).

Some updates replace a whole record: an invoice, a webhook, a holiday, a time-off policy, an expense category, a project's
members or estimates, the archive step before a project, client or task delete, and the archive steps of
`clockify_demo_cleanup`. For these, the preview stores the full body and the record as read. The confirmed call reads the
record again. If someone changed it, also in a field that the call sets, nothing is sent and the call answers `conflict`:
run `dry_run` again. Clockify takes no version or `If-Match`, so a change between this read and the write is still lost.

A cancel stops the active Clockify request, and a multi-step tool sends no further request. A cancel before execution keeps
the token. After a confirmed write can have started, the token stays used: read the records back, then run a new `dry_run`.

```jsonl
{ "name": "clockify_invoice_client_work", "arguments": { "client": "Acme", "currency": "USD", "issued_date": "2026-05-26", "due_date": "2026-06-09", "dry_run": true } }
{ "name": "clockify_record_expense", "arguments": { "amount": 42.5, "category": "Travel", "project": "Website", "notes": "Taxi to customer site", "dry_run": true } }
{ "name": "clockify_request_time_off", "arguments": { "policy": "Vacation", "start": "2026-06-01", "days": 3, "note": "Family trip", "dry_run": true } }
{ "name": "clockify_schedule_work", "arguments": { "user": "alice@example.com", "project": "Website", "start": "2026-05-27", "end": "2026-05-31", "hours_per_day": 6, "dry_run": true } }
{ "name": "clockify_setup_webhook", "arguments": { "name": "Time entry audit", "url": "https://example.com/clockify", "webhook_event": "NEW_TIME_ENTRY", "dry_run": true } }
```

### Demo data

```jsonl
{ "name": "clockify_demo_seed", "arguments": { "run_id": "smoke" } }
{ "name": "clockify_demo_cleanup", "arguments": { "run_id": "smoke", "dry_run": true } }
{ "name": "clockify_demo_cleanup", "arguments": { "run_id": "smoke", "confirm_token": "TOKEN_FROM_PREVIEW" } }
```

`clockify_demo_seed` creates only objects with the run's prefix. `clockify_demo_cleanup` needs a preview token and declares
`destructiveHint:true`. The seed receipt gives the cleanup arguments for its day. A `run_id`
names one run; a `prefix` takes in every record whose name starts with it. Without bounds, cleanup scans the entries of the 30 UTC calendar days that end at tomorrow's midnight. One bound anchors that 30-day interval, and two bounds set the
range. If a delete fails, the receipt records each completed archive or task status update and names the object to check.

## Dates and time zones

Clockify reads the window of a time-entry list as a **wall clock in the caller's time zone** (the zone of the account whose
key makes the call), not as the UTC instant that `Z` means. The listed user's zone has no effect. A window with a numeric
offset is first turned into UTC. The start is inclusive, the end is exclusive, and both are cut to whole seconds. See
[API behavior](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/api-behavior.md#dates-and-time-zones).

- `clockify_review_day` and `clockify_review_week` need both `start` and `end` for a custom range. A plain
  date as `end` is the last day and counts. By default they review the account's local day: they ask for it 14 hours
  wider on each side and keep the entries that start inside it.
- Without `date` or `week_start`, the day is today in the account's time zone (UTC when the zone is unknown).
- The five report tools pass `timeZone` to Clockify unchanged. Clockify reads `dateRangeStart` and `dateRangeEnd` in that
  zone and renders the results in it. Pass `"UTC"` for literal UTC bounds.
- Attendance has an inclusive end instant: a whole UTC day ends at `23:59:59.999Z`, not at the next midnight.
- Never take a day by cutting a report timestamp. Under `Pacific/Auckland`, the core host gives `2026-08-07T22:15:00Z` and
  the reports host gives `2026-08-08T10:15:00+12:00` for the same instant.
- An impossible day such as `2026-02-30` is rejected. It does not roll forward.

## Resources and Prompts

| Resource | Content |
|---|---|
| `clockify://guide/axioms` | Product rules and safety limits. |
| `clockify://guide/workflows` | Workflow tools first, and tool order. |
| `clockify://guide/safety` | Write safety: `dry_run` and `confirm_token`. |
| `clockify://guide/agent-mode` | When to use the read-only discovery tools. |
| `clockify://guide/which-tool` | From an intent to the first tool. |
| `clockify://mcp/doctor` | Local readiness checks, with no network. |
| `ui://clockify115/reports-dashboard` | The Reports App. |

The prompts are `clockify-workflow-plan` (a plan for time tracking and admin tasks) and `clockify-getting-started` (from API
key and workspace to the first logged entry). Before live data, the read-only tools `clockify_docs_search`,
`clockify_operation_guide` and `clockify_sdk_snippet` help an agent choose the smallest correct SDK, CLI or MCP path.

## Naming

Workflow tools are verb phrases (`clockify_log_work`, `clockify_review_day`). Domain tools are
`clockify_<group>_<action>` (`clockify_projects_create`, `clockify_entries_delete`). The workspace group also has
`clockify_can` and `clockify_apply_plan`. `clockify_entity_changes_list` is experimental: its required `changeType` selects
one endpoint (created, updated or deleted) per call, and the response is returned unchanged with a warning, not merged into
an audit timeline.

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

Every tool returns JSON in `content[0].text` and in `structuredContent`, and has an output schema that requires `ok` and
`action`. The server validates successful structured results against the full envelope.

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

A `clarification` has the shape of a success but does nothing: a name is ambiguous or unknown.
Choose from the real IDs in `candidates`.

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

An API failure can also have the HTTP `status` and Clockify's numeric `serverCode`.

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

- Invalid arguments give `isError: true`, `ok: false` and `error.code: "invalid_request"`, on direct and delegated calls.
  The message names the fields, and `recovery` points to the schema in `clockify_tools_search`. All listed and returned
  input schemas are fully inlined.
- After a write that can have committed, `recovery.retryable` is `false`: read the state before you repeat the operation.
  A `connection_error` with a `status` means that the write timed out after Clockify answered 2xx.
- Multi-step receipts keep the acknowledged changes, such as a stopped timer or an archived object. Scheduling create and
  copy receipts list every created assignment ID. If the publish response is lost, the tool reads the assignments back. If
  it cannot verify the publication, `meta.published` is `"unknown"` and the next step is to check.
- `clockify_shared_reports_view` takes `JSON_V1`, `JSON` and `CSV`, which it returns as text of at most 1 MiB. For a PDF or spreadsheet, use
  the exact API operation, which returns an embedded resource of at most 1 MiB.

The error codes, their meanings and recovery are in [`docs/error-codes.md`](../docs/error-codes.md).

## License

MIT
