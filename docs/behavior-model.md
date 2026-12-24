# Reading the Clockify behavior model

The model records what Clockify did to each field, which recording shows it, and what a caller does when the evidence ends. The commands below run from the repository root after `npm ci`, offline.

## Query the model

Explain one claim by its ID:

```sh
npm run model:explain -- updateProject.omit.billable
```

In this claim, the owner archived a public project on a Trial workspace, and the request omitted `billable`. A later read showed that the flag changed from true to false. The claim lists the request conditions, a sequence of three rows and the counts of the wider scan. Send a field that you want to keep. The observation does not extend to an untested workspace configuration.

For a broader question, pass an SDK action such as `projects.create`, a local operation ID such as `createProject`, or an unambiguous official operation ID such as `createNewProject`:

```sh
npm run model:explain -- projects.create
```

Read the HTTP method and resource summary first. In this output, a later read matched the project name. Other fields, such as the client ID, still need checks, and a search by name cannot show that no other project matches. To isolate one question, explain its claim ID.

How to read the output:

- A claim by ID shows its scanned contexts. An empty `context` selector does not mean that the evidence covers every role or plan. Each number is one combination of role, plan and other conditions, printed at its first use.
- Evidence for one role on a Trial plan shows nothing about another plan.
- The operation view also has the shared questions and the policies of both SDKs. Before you use a value, read its caller and unit. For example, the SDK leaves POST out of its read methods even when a POST generates a report.

## Retries

- After a 429, no transport sends a write again (`retry.after429` and `addon.replayAfter429` are `reads-only`).
- Clockify's own rate-limit answer is a 429 whose `message` is "Too many requests!" or "Too many requests". It refuses a write before it applies it: `rate.apiKey.applied` and `rate.addon.applied` are owner-stated `no`, from the owner's production measurement of 2026-11-18 and 2026-11-19, which no checked-in recording holds. So `runWrite` sends such a write again after a pause (`retry.refusedWrites`).
- A 429 with another body does not show whether the write applied, and nothing sends it again.

For add-on jobs, use the bound workspace (`ctx.clockify` or `bridge.workspace`): it sets the generated retry count to zero, and the bridge retries reads after it checks the job lease. Do not set `maxRetries` per request on the full `bridge.client`: that can start a new attempt after the job check failed. See `addon.peerRetries` in the operation view.

## Read it from code

`behavior(operation)` from `@apet97/clockify115-sdk/behavior` returns the compact view of one SDK operation:

- `effect`: the `value.kind` of its first claim is `read`, `create`, `update`, `delete` or `action`.
- `repeatSafe`, `lag`, `errors` and the other claim lists. Each claim has its evidence label.
- The claims that hold without a role or for the owner's API key, and the `repeatSafe` and `answered` verdicts of each other role. The other rows per role are only in `@apet97/clockify115-sdk/behavior-model.json`.

`inContext(claim, context)` weakens a label outside the role, plan, token or caller time zone that the evidence covers.

The request workflow of the add-on creator (`create-clockify-addon --workflow propose`) uses these views to write the plan of API effects that a reviewer approves. For each operation an add-on declares, the plan says whether it writes and whether a retry is safe, with the evidence label. A write whose `repeatSafe` is not `safe` is listed as a risk: a retry after a lost reply can apply it two times.

## Separate a response from its cause and effect

```sh
npm run model:explain -- debt.receipt-404
```

The parent records HTTP 404 with code 501 for a developer add-on request with the scopes granted. The cause is unknown. Before you draw a conclusion, compare an existing receipt, an expense without a receipt and a missing expense.

```sh
npm run model:explain -- postWorkspacesWorkspaceIdUserUserIdTimeEntries.outcome.0327819581bff15d0212.applied
```

A project manager who created an entry for another user received HTTP 403 with code 501. One follow-up search covered the context completely and found no match; 45 other cases were incomplete. The model infers `applied: no` for this context. The read delay was not measured, so do not send the create again on this inference.

## Check the evidence

