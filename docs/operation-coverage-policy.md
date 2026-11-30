# Operation Coverage Policy

Operation parity is not just a generated report. It is the regression budget for
how much of the corrected Clockify OpenAPI surface is intentionally named,
wrapped, documented, or exposed through SDK, CLI, TS MCP, and GOCLMCP.

## Coverage baseline

The current corrected snapshot has 175 operations. The operation coverage gate
holds the parity summary to exact contract values and no-regression floors.
`check-operation-coverage.mjs` derives every number in this table from
`contract.thresholds` and the current parity summary, so a hand-edited or
stale number reds `make operation-coverage`:

| Metric | Kind | Contract value | Current parity |
|---|---|---:|---:|
| OpenAPI operations | exact | 175 | 175 |
| Generated SDK operations | exact | 175 | 175 |
| Explicitly named SDK operations | exact | 149 | 149 |
| OperationId-derived SDK operations | exact | 26 | 26 |
| MCP operation tools | exact | 175 | 175 |
| TS MCP exact operation/tool matches | floor | 97 | 141 |
| GOCLMCP exact operation/tool matches | floor | 80 | 84 |
| CLI exact command/operation matches | exact | 61 | 61 |
| Curated parity overrides | floor | 32 | 113 |

These numbers are not marketing claims. They are tripwires. If coverage falls,
the change must either restore coverage or update the contract with a deliberate
rationale, risk-register note, and migration/support wording.
## Rules

- `docs/openapi-operations.json` remains the operation inventory truth for this repo.
- `output/ts-sdk/codegen-receipt.json` is the generated SDK reachability truth.
- `docs/operation-dispositions.json` maps every operation to its receipt-derived
  generated group, method, public client path, naming class, and applicable
  evidence identifiers.
- `docs/sdk-operation-naming-classifications.json` governs the exact set of
  operationId-derived operations and fails closed on additions, removals,
  renames, duplicates, or reclassification. It governs names only.
- `docs/operation-evidence-anchor-inventory.json` separately reviews every
  current discrepancy anchor as operation-specific or not operation-specific.
  `docs/operation-evidence-map.json` is the derived 175-row audit: each operation
  either carries its non-empty applicable anchor set or an explicit audited-no-
  applicable-evidence marker and reason. Omitted/duplicate/orphan rows, unreviewed
  ledger anchors, false empty markers, and disposition drift fail closed.
- `docs/operation-evidence-semantic-contract.json` independently pins the
  canonical pagination routes and the validator derives collision-route and
  transitive response-schema sets from current OpenAPI truth. The writer also
  compares the pagination contract with GOCLMCP's `PAGINATED_LIST_OPS` whenever
  the sibling generator is present. Manual inventory drift from those semantic
  sets fails closed.
- `docs/operation-parity.json` remains the cross-surface parity truth and keeps
  generated SDK reachability distinct from TS MCP and GOCLMCP coverage.
- The generated MCP operation tool covers the corrected route and its complete
  request schema. The parity gate compares official routes and exercises every
  corrected route against the synthetic upstream.
- `docs/operation-parity-overrides.json` records non-mechanical mappings.
  Curated absences identify their exact alternative or explain the workflow difference.
- The generated SDK split is exact: 175 reachable operations = 149 explicitly
  named + 26 operationId-derived. Any change requires an explicit
  generator/source and classification decision.
- TS MCP and GOCLMCP exact matches may differ by product scope, but drops from the baseline must be intentional and reviewed.
- CLI exact matches are an EXACT pin, not a floor: the CLI's command surface is deliberately curated (not auto-generated from all 175 operations), so any change requires a reviewed contract edit, matching the SDK-split rows above rather than the append-only TS MCP/GOCLMCP floors.
- Adding operations should update OpenAPI inventory, operation parity, naming taxonomy, product surface, and README tables when user-visible.
- `make operation-coverage` regenerates the ignored codegen receipt through its
  parity-drift prerequisite before running negative fixtures and the canonical
  all-operation validator, so it is safe in a clean archive as well as an
  already-generated worktree.

## Required escalation

Escalate before accepting a coverage drop when:

- A workflow tool disappears from TS MCP or GOCLMCP parity.
- An OpenAPI operation no longer appears exactly once in the codegen receipt or
  disposition and evidence-audit artifacts.
- A discrepancy-ledger anchor lacks an explicit reviewed applicability decision.
- A reviewed anchor set differs from its independent route/schema expectation.
- A generated group/method changes without updating the governed naming
  classification.
- A curated override is removed without a replacement inference or reason.
- The corrected OpenAPI operation count changes.

## Proof gates

- `make operation-coverage` checks no-regression coverage thresholds.
- `make openapi-lint` checks operation count, SDK stamps, pagination, and Last-Page invariants.
- `make operation-parity-drift` checks generated parity metadata is current.
- Its fixture suites prove new, renamed, unclassified, duplicated, missing,
  count-mismatched, reclassified, or semantically misattributed operations fail
  closed.
- `make generator-comparison` checks SDK stamps against generated TypeScript methods.
