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
| Edit one field | [Safe updates](./wrapper/examples/safe-update.ts) read the current record, preserve fields a replacement would overwrite and stop if a required value is missing. |
| Review an import | [`ws.plan()`](./docs/plan.md) shows the diff without writing. `ws.apply()` takes a mutation budget and records outcomes. Use a durable journal to resume across restarts. |
| Check time and money | [Report queries](./docs/report-query.md) stream entries, check elapsed time and compare earnings, cost and profit within each currency. [Domain types](./docs/domain.md) distinguish IDs, durations and monetary units. |
| Test an integration | [Emulate a workspace](./docs/testkit.md#emulate-a-workspace) with role restrictions, delayed reads and webhook retries. Check [agreement against live recordings](./docs/emulator-agreement.md). |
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
node examples/plan.mjs
node examples/emulator.mjs
node examples/changes.mjs
node examples/emulator-changes.mjs
node examples/report-measures.mjs
node scripts/capability-evidence.mjs projects.create member
```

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

## Repository checks

Run `npm ci`, `make sdk-wrapper-build` and `npm run build` from the repository root
with Node 22.13 or newer and Make. Run `npm run proofs` to see the checks and
`npm run proofs:check` to confirm the listed commands exist. The latter checks
the list only. Run `npm run verify:testkit` for the emulator and
`npm run verify:contracts` for all contract gates.

To trace a behavior to a recording, run
`npm run model:explain -- updateProject.omit.billable`. Pass an action
such as `projects.create` for the wider view. The
[behavior model guide](docs/behavior-model.md) explains the evidence labels,
caller policies and limits on retrying a write.

Run `npm run twin:baseline:test` to check how recorded responses are scored.
A match requires the same HTTP status and retained response shape, including array
lengths and the type of every item. A missing recorded body earns no credit except
for a confirmed 204. A score describes the recorded fields only. The
recorder and operation determine the field vocabulary. Probe summaries such as
list lengths and report totals retain less evidence than full responses. An
unexpected field in the vocabulary counts as a difference, even when the probe
may have discarded that field. This makes the baseline conservative.
The local report lists shape differences as reason and JSON pointer pairs for
each unsealed reply. It splits pure extra-field mismatches at the last recorder
vocabulary change. These rows must also agree on HTTP status and on any recorded
code and Last-Page value. The summary lists files lacking extended keys as counts
by probe across the full inventory, without splitting by pool. The tag `after-unknown-outcome` identifies later requests in a recording
after a request without a recorded HTTP outcome. Neither diagnostic changes a score.
A missing settings profile, invalid UTC timestamp or invalid role makes the recording unusable and
stops measurement. A valid context the emulator cannot represent is a mismatch.
When a probe selected its own fixtures or the projection cannot be distinguished
from a fixture-specific one, the report marks that body as withheld. The status
still counts. A changed stored request is sent as recorded and flagged in the report.
A rewrite can earn a match only when its source citation shows that the body
was fixed before sending. Uncited or changed source lines cap an otherwise
matching row at `request-rewritten-by-probe`. Status or shape mismatches remain
mismatches. A recording outside the declared vocabulary stops the measurement.

When editing probes in `scripts/live`, check `scripts/twin/probe-writes.mjs`.
The baseline tests check its source locations for assignments to stored responses
and request bodies. Register each new projection, including its request selector,
or record why the regular projection still applies.

Run `npm run twin:baseline` to measure the emulator against the pinned corpus.
This offline command writes `output/twin-baseline.json` and a Markdown summary.
Exit zero means measurement finished. Exit 2 means a measurement error. The result always has `fidelityPass: false`.
The ceiling counts rows with independent evidence for status and shape.
[Baseline history](docs/twin-baseline-history.json) records the measurements,
input and output hashes, including the sealed pool counts. Reproduce each
measurement by running the command at its recorded commit. The output hash
covers the full JSON file including the final newline. Run
`npm run twin:baseline:history` on the preparation branch to repeat the current
measurement and compare its full JSON digest, sealed and total counts with the
latest entry. Add an entry after two identical runs at the commit that changed
the report. Verification leaves the tracked history unchanged. The original
decision used the first measurement. Later measurements excluded context
supplied by the reply itself, then bodies selected using probe fixtures.
The denominator includes historical HTTP statuses that lack concrete requests.
Owner workspace reads supply their own context and cannot earn credit. The
summary also shows how many would match including those reads, along with
error code and Last-Page disagreements. Held-out and unclassified pools report
counts only. For the other pools, the index is zero-based within each file. Each result names the status and
shape comparison, any withheld evidence, the emulator's evidence label and the
number of keys dropped from its response. No request or response bodies are saved.

Only a successful local POST returning 201 and a top-level ID can translate
a recorded ID in later calls. Profiles and roles change caller context on the
same workspace. Unsupported switches, including a changed primary owner profile,
count as mismatches. Default emulator fixtures can affect the starting state.
No recorded outcome supplies missing state after a mismatch.

### Inspect API contract changes

Run `npm run spec:decompose` at the repository root. The structural comparison
pairs the 175 operations in the pinned documents and writes
`output/spec-decompose.json` with both hashes, operation names and wire
differences grouped by official JSON pointer. A use records the local pointer
and the path in the normalized operation. A new parameter gets an append slot
after the existing parameters. Large objects are identified by canonical JSON
hash and byte length. Scalar choices stay explicit for set comparisons. The structural stage alone establishes no correction.
Each operation lists checked facets, unavailable reasons and violations for
both documents. Evidence for a change includes up to three recorded row
references per outcome. Counts cover all occurrences by row, including cases
where both documents failed. Historical rows only check status or code.
After the citable comparison, a separate scan counts checked facets on
each side per reserved row. Only aggregate counts for the two pools leave
the scan. A successful check under one contract never cancels a violation
under the other.

For each variant, `unseen` counts rows that did not exercise the changed
part. `noRows` marks an operation with no citable recordings. A regularity
requires at least one applicable row, with no counterexample. It is not a
server requirement. An example can support allowing a new representation
without making it the only valid one. Each local exception identifies the
helper or test and the missing probe in `spec/evidence/wire-sources.json`.
Provisional drops still require regeneration and consumer checks.

When more than 1,000 differences are undecided (deviations and provisional
drops), the same run also writes `output/spec-decompose-by-resource/`: one
file per resource, the first literal path segment after the workspace, with
each undecided difference and its uses, plus `index.json` with the counts.
A difference used by several resources appears under each, with `sharedWith`.
The split only regroups the report for independent source inspection; it
never changes a disposition.

Run `npm run spec:decompose:check` to compare a freshly computed report
with the totals and digests in `spec/evidence/wire-counts.json`. It also
checks a previous output file when present. The citable digest excludes
the reserved totals. Inspect the complete report before changing a pin.
Use `npm run model:test` for the offline comparison tests.

## License

[MIT](./LICENSE)