| Label | Meaning |
| --- | --- |
| `documented` | The external snapshot has the quoted text at the given JSON pointer. One claim, `delivery.redelivery-window`, quotes a page of Clockify's help instead, with its URL and the date of reading. The `effect.kind` of an operation (`read`, `create`, `update`, `delete`, `action`) classifies the leading verb of the documented summary with a fixed table (`documentedEffect` in `scripts/model/operations.mjs`). It is not an observed effect. |
| `observed` | A cited recording satisfies the rule in the stated context. A conflict keeps every recorded alternative. |
| `inferred` | A named rule connects the conclusion to other claims. Check the parents and the limits of each scan. |
| `unknown` | No value is supported. The output names the missing evidence or the consequence. |

Claims are in [spec/model](../spec/model). People write the operation files and `shared.json`. The files in `derived/` come from the registered recordings. The maps in `resources/` refer to claims by ID.

```sh
npm run model:check            # schema, references and a new computation of the derived claims
npm run model:evidence -- --check   # witnesses, and a new audit against spec/model/audit.json
npm run model:test             # includes deliberately invalid evidence
```

To update [the audit](../spec/model/audit.json) after an input change, run `npm run model:evidence`, read the diff and run the check again.

The model and specification commands exit with 0 on success, 1 if a rule fails and 2 if an argument is invalid or an input is unavailable. An unknown option stops a command before it opens the evidence or replaces a report.

### Policies

`policies.json` records the choices of the SDKs. A `money.*` policy must equal the factor of the observed `scale` claims that it answers (`addInvoiceItem.scale.*`, `updateInvoice.scale.*`). Their rows are in the open `measured` pool (`spec/evidence/recordings/invoice-units.json`, recorded with `scripts/live/invoice-units-probe.mjs` in the developer workspace). No derivation scans that pool.

A policy cites its caller line by content, as `{repo, file, hash}`. `hash` is the sha256 of the trimmed line. In a source path, `C/` is this repository and `A/` is the sibling `addon-ts-sdk` checkout; keep both. There is no line number, so a line that moves still passes. `model:check` computes the line numbers and `model:explain` prints them. N citations of one text in one file must match exactly N lines. A changed or deleted line, or an uncited copy of a cited line, fails with the file and the fix. For a changed caller, run `npm run model:cite -- <C|A> <file> <line>` and replace the old hash. Without the `addon-ts-sdk` checkout the check cannot read the `A/` lines. It then passes and says how many it did not check. The CI of this repository has no such checkout, so run `model:check` in a pair of checkouts before a release.

### Traps

[The trap registry](../spec/model/traps.json) lists behaviors that make a wrong add-on look right, such as a time window sent as UTC instants. Each trap names its claims and recordings and the places that enforce the correct path: a type, an SDK guard, a creator check or the emulator. `npm run model:traps` fails if a trap has only documentation as enforcement and no dated accepted reason, if a cited file or symbol of this repository is gone, or if a cited claim is not in the model.

### Audit details

- The `scan` of a claim is an index into `scans` of the audit. The file and context references there are indexes into `files` and `contexts`. All indexes start at zero, `#rows/` references included.
- One file can have many rows of one recording day. Do not count rows or repeated values as independent days. An incomplete sequence, or a value that the recorder discarded, cannot prove absence.
- The command counts the claims whose supporting rows all come from one file. Several claims can share a recording. An unresolved scan gives no support, however many rows it covers.
- Two rows marked `contrast` show different HTTP statuses after one recorded setting changed, with the same retained request shape. Masked names and identifiers can differ, so the pair does not show why a request failed. Read all alternatives of the context. The message, and whether a write applied, need their own evidence. The scan counts the rows of the shown context; the second row of a contrast comes from another context and can be in another file.
- In a combined-manager probe, the recorder labels the caller for the whole run, and the caller can get project manager access after the setup entry that identifies the account. For that entry, the model matches the returned user ID to the owner's earlier roster in the same workspace and recording. If the roster is incomplete, the match is ambiguous or the run was interrupted, the setup entry gives no role evidence. The status of the entry cannot show the later role set.
- A presence scan counts each reply with the parent object one time, also if the field is missing. The counts below it are of objects, so a list can add several. An unresolved scan separates a verified absence from a field that the recorder can have dropped. Nullability uses only retained values.
- The audit lists unresolved questions and conflicts. Reserved recordings can change aggregate counts by pool and family. They support no claim and identify no counterexample.
