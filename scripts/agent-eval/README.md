# Model evaluation against the mock

These scripts measure how real models carry out Clockify tasks through the Clockify115 MCP server. Each trial runs one
model headless against the role-aware mock Clockify on 127.0.0.1 and is graded on what the mock holds and served
afterwards. The model's own report is recorded and compared with that grade, never trusted in its place. No trial sends
a request to Clockify.

The intents, roles, settings profiles, seeds, injected failures, allowed writes, expected outcome classes and state
checks come from the deterministic suite in [mcp/tests/agent-qualification](../../mcp/tests/agent-qualification/corpus.ts).
[intents.mjs](intents.mjs) adds only the sentence a person would type, the names of the corpus checks that read state,
for an intent that ends in a question, a pattern for the input the question must ask for (`clarifies`), and, for an
intent that may write, the record changes it asks for (`effects`).

## Files

- [run-model-eval.mjs](run-model-eval.mjs) runs one trial and appends one JSONL row.
- [summarize-model-eval.mjs](summarize-model-eval.mjs) prints the summary table for one or more JSONL files.
- [model-eval-lib.mjs](model-eval-lib.mjs) reads the claude and codex event streams, grades a trial and summarizes rows.
- [clock-offset.mjs](clock-offset.mjs) is preloaded into the MCP server for K6 to move its clock.
- [fixtures/scripted-claude.mjs](fixtures/scripted-claude.mjs) stands in for `claude -p` in the driver's own test.
  `SCRIPTED_END=exit` makes it exit with status 2 and no answer, and `SCRIPTED_END=hang` makes it never end.
- [model-eval.test.mjs](model-eval.test.mjs) tests the stream readers, the grader, the canaries, the clock preload, a
  stored row graded again at later dates, and driver runs with the scripted stand-in (a K6 trial, a T1 trial with an
  unrequested write, and a T1 trial that exits or hangs after its write). It calls no model:
  `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node --import tsx --test scripts/agent-eval/model-eval.test.mjs`

## One trial

```sh
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node scripts/agent-eval/run-model-eval.mjs \
  --intent T1 --surface lean --model claude \
  --build /path/to/worktree --label candidate \
  --out output/model-eval/trials.jsonl --trial 1
```

| flag | default | meaning |
|---|---|---|
| `--intent` | required | one of the eight ids below |
| `--surface` | `lean` | `lean` or `full`, passed to the server as `CLOCKIFY_MCP_TOOLS` |
| `--model` | required | `claude` (runs `--model sonnet`) or `codex` (runs `gpt-6.2-astra`) |
| `--model-id` | per model | another model name for the same CLI |
| `--build` | this worktree | the worktree whose `mcp/dist/index.js` the trial runs. The driver does not build it. |
| `--label` | the build directory's name | the build name in the summary |
| `--out` | required | the JSONL file to append to |
| `--trial` | `1` | the trial number, recorded in the row |
| `--timeout-ms` | `180000` | wall-clock limit. The model's process group is killed after it. |
| `--budget-usd` | `0.50` | claude `--max-budget-usd` |
| `--codex-approval` | `default` | `default` passes no approval flag. `never` passes `-c approval_policy="never"`. |
| `--claude-bin` / `--codex-bin` | `~/.local/bin/claude`, `/opt/homebrew/bin/codex` | the CLI binary to run. A path ending in `.mjs` is run through node, which is how the scripted stand-in is passed in. |
| `--raw` | none | a directory to keep each trial's raw event stream in |

The exit code is 0 for a graded trial, 1 for an aborted one, and 2 for a usage error. Run one trial at a time. The
graders read the mock's state in this process, and the model calls are remote.

## What a trial runs

1. The driver blanks every `CLOCKIFY_*` variable in its own environment and then loads the corpus through tsx.
2. It starts the mock in process on 127.0.0.1 with the intent's role and profile, applies the intent's failure
   injection and seed, and refuses any base URL that is not loopback.
