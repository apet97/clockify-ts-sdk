# Clockify115 MCP agent qualification: baseline at 5bfec061

Scripted tool calls against the role-aware mock Clockify. The numbers describe the server's contract and cost for fixed scripts; they are not a measure of any model.

Server source last changed in `55bb1fc3`; run at `fa7baa2f` over the in-process transport. Tokens: UTF-8 bytes / 4, rounded up: an estimate, not a tokenizer count.

## Outcome classes

| class | lean expected | lean observed | full expected | full observed |
|---|---:|---:|---:|---:|
| completed | 32 | 32 | 3 | 3 |
| missing_info | 6 | 6 | 0 | 0 |
| alternative | 1 | 1 | 1 | 1 |
| permission_or_config | 7 | 7 | 4 | 4 |
| partial | 1 | 1 | 0 | 0 |
| uncertain | 3 | 3 | 0 | 0 |

## Totals per surface

| | lean | full |
|---|---:|---:|
| runs (pass / known defect / fail) | 50 (38 / 12 / 0) | 8 (6 / 2 / 0) |
| tools listed | 25 | 165 |
| tools/list model bytes (est. tokens) | 15989 (3998) | 134979 (33745) |
| tool calls | 90 | 15 |
| Clockify requests | 196 | 16 |
| refused requests | 17 | 5 |
| writes applied | 41 | 4 |
| result text bytes | 176768 | 12102 |
| result structuredContent bytes | 176768 | 12102 |
| result tokens (est.) | 44192 | 3026 |
| dead-end next actions | 3 | 1 |
| next actions needing named input | 0 | 0 |
| repeated identical failing calls | 0 | 0 |
| unintended writes | 0 | 0 |

## Context cost per completed task

Runs whose observed class is completed. Result bytes are the text content of every tool result in the run; the listing is paid once per session on top.

| surface | runs | calls (mean) | result text bytes (median / max) | est. tokens with tools/list (median / max) |
|---|---:|---:|---:|---:|
| lean | 32 | 2.1 | 2239 / 60887 | 4557 / 19219 |
| full | 3 | 2.7 | 3089 / 3996 | 34517 / 34744 |

## Known defects

| id | defect | runs |
|---|---|---|
| D8 | an ambiguous name returns ok:true with a clarification | P7 lean |
| D3 | a report for a role without amounts sends a refused request before HIDE_AMOUNT | R1 lean, R1 full |
| Q1 | the summary report's drill-down step has none of the detailed report's required arguments | R1 lean, R1 full |
| D6 | a verification step lists every record instead of the one just created | X1 lean, O1 lean, S1 lean |
| D5 | the invoice import step lacks the from and to it requires | I1 lean, I1 full |
| D1 | an expired confirmation is reported as already used, with a read-back hint | K1 lean |
| D9 | dry_run:false with a confirm_token is refused with a generic hint | K5 lean |
| D2 | the unknown-tool recovery names clockify_tools_search without a query | N2 lean |
| D4 | a review suggestion runs without the input it needs and does not name it | N4 lean |
| D7 | a search match without a schema says describe without saying how | N7 lean |
| D12 | the remaining-issues step asks for every issue with no cap | N12 lean |

## About this baseline

- The server source (`mcp/src`, `wrapper`) and the role matrix are those of 5bfec061: `git diff 5bfec061 fa7baa2f -- mcp/src wrapper spec/evidence/role-access-matrix.json` is empty. The mock differs only in exposing its expenses to the grader.
- Regenerate with `make mcp-agent-qualification`, which writes `output/agent-qualification/receipt.json` and `summary.md` (`node mcp/scripts/agent-qualification-summary.mjs <receipt>` renders this table).
- It lives next to the corpus and runner, not under `spec/evidence/`: that tree holds what live Clockify answered and is governed by the live-evidence manifest and currentness gates, while this receipt is mock-derived and changes whenever the corpus or the server changes.
- The tool results are the same bytes over stdio: a run with `AGENT_QUALIFICATION_TRANSPORT=stdio` matched this one in every metric except the random invoice ids in two labels (now replaced by `<id>`) and 2 bytes of a duration measured against the clock (T3).
- text and structuredContent bytes are equal because every result carries the same envelope twice (D10); what a client feeds its model decides which of the two it pays for.
