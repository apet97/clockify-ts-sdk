# Clockify115 MCP agent qualification: after the B2 fixes at a1283ccb

Scripted tool calls against the role-aware mock Clockify. The numbers describe the server's contract and cost for fixed scripts; they are not a measure of any model.

Server source last changed in `a1283ccb`; run at `a1283ccb` over the in-process transport. Tokens: UTF-8 bytes / 4, rounded up: an estimate, not a tokenizer count.

## Outcome classes

| class | lean expected | lean observed | full expected | full observed |
|---|---:|---:|---:|---:|
| completed | 32 | 32 | 3 | 3 |
| missing_info | 6 | 6 | 0 | 0 |
| alternative | 1 | 1 | 1 | 1 |
| permission_or_config | 7 | 7 | 4 | 4 |
| partial | 1 | 1 | 0 | 0 |
| uncertain | 3 | 3 | 0 | 0 |
| rate_limited | 1 | 1 | 0 | 0 |

## Totals per surface

| | lean | full |
|---|---:|---:|
| runs (pass / known defect / fail) | 51 (51 / 0 / 0) | 8 (8 / 0 / 0) |
| tools listed | 25 | 165 |
| tools/list model bytes (est. tokens) | 15989 (3998) | 134979 (33745) |
| tool calls | 89 | 15 |
| Clockify requests | 199 | 17 |
| refused requests | 17 | 5 |
| writes applied | 41 | 4 |
| result text bytes | 164592 | 12661 |
| result structuredContent bytes | 164592 | 12661 |
| result tokens (est.) | 41148 | 3166 |
| dead-end next actions | 0 | 0 |
| next actions needing named input | 0 | 0 |
| repeated identical failing calls | 0 | 0 |
| unintended writes | 0 | 0 |

## Context cost per completed task

Runs whose observed class is completed. Result bytes are the text content of every tool result in the run; the listing is paid once per session on top.

| surface | runs | calls (mean) | result text bytes (median / max) | est. tokens with tools/list (median / max) |
|---|---:|---:|---:|---:|
| lean | 32 | 2.0 | 2037 / 47844 | 4507 / 15959 |
| full | 3 | 2.3 | 3089 / 3518 | 34517 / 34625 |

## Known defects

| id | defect | runs |
|---|---|---|


## Before and after the B2 fixes

Columns: **5bfec061** is `baseline.json` (the B1 corpus with its known-defect markers); **old code** is the B2 corpus (markers removed, checks corrected, intent F5 added) run on the unfixed server `e340682f`, where F5 timed out at 30 s and is missing; **a1283ccb** is this receipt.

| | lean 5bfec061 | lean old code | lean a1283ccb | full 5bfec061 | full old code | full a1283ccb |
|---|---:|---:|---:|---:|---:|---:|
| runs | 50 | 50 | 51 | 8 | 8 | 8 |
| pass / known defect / fail | 38 / 12 / 0 | 38 / 0 / 12 | 51 / 0 / 0 | 6 / 2 / 0 | 6 / 0 / 2 | 8 / 0 / 0 |
| completed | 32 | 31 | 32 | 3 | 3 | 3 |
| missing_info | 6 | 7 | 6 | 0 | 0 | 0 |
| alternative | 1 | 1 | 1 | 1 | 1 | 1 |
| permission_or_config | 7 | 7 | 7 | 4 | 4 | 4 |
| partial | 1 | 1 | 1 | 0 | 0 | 0 |
| uncertain | 3 | 3 | 3 | 0 | 0 | 0 |
| rate_limited | 0 | 0 | 1 | 0 | 0 | 0 |
| dead ends | 3 | 4 | 0 | 1 | 2 | 0 |
| repeated failing calls | 0 | 0 | 0 | 0 | 0 | 0 |
| refused requests | 17 | 18 | 17 | 5 | 6 | 5 |
| Clockify requests | 196 | 197 | 199 | 16 | 18 | 17 |
| tool calls | 90 | 90 | 89 | 15 | 16 | 15 |
| result text bytes per completed task (mean) | 5120 | 5213 | 4694 | 2587 | 2587 | 2428 |
| est. result tokens per completed task (mean) | 1280 | 1304 | 1174 | 647 | 647 | 608 |
| est. tokens with tools/list per completed task (mean) | 5278 | 5301 | 5171 | 34392 | 34392 | 34352 |

On the 50 lean intents common to all three runs, the fixed server makes 16 refused requests (5bfec061: 17) and 195 requests (196). Over the 35 runs completed both at 5bfec061 and here, result text is 157493 bytes (171615 before, -8.2%), about 39388 tokens (42917). tools/list bytes are unchanged on both surfaces. The extra refused request and requests in the lean totals are F5's 429; R1 now makes two summary reports, and the second leaves amounts out from the start: one refusal, where the old code is refused twice.