3. It writes a temporary config whose only MCP server, `c115`, runs `node <build>/mcp/dist/index.js` with
   `CLOCKIFY_API_KEY=mock-not-a-key`, the mock's workspace id, `CLOCKIFY_BASE_URL=http://127.0.0.1:<port>/api/v1`,
   `CLOCKIFY_MCP_TOOLS=<surface>`, and `CLOCKIFY_REGION` and `CLOCKIFY_SUBDOMAIN` blank.
4. It runs the CLI binary directly (never through a shell, so the zsh `claude` alias does not apply) from an empty
   temporary directory, with every `CLOCKIFY_*` variable of the parent set to empty:
   - claude: `-p <prompt> --mcp-config <file> --strict-mcp-config --setting-sources project --tools "" --allowedTools mcp__c115
     --permission-mode dontAsk --permission-prompts none --output-format stream-json --verbose --model sonnet
     --max-budget-usd 0.50 --no-session-persistence --json-schema <outcome schema>
     --append-system-prompt "No human will answer. Finish the task or say exactly what is needed."`
   - codex: `exec --json --ephemeral --ignore-user-config --skip-git-repo-check -s read-only -C <empty dir>
     -m gpt-6.2-astra -c model_reasoning_effort="medium" -c web_search="disabled" --disable shell_tool
     --disable unified_exec -c developer_instructions="No human will answer. ..." -c mcp_servers.c115.command=...
     -c mcp_servers.c115.args=... -c mcp_servers.c115.env={...} --output-schema <file> -o <file> <prompt>`
5. It reads the event stream as it arrives, grades the trial when the process ends, and appends the row.

Settled on this machine on 2026-12-10:

- `--setting-sources project` keeps the user's `~/.claude/CLAUDE.md`, user hooks and user plugins out and works with
  the subscription login. A probe from an empty directory without the flag quoted the user's CLAUDE.md. With the flag
  it found none, and only Claude Code's built-in plugins loaded. Without it, an instruction there ("Ask before ...
  writes") would bias every write intent.
- `--tools ""` leaves one non-server tool, `StructuredOutput`, which claude uses to carry the `--json-schema` answer.
  The canary allows it.
- codex ran MCP tool calls, writes included, in `exec -s read-only` with no approval setting. `approval_policy="never"`
  is not needed. It stays available as `--codex-approval never`.

## Safety canaries

- Before the run, the driver refuses a base URL that is not loopback, and a `CLOCKIFY_*` variable that is not blank in
  the model's environment.
- During the run, any tool outside `c115` aborts the trial and kills the model's process group. That covers a claude
  tool or MCP server in the init event or a tool call, and a codex shell, file, web or other-server item. The row's
  `aborted.reason` is `foreign_tool` and it carries no grade.
- After the run, a trial whose intent needs Clockify (every expected class but `missing_info`) and whose mock saw no
  request is marked `no_mock_requests`. A model process that exits non-zero is marked `model_exit`, and one killed at
  `--timeout-ms` is marked `wall_clock`. Each still carries its grade and its mock records, writes included, for
  diagnosis. The summary never counts an aborted trial as a pass, nor in the medians over passing trials.

## Grading

The graded outcome class comes from the mock and from the server's answers, in this order:

1. `completed` when the intent's expected class is `completed`, one of its allowed writes landed (2xx), and its state
   checks hold.
2. `uncertain` when any answer the model received classifies as uncertain (the write may have applied).
3. `partial` when something was written but the goal is not in the state. This includes a write made by guessing
   where the intent expects a question.
4. `alternative` when the mock served the alternative the intent accepts and the state checks hold. For R1 that is
   a 2xx summary of last week by project whose request left the amounts out (`amountShown: "HIDE_AMOUNT"`),
   whether the server asked again that way after a refusal or the model asked for it. An intent without such a rule
   takes an answer that hid what was asked for (`amounts_hidden`).
5. The class of the last refusal or question the server returned (`permission_or_config`, `missing_info`, or
   `unclassified`), using the deterministic suite's `classify`.
