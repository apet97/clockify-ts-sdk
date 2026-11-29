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
| Lean default | 25 | 26,422 | 16,350 | 3,961 |
| Lean with reports | 35 | 65,266 | 50,904 | 12,756 |
| Full | 165 | 206,319 | 138,788 | 33,847 |

Lean saves 88.4% of model-facing definition tokens against the old default.
Full reduces wire bytes by 65.4%. Omitting the output schema would save a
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

The one-click desktop bundle selects `lean,reports`. The category adds five
Reports App tools and five shared-report tools for 8,795 additional proxy
tokens. This gives App hosts the UI resource link on each listed report tool
and still saves 62.6% against the old full listing. Headless clients can use
the lean default for the same report data.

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

The npm build includes 112,039 bytes of compact input schemas generated from
the source server. The first listing reads these precomputed schemas. The
budget test compares every packaged schema with the schema parity contract.
The original Zod registrations still validate all calls. Listing latency uses
the fastest of nine fresh samples per profile. The ceilings cover the slower
of the two transports for each surface.

The selection fixture has 88 tasks, including 12 confusable intents. Its fixed
66/22 development/held-out split predates ranker changes. Development recall
at 1/3/5 was 75.8%/95.5%/100%, with MRR 0.853. Held-out recall was
68.2%/86.4%/90.9%, with MRR 0.783. Search-response scores use the real
stdio API. MRR also includes correct matches below rank five. The test labels
are offline judgments and the sample is small. On the pristine progressive
server, recall@5 was 77.3% on development and 81.8% on held-out tasks.
The older search indexed only domain tools.

Nine scripted local-mock workflows run on each surface. The previous progressive
client re-lists after search to obtain the new definitions. For a summary
report that took three calls and 45,698 discovery-overhead proxy tokens. Lean
uses two calls and 5,042 discovery-overhead proxy tokens. The receipt includes
per-job round trips, both directions of JSON-RPC traffic, search and executor
overhead, and model-facing definitions plus call traffic. Round trips count
tool calls after the initial list. Reads and writes must reach the expected
successful upstream method and route. Token counts are o200k_base proxies.
They exclude host tool formatting, conversation history and prompt-cache
accounting. Generated entity IDs and single-use tokens can cause small variations in workflow traffic. Actual model tokenizers and host behavior differ.

For a model-host receipt, run from the root with the built server available:

```sh
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node mcp/scripts/host-benchmark.mjs --host claude --surface lean --model <model>
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node mcp/scripts/host-benchmark.mjs --host codex --surface full --model <model>
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --test mcp/scripts/host-benchmark.test.mjs
```

Run each model on both surfaces for comparison. Each task starts a fresh
session and loopback mock. The receipt distinguishes selected tools, completed
tool calls, observed successful upstream routes, host token usage and wall
time. Fixture-only tasks can complete without an upstream call. Unsupported
mock routes, missing arguments or a host asking for clarification can prevent
completion. The fake adapter checks the harness without a model and reports
no host token usage.
