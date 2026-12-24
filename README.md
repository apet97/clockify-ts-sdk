# Clockify for TypeScript

Call the [Clockify](https://clockify.me/) API from TypeScript, a shell or an AI agent. Start with a
[read-only SDK call](#sdk), or [run an example without a Clockify account](#offline-examples).

[TypeScript reference](https://apet97.github.io/clockify-ts-sdk/) ·
[API behavior reference](https://apet97.github.io/clockify-ts-sdk/behavior/) ·
[Examples](./examples/README.md) · [Documentation](./docs/README.md)

| Package | What you get |
|---|---|
| [`@apet97/clockify115-sdk`](./wrapper/README.md) | Typed requests and responses for all 175 Clockify API operations in the [catalog](./docs/openapi-operations.md), plus workspace workflows. |
| [`@apet97/clockify115-cli`](./cli/README.md) | 88 CLI commands for timers, projects, reports, invoices, batch jobs and more. |
| [`@apet97/clockify115-mcp`](./mcp/README.md) | 167 MCP tools for agents, with a read-only mode and previews for sensitive changes. |
| [`@apet97/clockify115-testkit`](./testkit/README.md) | A Clockify emulator with a virtual clock, seeded workspaces, a local HTTP server and cassette replay. |

> This is an unofficial, community-built project. It is not affiliated with, endorsed by or
> sponsored by CAKE.com or Clockify. “Clockify” is a trademark of CAKE.com. See [NOTICE.md](./NOTICE.md).

## SDK

Use Node.js 22.13 or newer. The SDK supports ESM and CommonJS.

```sh
npm install @apet97/clockify115-sdk
```

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout, then `npm install` the `.tgz` files (with `-g` for the CLI or MCP server, together with the SDK file).

### Your API key and workspace

1. Generate an API key in Clockify under **Profile settings → API**.
2. Put the key in the `CLOCKIFY_API_KEY` environment variable. Keep it out of source files, logs and chat.
3. Set `CLOCKIFY_WORKSPACE_ID` to the 24-character ID after `/workspaces/` in the Clockify URL.
4. For a regional endpoint, read the [routing options](./wrapper/README.md#service-routing) first.

Save this as `projects.mjs` and run `node projects.mjs`. It reads one page of active projects
and prints counts, not project names.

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
A full page can be the last one, so the
[pagination helper](./wrapper/README.md#pagination) follows the `Last-Page` header when Clockify sends it.
See also [typed errors](./wrapper/examples/typed-errors.ts),
[webhook verification](./wrapper/examples/verify-webhook.ts) and the other
[TypeScript examples](./wrapper/examples/README.md).

### Common workflows

| Job | Where to start |
|---|---|
| Log a shift or run a timer | [Workspace intents](./docs/intents.md) resolve names and local times across daylight saving changes, and return the resolved IDs and warnings. |
| Edit one field | [Safe updates](./wrapper/README.md#safe-updates) keep the fields that Clockify resets when an update leaves them out. |
| Stay within the plan, settings and role | [`planGuard` and `checkRole`](./wrapper/README.md#plan-and-role-checks) refuse a call before it is sent, or give the [measured answer for each role](./docs/roles-and-permissions.md). [Capabilities](./docs/capabilities.md) explain the evidence. |
| Survive rate limits | `runWrite` sends a write again only after Clockify's own 429 refusal, up to 10 times. See [retries](./wrapper/README.md#after-a-write-is-answered-429). |
| Review an import | [`ws.plan()`](./docs/plan.md) shows the diff and writes nothing. `ws.apply()` takes a mutation budget and records outcomes. A durable journal resumes after a restart. |
| Check time and money | [Report queries](./docs/report-query.md) compare elapsed time, earnings, cost and profit. Clockify's totals do not always count the same time: see [investigate differences](./docs/report-query.md#investigate-differences). [Domain types](./docs/domain.md) tell IDs, durations and money units apart. |
| Test an integration | [Emulate a workspace](./docs/testkit.md#emulate-a-workspace) with roles, plan limits, delayed reads and webhook retries. See the [agreement with live recordings](./docs/emulator-agreement.md). |
| React to changes | [`ws.changes()`](./docs/changes.md) saves a cursor and recovers a missed webhook. |
| Keep a local copy | [Workspace sync](./docs/sync.md) mirrors eight collections in SQLite or PostgreSQL. |
| Feed Excel or Power BI, import from another tracker, or add a page inside Clockify | The [add-on kit](https://github.com/apet97/addon-ts-sdk) has add-ons that you host yourself: [data feeds](https://github.com/apet97/addon-ts-sdk/tree/main/examples/data-feeds), [CSV import](https://github.com/apet97/addon-ts-sdk/tree/main/examples/csv-time-import) and [migration](https://github.com/apet97/addon-ts-sdk/tree/main/examples/migration-kit). |

The [cookbook](./docs/cookbook.md) has short recipes, and [recipes](./docs/recipes.md) has a complete
webhook receiver, nightly export and bulk import. The [API notes](./docs/api-behavior.md) list what
Clockify was recorded to do.

## Offline examples

These examples run from a checkout of this repository and need no Clockify key.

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

| Example | What it shows |
|---|---|
| [`twin.mjs`](./examples/twin.mjs) | The quickstart without a key. |
| [`plan.mjs`](./examples/plan.mjs) | An import stops after five of twelve entries. A new client opens the [SQLite journal](./examples/plan-journal.mjs), skips those five and creates the other seven, and no create twice. |
| [`emulator.mjs`](./examples/emulator.mjs) | A webhook arrives before the tag is readable, the clock advances and a required description is checked. |
| [`changes.mjs`](./examples/changes.mjs), [`emulator-changes.mjs`](./examples/emulator-changes.mjs) | The change feed resumes from its cursor. The second one gets a tag by webhook and finds the rename and deletion by reconciliation. |
| [`report-measures.mjs`](./examples/report-measures.mjs) | A recorded report where the earned and cost views count different time, a two-currency report and four rounding settings. |
| [`capability-evidence.mjs`](./scripts/capability-evidence.mjs) | The recorded contexts and source rows of an action. Pass a `context` to `canPerform("projects.create", context)`. |

The twin is the testkit's in-memory Clockify emulator. Pass its `fetch` to the client:

```js
import { createClockifyClient } from "@apet97/clockify115-sdk";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";

// No rate limit: the twin's clock stands still, so 20 requests would be the limit of the whole script.
const local = createClockifyEmulator({ rateLimit: false });
const ws = createClockifyClient({ apiKey: "offline", fetch: local.fetch }).workspace(local.workspaceId);
console.log((await ws.projects.list({ archived: false })).length);
```

Run your scripts inside the checkout (its root resolves both packages), or install the packages
elsewhere. For a request that the twin has no recording or model for, it answers HTTP 501
`emulator_unknown`. The [testkit guide](./docs/testkit.md) shows how to build fixtures. The mock
server covers part of the API and cannot establish permissions on a real workspace. The
[behavior report](https://apet97.github.io/clockify-ts-sdk/behavior/emulator/) shows where the
testkit and Clockify agree and differ.

Keep plans, receipts and workspace copies private. Review a recording before you share it:
redaction can leave dates and amounts.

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

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout, then `npm install` the `.tgz` files (with `-g` for the CLI or MCP server, together with the SDK file).

For a [batch](./docs/plan.md), `clk115 plan @changes.json` gives a read-only preview. Save the full
JSON privately. `clk115 apply` checks the plan, a mutation budget and a persistent journal before it
writes. The [CLI guide](./cli/README.md) covers profiles, timers, batches and the output formats.
On macOS, or on Linux with Secret Service, `clk115 auth login` stores the key in the OS keychain.

## MCP server for AI agents

For Claude Code on your computer, give the server process `CLOCKIFY_API_KEY` and
`CLOCKIFY_WORKSPACE_ID`. To block writes, set `CLOCKIFY_MCP_READ_ONLY=true` there.

```sh
npm install --global @apet97/clockify115-mcp
claude mcp add --transport stdio clockify -- clockify115-mcp
```

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout, then `npm install` the `.tgz` files (with `-g` for the CLI or MCP server, together with the SDK file).

- Ask the agent to call `clockify_status`, then to find a tool with `clockify_tools_search`. The server lists a small set of tools and makes the others searchable.
- With writes on, a routine change runs in one call. A business, privileged or destructive write needs a preview (`dry_run: true`) and a second call with the returned `confirm_token`. If the host can show a question, it asks you before a delete or a privileged write.
- `clockify_can` gives the same evidence as `clk115 can`. `clockify_plan_change` with `changes` gives an SDK diff. Review the values and unknown permissions before you preview `clockify_apply_plan`.

The [MCP guide](./mcp/README.md) covers the Claude Desktop bundle and the tool catalog. See the
[host guide](./docs/mcp-host-compatibility.md) for Codex, Cursor and VS Code, and
[remote operations](./docs/mcp-remote-operations.md) to host the HTTP service yourself. The
[Claude Code plugin](./cli/README.md#agent-skills) connects a CLI profile to the MCP server and adds
skills for the SDK, CLI and server.

## When something goes wrong

Look up an error and its recovery in the [troubleshooting guide](./docs/troubleshooting.md). In a
[bug report](https://github.com/apet97/clockify-ts-sdk/issues), give the package version and a small
reproduction without credentials or workspace data.

## Development

You need Node 22.13 or newer and Make. `npm run verify:full` also needs Java 11 or newer and the TLC jar: `node formal/verify.mjs` prints the command that installs the jar. You need no Docker and no Clockify credentials.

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
[AGENTS.md](./AGENTS.md) has the rules on secrets, live calls, generated files and delivery.

To trace a behavior to its recording, run `npm run model:explain -- updateProject.omit.billable`, or
give an action such as `projects.create`. The [behavior model guide](docs/behavior-model.md) explains
the evidence labels. [Twin baseline and API contract comparison](docs/maintainers/twin-and-spec.md)
covers `npm run twin:baseline` and `npm run spec:decompose`.

Issues and pull requests are welcome. Report a security issue as [SECURITY.md](./SECURITY.md)
describes, not in a public issue.

## License

[MIT](./LICENSE)
