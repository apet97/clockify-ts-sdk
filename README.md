# Clockify for TypeScript

Use the [Clockify](https://clockify.me/) API to track time, check report totals against individual
entries, or resume an import after a crash. Start with a [read-only SDK call](#sdk) or
[try the recovery example without a Clockify account](#offline-examples).

[TypeScript reference](https://apet97.github.io/clockify-ts-sdk/) ·
[Generated API behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/) ·
[Examples](./examples/README.md) · [Documentation](./docs/README.md)

| Package | What you get |
|---|---|
| [`@apet97/clockify115-sdk`](./wrapper/README.md) | Typed requests and responses for all 175 Clockify API operations in the [catalog](./docs/openapi-operations.md), plus workspace workflows. |
| [`@apet97/clockify115-cli`](./cli/README.md) | 87 CLI commands for timers, projects, reports, invoices, batch jobs and more. |
| [`@apet97/clockify115-mcp`](./mcp/README.md) | 167 MCP tools for agents, with a read-only mode and previews for sensitive changes. |
| [`@apet97/clockify115-testkit`](./testkit/README.md) | A Clockify emulator with a virtual clock, seeded workspaces, a local HTTP server and cassette replay. |

> This is an unofficial, community-built project. It is not affiliated with, endorsed by or
> sponsored by CAKE.com or Clockify. “Clockify” is a trademark of CAKE.com. See [NOTICE.md](./NOTICE.md).

## SDK

Use Node.js 22.13 or newer. The SDK supports ESM and CommonJS.

```sh
npm install @apet97/clockify115-sdk
```

### Your API key and workspace

1. Generate an API key under **Profile settings → API** in Clockify. Supply it through
   `CLOCKIFY_API_KEY` in the process environment. Keep it out of source files, logs and chat.
2. Set `CLOCKIFY_WORKSPACE_ID` to the 24-character ID after `/workspaces/` in the Clockify URL.
   If your workspace uses a regional endpoint, check the [routing options](./wrapper/README.md#service-routing) first.

Save this as `projects.mjs` and run `node projects.mjs`. It reads one page of active projects
and prints counts without exposing project names.

```js
import { createClockifyClient } from "@apet97/clockify115-sdk";

const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
if (!workspaceId) throw new Error("Set CLOCKIFY_WORKSPACE_ID");

const client = createClockifyClient();
const ws = client.workspace(workspaceId);
const projects = await ws.projects.list({ archived: false, "page-size": 50 });
console.log({
    onThisPage: projects.length,
    billable: projects.filter((project) => project.billable).length,
});
```

To read every page, use `ws.iterProjects({ archived: false })` in a `for await...of` loop.
Clockify can return a short page in the middle of a list, so the
[pagination helper](./wrapper/README.md#pagination) follows the `Last-Page` header when available.
The [TypeScript examples](./wrapper/examples/README.md) also cover
[typed errors](./wrapper/examples/typed-errors.ts) and [webhook verification](./wrapper/examples/verify-webhook.ts).

### Common workflows

| Job | Where to start |
|---|---|
| Log a shift or run a timer | [Workspace intents](./docs/intents.md) resolve names, handle local times across daylight saving changes and return a receipt with the resolved IDs and warnings. |
| Edit one field | [Safe updates](./wrapper/README.md#safe-updates) read the current record, carry every field Clockify resets when an update leaves it out (projects, tags, clients, tasks, time entries, expenses, recurring assignments, shared reports) and stop if a required value is missing. Project memberships keep the existing members unless you pass `replace: true`. |
| Stay within the plan, settings and role | [`planGuard`](./wrapper/README.md#plan-and-role-checks) refuses a call the workspace plan or settings would refuse before it is sent, including a timer Clockify could not stop because a required field is missing. `checkRole` gives the [measured answer for each role](./docs/roles-and-permissions.md). |
| Survive rate limits | `runWrite` resends a write only after Clockify's own 429 refusal, which comes before the write is applied: after `Retry-After` or 1 s doubling to 10 s with jitter, up to 10 times, with a lease check before each resend. Other 429s, timeouts and 5xx are never resent. See [Retries](./wrapper/README.md#after-a-write-is-answered-429). |
| Review an import | [`ws.plan()`](./docs/plan.md) shows the diff without writing. `ws.apply()` takes a mutation budget and records outcomes. Use a durable journal to resume across restarts. |
| Check time and money | [Report queries](./docs/report-query.md) stream entries, check elapsed time and compare earnings, cost and profit within each currency. [Domain types](./docs/domain.md) distinguish IDs, durations and monetary units. |
| Test an integration | [Emulate a workspace](./docs/testkit.md#emulate-a-workspace) with role restrictions, delayed reads and webhook retries. The twin follows the plan matrix, answers each role from the measured role table, refuses writes past the measured input limits with Clockify's text, issues add-on tokens as measured (a new `addonId` on reinstall) and redelivers webhooks on the measured schedule ([testkit changelog](./testkit/CHANGELOG.md)). Check [agreement against live recordings](./docs/emulator-agreement.md). |
| React to changes | [Stream changes with `ws.changes()`](./docs/changes.md), save a cursor and recover after a missed webhook. |
| Keep a local copy | [Workspace sync](./docs/sync.md) mirrors eight collections in SQLite or PostgreSQL. Verified webhooks trigger refreshes and reconciliation repairs missed changes. |

Browse the [SDK cookbook](./docs/cookbook.md) for short recipes or follow a complete
[webhook receiver, nightly export or bulk import](./docs/recipes.md).

### Recorded API behavior

For the [same two entries](./spec/evidence/cassettes/elevation/reports-measures-comparison-20261213080752382.json),
Clockify reported **one billable hour** when asked for earnings and **zero billable hours**
when asked for cost or profit. All three monetary totals agreed with the entry rates.
The SDK [checks time and money separately](./docs/report-query.md#investigate-differences)
so the discrepancy stays visible. Explore the [behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/)
and [API notes](./docs/api-behavior.md) for more recorded cases.

To refuse a call the plan or settings would refuse, before sending it:

```js
import { PlanUnavailableError, planGuard } from "@apet97/clockify115-sdk";

const guard = planGuard(client, workspaceId);
try {
    await guard.call("invoices.list", {});
} catch (error) {
    if (error instanceof PlanUnavailableError) console.log(error.requiredPlan, error.recovery);
    else throw error;
}
```

To check access before creating a project, continue the quickstart with the caller’s known role.
`withSettings` reads the workspace once. The subsequent lookup runs locally and creates nothing.

```js
const member = await ws.withSettings("member");
const decision = member.can("projects.create");
console.log(decision.status, decision.evidence, decision.recovery);
if (decision.status === "unknown") console.log(decision.match.blockedSettings);
```

SDK 0.12 uses [recorded requests](./docs/workspace-evidence.md) from four API-key roles.
Trial observations apply to Pro and to the same features on Enterprise. Region controls
routing. The SDK ignores a setting only where a four-role comparison supports it.
Missing evidence leaves the result `unknown`.

On any recognized plan the SDK can explain a missing feature. For example,
`canPerform("invoices.create", { plan: "BASIC" })` returns `restricted` and points to
Standard. A documented role rule also needs a matching recording. Clockify still decides
each request. See [how to describe the target and read the evidence](./docs/capabilities.md)
and [which permissions depend on the role](./docs/roles-and-permissions.md).

## Offline examples

Build the SDK and testkit from a checkout of this repository. These examples need no Clockify key.

```sh
npm ci
make sdk-codegen
npm run build -w wrapper
npm run build -w testkit
node examples/twin.mjs
node examples/plan.mjs
node examples/emulator.mjs
node examples/changes.mjs
node examples/emulator-changes.mjs
node examples/report-measures.mjs
node scripts/capability-evidence.mjs projects.create member
```

- The [twin example](./examples/twin.mjs) is the quickstart above without a key. The twin is the
  testkit's in-memory Clockify emulator; pass its `fetch` to the client:

  ```js
  import { createClockifyClient } from "@apet97/clockify115-sdk";
  import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

  const local = createClockifyEmulator();
  const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch }).workspace(local.workspaceId);
  console.log((await ws.projects.list({ archived: false })).length);
  ```

  Save scripts in this checkout (the root resolves both packages), or `npm install` the packages
  elsewhere. A request the twin has no recording or model for answers HTTP 501 `emulator_unknown`.
- The [import example](./examples/plan.mjs) stops after five of twelve entries. A new client
  reopens the [SQLite journal](./examples/plan-journal.mjs), skips those five and creates the
  remaining seven. The example checks that the local server received exactly twelve creates.
- The [emulator example](./examples/emulator.mjs) receives a webhook before a tag is readable,
  advances the clock and checks a required description. The [searchable report](https://apet97.github.io/clockify-ts-sdk/behavior/emulator/)
  shows where the testkit agreed with Clockify and links to the requests that differed.
- The [change feed example](./examples/changes.mjs) closes SQLite after one event and resumes from
  its cursor. The [emulator version](./examples/emulator-changes.mjs) receives a tag creation by
  webhook and discovers the rename and deletion during reconciliation.
- The [report example](./examples/report-measures.mjs) replays the time discrepancy above,
  a two-currency report and four rounding configurations.
- The [evidence lookup](./scripts/capability-evidence.mjs) prints recorded contexts and source
  rows. Use a case’s `context` in `canPerform("projects.create", context)` to repeat the lookup locally.

Use the [testkit guide](./docs/testkit.md) to build your own fixtures. The mock covers a subset
of the API and cannot establish permissions on a real workspace. Keep plans, receipts and workspace
copies private. Review recordings before sharing them. Redaction can leave dates and amounts intact.

## CLI

With the same environment variables, try these read-only commands.

```sh
npm install --global @apet97/clockify115-cli
clk115 status
clk115 can projects.create --json
clk115 projects list --limit 5 --json
clk115 reports summary --period this_month
clk115 operations show timeEntries.create
```

Use `clk115 plan @changes.json` for a read-only preview of a [batch](./docs/plan.md).
Save the full JSON privately. `clk115 apply` checks the plan, a mutation budget and a
persistent journal before writing.

The [CLI guide](./cli/README.md) covers profiles, timers, batches and table, JSON, NDJSON and
CSV output. On macOS or Linux with Secret Service, `clk115 auth login` can store the key in
the OS keychain.

## MCP server for AI agents

For a local Claude Code setup, give the server process `CLOCKIFY_API_KEY` and
`CLOCKIFY_WORKSPACE_ID`. Set `CLOCKIFY_MCP_READ_ONLY=true` in that process to block writes.

```sh
npm install --global @apet97/clockify115-mcp
claude mcp add --transport stdio clockify -- clockify115-mcp
```

Ask the agent to call `clockify_status`, then find a workflow with `clockify_tools_search`.
By default the server lists a small set of tools and makes the rest discoverable through search.
With writes enabled, routine changes can run in one call. Business, privileged and destructive
writes require a preview with `dry_run: true` and a second call with the returned `confirm_token`.

Use `clockify_can` to inspect the same evidence as `clk115 can`. Pass `changes` to
`clockify_plan_change` for an SDK diff. Review the values and any unknown permissions
before previewing `clockify_apply_plan`. A free-text goal gives offline suggestions only.

The [MCP guide](./mcp/README.md) covers the Claude Desktop bundle and tool catalog.
See the [host guide](./docs/mcp-host-compatibility.md) for Codex, Cursor and VS Code,
or [remote operations](./docs/mcp-remote-operations.md) to self-host the HTTP service.
The [Claude Code plugin](./cli/README.md#agent-skills) connects a CLI profile to the MCP
server and adds skills for the SDK, CLI and server.

## When something goes wrong

Use the [troubleshooting guide](./docs/troubleshooting.md) to look up an error and its recovery
steps. For a [bug report](https://github.com/apet97/clockify-ts-sdk/issues), include the package
version and a minimal reproduction with credentials and workspace data removed.

## Development

You need Node 22.13 or newer and Make. Nothing here needs Docker or Clockify credentials.

```sh
git clone https://github.com/apet97/clockify-ts-sdk.git
cd clockify-ts-sdk
npm ci
make sdk-codegen        # generate the SDK core into wrapper/src/
npm run build           # build the four packages
npm run verify:quick    # while you edit: only what the changed files can affect
npm run verify:full     # before a push: every test, the contract gates and the formal models
```

`npm run proofs` lists every check with its purpose, and `make help` lists the Makefile targets.
[AGENTS.md](./AGENTS.md) has the rules: the limits on secrets and live calls, the generated files
and how a change is delivered.

Issues and pull requests are welcome. Report a security issue as [SECURITY.md](./SECURITY.md)
describes, not in a public issue.

To trace a behavior to a recording, run
`npm run model:explain -- updateProject.omit.billable`. Pass an action
such as `projects.create` for the wider view. The
[behavior model guide](docs/behavior-model.md) explains the evidence labels,
caller policies and limits on retrying a write.

[Twin baseline and API contract comparison](docs/maintainers/twin-and-spec.md) has the maintainer detail for `npm run twin:baseline` and `npm run spec:decompose`.

## License

[MIT](./LICENSE)
