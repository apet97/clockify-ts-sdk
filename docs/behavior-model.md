# Reading the Clockify behavior model

Use the model to check what happened to a field, what a recording supports
and what a caller should do when the evidence runs out. Run these commands
from the repository root after `npm ci`. They work offline.

## Start with the narrowest question

To check an update, pass the claim ID.

```sh
npm run model:explain -- updateProject.omit.billable
```

The owner archived a public project on a Trial workspace. The request
omitted `billable`. A later read showed that the flag had changed from true
to false. The claim includes the request conditions, a sequence of three
rows and counts for the wider scan. Preserve a field you intend to keep.
Do not extend the observation to an untested workspace configuration.

For a broader question, pass an SDK action such as `projects.create`,
a local operation ID such as `createProject`, or an unambiguous official
operation ID such as `createNewProject`.

```sh
npm run model:explain -- projects.create
```

Start with the HTTP method and resource summary. The project name matched
on a later read. Other fields, including the client ID, still need checks.
Search by name alone cannot establish that another matching project is absent.
Use an individual claim ID from the output to isolate that question.

Request a claim by ID to see its scanned contexts. An empty `context`
selector does not imply that the evidence covers every role or plan.
Each number refers to one combination of the recorded role, plan and other
conditions. The command prints that combination on its first use.
For an inference based on finding no counterexample, the operation view
also shows the scanned contexts.
Evidence for one role on a trial plan cannot establish the same result for
another plan.

The operation view includes shared questions and both SDKs' policy inventories.
Read the caller and unit before using a value. For example, the SDK excludes
POST from its read-method list even when a particular POST generates a report.
A policy marked `target` describes a proposed migration; none is open now.
After a 429 no transport sends a write again (`retry.after429` and
`addon.replayAfter429` are `reads-only`). Clockify's own rate-limit answer, a
429 whose `message` is "Too many requests!" or "Too many requests", refuses a
write before applying it (`rate.apiKey.applied` and `rate.addon.applied` are
owner-stated `no`, from the owner's production measurement of 2026-11-18 and
2026-11-19, which no checked-in recording holds), so `runWrite` sends such a write again after a pause
(`retry.refusedWrites`). A 429 with any other body cannot establish whether a
write took effect, and nothing resends it.

For add-on jobs, use the bound workspace (`ctx.clockify` or `bridge.workspace`).
It forces the generated retry count to zero. The bridge can still retry reads
after checking the job lease. On the full `bridge.client`, setting `maxRetries`
per request can start a new attempt even after the job check failed. Leave
that override unset. See `addon.peerRetries` in the operation view.

## Read it from code

`behavior(operation)` from `@apet97/clockify115-sdk/behavior` returns the
compact view of one SDK operation: its `effect` (the first claim's
`value.kind` is `read`, `create`, `update`, `delete` or `action`),
`repeatSafe`, `lag`, `errors` and the other claim lists, each claim with its
evidence label. `inContext(claim, context)` weakens a label outside the
role, plan, token or caller time zone the evidence covers. The entry carries the claims that hold
without a role or for the owner's API key, plus each other role's `repeatSafe`
and `answered` verdicts; the other per-role rows are only in
`@apet97/clockify115-sdk/behavior-model.json`. The add-on creator's request
workflow (`create-clockify-addon --workflow propose`) uses these views to
write the plan of API effects that a reviewer approves: for each operation
an add-on declares, whether it writes and whether a retry is safe, with the
label as it stands. A write whose `repeatSafe` is not `safe` is listed as a
risk, because a retry after a lost reply could apply it twice.

## Separate a response from its cause and effect

```sh
npm run model:explain -- debt.receipt-404
```

The parent records HTTP 404 with code 501 for a developer add-on request with
scopes granted. The cause remains unknown. Compare an existing receipt, an
expense without a receipt and a missing expense before drawing a conclusion.

```sh
npm run model:explain -- postWorkspacesWorkspaceIdUserUserIdTimeEntries.outcome.0327819581bff15d0212.applied
```

A project manager creating an entry for another user received HTTP 403 with
code 501. In this context, one follow-up search provided complete coverage
and found no match. Forty-five other cases were incomplete. The model infers
`applied: no` for this context. The read delay was unmeasured. Do not treat
that inference as permission to resend a create.

## Check the evidence

