# Clockify MCP context cost

The default stdio and HTTP tool list is fixed. Use a workflow directly when it
fits. Otherwise search by task, then call the returned entry point. A hidden
target runs through `clockify_tools_read` or `clockify_tools_write` with
`{tool, arguments}`. Search returns exact input schemas, risk and confirmation
policy. Lower-ranked matches can carry a `describe` name when their schemas
would exceed the response budget. Search that exact name to fetch the schema.
In a delegated call, `next.tool` is the matching executor with `{tool, arguments}`
for a hidden target. Call it as returned. A direct call names the underlying target.

| Legacy stdio listing | Tools | JSON-RPC bytes | Model-facing bytes | o200k proxy tokens |
|---|---:|---:|---:|---:|
| Previous default | 162 | 595,943 | 139,518 | 34,074 |
| Previous progressive | 23 | 80,782 | 16,134 | 3,920 |
| Lean default | 25 | 26,506 | 16,322 | 3,958 |
| Full | 165 | 205,572 | 137,929 | 33,752 |
| Full with exact API operations | 340 | 570,487 | 378,769 | 87,582 |
| Lean with reports category | 35 | 64,318 | 49,844 | 12,513 |
| Desktop Reports App preset | 30 | 55,584 | 43,158 | 10,856 |

Lean saves 88.4% of model-facing definition tokens against the old default.
Full reduces wire bytes by 65.5%. Omitting the output schema would save a
further 126 bytes per legacy tool. Keeping a compact object schema lets clients
validate the two required envelope fields. Successful structured results
still undergo full server-side validation. The HTTP and modern-era measurements,
including the ten heaviest tools and timing distributions, are in the
[before/after receipt](https://github.com/apet97/clockify-ts-sdk/blob/c7c9b5e9cd28fbbb0737864feb5bc981644f00fa/docs/mcp-context-benchmark.json)
of release 8.0.0.

## Choosing the surface

Set `CLOCKIFY_MCP_TOOLS=full` for direct access to the curated catalog. Use
`lean,<category-or-group>,...` for additions. The deprecated `CLOCKIFY_MCP_TOOL_CATEGORIES` setting adds groups on both transports.
HTTP callers can add groups to the deployment selection per request with
`x-clockify-tool-categories` (the header never removes a deployment-selected group).
Search and invocation require no header changes, re-list or subscription.
The deprecated `CLOCKIFY_MCP_DISCOVERY` switch selects lean when true and full when
false. An explicit new selector wins.

The exact API tier stays available through search and the two executors on every
surface. Use an operation ID or method and path to select it directly. Adding
`group:api` to the selector lists its schemas up front and increases the
definition cost shown above. Search results link curated tools to their exact operations.

The desktop bundle selects `lean,group:reports`. This adds the five UI-bearing
report tools. Bare `reports` and explicit `category:reports` also include the
five shared-report tools. Listings and search results inline the schemas they return so hosts can consume
tool parameters without resolving local references. The five report definitions retain
their shortened filter descriptions.

| Report tool | Local-reference tokens | Inline tokens |
|---|---:|---:|
| `clockify_reports_attendance` | 1,297 | 1,633 |
| `clockify_reports_detailed` | 1,229 | 1,515 |
| `clockify_reports_summary` | 1,191 | 1,422 |
| `clockify_reports_weekly` | 1,142 | 1,398 |
| `clockify_reports_expense` | 692 | 930 |

Inlining raised the desktop preset from 9,523 to 10,806 definition tokens, and later
description edits bring it to 10,856. Local-reference figures are from the `72e8318f`
receipt. The
report-tool and report-bearing preset ceilings reflect this interoperability cost.
The lean default still costs 3,958 tokens.

Claude Code can defer MCP definitions. Status, search, read and write carry
`_meta["anthropic/alwaysLoad"] = true` so the host can present the entry points
upfront. The registry tests enforce the host limits of 63 characters per name and
4,096 per description or server instruction, and require a title for each curated tool.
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

Fifteen interleaved stdio launches on one machine measured initialization
medians of 198 ms (lean) and 195 ms (full) on the base commit and 199 ms and
196 ms with the exact tier. Lean and full load the generated catalog on the
first search or exact call. `full,group:api` registers all 175 operations at
startup; the receipt records a 369 ms legacy-era stdio initialization median.

The npm build serializes the source server's input listings. Source tests derive
schemas on demand. The budget gate builds its own distribution, checks its
cache against the schema contract and compares complete serialized source
and packaged `tools/list` responses in both protocol eras.

The contract gate enforces tool counts, bytes, definition tokens, selection
recall and workflow costs. The receipt retains nine cold initialization and
list samples per profile. The performance tier checks the worst three-sample
median across the profiles, taking the best of three attempts when timing is
enforced. The original calibration measured profile medians from 5 to 103 ms under load. The 140 ms
ceiling rounds the observed maximum plus 35% headroom to the next 10 ms. A crash still fails an attempt.

## Search quality and response cost

The original 66 development and 22 held-out labels are intact. The extension
adds 60 development and 20 held-out tasks written from the inventory. Labels
and splits preceded scoring. Ranking changes mainly used development tasks and the
existing regression suite. The singular-entity rule cites a held-out query, and one
held-out task duplicates a development task apart from case, so the split is not
independent of the ranker. “Before” is the receipt's `reviewBaseline` (`061b465c`) and
“Previous release candidate” is from the `72e8318f` receipt. Twelve additional development queries cover opposing actions
in pairs. The held-out labels are unchanged. “Before” uses the merged lean ranker on the same
labels. MRR includes ranks below five. Recall cells count successful tasks.

| Sample | Ranker | Recall@1 | Recall@3 | Recall@5 | MRR |
|---|---|---:|---:|---:|---:|
| Development (66) | Before | 50/66 | 63/66 | 66/66 | 0.853 |
| Development (66) | After | 58/66 | 66/66 | 66/66 | 0.937 |
| Held-out (22) | Before | 15/22 | 19/22 | 20/22 | 0.783 |
| Held-out (22) | After | 18/22 | 19/22 | 21/22 | 0.866 |
| Development (126) | Before | 94/126 | 117/126 | 124/126 | 0.838 |
| Development (126) | Previous release candidate | 108/126 | 125/126 | 126/126 | 0.921 |
| Development (138) | Current | 126/138 | 138/138 | 138/138 | 0.955 |
| Held-out (42) | Before | 27/42 | 37/42 | 40/42 | 0.771 |
| Held-out (42) | After | 31/42 | 37/42 | 41/42 | 0.833 |

One general rule accounts for the gains in recall at one and three over the
previous receipt: a query that opens with a lookup word (list, show, find, who,
which and similar) ranks reads before writes. Without it, both return to the
previous figures on all four splits. The other two ranking changes since then
leave both unchanged: an "X of Y" lookup reads the named record, and a lookup
that also names a write keeps its writer in the default page. The held-out labels are unchanged, but the split has been
scored after each ranking change and informed at least one rule. Read every held-out
figure as a regression check, not an unseen-data estimate.

Actual compact `tools/call` results on the expanded splits include both the text
and structured payload. Sizes use the arithmetic mean and nearest-rank p95.
The receipt also records costs before the changes and on the original splits.

| Split | Limit | Mean bytes | p95 bytes | Mean proxy tokens | p95 proxy tokens |
|---|---:|---:|---:|---:|---:|
| Development | 3 | 7,030 | 16,108 | 1,653 | 3,924 |
| Development | 5 | 10,848 | 22,480 | 2,541 | 5,451 |
| Held-out | 3 | 6,779 | 16,662 | 1,580 | 4,069 |
| Held-out | 5 | 10,678 | 23,398 | 2,488 | 5,650 |

The default remains three. Five adds no successful development task and
raises mean response cost from 1,653 to 2,541 tokens. On the expanded
held-out split it adds four successful tasks at a mean cost of 908 more
tokens per search. The gate calls search with `limit` omitted and checks the
actual default recall on each split and cohort. An explicit `limit: 5` is
available when a caller needs more candidates.

Nine scripted local-mock workflows run on each surface. The previous progressive
client re-lists after search to obtain the new definitions. For a summary
report that took three calls and 45,698 discovery-overhead proxy tokens, as the third
job in a shared session, counting full wire re-list responses. Lean
uses two calls and 3,394 discovery-overhead proxy tokens. The receipt includes
per-job round trips, both directions of JSON-RPC traffic, search and executor
overhead, and model-facing definitions plus call traffic. Round trips count tool
calls and list refreshes after the initial list. Reads and writes must reach the expected
successful upstream method and route. Token counts are o200k_base proxies.
They exclude host tool formatting, conversation history and prompt-cache
accounting. Generated entity IDs and single-use tokens can cause small variations in workflow traffic. Actual model tokenizers and host behavior differ.

## Running the host comparison

From the repository root, set `BASELINE_DIST` to the previous release's built
`mcp/dist` directory and set `CLAUDE_MODEL` and `CODEX_MODEL` to model IDs
available in the respective hosts. Run the two commands on the same checkout.

```sh
CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1 CLAUDE_CODE_EFFORT_LEVEL="$CLAUDE_EFFORT" CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node mcp/scripts/host-benchmark.mjs --host claude --model "$CLAUDE_MODEL" --baseline-dist "$BASELINE_DIST" --tasks 24 --timeout-ms 300000 --compare-tool-search --output claude-host.json
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node mcp/scripts/host-benchmark.mjs --host codex --model "$CODEX_MODEL" --baseline-dist "$BASELINE_DIST" --tasks 24 --timeout-ms 300000 --output codex-host.json
```

Set `CLAUDE_EFFORT` too: the default depends on the model, and the receipt records
neither the effort nor the variable. With the advisor on, Claude Code consults a second
model whose tokens the totals omit; the receipt then lists both models in `reportedModel`.

Both commands sample 24 prompts from the held-out split by seeded task hash.
The oracle preflight checks each task against a synthetic, spec-derived upstream
and records exclusions before scoring host calls. Each host gets fresh sessions. The baseline uses the supplied build's default
selector. Lean and full use the current build. For one surface, pass
`--surface baseline`, `--surface lean` or `--surface full`. Omit `--tasks`
to use the entire selected split. Pass `--split all` to include development tasks.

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
test exercises the harness.

## Real-host results

### Claude Opus 5.5

Measured 2026-11-30 with Claude Code 2.1.332 and Claude Opus 5.5, xhigh effort
requested, at commit `b08a52a2`: 24 held-out tasks in fresh sessions on each surface
and tool-search setting, 96 in all, with the advisor off, a 300 s limit and one session
at a time per surface. The analysis was fixed before the first held-out session, and so
was turning the advisor off, after a smoke run showed it. The
[results file](https://github.com/apet97/clockify-ts-sdk/blob/c7c9b5e9cd28fbbb0737864feb5bc981644f00fa/docs/mcp-host-benchmark-opus-5-5.json) has every row. It is assembled from the
harness's two receipts, whose SHA-256 it records. Its `environment` block was added by
hand, because the harness does not record those settings.

| Tool search | Surface | Completed | Median total input tokens | Median first prompt | Median tool calls |
|---|---|---:|---:|---:|---:|
| Host default | Baseline | 23/24 | 57,733 | 8,576 | 6 |
| Host default | Lean | 23/24 | 52,493 | 6,224 | 7 |
| Disabled | Baseline | 23/24 | 299,574 | 73,286 | 5 |
| Disabled | Lean | 23/24 | 86,336 | 12,689 | 7 |

- **Completion:** no difference, and no task split the surfaces. With 24 pairs the 95%
  interval is ±13.8 points, so this does not show that lean is no worse. The one miss,
  "Copy assignments to next week", is the same in all four arms and comes from its label.
- **Input tokens:** with tool search disabled, lean used 0.27 times the baseline's
  (paired median, 95% interval 0.25 to 0.29), fewer on all 24 tasks. With the host's
  default tool search the ratio is 0.86 (0.83 to 1.04), which is not a clear difference.
- **What lean costs:** more tool calls (1.13 times by default, 1.40 disabled) and more
  output tokens (1.07 and 1.26).
- **Price:** total input counts a cached token like any other. The host's own list-price
  estimate, examined only after the results were known, puts lean at 0.89 times the
  baseline by default and 0.80 disabled (paired medians, from the session streams; not in
  the results file).

### Claude Sonnet 5.5

Same tasks, harness and analysis on the same day, medium effort requested, at `cb8b85e7`,
whose product code is identical. Effort differs, so this does not compare the two models.
The [results file](https://github.com/apet97/clockify-ts-sdk/blob/c7c9b5e9cd28fbbb0737864feb5bc981644f00fa/docs/mcp-host-benchmark-sonnet-5-5.json) is made the same way.

| Tool search | Surface | Completed | Median total input tokens | Median first prompt | Median tool calls |
|---|---|---:|---:|---:|---:|
| Host default | Baseline | 23/24 | 60,962 | 8,503 | 5.5 |
| Host default | Lean | 22/24 | 57,912 | 6,151 | 6 |
| Disabled | Baseline | 23/24 | 334,234 | 73,214 | 4.5 |
| Disabled | Lean | 22/24 | 89,897 | 12,617 | 5.5 |

- **Completion:** lean misses one more task in both settings (−4.2 points, 95% interval
  −20.2 to 10.2, McNemar p = 1.0). In "Use an existing project as a template", Sonnet
  created a project from the template with the exact-operation tool only lean offers. The
  label accepts only marking one as a template, an ambiguity recorded before any session.
  Counting either reading as done, both surfaces complete 23/24. The remaining miss, "Copy
  assignments to next week", is the same as above and comes from its label. Adjudicating that
  one too gives 24/24 each. No figure here shows that lean is no worse.
- **Input tokens:** 0.26 times the baseline's with tool search disabled (0.24 to 0.28, fewer
  on all 24 tasks). By default 0.92 (0.79 to 1.04), not a clear difference.
- **What lean costs:** with tool search disabled, 1.15 times the tool calls (1.00 to 1.50) and
  1.20 times the output tokens (1.05 to 1.36). By default neither difference is clear.
- **Wrong writes:** the scorer counts 2 sessions by default and 3 disabled on lean, 1 and 1 on
  the baseline. Adjudicated by route, none was wrong. Both surfaces repeated some correct
  writes: 1 and 3 on lean, 2 and 2 on the baseline. In the one session examined, the synthetic
  upstream did not list the task just created, and the model created it again.
- **Price:** the host's list-price estimate, again examined only afterwards, puts lean at
  0.95 times the baseline by default and 0.77 disabled (paired medians).

### Limits

Read both with their limits. The baseline is the previous release, so the comparison
includes its older SDK. The upstream is synthetic. The ranker was tuned with this split in
view. Each session loaded the operator's own plugins, skills and instruction file, alike in
every arm. Whether the host applied the requested effort is not reported. Load on the machine varied, so no
time is compared, and background services differed between the two runs. The Codex half of the comparison has not been run.
