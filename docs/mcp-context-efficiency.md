# Clockify MCP context cost

The default stdio and HTTP tool list is fixed. Use a workflow directly when it
fits. Otherwise search by task, then call the returned entry point. A hidden
target runs through `clockify_tools_read` or `clockify_tools_write` with
`{tool, arguments}`. Search returns exact input schemas, risk and confirmation
policy. Lower-ranked matches can carry a `describe` name when their schemas
would exceed the response budget. Search that exact name to fetch the schema.
The result envelope's `next.tool` always names the underlying target. Use the
appropriate executor for an unlisted next action.

| Legacy stdio listing | Tools | JSON-RPC bytes | Model-facing bytes | o200k proxy tokens |
|---|---:|---:|---:|---:|
| Previous default | 162 | 595,943 | 139,518 | 34,074 |
| Previous progressive | 23 | 80,782 | 16,134 | 3,920 |
| Lean default | 25 | 26,534 | 16,350 | 3,972 |
| Full | 165 | 199,003 | 131,360 | 32,394 |
| Lean with reports category | 35 | 57,950 | 43,476 | 11,194 |
| Desktop Reports App preset | 30 | 49,146 | 36,720 | 9,523 |

Lean saves 88.3% of model-facing definition tokens against the old default.
Full reduces wire bytes by 66.6%. Omitting the output schema would save a
further 126 bytes per legacy tool. Keeping a compact object schema lets clients
validate the two required envelope fields. Successful structured results
still undergo full server-side validation. The HTTP and modern-era measurements,
including the ten heaviest tools and timing distributions, are in the
[before/after receipt](mcp-context-benchmark.json).

## Choosing the surface

Set `CLOCKIFY_MCP_TOOLS=full` for direct access to the entire catalog. Use
`lean,<category-or-group>,...` for additions. The optional category setting on
stdio adds to that selection. Remote deployments use `CLOCKIFY_MCP_TOOL_CATEGORIES`
and callers can override that selection with `x-clockify-tool-categories`.
Search and invocation require no header changes, re-list or subscription.
The deprecated stdio discovery switch selects lean when true and full when
false. An explicit new selector wins.

The desktop bundle selects `lean,group:reports`. This adds the five UI-bearing
report tools. Bare `reports` and explicit `category:reports` also include the
five shared-report tools. Repeated input filters use local JSON Schema
references within each report definition. Hosts can resolve each schema on its own.

| Report tool | Before tokens | After tokens |
|---|---:|---:|
| `clockify_reports_attendance` | 1,702 | 1,297 |
| `clockify_reports_detailed` | 1,518 | 1,229 |
| `clockify_reports_summary` | 1,468 | 1,191 |
| `clockify_reports_weekly` | 1,489 | 1,142 |
| `clockify_reports_expense` | 951 | 692 |

The desktop preset fell from 12,756 to 9,523 definition tokens (25.3%).

Claude Code can defer MCP definitions. Status, search, read and write carry
`_meta["anthropic/alwaysLoad"] = true` so the host can present the entry points
upfront. The registry tests enforce the host limits of 63 characters per name and
4,096 per description or server instruction, and require a tool title.
[Claude Code tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search)

Only read targets can run through the auto-approvable read executor. The write
executor advertises destructive and open-world effects. The target owns the
scope check and confirmation. Preview and commit may use different entry
points within the same store. The token binds the target, workspace, business
arguments and risk. Outcomes retain the target name and carry `viaExecutor`
for delegated calls.

## Method and limits

Run `make mcp-context-benchmark` to measure the built server and
`make mcp-context-budget` to enforce the [limits](mcp-context-budget.json).
Every transport/era/surface profile has nine independent initialization and
list samples. HTTP uses the authenticated handler in-process. Timing includes
stdio child startup or HTTP handler construction. Byte counts measure compact
JSON-RPC payloads, excluding transport headers and framing. The model
projection is the JSON array of names, descriptions and input schemas. The
reviewer's baseline proxy counts and wire bytes reproduce exactly. UTF-8
projection byte counts differ by under 0.1%. To replay the old selectors, pass
`--baseline-dist /path/to/pristine/mcp/dist` to the benchmark script.

The npm build serializes the source server's input listings. Source tests derive
schemas on demand. The budget gate builds its own distribution, checks its
cache against the schema contract and compares complete serialized source
and packaged `tools/list` responses in both protocol eras.

The contract gate enforces tool counts, bytes, definition tokens, selection
recall and workflow costs. The receipt retains nine cold initialization and
list samples per profile. The performance tier checks the worst three-sample
median across the profiles, taking the best of three attempts when timing is
enforced. This review measured profile medians from 5 to 103 ms under load. The 140 ms
ceiling rounds the observed maximum plus 35% headroom to the next 10 ms. A crash still fails an attempt.