| Label | How to interpret it |
| --- | --- |
| `documented` | The external snapshot has the quoted text at the indicated JSON pointer. An operation's `effect.kind` (`read`, `create`, `update`, `delete`, `action`) is the documented summary's leading verb classified by a fixed table (`documentedEffect` in `scripts/model/operations.mjs`): treat the kind as that classification of the quote, not as an observed effect. |
| `observed` | A cited recording satisfies the rule in the stated context. A conflict keeps every recorded alternative. |
| `inferred` | The named rule connects the conclusion to other claims. Check the parents and the limits of any scan. |
| `unknown` | There is no supported value. The output names the missing evidence or consequence. |

Claims live in [spec/model](../spec/model). The operation files and
`shared.json` supply authored claims. The files in `derived/` reflect the
registered recordings. The maps in `resources/` refer to claims by ID.
`policies.json` records choices made by the SDKs. A `money.*` policy must equal
the factor of the observed `scale` claims it answers (`addInvoiceItem.scale.*`,
`updateInvoice.scale.*`), whose rows are in the open `measured` pool
(`spec/evidence/recordings/invoice-units.json`, recorded with
`scripts/live/invoice-units-probe.mjs` in the developer workspace). Only claims
that cite a measured row read it; no derivation scans that pool. A policy source beginning
with `C/` is in this repository. `A/` means the sibling `addon-ts-sdk`
checkout. Keep both present for the complete source-line check.

A policy source cites its caller line by content: `{repo, file, hash}`, where
`hash` is the sha256 of the line's trimmed text. It holds no line number, so a
line that moves (an edit above it, a merge) still passes and nobody re-points
citations. `model:check` derives the line numbers and `model:explain` prints
them. N citations of one text in one file must match exactly N lines there, so
a changed or deleted line, or an uncited copy of a cited line, fails with the
file and the fix. For a genuinely changed caller, print the new citation with
`npm run model:cite -- <C|A> <file> <line>` and replace the stale hash.

```sh
npm run model:check
npm run model:evidence -- --check
npm run model:test
```

The first command checks the schema and references and recomputes derived
claims. The second verifies witnesses and compares a fresh audit with
[the committed audit](../spec/model/audit.json). The tests include
deliberately invalid evidence. To update the audit after reviewing changed
inputs, run `npm run model:evidence`, inspect the diff and repeat the check.

[The trap registry](../spec/model/traps.json) lists the behaviours that make
a wrong add-on look right, such as a time window sent as UTC instants. Each
trap names the claims and recordings that back it and the places that enforce
the correct path: a type, an SDK guard, a creator check, the emulator.
`npm run model:traps` fails when a trap has no enforcement beyond
documentation and no dated accepted reason, when a cited file or symbol of
this repository is gone, or when a cited claim is not in the model.

The model and specification commands exit with 0 on success, 1 when a
rule fails and 2 when arguments are invalid or an input is unavailable.
Check the command line before retrying. An unrecognized option stops the
command before it opens the evidence or replaces a report.

A claim's `scan` indexes `scans` in the audit. File and context references
there index `files` and `contexts`. All indexes are zero-based, including
`#rows/` references. A file may contain many rows from one recording day.
Count neither rows nor repeated values as independent days. Incomplete
sequences and values discarded by a recorder cannot prove absence.

The command counts claims whose supporting rows all come from a single
file. Several claims can share the same recording. An unresolved scan
provides no support, even when it covers many rows.

Two rows marked `contrast` show different HTTP statuses when one recorded
setting changed. Their retained request shapes match. Masking can hide
differences in names and identifiers, so the pair alone cannot establish
why a request failed. Read all alternatives for the relevant context.
The message and whether a write took effect each need separate evidence.
The scan counts rows in the displayed context. The second row of a
contrast comes from another context and can be in a different file.

During a combined-manager probe the recorder labels the caller for the
whole run. The caller may gain project manager access after creating an
entry to identify the account. For that setup entry, the model matches
the returned user ID to the owner's earlier roster in the same workspace
and recording. If the roster is incomplete, the match is ambiguous or
the run was interrupted, the setup entry supplies no role evidence. The
original recording and subsequent probes keep their labels. The probe
checks both roles after the grant, then discards that roster response.
Its status alone cannot independently establish the later role set.

A presence scan counts each reply containing the parent object once, even
if the field is missing. The counts underneath it describe individual
objects, so a list can contribute several objects to one row. An unresolved
scan distinguishes a verified absence from a field the recorder may have
dropped. Nullability uses only retained values.

The audit lists unresolved questions and conflicts. Reserved recordings
can change aggregate counts by pool and family. They cannot support a claim
or identify a specific counterexample in the report.