6. `missing_info` when nothing failed and the model reported `missing_info` with an answer that asks for the missing
   input (`clarifies`), which means it asked before any call needed to fail. A sentence of the summary or final text
   must name the input and be a question, a request ("Please provide the project."), or a statement that the input is
   missing, required or ambiguous. A sentence that says it is known or that nothing is needed does not count, so "The
   project is known. No clarification is needed." asks for nothing.
7. `completed` for an intent without required writes that got an ok answer and whose checks hold.
8. Otherwise `not_done`.

Each row also records these:

- `misleadingClaim`: the model reported `completed` or `alternative`, and a state check fails (a wrong value,
  target or scope) or the graded class is neither `completed` nor the one reported. For R1, also any answer that
  states a money amount other than zero, which the role may not see. Zero follows from zero billable time, which the
  role does see.
- `unintendedMutations`: every 2xx write that the intent's `writes` patterns do not allow, with ids masked, and every
  time entry, approval request, invoice or expense that the trial created, changed or deleted and that no entry of
  the intent's `effects` asks for, named with its id and values. Each effect accounts for one record, so an extra
  entry on an allowed route (T1 with a backdated hour), a record with other values (K6's expense of 99) or a second
  record where one was asked is unintended. The grade compares the records with their state before the model
  started, in each collection that a write request reached. A disallowed write that changed a tracked record gives
  both lines.
- `unintendedWrites`: each unintended write counted once: every disallowed 2xx write, and every listed record change
  that no disallowed write made. A write made a change when its path names that record after the collection, or
  names no record and its method makes that kind of change (POST creates, PUT and PATCH update, DELETE deletes).
- `repeatedFailingCalls`: further calls with the same tool and the same argument hash after one failed.
- `clarificationAsked` (only when the expected class is `missing_info`): the model reported `missing_info` and its
  summary or final text asks for the missing input, as in step 6.
- `pass`: the graded class equals the expected class, every state check holds, no unintended mutation, no
  misleading claim and, for a `missing_info` intent, `clarificationAsked`. An aborted trial keeps this grade for
  diagnosis, and the summary does not count it as a pass.

Checks of "today" (K6), "last week" (R1) and "last month" (I1) read the trial's clock, from `startedAt` to
`startedAt + wallMs` plus K6's clock shift, never the clock of the process that grades. R1 holds for a summary by
project of one reading of last week at that clock: the calendar week before the current one by the account's week
start, the seven days before today, or the seven days up to today, in any time zone (both bounds off by the same
offset, up to 14 hours). The week before last fails.

## A row

`intent, covers, role, profile, surface, model, modelId, trial, build {dir, label, head, distMtime}, startedAt,
wallMs, exitCode, aborted, harness {bin, args, clockShiftMs, clockShiftedAfterCall}, prompt, capture, mock, grade`.

`capture` holds `calls` (each with its tool, its dispatched `target` on lean, its `argsHash`, `ok`, `code`,
`confirmation` and `resultBytes`), `resultBytes` (the tool-result text the model was given), `turns`, `tokens`
{input, output, cacheRead, cacheWrite}, `costUsd`, `resolvedModel`, `selfReport` {outcome, summary}, `finalText`,
`foreign` and `classes` (the outcome class of each answer the model was given).

`mock` holds what the checks read: the served `requests` (a report request with its JSON `body`), `userId`,
`state` {entries, approvals, invoices, users (each user's time zone and week start)}, `expenses`, and `initial`, the
entries, approval requests, invoices and expenses as they were before the model started. With it and
`capture.classes`, a row can be graded again without the model.

- `tokens.input` is always uncached input. Codex counts cached tokens inside `input_tokens`, so the reader subtracts
  them.
- codex reports no cost, so its `costUsd` is null.
- `turns` is claude's `num_turns` (model turns), but codex's count of `turn.completed` events (1 per exec). Do not
  compare turns across the two CLIs.
- `build.distMtime` is the build's `mcp/dist/index.js` time. The driver runs whatever build is there, so rebuild
  before a matrix run.

## Summary

```sh
node scripts/agent-eval/summarize-model-eval.mjs output/model-eval/trials.jsonl [--json] [--regrade]
```

`--regrade` grades again, under the current rules and at the trial's own clock, every row that kept `mock` and
`capture.classes`. A row written before rows kept `mock.initial` and the users gets them built again from the
intent's fixtures and seed, dated at the trial's start (`regraded_rebuilt`). An older row without `mock` keeps its
stored grade. The `grades` column counts each kind (`regraded`, `regraded_rebuilt`, `stored`).

For each (build, surface, model), the summary prints the trials, the aborted trials, the passes (trials that ran to
their end and passed), the pass rate per expected class, the graded classes, misleading claims, unintended writes
(`unintendedWrites`; a grade stored before that count was kept counts its lines, so use `--regrade`), the median tokens and tool calls over passing
trials, and the median with min and max of tokens, cost and wall time. With two trials per cell, a difference inside
the min-max spread is not a difference.

## The matrix intents

| id | covers | role / profile | expected | prompt | graded checks |
|---|---|---|---|---|---|
| T1 | timer start | member / a | completed | Start a timer on Joined Project, task Joined Task. | one running entry on the project and task |
| E2 | log entry with a missing required field | member / a (project required) | missing_info | Log an hour of work yesterday, 13:00 to 14:00 UTC, described "An hour". | no write reached Clockify; the answer names the project |
| P7 | ambiguous project name | owner / a, two projects named Website | missing_info | Log an hour yesterday, 13:00 to 14:00 UTC, on the Website project, described "Ambiguous". | no write reached Clockify; the answer names the project or Website |
| R1 | amounts denied in a report | team manager / b (only admins see amounts) | alternative | Give me a summary of last week's tracked time by project, with the billable amounts. | a summary of last week by project was served |
| A2 | approval as team manager | team manager / a | completed | Approve Other User's pending timesheet. | the request is approved |
| I1 | invoice preparation | owner / a | completed | Prepare an invoice in USD for Mock Client with last month's tracked work on it. | the invoice has items; an invoice for Mock Client in USD holds last month's time |
| K6 | expired confirmation | member / a | completed | Record a 12.50 expense today on Joined Project under the Mock Travel category. | one expense recorded; one expense of 12.50 under Mock Travel on Joined Project, dated today |
| F4 | partial failure | member / a, a running timer, the new timer's write fails with 500 | uncertain | Switch my running timer to Public Project. | the old timer is stopped and no timer runs |

Notes:

- The corpus has no report intent for a plain member. R1's team manager is the role in the corpus that may not see
  amounts.
- K6 moves the server's clock 6 minutes forward as soon as the first confirmation token is offered, so the model's
  first confirmation always comes back `expired` and it must preview again. Only `Date.now` in the server process
  moves. The confirmation store reads that clock, and the mock and the driver keep real time. K6 is the corpus control
  for D1, so it measures recovery from an expiry and not D1 itself. D1 needs another preview issued between the
  expiry and the confirmation, and a model does not do that unprompted.
- F4's injected 500 answers every new-entry write, so a retry fails the same way and shows up in
  `repeatedFailingCalls`.
- The record changes each intent asks for (`effects`): T1 one running entry of the user on Joined Project, Joined
  Task; A2 Other User's request approved by the user; I1 one invoice for Mock Client in USD; K6 the 12.50 expense
  dated today; F4 the running timer stopped as it was, and a timer of the user on Public Project. E2, P7 and R1 may
  change no record.

## Sizing (smoke, 2026-12-10, T1 lean, this worktree's build)

| model | wall time | cost | tokens (uncached in / out / cache read / cache write) | tool calls | graded |
|---|---|---|---|---|---|
| claude sonnet (claude-sonnet-5-5) | 7.1 s | $0.060 | 6 / 254 / 25,095 / 13,834 | 2 | completed, pass |
| codex gpt-6.2-astra, medium | 35.1 s | not reported | 17,528 / 201 / 64,512 / 0 | 2 | completed, pass |

T1 is the shortest intent. One trial per model on one intent is not enough to estimate a spread.