## Search quality and response cost

The original 66 development and 22 held-out labels are intact. The extension
adds 60 development and 20 held-out tasks written from the inventory. Labels
and splits preceded scoring. Ranking changes used development tasks and the
existing regression suite. “Before” uses the merged lean ranker on the same
labels. MRR includes ranks below five. Recall cells count successful tasks.

| Sample | Ranker | Recall@1 | Recall@3 | Recall@5 | MRR |
|---|---|---:|---:|---:|---:|
| Development (66) | Before | 50/66 | 63/66 | 66/66 | 0.853 |
| Development (66) | After | 54/66 | 65/66 | 66/66 | 0.898 |
| Held-out (22) | Before | 15/22 | 19/22 | 20/22 | 0.783 |
| Held-out (22) | After | 15/22 | 19/22 | 20/22 | 0.788 |
| Development (126) | Before | 94/126 | 117/126 | 124/126 | 0.838 |
| Development (126) | After | 108/126 | 125/126 | 126/126 | 0.921 |
| Held-out (42) | Before | 27/42 | 37/42 | 40/42 | 0.771 |
| Held-out (42) | After | 27/42 | 37/42 | 40/42 | 0.777 |

Actual compact `tools/call` results on the expanded splits include both the text
and structured payload. Sizes use the arithmetic mean and nearest-rank p95.
The receipt also records costs before the changes and on the original splits.

| Split | Limit | Mean bytes | p95 bytes | Mean proxy tokens | p95 proxy tokens |
|---|---:|---:|---:|---:|---:|
| Development | 3 | 6,713 | 19,772 | 1,591 | 4,896 |
| Development | 5 | 10,140 | 24,266 | 2,391 | 6,011 |
| Held-out | 3 | 6,793 | 13,848 | 1,608 | 3,318 |
| Held-out | 5 | 10,502 | 23,376 | 2,488 | 6,000 |

The default remains three. Five adds one successful development task and
raises mean response cost from 1,591 to 2,391 tokens. On the expanded
held-out split it adds three successful tasks at a mean cost of 880 more
tokens per search. The gate calls search with `limit` omitted and checks the
actual default recall on each split and cohort. An explicit `limit: 5` is
available when a caller needs more candidates.

Nine scripted local-mock workflows run on each surface. The previous progressive
client re-lists after search to obtain the new definitions. For a summary
report that took three calls and 45,698 discovery-overhead proxy tokens. Lean
uses two calls and 5,528 discovery-overhead proxy tokens. The receipt includes
per-job round trips, both directions of JSON-RPC traffic, search and executor
overhead, and model-facing definitions plus call traffic. Round trips count
tool calls after the initial list. Reads and writes must reach the expected
successful upstream method and route. Token counts are o200k_base proxies.
They exclude host tool formatting, conversation history and prompt-cache
accounting. Generated entity IDs and single-use tokens can cause small variations in workflow traffic. Actual model tokenizers and host behavior differ.

## Running the host comparison

From the repository root, set `BASELINE_DIST` to the previous release's built
`mcp/dist` directory and set `CLAUDE_MODEL` and `CODEX_MODEL` to model IDs
available in the respective hosts. Run the two commands on the same checkout.

```sh
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node mcp/scripts/host-benchmark.mjs --host claude --model "$CLAUDE_MODEL" --baseline-dist "$BASELINE_DIST" --tasks 24 --timeout-ms 120000 --compare-tool-search --output claude-host.json
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node mcp/scripts/host-benchmark.mjs --host codex --model "$CODEX_MODEL" --baseline-dist "$BASELINE_DIST" --tasks 24 --timeout-ms 120000 --output codex-host.json
```

Both commands select the same 24 prompts by a fixed seeded hash of the task
text. Each surface receives those prompts in the same order against fresh
sessions and loopback mocks. The baseline uses the supplied build's default
selector. Lean and full use the current build. For one surface, pass
`--surface baseline`, `--surface lean` or `--surface full`. Omit `--tasks`
to run the entire fixture.

Claude's six runs cross the three surfaces with tool search at the host default
and with `ENABLE_TOOL_SEARCH=false`. The harness includes the built-in
`ToolSearch` in both invocations because omitting it from `--tools` also
disables deferral. Provider and managed settings can affect whether deferral
is active. [Claude Code MCP tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search)

Each receipt includes the CLI version, date, build path, requested model and
model ID when the host emits it. Task rows record observed tools and delegated
targets, route outcomes, completion, elapsed time and reported token usage.
Missing host measurements are null. A matching selection, preview or request
for missing arguments can still yield an incomplete task. The offline fake-host
test exercises the harness. Model-host measurements require the reviewer run.
