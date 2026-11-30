# Clockify OpenAPI Discrepancies — Evidence Ledger

Every place Clockify's published OpenAPI disagrees with the live API, and what
this repo did about it. The corrected spec's shape is the *conclusion*; this
file is the evidence, so a future reader can tell a proven correction from a
documented guess.

## How to read this file

Entries are append-only and roughly chronological, so **read a heading's date
and any banner directly under it before you trust the body**. A quoted banner
means a later wave amended or disproved that entry; the body stays as the
record of what was believed at the time. The most recent wave is the last
section.

Each entry is keyed by a backtick slug in its `###` heading. That slug is the
join key: `docs/operation-evidence-anchor-inventory.json` maps every one of
them to the operations it governs (or records why it governs none), and
`make operation-parity` fails closed if the two sets diverge. Use that file as
the machine-readable index — it is generated-adjacent and cannot drift silently.

## Writing an entry

One entry per divergence — a single schema, enum, pagination quirk, or routing
surprise. Every entry answers the same five questions, and says plainly when it
cannot:

1. **What does official documentation claim?** — a pointer into
   `../official/clockify.official.openapi.yaml` (path / operationId).
2. **What does Clockify actually return?** — the live response, with the probe
   or the curated golden under `fixtures/` that proves it.
3. **Which live test proves it?** — the campaign, the sandbox probe, or the
   replayed fixture. If the entry rests on documentation rather than a probe,
   say so; several below do, and each says which.
4. **Which MCP tool depends on it?** — the `clockify_*` tools, CLI commands and
   SDK methods that consume the shape.
5. **Which uncertainty remains?** — never resolve an open question silently. An
   unanswered question left written is worth more than a confident guess.

## Status vocabulary

`compensated-in-corrected-spec` (the spec models the real behavior) ·
`fixed-in-canonical-source` / `fixed-in-generator-source` (fixed upstream in
GOCLMCP) · `compensated-in-sdk` / `compensated-in-surfaces` (the wire is
unchanged; a consumer layer works around it) · `phantom-confirmed` (the route
is not bound and is quarantined) · `documented` (recorded, no code change) ·
`decision` (a deliberate choice, not a defect) · `open` (still unresolved).

---

## Findings from initial Fern run (2026-05-24)

First `fern check` against `spec/corrected/clockify.corrected.openapi.yaml`
surfaced **9 errors** (blocking generation) and **8 warnings**
(non-blocking). Errors patched in the workspace copy only —
`docs/openapi/clockify-openapi.yaml` in GOCLMCP is unchanged.

## Findings from Fern TS-SDK type-check run (2026-05-24, evening)

First `tsc --noEmit` against the Fern-emitted TS SDK (`output/ts-sdk/`)
surfaced **26 errors across 5 files**, all the same class
(`TS2300/2687/2717` duplicate-identifier interface members on POST
or PATCH request-body shapes). Root cause traced into the generator
script — fix landed at the source. See entry below.

### `gen-clockify-openapi.merge_parameters.destructive-concat` — RESOLVED 2026-05-24

- **Official claim:** N/A — internal generator script behaviour.
- **Actual behavior (deterministic, reproducible):**
  `../GOCLMCP/scripts/gen-clockify-openapi`'s
  `merge_parameters(path_params, op_params)` used
  `path_params.concat(op_params)` to combine path-item-level
  parameters with operation-level parameters. `Array#concat` is
  destructive — it mutates `path_params` in place and returns it.
  The caller captures `path_params` once per path-item and reuses
  it across every operation under that path
  (`scripts/gen-clockify-openapi` line 769). After the first
  operation iteration (alphabetically `get`), `path_params` was
  polluted with the GET's query parameters; the next iteration
  (`patch` / `post`) then inherited those query params into its
  own parameter list. Result: every POST/PATCH on a path that
  shared the path with a GET sibling carried the GET's query
  params, which Fern's TS emitter flattened into the request-body
  interface as duplicate-identifier members alongside the actual
  body fields.
- **Symptom in TS SDK (5 affected files, 26 tsc errors):**
  - `api/resources/balance/.../PatchWorkspacesWorkspaceIdBalanceRequest.ts`: `policyId`, `userId` (× both required and optional declarations)
  - `api/resources/projects/.../CreateProjectRequest.ts`: `name`, `billable`
  - `api/resources/tag/.../TagCreate.ts`: `name`
  - `api/resources/tasks/.../TaskCreateRequest.ts`: `name`
  - `api/resources/timeOffPolicies/.../CreateTimeOffPolicyRequest.ts`: `name`
- **Live evidence:** `tsc --noEmit` against
  `output/ts-sdk/` before the generator fix produced
  `error TS2300: Duplicate identifier 'name'` (and three sibling
  errors per file).
- **MCP tools affected:** none directly — the MCP layer
  (`internal/tools`) consumes the canonical spec, not the Fern SDK.
  But the leaked query params changed the operation's apparent
  signature in the canonical spec, which is misleading on its
  own and could break tool-descriptor inference if any pass
  walks operation parameters.
- **Open questions:** none.
- **Status:** `fixed-in-generator-script`. The one-line patch
  replaces `path_params.concat(op_params)` with
  `(path_params + op_params)` (Array#+ is non-destructive). Inline
  comment block above the change documents the trap so a future
  refactor doesn't reintroduce it. `make gen-openapi` regenerates
  cleanly; all four drift gates (`openapi-drift`, `catalog-drift`,
  `selfinspect-drift`, `raw-allowlist-drift`) pass.
  `go test ./internal/tools/...` still passes. After the regen,
  `fern check` stays at 0 errors / 8 warnings (unchanged), the
  TS SDK regenerates with single-declaration request-body
  interfaces, and `tsc --noEmit` against the SDK exits 0.

### `time-off.request.status.schema-collision` — RESOLVED 2026-05-24

- **Official claim:** spec defined both an *inline*
  `TimeOffRequest.status` object (fields: `changedAt`, `changedBy`,
  `createdAt`, `createdBy`, `note`, `statusType`) AND a *named*
  `#/components/schemas/TimeOffRequestStatus` (fields: `changedAt`,
  `changedByUserId`, `changedByUserName`, `changedForUserName`,
  `note`, `statusType`). The two shapes disagreed on how the actor
  was named and on whether `createdAt`/`createdBy` existed at all.
- **Actual behavior (live probe, 2026-05-24):** real shape is
  ```json
  {
    "statusType": "APPROVED",
    "changedByUserId": "64621fae…",
    "changedByUserName": "Firstname Lastname",
    "changedForUserName": "Firstname Lastname",
    "changedAt": "2026-05-17T23:51:17.160269150Z",
    "note": null
  }
  ```
  For PENDING, `changedByUserId` and `changedAt` come back as `null`
  but the keys are still present. **No `createdBy` field exists at
  any level.** **`createdAt` lives at top level**, not under
  `status` — captured from a separate probe on the same record.
- **Live evidence:**
  `probes/20260524-time-off-requests-approved.json` and
  `probes/20260524-time-off-requests-pending.json` (raw POST search
  response for the sacrificial workspace; saved from `/tmp/`).
- **MCP tools affected:** `clockify_time_off_approve`,
  `clockify_time_off_deny`, `clockify_time_off_requests_get`,
  `clockify_time_off_requests_list`, `clockify_time_off_requests_update`.
- **Open questions:** none. The named schema wins.
- **Status:** `fixed-in-canonical-generator`. The inline status
  definition lived in
  `docs/openapi/sources/clockify-api-probe-lab/openapi.yaml` at
  the `TimeOffRequest` block (lines 719–727); replaced with
  `$ref: '#/components/schemas/TimeOffRequestStatus'`. Manifest
  sha256 + bytes refreshed in `docs/openapi/sources/manifest.json`.
  `make gen-openapi` regenerates `docs/openapi/clockify-openapi.yaml`
  with the corrected ref; all four drift gates (`openapi-drift`,
  `catalog-drift`, `selfinspect-drift`, `raw-allowlist-drift`) pass.
  `go test ./internal/tools/...` still passes. Re-running
  `fern check` and `fern generate --group ts --local` against
  the regenerated spec produces a clean SDK with the correct
  `TimeOffRequestStatus` interface.

### `time-off.request.missing-top-level-fields` — RESOLVED 2026-05-24

The 2026-05-24 probe revealed the canonical `TimeOffRequest` schema
was missing seven top-level fields and two `timeOffPeriod` details
that the live API returns on **100% of records** (audit: 195/195
across PENDING / APPROVED / REJECTED).

| Field | Type | Coverage | Status |
| --- | --- | --- | --- |
| `policyName` | string | 195/195 | added |
| `userName` | string | 195/195 | added |
| `userEmail` | string (format: email) | 195/195 | added |
| `userTimeZone` | string | 195/195 | added |
| `balance` | number (double) | 195/195 | added |
| `createdAt` | string (date-time) | 195/195 | added |
| `requesterUserName` | string | 195/195 | added |
| `timeOffPeriod.halfDayPeriod` | enum | 195/195 | added (`NOT_DEFINED` x171, `SECOND_HALF` x23, `FIRST_HALF` x1) |
| `timeOffPeriod.halfDayHours` | `{start, end}` datetimes / null | 24 set, 171 null | shape narrowed from `additionalProperties:true` |

Also tightened `balanceDiff` to `format: double` for consistency
with `balance`.

- **Live evidence:** same probes as above
  (`probes/20260524-time-off-requests-{approved,pending}.json`)
  plus the in-memory 200-record audit script (output retained in
  this entry).
- **MCP tools affected:** read paths in
  `clockify_time_off_requests_list`, `clockify_time_off_requests_get`,
  and the rehydration in `_approve` / `_deny` / `_requests_update`.
- **Status:** `fixed-in-canonical-generator`. Patched the same
  `TimeOffRequest` block in
  `docs/openapi/sources/clockify-api-probe-lab/openapi.yaml`,
  refreshed `manifest.json` (`126895 → 128402` bytes). `make
  gen-openapi` regenerated `docs/openapi/clockify-openapi.yaml`;
  all four drift gates green, `go test ./internal/tools/...`
  passes. The regenerated TS SDK now has 17 fields on
  `TimeOffRequest` (was 10), an inline `HalfDayPeriod` enum, and
  a typed `HalfDayHours { start, end }` namespace.

### `routes.literal-vs-parameterized.collisions` — RESOLVED-AT-SCHEMA / 8 Fern warnings remain

Three route families have a literal sub-path that collides with a
sibling `{id}` parameterized route. HTTP routers resolve this with
"literal wins" precedence at runtime; at the spec level the
ambiguity is resolved by constraining the ID path-parameter's
`pattern` so the literal segment cannot satisfy the parameterized
template.

| Literal | Parameterized | Family | Path param |
| --- | --- | --- | --- |
| `/workspaces/{ws}/expenses/categories` | `/workspaces/{ws}/expenses/{expenseId}` | expenses | `expenseId` |
| `/workspaces/{ws}/invoices/settings` | `/workspaces/{ws}/invoices/{invoiceId}` | invoices | `invoiceId` |
| `/workspaces/{ws}/scheduling/assignments/publish` | `/workspaces/{ws}/scheduling/assignments/{assignmentId}` | scheduling | `assignmentId` |

- **MCP tools affected:** `clockify_expenses_categories_*`,
  `clockify_invoice_*`, `clockify_scheduling_publish`,
  `clockify_scheduling_assignments_*`.
- **Resolution:** the generator now stamps a Mongo-ObjectID
  `pattern: ^[0-9a-fA-F]{24}$` onto each of the three colliding
  path params (`PATH_PARAM_PATTERNS` in
  `scripts/gen-clockify-openapi`). Verified 19 path-param
  instances carry the pattern after `make gen-openapi`.
  `categories` / `settings` / `publish` (literal sub-paths) cannot
  satisfy a 24-char hex pattern, so any spec-validating consumer
  unambiguously routes them to the literal sibling.
- **Why Fern still emits 8 warnings:** Fern's path-conflict check
  is purely structural — it compares path templates without
  consulting parameter schemas. There is no suppression flag
  (`fern check --help` confirmed). The warnings are a known
  generator quirk on a structurally-resolved spec; they do not
  block generation and the generated SDK is correct.
- **Status:** `fixed-in-canonical-generator` with a residual
  Fern-noise caveat.

### `sdk.resource-duplication` — RESOLVED 2026-05-24

The generated TS SDK had duplicated resource groups because
upstream OpenAPI sources used inconsistent tag spellings for the
same domain (`Project` + `Projects`, `User` + `Users`, etc.). The
generator now collapses 6 variants into 5 canonical plurals
before emitting tags.

| Old tag (variants) | Canonical | Operations |
| --- | --- | --- |
| `Project` (3) | `Projects` (15) | merged |
| `User` (1) | `Users` (6) | merged |
| `Webhook` (1) | `Webhooks` (10) | merged |
| `TimeEntry` (7), `Time entry` (1) | `Time Entries` (14) | merged |
| `TimeOff` (4) | `Time Off` (12) | merged |

- **MCP tools affected:** none directly — MCP tools name themselves
  explicitly. Affects only downstream SDK consumers.
- **Resolution:** the generator now applies a `TAG_RENAMES` table
  in `scripts/gen-clockify-openapi` during the per-operation
  metadata pass. Tag count dropped 37 → 31. After regen, the
  TS SDK has 32 resource groups (was 36 — the four spurious
  singulars `project` / `user` / `webhook` / `timeEntry` are
  gone). `expenses` + `expenseReport` and `timeOff` +
  `timeOffPolicies` are correctly retained as separate domains.
- **Status:** `fixed-in-canonical-generator`.

### `entries.stoptimer.route-404-no-static-resource` — RESOLVED 2026-06-18 (route quarantined; callers on the bound route)

> **AMENDED 2026-08-07.** The cleanup prose below says DELETE returns 204 with
> no body. Both shapes occur: a bare time-entry DELETE answers 204, and the
> policy-scoped time-off request DELETE answers 200 with a body. The
> route-quarantine conclusion is unchanged.

- **What does official documentation claim?** The generated TypeScript SDK exposes
  `timeEntries.stopTimer({ workspaceId, userId, end })`, which issues
  `PATCH /workspaces/{workspaceId}/user/{userId}/time-entries/stop`.
- **What does Clockify actually return?** That `/stop` suffix route is not bound:
  with a real running timer present it returns
  `404 { "code": 3000, "message": "No static resource ...time-entries/stop." }`.
  The bound route is the bare user-scoped PATCH
  (`PATCH /workspaces/{workspaceId}/user/{userId}/time-entries`, the generated
  `timeEntries.updateForUser`), and a minimal `{ end }` body STOPS the timer with
  `200` — **provided the running entry satisfies the workspace's required fields**
  (this sandbox forces a project). The earlier `400` on the bare route was a
  project-less probe entry, not a body-shape problem: `{ end }` alone is sufficient
  for a real running timer.
- **Which live test proves it?** Probed 2026-06-16 (workspace
  `<REDACTED_WORKSPACE_ID>`): `PATCH .../stop` → 404. Re-probed 2026-06-17 with a
  project-bearing running entry: `PATCH .../time-entries` with `{ end }` → **200**
  (timer stopped, `end` applied), `DELETE` cleanup → 204. The `/stop` suffix still
  404s.
- **Which MCP tool depends on it?** `clockify_timer_stop`, `clockify_stop_work`,
  `clockify_switch_work`, and the CLI `clk115 stop`. All now detect a running timer
  via `timeEntries.listInProgress` and stop it via `timeEntries.updateForUser`
  (`{ end }`) — they never call the dead `stopTimer`, and "no timer running" comes
  from an empty in-progress list, not from swallowing a 404. The MCP callers share
  `mcp/src/tools/timer-stop.ts`.
- **Status:** `resolved` (2026-06-18). Callers were migrated to the bound route
  (2026-06-17); the dead `stopTimer` method + `/stop` route are now removed from
  generated output via the GOCLMCP quarantine (added to `PHANTOM_PATHS`, dropped its
  `SDK_METHOD_NAMES` entry, regenerated — live surface 185→184 ops, SDK stamps
  172→171). Tests: `cli/tests/stop.test.ts`,
  `mcp/tests/work-time-tracking.test.ts`, `mcp/tests/server.test.ts`.
- Re-verified 2026-06-20: confirmed-still-holds. /stop suffix routes (user-scoped PATCH and entry-id GET/PATCH with a fake 24-hex id) all return HTTP 404 code:3000 'No static resource ...time-entries/stop.', while the bound bare user-scoped PATCH returns the domain HTTP 404 code:404 'Currently running time entry doesn't exist...' — the routing-layer 3000 vs domain 404 contrast still proves the /stop route is phantom.

---

## Template

### <short slug — e.g. `expenses.create.amount-units`>

- **Official claim:**
- **Actual behavior:**
- **Live evidence:**
- **MCP tools affected:**
- **Open questions:**
- **Status:** `open` | `compensated-in-corrected-spec` | `compensated-in-tool-layer` | `wontfix`

---

## Known discrepancies (seed list — ported from the original API notes)

### `audit-log.actions.closed-enum` — RESOLVED 2026-07-11

- **Official claim:** the source fragment modeled `actions` as arbitrary strings.
- **Actual behavior:** the audit-log service accepts a closed action vocabulary; an invented action
  fails the request rather than acting as an open filter.
- **Live evidence:** the existing Go live suite uses accepted values including
  `CREATE_PROJECT`, `CREATE_CLIENT`, `UPDATE_PROJECT`, and `CREATE_TIME_PERSONAL_MANUAL`; the invalid
  action observed during CLI live proof motivated closing the contract.
- **MCP tools affected:** `clockify_audit_log_search` and CLI `audit-log search`.
- **Open questions:** expand the enum only when a newly observed service action is proven.
- **Status:** `fixed-in-canonical-generator`. GOCLMCP's source fragment now owns `AuditLogAction`, a
  Go test compares it exactly with the tool enum, and the generated SDK exports
  `AUDIT_LOG_ACTIONS` plus `AuditLogAction` for local CLI/MCP validation.

Each of the items below already existed as a one-line
operational rule. Each deserves its own entry here with concrete
probe evidence before the corrected spec is allowed to claim
"live-verified".

- `time-off.requests.list`: POST not GET (official spec says GET);
  GET returns 405. — affects `clockify_time_off_requests_list`.
- `time-off.approve|deny|requests-update`: PATCH returns a sparse
  body; tool layer re-hydrates with a follow-up GET, surfaced via
  `meta.rehydrate_failed`. — affects `clockify_time_off_approve`,
  `_deny`, `_requests_update`.
- `scheduling.assignments.delete`: real route is
  `DELETE /scheduling/assignments/recurring/{id}`; the bare
  `/scheduling/assignments/{id}` returns 404. — affects
  `clockify_scheduling_assignments_delete`.
- `expenses.categories.list`: server caps a single page; un-paginated
  read silently drops categories. — affects
  `clockify_expenses_categories_*`, `clockify_record_expense`.
- `reports.*`: amounts in minor units (cents); `meta.amountUnit` and
  `meta.totalAmount` carry normalized major-unit totals. Family-
  specific totals keys: `totals_summary`,
  `group_totals_summary`, `weekly_totals_summary` — not always the
  legacy top-level `totals`. — affects every `clockify_reports_*`.
- `audit-logs.search`: server caps/ignores `pageSize`; tool reports
  `requested_page_size` and a lower-bound total in meta. — affects
  `clockify_audit_logs_search`.
- `invoices.send`, `webhooks.test`, `invoices.items.update`: no
  upstream endpoint exists; tools return a clean `unsupported` error
  pointing at the working alternative. — affects the three
  respective `clockify_*` tools.
- `holidays.get|update`: not equivalent to `list|create|delete`;
  partial update merges from current state. — affects
  `clockify_holidays_get`, `_update`.
- `expenses.categories.update`: Clockify's PUT requires `name`;
  handler pre-fetches and merges if caller omits. — affects
  `clockify_expenses_categories_update`.
- `groups.update`: requires full desired membership in `user_ids`,
  not a partial append. — affects `clockify_groups_update`.
- `approvals.requests.list`: only `PENDING`, `APPROVED`,
  `WITHDRAWN_APPROVAL` are listable. — affects
  `clockify_approvals_list`.
- `entries.timer.stop`: idle stop is a clean no-op
  (`stopped:false`, `reason:"no timer running"`), not a 404. —
  affects `clockify_entries_timer_stop`.
- `pagination`: most list endpoints return `Last-Page` header, not
  a total. Tools synthesize `total_min` lower-bound on full pages
  rather than an authoritative `total`. — affects every paginated
  `clockify_*_list`.
- `projects.archive` (`PUT /projects/{projectId}/archive`): route is not bound
  on the live API — a real-format projectId returns `404 "No static resource"`.
  Projects are archived through the project update endpoint (`archived:true`),
  which `clockify_projects_update` already exposes; the parity override maps the
  archive operation there. — affects no dedicated tool by design.
- `timeEntries.markInvoicedBulk` (`PATCH /workspaces/{workspaceId}/time-entries/invoiced/bulk`):
  route is not bound on the live API — returns `404` (GOCLMCP sandbox probe `d570aed`).
  The non-bulk mark-invoiced route stays live-success. No TS MCP tool or CLI consumes the
  bulk route; see the `time-entries.mark-invoiced.bulk-route-404-deferred` entry for the
  full record. — affects no tool by design.
- `scheduling.calculateUsersTotals` (`POST /scheduling/assignments/users/totals`):
  route is not bound on the live API — both POST and a GET probe return
  `404 "No static resource"` (vs `405` on the sibling `publish` route that
  exists). The corrected OpenAPI tags it `x-clockify-live-status:
  probe-documented`. No TS MCP tool is exposed; the parity override records it
  as deferred. Revisit if Clockify binds the endpoint. — affects no tool by
  design.

Each of these needs:
- a probe fixture under `probes/`,
- a pointer to the Go live test that proves it,
- and an explicit status (already-compensated vs still-open in the
  corrected spec).

### `fern-check.no-conflicting-endpoint-paths.literal-vs-id-siblings` — DOCUMENTED 2026-05-24

- **Official claim:** Three pairs of routes co-exist in Clockify's
  API surface where a literal sub-segment sits next to a templated
  `{id}` sibling. All six routes are first-class in the upstream
  spec (`docs/openapi/sources/realOPENAPI/{EXPENSES,INVOICES,SCHEDULING}OPEAPI.YAML`
  for the literal halves, and the same files plus
  `clockify-api-probe-lab/openapi.yaml` for the templated halves).
  The pairs:
  - `/workspaces/{workspaceId}/expenses/categories` (literal,
    `getExpenseCategories` / `addExpenseCategory`) vs
    `/workspaces/{workspaceId}/expenses/{expenseId}` (templated,
    `getExpenseById` / `updateExpense` / `deleteExpense`).
  - `/workspaces/{workspaceId}/invoices/settings` (literal,
    `getInvoiceSettings` / `updateInvoiceSettings`) vs
    `/workspaces/{workspaceId}/invoices/{invoiceId}` (templated,
    `getInvoiceById` / `updateInvoice` / `deleteInvoice`).
  - `/workspaces/{workspaceId}/scheduling/assignments/publish`
    (literal, `publishAssignments`, PUT-only) vs
    `/workspaces/{workspaceId}/scheduling/assignments/{assignmentId}`
    (templated; auto-named at canonical line 8756).

  OpenAPI 3.0.3 §4.8.5.4 explicitly defines precedence:
  > "the concrete definition, `/pets/mine`, will be matched first if used"
  so the spec-level "ambiguity" is a known-resolved case where
  concrete > templated.

- **Actual behavior (live probes, 2026-05-24, workspace
  `<REDACTED_WORKSPACE_ID>`):**
  - `GET /expenses/categories` → 200, 140 categories returned
    (probes/`20260524-expenses-categories-list.json`).
  - `GET /expenses/aaaaaaaaaaaaaaaaaaaaaaaa` → 400, error code 501
    `Expense doesn't belong to Workspace`
    (probes/`20260524-expenses-id-not-found.json`).
    Server routed the 24-hex segment to the `{expenseId}` handler.
  - `GET /invoices/settings` → 200, settings payload
    (probes/`20260524-invoices-settings.json`).
  - `GET /invoices/aaaaaaaaaaaaaaaaaaaaaaaa` → 400, error code 501
    `Invoice doesn't belong to Workspace`
    (probes/`20260524-invoices-id-not-found.json`).
  - `GET /scheduling/assignments/publish` → 405,
    `Request method 'GET' is not supported`
    (probes/`20260524-scheduling-publish-get-rejected.json`).
    Confirms the literal endpoint exists; it's PUT-only.
  - `GET /scheduling/assignments/aaaaaaaaaaaaaaaaaaaaaaaa` → 404,
    `No static resource ...` (probes/`20260524-scheduling-assignment-not-found.json`).
    Server routed the 24-hex segment to the `{assignmentId}` handler.
  Both shapes on the server. Concrete-takes-precedence is the
  observed precedence; the spec models reality.

- **Live evidence:** the six probe fixtures listed above, all
  captured 2026-05-24 against `CLOCKIFY_WORKSPACE_ID=<REDACTED_WORKSPACE_ID>`
  with `curl -H "X-Api-Key: $CLOCKIFY_API_KEY"`. Each fixture is the
  raw response body (no editing).

- **MCP tools affected:** none — `internal/tools/` consumes the
  canonical spec, which models both routes. The MCP runtime never
  encounters the spec-level ambiguity; it generates explicit URLs
  per operation. Fern's `no-conflicting-endpoint-paths` rule is a
  static spec-shape check, not a runtime concern.

- **Open questions:**
  1. None on the API behavior side — probes are definitive.
  2. Fern-tooling side: no workspace-level rule-disable mechanism
     exists for OpenAPI-only Fern workspaces as of Fern CLI 5.37.9.
     Tried `fern.config.json check.rules.no-conflicting-endpoint-paths: off`
     and `fern check` rejected it (`Unrecognized key(s) in object: 'check'`).
     Fern's `getRuleSettings` API exists in the CLI bundle but is
     not surfaced for `fern.config.json` against an OpenAPI spec.
     `x-fern-ignore: true` exists but would omit the operation from
     the generated SDK — wrong tool for this case.

- **Status:** `resolved-via-new-parser` (2026-05-24). The
  canonical spec generator (`../GOCLMCP/scripts/gen-clockify-openapi`)
  already stamps `pattern: "^[0-9a-fA-F]{24}$"` on `expenseId`,
  `invoiceId`, and `assignmentId` path params (function
  `stamp_path_param_patterns!`, line 685; allowlist at line 673-677).
  31 pattern annotations land in the canonical YAML. This is the
  OpenAPI-correct disambiguator. Fern CLI 5.37.9's *legacy*
  `no-conflicting-endpoint-paths` rule does not consume `pattern`
  constraints when evaluating path-template overlap, so
  `fern check --warnings` still prints the 8 warnings.

  **Resolution:** invoke `fern check --warnings --from-openapi`
  instead. The new parser parses OpenAPI directly to IR without
  the intermediate Fern Definition tag-grouped service
  representation that triggers the legacy rule. With the new
  parser, the check exits with **"All checks passed"** (0 errors,
  0 warnings). The new parser does report 2 informational notes
  about response/request example summary pairing on POST
  `/workspaces/` — non-blocking, unrelated to the route-conflict
  question.

  `fern generate --group ts --local --force` still uses the
  legacy IR pipeline internally (no `--from-openapi` flag exists
  for generate), so the legacy "8 warnings" line prints in its
  output — but generation succeeds and the resulting SDK is
  clean (`tsc --noEmit` exits 0). The warnings are *informational*
  during generate, not blocking. The user-facing validation
  command (`fern check`) is now 0/0 with the `--from-openapi`
  flag. Workspace `README.md` should be updated to recommend
  `fern check --warnings --from-openapi` for routine validation.

### `time-off-b.yaml.changedForUserName.malformed-inline-yaml` — RESOLVED 2026-05-24

- **Official claim:** `TimeOffRequestStatus.changedForUserName` is
  a nullable string field on the time-off request status object.
  The properly-formed sibling fields (`changedByUserId`,
  `changedByUserName`, `changedAt`, `note`) all use flow-style
  inline YAML `field: { type: string }` (space after the colon).
- **Actual behavior (spec-level bug):** in
  `docs/openapi/sources/clockify-api-probe-lab/openapi-fragments/time-off-b.yaml:157`
  the line was written without a space after the key colon:
  `changedForUserName:{ type: string }`. YAML accepts this leniently
  (some parsers treat it as a scalar key with mapping value, some
  reject), but the bytes propagated into the canonical spec
  unchanged at line 21323. Fern CLI 5.37.9's new `--from-openapi`
  parser correctly flagged this as `Schema property
  changedForUserName: { type should be an object`.
- **Live evidence:** confirmed by running `fern check --warnings
  --from-openapi` from `spec/fern/` before and after the patch.
  Before: 1 warning at line 21323 of the corrected snapshot. After:
  "All checks passed" (modulo 2 unrelated example-pairing notes).
- **MCP tools affected:** none directly. The Go MCP layer parses
  the canonical YAML with `gopkg.in/yaml.v3` which is permissive
  enough to accept the malformed line, so live-test flows for
  `clockify_time_off_*` tools were unaffected.
- **Open questions:** none.
- **Status:** `fixed-at-source`. Single character added (a space
  after the colon) in `time-off-b.yaml:157`. Source manifest
  (`docs/openapi/sources/manifest.json`) updated to record the new
  size (7630 bytes) and sha256
  (`3281b9843cb04b88a886986a638466c2a2c83be190455554c4285f09e8497cc5`).
  `make gen-openapi` regenerates cleanly (193 operations); all four
  drift gates (`openapi-drift`, `catalog-drift`, `selfinspect-drift`,
  `raw-allowlist-drift`) exit 0; `go test ./internal/tools/...`
  passes (10.0s). After refreshing the workspace's
  `spec/corrected/clockify.corrected.openapi.yaml` snapshot,
  `fern check --warnings --from-openapi` reports "All checks
  passed", `fern generate --group ts --local --force` succeeds,
  and `tsc --noEmit` against `output/ts-sdk/` exits 0.

### `gen-clockify-openapi.pagination-params-stamped` — RESOLVED 2026-05-24

- **Official claim:** Clockify's published OpenAPI surfaces (the
  `AIII`, `realOPENAPI`, and `clockify-api-probe-lab` source bundles)
  declare `page` + `page-size` query parameters on a subset of list
  endpoints. As of 2026-05-24 they appear on exactly 7 GET operations:
  `getWorkspaceProjects`,
  `getWorkspacesWorkspaceIdTimeEntriesStatusInProgress`,
  `getBalancesForPolicy`, `getBalanceForUser`,
  `getTimeOffPolicies`, `findWorkspaceUsers`, `findUserTeamManagers`.
- **Actual behavior (live, 2026-05-24, workspace
  `<REDACTED_WORKSPACE_ID>`):** the live API accepts `?page=N&page-size=M`
  and returns a `Last-Page: <bool>` header on 11 *additional* list
  endpoints whose source-spec declarations omit those params. Probe
  evidence (raw JSON bodies + raw response headers) saved as
  `probes/20260524-pagination-<endpoint>.{json,hdr}` for:
  approval-requests, clients, tags, user-groups, custom-fields,
  holidays, scheduling-assignments-all, user-time-entries,
  invoice-payments, project-custom-fields, project-tasks.
  Three additional endpoints from the array-returning-GET survey
  were probed but skipped from the stamping list: `/workspaces`
  (top-level) ignores `page-size` and returns the full collection,
  `/workspaces/{wsId}/balance` returned 404 (likely needs different
  query shape; defer), `/workspaces/{wsId}/holidays/in-period`
  returned 400 (the `start`/`end` params have a stricter format than
  the probe used; defer).
- **Live evidence:** the 17 probe files listed above, plus the
  earlier conflict probes from item 1 that re-confirm the
  workspace + API key shape.
- **MCP tools affected:** none directly. The Go MCP layer doesn't
  parse `x-fern-pagination` and synthesizes its own pagination
  (see the existing entry in this ledger on `pagination: most list
  endpoints return Last-Page header`). The newly stamped params
  make MCP tool descriptors slightly more accurate.
- **Open questions:**
  1. ~~The 3 deferred endpoints (`/workspaces`, `balance`,
     `holidays/in-period`) need follow-up — should they paginate in
     the spec, and if so what query shape do they accept on the live
     API?~~ **RESOLVED 2026-05-24 (re-probe).** All three confirmed
     **NOT paginated**. Full evidence captured under
     `deferred-list-endpoints.not-paginated-or-not-live` below.
     None added to `PAGINATED_LIST_OPS`.
- **Status:** `fixed-in-generator-script`. `scripts/gen-clockify-openapi`
  now carries a `PAGINATED_LIST_OPS` set + `PAGE_PARAM_DEFAULT` /
  `PAGE_SIZE_PARAM_DEFAULT` parameter templates + an
  `ensure_pagination!(op, method, path)` function. The function is
  called from the operation-finalization loop alongside
  `stamp_path_param_patterns!`. It idempotently appends `page` and
  `page-size` query params to any operation listed in
  `PAGINATED_LIST_OPS` that doesn't already declare them. After
  regen, the canonical spec has 18 ops with both params (was 7).
  `make gen-openapi` clean, all four drift gates exit 0,
  `go test ./internal/tools/...` passes (9.2s). `fern check
  --warnings --from-openapi` reports "All checks passed", `fern
  generate --group ts --local --force` succeeds, `tsc --noEmit`
  against `output/ts-sdk/` exits 0.

### `fern.x-fern-pagination.bare-array-unsupported` — HISTORICAL-FERN-LIMITATION 2026-06-01

- **Official claim (Fern docs):** the `x-fern-pagination` OpenAPI
  extension instructs Fern's SDK generators to emit auto-pagination
  helpers (an `AsyncIterable<T>` in the TypeScript SDK). The offset
  schema is `offset: $request.<page-param>`, `results:
  $response.<list-field>`.
- **Actual behavior (live Fern CLI 5.37.9):** the `results` field
  must be a dot-delimited sub-path of the response schema. Strings
  like `$response`, `$response.body`, `$response[*]` are rejected
  at `fern generate` time with errors:
  - `Pagination configuration for endpoint X must define a
    dot-delimited 'results' property starting with $response (e.g.
    $response.results).`
  - `Pagination configuration for endpoint X specifies 'results'
    $response.body, which is not a valid 'results' type.`
- **Live evidence:** `fern generate --group ts --local --force`
  output captured 2026-05-24 against the corrected snapshot with
  `x-fern-pagination` stamped on each of the 18 list ops. 19
  errors fired (one per op + an extra type-validation on
  `getTimeOffPolicies`'s `offset $request.page` referencing a
  `type: string` page param).
- **MCP tools affected:** none. This is an SDK-generator
  limitation; the MCP layer does its own pagination.
- **Open questions:**
  1. Is there a Fern overrides syntax that can wrap a bare-array
     response in a synthetic envelope at SDK-generation time
     without breaking the runtime (where the actual API returns
     the bare array)? Likely not — the SDK would deserialize the
     bare array, hit `.results`, and crash. Doc-fetch attempts on
     `buildwithfern.com/learn/api-definitions/openapi/extensions/pagination`
     and `.../sdks/capabilities/auto-pagination` 404'd; sending a
     direct support@buildwithfern.com question is the documented
     escape hatch.
  2. Until Fern adds bare-array offset support, the TS SDK ships
     without auto-pagination. The wrapper layer planned for item 4
     (`./output/ts-sdk/` → publishable package) can
     ship a hand-written iterator helper that consumes
     `page`/`page-size` and stops on `Last-Page: true`.
- **Status (initial):** `documented-blocking-upstream`. `x-fern-pagination`
  is **not** stamped on any Clockify operation. The `page` and
  `page-size` query params are stamped — that's still a real spec
  improvement consumed by callers, MCP tools, and any downstream
  generator (Speakeasy, Stainless, etc.) that doesn't share Fern's
  strict envelope requirement. Re-evaluate when Fern publishes a
  release that documents bare-array pagination support or when an
  overrides-side workaround is discovered.

#### Update 2026-05-25 — re-verification + upstream issue drafted

- **Fern CLI version check:** still pinned at `5.37.9`; latest on
  npm is also `5.37.9` (see G.3 update above for the version probe).
- **Docs re-check:** the buildwithfern.com pagination docs page now
  enumerates four pagination schemes (offset / cursor / URI / path);
  all examples show `results` pointing to a property inside a response
  object (`$response.results`, `$response.data`, etc.). Bare-array
  responses are still NOT documented as supported. The page also
  notes auto-pagination is "available only for the Pro and
  Enterprise plans" — a separate concern for OSS consumers, but
  doesn't change the bare-array verdict.
- **Re-reproduction (2026-05-25):** stamped `x-fern-pagination`
  with `offset: $request.page, results: $response` on a single op
  (tags GET) on top of the current G.1 snapshot, ran
  `fern generate --group ts --local --force`. Fern emitted:
  ```
  [error] Pagination configuration for endpoint list must define
          a dot-delimited 'results' property starting with
          $response (e.g. $response.results).
  ```
  Same error with `results: $response[*]`. Test mutation reverted.
- **Fern repo issue search:** searched `github.com/fern-api/fern`
  for issues matching `bare array pagination`, `x-fern-pagination
  results response`, `pagination top-level array`, `auto pagination
  openapi`, `pagination results` — zero hits. No existing upstream
  tracking issue.
- **Action:** drafted a complete issue body at
  `spec/evidence/fern-issues/bare-array-pagination-results-path.md`,
  ready to paste verbatim at `https://github.com/fern-api/fern/issues/new`.
  The body ships a minimal repro spec, lists the three rejected
  `results` variants, explains why the limitation matters (bare-array
  APIs in production like Clockify), points at the
  wrapper-side `paginate<T>` + `iterAll` helpers as the current
  workaround, and proposes either `results: $response` or a sentinel
  syntax as the desired fix.
- **Workaround status:** unchanged. The hand-written
  `paginate<T>` (`wrapper/pagination.ts`), `iterAll` /
  `iterPages` (`wrapper/iter.ts`) + `KNOWN_PAGINATED_METHODS`
  drift assertion remain the supported pagination surface. The
  v1.0.0 cut still ships them.
- **Bump posture:** identical to G.3 — we're already on the latest
  CLI + container. Re-check on every Fern release; the filed issue
  is the discovery channel.

- **Updated open questions:**
  1. ~~Is there a Fern overrides syntax that can wrap a bare-array
     response in a synthetic envelope at SDK-generation time?~~
     **Confirmed no.** Doc-fetch on the current pagination docs
     page shows envelope-only examples. Routed to upstream as a
     drafted issue.
  2. Until Fern adds bare-array offset support, the TS SDK ships
     without auto-pagination — **already true and stable**; the
     wrapper's `iterAll` family is the supported entry point.

- **Filing decision 2026-05-25:** the drafted issue body at
  `spec/evidence/fern-issues/bare-array-pagination-results-path.md`
  is **internal evidence only — not filed upstream**. Maintainer
  call (apet97 2026-05-25): the wrapper-side `paginate` / `iterAll`
  helpers are the supported pagination surface and shipping a
  user-facing upstream tracking discussion isn't a current priority.
  Re-open this status if Fern independently lands bare-array
  support or someone else files the issue and we need to track it.

- **Status (updated):** `awaiting-upstream-fix-issue-drafted-internal-only`.
  The hand-written `paginate` / `iterAll` helpers stay; the
  `KNOWN_PAGINATED_METHODS` drift assertion catches regressions.
  When the upstream fix ships (via any channel):
  1. Re-test stamping `x-fern-pagination` on a single op (tags) and
     confirm successful TS generation with an `AsyncIterable<Tag>`
     method.
  2. Expand stamping to all 18 ops in `PAGINATED_LIST_OPS` (mirror
     of the G.1 bisect cadence: one at a time, regen + gates +
     fern generate, count modules).
  3. Bump `wrapper/CHANGELOG.md` `[Unreleased]` to flag the
     hand-written `paginate` + `iterAll` as deprecated; document
     a removal target (v2.0).
  4. Land as v2.0 with the deprecation removed; `iter.ts` +
     `pagination.ts` deleted; subpath exports removed.

#### Update 2026-06-01 — local generator migration

- **Local generator impact:** the required TypeScript SDK generation path no
  longer uses Fern's `x-fern-pagination` implementation. The repo-owned
  generator reads the corrected OpenAPI snapshot directly, emits list methods
  that accept `page` + `page-size`, and preserves `core.HttpResponsePromise<T>`
  so the wrapper's `paginate`, `iterAll`, and `iterPages` helpers remain the
  supported public pagination surface.
- **Proof:** `make sdk-codegen-drift`, `make generator-comparison`, wrapper
  pagination tests, and the broad `make perfect-full` proof cover the local
  replacement path. Fern's bare-array limitation remains useful historical
  evidence, but it is no longer a blocker for this repo's required TS SDK
  generation.
- **Status:** `historical-fern-limitation-local-generator-owned`. Re-open only
  if maintainers intentionally restore Fern as the active TypeScript generator
  or if the local generator stops preserving the wrapper pagination contracts.

### `fern.x-fern-sdk-method-name.drops-resource-modules` — PARTIALLY-RESOLVED 2026-05-24

- **Official claim:** Fern's `x-fern-sdk-method-name` OpenAPI extension
  overrides the operationId-derived SDK method name. Applied per-op,
  it should rename e.g. `getWorkspacesWorkspaceIdTags()` to `list()`
  inside the `tags` resource module without affecting any other op.
- **Actual behavior (Fern CLI 5.37.9, fern-typescript-node-sdk
  3.71.2):** stamping `x-fern-sdk-method-name` on 135 of 193
  operations via a generator post-processor (heuristic deriving
  list / get / create / update / delete / partialUpdate / archive
  from method + URL shape) caused Fern's TS generator to **silently
  drop 12 entire resource modules** from the output:
  - tags, holidays, expenses, expenseCategories, expenseReport,
    files, memberProfiles, reports, sharedReport, timeOffPolicies,
    auditLogReport, entityChangesExperimental.

  The IR (intermediate representation) at
  `/private/var/folders/.../fern-*/ir.json` retained all 31 services
  (`service_tag`, `service_holidays`, `service_files`, ...). Fern
  check passed (`✓ All checks passed`). The Docker container's
  generator log (`/private/var/folders/.../tmp-*-*`) only emitted
  `/src/api/resources/<19 modules>/` paths — never started generating
  the 12 missing modules. No warnings, no errors, no skip messages
  for the dropped modules. The Tag-related types
  (`TagDto`, `ContainsTagFilter`, `ReportTagDto`, `TagsError`) were
  generated under `types/`, confirming the IR knew about the data
  shapes; only the resource module emission was skipped.
- **Live evidence:** the regression reproduces deterministically:
  enabling the `stamp_sdk_method_name!` call in the generator's
  per-op loop and re-running `make gen-openapi` + `fern generate
  --group ts --local --force` drops the 12 modules; removing the
  call brings all 32 back. SDK directory listings + IR snapshots
  captured 2026-05-24 (not committed; reproducible).
- **MCP tools affected:** none. The Go MCP layer doesn't consume
  the TS SDK.
- **Open questions:**
  1. Why does Fern silently drop modules instead of warning? Is
     there a collision with the type namespace (`TagDto` →
     `Tag` derived ID → conflict with `Tags` module)? Fern's
     fern-typescript-node-sdk container source isn't directly
     readable from this workspace.
  2. Does an `x-fern-sdk-group-name` annotation alongside
     `x-fern-sdk-method-name` change behavior? Untested.
  3. Does the new `--from-openapi` parser surface the issue
     differently? `fern generate` has no `--from-openapi` flag at
     CLI 5.37.9, so this can't be tested without a generator-side
     opt-in.
  4. Would stamping `x-fern-sdk-method-name` on only collision-free
     ops (omitting Holidays' second `list` and any other
     intra-group collision) avoid the cascade? Untested; the
     bisect showed the cascade affected Tags (5 ops, all distinct
     methods, no internal collision) too, so collision-avoidance
     alone is unlikely to be the full fix.
- **Status (initial):** `deferred-needs-upstream-investigation`. The
  `stamp_sdk_method_name!` call has been removed from the
  generator's per-op finalization loop and the `derive_sdk_method_name`
  + `stamp_sdk_method_name!` function bodies replaced with a NOTE
  comment block at the same location. Re-enable only after the
  drop-modules behavior is reproduced upstream (file an issue at
  fern-api/fern with this repro) or empirically isolated. Until
  then, SDK callers consume the upstream operationId-derived method
  names (e.g. `tags.getWorkspacesWorkspaceIdTags()`) — long but
  stable, and all 32 resource modules are emitted.

#### Update 2026-05-24 — root cause + partial fix shipped

- **Root cause identified:** stamping `x-fern-sdk-method-name` **alone**
  hoists the operation to the **root client** (`client.list()` instead
  of `client.tags.list()`) and removes it from the resource module. The
  previous 135-op heuristic stamped every CRUDL op with method-name
  only; each stamped op got hoisted to the root, and the 12 affected
  modules' op-sets emptied out enough that Fern's TS generator skipped
  module emission entirely. There is no IR-level name mangling and no
  type collision — the dropped-modules behaviour is downstream of the
  hoist behaviour, not a separate bug.

- **Fix:** pair `x-fern-sdk-group-name: <resource>` with
  `x-fern-sdk-method-name: <verb>` on every stamped op. With both keys
  present, Fern (a) keeps the method under `client.<resource>.<verb>()`
  and (b) emits all resource modules unchanged. Verified with single-op
  bisect (tags GET → `list`) then full CRUDL on tags (5 ops) then full
  CRUDL + `archive` on clients (6 ops). All three iterations produced
  31 resource modules + `index.ts` (matches baseline) and zero hoisted
  methods on the root client.

- **What shipped (27-module subset, 170 ops):** `SDK_METHOD_NAMES` in
  `../GOCLMCP/scripts/gen-clockify-openapi` maps 170 pairs to
  `{group, name}` entries. The session expanded in eight steps:
  - Step 1 (proof-of-concept): tags × 5 CRUDL; clients × 5 CRUDL + 1
    archive = 11 ops.
  - Step 2 (scale-up): projects, tasks, holidays, sharedReports,
    timeOffPolicies, userGroups, webhooks each × 4-5 CRUDL +
    timeEntries × 4 core CRUD = 37 more ops.
  - Step 3 (next-batch cohort): customFields × 7 scoped, expenses × 5,
    expenseCategories × 5 + archive, invoiceItems × 3, invoicePayments
    × 3, policies × 5 + archive = 29 more ops.
  - Step 4 (workflow-verb cohort): approvals × 6 workflow verbs
    (list/submit/submitForUser/resubmit/resubmitForUser/updateStatus),
    timeOff × 5 (list/get/delete/updateStatus/submit), scheduling × 9
    (CRUDL + publish + copy + recurring CRUD) = 20 more ops.
  - Step 5 (specialised cohort): invoices × 9
    (CRUDL + filter + duplicate + export + updateStatus), reports × 4
    (one entry per family: attendance / detailed / summary / weekly)
    = 13 more ops.
  - Step 6 (action-verb cleanups inside stamped modules):
    projects × 9 (createFromTemplate, archive, updateCostRate,
    updateEstimate, updateHourlyRate, updateMemberships,
    updateTemplate, updateUserCostRate, updateUserHourlyRate),
    tasks × 2 (updateCostRate, updateBillableRate),
    timeEntries × 9 (markInvoiced, markInvoicedBulk, listInProgress,
    listForUser, createForUser, startTimer, updateForUser, stopTimer,
    duplicate), holidays × 1 (listInPeriod), sharedReports × 1
    (view), timeOffPolicies × 1 (updateStatus), userGroups × 3
    (listMembers, addMembers, removeMember), webhooks × 5
    (listForAddon, rotateToken, listLogs, searchLogs, updateToken),
    expenses × 1 (downloadReceipt), scheduling × 6 (listPerProject,
    listOnProject, replaceRecurring, getUsersCapacityFiltered,
    calculateUsersTotals, getUserCapacity), timeOff × 1
    (submitForUser) = 39 more ops.
  - Step 7 (small / read-only module fills): auditLogReport × 1
    (search), balances × 3 (listForPolicy, update, getForUser),
    entityChangesExperimental × 3 (listCreated, listUpdated,
    listDeleted), invoiceSettings × 2 (get, update),
    memberProfiles × 2 (get, update), workspaces × 7
    (list, create, get, update, updateCostRate, updateBillableRate,
    addUser) = 18 more ops. Skipped: `files.uploadImage`,
    `roles.{give,remove}UserManagerRole`, `expenseReport.
    generateDetailedReportV1`, per-user workspaces verbs — each
    is already verb-noun shaped.
  - Step 8 (final domain edge-case fills, 3 ops):
    projects × 1 (`setMembers` for POST /memberships, paired with
    sibling PATCH `updateMemberships`), timeOff × 1 (`withdraw`
    for DELETE on the policy-scoped request path, paired with
    admin workspace-level `delete`), balances × 1 (`listForUser`
    for GET on the plural `/users/{uid}/time-off/balances` route,
    paired with sibling singular `getForUser`). 170/191 = 89%
    coverage.

  After each step, regen + all 4 drift gates + `go test ./internal/tools/...`
  + `fern check --warnings --from-openapi` + `fern generate --group ts
  --local --force` stayed green; the wrapper exposes idiomatic CRUDL
  on every stamped module and 0 ops are hoisted to the root client.

- **What's NOT shipped (~4 modules + a handful of ops):** the remaining
  ~24 unstamped ops live in:
  - `files.uploadImage` — already a clean verb-noun name.
  - `expenseReport.generateDetailedReportV1` — the explicit `V1`
    suffix is load-bearing and a rename would lose that signal.
  - `workspaces.{updateUserStatus, updateUserCostRate,
    updateUserHourlyRate}` — already verb-noun shaped.
  - `balances.{getWorkspacesWorkspaceIdTimeOffRequests,
    getWorkspacesWorkspaceIdUsersUserIdTimeOffBalances}` — the
    `Balances`-tagged "time-off-requests" / "time-off-balances"
    read paths; semantic overlap with timeOff / balances; needs
    domain investigation before a rename.
  - Specialised action verbs inside stamped modules that need
    naming review (e.g. `assignOrRemoveProjectUsers` next to
    `updateMemberships`; the timeOff legacy `/policies/...`
    duplicates; `scheduling.changeRecurringPeriod`). Each is a
    per-module-followup, not blocking the current G.1 milestone.

  Specialised action verbs inside the 10 stamped modules also kept
  their operationId-derived names (e.g.
  `client.projects.putWorkspacesWorkspaceIdProjectsProjectIdArchive`,
  `client.timeOffPolicies.changeTimeOffPolicyStatus`,
  `client.holidays.getWorkspaceHolidaysInPeriod`). Naming them is a
  separate per-module call after CRUDL coverage rolls out.

- **Updated open questions:**
  1. ~~Why does Fern silently drop modules instead of warning?~~
     **RESOLVED.** Modules aren't being dropped — they're being emptied
     by the hoist. Fern just doesn't emit empty modules.
  2. ~~Does an `x-fern-sdk-group-name` annotation alongside
     `x-fern-sdk-method-name` change behavior?~~ **RESOLVED.** Yes,
     it's the required complement.
  3-4. Closed by (1).

- **Status (updated):** `resolved-coverage-90pct-residue-is-deliberate`.
  The proven technique ships in `SDK_METHOD_NAMES` covering 170 ops
  across 27 of 31 modules. Coverage by op count: **170/188 = 90.4%
  of total live operations carry idiomatic stamps** (denominator
  shrank from 191 → 188 after the three legacy `time-off-request`
  paths were quarantined as phantom — see
  `timeoff.legacy-policies-requests.phantom-path-quarantined`
  below). The remaining ~21 ops
  split into:
  - **Already-clean operationId names (don't need a rename)** —
    `files.uploadImage`,
    `expenseReport.generateDetailedReportV1` (the `V1` suffix is
    load-bearing), the per-user `workspaces.updateUser*` family,
    `timeEntries.deleteMany`, `scheduling.changeRecurringPeriod`.
  - **Per-module domain edge cases that need additional research
    before a rename** — the timeOff legacy `/policies/{pid}/
    requests` duplicate trio (POST/DELETE/PATCH that mirror the
    `/time-off/policies/...` family on a deprecated path), the
    timeOff `postWorkspacesWorkspaceIdTimeOffRequestsUsersUserId`
    workspace-scoped admin-creates-for-user variant, the timeOff
    `changeTimeOffRequestStatus` policy-scoped status PATCH, and
    the balances `getWorkspacesWorkspaceIdTimeOffRequests` cross-
    reference (a `Balances`-tagged route living at `/time-off/
    requests`).

  Module count stays at 31 + index.ts across all eight expansion
  steps. The technique covers every naming pattern in Clockify's
  surface: pure CRUDL, CRUDL+action, partial CRUDL, scoped naming,
  workflow verbs, family-name verbs, and ~12 distinct action-verb
  patterns (`mark*`, `start/stopTimer`, `rotateToken`,
  `replaceRecurring`, `listFor*`, `update*Rate`, `listCreated/
  Updated/Deleted`, `setMembers`, `withdraw`, etc.). Each of the
  eight expansion steps preserved the invariant "31 modules +
  index.ts, 0 root hoists".

#### Update 2026-06-01 — local generator migration

- **Local generator impact:** the required TypeScript SDK generator now treats
  `x-fern-sdk-group-name` and `x-fern-sdk-method-name` as legacy naming hints,
  not as Fern-specific runtime dependencies. The local generator consumes the
  paired hints directly and emits 31 resource modules without the historical
  root-hoist/module-drop behavior.
- **Proof:** `make sdk-codegen-drift` verifies reproducible local output and
  `make generator-comparison` verifies the generated method map against the
  OpenAPI naming hints.
- **Status:** `resolved-local-generator-consumes-legacy-hints`. The
  `x-fern-*` extension names remain in the OpenAPI snapshot for continuity;
  rename them only as a separate compatibility cleanup after generator and
  method-map parity pass.

### `tag-renames.singular-to-plural` — RESOLVED 2026-05-24

- **Official claim:** Clockify's published OpenAPI tags mix singular
  and plural for collection-shaped resources — `Tag` next to
  `Tasks`, `Client` next to `Users`, `Policy` next to `Roles`,
  `Approval` next to `Workspaces`, `Balance` next to `Webhooks`.
  Fern's TS generator names resource modules after the tag, so the
  inconsistency surfaces as mixed-case SDK shape:
  `client.tag.getX()` vs `client.tasks.getY()`.
- **Actual behavior:** 5 tag values were unchanged across the
  generator's `TAG_RENAMES` map and produced singular SDK module
  names: `tag`, `client`, `policy`, `approval`, `balance`. All five
  reference collection-shaped resources (multiple records per
  workspace). The brief item 7 calls these out as "an annoying UX
  inconsistency for SDK users."
- **Live evidence:** SDK resource-module directory listings before
  and after the rename:
  - Before: `tag`, `client`, `policy`, `approval`, `balance` (+ 27 others).
  - After: `tags`, `clients`, `policies`, `approvals`, `balances` (+ 27 others).
- **MCP tools affected:** none — `internal/tools/` doesn't depend
  on tag spelling.
- **Open questions:**
  1. ~~`SharedReport` (already PascalCase one-word) becomes module
     `sharedReport`. Should it be `sharedReports` for collection
     consistency?~~ **RESOLVED 2026-05-24.** Added
     `"SharedReport" => "Shared Reports"` to `TAG_RENAMES`; the
     two-word string drives Fern's casing to `sharedReports`. Five
     ops covered: public bare GET, list, create, update, delete.
     SDK module now `client.sharedReports.*`.
  2. `Scheduling` is an action category, not a collection. Leaving
     as-is.
- **Status:** `fixed-in-generator-script`. `TAG_RENAMES` in
  `../GOCLMCP/scripts/gen-clockify-openapi` extended with
  five new entries:
  `"Approval" => "Approvals"`,
  `"Balance" => "Balances"`,
  `"Client" => "Clients"`,
  `"Policy" => "Policies"`,
  `"Tag" => "Tags"`.
  After regen, the SDK ships with 32 plural-shaped resource modules
  (was 27 plural + 5 singular). All gates green:
  `make {openapi,catalog,selfinspect,raw-allowlist}-drift → 4× EXIT 0`,
  `go test ./internal/tools/... → ok`, `fern check --warnings
  --from-openapi → All checks passed`, `fern generate --group ts
  --local --force → success`, `tsc --noEmit → EXIT 0`.

### `deferred-list-endpoints.not-paginated-or-not-live` — RESOLVED 2026-05-24 (re-probe)

Re-probed the three list endpoints that the initial 2026-05-24 pass
deferred from `PAGINATED_LIST_OPS` (see
`gen-clockify-openapi.pagination-params-stamped` open question 1).
Conclusion: **none of the three paginate**; none added to
`PAGINATED_LIST_OPS`. Two ignore pagination params; one returns 404
on the bare route (the granular variants — already in
`PAGINATED_LIST_OPS` — are the live equivalents).

| Path                                             | HTTP | Items | `page` honored | `page-size` honored | Decision                            |
| ------------------------------------------------ | ---- | ----- | -------------- | ------------------- | ----------------------------------- |
| `GET /workspaces`                                | 200  | 28    | no             | no (tried all 5)    | not paginated                       |
| `GET /workspaces/{wsId}/balance?policyId=…`      | 404  | n/a   | n/a            | n/a                 | route absent live (use granular)    |
| `GET /workspaces/{wsId}/holidays/in-period`      | 200  | 5     | no             | no                  | not paginated                       |

- **Official claim:** the canonical spec
  (`spec/corrected/clockify.corrected.openapi.yaml`) lists all three
  as first-class `200 OK → array<T>` operations.
- **Actual behavior (live, 2026-05-24, sandbox workspace
  `<REDACTED_WORKSPACE_ID>`):**
  1. `GET /workspaces?page=1&page-size=1` returned **all 28** records
     (200 102 bytes). Also tried `?per_page=1`, `?size=1`, `?limit=1`,
     `?pageSize=1` — every variant returned the full 28-record list
     unchanged. The endpoint is a collection enumerator with no
     server-side paging.
  2. `GET /workspaces/{wsId}/balance?policyId=<real>` returned
     `HTTP 404 {"message":"No static resource v1/workspaces/{wsId}/balance.","code":3000}`.
     The bare `/balance` route does not exist on the live API. The
     granular routes `/workspaces/{wsId}/time-off/balance/policy/{policyId}`
     and `/workspaces/{wsId}/time-off/balance/user/{userId}` are the
     live equivalents and are **already stamped** in
     `PAGINATED_LIST_OPS`.
  3. `GET /workspaces/{wsId}/holidays/in-period?assigned-to=<user>&start=<iso8601>&end=<iso8601>`
     returned 5 records (HTTP 200). Re-probed with
     `&page=1&page-size=2` → still 5 records. Re-probed
     `&page=2&page-size=2` → same 5 records with the same IDs.
     Pagination params are silently accepted and ignored.

- **Live evidence (all `2026-05-24`, ignored by `.gitignore`):**
  - `probes/20260524-deferred-workspaces-paged.{json,hdr}`
  - `probes/20260524-deferred-balance-policy.{json,hdr}`
  - `probes/20260524-deferred-holidays-in-period.{json,hdr}`
  - `probes/20260524-deferred-holidays-paged.{json,hdr}`
  - `probes/20260524-deferred-holidays-p2.{json,hdr}`

- **MCP tools affected:** none.
  `clockify_workspaces_*` lists the user's workspaces without
  pagination today; `clockify_time_off_balance_*` already routes to
  the granular endpoints; `clockify_holidays_in_period_*` (if any)
  works in single-shot mode.

- **Open questions:**
  1. ~~The bare `/workspaces/{wsId}/balance` operation exists in the
     canonical spec but returns 404 live. Should it be marked
     `x-clockify-live-status: live-404` and demoted to
     `probe-documented-only`, or removed entirely in favour of the
     two granular routes?~~ **RESOLVED 2026-05-24 (session 2,
     follow-up).** Added `["get", "/workspaces/{workspaceId}/balance"]`
     and `["patch", "/workspaces/{workspaceId}/balance"]` to
     `PHANTOM_PATHS` in `../GOCLMCP/scripts/gen-clockify-openapi`.
     The merger quarantines both ops on every regen with an audit-trail
     reason. After regen the canonical spec carries **191 operations
     (was 193)** and the raw-write allowlist drops to **134 routes
     (was 136)**. The granular `/time-off/balance/policy/{policyId}`
     and `/time-off/balance/user/{userId}` routes remain the live API
     surface; both are in `PAGINATED_LIST_OPS` and unchanged.
  2. Why does `/workspaces` top-level return the full collection
     unconditionally? It's a self-referential enumeration ("my
     workspaces") so the user typically has ≤ 100; the server may
     have decided pagination is unnecessary. No fix needed in this
     SDK.

- **Status:** `documented-not-paginated` (the holidays + workspaces
  top-level bits) **and** `phantom-path-quarantined` (bare `/balance`,
  GET + PATCH). No change to `PAGINATED_LIST_OPS`. The `wrapper/`
  package's `balances` module now exposes only the granular
  `getBalanceForUser` / `getBalancesForPolicy` / `updateBalance`
  operations.
- Re-verified 2026-06-20: confirmed-still-holds. Live: bare /balance still 404 code:3000 phantom; /workspaces?page-size=1 returns full collection (30 items, page-size ignored); /holidays/in-period ignores page-size (29-item bare array); granular /time-off/balance/user/{userId} paginates (50 of 966, last-page:false). No change to PAGINATED_LIST_OPS warranted.

### `getTimeOffPolicies.sort-order.enum-tightened` — RESOLVED 2026-05-24

- **Official claim:** Clockify's public docs page for `Time Off
  Policies → Get policies on a workspace` declares the `sort-order`
  query parameter as `string` with `default: ASCENDING` — but the
  rendered field carries only two valid values (`ASCENDING`,
  `DESCENDING`), matching the enum on every other `sort-order` param
  in the API. The canonical generator already exposes
  `BalanceSortOrder` with that enum (lines 15079-15084 of
  `docs/openapi/clockify-openapi.yaml`).
- **Actual behavior:** the source-bundle declaration in
  `docs/openapi/sources/realOPENAPI/POLICIESOPENAPI.YAML:74-80`
  modelled `sort-order` as a plain `type: string` with a default, no
  enum. The canonical preserved the looser shape. The Fern-generated
  TS SDK therefore typed
  `GetTimeOffPoliciesRequest['sort-order']` as `string`, losing the
  enum surface that the official docs imply.
- **Live evidence:** verified directly against Clockify's official
  API reference (visible at the policies endpoint section);
  cross-checked against the `BalanceSortOrder` enum reused by the
  balance routes.
- **MCP tools affected:** none — the Go MCP layer doesn't read
  `sort-order` for policies today.
- **Open questions:** none. `BalanceSortOrder` was not reused
  verbatim because its name implies a balance-only scope; an inline
  enum at the param level lets the Fern generator emit a
  semantically-scoped `GetTimeOffPoliciesRequestSortOrder` type next
  to the request. If a future cycle consolidates every
  `sort-order` field, rename `BalanceSortOrder` → `SortOrder` and
  ref both call sites.
- **Status:** `fixed-at-source`. Added the enum + restated default
  in `docs/openapi/sources/realOPENAPI/POLICIESOPENAPI.YAML`,
  refreshed source manifest (28915 → 28976 bytes; sha256
  `1228ecd0ffa99882bbc284b4df517eb05703ce046fc1f5b7eccf96491029f881`).
  `make gen-openapi` clean; all four drift gates pass;
  `go test ./internal/tools/...` passes (10.3s);
  `fern check --warnings --from-openapi` reports "All checks passed"
  modulo the 2 unrelated example-pairing notes;
  `fern generate --group ts --local --force` succeeds; the regenerated
  TS SDK exposes
  `GetTimeOffPoliciesRequestSortOrder = { Ascending: "ASCENDING",
  Descending: "DESCENDING" }` at
  `src/api/resources/timeOffPolicies/types/GetTimeOffPoliciesRequestSortOrder.ts`;
  `tsc --noEmit` clean; `npm pack --dry-run` yields 2899 files /
  331.8 kB (was 2895 / 331.6 kB before — added the enum + its
  declaration + sourcemap + index re-export).

### `getBalanceForUser.page-types.docs-claim-string` — DOCUMENTED 2026-05-24

- **Official claim:** Clockify's public docs render `page` and
  `page-size` on `getBalanceForUser` (`GET
  /workspaces/{wsId}/time-off/balance/user/{userId}`) as
  `string <= 1000` and `string [1..200]`. The same docs page renders
  `page` and `page-size` on the sibling `getBalancesForPolicy`
  endpoint as `integer <int32>`.
- **Actual behavior:** both balance endpoints' source-bundle
  declarations in
  `docs/openapi/sources/realOPENAPI/BALANCEOPEANI.yaml` normalize
  these params to `type: integer, format: int32` with consistent
  min/max constraints (consistent with the broader API where every
  other `page` / `page-size` is int32). The live API accepts integer
  values on both routes.
- **Live evidence:** the source bundle is the local-curated truth;
  the Clockify docs are inconsistent across the two sibling
  endpoints (string for one, integer for the other) which is almost
  certainly a docs-generation artefact rather than a real API
  contract.
- **MCP tools affected:** none.
- **Open questions:** the docs inconsistency is not worth chasing
  upstream — the integer shape ships in both source bundle and
  canonical YAML, and live API calls work fine.
- **Status:** `documented-prefer-source-bundle`. No spec change.
  This entry exists so a future reviewer who reads the official
  docs paste and notices the string-vs-int divergence sees the
  decision already taken.
- Re-verified 2026-06-20: confirmed-still-holds. Live getBalanceForUser accepts integer page-size=50 -> HTTP 200, 50 of 966 items, last-page:false; the integer (int32) shape in the source bundle/canonical YAML is correct and the docs' string rendering remains a docs artefact -- no spec change.

### `fern.sdk.auth.addonToken-typed-required-but-mutually-exclusive` — CLOSED-BY-LOCAL-GENERATOR 2026-06-01

- **Official claim:** Clockify's OpenAPI declares two security schemes
  `ApiKeyAuth` (header `X-Api-Key`) and `AddonTokenAuth` (header
  `X-Addon-Token`). The per-operation `security` block is
  `[{ApiKeyAuth: []}, {AddonTokenAuth: []}]` — an OR relationship per
  OpenAPI 3.0.3 §4.8.30.3 (any one of the listed requirements must
  be satisfied).
- **Actual behavior (Fern-generated TS SDK):** the emitted
  `BaseClientOptions` type at `wrapper/src/BaseClient.ts` declares
  **both** auth fields as **required**:
  ```typescript
  export type BaseClientOptions = {
    ...
    addonToken: core.Supplier<string>;   // ← REQUIRED
    ...
  } & HeaderAuthProvider.AuthOptions;    // ← apiKey: core.Supplier<string> REQUIRED
  ```
  Constructing the client with both populated causes Clockify to
  reject the request with HTTP 401 + body `{"message":"Multiple or
  none auth tokens present","code":1000}` — the SDK sends both
  `X-Api-Key` and `X-Addon-Token` headers; Clockify enforces
  exclusivity at the runtime layer that Fern's type system doesn't
  model.

  Workaround in `wrapper/tests/sandbox.test.ts`: pass `addonToken:
  (() => undefined) as unknown as () => string`. The supplier yields
  `undefined`, which the header-merge logic at the request layer
  drops, so only `X-Api-Key` ships.
- **Live evidence:** vitest run 2026-05-24:
  - Without workaround: `ClockifyApiError: Status code: 401` on every call
    (4 of 4 tests failed).
  - With workaround: 4 of 4 tests pass (tag list / round-trip / projects
    pagination / invalid tagId rejection).
- **MCP tools affected:** none — Go MCP layer hand-codes auth.
- **Open questions:**
  1. Can Fern's OpenAPI parser be taught that OR-related security
     schemes should yield two MUTUALLY EXCLUSIVE optional fields in
     `BaseClientOptions` (not two required)? Likely yes via an
     `x-fern-...` annotation — needs investigation. Could be the
     spec, not Fern (e.g. the security blocks may need an `OR`
     marker that Fern doesn't infer from OAS 3.0.3 §4.8.30.3
     semantics).
  2. Should the SDK's `BaseClientOptions.apiKey` field default to
     `process.env.CLOCKIFY_API_KEY` and `addonToken` default to
     `process.env.CLOCKIFY_ADDON_TOKEN`? Useful ergonomic default;
     not yet wired.
- **Status (initial):** `workaround-applied`. The wrapper's published
  SDK shape ships with the required-typed `addonToken` field; the
  README's quick-start example reflects the actual usage pattern
  (apiKey-only) but should also document the addonToken-undefined
  cast until Fern fixes the upstream type. Recommend filing this
  as a Fern issue with the OR-vs-AND security-scheme inference
  question.

#### Update 2026-05-25 — upstream investigation

- **Fern CLI version check:** `npm info fern-api version` returns
  `5.37.9` (latest); confirmed against the full version list — no
  newer release exists since the issue was first documented.
- **TS-SDK generator container check:** Docker Hub's
  `fernapi/fern-typescript-node-sdk` `latest` tag points at
  `3.71.2`, the same version pinned in `spec/fern/generators.yml`.
- **Fern repo issue search:** searched `github.com/fern-api/fern`
  for issues matching `security scheme`, `addonToken`, `multiple auth`,
  `security alternative`, `either security`, `BaseClientOptions required`.
  The single hit (#5707, "Support Multiple Required Headers — OpenAPI
  Security Scheme") is about Fern Docs and the AND-case (both headers
  required); does not cover our OR-case.
- **Action:** drafted a complete issue body at
  `spec/evidence/fern-issues/addonToken-or-security-required-fields.md`,
  ready to paste verbatim. The body cites OAS 3.0.3 §4.8.30.3, ships
  a minimal repro spec, names the affected generator container +
  version, shows the workaround in use, and proposes a discriminated-
  union typing as the desired fix. The user needs to file it via
  `https://github.com/fern-api/fern/issues/new` and capture the
  resulting issue number back here.
- **Workaround status:** unchanged. The `createClockifyClient()`
  factory at `wrapper/create-client.ts` continues to hide the
  `NULL_SUPPLIER` cast behind a discriminated-union options shape;
  this is the documented public API and stays as-is until the
  upstream fix lands.
- **Bump posture:** because the latest container is already on
  `3.71.2` (matching our pin) and the latest CLI is already
  `5.37.9` (matching our pin), there is no version we could bump to
  in order to pick up a fix — we are at the upstream's current
  shipped surface. Re-check on every Fern release; an upstream PR
  comment will arrive on the filed issue once a fix lands.

- **Updated open questions:**
  1. ~~Can Fern's OpenAPI parser be taught that OR-related security
     schemes should yield two MUTUALLY EXCLUSIVE optional fields?~~
     **Routed to upstream as a drafted issue.** No further local
     action until Fern responds.
  2. ~~Should the SDK's `BaseClientOptions.apiKey` field default to
     `process.env.CLOCKIFY_API_KEY` and `addonToken` default to
     `process.env.CLOCKIFY_ADDON_TOKEN`?~~ **DONE (session 4,
     2026-05-25).** `createClockifyClient()` (no args) now reads
     `CLOCKIFY_API_KEY` (preferred) or `CLOCKIFY_ADDON_TOKEN` from
     the environment at construction time. Explicit options always
     win over env vars; empty-string env values are treated as
     absent; both-explicit still throws (the Clockify-runtime
     constraint is enforced unchanged). The TS type adds a third
     `{ apiKey?: never; addonToken?: never }` union branch so `{}`
     is type-valid. Six new vitest cases cover the env-fallback
     matrix. Independent of question (1) — the wrapper-side ergonomic
     ships now without waiting for Fern's upstream typing change.

- **Filing decision 2026-05-25:** the drafted issue body at
  `spec/evidence/fern-issues/addonToken-or-security-required-fields.md`
  is **internal evidence only — not filed upstream**. Maintainer call
  (apet97 2026-05-25): the workaround in the wrapper's
  `createClockifyClient()` factory is stable and the upstream
  discussion isn't a current priority. Re-open this status if the
  Fern team independently lands a fix or someone else files the
  issue and we need to track it.

- **Status (updated):** `awaiting-upstream-fix-issue-drafted-internal-only`.
  The cast-removal path is gated on a Fern release that changes
  `BaseClientOptions` typing; nothing to remove now. When the
  upstream fix ships (via any channel):
  1. Bump `spec/fern/fern.config.json` `version` and
     `spec/fern/generators.yml`'s container tag (CONTRIBUTING.md hard stops
     requires explicit approval for these bumps).
  2. Regenerate; verify the new `BaseClientOptions` shape.
  3. Remove `NULL_SUPPLIER` from `wrapper/create-client.ts`.
  4. Remove the `addonToken: (() => undefined) as unknown as () => string`
     cast from `wrapper/tests/sandbox.test.ts`.
  5. Update `wrapper/README.md` Authentication section to drop the
     cast caveat.
  6. Land as the v1.0.0 cut — typed-correct auth surface is a
     v1.0.0 acceptance-criterion bullet.

#### Update 2026-06-01 — local generator retires the workaround

- **Local generator impact:** `scripts/generate-sdk-from-openapi.mjs` now emits
  mutually exclusive generated auth types for `apiKey` and `addonToken`, and
  `wrapper/create-client.ts` no longer needs the `NULL_SUPPLIER` cast. The
  wrapper-facing `createClockifyClient` API keeps the same XOR behavior and
  environment fallback semantics.
- **Proof:** wrapper auth tests cover api-key/addon-token exclusivity and
  environment precedence, `npm run type-check -w clockify-sdk-ts-115` proves
  the generated types, and live sandbox SDK proof exercises the api-key path
  without an addon-token workaround.
- **Status:** `closed-by-local-generator`. The internal Fern issue draft remains
  historical evidence only; no upstream Fern fix is required for the active
  repo-owned SDK generation path.

## Generator choice — Phase 0 spike for the Stainless/Speakeasy-quality push

### `generator.choice.fern-vs-stainless-vs-speakeasy` — DECIDED 2026-05-24

- **Official claim:** N/A — internal toolchain decision driven by
  the Phase 0 spike of the SDK quality push.
- **Actual behavior:** Three SDK generators were considered for
  emitting the Clockify TypeScript SDK from
  `spec/corrected/clockify.corrected.openapi.yaml`:
  1. **Fern 5.37.9** (historical production before 2026-06-01) — generated 723 TS files,
     0 errors, 0 hints with `fern check --from-openapi`. Synced into
     `wrapper/src/`, type-checked, built, tested.
  2. **Speakeasy 1.763.6** — `speakeasy generate sdk --lang
     typescript --schema spec/corrected/... --out
     experiments/speakeasy --auto-yes` halted with a
     `generator-duplicate-properties` validation error on the `rtl`
     (line 18970) vs `RTL` (line 18963) fields of
     `components.schemas.OpenapiInvoiceExportFields`. Both are real
     Clockify API fields (distinct semantics: `RTL` is `writeOnly`,
     `rtl` is read-write), and the spec is internally conformant —
     Speakeasy's identifier-normalization refuses to emit a TS type
     with two fields of the same identifier. 199 additional spec
     hints (mostly `generator-missing-error-response`,
     `generator-duplicate-inline-schemas`, `generator-pagination`,
     `generator-retries`), 4 style warnings, 4 unused-component
     warnings. No TS files were emitted.
  3. **Stainless** — not evaluated. SaaS-only (no CLI); evaluating
     requires registering at stainless.com, uploading the spec via
     portal, and downloading the generated ZIP. Deferred per scope
     decision after Speakeasy's hard failure. See
     `generator-comparison.md` "What this comparison does NOT
     answer" for the conditions under which it should be reopened.
- **Live evidence:**
  - `generator-comparison.md` (alongside this file) — full rubric
    with per-cell evidence, and the canonical record of this spike.
  - The raw Speakeasy transcript and its scaffolded `gen.yaml` lived under
    `experiments/`, retired in the 2026-07-24 repo-hygiene pass once every
    conclusion had been absorbed above. Recover from history with
    `git log --all --diff-filter=D -- experiments/speakeasy.log`.
- **MCP tools affected:** none directly. The Go MCP layer
  (`internal/tools/...` in GOCLMCP) consumes the canonical spec at
  `../GOCLMCP/docs/openapi/clockify-openapi.yaml`, not the
  Fern-generated TS SDK. Speakeasy's `enableMCPServer` config could
  in principle displace the hand-written Go MCP layer — a separate
  strategic call NOT made by this entry.
- **Open questions:**
  1. Will Clockify upstream the `rtl` vs `RTL` collision (rename
     one of the fields)? If yes, the Speakeasy verdict reopens.
  2. Will Speakeasy ship a `disable-rule` flag for
     `generator-duplicate-properties`? If yes, reopen.
  3. Should we ever evaluate Stainless? Likely same `rtl/RTL`
     collision since Stainless also normalizes identifiers. Only
     worth re-running Phase 0 if a future reviewer disagrees.
- **Status:** `superseded-by-local-generator`. The wrapper-side quality
  plan initially executed against Fern's output, but the active required TS SDK
  emitter is now the repo-owned local generator.

#### Update 2026-06-01 — final generator choice

- **Decision:** replace Fern as the required TypeScript SDK emitter with
  `scripts/generate-sdk-from-openapi.mjs`, a deterministic repo-owned generator
  that reads `spec/corrected/clockify.corrected.openapi.yaml` and emits
  `output/ts-sdk/**` before `wrapper/scripts/sync-sdk.mjs` refreshes
  `wrapper/src/**`.
- **Rationale:** Speakeasy still cannot pass the real `RTL`/`rtl` collision
  without changing API truth, Stainless remains hosted/account-based, and Fern
  adds Docker/vendor-specific generator behavior that this repo no longer needs
  for the required proof path.
- **Status:** `decided-local-repo-owned-generator`. Historical generator
  evidence remains in this ledger so future agents understand why the local
  generator owns the active SDK surface.

## Webhook delivery — signature scheme

### `webhook.signature-scheme.shared-secret-not-hmac-doc-only` — DOCUMENTED 2026-05-24

- **Official claim:** Clockify webhook delivery uses a per-webhook
  `authToken` (32-char shared secret) sent in the
  `Clockify-Signature-Token` HTTP header on every delivery.
  Verification is a constant-time string compare against the stored
  token. Two source citations:
  1. `../../../GOCLMCP/docs/openapi/sources/clockify-api-probe-lab/openapi-fragments/webhooks-a.yaml`:
     `authToken: {type: string, description: "Header value Clockify
     sends as Clockify-Signature-Token; rotate via /token endpoint."}`
  2. `../../../GOCLMCP/docs/openapi/sources/clockify-api-probe-lab/WEBHOOKDOC.md`
     line 340: `Creating a webhook generates a new token which can
     be used to verify that the webhook being sent was sent by
     Clockify, as it will always be present in the header.`
- **Actual behavior:** NOT live-probed yet. The wrapper's
  `verifyClockifyWebhook` and `constructEvent` helpers ship to
  v0.x assuming the documented scheme is accurate. They do
  case-insensitive header lookup, constant-time `Buffer` compare
  via `node:crypto.timingSafeEqual`, and pad-to-equal-length to
  avoid throwing on length mismatch.
- **Live evidence:** none yet. To probe: register a Clockify
  webhook against a test endpoint that logs all incoming headers +
  body; trigger one event; capture the request; confirm the header
  name is exactly `Clockify-Signature-Token` (or a case variant)
  and the value is the unhashed `authToken` (NOT an HMAC over the
  payload). The synced `Webhook.authToken` field docstring says
  "HMAC secret" which conflicts with the probe-lab doc's
  shared-secret-comparison model — one of the two is wrong.
- **MCP tools affected:** none — the Go MCP layer in GOCLMCP does
  not currently expose webhook verification. The wrapper's new
  `clockify-sdk-ts/webhooks` subpath is the first SDK surface that
  enforces this scheme.
- **Open questions:**
  1. Header name: exactly `Clockify-Signature-Token`? Any
     case variation (e.g. `clockify-signature-token` per HTTP
     normalization in Node)? Helpers do case-insensitive lookup so
     this is robust either way, but the canonical form should be
     confirmed.
  2. Value form: bare 32-char token (matches `authToken`) or
     prefixed (`Token <value>`, `Bearer <value>`)? Helpers assume
     bare; a prefix would make them fail-closed.
  3. HMAC-vs-shared-secret: the `Webhook.authToken` docstring
     ("HMAC secret. Treat as a credential; never log.") conflicts
     with the probe-lab doc's plain-token-comparison model.
     Resolve via a live probe; if HMAC, the verifier needs a
     full rewrite (compute HMAC-SHA256 over the canonical payload
     + compare to header).
  4. Replay protection: any timestamp header for tolerance-based
     replay rejection (Stripe-style)? Doc doesn't mention one.
- **Status:** `verifier-shipped-on-doc; live-probe-pending`. The
  wrapper's verifier ships against the documented scheme. If a
  live probe (next time someone configures a Clockify webhook
  end-to-end) shows a different scheme, this entry reopens and the
  helpers update accordingly. Until then, the documented scheme is
  the authoritative source.

## Webhook delivery — payload shape (flat vs. envelope)

### `webhook.payload-shape.flat-vs-envelope` — DOCUMENTED 2026-08-07

- **Official claim:** two independent, disagreeing, UNVERIFIED
  sources — neither is `docs/openapi/clockify-openapi.yaml`,
  since webhook delivery bodies are not modeled in the OpenAPI spec:
  1. `wrapper/webhook-events.ts`'s `ClockifyWebhookEvent` (the
     default `TPayload` for `constructEvent`) is a FLAT,
     `event`-discriminated union, ported from the reference catalog
     at `clockify-typescript-sdk/src/webhook-payloads.ts` (an
     external, unrelated SDK's own webhook typing, not a Clockify
     official source).
  2. `wrapper/tests/fixtures/webhook-events/*.json` (4 fixtures) are
     synthesized against `WEBHOOKDOC.md`'s examples and model an
     ENVELOPE: `{webhookEvent, payloadType, payload: {...}}`. Every
     fixture's own `comment` field states "Synthesized fixture (not
     a live probe)".
  The two disagree even on the discriminant field NAME: `event` in
  the flat model vs. `webhookEvent` in the envelope fixtures.
- **Actual behavior:** NOT live-probed. `wrapper/tests/webhook-fixtures.test.ts`
  already routes around the mismatch rather than resolving it: every
  fixture test calls `constructEvent<typeof payload>(...)`, passing
  an explicit envelope-shaped `TPayload` instead of relying on
  `constructEvent`'s default (`ClockifyWebhookEvent`, the flat
  model). No test exercises the default type against a fixture.
- **Live evidence:** none. To probe: register a Clockify webhook
  against a test endpoint (per the sibling
  `webhook.signature-scheme` entry's probe plan above — one probe
  session can capture both the signature header and the body
  shape); trigger at least one event per major family (time entry,
  project, approval if entitled); compare the captured body against
  both candidate shapes.
- **MCP tools affected:** none directly — the TS MCP does not parse
  inbound webhook deliveries; this is a wrapper-consumer-facing SDK
  typing question only.
- **Open questions:**
  1. Which shape is the real wire body: flat (`event.event`) or
     envelope (`payload.webhookEvent`/`payload.payload`)? Or a
     third shape neither source captured?
  2. If envelope: is `payloadType` always present, and does its
     value set match the fixtures' 3 observed values (`PROJECT`,
     `TIME_ENTRY`, `APPROVAL_REQUEST`)?
  3. If the flat model is confirmed correct instead, the 4 fixtures
     and `webhook-fixtures.test.ts` need rewriting to match, not
     just `constructEvent`'s default type.
- **Status:** `documented; live-probe-pending; type-change-deferred-to-2.0`.
  Correcting `constructEvent`'s default `TPayload` without probe
  evidence would just swap one unverified guess for another. Until a
  probe resolves it, callers should pass an explicit `TPayload`
  argument (as the fixture tests already do) rather than trust the
  default; a JSDoc note on `constructEvent` and on
  `ClockifyWebhookEvent` points here. If the envelope is confirmed,
  changing the default is a semver-relevant type change — planned
  as a 2.0 item, not a 1.x patch, so existing callers relying on the
  current (possibly-wrong) default type don't silently see their
  code stop compiling on a patch bump.

## Webhook create — `name` requiredness is auth-scheme-dependent

### `webhook.create.name-required-on-api-key-not-addon` — DOCUMENTED 2026-06-22

- **Official claim:** `WebhookRequest.name` carries `minLength: 2`,
  `maxLength: 30` and sits in the schema's `required[]` (with `url`,
  `webhookEvent`, `triggerSource`, `triggerSourceType`) in
  `spec/corrected/clockify.corrected.openapi.yaml`. The published spec
  does not record that the requirement is conditional on auth scheme.
- **Actual behavior:** `name` requiredness on
  `POST /workspaces/{id}/webhooks` is **auth-scheme-dependent**
  (maintainer-confirmed 2026-06-22):
  - **API key** (user-created webhooks, `X-Api-Key`) — `name` is REQUIRED.
  - **Addon token** (addon-created webhooks) — `name` is NOT required.
  The same `required[]` over-specifies in the other direction too:
  `triggerSource` is accepted EMPTY for a workspace-scoped event (the
  2026-06-21 live probe sent `triggerSource:[]` and got 201), so
  `required[]` is not a reliable per-field oracle for this schema.
- **Live evidence:** the 2026-06-21 sandbox create→update→delete probe
  (`../../../GOCLMCP/docs/openapi/sources/clockify-api-probe-lab/findings/webhooks.md`,
  Leftovers:0) was an **API-key** call and supplied `name` — consistent
  with "required on the API-key path." A no-name API-key create was not
  separately probed; the requiredness itself is maintainer-confirmed, and
  the only auth scheme this SDK family uses is the API key.
- **MCP / CLI / SDK affected:** `clockify_webhooks_create` makes `name`
  required (`z.string().min(2).max(30)`), matching the spec field shape
  and the primary `clockify_setup_webhook` workflow (tightened 2026-06-23
  from `min(1)` to the same `min(2).max(30)`). This SDK family is API-key-only (`X-Api-Key` /
  `CLOCKIFY_API_KEY`), so the required-name path is the only one it can
  reach. Same auth-scheme-conditional shape as the wrapper's
  `mapAddonTokenRestriction(err, { authScheme })` / `AddonTokenRestrictionError`.
- **Open questions:** RESOLVED 2026-06-23 (live). A no-name **API-key**
  webhook create returns **400** (no webhook created): omitting `name` 400s
  with a misleading `{"message":"Webhook already exists","code":501}`, and an
  empty-string `name` 400s with the clean `"length must be between 2 and 30"`
  — both confirm `name` is REQUIRED (2–30 chars) on the API-key path, while a
  valid 2–30 name returns 201. A/B isolated on untouched webhook events to
  rule out duplicate-detection. Evidence: GOCLMCP
  `findings/live-promotion-2026-06-23-stragglers.md`. The addon path (where
  `name` is optional, per the official spec's `required[]`) stays unreachable
  from this API-key SDK.

## Live API surface audit (2026-06-23) — promotions, wrong-path flags, missing ops

### `surface.audit.2026-06-23` — DOCUMENTED 2026-06-23 / RESOLVED 2026-06-23

API-key probe campaign against the sacrificial sandbox (WS `<REDACTED_WORKSPACE_ID>`).
Three outcomes:

- **Promoted to live-success (18 ops, real 2xx).** Stamped `live-success` in the
  corrected spec (111 → 129/184) via GOCLMCP
  `findings/live-promotion-2026-06-23.md`. No further action; ledgered: workspace
  billable/cost rate, user hourly/cost rate, project-user hourly/cost rate, invoice
  settings update, invoice status change (PATCH), give/remove manager role (201/204),
  remove-user-from-group, member-profile PATCH, time-off balance PATCH (204),
  entity-info created/deleted/updated (GET `?type=PROJECTS`), webhook logs (POST),
  addon webhooks (GET).
- **FLAGGED wrong-path / wrong-method (confirmed live 404/405) — for upstream GOCLMCP
  fix.** Maintainer-confirmed (2026-06-23) these are wrong paths, not plan-gating.
  They remain in the corrected spec (probe-documented/documented) pending a GOCLMCP
  source-correction pass:
  - 405 "method not supported" (op does not exist as specified):
    `getWorkspacesWorkspaceIdUserGroupsGroupId` (GET /user-groups/{id}),
    `getWorkspacesWorkspaceIdUserGroupsGroupIdUsers` (GET /user-groups/{id}/users),
    `putWorkspacesWorkspaceId` (PUT /workspaces/{id}),
    `putWorkspacesWorkspaceIdMemberProfileUserId` (PUT /member-profile/{id} — the real
    op is the PATCH `updateMemberProfile`, now live-success).
  - 404 "No static resource" (path not routed): bare `/policies` ×6
    (get/post/get-one/put/delete/archive — time-off policies live at
    `/time-off/policies`), `/scheduling/assignments` ×~10, project-level rate paths
    `putWorkspacesWorkspaceIdProjectsProjectId{Hourly,Cost}Rate` (project-USER rates DO
    work, now live-success), and `patchTimeEntriesInvoicedBulk` (already deferred).
- **MISSING from the corrected spec (real official ops, confirmed live) — for upstream
  add.**
  - `getWebhookEventStatusesWithLatestLog` GET
    /workspaces/{id}/webhooks/{webhookId}/statuses — returns 200 live; absent from all
    GOCLMCP sources.
  - `addLimitedUsersWithInfo` POST /workspaces/{id}/limited-users — route exists (400
    "must not be empty" on an empty body); absent from the corrected spec.

The wrong-path set and the two missing ops both trace to GOCLMCP's `AIII/openapi.yaml`
official source predating the current Clockify web API (168 ops, 7 deprecated). A
focused source-refresh against the current official pull is the clean fix; recorded
here so it is flagged, not silently carried.

**RESOLVED 2026-06-23.** GOCLMCP source-correction shipped (commits `07667f0` +
`3e448c1`). **17** wrong ops quarantined via `PHANTOM_PATHS` — the count was 17, not
~21: only **5** of the `/scheduling/assignments` ops were synthetic (the 5 totals reads
are live-success and were kept; all 5 removed scheduling writes re-confirmed live
404/405 this pass), plus bare `/policies` ×6, project-level rate PUTs ×2, and the
four wrong-method 405 ops. The 2 missing ops were added via a probe-fragment
(`getWebhookEventStatusesWithLatestLog` live-stamped 200; `addLimitedUsersWithInfo`
documented, tagged `Workspaces` to avoid a spurious SDK resource).
`patchTimeEntriesInvoicedBulk` stays deferred (live 404). Net op set 184 → 169,
live-success 129 → 135. The SDK re-snapshot cascaded into the wrapper (dropped the dead
`.policies` scoped accessor) and CLI/MCP scheduling-create (repointed to the live
`createRecurring`, since `POST /scheduling/assignments` 404s).

### `scheduling.createRecurring.returns-array-and-publish-is-range-scoped` — DOCUMENTED 2026-06-23

- **Live shape:** `POST /scheduling/assignments/recurring` (`scheduling.createRecurring`,
  the live assignment-create path that replaced the dead `POST /scheduling/assignments`)
  returns a **201 array** of `SchedulingAssignment` — one entry per occurrence; a one-off
  has a single element — NOT a single object. The generated SDK types it
  `Promise<SchedulingAssignment[]>`. Callers must read element `[0]` for the
  created-entity id: `clk115 scheduling create`, `clockify_scheduling_assignments_create`,
  and the `clockify_schedule_work` workflow all do (the receipt `changed.created` id comes
  from the first element). A regression that read the id off the bare array produced empty
  receipt ids; the create tests now return arrays and assert the receipt id
  (`mcp/tests/scheduling-resolve.test.ts`).
- **Publish is range-scoped:** there is no single-assignment publish op.
  `scheduling.publish` (`PUT /scheduling/assignments/publish`) publishes every draft
  assignment overlapping `[start,end]`. The CLI `--publish` flag and the MCP `published`
  arg narrow the window to the just-assigned user via
  `userFilter:{contains:CONTAINS, ids:[userId]}` to limit blast radius.

## Last-Page header — live audit (G.5)

### `pagination.last-page-header.live-audit-2026-05-25` — DOCUMENTED 2026-05-25

> **AMENDED 2026-08-07.** The count below is stale: **18** endpoints emit
> `Last-Page`, not 15. Expenses, expense categories and invoices were not
> covered by the 2026-05-25 sweep and were re-probed emitting it. The three
> non-emitting endpoints are unchanged.

### `pagination.iter-known-set.envelope-and-unpaginated` — FIXED 2026-06-19

> **AMENDED 2026-08-07.** The balance `count: 966` below is a point-in-time
> observation, not a contract; it read 970 on 2026-08-07. The envelope-vs-bare
> array conclusion is unchanged.

`wrapper/iter.ts`'s hand-maintained `KnownPaginatedMethod` union and
`KNOWN_PAGINATED_METHODS` runtime set must contain only methods that
(a) return a bare `readonly TItem[]` and (b) actually honor
`page`/`page-size`. Five entries violated this and were removed
(set size 19 -> 14):

- `balances.getForUser`, `balances.listForPolicy` return
  `BalanceListResponse = {balances, count}` envelopes, not bare
  arrays. Feeding either to `iterAll`/`iterPages` ran
  `for (const item of page.items)` over a non-iterable object.
- `customFields.listForProject`, `customFields.listForWorkspace`,
  `holidays.list` return the full collection on every page and emit
  no `Last-Page` header, so the `items.length === pageSize` fallback
  could yield unbounded duplicates when the collection size equals
  the requested page size.

These routes may remain in GOCLMCP's `PAGINATED_LIST_OPS` because the
query parameters are accepted upstream; the wrapper iterable set is
narrower because it is a runtime safety contract. Regression coverage:
`wrapper/tests/iter.test.ts` ("excludes envelope-returning and
unpaginated methods").

- **Official claim:** the seed-list entry near the top of this file
  (`pagination: most list endpoints return Last-Page header, not a
  total`) had not been quantified per-endpoint. G.5's brief: probe
  each of the 18 ops in `GOCLMCP/scripts/gen-clockify-openapi`'s
  `PAGINATED_LIST_OPS` and split them into "emits Last-Page
  consistently" vs "does not".

- **Actual behaviour (live, 2026-05-25, sandbox workspace
  `<REDACTED_WORKSPACE_ID>`):** each endpoint was probed with
  `?page=1&page-size=2` (results-available) and the paginated
  endpoints additionally with `?page=999&page-size=2` (results-
  exhausted). Result:

  **15 endpoints emit `Last-Page` consistently** (probe captures
  `last-page: false` on page 1 with full results AND `last-page:
  true` on page 999 with 0 items):
  - `GET /workspaces/{wsId}/approval-requests`
  - `GET /workspaces/{wsId}/clients`
  - `GET /workspaces/{wsId}/invoices/{invoiceId}/payments`
  - `GET /workspaces/{wsId}/projects`
  - `GET /workspaces/{wsId}/projects/{projectId}/tasks`
  - `GET /workspaces/{wsId}/scheduling/assignments/all` (requires
    `start` + `end` query params; probe used a 1-year window)
  - `GET /workspaces/{wsId}/tags`
  - `GET /workspaces/{wsId}/time-entries/status/in-progress`
  - `GET /workspaces/{wsId}/time-off/balance/policy/{policyId}`
  - `GET /workspaces/{wsId}/time-off/balance/user/{userId}`
  - `GET /workspaces/{wsId}/time-off/policies`
  - `GET /workspaces/{wsId}/user-groups`
  - `GET /workspaces/{wsId}/user/{userId}/time-entries`
  - `GET /workspaces/{wsId}/users`
  - `GET /workspaces/{wsId}/users/{userId}/managers`

  **3 endpoints do NOT emit `Last-Page`** (and additionally ignore
  `page-size` on the live server, returning the full collection
  regardless of the paging query params):
  - `GET /workspaces/{wsId}/custom-fields` — page-size=2 returned
    25 top-level items.
  - `GET /workspaces/{wsId}/holidays` — page-size=2 returned 31
    top-level items.
  - `GET /workspaces/{wsId}/projects/{projectId}/custom-fields` —
    page-size=2 returned 1 item (small dataset; no Last-Page
    header in response).

  The 3 non-emitting endpoints suggest those routes pre-date
  Clockify's pagination convention or are intentionally
  unpaginated. They remain in `PAGINATED_LIST_OPS` (the params
  are accepted, just ignored) but are NOT in `LAST_PAGE_HEADER_OPS`
  so they don't carry the wrapper-side stop signal.

- **Live evidence:** 22 probe files saved at
  `spec/evidence/probes/20260525-lastpage-*.{json,hdr}` — each
  endpoint has at least one `-p1.{json,hdr}` pair; the 8 confirmed-
  paginated workspace-scoped ones additionally have `-p999.{json,hdr}`
  pairs. All 22 are gitignored per `.gitignore`. Reproducible
  via the curl invocation in the commit message that introduced
  this entry.

- **MCP tools affected:** none directly today. The Go MCP layer in
  GOCLMCP synthesises a `total_min` lower-bound rather than using
  the header (see seed-list `pagination` entry near the top of this
  file). A future cleanup could route the same `LAST_PAGE_HEADER_OPS`
  set through `internal/tools` and short-circuit the lower-bound
  synthesis when the header is present — out of scope for this
  session.

- **Open questions:**
  1. Should the 3 non-emitting endpoints (`custom-fields`,
     `holidays`, `projects/{projectId}/custom-fields`) be removed
     from `PAGINATED_LIST_OPS` since the server ignores `page-size`?
     **Not now** — the page+page-size param declarations are still
     a real documentation improvement consumed by downstream
     SDK generators and tooling that doesn't probe live API
     behaviour. The wrapper just doesn't get a useful stop signal
     from them. Re-evaluate if a future Clockify API change adds
     server-side paging to these endpoints.
  2. Does the header ever appear case-shifted (`LAST-PAGE`,
     `Last-page`)? Probe used `grep -i ^last-page:` so any casing
     would have matched; observed casing in raw `.hdr` files is
     consistently `last-page:` (HTTP/2 lowercased the field name).
     The wrapper's `Headers#get("Last-Page")` API is
     case-insensitive per the WHATWG spec, so the consumer is safe
     regardless.

- **Status:** `audited-and-shipped`. Two changes ship in this
  session:
  1. **Generator (GOCLMCP):** new `LAST_PAGE_HEADER_OPS` set (15
     entries) + `stamp_last_page_header!` function called in the
     per-op finalization loop. The canonical YAML now carries
     `x-clockify-last-page-header: true` on each of the 15
     audited-emitting operations.
  2. **Wrapper (this repo):** `iterPages` now feature-detects
     `.withRawResponse()` on the fetcher's return, reads the
     `Last-Page` response header via the case-insensitive Headers
     API, and uses `Last-Page: true` as the authoritative stop
     signal — more robust than the legacy
     `items.length === pageSize` heuristic (which fails when a
     final page coincidentally fills). The heuristic remains as a
     fallback for non-emitting endpoints + custom (non-Fern)
     fetchers; the wrapper also stops on a short page even when
     `Last-Page: false` to defend against server-inconsistency
     loops. Six new vitest cases in `tests/iter.test.ts` cover
     the four combinations (header true/false × page full/short)
     plus the case-insensitive parse + the no-`withRawResponse`
     fallback path.
- Re-verified 2026-06-20: confirmed-still-holds. Live: balances.getForUser returns {balances[50],count:966} envelope (last-page:false), webhooks returns {workspaceWebhookCount:10,webhooks[10]} non-paginated envelope, holidays/in-period returns a bare array (len=29) that ignores page-size -- all three correctly stay out of KNOWN_PAGINATED_METHODS.

## Time-off request duplicate paths — investigation

### `timeoff.legacy-policies-requests.phantom-path-quarantined` — EXPANDED 2026-05-25 (round 2)

#### Update 2026-05-25 (round 2) — 3 more phantoms quarantined, listForUser stamp removed

Three additional `Time Off` / `Balances`-tagged routes were
probed during the G.1 domain edge-case sweep that was deferred
out of v0.5.0. All three returned HTTP 404 or 405 + Clockify
error code 3000 against sandbox `<REDACTED_WORKSPACE_ID>`:

- `POST /workspaces/{wsId}/time-off/requests/users/{userId}` →
  HTTP 404 "No static resource". Looked like an admin
  "create TOR for a specific user via the workspace-level path"
  but doesn't exist. The live equivalent is the policy-scoped
  `submitForUser` at `/time-off/policies/{pid}/users/{uid}/requests`
  (already stamped in v0.5.0).
- `GET /workspaces/{wsId}/time-off/requests` → HTTP 405
  "Request method 'GET' is not supported". The path exists for
  POST (that's the documented POST-as-list `list` op, kept), but
  GET is not allowed. The canonical's own `x-clockify-notes`
  block on this op already documented the 405 from a prior
  probe-supplement; the quarantine just stops us from generating
  an SDK method that immediately 405s.
- `GET /workspaces/{wsId}/users/{userId}/time-off/balances` →
  HTTP 404 "No static resource". Looked like a per-user time-off
  balances list across all policies, but doesn't exist. The live
  per-user balance read is the singular
  `/time-off/balance/user/{userId}` (already stamped as
  `balances.getForUser` in v0.5.0).

Probe fixtures (gitignored per `.gitignore`):
- `spec/evidence/probes/20260525-edge-post-tor-users-userid.{json,hdr}`
- `spec/evidence/probes/20260525-edge-get-tor.{json,hdr}`
- `spec/evidence/probes/20260525-edge-get-user-balances.{json,hdr}`

Actions:
- Added all 3 `[method, path]` tuples to `PHANTOM_PATHS` in
  GOCLMCP's `scripts/gen-clockify-openapi` (now 9 entries total).
- Removed the stale `balances.listForUser` entry from
  `SDK_METHOD_NAMES` (it pointed at the third phantom route; the
  live equivalent is already stamped as `balances.getForUser` on
  a different path).
- Updated `tests/doc_parity_test.go` floors (paths 123 → 121,
  ops 188 → 185) and removed
  `GET /users/{userId}/time-off/balances` from the
  required-operations list since quarantined paths must not
  appear there.

Coverage shift: 170/188 → 169/185 = **91.4%** (denominator
shrank by 3 with the quarantine; stamp count dropped by 1 with
the `listForUser` removal). 27 modules unchanged. Wrapper's
`timeOff` module exposes 8 methods (was 9; admin-create-for-user
dropped). Wrapper's `balances` module exposes 4 methods (was 5;
per-user list dropped). Net effect: the SDK no longer pretends 3
routes that return 404/405 live exist.

### `timeoff.legacy-policies-requests.phantom-path-quarantined` — RESOLVED 2026-05-25 (round 1)

- **Official claim:** the upstream
  `clockify-api-probe-lab/openapi-fragments/time-off-b.yaml` source
  declares three time-off-request action operations at the legacy
  unscoped path `/workspaces/{workspaceId}/policies/{policyId}/
  requests` (POST + DELETE + PATCH). The same source ALSO declares
  the scoped variants at `/workspaces/{workspaceId}/time-off/
  policies/{policyId}/requests/*`. Both sets land in the canonical
  YAML under the `Time Off` tag.

- **Actual behaviour (live probe, 2026-05-25, sandbox workspace
  `<REDACTED_WORKSPACE_ID>`):** the three legacy routes all return
  `HTTP 404 + {"message":"No static resource v1/workspaces/{ws}/
  policies/{pid}/requests[/{rid}].","code":3000}`. Probed with
  policyId `696fd7f25dd6c5510bafa772`, fake requestId
  `aaaaaaaaaaaaaaaaaaaaaaaa`:
  - POST `/workspaces/{wsId}/policies/{pid}/requests` with `{}` →
    HTTP 404 "No static resource".
  - DELETE `/workspaces/{wsId}/policies/{pid}/requests/{rid}` →
    HTTP 404 "No static resource".
  - PATCH `/workspaces/{wsId}/policies/{pid}/requests/{rid}` with
    `{}` → HTTP 404 "No static resource".

  The control probe (POST on the scoped path `/workspaces/{wsId}/
  time-off/policies/{pid}/requests` with `{}`) returned `HTTP 400
  {"message":"must not be null","code":501}` — same handler accepts
  POST but rejects an empty body — confirming the scoped routes ARE
  live.

- **Live evidence:**
  - `spec/evidence/probes/20260525-timeoff-legacy-post.{json,hdr}`
  - `spec/evidence/probes/20260525-timeoff-legacy-delete.{json,hdr}`
  - `spec/evidence/probes/20260525-timeoff-legacy-patch.{json,hdr}`
  - `spec/evidence/probes/20260525-timeoff-current-post.{json,hdr}`
    (control showing the scoped path is live)

  All gitignored per `.gitignore`.

- **MCP tools affected:** none — `internal/tools/` consumes the
  canonical spec, and the MCP tool layer always routes time-off
  requests through the scoped `/time-off/policies/...` paths
  (the operationId-derived tool names are
  `clockify_time_off_request*` and friends, all generated against
  the scoped operations).

- **Open questions:** none. The probe is definitive: the legacy
  paths do not exist on the live API. They are spec ghosts from an
  older source-bundle revision.

- **Status:** `phantom-path-quarantined`. Added three entries to
  `PHANTOM_PATHS` in `../GOCLMCP/scripts/gen-clockify-openapi`:
  `["post", ".../policies/{policyId}/requests"]`,
  `["delete", ".../policies/{policyId}/requests/{requestId}"]`,
  `["patch", ".../policies/{policyId}/requests/{requestId}"]`. After
  regen the canonical OpenAPI carries **188 operations (was 191)**;
  raw-allowlist drops from 134 to 131 routes. All 4 drift gates
  pass; `go test ./internal/tools/...` passes; `fern check` clean;
  `fern generate` clean; `tsc --noEmit` clean; 126/126 vitest.
  The timeOff resource module in the wrapper now exposes 9 methods
  (was 12 — the 3 legacy ops are gone). G.1 coverage metric updates
  from 170/191 = 89% to **170/188 = 90.4%** because the denominator
  shrank with the quarantine.

## Idempotency-Key header — investigation (G.4)

### `clockify.api.idempotency-key.unsupported-noop` — DOCUMENTED 2026-05-25

- **Official claim:** Clockify's public API documentation (probed via
  `https://docs.clockify.me/`) contains **no mention** of an
  `Idempotency-Key` request header, request-deduplication semantics,
  Stripe-style retry safety, or any equivalent feature. None of the
  upstream source bundles (`docs/openapi/sources/{realOPENAPI,AIII,
  clockify-api-probe-lab}` in GOCLMCP) reference idempotency-key
  either; the two `grep -i idempoten` hits in those bundles describe
  endpoint *behaviour* ("DELETE is idempotent-ish: second delete
  returns 400", "add-user-to-group returns 200 with unchanged body
  when user is already a member"), not header support.

- **Actual behaviour (live probe, 2026-05-25, sandbox workspace
  `<REDACTED_WORKSPACE_ID>`):** sent two `POST /workspaces/{wsId}/tags`
  requests with the SAME `Idempotency-Key` header value (a freshly
  minted UUID `3DBEBD67…`) and DIFFERENT bodies
  (`{"name":"sdk-idemp-test-1779660515-a"}` and
  `{"name":"sdk-idemp-test-1779660515-b"}`). Result:
  - Request #1 → `HTTP 201` + tag id `6a1376e4ab8f70cd39f2fd6d`
    (name `sdk-idemp-test-1779660515-a`).
  - Request #2 → `HTTP 201` + tag id `6a1376efab8f70cd39f2fe44`
    (name `sdk-idemp-test-1779660515-b`).
  Two distinct tags created. **Clockify silently ignored the
  `Idempotency-Key` header.** Neither the response status, body,
  nor headers acknowledged the key (no echo-back field, no
  `Idempotency-Key` in response headers, no `X-Idempotency-Replay`
  marker, no dedup-related field anywhere). Both test tags were
  immediately deleted (HTTP 200 on both DELETEs).

- **Live evidence:**
  - `spec/evidence/probes/20260525-idempotency-post1.{json,hdr}` —
    request #1 raw response body + headers.
  - `spec/evidence/probes/20260525-idempotency-post2.{json,hdr}` —
    request #2 raw response body + headers.
  Both pairs gitignored per `.gitignore`. Reproducible — see
  the curl invocation in the commit message that introduced this
  entry; the only inputs are a fresh UUID and any two distinct
  string names with a shared timestamp slug.

- **MCP tools affected:** none. The Go MCP layer in GOCLMCP doesn't
  emit `Idempotency-Key`; the wrapper's `composedFetch` also doesn't.
  Neither should start, per this finding.

- **Open questions:** none. The probe is definitive: Clockify
  treats `Idempotency-Key` as an unknown header (not 400, not 4xx,
  not echoed) and processes each request independently.

- **Status:** `clockify-feature-absent-skip`. Per the original
  G-track plan: "If no, skip (don't fake idempotency headers;
  they're meaningless without server-side dedup)." Neither
  `x-clockify-idempotency-supported` annotations nor wrapper-side
  `Idempotency-Key` injection should be added. The wrapper's
  `composedFetch` continues to inject only `User-Agent` +
  `X-Request-Id` (the latter is opaque correlation, not dedup).

- **Reopen condition:** if Clockify ships an API changelog
  entry mentioning Idempotency-Key support (or if a future probe
  shows different behaviour — e.g. server echoes the key, or
  request #2 returns the same body as request #1 instead of a new
  tag), re-probe with a longer-lived key (same key over a 24h
  window to test for retention) and a wider op surface (timeEntries
  POST, expenses POST, invoices POST). If still unsupported, this
  entry stays closed.

## Client/project archive update shape split — investigation

### `fern.sdk.clients-update-body-vs-projects-update-top-level` — DOCUMENTED 2026-05-26

- **Official claim:** the generated SDK exposes different request
  shapes for similar-looking update calls:
  `clients.update({ workspaceId, clientId, body })` and
  `projects.update({ workspaceId, projectId, ...fields })`.

- **Actual behaviour (live probe, 2026-05-26, sandbox workspace
  `<REDACTED_WORKSPACE_ID>`):** Clockify accepts client archive
  updates only with the nested client body shape
  (`body: { name, archived: true }`). Sending client update fields
  at the top level returns "Required request body is missing".
  Project archive updates, by contrast, accept the generated
  top-level project fields (`{ name, archived: true }`) and do not
  use a nested `body` wrapper in the generated SDK surface. The
  `archive` helper routes for both clients and projects returned
  404 in this live cleanup path, so archive+delete cleanup must use
  the update methods first.

- **Live evidence:**
  - `mcp/tests/server.test.ts` pins both generated SDK request
    shapes: project update fields at the request top level, client
    update fields inside `body`.
  - `mcp/tests/sandbox.test.ts` and `mcp/src/tools/workflows.ts`
    use the split during live cleanup.
  - 2026-05-26 final sandbox cleanup archived and deleted
    deterministic `DEMO-` projects with project top-level update,
    and deterministic `DEMO-` clients with nested client body
    update, then scanned clients/projects/tags/entries/invoices/
    webhooks to empty arrays for the deterministic prefixes.

- **MCP tools affected:**
  - `clockify_clients_update`
  - `clockify_projects_update`
  - `clockify_demo_cleanup`
  - live sandbox cleanup helpers in `mcp/tests/sandbox.test.ts`

- **Open questions:** whether future Fern versions can normalize
  generated update request shapes without breaking runtime
  behaviour. Until then, do not hand-normalize these two MCP paths.

- **Status:** accepted local SDK shape split. Keep client update
  fields nested under `body`; keep project update fields at the
  request top level. Re-test with live archive+delete cleanup before
  changing either shape.

## Name reserved after archive-then-delete (cross-repo: ai-assistant-addon)

### `entity.name-reserved-after-delete.cross-repo-2026-06-09` — DOCUMENTED 2026-06-09

> **SUPERSEDED 2026-08-07.** Disproven for the post-delete state on both
> clients and tags: a name is reserved only while the entity exists, and
> DELETE releases it (recreate returns 201). The reservation described below
> is real only for the active and archived windows. See the live re-probe wave
> at the end of this file.

- **Official claim:** none. The spec describes create
  (`POST /workspaces/{workspaceId}/projects`, `.../tags`,
  `.../clients`) as taking a workspace-unique `name`, but says
  nothing about a name's lifecycle after the entity is deleted.
- **Actual behavior:** a project / tag / client NAME stays
  reserved even after the entity is archived and then deleted.
  Re-creating with the same name returns `... with this name
  already exists` (e.g. `"Project with this name already exists"`)
  even though the name no longer appears in any list — so a
  "list, then reuse the name" recovery never surfaces it. The only
  fix is a distinct name.
- **Live evidence:** discovered live in the sibling
  `../ai-assistant-addon` Clockify work — its live exerciser had to
  switch to unique `AIASSIST_SMOKE_*` names because archived-then-
  deleted names stayed taken (recorded in that repo's notes
  planner-quirks section). The conflict wire message is pinned by
  `../GOCLMCP/internal/clockify/errors_test.go`
  (`{"message":"Project with this name already exists","code":501}`).
- **MCP tools affected:** `clockify_projects_create`,
  `clockify_tags_create`, `clockify_clients_create`, and the
  generated SDK `projects.create` / `tags.create` / `clients.create`.
  GOCLMCP now emits a name-reservation recovery hint for these (its
  `internal/tools/firstslice_recovery.go` `recoverable(...)`
  "already exists" branch, with `recovery_test.go` coverage). The
  TS MCP/SDK do not yet surface this.
- **Open questions:** does Clockify ever release a reserved name
  (TTL, or only on workspace reset)? Does the reservation apply to
  tasks (per-project) the same way? Unprobed.
- **Status:** `documented; ts-side-hint-pending`. Recommend the TS
  MCP `clockify_*_create` tools (and the SDK `create` docstrings)
  warn that a previously deleted name may report "already exists"
  and to retry with a distinct name. No spec change — a platform
  behavior, not a shape divergence.

## Per-op host vs client `environment`/`baseUrl` override (add-on consumers)

### `config.per-op-host-vs-environment-override.cross-repo-2026-06-09` — DOCUMENTED 2026-06-09

- **Official claim:** n/a (SDK-internal). Reports run on
  `reports.api.clockify.me/v1` and audit on
  `auditlog-api.api.clockify.me/v1`; the corrected OpenAPI carries
  per-operation `servers` and the generator emits
  `OperationSpec.baseUrl`, so typed methods reach the right host.
- **Actual behavior (by design):** the generated `core/request.ts`
  resolves
  `clientOptions.baseUrl ?? clientOptions.environment ?? operation.baseUrl ?? Default`
  (emitter: `scripts/generate-sdk-from-openapi.mjs`
  `requestRuntimeSourceWithTimeoutAndRetry`). A client-level
  `baseUrl`/`environment` override therefore **wins over** the
  per-op reports/audit host. This is INTENTIONAL per
  `docs/config-precedence-policy.md` ("Base URL override rule":
  `environment`/`baseUrl` are mock/replay/private-gateway levers) —
  it lets one mock host capture ALL traffic, including reports/
  audit (`wrapper/tests/mock-clockify.test.ts` points `environment`
  at a localhost mock). Reordering `operation.baseUrl` ahead of
  `environment` would let reports/audit escape the mock and break
  replay.
- **Cross-repo observation:** the sibling `../ai-assistant-addon`
  is a Clockify ADD-ON whose API host is dynamic per install (read
  from the install-context `apiUrl`), and which derives the reports
  host from the `reportsUrl` claim and the audit host prod-only.
  That "set the api host AND keep per-op reports/audit hosts"
  pattern is NOT expressible through this SDK's single `environment`
  override (setting it clobbers the per-op hosts). A first-pass
  cross-repo audit flagged this precedence as a "bug"; it is not —
  it is the documented mock/replay contract.
- **MCP tools affected:** none directly. Affects SDK consumers that
  are themselves multi-host add-ons.
- **Open questions:** if add-on consumption (dynamic api host +
  derived reports/audit) becomes in-scope, the precedence reorder
  is the wrong fix; the right shape is a separate, explicit
  per-host override map (e.g. `hosts: {api, reports, audit}`) that
  leaves the single mock/replay override semantics intact. Out of
  scope until an add-on consumer is a real target.
- **Status:** `not-a-bug; intentional`. Recorded so a future audit
  does not "fix" the precedence and regress mock/replay. No code
  change.

---

## Live-verified money & wire-shape findings ported from the ai-assistant addon (2026-06-14)

These entries port hard-won, **live-probed** Clockify behaviour from the sibling
`ai-assistant-addon` (its `src/clockify/rest/*` adapter, probe dates 2026-06-10/-11/-12).
That addon hits the real API on every request and found these by probing, not by
reading the spec — so they supersede the spec where they disagree. Some are now
**compensated in this repo's hand-written/MCP layer** (with tests); the rest carry
exact wiring notes and stay `open` until coded + probe-pinned here.

### `invoices.update.replace-and-tax-discount-zeroing` — COMPENSATED 2026-06-14

- **Official claim:** `PUT /invoices/{id}` updates an invoice; the GET and PUT
  share field names.
- **Actual behavior (addon live-probe 2026-06-10):** the PUT **replaces** the
  whole document — a sparse body drops every omitted field (note, subject,
  billFrom, clientAddress, …). AND tax/discount are asymmetric: the GET returns
  `discount`/`tax`/`tax2` as ×100-scaled integers (10% reads back as `1000`),
  but the PUT body wants `discountPercent`/`taxPercent`/`tax2Percent` as plain
  percents. Copying the GET names verbatim **silently ZEROES** tax/discount on
  every update. goclmcp (this repo's spec source) inherits the bug.
- **Live evidence:** addon `tests/unit/rest-invoices.test.ts`
  (`invoiceUpdateBodyFromExisting` / `INVOICE_PERCENT_FIELDS`) and its
  `docs/HISTORY.md` "the big one" post-mortem.
- **MCP tools affected:** `clockify_invoices_update`, `clockify_invoices_create`.
- **Open questions:** none.
- **Status:** `compensated-in-tool-layer`. Shipped here as the pure wrapper
  helper `wrapper/invoice-body.ts` (`invoiceUpdateBodyFromExisting` — editable
  whitelist + name+scale ÷100 map) consumed by `clockify_invoices_update`, which
  now does GET-then-PUT. Tests: `wrapper/tests/invoice-body.test.ts`,
  `mcp/tests/invoices.test.ts`.
- Re-verified 2026-06-21 (read-side): live GET of sandbox invoices still returns tax/discount as ×100-scaled integers — #13 `tax:1500`/`discount:800` (15%/8%), #18/#30/INV-2026-042 `tax:2500` (25%) over an integer `subtotal` (100000 = $1,000.00). The GET-then-PUT ÷100 compensator (`INVOICE_PERCENT_FIELD_MAP`) is unchanged; the destructive verbatim-sparse-PUT zeroing was not re-exercised (it would mutate live invoices).

### `invoices.create.note-subject-dropped` — COMPENSATED 2026-07-12

- **Official claim:** `POST /invoices` accepts `note`/`subject`.
- **Actual behavior (addon live-probe 2026-06-11):** POST accepts ONLY
  `CreateInvoiceRequest` fields (clientId/currency/dueDate/issuedDate/number);
  `note`/`subject` are **silently dropped** — POST + a follow-up GET both echo the
  workspace placeholder ("INPUT BILL INFO HERE"), never the supplied text.
- **Live evidence:** addon `src/clockify/rest/invoices.ts:219-242` + unit test.
- **MCP tools affected:** `clockify_invoices_create`.
- **Open questions:** none.
- **Status:** `compensated-in-tool-layer` (fail closed). `clockify_invoices_create` rejects
  note/subject during guarded preview, issues no token, and directs the caller to
  create the draft first and then use guarded `clockify_invoices_update`. This
  keeps execution bound to the exact stored create request instead of building an
  unpreviewable replacement request around a future invoice ID.
- Re-verified 2026-06-21 (read-side): every API-created sandbox invoice GETs back
  the workspace placeholder `note:"INPUT BILL INFO HERE"` /
  `subject:"SUBJECT EXAMPLE - CHANGABLE"` (#13/#18/#30/INV-2026-042), consistent
  with POST still dropping both. The create tool therefore fails closed on these
  fields; the separately previewed update tool remains the supported path.

### `money.amount-units.expenses-major-invoices-minor` — COMPENSATED 2026-06-14

- **Official claim:** money fields use "raw upstream integer units" uniformly.
- **Actual behavior (addon live-verified):** units are NOT uniform — invoice,
  invoice-payment, and rate request/response fields are **minor** (cents) on
  the wire; an expense create/update `amount` is **MAJOR** (dollars), while
  the expense response `total` is **MINOR** (cents). An invoice item
  `unitPrice` is a third scale, minor×100 (Clockify computes
  `amount = unitPrice × quantity / 100`).
- **Live evidence:** addon `src/harness/money.ts`, `rest/expenses.ts`,
  `rest/invoices.ts:78-95` + tests; supplied `clockify-api-findings.md`,
  Round 5 §4 records the controlled expense create/read-back scale check.
- **MCP tools affected:** every money-carrying tool (expenses, invoices, reports,
  rates).
- **Open questions:** none for the helper; per-tool adoption tracked below.
- **Status:** `compensated-in-wrapper`. Shipped here as `wrapper/money.ts`
  (`toMinor`/`toMajor`, `expenseAmountToWire`, `CLOCKIFY_AMOUNT_UNITS`,
  `invoiceItemUnitPrice*`). Expense request `amount` uses the explicit
  `expenseAmountToWire` major-unit pass-through; feeding that field's `"major"`
  wire label to `toMinor` would corrupt the value by 100×. Response `total`
  remains minor, and `clockify_expenses_create` continues to pass major-unit
  request `amount`.
  Rate tools (below) should funnel through `toMinor`. Tests:
  `wrapper/tests/money.test.ts` and `wrapper/tests/wire-shape.test.ts`.
- Re-verified 2026-06-20: confirmed-still-holds. Live sandbox <REDACTED_WORKSPACE_ID>: expense GET 200 carries money as FLOAT `total` (200.0 at qty 1, 10000.0 at qty 50) = MINOR/cents on the read surface; invoice GET 200 carries money as INTEGER `amount` (100000, 105800 AUD = $1,000.00 / $1,058.00) = MINOR/cents. Note: live expense create/update accepts major-unit `amount`, while the expense read surface uses `total` (no `amount` key on expenses) on both list and single-GET.

### `holidays.update.replace-and-scope-filter` — COMPENSATED 2026-06-14

- **Official claim:** update a holiday's changed fields.
- **Actual behavior (addon live-verified 2026-06-12):** `PUT /holidays/{id}`
  **replaces** the document (omitted fields 400 "must not be null"), there is **no
  single-GET route** (must list-scan), and the assignment round-trips
  asymmetrically — GET echoes it FLAT as `userIds`/`userGroupIds`, but POST/PUT
  want it as a `{contains:"CONTAINS", ids, status}` filter under `users`/
  `userGroups`. A holiday with no resolvable assignment is rejected.
- **Live evidence:** addon `src/clockify/rest/holidays.ts:62-97` + unit tests.
- **MCP tools affected:** `clockify_holidays_update`, `clockify_holidays_create`.
- **Open questions:** none.
- **Status:** `compensated-in-tool-layer`. `clockify_holidays_update` now
  list-scans, rebuilds the full body, reconstructs the flat assignment into the
  CONTAINS filter, and errors clearly when no assignment can be preserved;
  create accepts `userIds`/`userGroupIds`. Tests: `mcp/tests/holidays.test.ts`.
- **Re-verified 2026-08-04:** the live update endpoint accepts a 50-character
  name and rejects an otherwise identical 51-character name with 4xx, while
  create accepted a 53-character name. `UpdateHolidayRequest.name` currently
  omits that maximum in the locked upstream OpenAPI snapshot. The MCP now
  rejects explicit or preserved update names above 50 before mutation, and the
  live campaign keeps its unique update names within the observed boundary.
  Correcting the canonical schema still requires the separately governed
  upstream-change, commit, and source-lock approval workflow.

### `time-off.policies.update.replace-and-scope-filter` — COMPENSATED 2026-06-14

- **Actual behavior (addon live-verified 2026-06-12):** identical class to
  holidays — `PUT /time-off/policies/{policyId}` replaces the doc and wants
  `users`/`userGroups` as `{contains,ids,status}` filters; GET echoes them flat.
  Unlike holidays, policies DO have a single GET (`timeOffPolicies.get`).
- **MCP tools affected:** `clockify_time_off_policies_update`,
  `clockify_time_off_policies_create`.
- **Open questions:** confirm the generated `timeOffPolicies.update` body accepts
  the `users`/`userGroups` filter keys (it lists them in `bodyFromRequest`).
- **Status:** `compensated-in-tool-layer` (2026-06-14). `clockify_time_off_policies_update`
  now GET-then-PUTs via `timeOffPolicies.get`, carries forward the accepted policy
  fields (`POLICY_CARRY_FIELDS`), reconstructs the scope via the shared
  `mcp/src/scope-filter.ts`, and passes the body **FLAT** — the generated method reads
  fields flat and silently dropped the prior nested `body` (a pre-existing bug also
  fixed); create accepts `userIds`/`userGroupIds`. Tests: `mcp/tests/time-off-policies.test.ts`.

### `time-off.policies.scope.status-active-not-all` — COMPENSATED 2026-06-16

- **Official claim:** the `{contains, ids, status}` user/group scope filter on a
  time-off policy is undocumented as to its `status` value.
- **Actual behavior (addon live-verified 2026-06-12):** holiday assignments and
  time-off **policy** scope share the `{contains:"CONTAINS", ids, status}` filter
  shape but use DIFFERENT `status` values — holidays send `status:"ALL"`
  (`ai-assistant-addon/src/clockify/rest/holidays.ts:7`, corroboration only)
  while policies send `status:"ACTIVE"`
  (`ai-assistant-addon/src/clockify/rest/time-off.ts:13`, corroboration only).
  **In-repo source of record:** `docs/live-probe-ledger.json`
  (`getTimeOffRequests`/`getWorkspaceProjects` fixture rows, recorded
  2026-06-18) plus the committed fixture
  `spec/evidence/fixtures/timeoff.requests.search.json`. The
  SDK's shared `mcp/src/scope-filter.ts` previously hard-coded `"ALL"` for both,
  so the policy create/update path sent the wrong status.
- **Live evidence:** addon `src/clockify/rest/time-off.ts:11-14` (`filter()` →
  `status:"ACTIVE"`) vs `src/clockify/rest/holidays.ts:5-8` (`assignment()` →
  `status:"ALL"`); cross-repo unit tests in both modules.
- **MCP tools affected:** `clockify_time_off_policies_create`,
  `clockify_time_off_policies_update` (now pass `"ACTIVE"`);
  `clockify_holidays_create`, `clockify_holidays_update` (unchanged on `"ALL"`).
- **Open questions:** none — the addon proved both values live; whether the API
  silently coerces `"ALL"`→`"ACTIVE"` for policies is unconfirmed but moot since
  we now match the addon's proven value.
- **Status:** `compensated-in-tool-layer` (2026-06-16). `scopeFilter` gained an
  optional `status: "ALL" | "ACTIVE" = "ALL"` parameter; the four policy
  create/update sites in `mcp/src/tools/timeOff/policies.ts` pass `"ACTIVE"`, holiday
  sites keep the default `"ALL"`. Tests: `mcp/tests/time-off-policies.test.ts`
  (policy → ACTIVE), `mcp/tests/holidays.test.ts` (holiday → ALL).
- Re-verified 2026-06-20: confirmed-still-holds — GET /workspaces/<REDACTED_WORKSPACE_ID>/time-off/policies returned HTTP 200 with 50 policy objects all carrying the userIds/userGroupIds/everyoneIncludingNew scope model; no policy echoes a {contains,status} filter (0/50), so the ACTIVE-vs-ALL split remains a write-side request-filter behavior unchanged at the read layer.

### `rates.put-minor-units-no-get` — PARTIALLY COMPENSATED 2026-06-14

> **AMENDED 2026-08-07.** The open question below — whether the generated
> client still carries `projects.updateHourlyRate` — is closed. The
> project-default rate paths are quarantined in `PHANTOM_PATHS`, absent from
> the corrected spec, and re-confirmed dead live (404 code 3000).

- **Actual behavior (addon live-verified 2026-06-12):** rates are PUTs of an
  integer **minor-unit** `{amount}` body; **GET on a rate path 405s** (discover
  the current value from a membership/project doc). Per-scope endpoints:
  per-project member `…/projects/{p}/users/{u}/{hourly-rate|cost-rate}`;
  Team-section workspace member `…/users/{u}/{hourly-rate|cost-rate}`; task
  `…/projects/{p}/tasks/{t}/{cost-rate|hourly-rate}`. The project **default**
  rate has NO standalone endpoint in the addon's experience — it set
  `hourlyRate`/`costRate` in the project create/update BODY.
- **MCP tools affected:** none yet (the SDK exposes no rate-setting tools).
- **Open questions:** the generated client DOES carry `projects.updateHourlyRate`
  / `updateCostRate` at `PUT /projects/{id}/hourly-rate` (the project-default
  path). The addon found no working default-rate endpoint — so this is a
  spec-vs-live conflict (like the deferred `projects.archive`). **Probe a fake-id
  request (404 vs 405) before shipping a default-rate tool.**
- **Status:** `compensated-in-tool-layer` for the LIVE-VERIFIED member/task rates
  (2026-06-14); the project-DEFAULT rate stays `open`. Shipped three tools — all take
  amount in MAJOR units and `toMinor(amount,"major")` to integer minor:
  `clockify_projects_set_member_rate` (`projects.updateUserHourlyRate`/`updateUserCostRate`),
  `clockify_users_set_member_rate` (`workspaces.updateUserHourlyRate`/`updateUserCostRate`,
  the Team-section workspace-member rate), and `clockify_tasks_set_rate`
  (`tasks.updateBillableRate`/`updateCostRate`). Tests: `mcp/tests/rates.test.ts`. This
  bumped the tool-surface contract to **126** (`docs/mcp-tools.json`, `mcp-contract.json`,
  `mcp-agent-ux-contract.json`, `docs/docs-quality-contract.json`,
  `docs/user-docs-contract.json`, `scripts/check-performance-budgets.mjs`,
  `mcp/tests/server.test.ts`, + README/product-surface/operation-parity regen).
  RESOLVED 2026-06-21 (fresh fake-id live probe): the **project-default** rate route is
  **absent**. `PUT /workspaces/{ws}/projects/{fakeId}/hourly-rate` and `…/cost-rate` both
  return **404** `{"code":3000,"message":"No static resource …"}` — the dead-route shape,
  not 405. So the generated `projects.updateHourlyRate`/`updateCostRate` target a phantom
  path (like `projects.archive`); the project default rate is set via the project
  create/update body, and NO default-rate tool ships. Member/task rate PUTs stay live
  (not re-probed this round; their compensation is unchanged).

### `scheduling.project-totals.get-vs-post` — COMPENSATED 2026-06-14

- **Actual behavior (addon live-verified):** a single project's schedule totals
  live at **GET** `…/scheduling/assignments/projects/totals/{projectId}?start&end`.
  The all-projects search is a **POST** whose body has NO `projectId` field —
  sending one was silently dropped and returned ALL projects.
- **MCP tools affected:** the scheduling totals surface
  (`clockify_scheduling_assignments_list_per_project` / `clockify_scheduling_capacity`).
- **Open questions:** none. **Resolved 2026-06-21:** the single-project GET
  **requires** `start`/`end` live (400 code:3001 without them) — the generated
  `scheduling.listOnProject` now carries required `start`/`end` query params
  (GOCLMCP `apply_live_overrides!`, re-snapshotted) and the tool forwards them.
- **Status:** `compensated-in-tool-layer` (2026-06-14).
  `clockify_scheduling_assignments_list_per_project` now takes an optional `projectId`
  and routes to the single-project GET (`scheduling.listOnProject`); without it, the
  all-projects POST (`listPerProject`). Tests: `mcp/tests/scheduling-totals.test.ts`.
  Port from addon `src/clockify/rest/scheduling.ts:102-120`.
- Re-verified 2026-06-20: confirmed-still-holds — live GET .../scheduling/assignments/projects/totals/{projectId}?start&end returns HTTP 200 (rich {projectId,projectName,assignments[],milestones[],totalHours} object on a project with assignments; 200 empty body when none); all-projects route stays POST (no projectId in body). Method split unchanged.

### `single-gets.404-405-read-from-list` — COMPENSATED (code 2026-06-15/17; ledger closed 2026-06-21)

- **Actual behavior (addon live-verified):** several single-GETs are not real
  routes and must read-from-list: `GET /time-off/requests/{id}` 404 ("No static
  resource") → POST-search the requests list and scan; `GET /user-groups/{id}`
  405 → list + scan; `GET /custom-fields/{id}` 405 → list + scan; invoice items
  come from the single-invoice GET (already handled). Holidays/{id} (405; PUT
  and DELETE are supported, but GET is not) is
  handled by the holidays-update list-scan above.
- **MCP tools affected:** `clockify_time_off_requests_get` and
  `clockify_groups_get` — both already read-from-list (no raw single-GET).
- **Open questions:** none. The fake-id probes were run (see the per-route
  sub-entries); no route that actually works was converted.
- **Status:** `compensated-in-tool-layer`. This umbrella entry split into two
  per-route sub-entries, each with its own live evidence + test:
  `user-groups.get.returns-void` (`clockify_groups_get` scans `userGroups.list`;
  `GET /user-groups/{id}` is **405**, no GET route; test `groups-get.test.ts`)
  and `time-off.requests.get.dead-route` (`clockify_time_off_requests_get`
  POST-searches `timeOff.list` with `statuses:["ALL"]`; `GET /time-off/requests/{id}`
  is **404**; test `time-off-get.test.ts`). `custom-fields/{id}` (405) exposes no
  single-GET tool (`single-gets.custom-field-get.dead-route`). The earlier "404"
  for `/user-groups/{id}` in this entry is corrected to **405** (live re-probed
  2026-06-15 and 2026-06-20).
- Re-verified 2026-06-20: still holds. GET /user-groups/{id} 405, GET /custom-fields/{id} 405, GET /time-off/requests/{id} 404 'No static resource'; all code:3000 and dead, list/POST-search remains the read path (time-off POST search -> 200 {count,requests}, count 76).

### `invoices.items-unit-price-scale` — COMPENSATED 2026-08-09 (item tools now scale)

> **AMENDED 2026-08-07.** The generator note this entry flagged as wrong is
> now correct: `unitPrice` is minor units x100, so
> `amount = unitPrice * quantity / 100`. The invoice percent fields carry a
> second, separately stamped asymmetry — see `invoices.money-scale-notes` in
> the live re-probe wave at the end of this file.

- **1. What official docs claim:** `AddInvoiceItemRequest.unitPrice`
  (`POST /workspaces/{workspaceId}/invoices/{invoiceId}/items`, operationId
  `addInvoiceItem`) is documented as a plain integer money field, same as every other
  amount; `POST /invoices/{id}/payments` is documented to create a payment. The
  corrected snapshot inherits this — `spec/corrected/clockify.corrected.openapi.yaml`
  carries the blanket note "Invoice item unitPrice/amount fields are preserved in raw
  upstream minor units," which is **wrong for `unitPrice`** (it is a third, ×100 scale).
- **2. What Clockify actually returns (addon live-probe 2026-06-10):** an invoice item's
  `unitPrice` is **minor×100** on the wire (hundredths of a cent), distinct from every
  other money field, because Clockify computes `amount = unitPrice × quantity / 100`.
  Sending plain minor `unitPrice` billed a $1000 item as $10. The sibling `amount` field
  stays plain minor. Separately, `POST /invoices/{id}/payments` returns the updated
  **invoice** document, not the payment — the new payment id must be list-diffed around
  the POST (GET the payments list before and after, take the new id). Also live-verified
  2026-06-22: `AddInvoiceItemRequest.itemType` is **not a free string** — it must name an
  existing workspace invoice item-type (`itemType:"Service"` 404s "Invoice item type with
  name Service not found"), so an item-add tool must resolve the item-type first; and
  `applyTaxes` is required (enum `TAX1|TAX2|TAX1TAX2|NONE`).
- **3. Which test/fixture proves it:** the wrapper helper is unit-tested directly —
  `wrapper/tests/money.test.ts:46-58` and `wrapper/tests/wire-shape.test.ts:126-129`
  pin `invoiceItemUnitPriceToWire(100000) === 10000000` (a $1000 item) and the ÷100
  read-back. The wire scale matches addon `src/clockify/rest/invoices.ts:83`
  (`UNIT_PRICE_WIRE_SCALE = 100`), `:90` (read `/100`), `:254` (write `×100`),
  kept as corroboration only. **In-repo source of record:** committed redacted
  golden `spec/evidence/fixtures/invoice-item.unitprice.json` (`unitPrice:
  10000000`), replayed offline by `make replay-fixtures` asserting
  `invoiceItemUnitPriceFromWire(10000000) === 100000`, plus the unit pin
  `wrapper/tests/wire-shape.test.ts`. Ledgered in `docs/live-probe-ledger.json`.
- **4. Which `clockify_*` tool depends on it:** `clockify_invoices_items_add`. The tool
  landed after this entry was written and sent the caller's minor units straight through
  until 2026-08-09, so a 1,000.00 item billed as 10.00. It now takes minor units from the
  caller and applies `invoiceItemUnitPriceToWire` in the stored preview, so the confirmed
  dry_run shows the exact wire bytes. Re-probed live 2026-08-09 on the sacrificial
  workspace: `quantity:1, unitPrice:100000` billed `amount:1000`, and
  `unitPrice:10000000` billed `amount:100000`. `clockify_invoices_import_time` still sends
  no user-supplied `unitPrice` (Clockify generates the items).
- **5. Which uncertainty remains:** none about the scale. One adjacent write contract is
  unresolvable from the API: `AddInvoiceItemRequest.itemType` must name an existing
  workspace invoice item type, and **no route lists them** — see
  the probe record for the four probed paths.
  The tool therefore states the constraint in its schema and lets the API's 404 carry the
  name back, rather than pretending to resolve.
- **Boundary guard (2026-06-18, repaired 2026-08-09):** `make replay-fixtures`
  (`scripts/check-replay-fixtures.mjs`) runs source tripwires declared in
  `docs/replay-fixtures-contract.json`. The original guard was **false-green**: it asked
  only whether the identifier `invoiceItemUnitPriceToWire` appeared anywhere in the file,
  and `clockify_invoices_items_add` satisfied it with the words "Use
  invoiceItemUnitPriceToWire" in its own tool description while sending an unscaled
  price. Its payment trigger was also spelled `payments.create`, which never matched
  `invoicePayments.create` case-sensitively. The guard now requires the helper in **call
  position** (`name(`), matches triggers case-insensitively, and carries a second rule
  requiring a payment-create site to call `recoverCreatedPaymentId`.
- **Status:** `compensated` (2026-08-09). `clockify_invoices_items_add` scales the price,
  `mcp/tests/backlog-tools.test.ts` pins `15000 -> 1500000` plus the RangeError refusal
  above the exact-integer envelope, and the repaired tripwire reds if a future item-add
  site drops the call.

### `invoices.payments.post-returns-invoice` — COMPENSATED 2026-06-22 (spec already invoice-shaped)

- **Official claim:** `POST /workspaces/{workspaceId}/invoices/{invoiceId}/payments`
  (`addInvoicePayment`) creates an invoice payment.
- **Actual behavior:** the POST returns **`201` with the updated INVOICE document**
  (`InvoiceDtoFull`: `balance`/`clientId`/`number`/`status`/…), NOT the created
  payment. To recover the new payment id, GET `…/payments` before and after the
  POST and take the new id by set-difference (list items carry
  `id`/`amount`/`author`/`date`/`note`). Field-name asymmetry: the request body
  uses **`paymentDate`** (RFC3339, non-millisecond) while the payments-list item
  uses **`date`**; `amount` is an int64 in **minor units** (`minimum: 1`).
- **Already encoded in the corrected spec (no fix needed):** `addInvoicePayment`'s
  success response is `201 -> InvoiceDuplicatedResponse -> InvoiceDtoFull` (an
  invoice), and the generated SDK already types it — `client.invoicePayments.create()`
  returns `HttpResponsePromise<InvoiceDtoFull>`
  (`wrapper/src/api/resources/invoicePayments/client/Client.ts`), while `.list()`
  returns `InvoicePaymentDto[]`. The two shapes are distinguished correctly, so
  there is no response-schema mistyping to fix in GOCLMCP and no SDK return-type bug.
- **Live evidence:** addon `src/clockify/rest/invoices.ts` (`createInvoicePayment`
  253-266, `deleteInvoicePayment` 268-270, `mapPayment` 100-116) + the
  `clockify-api-probe-lab` invoices fixtures (`05-payment-add-valid.json` is a
  full invoice doc; `05-payment-add-invalid.json` shows `paymentDate` is
  wire-required), plus the corrected spec + GOCLMCP canonical both binding 201 to
  `InvoiceDtoFull`. No fresh live mutation was run: re-confirming an already-typed,
  addon-attested shape adds residue risk (a post-payment PAID/PARTIALLY_PAID
  invoice has no proven direct DELETE path, and `deleteInvoicePayment` is itself
  `probe-documented`, not `live-success`) for no new information.
- **MCP tool affected:** `clockify_invoices_payments_create`. It landed after this entry
  was written and, until 2026-08-09, returned the POST response as the created payment
  and emitted `writeReceipt("created", "invoice_payment", invoiceId)` — pointing a
  caller's reconcile or delete at the invoice. It now reads the whole paginated payments
  list before and after the POST and recovers the id with `recoverCreatedPaymentId`,
  which requires exactly one new id. Re-probed live 2026-08-09: the POST answered `201`
  with the invoice document whose `id` was the invoice's, while the payments list gained
  `6a77b1de…`.
- **Open questions:** none for the tool. The recovery is inconclusive by design when the
  diff is empty or names more than one id (a concurrent writer); the tool then returns
  `data.paymentId: null` with a `payment_id_unrecovered` warning and no `changed` receipt
  rather than guessing.
- **Status:** `compensated-in-corrected-spec` (2026-06-22; tool-side list-diff recovery
  landed 2026-08-09). `x-clockify-live-status` stays `probe-documented` (promotion to
  `live-success` is a separate GOCLMCP-gated write-promotion).

### `time-entries.mark-invoiced.bulk-route-404-deferred` — RESOLVED 2026-08-04/05 (live)

- **Official claim:** the corrected snapshot carries
  `PATCH /workspaces/{workspaceId}/time-entries/invoiced/bulk` (operationId
  `patchWorkspacesWorkspaceIdTimeEntriesInvoicedBulk`, generated SDK
  `timeEntries.markInvoicedBulk`).
- **Actual behavior:** the bulk route
  `PATCH /workspaces/{workspaceId}/time-entries/invoiced/bulk` returns a live
  **404** (route not bound); the singular
  `PATCH /workspaces/{workspaceId}/time-entries/invoiced`
  (`timeEntries.markInvoiced`) is `live-success`.
- **Live evidence:** GOCLMCP sandbox probe (commit `d570aed`, workspace
  `<REDACTED_WORKSPACE_ID>`): the `/invoiced` row was promoted to 200 while
  `/invoiced/bulk` was left unpromoted as a live 404; `findings/time-entries.md`
  carries only the `/invoiced` row. The official Clockify snapshot
  (`spec/official/clockify.official.openapi.yaml`) carries only
  `/time-entries/invoiced`, not the `/bulk` variant — a custom probe-lab-sourced
  op now known dead. **Definitively closed 2026-08-04/05**: re-probed every
  method (GET/POST/PUT/PATCH/DELETE/OPTIONS) against the sacrificial workspace;
  all six returned 404 (not a 405 with an `Allow` header pointing at a
  different verb — the path itself is unserved at every verb).
- **MCP tools affected:** none — no CLI command or MCP tool consumes
  `timeEntries.markInvoicedBulk`, so the consumer dead-route gate cannot catch it;
  this entry is the behavioral record (parsed by `official-openapi-report` as a
  phantom-risk route).
- **Open questions:** none — resolved.
- **Status:** `fixed-in-generator-source`. Quarantined
  `["patch", "/workspaces/{workspaceId}/time-entries/invoiced/bulk"]` in
  `../GOCLMCP/scripts/gen-clockify-openapi`'s `PHANTOM_PATHS`; the operation and
  `timeEntries.markInvoicedBulk` no longer exist in the generated SDK (163 → 161
  operations). `docs/operation-coverage-contract.json`,
  `scripts/lib/operation-parity-contract.mjs`'s `CANONICAL_SDK_OPERATION_COUNTS`,
  and GOCLMCP's `tests/doc_parity_test.go` path/operation-count floors were all
  re-pinned to the new counts.

### `time-off.requests.update-status.wrong-method-and-field` — COMPENSATED 2026-06-14

> **AMENDED 2026-08-07.** The flat route now answers 403 "Access Denied" on a
> fake id where this entry recorded 400. The route-exists conclusion and the
> policy-scoped correction are unchanged.

- **Actual behavior (addon live-verified):** the request status endpoint is PATCH
  `/time-off/policies/{policyId}/requests/{requestId}` and the wire field is
  **`status`** (`statusType` only appears in responses). The flat
  `/time-off/requests/{requestId}/status` route 404s.
- **Bug found:** `clockify_time_off_requests_update_status` called the generated
  `timeOff.updateStatus` (the dead flat route) with a `statusType` body — so every
  approve/deny hit the wrong endpoint with the wrong field name.
- **Live evidence:** addon `src/clockify/rest/time-off.ts:187-194` ("the wire field
  is `status`; `statusType` only appears in responses"); generated
  `timeOff.changeTimeOffRequestStatus` (PATCH policy-scoped, body `["note","status"]`)
  vs `timeOff.updateStatus` (PATCH flat, body `["note","statusType"]`).
- **Status:** `compensated-in-tool-layer`. The tool now requires `policyId`, calls
  `changeTimeOffRequestStatus`, and sends `status`. Test: `mcp/tests/sweep-fixes.test.ts`.
- Live note: the same policy-scoped path also accepts **DELETE** of a PENDING
  request — promoted to its own atomic entry below
  (`time-off.requests.delete.policy-scoped-only-pending`).

### `time-off.requests.delete.policy-scoped-only-pending` — COMPENSATED 2026-06-22 (live re-verified)

- **Official claim:** `deleteTimeOffRequest` is bound to the policy-scoped DELETE
  `/time-off/policies/{policyId}/requests/{requestId}` (generated `timeOff.withdraw`);
  the SDK also carries a flat `timeOff.delete` (`/time-off/requests/{requestId}`) from
  the source.
- **Actual behavior (live 2026-06-22):** only the policy-scoped DELETE works — it
  returns **200** and removes a PENDING request; the flat `DELETE
  /time-off/requests/{requestId}` **404s** (and a `…/status` PATCH to `WITHDRAWN`
  404s). Only PENDING is deletable; terminal APPROVED/REJECTED requests have no delete
  path (a REJECTED request stays; rejecting an APPROVED one only moves it to the
  undeletable REJECTED pile — the web-UI "withdraw" is likewise pending-only). Net:
  the ~196 approved/rejected sandbox requests are permanent litter; only PENDING ones
  are removable. `createTimeOffRequest` on a DAYS policy wants `{note,
  timeOffPeriod:{period:{start,days}}}` and returns PENDING when the policy's
  `approve.requiresApproval` is true.
- **Live evidence:** probe 2026-06-22 — POST request 200 (PENDING) → policy-scoped
  DELETE 200 → flat DELETE 404 → re-list Leftovers:0 (sandbox `65b382b6…`, policy
  `696fd7f2…`).
- **MCP tool affected:** `clockify_time_off_requests_delete` previously called
  `timeOff.delete({workspaceId, requestId})` — the dead flat route — so it could never
  delete. It now requires `policyId` and calls `timeOff.withdraw({workspaceId,
  policyId, requestId})`, with a PENDING-only/policy-scoped description.
- **Status:** `compensated-in-tool-layer` (2026-06-22). Test:
  `mcp/tests/timeoff-delete.test.ts`.

### `deletes.archive-first` — COMPENSATED 2026-06-17 (all sub-entities)

- **Actual behavior (addon live-verified):** Clockify rejects DELETE of an ACTIVE
  entity. Projects/clients/expense-categories must be archived first; tasks marked
  DONE first.
- **Live evidence:** addon `rest/projects.ts:54-57`, `rest/clients.ts:35-37`,
  `rest/tasks.ts:44-47`, `rest/expenses.ts` (category archive via PATCH `/status`).
- **MCP tools affected:** `clockify_projects_delete`, `clockify_clients_delete`,
  `clockify_tasks_delete`, `clockify_expenses_categories_delete` (all bare DELETE).
- **Status:** `compensated-in-tool-layer` for expense categories (2026-06-14) —
  `clockify_expenses_categories_delete` now `expenseCategories.archive({archived:true})`
  (the dedicated PATCH `/status`, no replace risk) before delete. Test:
  `mcp/tests/sweep-fixes.test.ts`. Projects/tasks compensated 2026-06-15 and clients
  2026-06-17 (see the sub-entries below) — each archives via GET-then-PUT (carry the
  entity's fields, overlay `archived:true`/`status:"DONE"`) then DELETE, because their
  archive is a **replace-PUT** (`*.update`) where a sparse body risks a 400 on missing
  required fields. The dedicated `/archive` routes (`projects.archive`,
  `clients.archive`) are dead/suspect (`projects.archive` is a known dead 404), so the
  update path is used. All wired through `requireConfirmation`.

### `time-off.requests.get.dead-route` — COMPENSATED 2026-06-15 (live re-probed)

- **Actual behavior (re-probed live 2026-06-15, fake id):** `GET
  /time-off/requests/{id}` → **404** "No static resource" — confirmed dead. The
  requests live behind the POST search `timeOff.list` (`POST
  /time-off/requests`), which returns an envelope `{count, requests}`.
- **NEW live finding:** the search `statuses` filter accepts ONLY
  `[PENDING, APPROVED, REJECTED, ALL]` — it 400s on `WITHDRAWN` (code 501,
  "Value must be from the following set"), even though `WITHDRAWN` IS a valid
  per-request status. So a get-by-scan must filter on `["ALL"]`, not the
  per-request status enum. Guarded 2026-06-18: `clockify_time_off_requests_list`'s
  `statuses` input enum is `REQUEST_SEARCH_STATUSES` = [ALL, PENDING, APPROVED,
  REJECTED], so `WITHDRAWN` is rejected at the input layer before the wire. Test:
  `mcp/tests/time-off-search-statuses.test.ts`.
- **MCP tool affected:** `clockify_time_off_requests_get`.
- **Status:** `compensated-in-tool-layer` (2026-06-15). The tool now searches
  `timeOff.list` with `statuses:["ALL"]`, walks pages (bounded at 50×200), and
  scans by id; errors clearly when the id isn't in the search. Verified live
  end-to-end through the real MCP tool against a real request id. Test:
  `mcp/tests/time-off-get.test.ts`.
- Re-verified 2026-06-20: still holds. GET /time-off/requests/{id} -> 404 code:3000 'No static resource' (dead); POST /time-off/requests search -> 200 {count:76, requests:[...]} envelope, so the statuses:['ALL']-scan compensation remains correct.

### `single-gets.custom-field-get.dead-route` — DOCUMENTED 2026-06-15 (no tool)

- **Re-probed live 2026-06-15 (fake id):** `GET /custom-fields/{id}` → **405**
  "Request method 'GET' is not supported" (confirmed dead). `GET
  /user-groups/{id}` → **405** (already compensated; see
  `user-groups.get.returns-void`).
- **Status:** `documented`. The MCP surface exposes NO custom-field single-GET
  tool (`mcp/src/tools/customFields.ts` has none), so there is nothing to
  convert; recorded so a future custom-field get tool list-scans from the start.
- Re-verified 2026-06-20: still holds. GET /custom-fields/{realId} -> 405 code:3000 'Request method GET is not supported', GET /user-groups/{id} -> 405 (matches the 2026-06-15 405/405 re-probe); still no single-GET tool to convert.

### `deletes.archive-first.projects-tasks` — COMPENSATED 2026-06-15 (live e2e)

- **Live-verified 2026-06-15 on the sacrificial sandbox:** bare DELETE of an
  ACTIVE project → **400 "Cannot delete an active project"**; an ACTIVE task →
  **400 "Cannot delete an active task"**. The dedicated `/archive` route is dead
  (`POST /projects/{id}/archive` → **404**). Archive is a replace-PUT: a project
  via `projects.update({name, archived:true})` (the update whitelist HAS
  `archived`); a task via `tasks.update({name, status:"DONE"})` — both carrying
  the name the replace-PUT requires, GET-then-PUT.
- **Status:** `compensated-in-tool-layer` (2026-06-15). `clockify_projects_delete`
  and `clockify_tasks_delete` GET-then-PUT (archive / DONE) before DELETE, after
  the confirm gate. Verified LIVE end-to-end through the real MCP tools (dry_run →
  confirm_token → execute): both returned `deleted:true` against a real active
  project + task. Order pinned by `mcp/tests/archive-then-delete.test.ts`.
- **Single source (2026-06-19):** the project GET-name → archive → DELETE sequence
  (plus the empty-name guard) now lives once in the wrapper helper
  `archiveThenDeleteProject` (`wrapper/ensure.ts`, subpath
  `clockify-sdk-ts-115/ensure`); both `clockify_projects_delete`
  (`mcp/src/tools/projects.ts`) and the CLI `clk115 projects delete`
  (`cli/src/commands/projects.ts`) call it instead of hand-copying the steps.
  Helper unit tests: `wrapper/tests/ensure.test.ts`. (Tasks still mark DONE inline —
  a different replace-PUT shape, not folded into the helper.)

### `deletes.archive-first.clients-blocked` — COMPENSATED 2026-06-17 (body-envelope path)

- **Live-verified 2026-06-15:** bare DELETE of an ACTIVE client → **400**. The raw
  `PUT /clients/{id}` with `{name, archived:true}` archives it (HTTP 200), then
  DELETE succeeds.
- **Correction (2026-06-17):** the prior "the typed SDK exposes NO way to archive a
  client" conclusion was wrong. The generated `clients.update` FLATTENED form does
  drop `archived` (whitelist `[address, currencyCode, email, name, note]`), and the
  dedicated `clients.archive` route 404s — but the **body-envelope** form
  `clients.update({workspaceId, clientId, body:{name, archived:true}} as never)`
  bypasses the field whitelist: `core.bodyFromRequest` (`wrapper/src/core/request.ts`)
  returns the `body` envelope verbatim when the whitelist has no `"body"` key, so
  `archived:true` reaches the wire. The demo cleanup already uses this path
  (`mcp/src/tools/workflows/demo.ts`).
- **Status:** `compensated-in-tool-layer` (2026-06-17). `clockify_clients_delete`
  GET-then-PUT (body envelope `{name, archived:true}`) to archive, then DELETE, after
  the confirm gate — mirroring `clockify_projects_delete`. Carries the client `name`
  the replace-PUT requires; errors clearly if the fetched client has no name. Order
  pinned by `mcp/tests/archive-then-delete.test.ts`. The upstream cleanup (type
  `archived` into `UpdateClientsRequestBody` so the cast isn't needed) remains a
  nice-to-have in `../GOCLMCP/` / `spec/corrected`, not a blocker.
- **Single source (2026-06-19):** the client GET-name → archive (body-envelope) →
  DELETE sequence, the body-envelope quirk, and the empty-name guard now live once
  in the wrapper helper `archiveThenDeleteClient` (`wrapper/ensure.ts`, subpath
  `clockify-sdk-ts-115/ensure`); both `clockify_clients_delete`
  (`mcp/src/tools/clients.ts`) and the CLI `clk115 clients delete`
  (`cli/src/commands/clients.ts`) call it instead of hand-copying the steps. The
  helper builds the envelope `{workspaceId, clientId, body:{name, archived:true}}`
  internally (runtime-identical to `wireBody`, an identity cast). Helper unit tests
  (incl. the body-envelope shape + empty-name guard): `wrapper/tests/ensure.test.ts`.

### `user-groups.get.returns-void` — COMPENSATED 2026-06-15

- **Actual behavior:** the generated `userGroups.get` is emitted with
  `responseType: "void"`, so `clockify_groups_get` gets nothing back even when the
  group exists; addon reads groups from the list (no single-GET).
- **Why this is offline-verifiable:** the defect is in the GENERATED method
  signature (`core.HttpResponsePromise<void>` at
  `wrapper/src/api/resources/userGroups/client/Client.ts`), not a live-only
  behaviour — the method literally cannot return the group, so the fix needs no
  live probe.
- **Status:** `compensated-in-tool-layer` (2026-06-15). `clockify_groups_get` now
  reads `userGroups.list` and scans by id, erroring clearly on an unknown id
  (never returning void). Test: `mcp/tests/groups-get.test.ts`. The upstream
  generator/spec fix (`../GOCLMCP/`) is still the durable fix.
- Re-verified 2026-06-20: still holds. GET /user-groups/{realId} -> 405 code:3000 'Request method GET is not supported' (route has no GET at all), so the void generated method is unfixable client-side; list-scan compensation remains correct.

### `compose.work-package.ensure-repoint-wontfix` — WONTFIX 2026-06-18

- **Rationale:** `createWorkPackage` is already transactional via `runComposition`
  (P1-2). Re-pointing onto `Workspace.ensure*` would (1) drop server-side
  name/page-size:200/clients list filters — breaking `workflows.test.ts:327` and
  forcing unbounded scans, (2) be unable to express `upsert:false` always-create
  (`resolve.ts:13,40,80,121,159`), (3) be unable to carry the per-step `undo`
  closures `runComposition` requires (`compose.ts:151`). `EnsureResult.created`
  exists but is insufficient. `ctx.client` is the unscoped client, not a
  `Workspace`. No SDK count impact. Net regression — not adopted.
- **Status:** `wontfix` (2026-06-18).

### `scheduling.list-per-project.start-end-required-camel-pagesize` — COMPENSATED 2026-06-18

- **Actual behavior (live-probed 2026-06-18):** the all-projects totals search
  **POST** `…/scheduling/assignments/projects/totals` requires `start` AND `end`
  in the body and reads only the **camel** `pageSize` off its whitelist. Probe
  matrix (sandbox WS):
  - omit `start`/`end` → **400** (start+end REQUIRED).
  - `start`+`end` + camel `pageSize` → **200** returning a real
    `ProjectAssignmentsTotal[]` (a 2-item page honored).
  - `start`+`end` + kebab `page-size` → **200** but **21 items** — the kebab key
    is silently IGNORED (page size not applied), confirming the body whitelist
    `["end","page","pageSize","search","start","statusFilter"]` (camel only).
- **Bug found:** `clockify_scheduling_assignments_list_per_project` sent kebab
  `page-size` and omitted `start`/`end` entirely, masked by an `as never` +
  `as unknown[]`. Every all-projects call 400'd (no date range) and the page size
  was never applied.
- **MCP tools affected:** `clockify_scheduling_assignments_list_per_project`
  (all-projects branch only; the single-project GET `listOnProject` also REQUIRES
  `start`/`end` live — 400 code:3001 without them — and the tool forwards them on
  the projectId branch; see `scheduling.project-totals.get-vs-post`).
- **Status:** `compensated-in-tool-layer` (2026-06-18). `start`/`end` are now
  REQUIRED ISO-8601 `z.string()` inputs; the request is typed as
  `ClockifyApi.ListPerProjectSchedulingRequest` with camel `pageSize` and both
  casts dropped; `items` is `ProjectAssignmentsTotal[]`. Test:
  `mcp/tests/scheduling-totals.test.ts` (asserts camel `pageSize`, no `page-size`,
  and input-layer rejection when `start`/`end` are missing).
- Re-verified 2026-06-20: confirmed-still-holds — /scheduling/assignments/all and /projects/totals are live (HTTP 200 with start/end; HTTP 400 code 3001 without), camel-pageSize-only whitelist intact; the tool's start/end-required + camel pageSize encoding still matches the wire. (Resolved 2026-06-21: the single-project GET requires start/end live; the generated listOnProject now carries required start/end and the tool forwards them, with the 'ignores start/end' descriptions corrected.)

### `time-off.change-status.union-and-note` — COMPENSATED 2026-06-20

- **Actual behavior (status union live-probed 2026-06-18):** the request-status
  PATCH `…/time-off/policies/{policyId}/requests/{requestId}` accepts only
  `APPROVED` / `REJECTED` as the target `status`. `PENDING` and `WITHDRAWN` are
  read-only request states the wire rejects as a target. The generated
  `RequestStatusType` (`PENDING|APPROVED|REJECTED|ALL`) is a search-filter union,
  not the valid set of status TARGETS.
- **Bug found:** `clockify_time_off_requests_update_status` exposed the full
  `REQUEST_STATUSES` (`APPROVED|PENDING|REJECTED|WITHDRAWN`) as a settable
  `statusType`, so an agent could submit a status the wire always rejects.
- **MCP tools affected:** `clockify_time_off_requests_update_status`.
- **Note-required branch (live-probed 2026-06-20):** the generated
  `ChangeTimeOffRequestStatus` type marks `note` REQUIRED, but the wire does NOT
  require it. Probe: created a request via `period:{start,days}` (NOT `start`/`end`,
  which 400s `"Value for number of days is not allowed"`), then PATCHed
  `…/time-off/policies/{policyId}/requests/{requestId}` with only
  `{"status":"REJECTED"}` (no note) → **HTTP 200**. So the tool's conditional
  `if (args.note)` is correct and the generated required-`note` shape is wrong. The
  masking raw `as never` was first replaced by a typed
  `wireBody<ChangeTimeOffRequestStatusTimeOffRequest>` escape; `note` stays
  optional, matching the wire. (Clockify has no API path to delete a REJECTED
  request, so one labeled `DEFERRED-4C-probe` artifact remains in the sacrificial
  sandbox.) **Resolved upstream 2026-06-21:** GOCLMCP `apply_live_overrides!` now
  drops `note` from the request schema's `required[]`, so the regenerated
  `ChangeTimeOffRequestStatusTimeOffRequest` emits `note?` and
  `mcp/src/tools/timeOff/requests.ts` binds the clean body-envelope form (no `wireBody`).
  Mirror go test: `TestGeneratedOpenAPIChangeTimeOffRequestStatusNoteOptional`.
- **Status:** `compensated` (2026-06-20). The status union is restricted at the
  input layer to `z.enum(["APPROVED","REJECTED"])`; the note-required branch is now
  live-verified optional and bound through a clean typed body-envelope form (the
  `wireBody` escape was dropped after the 2026-06-21 upstream note-optional fix).
  Test: `mcp/tests/sweep-fixes.test.ts` (asserts the input layer rejects
  `PENDING`/`WITHDRAWN` and never reaches the wire, and that a note-less status
  PATCH submits a `{status}`-only body).

### `time-off.submit.period-shape-is-policy-type-dependent` — COMPENSATED 2026-06-21

- **Actual behavior (live-verified 2026-06-21):** the submit period shape depends
  on the policy's time unit. A **DAYS**-unit policy rejects `{start,end}` with 400
  "Value for number of days is not allowed" and wants `{start, days}` (date-only
  start); an **HOURS**-unit policy accepts `{start, end}` (RFC3339, non-millisecond
  — a `.000Z` form 400s "invalid date format") and rejects `days`. The stored
  request always echoes a server-computed `{start,end}`.
- **Bug found:** `clockify_time_off_requests_submit` and the CLI `clk115 timeoff
  submit` hard-required `end` and only conditionally sent `days`, so the default
  shape `{start,end}` always 400'd on a DAYS-unit policy (the common "N days off"
  case). The earlier P2BUG-002 "guaranteed 400" framing was overstated — it holds
  only for DAYS-unit policies; HOURS-unit `{start,end}` works (a stored APPROVED
  `{start,end}` request exists in the sandbox).
- **Live evidence:** 2026-06-21 probes on the sandbox; every 400'd probe created
  nothing (zero residue). Not re-reproduced as a write fixture (creating a request
  on a DAYS policy is a live mutation; the negative `{start,end}`→400 was confirmed
  without creating anything).
- **MCP tools affected:** `clockify_time_off_requests_submit`,
  `clockify_request_time_off`; CLI `timeoff submit`.
- **Status:** `compensated-in-tool-layer` (2026-06-21). `end` is now OPTIONAL and
  sent conditionally; the handler requires at least one of `{end, days}` (clear
  error before the wire otherwise), and the field descriptions explain the
  per-unit shape. No surface-count change (tool stays 134; `docs/mcp-tools.json`
  carries no per-field requiredness). Tests:
  `mcp/tests/time-off-half-day.test.ts`, `cli/tests/timeoff.test.ts`.
- **Open question:** the durable fix is a per-policy-unit hint, but the tool can't
  see the policy's time unit without an extra GET on every submit — deferred.

### `strictness.wrapper-eopt-noimplicitoverride-blocked` — RESOLVED 2026-06-22

- **Original blocker (2026-06-18):** `wrapper/tsconfig.json` could not enable
  `noImplicitOverride` (TS4114 at `wrapper/src/errors/ClockifyApiError.ts` +
  `wrapper/src/errors/ClockifyApiTimeoutError.ts`: `cause` shadows `Error.cause`)
  nor `exactOptionalPropertyTypes` as a package compile flag — 10 EOPT errors
  (12 total with the two TS4114) remained across `wrapper/src/api/errors/*`,
  `wrapper/src/core/request.ts`, and `wrapper/src/errors/ClockifyApiError.ts`.
  Those files are GENERATED (the hard stop forbids editing `wrapper/src/**`), and
  the hand-written roots import them transitively, so TS reported them even with
  `src` excluded. (The hand-written roots were already EOPT-clean.)
- **Resolution (2026-06-22):** fixed at the SOURCE — this repo's local SDK
  generator `scripts/generate-sdk-from-openapi.mjs` (an editable scope per
  CONTRIBUTING.md), **not** `../GOCLMCP/`. GOCLMCP owns only the OpenAPI spec; the
  TypeScript error-class scaffold (`writeErrors`) and the `core/request.ts`
  runtime (`requestRuntimeSourceWithTimeoutAndRetry`) are emitted by the local
  generator's templates. The earlier "fix lives upstream in ../GOCLMCP/" note was
  a Fern-era misattribution. Template fixes: `override` on the two `cause`
  members (TS4114); explicit `| undefined` on the optional scaffold props
  (`statusCode`, `rawResponse`, the `ClockifyApiError` constructor params, and
  the `buildMessage` params) so EOPT accepts runtime-`undefined` values; and
  `signal: requestOptions?.abortSignal ?? null` at the two `RequestInit` sites
  (`null` is the canonical no-signal value — runtime-identical). After
  `make sdk-codegen`, `tsc -p wrapper/tsconfig.json --noEmit
  --exactOptionalPropertyTypes --noImplicitOverride` reports 0 errors; the
  emitted JS is byte-identical (the edits are type-erased + a null coalesce).
- **Decision:** all four strictness flags (`strict`, `noUncheckedIndexedAccess`,
  `exactOptionalPropertyTypes`, `noImplicitOverride`) are now ON for wrapper, cli,
  and mcp. The former hand-written-only EOPT differential in
  `scripts/check-consumer-cast-budget.mjs` was retired — `npm run type-check` now
  enforces both flags across the whole wrapper compile. `wrapper/tsconfig.json`
  `_strictnessNote` and `docs/consumer-cast-budget-contract.json` record the same.
- **Status:** `resolved` (2026-06-22).

### `consumer.cast-budget` — RESOLVED 2026-07-19

- **Action:** all consumer list/write request objects now bind directly to
  generated request unions or to a typed `ClockifyRequestBody<T>` before the
  flattened request is assembled. The source-aware gate proves CLI 0 / MCP 0
  request casts and canonical exceptions 0 / 0. The progression began by moving
  the list-request casts (`projects.list`, `clients.list`,
  `tags.list`, `tasks.list`, `timeEntries.listForUser`, `userGroups.list`,
  `approvals.list`, `scheduling.list`, and the CLI mirrors) are typed with their
  generated `ClockifyApi.List*Request` types. Inline single-id extractions collapse
  onto `entityId()` (`mcp/src/result.ts`; CLI commands import it directly from
  the `clockify-sdk-ts-115/operation-receipt` subpath).
- **Historical KEEP allow-list (now empty):** `mcp/src/tools/clients.ts` + `cli/src/commands/clients.ts`
  + `mcp/src/tools/workflows/resolve.ts` (clients.update body-envelope
  `archived`), `mcp/src/tools/workflows/resolve.ts` (tasks.update DONE overlay),
  `mcp/src/tools/timeOff/requests.ts` (changeTimeOffRequestStatus union+note),
  `mcp/src/tools/{reports,audit,expenses}.ts`, `mcp/src/tools/invoices/` and CLI mirrors
  (passthrough/envelope lists), plus runtime body-spread writes whose generated
  flattened request types rejected locally validated bodies. These were removed
  before the Task 7 canonical-zero scan; they are not current exceptions.
- **Status:** `resolved` (2026-07-19). Gate: `make consumer-cast-budget`
  (source-aware request casts 0, canonical exceptions 0). The former wrapper EOPT
  differential was retired 2026-06-22 — EOPT is now enforced wrapper-wide by `npm run
  type-check`. Current request-cast exceptions: CLI 0, MCP 0.
- **2026-06-20 reduction:** after the corrected OpenAPI re-snapshot, the residual
  annotated `KEEP as never` count fell **cli 5->1, mcp 22->7**.
  - *Cleanly dropped* (regenerated type now matches the literal exactly): the
    `workspaces.addUser` flattened-invite cast in `cli/src/commands/users.ts` and
    `mcp/src/tools/users.ts` (`AddUserWorkspacesRequestFlattened` =
    `{workspaceId, email, send-email}`); `mcp/src/tools/entries.ts`
    `timeEntries.update` is now a typed local `ClockifyRequestBody<UpdateTimeEntriesRequest>`;
    `mcp/src/tools/timeOff/requests.ts` `timeOff.list` request-search dropped BOTH its
    request cast and response narrow (typed `ListTimeOffRequest` + `TimeOffRequestsResponse`);
    `mcp/src/tools/expenses.ts` shed a stale KEEP comment (the request already passed
    directly — only a response narrow remains).
  - *Converted to the typed `wireBody<T>` escape* (request still genuinely outside
    the generated type, but no longer a bare `as never`): the CLI list filters
    `expenses.list` (generated `ListExpensesRequest` drops `start`/`end` on the wire
    while `--start`/`--end` are advertised), `webhooks.list` (generated `type?` is the
    narrow `WebhookType` literal union vs free-form `--type`), and `timeOff.list`
    (generated `statuses?` is the narrow `RequestStatusType` union vs free-form
    `--status` incl. `WITHDRAWN`); plus the MCP `invoices.list` (no `statuses` slot on
    `ListInvoicesRequest`), `invoices.update` create+update (replace body from live
    GET), `invoiceItems.import` (open `extra` passthrough), `timeOffPolicies.create`
    (generated-required `approve` omitted), `timeOffPolicies.update` (carried-forward
    body + untyped scopeFilter), `workflows/resolve.ts` `projects.create`
    (conditional-spread widening under EOPT), `expenseCategories.list` (no page/page-size
    slot), and `timeOffPolicies.list` (`page` typed as string).
  - *Historical snapshot only — still `KEEP as never` as of 2026-06-20* and why: the
    multipart-file omission on expense create/update scalar bodies (`expenses.ts`
    cli+mcp), the too-narrow invoice
    status PATCH body (`invoices.ts`), the `changeTimeOffRequestStatus` status/note
    mismatch (`timeOff.ts`), and the `timeEntries.listForUser` list/search/view
    request+response envelope mismatch (`workflows/review.ts` + `workflows/resolve.ts`).
    These are the documented Bucket-C generated-type residue (response-narrows,
    multipart-file, status-naming).
  - *Resolved for expenses 2026-07-19:* create had already become clean after its
    live-optional override. Task 3 corrected the owning GOCLMCP curated source so
    `ExpenseUpdateRequest.file` is optional too, regenerated the SDK, and removed
    the final expense-update request casts from both CLI and MCP. Exact wrapper
    multipart tests cover scalar updates with no `file` part and binary updates
    with one `file` part.
  - *Resolved for `timeEntries.listForUser` 2026-07-19:* Task 4 bound the MCP
    review/fix workflows directly to generated `ListForUserTimeEntriesRequest`
    and `TimeEntry` types, removed both request/response cast pairs plus their
    cast-budget exception, and retained later-page matching, cross-page
    ambiguity detection, empty-page termination, and the exact 10,000-entry fix
    scan ceiling. The 2026-06-20 counts and `KEEP as never` list above remain
    explicitly historical evidence; they are not the current cast inventory.
  - *Resolved at the request boundary 2026-07-19:* Task 7 replaced the literal
    `as never` budget with a TypeScript-AST ratchet covering direct, chained,
    angle-bracket, never, helper-hidden, and any-backed request assertions. The
    scan exposed two residual holiday request-object casts; both now construct
    generated request unions from typed `ClockifyRequestBody<T>` values. Current
    inventory is CLI 0 / MCP 0 with canonical exception arrays CLI 0 / MCP 0.
    Future exception records are accepted by the reusable validator only when
    file/range-or-marker, generated type, discrepancy, open risk, evidence
    anchor, exact closure target, and one-to-one live cast location all validate;
    the canonical 1.0 contract rejects non-empty arrays. The Task 6 public type
    fixture also proves the root and `./ensure` archive/delete adapter inputs are
    not blanket `any`.

---

## Canonical API-truth corrections (2026-07-12)

### `clients.update.archived-missing-from-canonical-request` — FIXED-IN-CANONICAL-SOURCE 2026-07-12

- **Official/current source claim:** the official
  `UpdateClientRequestV1` declares optional boolean `archived`, and the focused
  GOCLMCP `openapi-fragments/clients-b.yaml` source declares the same field on
  `ClientUpdateRequest`. The generated canonical snapshot instead defines
  `ClientUpdate` as a direct reference to `ClientCreate`, which drops
  `archived` from the update request type.
- **Observed evidence/provenance:** the SDK wire regression
  `wrapper/tests/create-client.test.ts` proves an `archived:true` client update
  reaches the request body, while `mcp/tests/archive-then-delete.test.ts` proves
  client deletion depends on that archive update occurring first. This entry
  records those existing behavioral assertions plus the official/source
  agreement; it is not a new live probe.
- **Affected operations/tools:** `updateClient`; generated
  `client.clients.update`; `clockify_clients_update` and
  `clockify_clients_delete`; CLI `clients update` and the archive-before-delete
  path; client resolution/rollback helpers that preserve editable state.
- **Open questions:** none. The previously pending source-precedence check now
  passes: the regenerated canonical schema selects the composed update shape.
- **Status/resolution:** `fixed-in-canonical-source`. This was first recorded as
  pending in downstream ledger commit `90fefb7`. GOCLMCP test commit `b6d4560`
  locked the composed `ClientUpdate` shape and source commit `a4e72bb` added the
  optional `archived` field, refreshed the manifest, and regenerated the green
  canonical document. That document was copied byte-for-byte downstream at
  SHA-256 `0a1eeb34f6f8e7693b92d3edfb5841e512e6fa1b402b3ea49c82be70fd5565e7`;
  `make sdk-codegen` then regenerated the SDK and resource docs.

### `tasks.create.billable-missing-from-create-request` — FIXED-IN-CANONICAL-SOURCE 2026-07-12

- **Official/current source claim:** the official schema family is internally
  inconsistent: `TaskRequest` declares optional boolean `billable` with a
  `false` default, while the create operation's `TaskRequestV1` omits it. The
  current canonical snapshot preserves that split: `TaskRequest` has
  `billable`, but `TaskCreateRequest` does not.
- **Observed evidence/provenance:** CLI `tasks create --billable` deliberately
  sends the field, and `cli/tests/read-commands-projects-tasks.test.ts` pins the
  resulting create body. The current CLI must widen the generated body locally,
  which is deterministic evidence of the schema/type mismatch; no new live
  mutation was performed for this entry.
- **Affected operations/tools:** `createTask`; generated
  `client.tasks.create`; CLI `tasks create`; `clockify_tasks_create` and
  work-package creation paths that should be able to express the same optional
  create field.
- **Open questions:** omission should retain Clockify's `false` default; no
  claim is made that `billable` should become required.
- **Status/resolution:** `fixed-in-canonical-source`. This was first recorded as
  pending in downstream ledger commit `90fefb7`. GOCLMCP test commit `b6d4560`
  locked optional `billable` plus its `false` example, and source commit
  `a4e72bb` corrected the create schema, refreshed the manifest, and regenerated
  the green canonical document. The byte-for-byte downstream copy has SHA-256
  `0a1eeb34f6f8e7693b92d3edfb5841e512e6fa1b402b3ea49c82be70fd5565e7`;
  `make sdk-codegen` regenerated the request type and resource docs from it.

### `custom-fields.create.required-missing-from-request` — FIXED-IN-CANONICAL-SOURCE 2026-07-12

- **Official/current source claim:** both official `CustomFieldRequestV1` and
  the current canonical `CreateCustomFieldRequest` omit the boolean `required`
  property, even though the custom-field response and update schemas expose the
  same mandatory-field setting.
- **Observed evidence/provenance:** the downstream MCP create contract already
  accepts and forwards `required`, including the important `required:false`
  case, and `mcp/tests/customFields.test.ts` pins that exact body. This is prior
  downstream behavioral provenance rather than a newly captured GOCLMCP live
  fixture.
- **Affected operations/tools:** `createCustomField` /
  `createForWorkspace`; generated `client.customFields.createForWorkspace`;
  `clockify_custom_fields_create`; any typed SDK consumer creating a mandatory
  workspace custom field.
- **Open questions:** whether an omitted value and explicit `false` are
  observably different server-side remains unprobed; the correction therefore
  keeps `required` optional and preserves explicit `false`.
- **Status/resolution:** `fixed-in-canonical-source`. This was first recorded as
  pending in downstream ledger commit `90fefb7`. GOCLMCP test commit `b6d4560`
  locked optional boolean `required` and the explicit `false` example; source
  commit `a4e72bb` corrected the create schema, refreshed the manifest, and
  regenerated the green canonical document. The downstream byte-for-byte copy
  has SHA-256
  `0a1eeb34f6f8e7693b92d3edfb5841e512e6fa1b402b3ea49c82be70fd5565e7`,
  after which `make sdk-codegen` regenerated the request type and docs.

### `time-off-policies.create.approve-is-optional` — FIXED-IN-CANONICAL-SOURCE 2026-07-12

> **SUPERSEDED 2026-08-07.** Live probing disproved this entry's premise: the
> create returns 400 "must not be null" without `approve`. See the live
> re-probe wave at the end of this file. The paragraphs below are kept as the
> record of what was believed, not as a current claim.

- **Official/current source claim:** the official policy write schema and the
  current canonical `CreateTimeOffPolicyRequest` place `approve` in
  `required[]`, so the generated create request requires a
  `PolicyApprovalDto`.
- **Observed evidence/provenance:** the existing downstream policy-create path
  intentionally omits `approve`, and its prior live evidence/assertion says the
  create succeeds without that object. There is **no committed GOCLMCP live
  fixture** for the omission. This entry records that limited provenance
  explicitly and does not invent a probe, response, or status code.
- **Affected operations/tools:** `createTimeOffPolicy`; generated
  `client.timeOffPolicies.create`; `clockify_time_off_policies_create`; any CLI
  or SDK policy-create consumer currently forced to synthesize approval state.
- **Open questions:** the exact server default approval object when `approve`
  is omitted still needs a safe read-back fixture; omission is the only
  established compatibility claim.
- **Status/resolution:** `fixed-in-canonical-source`, not newly live-proven.
  This was first recorded as pending in downstream ledger commit `90fefb7`.
  GOCLMCP test commit `b6d4560` deliberately records that no committed live
  fixture exists while asserting the evidence-neutral optionality; source
  commit `a4e72bb` removed only `approve` from the create required set, refreshed
  the manifest, and regenerated the green canonical document. Its byte-for-byte
  downstream copy has SHA-256
  `0a1eeb34f6f8e7693b92d3edfb5841e512e6fa1b402b3ea49c82be70fd5565e7`;
  `make sdk-codegen` regenerated the type/docs. The original evidence caveat and
  open question remain unchanged: this schema correction is not a new live
  proof of the server default.

### `time-off-policies.response.missing-replacement-fields` — FIXED-IN-CANONICAL-SOURCE 2026-07-12

> **PARTLY SUPERSEDED 2026-08-07.** `color` and `icon` are real response
> fields and stay. `hasExpiration` was removed from the `Policy` response: it
> is accepted on write and never echoed back (0 of 50 sandbox rows, and no
> official response example carries it). Replacement flows must supply it from
> their own state, not from a fetched policy.

- **Official/current source claim:** official `PolicyDtoV1` and the current
  canonical `Policy` response omit `color`, `icon`, and `hasExpiration`, while
  the policy write schema supports `color`/`icon` and requires
  `hasExpiration`. The read schema therefore cannot represent all state needed
  to reconstruct a full replacement update.
- **Observed evidence/provenance:** existing policy replacement fixtures in
  `mcp/tests/time-off-policies.test.ts` and
  `mcp/tests/time-off-resolve.test.ts` preserve these fields from the fetched
  policy, including `color` and `hasExpiration`. They capture the downstream
  replacement contract; this entry does not claim a new live probe.
- **Affected operations/tools:** `getTimeOffPolicy`, `listTimeOffPolicies`, and
  `updateTimeOffPolicy`; generated policy DTOs; `clockify_time_off_policies_get`,
  `_list`, `_update`, and `_archive`; any safe GET-then-PUT policy workflow.
- **Open questions:** response nullability/absence for legacy policies remains
  to be confirmed. Generated response fields should reflect observed wire
  optionality rather than inventing replacement defaults.
- **Status/resolution:** `fixed-in-canonical-source`. This was first recorded as
  pending in downstream ledger commit `90fefb7`. GOCLMCP test commit `b6d4560`
  locked the three response fields and exact icon enum; source commit `a4e72bb`
  added them to `Policy`, refreshed the manifest, and regenerated the green
  canonical document. The downstream byte-for-byte copy has SHA-256
  `0a1eeb34f6f8e7693b92d3edfb5841e512e6fa1b402b3ea49c82be70fd5565e7`,
  and `make sdk-codegen` regenerated the DTO/docs. The legacy-policy
  nullability/absence question above remains open; consumers still validate
  required replacement state instead of inventing it.

### `invoices.update.missing-bill-from-and-client-address` — FIXED-IN-CANONICAL-SOURCE 2026-07-12

- **Official/current source claim:** invoice read DTOs expose `billFrom` and
  `clientAddress`, but official `UpdateInvoiceRequestV1` and the current
  canonical `UpdateInvoiceRequest` omit both fields. That request schema is
  incomplete for an endpoint whose established semantics replace the invoice.
- **Observed evidence/provenance:** the live-probed
  `invoices.update.replace-and-tax-discount-zeroing` entry above records that a
  sparse PUT drops omitted `billFrom` and `clientAddress`. The pure
  `wrapper/tests/invoice-body.test.ts` and `mcp/tests/invoices.test.ts` fixtures
  consequently pin preservation of both fields during GET-then-PUT rebuilds.
- **Affected operations/tools:** `updateInvoice`; generated
  `client.invoices.update`; guarded `clockify_invoices_update`; CLI invoice
  update flows; the shared invoice
  replacement-body builder.
- **Open questions:** legacy invoices may return either field empty or null;
  request optionality/nullability must follow captured wire state rather than a
  fabricated non-empty default.
- **Status/resolution:** `fixed-in-canonical-source`. This was first recorded as
  pending in downstream ledger commit `90fefb7`. GOCLMCP test commit `b6d4560`
  locked both fields as optional strings and preserved the exact pre-existing
  required set; source commit `a4e72bb` corrected the update schema and examples,
  refreshed the manifest, and regenerated the green canonical document. The
  downstream byte-for-byte copy has SHA-256
  `0a1eeb34f6f8e7693b92d3edfb5841e512e6fa1b402b3ea49c82be70fd5565e7`;
  `make sdk-codegen` regenerated the request type and docs. Runtime
  GET-then-PUT preservation remains necessary for replacement semantics.

---

## Expense list date filtering (2026-07-19)

### `expenses.list.start-end-ignored-client-filtered` — COMPENSATED-IN-SDK 2026-07-19

- **Official/current source claim:** the generated `ListExpensesRequest` exposes
  `page`, `page-size`, and `user-id`, but not `start` or `end`. Earlier CLI and
  MCP code nevertheless advertised date bounds and applied inconsistent
  single-page/request-side workarounds.
- **Observed evidence/provenance:** authenticated read-only preflight returned
  HTTP 200 for current user and pinned workspace. Baseline, start-only,
  end-only, date-only both-bounds, ISO-8601 `Z`, and ISO-8601 offset probes all
  returned HTTP 200 with the exact same 200-record first page and
  `Last-Page:false`. Page-size 1 pages 1-3 and page-size 2 pages 1-2 returned
  distinct records, proving pagination works while date bounds are ignored.
  The sanitized count/header/behavior receipt is
  the expense-filter change record; raw captures remain in
  the gitignored `spec/evidence/probes/20260719-expense-date-filter-contract-*` files.
- **Affected operations/tools:** generated `client.expenses.list`, shared SDK
  `listExpensesFiltered`, CLI `expenses list`, and MCP
  `clockify_expenses_list`.
- **Open questions:** no server-side date-filter spelling is established. Do
  not add `start`/`end` to canonical OpenAPI unless a future authenticated probe
  demonstrates honored filtering. The shared scan remains deliberately bounded.
- **Status/resolution:** `compensated-in-sdk`. The typed double-nested response
  envelope remains canonical. One exported helper now scans pages, applies
  inclusive date-only/ISO bounds client-side, honors `Last-Page`, falls back to
  bounded page-length termination, distinguishes total limit from page size,
  and returns an explicit warning plus lossless page/filtered-offset
  continuation metadata. User bounds accept only valid date-only or RFC3339
  values with an explicit `Z`/offset. CLI and MCP both use the helper and no
  longer cast the expense-list response.

---

## Multi-service routing and host trust (2026-07-27)

### `routing.host-trust.workspace-subdomain-pattern` — DECISION 2026-07-27

- **Official/current source claim:** `spec/official/clockify.official.openapi.yaml#/info/description`
  documents a workspace-subdomain hosting pattern
  (`<subdomain>.clockify.me`) for regional/subdomain-configured
  workspaces, with an arbitrary customer-chosen label. No finite list of
  subdomains can exist for an allowlist to enumerate.
- **Observed evidence/provenance:** no live probe (no subdomain-configured
  sacrificial workspace is available — see
  `docs/service-routing-matrix.json` `nonGoals`). This is a **security
  policy decision**, not an empirical finding: any well-formed single-label
  `<label>.clockify.me` host is treated as Clockify-controlled first-party
  infrastructure and trusted at the authenticated-dispatch boundary without
  requiring the `allowNonClockifyHttpsHost` / `allowCustomHttpsHosts`
  escape hatch. This is a static suffix-and-label policy (DNS-label shape
  only — lowercase, 1-63 chars, alphanumeric/hyphen, no leading/trailing
  hyphen, no dots, no punycode `xn--` prefix), never a DNS resolution
  check. Implemented identically in three places, kept equal by
  `wrapper/tests/authenticated-host-equality.test.ts` and
  `wrapper/tests/generated-baseurl-routing.test.ts`:
  `wrapper/internal/subdomain-label.ts` (shared label validator),
  `wrapper/internal/authenticated-boundary-fetch.ts`
  (`isApprovedWorkspaceSubdomainHost`), and the generated request runtime
  (`scripts/sdk-codegen/emitter.mjs`'s embedded copy of the same
  predicate).
- **Affected operations/tools:** `wrapper/internal/authenticated-boundary-fetch.ts`
  (`CLOCKIFY_PROD_HOSTS`, now also dropping the dead
  `pto.api.clockify.me` entry per `conflicts[0]` in
  `docs/service-routing-matrix.json`, and adding the four literal
  approved regional hosts `euc1`/`use2`/`euw2`/`apse2.clockify.me`),
  `scripts/sdk-codegen/emitter.mjs`'s `CLOCKIFY_API_HOSTS`, and every
  authenticated request dispatched through either boundary.
- **Open questions:** whether Clockify ever provisions a multi-label or
  otherwise non-conforming subdomain host remains unconfirmed; if so this
  policy would need to widen. No DNS-rebinding-style attack applies here
  (trust is by hostname string shape under a domain this SDK does not
  control resolution of, same trust model as the pre-existing literal
  allowlist).
- **Status/resolution:** `decision`. ROUTE-002/P02-07 implemented the
  policy; see `wrapper/internal/authenticated-boundary-fetch.ts`'s
  `isApprovedWorkspaceSubdomainHost` doc comment for the load-bearing
  rationale at the code site.

---

## Project PUT-update field-omission semantics (2026-07-27)

### `project.update.omitted-field-semantics-unconfirmed` — COMPENSATED-IN-SURFACES 2026-08-04

- **Official/current source claim:** neither `spec/official/clockify.official.openapi.yaml`
  nor `spec/corrected/clockify.corrected.openapi.yaml` documents whether
  `PUT /workspaces/{workspaceId}/projects/{projectId}` (`updateProject`)
  preserves or erases optional fields (`color`, `note`, `isPublic`, ...)
  omitted from the request body. `UpdateProjectRequest` marks every field
  optional, which is consistent with either a true partial-update (PATCH-like)
  semantic or a full-replace-with-defaults (PUT-literal) semantic; the schema
  alone cannot distinguish them.
- **Observed evidence/provenance:** the supplied `clockify-api-findings.md`,
  Round 5 follow-up reports a controlled scratch-project matrix: omitted
  `color`, `note`, `archived`, and `clientId` values were preserved, while
  omitted `isPublic` (the GET-side key is `public`) and `billable` reset to
  `false`. That supplied report is not a repository-promoted live receipt;
  `spec/evidence/live-evidence-manifest.json`'s `updateProject` row
  (`evidenceId: probe-be43d9bb-058`) only proves a full-fidelity request
  returns 2xx.
- **Affected operations/tools:** `client.projects.update` (generated), any
  CLI/MCP project-update command/tool that could offer a "partial update"
  UX assuming field preservation.
- **Open questions:** the supplied matrix still needs a promoted, redacted
  live receipt before this ledger entry can be closed. In particular, do not
  generalize the mixed behavior to optional fields not in the matrix.
- **Status/resolution:** `compensated-in-surfaces`; CLI `projects update` and
  the MCP project-update/delete paths now GET the current project and carry
  `billable` plus GET-side `public` back as request-side `isPublic` before
  every metadata/archive PUT. PROJECT-001/P02-11's offline-tested,
  credential- and sacrificial-workspace-gated probe harness was corrected to
  compare `isPublic` against `public` and to include `billable`:
  (`scripts/live/project-update-omission-probe.mjs`,
  `scripts/live/project-update-omission-probe.test.mjs`) implementing the
  exact create → hydrate → minimal-update → re-fetch → compare →
  archive-then-delete sequence and producing a boolean-only, redacted receipt.
  The harness was not executed in this implementation because its explicit
  sacrificial-write gate requires separate live authorization; H02-PROJECT
  remains the checkpoint that can promote a live result.

---

## Findings from the unproven-operation existence sweep (2026-07-28)

Method: every `probe-documented` / `documented` operation was issued against the
sacrificial sandbox with **fake 24-hex path ids** (`ffffffffffffffffffffffff`), so
no real entity was addressable and no mutation occurred. Control `GET /user` → 200.
`POST` operations were excluded (a fake id does not prevent a create), as were two
id-less writes (`publishAssignments`, `patchWorkspacesWorkspaceIdTimeEntriesInvoicedBulk`)
that could touch real state. 20 of 34 operations were probed.

The discriminator is Clockify's own 404 body: `"No static resource …", "code":3000`
means the *path* is not served, whereas any other 4xx means the route exists and only
the fake id was rejected.

### `archive-subpaths.projects-clients.phantom` — CONFIRMED 2026-07-28 (live)

- **Official claim:** `spec/corrected/clockify.corrected.openapi.yaml` ships
  `putWorkspacesWorkspaceIdProjectsProjectIdArchive`
  (`PUT /workspaces/{workspaceId}/projects/{projectId}/archive`) and
  `putWorkspacesWorkspaceIdClientsClientIdArchive`
  (`PUT /workspaces/{workspaceId}/clients/{clientId}/archive`), both
  `x-clockify-live-status: probe-documented`.
- **Actual behavior:** both return **404** with
  `{"message":"No static resource v1/workspaces/{ws}/projects/{id}/archive.","code":3000}`
  (and the `clients` analogue). The `/archive` sub-path is not served under `PUT`.
- **Why this entry exists:** `deletes.archive-first.projects-tasks` records
  `POST /projects/{id}/archive` → 404 and calls the archive route dead. That evidence
  did **not** transfer — the shipped operations are a different method *and* a
  different path shape, so they sat in the 169 denominator on an untested assumption.
  Probing settles it: the `PUT` form is absent too.
- **MCP tools affected:** none in *this* repo — `x-clockify-mcp-tools: []` for both,
  and no `cli/src` or `mcp/src` source references either operationId. Archiving is
  done through the update body envelope (see `deletes.archive-first.*`), which is
  unaffected. **But the Go MCP in `../GOCLMCP` binds `clockify_projects_archive` to
  the phantom `PUT …/projects/{projectId}/archive`**, so that tool calls a route
  that always 404s. Surfaced by the `goMcpExact` coverage drop (82 -> 80) when the
  quarantine landed. Routed to GOCLMCP; not fixed here.
- **Open questions:** none for existence. Whether Clockify ever served these
  sub-paths historically is unknown and not worth establishing.
- **Status/resolution:** `phantom-confirmed`. Both belong in `PHANTOM_PATHS` in
  `../GOCLMCP/scripts/gen-clockify-openapi`, which removes them from the merged
  contract and therefore from the operation total.

### `time-off.requests.by-id.family-phantom` — CONFIRMED 2026-07-28 (live)

- **Official claim:** three operations hang off
  `/workspaces/{workspaceId}/time-off/requests/{requestId}`.
- **Actual behavior:** the whole by-id branch under `/time-off/requests/` is unserved.
  Each of the three returns **404** with `No static resource` / `code:3000`:
  - `getWorkspacesWorkspaceIdTimeOffRequestsRequestId`
    (`GET /workspaces/{workspaceId}/time-off/requests/{requestId}`) — 404,
    `No static resource`, phantom.
  - `deleteWorkspacesWorkspaceIdTimeOffRequestsRequestId`
    (`DELETE /workspaces/{workspaceId}/time-off/requests/{requestId}`) — 404,
    `No static resource`, phantom.
  - `patchWorkspacesWorkspaceIdTimeOffRequestsRequestIdStatus`
    (`PATCH /workspaces/{workspaceId}/time-off/requests/{requestId}/status`) — 404,
    `No static resource`, phantom.
- **Distinguish from the route that does exist:** `changeTimeOffRequestStatus` is
  `PATCH /workspaces/{workspaceId}/time-off/policies/{policyId}/requests/{requestId}`
  — a *policy-scoped* path. It probes **400** (route exists, fake id rejected), so it
  is promotable, not phantom. The two must not be conflated.
- **Relation to the existing quarantine:** `spec/corrected/…yaml:23834` already
  quarantines the **collection** `GET /workspaces/{workspaceId}/time-off/requests`.
  These three are the **by-id** siblings and are not covered by that entry.
- **MCP tools affected:** none in *this* repo (`x-clockify-mcp-tools: []` for all
  three). **The Go MCP in `../GOCLMCP` binds `clockify_time_off_requests_update` to
  the phantom `PATCH …/time-off/requests/{requestId}/status`**, so that tool calls a
  route that always 404s; the live path is the policy-scoped
  `changeTimeOffRequestStatus`. Surfaced by the `goMcpExact` coverage drop when the
  quarantine landed. Routed to GOCLMCP; not fixed here.
- **Open questions:** this removes any API path for reading or deleting a single
  time-off request by id. The prior note that "a REJECTED time-off request is
  terminal (no API delete path)" is now explained rather than merely observed:
  there is no by-id delete route at all.
- **Status/resolution:** `phantom-confirmed`; all three belong in `PHANTOM_PATHS`.

### `webhooks.generateNewToken.phantom` — CONFIRMED 2026-07-28 (live)

- **Official claim:** `patchWorkspacesWorkspaceIdWebhooksWebhookIdGenerateNewToken`
  (`PATCH /workspaces/{workspaceId}/webhooks/{webhookId}/generateNewToken`).
- **Actual behavior:** **404 / `No static resource` / `code:3000`**.
- **The sibling that works:** the token-rotation PATCH on
  `…/webhooks/{webhookId}/token`, operationId
  `patchWorkspacesWorkspaceIdWebhooksWebhookIdToken`, probes **400** — route exists,
  fake id rejected. Token rotation therefore has exactly one live path, not two.
  (Deliberately not written in the `` `slug` (`METHOD /path`) `` form: that shape is
  what `parseDiscrepancies` in `scripts/official-openapi-report.mjs` scrapes into the
  quarantine table, and this route is live.)
- **MCP tools affected:** none.
- **Status/resolution:** `phantom-confirmed`; belongs in `PHANTOM_PATHS`.

### `webhooks.logs.method-is-post-not-get` — RESOLVED 2026-08-04/05 (live)

- **Official claim:** `getWorkspacesWorkspaceIdWebhooksWebhookIdLogs` is a **GET** on
  `/workspaces/{workspaceId}/webhooks/{webhookId}/logs`. The corrected spec already
  carries `summary: "(DOCUMENTED BUT BROKEN) Get logs for a webhook"`, i.e. the repo
  knew the call failed but recorded it as broken rather than as the wrong verb.
- **Actual behavior:** `GET` → **405** with response header **`allow: POST`** and body
  `{"message":"Request method 'GET' is not supported","code":3000}`.
  `POST` to the same path with a fake webhook id → **400**
  `{"message":"Webhook doesn't belong to Workspace","code":501}` — the route is real
  and the 400 is the fake-id branch, so a real webhook id should yield 2xx.
  **Confirmed 2026-08-04/05**: a real webhook id via POST returns a genuine **200**
  with the log array (`{id, webhookId, statusCode, requestBody, responseBody,
  respondedAt}` rows). The corrected spec already carried a *separate*, correctly-
  shaped POST operation for the same path — `getWebhookLogs`/`searchLogs`,
  already `live-success` — because the merge keys on `[method, path]`, so the two
  verbs never collided as one operation to resolve by source priority; both
  survived as distinct operations.
- **MCP tools affected:** none today (`x-clockify-mcp-tools: []`, no `cli/src` or
  `mcp/src` reference), so this is a spec-truth defect rather than a shipped bug.
- **Open questions:** none — resolved.
- **Status/resolution:** `fixed-in-generator-source`. The GET operation was a
  phantom wrong-verb duplicate, not a documentation gap to fix by changing its
  verb — the correct POST operation already existed and was already
  `live-success`. Quarantined
  `["get", "/workspaces/{workspaceId}/webhooks/{webhookId}/logs"]` in
  `../GOCLMCP/scripts/gen-clockify-openapi`'s `PHANTOM_PATHS` (path survives via
  the POST sibling; operation count drops by one). See the sibling
  `gen-clockify-openapi.status_bucket.405-conflated-with-phantom` entry below for
  why this was *not* hand-added as a path-level phantom.

### `gen-clockify-openapi.status_bucket.405-conflated-with-phantom` — RESOLVED 2026-08-05

- **Official claim:** N/A — sibling generator behaviour.
- **Actual behavior:** `../GOCLMCP/scripts/gen-clockify-openapi`'s `status_bucket`
  classifies a response as `unsupported` when the status is one of
  `[400, 404, 405, 409, 415, 422]` **and** the body matches
  `/no static resource|"code":\s*3000/`. Clockify returns `code:3000` for *both*
  "path not served" (404, message `No static resource …`) **and** "wrong verb on an
  existing path" (405, message `Request method 'GET' is not supported`). Because
  `405` is in the status list and the `code:3000` alternative matches on the code
  alone, a wrong-method route on a **live path** is bucketed identically to a
  genuinely absent path.
- **How it was found:** the 2026-07-28 sweep reproduced the same flaw in an
  independent classifier written from the generator's rule; `webhooks/{id}/logs`
  was labelled phantom until its `allow: POST` header was inspected.
- **Consequence (traced, not assumed):** this is a *diagnostic-precision* defect, not
  an automatic deletion. `status_bucket`'s output flows
  `finding["bucket"]` → `choose_live_status` → `x-clockify-live-status`; it does **not**
  drive quarantine, which is the hardcoded `PHANTOM_PATHS` list. A 405 also reaches
  `unsupported` through the generic `[400, 404, 405, …]` branch further down, so the
  emitted bucket is `unsupported` either way. The harm is that `unsupported` cannot
  distinguish "path absent" from "wrong verb on a live path", so a human auditing the
  evidence can mistake a live route for a phantom and hand-add it to `PHANTOM_PATHS`
  — which is exactly what nearly happened when this sweep first classified
  `webhooks/{id}/logs`.
- **Fix applied 2026-08-05 (GOCLMCP `7d26f48`):** exactly the suggested fix.
  `status_bucket` now returns a dedicated `method-not-allowed` bucket for any 405,
  tested *before* the absent-path branch, and the absent-path branch matches the
  `No static resource` **message** instead of the bare `code:3000` that Clockify
  reuses. The comment records the distinguishing wire signal, the `allow` header.
- **Why the deferral no longer applied:** the feared propagation is avoidable.
  `choose_live_status` maps buckets through a closed vocabulary, so mapping
  `method-not-allowed` to `unsupported` there leaves `x-clockify-live-status`
  untouched. Regenerating the contract produced a **byte-identical** file, so no
  count moved in either repo. `bucketVocabulary` in `docs/live-probe-ledger.json`
  is declarative and `x-clockify-evidence` is not validated anywhere, so no
  contract needed widening.
- **Verification:** the classifier was invoked directly — 405 + `code:3000` ->
  `method-not-allowed`, 404 + `No static resource` -> `unsupported`, 404 + bare
  `code:3000` -> `unsupported` (through the generic 4xx branch), 2xx ->
  `live-success`.
- **Affected operations/tools:** any operation documented under the wrong verb;
  `getWorkspacesWorkspaceIdWebhooksWebhookIdLogs` is the confirmed instance.
- **Open questions:** how many already-quarantined paths were 405s rather than 404s?
  Not audited here; the fix prevents the next such mistake rather than re-auditing
  past ones.
- **Status/resolution:** `resolved` in `../GOCLMCP` at `7d26f48`. No change was
  needed in this repo — `spec/corrected/**` is generated, and the regenerated
  snapshot is byte-identical.

### `unproven-operations.route-exists-pending-fixture` — RESOLVED 2026-08-04/05 (live)

- **Actual behavior:** 13 of the 20 probed operations returned a non-phantom 4xx
  (`400` or a plain `404`), proving the route is served and only the fake id was
  rejected: `downloadExpenseReceipt`, `deleteInvoicePayment`,
  `updateProjectCustomField`, `removeProjectCustomField`, `updateRecurringAssignment`,
  `deleteRecurringAssignment`, `changeRecurringPeriod`, `updateTimeOffPolicy`,
  `changeTimeOffRequestStatus`, `deleteMany`, `updateUserStatus`,
  `updateUserCustomFieldValue`, `patchWorkspacesWorkspaceIdWebhooksWebhookIdToken`.
- **Completed 2026-08-04/05**: all 13 promoted to `live-success` via a real
  create/act/read → delete-or-restore cycle against the sacrificial workspace,
  each finishing `Leftovers:0`. `updateUserStatus`'s prior "no safe sacrificial
  form" concern was resolved by toggling an **already-INACTIVE** test-owned
  workspace member to ACTIVE and back, rather than touching any active seat —
  a safe sacrificial form does exist. `createRecurringAssignment`,
  `copyScheduledAssignment`, `publishAssignments`, `createProjectFromTemplate`,
  `createTimeOffRequestForUser`, `submitApprovalRequestForUser`, `uploadImage`,
  and `importInvoiceItems` (a subset of the "not probed" `POST`s below) were
  also promoted in the same sweep. See the per-domain findings files
  (`scheduling.md`, `time-off.md`, `custom-fields.md`, `webhooks.md`,
  `invoices.md`, `expenses.md`, `approval-requests.md`, `projects.md`,
  `time-entries.md`, `users.md`, `files.md`) for the exact evidence rows.
- **Deliberately still unpromoted:** `addWorkspace`, `addUserToWorkspace`, and
  `addLimitedUsersWithInfo` — each route is confirmed real (a deliberately
  incomplete body still returns a structured 400, not a phantom 404), but none
  has a dependable API-reachable undo: there is no workspace-delete endpoint,
  and no limited-user removal endpoint at all. **Correction (2026-08-05):** a
  live refresh of the official Clockify OpenAPI export surfaced
  `DELETE /workspaces/{workspaceId}/users/{userId}` (`removeMember`) — so a
  route DOES now exist at that address, contradicting the original "no
  `DELETE .../users/{userId}`" claim above. It does not change the promotion
  decision: the official spec marks `removeMember` itself `deprecated: true`,
  so it is not a foundation to build a "safe to test addUserToWorkspace"
  cycle on — Clockify may remove it without notice. `addUserToWorkspace`
  stays deliberately unpromoted for that reason, not for lack of any route.
  Executing these for real would otherwise risk a permanent, unremovable
  side effect in the sandbox. `resubmitEntriesForApproval` and
  `resubmitEntriesForApprovalForUser` are confirmed real (structured 501
  business responses) but their actual precondition — likely an APPROVED
  request whose underlying time entries were edited afterward — was not
  reproduced; see `approval-requests.md`.
- **Status/resolution:** `fixed-in-generator-source` for the 13 route-exists
  ops (all promoted) plus 8 more discovered in the same sweep (21 total new
  `live-success` promotions); 3 ops remain deliberately unpromoted for lack of
  an undo path, and 2 remain `documented`/`probe-documented` pending a
  reproducible precondition.

## Findings from the first live-differential run (2026-07-28)

`make live-differential` compares a live read-only response against the corrected
OpenAPI response schema for the same operation. Both entries below are **wire
fields the generated types cannot express**, i.e. data a typed SDK caller silently
loses. 18 operations were comparable on the first run; these are its two findings.

### `expenses.list.expanded-category-and-project-dropped` — CONFIRMED 2026-07-28 (live)

> **AMENDED 2026-08-07.** The "Official claim" paragraph below describes the
> pre-fix *corrected* snapshot, not the official spec — official always
> modelled the expanded row through `ExpenseHydratedDtoV1`. The correction
> itself re-verified exact against a 2845-row scan.

- **Official claim:** `ExpenseDtoV1` (reached via `WorkspaceExpensesDtoV1` from
  `getWorkspaceExpenses`, `GET /workspaces/{workspaceId}/expenses`) declares flat
  identifiers only — `categoryId`, `projectId`, `taskId`, `fileId`.
- **Actual behavior:** the live wire returns **fully expanded objects** alongside
  those ids. Observed field names (values never captured):
  `expenses.expenses[].category` with `.id`, `.name`, `.priceInCents`, `.unit`,
  `.hasUnitPrice`, `.archived`, `.workspaceId`; `expenses.expenses[].project` with
  `.id`, `.name`, `.clientId`, `.clientName`, `.color`; plus
  `expenses.expenses[].task` and `expenses.expenses[].fileName`.
- **Impact:** a typed caller gets `categoryId` and must issue a second
  `getExpenseCategories` call (and `getProjectById`) to recover data that was
  already in the first payload. Sixteen field paths are dropped.
- **MCP tools affected:** the expenses list tool and `clk115 expenses list` return
  only what the type models, so neither can surface the expanded objects today.
- **Open questions (answered 2026-07-29, see below):** whether the expansion is
  unconditional was not probed on the first run, and the 16 paths were a lower
  bound taken from one sandbox expense row.
- **Root cause (established 2026-07-29):** not a missing schema — a
  **first-writer-wins shadowing**, the same defect class as `Client.ccEmails` and
  the `SharedReport` field mismatch. `getWorkspaceExpenses` does not resolve to
  `ExpenseDtoV1` directly; the chain is `WorkspaceExpensesDtoV1` →
  `ExpensesWithCountDtoV1` → **`ExpenseHydratedDtoV1`**, a schema dedicated to the
  list row. The `realOPENAPI` fragment defines it as a bare
  `allOf: [ExpenseDtoV1]`, and because `real-openapi` (priority 40) outranks
  `aiii-openapi` (15) in `SOURCE_PRIORITIES`, that stub won the name and the
  richer AIII definition — which already enumerated `category`, `project`, `task`
  and `fileName` correctly — was renamed away by `merge_components`.
- **Live evidence (2026-07-29):** union of key paths across **all 2845 expense
  rows** on the sandbox workspace, not a single sample. Populated counts:
  `billable` 2845/2845, `category` 2837/2845, `date` 2845/2845, `fileId` 7/2845,
  `fileName` 7/2845, `id` 2845/2845, `locked` 2845/2845, `notes` 2823/2845,
  `project` 2417/2845, `quantity` 2845/2845, **`task` 0/2845**, `total`
  2845/2845, `userId` 2845/2845, `workspaceId` 2845/2845. The expansion is
  **unconditional** — no opt-in query parameter was needed. Nested `category`
  matched `ExpenseCategoryDto`'s seven properties exactly and nested `project`
  matched `ProjectInfoDto`'s five exactly.
- **`task` shape is NOT live-proven.** It was `null` on every one of the 2845
  rows (0 rows carried a task; 2823 carried a file; **0 carried both**), so no
  sub-field was ever observed. `TaskInfoDto` (`{id, name}`) is carried over from
  the AIII source rather than guessed. This is the one part of the widening
  resting on documentation instead of the wire, and it is why
  `live-differential` now reports `schemaOnlyCount: 2` for this operation
  (`task.id`, `task.name`) — warn-only over-declaration, recorded deliberately.
- **The two shapes are different and cannot share a schema.** Probed
  2026-07-29: `getExpenseById` returns the flat ids (`categoryId`, `projectId`,
  `taskId`, `fileId`) and **no** `fileName` and **no** expanded objects; the list
  row returns the expanded objects and `fileName` and **no** flat
  `categoryId`/`projectId`/`taskId`. So `ExpenseDtoV1` is correct as-is for
  `getExpenseById`/`createExpense`/`updateExpense` and was deliberately left
  untouched; only `ExpenseHydratedDtoV1` was widened.
- **Status/resolution:** **RESOLVED 2026-07-29.** `apply_live_overrides!` in
  `../GOCLMCP/scripts/gen-clockify-openapi` now replaces `ExpenseHydratedDtoV1`
  with the 14 live-observed properties (`category` → `$ref ExpenseCategoryDto`,
  `project` → `$ref ProjectInfoDto`, `task` → `$ref TaskInfoDto`, plus
  `fileName`), dropping the `allOf` stub. Re-snapshotted into `spec/corrected`
  as a straight copy. `make live-differential` reports `findings 0` and both
  `knownDrift` records removed; `getWorkspaceExpenses` went from 16 dropped
  paths to 0. Operation total unchanged at 163, `live-success` unchanged at
  135/163 — a pure widening moves neither.
- **Nullability is observed but not declared.** `category`, `project`, `task`,
  `fileId`, `fileName` and `notes` all go `null` on the wire. This spec never
  combines `nullable` with `$ref` (41 `nullable` uses, all on plain types), and
  `live-differential` compares field *paths*, not nullability, so the widening
  follows the existing house style. Callers should treat all six as possibly
  null.

### `time-off.balance.negativeBalanceUsed-dropped` — CONFIRMED 2026-07-28 (live)

- **Official claim:** the balance-row schema behind `getBalanceForUser`
  (`GET /workspaces/{workspaceId}/time-off/balance/user/{userId}`) omits any
  negative-balance-drawdown field.
- **Actual behavior:** the wire returns `balances[].negativeBalanceUsed`.
- **Impact:** callers cannot tell whether a negative balance has been drawn down,
  which is exactly the field a time-off UI needs to warn on.
- **MCP tools affected:** the time-off balance tools expose the typed shape, so the
  field is invisible to them.
- **Live evidence (2026-07-29):** re-probed `GET /workspaces/{workspaceId}/time-off/balance/user/{userId}`
  — `negativeBalanceUsed` is present and populated as a `number` on **50/50**
  balance rows. All thirteen other row keys matched `BalanceDtoV1` exactly, so
  this was a one-property gap, not a broader shape mismatch.
- **Status/resolution:** **RESOLVED 2026-07-29.** `apply_live_overrides!` in
  `../GOCLMCP/scripts/gen-clockify-openapi` adds `negativeBalanceUsed`
  (`number`, `format: double`) to `BalanceDtoV1`; re-snapshotted into
  `spec/corrected`. `live-differential` now reports this operation as an exact
  match — `schemaPathCount: 16`, `wirePathCount: 16`, `schemaOnlyCount: 0` — and
  the `knownDrift` record is removed.

## Findings from the Phase L 405 sweep (2026-08-01)

Method: 33 currently-quarantined "phantom" paths were re-probed against the
sacrificial sandbox with the verb the corrected spec ships and **fake 24-hex path
ids** (`000000000000000000000000`), so no real entity was addressable. The sweep
asks a narrower question than the 2026-07-28 existence sweep: *is the path truly
unserved, or is it served under a different HTTP verb?* Clockify answers this
directly — a `404` with `"No static resource …", "code":3000` means the path is
not routed at all, whereas a `405` with an `Allow:` response header means the
**path exists** and only our verb is wrong.

Result: **27 of 33 returned 404 `No static resource`** — those quarantines are
re-confirmed correct and need no further action. **6 returned 405**, i.e. the
path is real and the `Allow:` header names the verbs Clockify actually serves.
No probe returned 2xx, 401, 403, or 5xx, so nothing here is promotable to
`live-success` on this evidence alone — a 405 proves *routing*, not a successful
call.

- `phantom-sweep.time-off-requests-collection` — 2026-08-01 probe of
  `GET /workspaces/{workspaceId}/time-off/requests` returned HTTP `405`,
  `allow: POST`, body `{"message":"Request method 'GET' is not supported","code":3000}`.
  Recorded from the Phase L 405 sweep. Note this refines
  `time-off.requests.by-id.family-phantom`: the *by-id* branch is genuinely
  unserved (404), but this **collection** path is routed and serves `POST`.
  Quarantining the `GET` remains correct; calling the path itself a phantom does not.
- `phantom-sweep.user-group-by-id` — 2026-08-01 probe of
  `GET /workspaces/{workspaceId}/user-groups/{groupId}` returned HTTP `405`,
  `allow: DELETE, PUT`, body `{"message":"Request method 'GET' is not supported","code":3000}`.
  Recorded from the Phase L 405 sweep. There is no read-one route for a user
  group, but update and delete are both routed.
- `phantom-sweep.user-group-users` — 2026-08-01 probe of
  `GET /workspaces/{workspaceId}/user-groups/{groupId}/users` returned HTTP `405`,
  `allow: POST`, body `{"message":"Request method 'GET' is not supported","code":3000}`.
  Recorded from the Phase L 405 sweep. Adding a member is routed; listing a
  group's members is not.
- `phantom-sweep.workspace-update` — 2026-08-01 probe of
  `PUT /workspaces/{workspaceId}` returned HTTP `405`, `allow: GET`, body
  `{"message":"Request method 'PUT' is not supported","code":3000}`.
  Recorded from the Phase L 405 sweep. The workspace resource is read-only over
  this path; there is no `PUT` update.
- `phantom-sweep.member-profile` — 2026-08-01 probe of
  `PUT /workspaces/{workspaceId}/member-profile/{userId}` returned HTTP `405`,
  `allow: GET, PATCH`, body `{"message":"Request method 'PUT' is not supported","code":3000}`.
  Recorded from the Phase L 405 sweep. The member profile is updated with
  `PATCH`, not `PUT`.
- `phantom-sweep.scheduling-recurring-assignment` — 2026-08-01 probe of
  `PUT /workspaces/{workspaceId}/scheduling/assignments/recurring/{assignmentId}`
  returned HTTP `405`, `allow: DELETE, PATCH`, body
  `{"message":"Request method 'PUT' is not supported","code":3000}`.
  Recorded from the Phase L 405 sweep. This independently corroborates that the
  `PATCH` and `DELETE` recurring-assignment operations are routed.

**Open questions:** each 405 establishes only that the path is routed under some
other verb. Promoting any of them to `live-success` still requires a real 2xx
against a real id with `Leftovers:0`, which this read-only sweep deliberately did
not attempt. **Status/resolution:** recorded as evidence; no spec change made,
no operation promoted, no quarantine lifted.

### `reports.weekly.exact-seven-day-window` — CONFIRMED 2026-08-04 (live)

- **Published-source claim:** `generateWeeklyReport` says Free-plan weekly data
  allows a maximum interval of one month (31 days), and its example spans a
  month. That description is present in both the locked GOCLMCP source and the
  corrected downstream snapshot.
- **Actual behavior:** the sandbox reports host accepts exactly one week in
  either supported boundary form: an inclusive seven-calendar-day interval
  (`2026-07-27T00:00:00Z` through `2026-08-02T23:59:59.999Z`) or the equivalent
  exclusive seven-day interval ending at `2026-08-03T00:00:00Z`. An
  eight-calendar-day interval returns HTTP 400, code 501, with the sanitized
  message `Please select date range of exactly 7 days for weekly report`.
- **Live evidence:** three bounded read-only POST probes ran against the
  sacrificial workspace on 2026-08-04. Response bodies for the two successful
  report calls were discarded; only status and the failing public validation
  message were retained. No workspace identifiers or report data were stored.
- **Surfaces affected:** `clockify115 reports weekly` and
  `clockify_reports_weekly` validate both accepted seven-day forms before the
  SDK call. The generated SDK remains wire-transparent.
- **Open question — CLOSED 2026-08-08:** whether non-UTC calendar boundaries are
  evaluated in the report request's timezone. They are. See
  `reports.date-range.evaluated-as-wall-clock-in-request-timezone` below: the
  bounds are read as wall clock in the request's `timeZone`, defaulting to the
  account timezone. The seven-day validation recorded here is unaffected, because
  a uniform shift of both bounds preserves the interval length.
- **Status:** `fixed-in-canonical-source`. The GOCLMCP source description was
  corrected on 2026-08-07 and the corrected snapshot carries it; see
  `reports.weekly.exact-seven-day-window` — DESCRIPTION FIXED below. This entry
  is retained for the live evidence behind the rule.

### `shared-reports.create.success-code-201-vs-200` — RESOLVED 2026-08-04 (live)

- **Official claim:** the official Clockify OpenAPI export (AIII source,
  operationId `saveSharedReportV1`) stamps `POST
  /workspaces/{workspaceId}/shared-reports` with a `200` response.
- **Actual behavior:** the corrected spec's winning source
  (`clockify-api-probe-lab/openapi.yaml`, which wins the generator's
  source-priority merge over AIII for any operation it defines) stamped the
  same operation `201`. This was a pure transcription defect, not a real wire
  discrepancy: `clockify-api-probe-lab/findings/shared-reports.md` already
  recorded **200** from two independent earlier live probes (2026-05-03 B.4
  and a 2026-06-21 re-probe) — the YAML stamp had simply never been corrected
  to match its own evidence.
- **Live evidence:** a third independent create-then-delete round trip against
  the sacrificial sandbox workspace on 2026-08-04 (`POST
  .../shared-reports` with a minimal `SUMMARY`-type body →
  **`200`**, id `6a727914d1acfc65ad40ff6a`; `DELETE
  .../shared-reports/{id}` → `204`; a follow-up `GET
  reports.api.clockify.me/v1/shared-reports/{id}` → `404` confirming cleanup).
  `Leftovers: 0`.
- **Surfaces affected:** none observably — the generated SDK client checks
  `response.ok` generically and does not branch on the specific 2xx code, so
  no runtime behavior changed. This was purely a documentation/conflict-
  tracking correction: `docs/spec-diff-official.md`'s wire-shape-conflict
  count moves 13 → 12 (the remaining 12 are extra error codes, not success-
  code disagreements), and `docs/openapi-operations.md`'s `create` row for
  `sharedReports` now reads `200` instead of `201`.
- **Open questions:** none.
- **Status:** `fixed-in-generator-source`. Corrected the response stamp in
  `../GOCLMCP/docs/openapi/sources/clockify-api-probe-lab/openapi.yaml`,
  updated the two manifest-pinned size/sha256 entries it and its findings
  file required, ran `make gen-openapi` (163 operations, unchanged) and
  `make openapi-drift`/`make catalog-drift`/`make test` (all green) in
  GOCLMCP, then `cp
  ../GOCLMCP/docs/openapi/clockify-openapi.yaml
  spec/corrected/clockify.corrected.openapi.yaml` and `make sdk-codegen` here.
  `sdk-codegen-drift`, `spec-sync-drift`, `official-openapi-drift`, and
  `openapi-operations-drift` all pass on the regenerated state.

### `live-evidence-currentness.blocked-on-uncommitted-spec-chain` — RESOLVED 2026-08-05

- **Official claim:** N/A — repo tooling/process gap, not a Clockify API claim.
- **Actual behavior:** `make check-live-evidence-currentness` (reached by
  `contract-gates`/`product-contracts`) fails with six `governedInputs` hash
  mismatches plus a campaign-fingerprint mismatch, plus nine "operations"
  ledger-row mismatches. As of the 168-operation state (after both the
  quarantine and the 7-operation ingestion later in this pass):
  - **2 stale rows** in `spec/evidence/live-evidence-manifest.json` (163
    rows) for operations quarantined this pass and no longer in the
    canonical inventory: `GET /workspaces/{workspaceId}/webhooks/
    {webhookId}/logs` and `PATCH /workspaces/{workspaceId}/time-entries/
    invoiced/bulk` (see `webhooks.logs.method-is-post-not-get` and the
    resolved `unproven-operations.route-exists-pending-fixture` entry
    above).
  - **7 missing rows** for the operations ingested this pass (see
    `approval-requests.balance-assignment.official-spec-surface-add-
    2026-08-05` above) — the manifest has no row for any of them at all,
    since none has been through a live-evidence campaign.
  - Content-hash mismatches on `spec/corrected/clockify.corrected.openapi.yaml`,
    `docs/openapi-operations.json`, `Makefile`, `package-lock.json`,
    `wrapper/package.json`, and `scripts/live/generate-live-evidence-
    manifest.mjs` (the last one edited this pass to remove the two
    dangling calls the quarantine left behind — see that entry) against
    `docs/live-evidence-currentness.json`'s recorded `inputHashes`.
- **Pre-existing vs session-caused split (verified, not assumed):** comparing
  the recorded hashes against the exact bytes at `HEAD` before this pass's
  first edit (`5ea3202`) shows only **two** of the six already mismatched
  then: `package-lock.json` and `wrapper/package.json`. The other four
  (`spec/corrected/clockify.corrected.openapi.yaml`, `docs/openapi-operations.json`,
  `Makefile`, `scripts/live/generate-live-evidence-manifest.mjs`) matched
  cleanly at `5ea3202` and only went stale because this pass legitimately
  changed them (spec regeneration after the quarantine and the ingestion; an
  earlier pagination-coverage Makefile target; the dangling-call cleanup).
  The campaign-fingerprint mismatch is a direct consequence of the same
  regeneration.
- **Why it cannot be closed from this pass:** the currentness attestation
  binds governed-input bytes to a `baseCommit` via `git show
  <baseCommit>:<path>` (see `record-live-evidence-currentness.mjs` and
  `run-live-evidence-campaign.mjs`'s `gitBytes` helper) — it attests
  **committed** bytes, not working-tree bytes. `spec/corrected/**`,
  `docs/openapi-operations.json`, and `Makefile` are uncommitted changes on
  `main` in this pass; a campaign run now would either read the stale
  committed bytes (attesting the wrong tree) or fail outright. The correct
  order is: commit the spec/codegen chain first, then run the campaign at
  that commit. Committing to `main` is outside this pass's scope.
- **Closure recipe for the next pass:** (1) commit the spec/codegen chain
  (GOCLMCP `PHANTOM_PATHS` + findings + manifest pins, and this repo's
  regenerated spec/docs/wrapper output) on a branch, per the repo's normal
  commit discipline; (2) at that commit, export
  `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID`, and
  `CLOCKIFY_LIVE_WORKSPACE_CONFIRM="$CLOCKIFY_WORKSPACE_ID"`; (3) run `make
  live-evidence-campaign`; (4) run `node
  scripts/record-live-evidence-currentness.mjs`. The sacrificial-workspace
  fingerprint gate (`docs/live-sandbox-fingerprint.json`,
  `workspaceIdSha256: 7955161f32bc2ee229c34e8d4a6b0bccdf8353affdfc93889537df6d2e8f2f12`)
  already accepts the sandbox workspace `65b382b606de527a7ee2b60e` used this
  session — confirmed by direct SHA-256 computation — so that precondition is
  satisfied whenever the campaign is actually run.
- **Explicitly not done:** did not hand-edit
  `spec/evidence/live-evidence-manifest.json`,
  `spec/evidence/live-evidence-campaign-receipt.json`, or
  `docs/live-evidence-currentness.json` to force a pass. The contract's own
  purpose string is explicit that staleness is fixed only by a fresh
  campaign and exact-artifact approval, "never by editing
  docs/live-evidence-currentness.json to match" — forging any of the three
  would desynchronize a cryptographically-bound attestation chain silently.
- **Resolution 2026-08-05:** closed. The spec/codegen chain was committed
  first, then the credentialed campaign ran at that commit
  (`d6ac07d`). Two things had to be fixed before it could run at all:
  - The launcher's `validateTrackedBaseline` validated the manifest the
    campaign is about to replace against the **current** operation
    inventory. Coverage of that inventory is the run's output, so demanding
    it as the run's precondition made any inventory change unrunnable —
    the launcher exited `live_previous_manifest_invalid` with the same
    seven `missing a row` errors the campaign exists to fix.
    `validateLiveEvidenceManifest` now takes `requireInventoryCoverage`,
    and the launcher passes `false` for the baseline only. Structure,
    sensitive-data scanning, source-lock attestation, and operationId
    agreement still apply to the baseline; the emitted manifest is still
    validated with coverage on.
  - A stale in-progress time entry ("Integration Test Entry", started
    `2026-08-05T03:00:00Z`, `projectId: null`) left in the sandbox by the
    separate antigravity-cli run blocked the campaign's running-timer setup
    with HTTP 400, which demoted
    `PATCH /workspaces/{workspaceId}/user/{userId}/time-entries` and tripped
    the live-success regression guard. The entry could not be stopped
    (`PATCH .../time-entries` 400s: the workspace requires a project and the
    entry had none), so it was deleted. The next run passed.
- **Result:** 168 rows, live-success 129 -> 134, cleanup `passed` with
  `leftovers: 0`. The two rows for the operations quarantined on
  2026-08-04/05 are gone.
- **Status/resolution:** `resolved`.

### `time-off.balance-assignment.create-is-additive` — LIVE-VERIFIED 2026-08-05

- **Official claim:** the official spec calls `createBalanceAssignment`
  a create and names its body field `balance` ("the amount of balance to
  be created"), and calls `updateBalanceAssignment` an update.
- **Actual behavior (sandbox `65b382b6…`, 2026-08-05):**
  - A balance assignment is a per-(user, policy) singleton.
    `createBalanceAssignment` is **additive**, not idempotent: with an
    existing assignment (`balance 0.0`, `accrued 3.0`) a create of
    `balance: 2` returned HTTP 201 with an empty body and left the **same**
    assignment id with `accrued 5.0`; a second identical create gave
    `accrued 7.0`. Against a user with no assignment (`[]`) the same call
    created one (`balance 1.0`, `accrued 1.0`). So create means "add, or
    create when absent".
  - `updateBalanceAssignment` applies `balanceChange` as a **delta**, not a
    replacement value. `balanceChange: -4` returned HTTP 204 and took
    `accrued` from 7.0 back to 3.0. Negative deltas are accepted.
  - `deleteBalanceAssignment` returned HTTP **200** (the spec says 204) and
    requires a note in the request body: `{}` returns HTTP 400 with
    `{"message":"Note field can't be empty.","code":501}`.
- **Impact:** the CLI (`clk115 timeoff balance-assignment …`) and the MCP
  tools (`clockify_time_off_balance_assignments_*`) state the additive and
  delta semantics in their descriptions and previews, so an agent cannot
  read "create"/"update" as replace. The live-evidence campaign restores
  the balance with a matching negative delta rather than a delete when the
  assignment pre-existed.
- **Status/resolution:** `documented`. No spec change requested; the
  wording is the official spec's, and the behavior is stable.

### `approval-requests.balance-assignment.official-spec-surface-add-2026-08-05` — DOCUMENTED 2026-08-05

> **AMENDED 2026-08-07.** The "still not live-promoted" note below is stale:
> five of the seven ingested operations now carry `live-success` in the
> corrected spec.

- **Official claim:** N/A — a genuine source-coverage gap, not a wire
  discrepancy. None of the 7 operations below existed in any GOCLMCP source
  (`AIII/openapi.yaml`, `realOPENAPI/**`, `clockify-api-probe-lab/**`) prior
  to this entry.
- **Actual behavior:** a live fetch of the official public spec
  (`https://docs.clockify.me/openapi.json`, `openapi: 3.0.1`, `info.version:
  v1`, fetched 2026-08-05) diffed against the canonical 161-operation
  inventory (path-parameter names normalized to `{}` before comparison, to
  avoid false positives from e.g. `{id}` vs `{clientId}` naming) surfaced 14
  raw additions, 7 of which the official spec itself marks `deprecated:
  true` (a new `templates` resource: `getTemplates`/`getTemplate`/
  `createMany`/`update`/`delete_1`; plus `getProjectTotals`; plus
  `removeMember` — see the correction above). The remaining 7 are current,
  non-deprecated, and were independently corroborated by a live test report
  from a separate agent (Gemini/antigravity-cli) that ran 104 real HTTP
  calls against this same sacrificial workspace and reported all 7 at
  `PASS` with `Leftovers: 0`:
  - `createApprrovalRequest_1` (curated name `submitWithType`) — `POST
    /workspaces/{workspaceId}/approval-requests/{type}`.
  - `createApprovalForOtherWithType` (curated name
    `submitForUserWithType`) — `POST /workspaces/{workspaceId}/
    approval-requests/users/{userId}/{type}`.
  - `getMultipleTimeEntries` — `POST /workspaces/{workspaceId}/
    time-entries/batch`.
  - `createBalanceAssignment`, `getBalanceAssignmentsForUserAndPolicy`,
    `updateBalanceAssignment`, `deleteBalanceAssignment` — a new
    `balanceAssignment` resource at `/workspaces/{workspaceId}/
    time-off/balance/assignment[/...]`.
- **Ingestion path:** added a new probe-fragment source,
  `../GOCLMCP/docs/openapi/sources/clockify-api-probe-lab/
  openapi-fragments/surface-add-2026-08-05.yaml`, matching the exact
  precedent of the existing `surface-add-2026-06-23.yaml`. Deliberately does
  NOT redeclare `ApprovalRequestDtoV1`/`RateDtoV1`/`DateRangeDto` (already
  defined at a higher-priority `real-openapi` source) — those are left as
  bare `$ref`s, which the merger's `rewrite_refs!` passes through unchanged
  when a name isn't locally declared, so they resolve against the existing
  global schema instead of forking a `SurfaceAdd20260805*`-prefixed
  near-duplicate. Fixed one real, separate bug found in the process:
  `ApprovalRequestDtoV1` in `realOPENAPI/APPROVALOPENAPI.YAML` was missing a
  `type` field that the live official spec's response shape actually
  returns — added it there (not in the new fragment), so all six pre-existing
  approval operations (`list`/`submit`/`submitForUser`/`resubmit`/
  `resubmitForUser`/`updateStatus`) now correctly expose it too, not just the
  two new ones.
- **A generator interaction found and fixed:** `createApprrovalRequest_1`'s
  path (`POST /approval-requests/{type}`) sits at the same routing position,
  positionally, as the pre-existing `PATCH /approval-requests/
  {approvalRequestId}` (`updateApprovalStatus`) — Clockify's own server
  can't distinguish the two by parameter name, only by position, so
  GOCLMCP's `canonicalize_path_params` forces one canonical parameter name
  per position across sibling methods. Left as `type`, this triggered
  `ensure_path_parameters!` to silently drop the original
  `TIMESHEET`/`EXPENSE` enum and synthesize a blank generic string
  parameter — a real, if narrow, bug. Fixed by pre-naming the parameter
  `approvalRequestId` in the source fragment itself (with an explanatory
  description that carries through into the generated TypeScript doc
  comment), which keeps the enum intact instead of losing it. This is a
  local, narrow fix; the general `canonicalize_path_params` /
  `ensure_path_parameters!` interaction (any future operation sharing a
  position with a differently-typed sibling would hit the same silent-drop)
  is not fixed at the generator-mechanism level — that is a separate,
  broader GOCLMCP change deliberately out of scope here.
- **Live-status stamps:** all 7 landed as `probe-documented`, not
  `live-success`. That stamp is honest: it means a probe-family source
  (this fragment) declared the shape, not that this pass made a live
  call to any of the 7. The antigravity report's 104 real HTTP calls are
  another project's evidence, not this pass's — corroborating enough to
  justify ingestion, but not substituted for this repo's own live-adjudication
  discipline. None of the 7 are counted in the `156/168` live-success
  headline's numerator; the denominator moved to 168, the numerator did not.
  Promoting them to `live-success` needs the same create/act/verify/cleanup
  discipline already applied earlier this pass (`unproven-operations.
  route-exists-pending-fixture` above), against this same sacrificial
  workspace, in a future pass.
- **Surfaces affected:** SDK, CLI, and MCP. The wiring was deferred out of
  the ingestion change itself — adding 7 hand-wired surfaces is a comparably
  large task (write-safety classification, docs, tests, and the ~10-file MCP
  tool-count cascade per `docs/maintainer-notes.md`), and
  mixing it into an already-large operation-count change made it harder to
  tell which layer reddened a gate. It landed separately, and all 7 now have
  both an MCP tool and a CLI command (verified 2026-08-06 against
  `docs/operation-parity.json`, which carries the `tsMcp` mapping for each):
  `clockify_approvals_submit_with_type`,
  `clockify_approvals_submit_for_user_with_type`,
  `clockify_entries_get_many`, and the four
  `clockify_time_off_balance_assignments_*` tools.
- **Open questions:** none. The write-safety classification this entry left
  open was settled when the tools landed, and is pinned in
  `mcp/src/tool-risk.ts`: create and update are `business_write`, delete is
  `destructive` (it removes a user's balance entitlement), list is `read`.
- **Status/resolution:** `documented`. Spec-ingested, SDK-generated, and
  surfaced on both CLI and MCP. Still not live-promoted: the 7 stay outside
  the `live-success` numerator until a campaign proves them with the same
  create/act/verify/cleanup discipline as
  `unproven-operations.route-exists-pending-fixture` above.

## Error-classifier scope review (2026-08-06)

### `errors.400-not-found.regex-breadth-unprobed` — PROBED, CLAIM REFUTED 2026-08-08 (live)

- **Claim under review:** `wrapper/errors.ts: mentionsResourceNotFound`
  reclassifies a 400 as `not_found` when the message or body matches
  `/does(?:n't| not) (?:belong to|exist)/i`. An external review argued a
  different Clockify 400 could contain that phrase (its hypothetical: `Tax
  code does not belong to allowed set`) and would then be misrouted away
  from `invalid_request`, taking the wrong recovery hint with it.
- **Evidence for the current rule:** every observed instance of the phrase in
  this repo's live probes is the id-not-found shape with `code: 501` —
  `Expense doesn't belong to Workspace`, `Invoice doesn't belong to
  Workspace` (both `expenses/invoices id-not-found probes, 2026-05-24`), and
  `{"message":"Webhook doesn't belong to Workspace","code":501}`
  (`webhooks.logs.method-is-post-not-get`, 2026-08-04/05), and
  `{"message":"Time entry doesn't belong to Workspace","code":501}` for both a
  deleted-entry id and the plainly non-id string `ZZ-CANARY-SECRET-abc123`
  (2026-08-08). No probe has ever returned the phrase in a non-id validation
  body.
- **Evidence against — searched for directly on 2026-08-08, not found.** The
  entry above said the hypothesis was unprobed. It is not any more. Twenty-four
  deliberately invalid live requests were sent to the sacrificial workspace
  across two sweeps, aimed at exactly the shape the review imagined: enum and
  set membership (`exportType`, summary/weekly `group`, `webhookEvent`,
  custom-field `type`, user `status`, `memberships`, `sort-column`), type
  coercion (`archived=NOTABOOL`), required-field omission, and a bad currency
  code. **None produced the phrase.** Clockify uses a disjoint vocabulary for
  set-membership validation:
  `You entered invalid value for field: [X]. This field can('t) be empty …`,
  `Invalid group name`, and
  `Method parameter 'X': Failed to convert value of type …`.
  Every occurrence of the phrase, in this sweep and in all prior probes, was
  the id-not-found family with `code: 501`.
- **The proposed remediation was also partly wrong, and probing found it.** The
  old text said to require `code: 501` **or an id-shaped subject** before
  reclassifying. An id shape is not a valid condition: a plainly non-id subject
  reproduces the same message. `POST /time-entries` with
  `projectId: "NOT-AN-ID"` returns
  `{"message":"Project doesn't belong to Workspace","code":501}`, and
  `tagIds: ["NOT-AN-ID"]` returns the `Tag` equivalent — matching the earlier
  `ZZ-CANARY-SECRET-abc123` result. Adding an id-shape requirement would have
  broken classification that works today.
- **Decision:** leave the classifier unchanged, now on measured grounds rather
  than on the absence of a counter-example. The tightening the review asked for
  has no case to justify it, and the specific tightening it proposed is refuted.
- **What would still change this:** a captured 400 body carrying the phrase for
  a validation failure that is genuinely not about a missing or foreign entity.
  Record it here. Any narrowing must key on `code: 501` alone — never on the
  subject's shape — and must keep the message-only arm, because some Clockify
  errors carry the meaningful text only in `err.message`.
- **Status/resolution:** `closed` — hypothesis probed and refuted, no code
  change. Reopen only with a captured counter-example.

## Live re-probe wave (2026-08-07)

An adversarial audit of this ledger against the corrected spec, the official
spec, and live behaviour re-probed every observable claim on the sacrificial
workspace. Five corrected-spec contracts turned out to be wrong on the wire,
three ledger entries turned out to be stale, and the repo's drift tooling
could not have caught any of them (it compares operation existence and
response codes, never parameters or schemas). The spec fixes landed upstream
in GOCLMCP; the entries below record what was proven.

### `time-off-policies.create.approve-is-optional` — REVERSED 2026-08-07

- **Supersedes:** the `FIXED-IN-CANONICAL-SOURCE 2026-07-12` entry above,
  whose own text conceded "no committed live fixture".
- **Actual behavior:** creating a policy without `approve` returns
  `{"message":"must not be null","code":501}`. Proven under four independent
  assignee shapes — flat `userIds`, the spec-faithful `users` envelope,
  `everyoneIncludingNew: true` with no assignees, and both together. The same
  body plus `approve` returns 201.
- **Why the premise failed:** the 2026-07-12 entry assumed the create
  succeeds without the object because downstream policy-create paths omitted
  it. Those paths were never live-proven, and they are now disproven; the
  official spec had `required: [approve, name]` all along.
- **Live evidence:** POST `/workspaces/{ws}/time-off/policies` ×5, 2026-08-07.
- **Surfaces affected:** `CreateTimeOffPolicyRequest.approve` is required
  again, and `clockify_time_off_policies_create` always sends the object
  (new `requiresApproval` flag, default `false`).
- **Open questions:** none.
- **Status/resolution:** `compensated-in-corrected-spec`. Guarded by
  `TestGeneratedOpenAPITimeOffPolicyCreateRequiresApprove`, which previously
  asserted the opposite and so let the wrong contract ship.

### `deletes.clients-tags.response-body-dropped` — FIXED 2026-08-07

- **Official claim:** `ClientDtoV1` / `TagDtoV1` on the 200.
- **Corrected claim (before):** 200 with no content.
- **Actual behavior:** both DELETEs answer 200 with the full deleted entity.
  `deleteExpense` really is empty-bodied, so the contrast is what makes the
  finding narrow rather than a blanket rule.
- **Live evidence:** create → archive → delete cycles on both entities,
  2026-08-07. The client cycle also re-confirms the archive-before-delete
  rule (`400 "Cannot delete an active client"`).
- **Status/resolution:** `compensated-in-corrected-spec`.

### `invoices.items.order-path-param-typed-string` — FIXED 2026-08-07

- **Actual behavior:** `order` binds to a Java `int`. `abc` returns
  `Failed to convert value of type 'java.lang.String' to required type 'int'`
  and `0` returns `must be greater than or equal to 1`.
- **Root cause (generator, not evidence):** the realOPENAPI source declared
  `$ref: '#/components/parameters/Order'` with `integer/int32, minimum: 1`
  all along. `ensure_path_parameters!` matched a `$ref` parameter on its ref
  *tail* (`Order`) rather than the `name` it declares (`order`), so it looked
  unrelated to the `{order}` placeholder, was pruned, and was backfilled as a
  bare `type: string`. Every `$ref`'d path parameter in every source was lost
  the same way — the fix restored 34 parameter components across the spec.
- **Surfaces affected:** `DeleteInvoiceItemsRequest.order` is a `number`
  (breaking for typed consumers) and `clockify_invoices_items_delete` takes an
  integer.
- **Status/resolution:** `compensated-in-corrected-spec`.

### `shared-reports.bare-get.returns-rendered-report` — FIXED 2026-08-07

- **Official claim:** `TimeEntrySummaryReportDto` (`chart`, `groupOne`,
  `totals`) — also wrong: the wire key is `donutChart`, and `groupTotals` and
  `filters` are missing.
- **Corrected claim (before):** `SharedReport`, the list/create item shape,
  which shares *no* top-level key with the response.
- **Actual behavior:** `GET /shared-reports/{id}` on the reports host returns
  `{totals, donutChart, groupTotals, groupOne, filters}` — the rendered
  report, with the saved configuration nested under `filters` alongside the
  viewer's presentation context. `groupOne` and `donutChart` row shapes follow
  the saved grouping, so the new `SharedReportData` models the observed keys
  and stays open (`additionalProperties: true`).
- **Note on the path:** the bare GET has no workspace segment. The
  workspace-prefixed `GET` returns 405; only PUT and DELETE are bound there.
- **Live evidence:** create → bare GET → delete round trip, 2026-08-07.
- **Status/resolution:** `compensated-in-corrected-spec`.

### `params.dropped-by-source-shadowing` — FIXED 2026-08-07

Live-functional query parameters absent from the corrected spec because a
thinner probe-lab fragment won the source-priority merge over a richer
sibling. All re-probed 2026-08-07:

- `GET /tags`: `strict-name-search` and `excluded-ids` are accepted, and
  `sort-column` accepts `ID` as well as `NAME` — the server names the set
  itself: `must be from the following set: ID, NAME`. The corrected spec had
  narrowed the enum to `[NAME]`, so a spec-faithful client rejected a value
  the API honours.
- `PUT /clients/{id}`: `archive-projects` and `mark-tasks-as-done` are
  accepted alongside an archiving body.
- `GET /workspaces/{ws}/shared-reports`: `sharedReportsFilter` is an enum,
  not free text — `ALL` / `ALL_ADMIN` / `CREATED_BY_ME` (50 rows each) and
  `SHARED_WITH_ME` (1 row) all answer 200, while any other value answers
  **500**. Modelling it as a bare string would invite a server error.
- `GET /shared-reports/{id}`: six further camelCase parameters
  (`dateRangeStart`, `dateRangeEnd`, `sortColumn`, `sortOrder`, `page`,
  `pageSize`) are accepted; `sortColumn` is validated (400 on an unknown
  column).
- `GET /approval-requests`: `types` is accepted but only for
  `TIMESHEET` / `EXPENSE` / `TIMESHEET_AND_EXPENSE`. Anything else — including
  the plausible-looking `TIME_OFF` — fails Spring conversion with 400 code
  3000, so the enum is the whole contract.

- **Status/resolution:** `compensated-in-corrected-spec`.

### `schemas.minor-wire-mismatches` — FIXED 2026-08-07

- `CreateTimeOffRequest` no longer requires `note`: omitting it returns 200.
- `PolicyStatusChangeRequest.status` drops `ALL`. It deserializes — the 3002
  parse error lists it among accepted values — but the handler answers 400
  "Invalid status". It is a list filter, not a policy state, and both specs
  carried it.
- `TimeEntriesTimeEntry` gains `kioskId`, present (null for non-kiosk
  entries) on every create/stop response.
- `Policy.hasExpiration` is annotated request-only rather than removed: it is
  accepted on write but no policy response has ever carried the key (0 of 50
  rows on 2026-08-06, re-checked 2026-08-07). An optional response property
  that never appears is not a lie, but it should not read as a promise.
- **Status/resolution:** `compensated-in-corrected-spec`.

### `reports.weekly.exact-seven-day-window` — DESCRIPTION FIXED 2026-08-07

The behaviour was already ledgered; what was still wrong was the prose. Both
specs described a "maximum interval of one month (31 days)" — the ceiling that
applies to the *other* report families. Live, the weekly report requires
exactly 7 calendar days: the inclusive form (`2026-08-01T00:00:00Z` to
`2026-08-07T23:59:59Z`) and the exclusive form (…to `2026-08-08T00:00:00Z`)
both return 200, while 6, 8, 14 and 31 day ranges all return 400 code 501
"Please select date range of exactly 7 days for weekly report". The GOCLMCP
source description now states the real rule.

### `invoices.money-scale-notes` — CORRECTED 2026-08-07

The generator stamped "Invoice item unitPrice/amount fields are preserved in
raw upstream minor units" on every invoice operation, which loses a factor of
100. Live: a line item with `quantity: 100` and `unitPrice: 100000` has
`amount: 100000`, i.e. `amount = unitPrice * quantity / 100` — `unitPrice` is
minor units ×100 (hundredths of a cent), matching the committed
`fixtures/invoice-item.unitprice.json` golden. A second, previously
undocumented asymmetry is now stamped too: `tax`/`tax2`/`discount` read back
as percent ×100 JSON floats (25% reads as `2500.0`) while PUT expects
`taxPercent`/`tax2Percent`/`discountPercent` as plain percents — echoing the
GET names back on a PUT silently zeroes them.

### Stale ledger claims corrected

1. **`entity.name-reserved-after-delete.cross-repo-2026-06-09` is wrong for
   the post-delete state.** Live, on both clients and tags: a duplicate name
   while the entity is active returns 400, a duplicate while it is archived
   returns 400, and recreating after archive+delete returns **201**. The name
   is reserved only while the entity exists — DELETE releases it. The
   `name_reserved_after_delete` error code keeps its identifier for
   compatibility, but its meaning and recovery text were corrected: the holder
   is an existing entity (often an archived one the default list hides), and
   waiting does not help.
2. **`pagination.last-page-header.live-audit-2026-05-25` undercounts.** The
   entry says 15 endpoints emit `Last-Page`; the generator's
   `LAST_PAGE_HEADER_OPS` carries **18**. The three the 2026-05-25 audit had
   not yet covered — `GET /expenses`, `GET /expenses/categories`,
   `GET /invoices` — were re-probed on 2026-08-07 and all emit
   `last-page: false` on a full page 1. The three non-emitting endpoints
   (`custom-fields`, `holidays`, `projects/{id}/custom-fields`) are unchanged.
3. **The seed list's family-specific `*_totals_summary` report keys have
   never been observed.** Summary, weekly and detailed reports return a plain
   `totals` array; attendance returns a `totals` object. If the Go MCP relies
   on those key names, that is addon-internal normalization, not wire truth.
4. **The `approval-requests.balance-assignment` entry's "still not
   live-promoted" prose is stale.** Five of the seven ingested operations are
   now stamped `live-success` in the corrected spec.
5. **The `rates.put-minor-units-no-get` open question is closed.** The
   project-default rate paths are quarantined in `PHANTOM_PATHS` and absent
   from the corrected spec; the phantom re-confirms live as 404 code 3000.
6. **Minor prose drifts:** `time-off.requests.update-status`'s "fake id → 400"
   is now 403 "Access Denied" (the route-exists conclusion is unchanged);
   `pagination.iter-known-set`'s balance count 966 is a point-in-time value
   (970 on 2026-08-07); `entries.stoptimer`'s "DELETE cleanup → 204" is wrong
   for time entries created with an explicit id (200 with a body); the
   `expenses.list` entry's "Official claim" paragraph describes the pre-fix
   *corrected* snapshot, not the official spec, which always modelled the
   expanded row; the "41 `nullable` uses, all on plain types" claim is
   inaccurate — 7 of them declare no `type` at all, which is why Redocly
   reports 8 errors against the corrected spec.

### `params.official-declares-custom-drops.open-questions` — CLOSED 2026-08-07

The widened `official-openapi-report` (its new DROPPED_OFFICIAL_PARAM section)
surfaced two rows the wave's restorations had not covered: `from-entry` on
`POST /workspaces/{ws}/user/{userId}/time-entries` and `hydrated` on the `PUT`
at the same path. Both were declared by the official snapshot and absent from
the corrected spec, and neither had been probed — so they were recorded as
questions rather than restored on documentation alone.

- **Actual behavior (live, same day):** both are honoured. The POST accepts
  `from-entry` and returns 201; an unknown id answers 404 with an empty body.
  `hydrated=true` on the bulk PUT changes the rows, which gain `project`,
  `task`, `tags`, `user`, `kiosk` and `hourlyRate` alongside the `*Id` fields;
  `hydrated=false` returns the base shape.
- **What was modelled:** both parameters were restored in their winning GOCLMCP
  sources. The PUT's 200 keeps the base `TimeEntriesTimeEntry`, matching how
  the list GET on the same path already models `hydrated`. That is a deliberate
  under-declaration, defensible only because the hydrated row is a strict
  superset: a consumer sees fewer fields, never wrong ones.
- **Status/resolution:** `compensated-in-corrected-spec`. The
  DROPPED_OFFICIAL_PARAM section is now empty.

### Deprecated operations deliberately not ingested (2026-08-07) — SUPERSEDED 2026-09-11

This historical decision was superseded by `official-openapi.deprecated-surface-refresh-2026-09-11`; the current corrected spec includes these documented deprecated operations.

Historically, seven operations existed in the *current* official spec with `deprecated: true` and were absent from the corrected spec and committed official snapshot: the five `templates` operations, `removeMember`
(`DELETE /workspaces/{ws}/users/{userId}`, whose own official description says
"This endpoint is not functional" although the route is bound and answers 400
on a fake id), and `getProjectTotals`
(`GET /workspaces/{ws}/scheduling/assignments/projects/totals`, which is
deprecated yet observably live — 200, paginated, honouring `search`, `start`,
`end` and `page-size`).

At the time, their absence from the corrected spec was the recorded end state.
They were never phantoms; the current contract now includes them as deprecated
operations and preserves that status in the generated surface.

Separately: `pto.api.clockify.me` answers 200 to `GET /user` with the same
credentials, so the "dead host" wording in `docs/service-routing-matrix.json`
is inaccurate. The decision to leave the host out of the routing surface
stands on maintainer instruction; only the justification is wrong.

## Consumer-report probe wave (2026-08-08)

Two sibling repositories consume the published 2.0.0 SDK and independently
recorded live Clockify behavior this ledger did not hold:
`addons-me/restoretime` (blueprint-only, but live-probed) and
`addons-me/ai-assistant-addon` (a working add-on with its own hand-written
client). Every claim below was **re-probed on the sacrificial workspace on
2026-08-08 before being recorded**; the claims that failed to reproduce are in
the maintainer notes rather than here, because an unreproduced claim is
not evidence.

### `errors.body-code.is-numeric-not-string` — CONFIRMED 2026-08-08 (live)

- **Official claim:** the official spec models no error body at all, so it
  makes no claim about the type of `code`.
- **Actual behavior:** Clockify sends `code` as a JSON **number** on every
  route probed — `{"message":"...","code":501}`, never `"501"`. This ledger
  already quoted the numeric form at fourteen sites without ever naming the
  type as the finding.
- **Live evidence:** 2026-08-08 — `POST .../user/{uid}/time-entries` without a
  project → 400 `code: 501`; the four 401 bodies in
  `auth.401-code-taxonomy` below → `code: 1000 / 4003 / 4017`;
  `PATCH /workspaces/{ws}` → 405 `code: 3000`.
- **Surfaces affected:** `getErrorCode` in `wrapper/errors.ts` accepted only
  `typeof code === "string"`, so it returned `undefined` for **every** real
  Clockify error, and `classifyClockifyError().serverCode`, which reads
  through it, was permanently unset. Both arms now normalize a finite number
  to its decimal string; the return type stays `string`.
- **Open questions:** none. No route has been observed sending a quoted code,
  but the accessor accepts one if a future server sends it.
- **Status/resolution:** `compensated-in-sdk`.

### `auth.401-code-taxonomy` — CONFIRMED 2026-08-08 (live)

- **Official claim:** none — the official spec documents no 401 bodies.
- **Actual behavior:** the 401 body distinguishes three different operator
  faults, and the distinction is only in `code`:
  - no auth header, **both** auth headers, or an `Authorization: Bearer`
    header → `{"message":"Multiple or none auth tokens present","code":1000}`
  - `X-Api-Key` present but unknown →
    `{"message":"Api key does not exist","code":4003}`
  - `X-Addon-Token` present but invalid →
    `{"message":"Token is not valid","code":4017}`
  `Bearer` is not a supported scheme; it is counted as *no* token, which is why
  it collapses onto 1000 rather than producing its own code.
- **Live evidence:** five probes against
  `GET /workspaces/{ws}/tags?page-size=1`, 2026-08-08.
- **Surfaces affected:** confirms the exactly-one-auth rule
  `createClockifyClient` already enforces at both the type level and runtime —
  the runtime message it cites is the live 1000 body. Callers can now separate
  "wrong credential" (4003/4017, re-issue) from "no credential"
  (1000, fix the client) because `getErrorCode` reads the numeric code.
- **Open questions:** none.
- **Status/resolution:** `compensated-in-sdk`.

### `workspaces.update.no-write-route` — CONFIRMED 2026-08-08 (live)

- **Official claim:** the official spec exposes no workspace-update operation.
- **Actual behavior:** there is none to expose. Both `PATCH` and `PUT` on
  `/workspaces/{ws}` return 405
  `{"message":"Request method 'X' is not supported","code":3000}`. Workspace
  settings are read-only over the public API; they change through the web UI
  only.
- **Live evidence:** `PATCH` and `PUT /workspaces/{ws}`, 2026-08-08.
- **Surfaces affected:** none — the absence is already correct everywhere.
  Recorded so a future audit does not re-file "missing workspace update" as a
  coverage gap.
- **Open questions:** none.
- **Status/resolution:** `documented`.

### `time-entries.create.custom-field-write-key` — CONFIRMED 2026-08-08 (live)

- **Official claim:** the request schema does not model per-entry custom-field
  values at all.
- **Actual behavior:** the write key and the read key are **different words**,
  and sending the read key fails silently. `customFields:
  [{customFieldId, sourceType: "WORKSPACE", value}]` on create returns 201 and
  the value is stored. The response-shaped key `customFieldValues`, with the
  identical array, also returns **201** — and the value is dropped. No error,
  no warning, no echo: the response lists the field with `value: null`.
- **Live evidence:** two `POST .../user/{uid}/time-entries` calls differing
  only in that key, 2026-08-08. The `customFields` entry came back with
  `"value": "probe-A"`; the `customFieldValues` entry came back with
  `"value": null` for the same field id. Both entries were then deleted.
- **Surfaces affected:** `postWorkspacesWorkspaceIdUserUserIdTimeEntries` and
  `postWorkspacesWorkspaceIdTimeEntries`. Any consumer that round-trips a
  fetched entry back into a create call will silently lose every custom-field
  value, because the fetched shape uses the read key.
- **Open questions:** whether `sourceType` values other than `"WORKSPACE"` are
  accepted was not probed.
- **Status/resolution:** `documented`.

### `time-entries.create.archived-project-accepted` — CONFIRMED 2026-08-08 (live)

- **Official claim:** none.
- **Actual behavior:** on a workspace that requires a project, creating an
  entry with **no** project returns 400
  `{"message":"Time entry couldn't be created. Project is either required
  field or given project is archived. ...","code":501}`. That message names two
  causes, but only the first is real: passing an **archived** project id
  returns **201** and the entry is created against the archived project.
- **Live evidence:** `POST .../user/{uid}/time-entries` with no `projectId`
  (400) and with an archived `projectId` (201), 2026-08-08. Entry deleted.
- **Surfaces affected:** `postWorkspacesWorkspaceIdUserUserIdTimeEntries`. Do
  not write a client-side pre-check that rejects archived projects on the
  strength of this message — the server accepts them.
- **Open questions:** whether the archived clause is true on some other route
  or workspace setting. It is false here.
- **Status/resolution:** `documented`.

## Sibling-project findings, re-probed (2026-08-08)

A parallel project building `addons-me/restoretime` against the published SDK
raised two behaviours this ledger did not hold. Both reproduced here, and one
of them corrects an entry written earlier the same day.

### `projects.get.deleted-returns-400-not-404` — CONFIRMED 2026-08-08 (live)

- **Official claim:** the official spec documents no error bodies, so it makes
  no claim. The reporting project's own blueprint assumed 404 in three places.
- **Actual behavior:** reading a deleted project returns **400** with
  `{"message":"Project doesn't belong to Workspace","code":501}` — never 404.
  A never-existing id returns the byte-identical body, so the wire cannot
  distinguish "deleted" from "never existed" or from "belongs to another
  workspace".
- **Live evidence:** create → archive → delete → GET on the sacrificial
  workspace, 2026-08-08, compared against a GET for
  `aaaaaaaaaaaaaaaaaaaaaaaa`. Both 400/501 with the same message.
- **Surfaces affected:** none — this one already worked. `stableCodeForClockifyError`
  classifies a 400 whose body mentions a resource-not-found phrase as
  `not_found` before the generic `400 -> invalid_request` mapping, so
  `classifyClockifyError(err).code` is `not_found` for both probes. Recorded so
  the next consumer does not write a `statusCode === 404` branch that can never
  fire, which is exactly the bug the reporting project shipped into a blueprint.
- **Open questions:** whether any Clockify route returns a true 404 for a
  missing entity. None has been observed.
- **Status/resolution:** `compensated-in-sdk`.

### `errors.message-embeds-response-body` — FIXED-IN-GENERATOR 2026-08-08 (live)

- **Official claim:** none.
- **Actual behavior:** two facts that are harmless apart and a privacy hazard
  together. First, Clockify echoes submitted values verbatim into error
  messages: `GET .../tasks?is-active=SENSITIVE_INPUT_XYZ` returns
  `{"message":"Method parameter 'is-active': Failed to convert value of type
  'java.lang.String' to required type 'java.lang.Boolean'; Invalid boolean
  value [SENSITIVE_INPUT_XYZ]","code":3000}`. Second, the generated
  `ClockifyApiError.message` embeds the whole response body —
  `"BadRequestError\nStatus code: 400\nBody: {...}"`. So `log(err.message)`
  logs whatever the caller submitted.
- **Live evidence:** the parameter probe above, plus a deleted-project GET read
  back through the published SDK 3.0.0 showing the embedded body, 2026-08-08.
- **Surfaces affected:** any consumer that logged `err.message`.
- **Fix:** the emitter's `buildMessage`
  (`scripts/sdk-codegen/emitter.mjs`) no longer appends the body, so
  `ClockifyApiError.message` is `"<name>\nStatus code: <n>"` and is safe to log.
  Nothing was lost: the full body was already reachable on `err.body`, and the
  new `clockifyErrorDetail` (`clockify-sdk-ts-115/errors`) is the opt-in string
  that combines the message with Clockify's upstream explanation. The CLI's
  error printer and the MCP's error envelope call it deliberately — the reader
  there is the caller that submitted the values — while `classifyClockifyError`
  and `getErrorCode` stay body-free. `stableCodeForClockifyError` and the CLI's
  `printError` both classify on the upstream text, so both read it through that
  helper rather than through `message`; without that the removal would have
  silently demoted every API error to the catch-all code. The internal
  `errorText` gained the nested `body.error.message` arm for the same reason:
  the serialized body used to expose that text to the matchers by accident, and
  `getErrorCode` already reads `body.error.code` from the same envelope. A test
  pins both envelope shapes classifying as `not_found`; it fails without the arm.
- **Deliberately not done:** GOCLMCP's `internal/clockify/errors.go` redacts
  sensitive *keys* in the body. That does not apply here. The leak is Clockify
  echoing caller-submitted *values* into its message text
  (`Invalid boolean value [SENSITIVE_INPUT_XYZ]`), which no key-redactor
  catches. Porting one would be dead weight that looks like a fix.
- **Open questions:** which endpoints echo which fields has not been mapped.
  Treat `clockifyErrorDetail` output, and Clockify's body message generally, as
  potentially containing request data.
- **Status/resolution:** `fixed-in-generator`. Removing the body from
  `message` changes a user-visible string, so it ships as the coordinated 4.0.0.

### `errors.code-3000-is-generic-not-immutability` — CORRECTED 2026-08-08

Supersedes the reading of `code: 3000` in `workspaces.update.no-write-route`
above, which described it as an immutable-resource code on the strength of a
single 405.

`3000` is Clockify's generic request-rejection code and spans unrelated
failures: `PATCH /workspaces/{ws}` returns 405
`{"message":"Request method 'PATCH' is not supported","code":3000}`, and a
malformed query parameter returns **400** with the same code. Do not branch on
`3000` to mean "this resource is read-only"; read the status and the message.
The workspace-update entry's conclusion is unaffected — that route really has
no write verb — only its explanation of the code was too narrow.

## Date-window timezone semantics (2026-08-08)

Driving this repository's TypeScript MCP and the Go MCP in `../GOCLMCP` against
the same sacrificial workspace disagreed on one input, and chasing the
disagreement uncovered a wire behaviour neither implementation had written down:
**a date window is a wall clock, not an instant.** Every claim below reproduced
on the sacrificial workspace on 2026-08-08. Two probe entries were created and
deleted; nothing was retained.

### `time-entries.list.window-evaluated-as-wall-clock-in-account-timezone` — CONFIRMED 2026-08-08 (live)

- **Official claim:** the official spec types `start` and `end` on
  `GET /workspaces/{ws}/user/{uid}/time-entries` as `date-time` and the
  description asks for `yyyy-MM-ddThh:mm:ssZ`. A reader takes that literally:
  a UTC instant.
- **Actual behavior:** the value is parsed to an instant, then **re-read as a
  wall clock in the account's timezone**. The `Z`/offset suffix does not select
  the instant the window covers. On this account (`Europe/Belgrade`, UTC+2 in
  August) the effective window sits two hours earlier than the literal reading.
- **Live evidence:** two probe entries, `A` at `2026-08-07T22:15:00Z` and `C` at
  `2026-08-08T22:30:00Z`, then four windows. `[08-08T00:00Z, 08-09T00:00Z)`
  returned **A and not C** — the exact opposite of the literal reading.
  `[08-08T00:00Z, 08-08T01:00Z)` returned A, which a literal reading places a
  day and a half outside. `[08-07T22:00Z, 08-07T23:00Z)` returned **nothing**,
  though a literal reading contains A. Sending the same instant as
  `2026-08-08T00:00:00+00:00` and as `2026-08-08T02:00:00+02:00` returned the
  same set, so the offset is honoured when parsing and the shift is applied
  afterwards.
- **Surfaces affected:** none require a code change, and one is protected by
  this behaviour rather than harmed by it. `clockify_review_day` /
  `clockify_review_week` build a UTC-midnight window, which the server then
  shifts into the account's own local day — the intended result. A caller who
  builds a **sub-day** window from precise UTC instants ("the last 60 minutes")
  silently gets a window shifted by the account's offset; there is no parameter
  on this host to opt out. The SDK stays wire-transparent: compensating
  client-side would require the account timezone on every call, would break
  under DST, and would un-fix the review tools.
- **Bounds (live, 2026-11-30, account zone `America/Los_Angeles`):** `start` is
  inclusive, `end` is **exclusive**, and both are truncated to whole seconds. An
  entry at wall clock `2019-03-05 23:59:59` was excluded by `end` values
  `2019-03-05T23:59:59Z`, `.001Z` and `.999Z`, included by
  `end=2019-03-06T00:00:00Z`, and included by `start=2019-03-05T23:59:59.001Z`.
  Two adjacent midnight-to-midnight windows returned disjoint sets. Five probe
  entries were created and deleted.
- **Correction to "surfaces affected" (2026-11-30):** two callers did need a code
  change. `clk115 entries list --to <date>` sent that day's `T23:59:59Z`, which
  drops entries starting in its last second. `clockify_fix_entry` defaulted its
  upper bound to the current UTC time, which on an account east of UTC hides the
  entries of the last few hours.
- **Open questions:** whether the shift follows the **user's** timezone or the
  **workspace's** was not separable here — both are `Europe/Belgrade` on this
  workspace.
- **Status/resolution:** `documented`.

### `reports.date-range.evaluated-as-wall-clock-in-request-timezone` — CONFIRMED 2026-08-08 (live)

- **Official claim:** none. This closes the open question recorded under
  `reports.weekly.exact-seven-day-window` above.
- **Actual behavior:** the reports host applies the same wall-clock rule to
  `dateRangeStart`/`dateRangeEnd`, and here the timezone is **selectable per
  request** through the body's `timeZone` field. `timeZone: "UTC"` restores the
  literal reading.
- **Live evidence:** one window, `[2026-08-08T00:00:00Z, 2026-08-08T01:00:00Z)`,
  sent four times to `POST /reports/detailed`. `Europe/Belgrade` returned probe
  entry A (the instant `2026-08-07T22:15Z`); `UTC`, `Pacific/Auckland` and
  `America/Los_Angeles` each returned nothing, matching that same wall clock
  read in each zone. Because a seven-day window stays seven days under any
  uniform shift, the weekly-report length validation recorded above is
  unaffected.
- **Scope of the claim:** only `POST /reports/detailed` was probed. The anchor
  covers the whole report family because they share the same
  `dateRangeStart`/`dateRangeEnd`/`timeZone` request fields on the same host,
  not because each was probed separately.
- **Surfaces affected:** `timeZone` was exposed on `clockify_reports_summary`
  and `clockify_reports_expense` as an undescribed string. It now carries the
  rule and names `"UTC"` as the opt-out.
- **Status/resolution:** `documented`.

### `reports.response.timestamps-rendered-in-request-timezone` — CONFIRMED 2026-08-08 (live)

- **Official claim:** none. The two hosts are documented as returning the same
  entity.
- **Actual behavior:** the two hosts render the same instant differently. The
  core host returns `timeInterval.start` as UTC with a `Z`; the reports host
  returns it as a local offset in the request's `timeZone`. The calendar date
  can differ.
- **Live evidence:** the single instant `2026-08-07T22:15:00Z` came back from
  `POST /reports/detailed` as `2026-08-07T22:15:00Z` under `timeZone: "UTC"`, as
  `2026-08-07T15:15:00-07:00` under `America/Los_Angeles`, and as
  **`2026-08-08T10:15:00+12:00`** under `Pacific/Auckland` — a different day.
- **Surfaces affected:** none in this repository; no code takes the date from a
  reports-host timestamp by string slicing. Recorded because the trap is
  invisible: a consumer that groups by `start.slice(0, 10)` gets correct days
  from the core host and wrong ones from the reports host, with no error.
- **Status/resolution:** `documented`.

### `mcp.review.impossible-date-rolled-forward-silently` — FIXED 2026-08-08

- **Reported by:** the Go MCP, which rejected `date: "2026-02-30"` with
  `expected RFC3339 or YYYY-MM-DD date` while this repository's MCP returned
  `ok: true` with zero entries.
- **Actual behavior:** worse than the empty result suggested. `wrapper/dates.ts`
  already refuses impossible days — `isRealDay` exists precisely because
  `new Date` rolls `2026-02-30` forward to March 2 instead of failing — and
  `resolveRelativeDay` correctly returned `undefined`. `dateRange` in
  `mcp/src/tools/workflows/resolve.ts` then wrote `?? rawInput`, reinstating the
  value that had just been rejected. Its downstream `Number.isNaN` guard can
  only catch input that does not parse at all, so the **rolled** half passed
  through: `2026-02-30` silently reviewed **2026-03-02**, `2026-04-31` reviewed
  **2026-05-01**, and `2026-02-29` (2026 is not a leap year) reviewed
  **2026-03-01**. A day with real entries would have been reported under the
  requested, non-existent date.
- **Why the gate was green:** the one existing test used `week_start: "garbage"`
  — the unparseable half, which the `Number.isNaN` guard does catch. The
  parseable-but-impossible half had no test, so a live guard and a dead one
  looked identical.
- **Fix:** `dateRange` now treats `resolveRelativeDay` as the sole authority and
  raises the field-named `invalid_request` error whenever it declines a value.
  Three impossible dates and three still-valid inputs are now asserted in
  `mcp/tests/server.test.ts`; all three new cases fail against the old code.
- **Status/resolution:** `fixed-in-mcp`.

## Client write semantics (2026-08-08)

`addons-me/ai-assistant-addon` records, from its own live probes, that "Client
CREATE silently drops `ccEmails`/`currencyId` — only name+email stick". Re-probed
here on the sacrificial workspace on 2026-08-08. The core claim reproduced, the
"only name+email" part did not, and chasing it found two further problems this
repository owns. Two probe clients were created, archived and deleted.

Re-probed a second time on 2026-08-08 before the fix was written, and all three
findings reproduced unchanged. The client write schemas were then corrected in
GOCLMCP (`feb79cf`) and the correction flows through this repo's snapshot: the
create body carries only `name`/`email`/`address`/`note`, the update body adds
`archived`/`currencyId`/`ccEmails`, and the inert `currencyCode` is gone from
both. That last removal is a breaking change to the SDK's typed surface and
ships as the coordinated 4.0.0. One probe client was created, archived and
deleted; `Leftovers: 0`.

### `clients.create.cc-emails-and-currency-id-dropped` — FIXED-IN-CANONICAL-SOURCE 2026-08-08 (live)

- **Official claim:** none — neither field appears in the client request schema.
- **Actual behavior:** `POST /workspaces/{ws}/clients` with `ccEmails` and
  `currencyId` returns 201 and ignores both: `ccEmails` comes back `null` and
  `currencyId` falls back to the workspace default currency. `PUT` on the same
  client accepts both and they persist. The reporting repository's "only
  name+email stick" is too strong — `note` sticks on create as well.
- **Live evidence:** create with `ccEmails: [cc1, cc2]`, `currencyId` = the
  workspace's GBP id and `note`, then GET; then PUT with the same body, then GET.
  Create: `ccEmails: null`, currency USD (the workspace default), `note` kept.
  PUT: both fields present and correct on the follow-up GET.
- **Surfaces affected:** none directly — no surface ever offered either field on
  create. Recorded because it is the premise of the two entries below.
- **Fix:** the corrected spec now says so. `ClientCreate` declares only
  `name`/`email`/`address`/`note`; `currencyId` and `ccEmails` moved to
  `ClientUpdate`, each carrying the verb asymmetry in its description. A caller
  can no longer write a create body that Clockify will silently ignore.
- **Status/resolution:** `fixed-in-canonical-source`.

### `clients.write.currency-code-is-inert` — FIXED-IN-CANONICAL-SOURCE 2026-08-08 (live)

- **Official claim:** `ClientCreateBody` and `UpdateClientsRequestBody` both
  declare `currencyCode?: Currency`. The published SDK's typed surface therefore
  promises that a client's currency can be written by code.
- **Actual behavior:** Clockify ignores `currencyCode` on **both** verbs, with no
  error. The only field that sets a client's currency is `currencyId`, which no
  request type declares, and it works only on `PUT`.
- **Live evidence:** `POST` with `currencyCode: "GBP"` and no `currencyId`
  created a client with the workspace default USD. `PUT` with
  `currencyCode: "RSD"` on a client already set to GBP left it at GBP. Both
  returned success. The same client's currency had been set to GBP moments
  earlier by a `PUT` carrying `currencyId`, so the route itself works.
- **Surfaces affected:** the SDK's typed request surface, which is where the
  false promise lived. Neither `clockify_clients_create`/`_update` nor the CLI
  ever exposed `currencyCode` as a caller argument, so no agent or operator was
  misled through them; four internal call sites re-sent the value they had read
  back, which was inert.
- **Fix:** `currencyCode` is gone from `ClientCreate`/`ClientUpdate`, and
  `currencyId` takes its place on the update body only. The four re-send sites
  (`mcp/src/tools/clients.ts`, `mcp/src/tools/workflows/{demo,resolve}.ts`,
  `cli/src/commands/clients.ts`) dropped it; none needs a replacement, because
  the currency is the one client field Clockify keeps under omission. It stays
  on the response schemas, which do return it. Removing a declared request field
  breaks the SDK's typed surface, so it ships as the coordinated 4.0.0.
- **Status/resolution:** `fixed-in-canonical-source`.

### `clients.update.cc-emails-cleared-by-replacing-put` — FIXED-IN-CANONICAL-SOURCE 2026-08-08 (live)

- **Official claim:** none.
- **Actual behavior:** a client update is a replacing `PUT`, and `ccEmails` is
  not sticky under omission the way the currency is — omitting it clears it.
  Because no client request type declared the field, `clientUpdateBody` could
  not re-send it, so **every** `clockify_clients_update` call destroyed the
  client's CC email list as a side effect of changing something else.
- **Live evidence:** a client seeded with `ccEmails: [cc1@example.com,
  cc2@example.com]`, then `clockify_clients_update` changing only `note`. The
  receipt returned `ok: true` with `changed.updated`, and the follow-up GET
  showed `ccEmails: null`. The currency, set in the same seeding PUT, survived —
  so this is specific to `ccEmails`, not a general wipe.
- **Surfaces affected:** `clockify_clients_update` and the CLI's client update,
  which share the shape. This is the same PUT-replace data-loss class as the
  `fix_entry` finding of 2026-06-29 and
  `project.update.omitted-field-semantics-unconfirmed` above; the client is a
  hole in the compensation those established.
- **Fix:** `ClientUpdate` now declares `ccEmails`, so the field is preserved at
  the root rather than reported after the fact. Every builder that reconstructs
  a client replacement body carries it across: `clientUpdateBody`
  (`mcp/src/tools/clients.ts`), `reconstructClientBody`
  (`cli/src/commands/clients.ts`), and the `clientArchiveReplacementBody`
  example that documents the pattern. The `cc_emails_cleared` warning that made
  the loss visible in 3.x is gone with the hole it described — it was a stopgap,
  and a warning for a loss that no longer happens is worse than none.
- **Field constraint, measured 2026-08-08:** `ccEmails` accepts at most **three**
  addresses. Three are accepted; four return 400 with
  `{"message":"Number of additional emails must be less than 3","code":501}`.
  The message is off by one — the limit is "at most 3", not "less than 3" — so
  write `maxItems: 3` from this probe rather than from the message.
  Re-measured on 2026-08-08 before the fix: three accepted, a fourth rejected
  with the same message. `maxItems: 3` is stamped on the update schema.
- **Root cause, for the record:** `clockify-api-probe-lab/openapi.yaml` declared
  a thin `ClientCreate` that the paths referenced, so the richer
  `ClientCreateRequest`/`ClientUpdateRequest` in
  `openapi-fragments/clients-b.yaml` were unreachable and pruned — the
  first-writer-wins schema-name race. The fragments were wrong too: they put
  `currencyId`/`ccEmails` on **create**, where both are ignored. Following the
  precedent of GOCLMCP `9a9db33`, the thin schemas were enriched in place rather
  than deleted, and the fragment was corrected so the evidence stops
  contradicting the truth.
- **Status/resolution:** `fixed-in-canonical-source`.

### `time-entries.user-scoped.fern-method-names-mispaired` — CONFIRMED 2026-08-09 (spec read)

- **Official claim:** the corrected spec assigns SDK method names through
  `x-fern-sdk-method-name`, and every generated client method takes its name
  from that extension.
- **Actual behavior:** two verbs on
  `/workspaces/{workspaceId}/user/{userId}/time-entries` carry a method name
  that names a different operation than their own summary:

  | Verb | `x-fern-sdk-method-name` | `summary` |
  |---|---|---|
  | `PUT` | `startTimer` | Bulk edit time entries |
  | `PATCH` | `updateForUser` | Stop running timer |

  So `timeEntries.startTimer()` bulk-edits, and `timeEntries.updateForUser()`
  stops a running timer. Neither method does what its name says.
- **Surfaces affected:** `putWorkspacesWorkspaceIdUserUserIdTimeEntries` and
  `patchWorkspacesWorkspaceIdUserUserIdTimeEntries`. Both names are public SDK
  surface, so correcting them is a breaking change and is deliberately **not**
  bundled with the request-shape fix below.
- **Related, and fixed 2026-08-09:** the `PUT` takes an array request body
  (`BulkEditTimeEntryRequest[]`). The generator emitted a flattened request arm
  for it that declared no `body` at all, so a type-legal call sent nothing. The
  emitter now emits the envelope arm alone whenever the body contributes no
  named fields. See `scripts/sdk-codegen/emitter.mjs`.
- **Open questions:** whether the mis-pairing originates in the upstream Fern
  extensions or in a GOCLMCP override was not traced. A rename must start in
  `../GOCLMCP/`.
- **Status/resolution:** `documented`.

### `list.archived-default-returns-both` — CONFIRMED 2026-08-09 (live)

- **Official claim:** none in the spec. Two comments in this repository asserted
  the opposite of the truth: `wrapper/resolve.ts` said "the wire defaults to
  active-only", and the `name_reserved_after_delete` error entry said a name
  holder was "something the list call hides by default".
- **Actual behavior:** omitting `archived` returns archived **and** active rows.
  Only `archived=false` restricts the result to active rows.

  | Request | Rows | Archived rows | Probe project present |
  |---|---|---|---|
  | `GET /projects?page-size=200` | 200 | 176 | yes |
  | `GET /projects?page-size=200&archived=true` | 200 | 200 | yes |
  | `GET /projects?page-size=200&archived=false` | 27 | 0 | no |

  `GET /clients` returned 12 archived rows and `GET /tags` returned 1, both with
  no `archived` parameter, so the behaviour is not specific to projects.
- **Live evidence:** 2026-08-09 on the sacrificial workspace. One project was
  created, archived, listed the three ways above, then deleted.
- **Surfaces affected:** none behaviourally. The CLI sends `archived` only when
  `--archived` is passed, so `projects|clients|tags list` already returns both
  and the flag help ("default lists both archived and active") was already
  correct. Only the two comments were wrong, and both are corrected.
- **Open questions:** none.
- **Status/resolution:** `documented`.

### `projects.update.rate-omission-preserves-rates` — DOCUMENTED 2026-08-09 (live)

- **Question:** the replace-`PUT` shape has produced four omission defects here
  (`fix_entry`, client `ccEmails`, holidays, time-off policies). Does
  `PUT /workspaces/{workspaceId}/projects/{projectId}` (`updateProject`) clear
  `hourlyRate` / `costRate` when the body omits them?
- **Actual behavior:** **omission preserves both rates.** This is the same
  keep-under-omission family as the client currency, not the clearing family.
- **Live evidence:** 2026-08-09 on the sacrificial workspace, project
  `AUDIT-F1-RATE`:
  1. `POST /projects {"name":"AUDIT-F1-RATE"}` → created, `hourlyRate.amount: 0`,
     `costRate: null`.
  2. `PUT` carrying `hourlyRate: {amount: 12345}` and `costRate: {amount: 6789}`
     → `200`, both set (read-back confirmed).
  3. `PUT {"name":"AUDIT-F1-RATE"}` omitting both rates → `200`; response AND
     read-back still show `hourlyRate.amount: 12345`, `costRate.amount: 6789`.
  4. Archived, deleted (`200`), re-`GET` → `400`; the `AUDIT-` residue sweeps
     over active and archived projects returned `[]`.
  Note: `PUT .../projects/{id}/hourly-rate` and `.../cost-rate` both answer
  `404` code `3000` on this workspace — the project-level rate routes here are
  the replace-`PUT`'s own `hourlyRate`/`costRate` fields.
- **Surfaces affected:** none. A null result recorded so the omission question
  is never re-probed: project rate omission is safe.
- **Open questions:** none. (Clearing a rate back to NULL remains impossible by
  API — see `rates.clear-to-null-unreachable` context in the 2026-08 findings.)
- **Status/resolution:** `documented`.

### `tags.update.replace-resets-archived` — COMPENSATED-IN-SURFACES 2026-08-09 (live)

- **Official claim:** `PUT /workspaces/{workspaceId}/tags/{tagId}`
  (`putWorkspacesWorkspaceIdTagsTagId`) is the tag update route; the request
  body declares `name` and optional `archived`.
- **Actual behavior:** the `PUT` is a **full replace**: omitting `archived`
  resets it to `false`. Renaming an archived tag with a name-only body silently
  un-archives it.
- **Live evidence:** 2026-08-09 on the sacrificial workspace, tag
  `AUDIT-F2-TAG`:
  1. `POST /tags {"name":"AUDIT-F2-TAG"}` → `archived: false`.
  2. `PUT {"name":"AUDIT-F2-TAG","archived":true}` → `200`, `archived: true`.
  3. `PUT {"name":"AUDIT-F2-TAG-RENAMED"}` (no `archived`) → `200`,
     **`archived: false`** — the rename un-archived the tag. Read-back
     confirmed.
  4. Deleted (`200`), re-`GET` → `400`; `AUDIT-` tag residue sweep returned
     `[]`.
- **Surfaces affected:** `clk115 tags update <id> --name X` and
  `clockify_tags_update {name}` both built name-only bodies, so both silently
  un-archived archived tags. Both now read the tag first and reconstruct the
  full replace body (`name` + `archived`), pinned by
  `cli/tests/crud.test.ts` and `mcp/tests/tags.test.ts`.
- **Open questions:** none.
- **Status/resolution:** `compensated-in-surfaces`.

### `users.list.settings-always-present-null-when-unset` — DOCUMENTED 2026-08-11 (live)

- **Question:** `UserDtoV1.settings` (`wrapper/src/api/types/UserDtoV1.ts:22`,
  generated) is typed `settings?: UserSettingsDtoV1` — an optional key. Does
  the live `GET /workspaces/{workspaceId}/users` (`findWorkspaceUsers`) ever
  actually omit the key, or does it always send `settings`, using `null` for
  an unset value?
- **Actual behavior:** the `settings` key is **always present** in every
  member's record. For a user without settings populated yet, the value is
  explicit `null`, never an absent key.
- **Live evidence:** 2026-08-11 on the sacrificial workspace,
  `GET /workspaces/65b382b606de527a7ee2b60e/users` (7 members). Every record
  had `"settings" in user === true`; 6 of 7 carried a populated settings
  object, 1 (a not-fully-onboarded member, `name: null`) carried
  `settings: null`. None omitted the key.
- **Surfaces affected:** the generated type's `settings?:` optionality does
  not match the wire (`key present, value nullable` vs `key optional`). This
  is a spec/generator-shape question, not a wrapper hand-written behavior —
  `wrapper/src/api/types/UserDtoV1.ts` is generated output
  (`output/ts-sdk/**`, hard stop on hand-edits here); the correction, if
  made, starts in `../GOCLMCP/`'s schema (mark `settings` `nullable: true`
  and required, not optional) and flows through this repo's generator/sync
  gates. No SDK/CLI/MCP code compensates for this today, so there is nothing
  to license in `docs/surface-divergence-licenses.json` — this entry is the
  evidence a future upstream schema fix would close.
- **Open questions:** none for the wire behavior. Whether to actually change
  the spec's optionality is a `../GOCLMCP/` maintainer call, out of this
  repo's scope.
- **Status/resolution:** `documented`.

### `time-entries.list-for-user.start-instant-filters-correctly` — DOCUMENTED 2026-08-11 (live, negative result)

- **Question:** `ListForUserTimeEntriesRequest.start` (undocumented in the
  spec — no `description` on the parameter) is an instant filter on
  `GET /workspaces/{workspaceId}/user/{userId}/time-entries`
  (`getWorkspacesWorkspaceIdUserUserIdTimeEntries`). Does it actually exclude
  entries starting before the given instant, or is it silently ignored like
  the already-documented expense date filters
  (`expense-date-filter-contract` in `docs/risk-register.md`)?
- **Actual behavior:** **it filters correctly.** Passing `start` excludes
  every entry whose `timeInterval.start` is before the given instant.
- **Live evidence:** 2026-08-11 on the sacrificial workspace, user
  `<userId>`. Unfiltered page: 50 entries, `start` range
  `2026-07-31T14:34:00Z`..`2027-08-01T10:00:00Z`. Filtered with
  `start=2026-08-07T13:00:00Z` (no `end`): 25 entries returned (down from 50
  on the unfiltered page), **zero** of which started before the filter
  instant.
- **Surfaces affected:** none — no divergence to compensate for. Recorded so
  this parameter is not mistaken for another broken filter and re-probed.
- **Open questions:** none.
- **Status/resolution:** `documented`.

### `approvals.list.userid-and-date-params-ignored` — DOCUMENTED 2026-08-11 (live)

- **Question:** `GET /workspaces/{workspaceId}/approval-requests`
  (`getApprovalRequests`) exposes only `status` / `sort-column` / `types` /
  `sort-order` / `page` / `page-size` in the corrected spec
  (`ListApprovalsRequest`, no `userId`/date params). If a caller sends
  `userId` / `start` / `end` anyway (raw fetch, or a future typed param),
  does the server filter on them, or ignore them like the expense date
  filters?
- **Actual behavior:** **ignored.** A request carrying a `userId` that
  matches no request's owner, plus a `start`/`end` window with zero overlap
  with any request's `dateRange`, still returned the one real request
  unfiltered.
- **Live evidence:** 2026-08-11 on the sacrificial workspace. Baseline
  (no filters): 1 approval request, owner `<userId>`,
  `dateRange` `2026-07-31T22:00:00Z`..`2026-08-15T21:59:59Z`. Same call with
  `userId=000000000000000000000000` (no such owner) and
  `start=2099-01-01T00:00:00Z`/`end=2099-01-02T00:00:00Z` (no overlap with
  the real request's range): HTTP 200, still 1 result, the same request.
  **Single-sample caveat:** only one approval request exists on this
  workspace, so this cannot rule out a coincidental match on some other
  implicit criterion as rigorously as a multi-record test would — but a
  73-year date-window miss makes coincidence implausible.
- **Surfaces affected:** none today — the SDK's typed `ListApprovalsRequest`
  does not expose these params at all, so no caller can currently rely on
  them. Recorded so a future PR that adds `userId`/date params to this
  request type does so knowing the server side does not filter on them yet.
- **Open questions:** re-verify with 2+ approval requests with different
  owners/date ranges if this workspace ever accumulates more, to close the
  single-sample gap.
- **Status/resolution:** `documented`.

### `expenses.download-receipt.bytes-available-on-supported-runtimes` — DOCUMENTED 2026-08-11 (live, negative result)

- **Question:** `BinaryResponse.bytes` (`wrapper/src/core/fetcher/`
  `BinaryResponse.ts:10,22`) is optional and feature-detected
  (`"bytes" in response`), because WHATWG `Response.bytes()` is a newer
  addition some runtimes may lack. Against a real live
  `GET /workspaces/{workspaceId}/expenses/{expenseId}/files/{fileId}`
  (`downloadExpenseReceipt`) response, does `.bytes()` actually work, or is
  it sometimes absent even on a supported runtime?
- **Actual behavior:** present and correct on the tested runtime. No
  divergence reproduced.
- **Live evidence:** 2026-08-11 on the sacrificial workspace, Node v26,
  downloading an existing receipt (`expenseId: 6a125f52b7d6cf8aba5ec286`,
  a 68-byte PNG fixture). `"bytes" in response` was `true`; `response.bytes()`
  returned a `Uint8Array` of the expected length; the bytes decoded to a
  valid PNG (magic bytes `89 50 4E 47 0D 0A 1A 0A`, correct `IHDR`/`IEND`
  chunks).
- **Surfaces affected:** none — the existing feature-detection
  (`BinaryResponse.ts:22`) is confirmed correct defensive coding for
  runtimes below this repo's Node >=22.13 floor, not evidence of an active
  bug on any currently-supported runtime. No warning needed.
- **Open questions:** whether `.bytes()` is present on the exact Node 22.13
  floor (this probe ran on Node 26) is unverified — out of scope to test
  without provisioning that exact version.
- **Status/resolution:** `documented`.


### `official-openapi.deprecated-surface-refresh-2026-09-11` — INGESTED 2026-09-11

The live official OpenAPI refresh on 2026-09-11 added seven operations that the 2026-08-07 decision below intentionally excluded: `getProjectTotals`, `getTemplates`, `createMany`, `getTemplate`, `update`, `delete_1`, and `removeMember`. They are all marked deprecated in the live contract; `removeMember` is explicitly documented as non-functional. The corrected snapshot now carries the exact documented wire shapes and exposes them through deprecated SDK resource groups so the generated SDK is complete with the upstream contract. Their `x-clockify-live-status: documented` stamps make clear that ingestion proves documentation coverage, not successful production behavior.

### `official-openapi.snapshot-refresh-2026-11-11` — DOCUMENTED 2026-11-11

- **Official claim:** Refreshed `spec/official/clockify.official.openapi.yaml` from the current upstream `openapi.json` (175 operations, matching all 175 operations in `spec/corrected/clockify.corrected.openapi.yaml` with `newOfficial=0`, `customBetter=0`). Two upstream documentation additions were surfaced:
  1. `info.description` now documents workspace plan-tiered `X-Api-Key` rate limits (`FREE`: 30 req/hour; `TRIAL`, `BASIC`, `STANDARD`, `PRO`: 20 req/sec; `ENTERPRISE`: 50 req/sec) alongside the existing `X-Addon-Token` limit (50 req/sec per addon per workspace).
  2. Nineteen shared time-entry, time-off, approval, shared-report, and report operations declare an optional `timeViewMode` query parameter in the official spec that has not yet been imported through the upstream `GOCLMCP` generator into `spec/corrected/clockify.corrected.openapi.yaml`.
- **Surfaces affected:** `spec/official/clockify.official.openapi.yaml` and generated drift surfaces (`docs/spec-diff-official.md`) now surface the 19 `DROPPED_OFFICIAL_PARAM` (`timeViewMode`) rows explicitly; SDK adaptive rate limiting (`wrapper/rate-limit.ts`) incorporates the official plan-tier schedule; `spec/corrected/**` remains read-only until `timeViewMode` is live-probed and ingested upstream in `GOCLMCP`.
- **Status:** `documented`

### `time-view-mode.query-param.enforced-live-2026-11-28` — COMPENSATED 2026-11-29 (local overlay; opened 2026-11-28, live)

Follows up `official-openapi.snapshot-refresh-2026-11-11`, which deferred
ingestion of `timeViewMode` until the parameter was live-probed.

- **Official claim:** the October 2026 official OpenAPI
  (`../official/clockify.official.openapi.yaml`) declares an optional query
  parameter `timeViewMode` (enum `TIME_SENSITIVE_VIEW` | `AGGREGATED_TIME_VIEW`,
  default `TIME_SENSITIVE_VIEW`) on 19 operations:
  - user time entries — `GET`/`POST`/`PUT /workspaces/{workspaceId}/user/{userId}/time-entries`
    and `POST .../time-entries/{id}/duplicate`;
  - reports — `POST /workspaces/{workspaceId}/reports/{summary,detailed,weekly,attendance}`;
  - `GET /shared-reports/{sharedReportId}`;
  - six approval-request submit/resubmit routes under `/workspaces/{workspaceId}/approval-requests`;
  - four time-off request routes under `/workspaces/{workspaceId}/time-off/policies/{policyId}/...`.

  The corrected snapshot (`../corrected/clockify.corrected.openapi.yaml`)
  omits it on all 19; `docs/spec-diff-official.md` lists each as a
  `DROPPED_OFFICIAL_PARAM` row.
- **Actual behavior:** the server validates and enforces the parameter; it is
  not decorative.
  - `GET .../user/{userId}/time-entries?timeViewMode=TIME_SENSITIVE_VIEW` → HTTP 200.
  - `GET .../user/{userId}/time-entries?timeViewMode=AGGREGATED_TIME_VIEW` → HTTP 400
    `{"message":"Action cannot be performed because Original time view is disabled on workspace.","code":501}`.
  - `GET .../user/{userId}/time-entries?timeViewMode=INVALID_BOGUS_MODE` → HTTP 400
    validation error listing `[TIME_SENSITIVE_VIEW, AGGREGATED_TIME_VIEW]`.
  - `POST .../reports/summary?timeViewMode=AGGREGATED_TIME_VIEW` → HTTP 400 code 501;
    an invalid value → HTTP 400 listing `[TIME_SENSITIVE_VIEW, AGGREGATED_TIME_VIEW]`.
- **Live evidence:** read-only wire probes on 2026-11-28 against the
  authorized TRIAL sandbox workspace pinned by `docs/live-sandbox-fingerprint.json`.
  Only the time-entries list and summary-report routes were probed; the other
  17 operations are inferred from the shared official declaration, not probed.
- **Surfaces affected:** the generated SDK, CLI, and MCP expose no typed
  `timeViewMode`, so default behavior (`TIME_SENSITIVE_VIEW`) is what every
  typed call gets. Callers who need the parameter can pass it today through
  `ClockifyApiClient.fetch()` (see `wrapper/README.md`) or
  `clk115 api GET <path> --query timeViewMode=TIME_SENSITIVE_VIEW`.
  Code 501 on `AGGREGATED_TIME_VIEW` depends on a workspace setting, so it is
  not a stable client error to special-case.
- **Open questions:**
  - Restore `timeViewMode` on all 19 operations in the canonical OpenAPI through
    upstream `apet97/go-clockify` (GOCLMCP), then re-sync
    `spec/corrected/**` from the source lock. Editing the downstream snapshot
    alone would break `spec-sync-drift`.
  - What `AGGREGATED_TIME_VIEW` returns on a workspace with Original time view
    enabled is unproven.
  - Whether the approval-request and time-off routes enforce identically is unprobed.
- **Resolution (2026-11-29):** the corrected snapshot now declares `timeViewMode` on all 19
  operations through the shared `#/components/parameters/TimeViewMode` (a local overlay pinned by
  `spec/corrected/local-spec-provenance.json`; see `relay-live-audit.schema-fixes-2026-11-15`). The
  2026-11-15 live audit exercised the parameter on the approval-request and time-off routes too.
  `docs/spec-diff-official.md` now reports 0 `DROPPED_OFFICIAL_PARAM` rows. The upstream GOCLMCP
  restore is still pending.
- **Status:** `compensated-in-corrected-spec`

### `official-openapi.snapshot-refresh-2026-11-16` — DOCUMENTED 2026-11-29

- **Official claim:** `spec/official/clockify.official.openapi.yaml` was refreshed from
  `https://docs.clockify.me/openapi.json` (fetched 2026-11-29: HTTP 200,
  `Last-Modified: Mon, 16 Nov 2026 13:18:01 GMT`, weak ETag dated `2026-11-16T13:18:01.291Z`,
  1,321,046 bytes). It is converted with the same `yaml` serializer settings that reproduce the
  previous snapshot byte-for-byte (`lineWidth: 120`). Against the previous snapshot the upstream
  change is 11 structural edits:
  1. new `CostRateDtoV1` schema (same shape as `RateDtoV1`: integer `amount`, string `currency`);
  2. `costRate` repointed `RateDtoV1` → `CostRateDtoV1` on `MembershipDtoV1`, `ProjectDtoImplV1`,
     `ProjectDtoV1`, `TaskDtoV1`, and `TimeEntryWithRatesDtoV1`;
  3. `hourlyRate` repointed `RateDtoV1` → `HourlyRateDtoV1` (already present) on `ProjectDtoImplV1`,
     `ProjectDtoV1`, `TaskDtoV1`, and `TimeEntryWithRatesDtoV1`;
  4. `RateDtoV1.description` reworded ("Represents a cost rate object.").
  No operation, parameter, or example changed; the operation count stays 175.
- **Surfaces affected:** the corrected snapshot gains `CostRateDtoV1`; `MembershipDtoV1.costRate`
  and `Project.costRate` reference it and `Project.hourlyRate` references `HourlyRateDtoV1`. The
  corrected `Task` and `TimeEntry` models keep their own rate schemas (`TasksRateDtoV1`,
  `OpenapiRateDto`), which already have the same shape. `RateDtoV1` stays, because
  `MembershipDtoV1.hourlyRate` still references it upstream. Every rate schema is structurally
  identical, so generated TypeScript types stay assignment-compatible.
- **Status:** `compensated-in-corrected-spec`

### `relay-live-audit.schema-fixes-2026-11-15` — COMPENSATED 2026-11-29 (local overlay)

- **Official claim:** the official contract (above) as audited by an independent live harness on
  2026-11-15. It sent 16,847 HTTP requests to an authorized sacrificial TRIAL workspace: all 175
  operations × 5 roles (`OWNER`, `ADMIN`, `PM`, `TM`, `REGULAR`), before and after 51 web-app and
  48 API workspace-settings mutations. It reported 34 schema fixes, 63 "default corrections",
  13 phantom `required` fields, 5 nullable annotations, and 366 constraint notes. The raw audit
  (21 MB, with account and entity identifiers) stays outside this repository. Only the
  conclusions below are recorded, with identifiers redacted.
- **Applied to `spec/corrected/clockify.corrected.openapi.yaml`** (local overlay; see
  `spec/corrected/local-spec-provenance.json`):
  - `timeViewMode` query parameter on all 19 operations that declare it upstream (shared
    `#/components/parameters/TimeViewMode`, enum `TIME_SENSITIVE_VIEW` | `AGGREGATED_TIME_VIEW`).
    This resolves `time-view-mode.query-param.enforced-live-2026-11-28`.
  - `start` is no longer required on `CreateTimeEntryRequest` or `TimeEntryCreate`. Live, sending
    `{}` to either time-entry create route returns 201 and starts a running timer at server time.
    `start: ""` returns 400, so the property now has `minLength: 1`.
  - Phantom `required` fields removed (live omission accepted):
    `UpdateHolidayRequest.occursAnnually`, `UpdateWorkspaceBillableRateRequest.currency`,
    `UpdateBalanceAssignmentV1Request.balanceChange`, `UpdateBalanceRequest.value`,
    `ExpenseUpdateRequest.changeFields`, `LabelsCustomizationRequest.totalAmountDue`, and
    `UpdateInvoiceRequest.discountPercent` / `taxPercent` / `tax2Percent`. An invoice PUT
    replaces the stored invoice, so the three percentage fields say to resend the current value.
  - Live-returned response fields added as optional properties: `Project` (`client`,
    `currency`, `customFields`, `expenses`, `favorite`, `tasks`; hydrated reads), `TimeEntry` and
    `TimeEntryWithRatesDtoV1` (`kiosk`, `project`, `tags`, `task`, `user`; `hydrated=true`),
    `SummaryReportResponse` (`customFields`, `filters`, `timeentries`), `SharedReportData`
    (`customFields`, `timeentries`), `AttendanceReportResponse` (`groupOne`, `totals`),
    `ExpenseDetailedReportDtoV1` (`customFields`, `exportFields`, `reportName`), and
    `TemplateDto` (`entries`, `projectsAndTasks`, `weekStart`). Hydrated sub-objects are loose
    (`additionalProperties: true`) because their shapes were observed, not schema-validated.
  - `UpdateTimeOffPolicyRequest.toilSyncMethod` enum `ADD_NEW_USERS` | `IGNORE_NEW_USERS` |
    `REMOVE_USERS`. A live 400 lists exactly this set.
  - `WebhookLogsRequest.sortByNewest` accepts `null`.
  - 63 empty parameter descriptions were filled from the official text.
- **Already present in the corrected snapshot (no change):** `name` required on client, tag, and
  user-group creates; `status` required on time-off status changes; `invoiceStatus` required on
  invoice status changes; `timeEntryIds` as plain strings on the invoiced-status bulk update;
  `visibleZeroFields` as an array; `LimitedUserRequest.workingDays` as an array of weekdays;
  `CreateTimeOffPolicyRequest.timeUnit` as `DAYS` | `HOURS`; audit-log 200 as a bare array; the
  entity-change `type` enum, with no `${changetracker…}` placeholders; invoice-settings
  `tax`/`tax2`/`defaultImport*ItemTypeId`/`totalAmount`; project `clientId`/`clientName`/
  `estimateReset`; detailed-report `timeentries`. There is no `FeaturePlan` cycle, and the
  Java-enum wrapper schemas are already string enums.
- **Kept non-breaking on purpose (documented, not tightened):**
  - The tag PUT body's `name` is required live, but the generated request type keeps it
    optional. Its description now says to always send it.
  - Entity-change `page`/`limit` are integers live, but stay typed as strings. Retyping them
    would break callers that already pass strings. Their descriptions now give the integer
    semantics.
- **Rejected, with reason:**
  - The audit says approval-request submission requires `type`, but the same audit recorded 201
    for all five roles without it. The corrected spec's live-success stamp agrees, so the body is
    unchanged.
  - The audit converts `EntityCreationPermission` to a string enum. The corrected snapshot models
    the live `{value, creators}` object, so converting it would be both wrong and breaking.
  - Of the 63 "default corrections", almost all are echoes, not server defaults: real entity
    identifiers, probe entity names, sample notes, and per-project colours. `billable` defaults
    depend on workspace settings. The corrected snapshot already omits the official snapshot's
    bogus `""`/`null` defaults on these fields, and the SDK generator ignores `default`, so none
    are imported.
  - Four of the five nullable annotations target `interval`/`occurrences`, which the corrected
    recurring-assignment model replaces with the live `repeat`/`weeks`.
- **Server quirks recorded for callers (redacted):**
  - **Force timer.** With `timeTrackingMode=STOPWATCH_ONLY`, writes that set `end` or edit
    `start` return 403 code 4030 for every role: create with `end`, duplicate, and update. The
    message reads "Manual time tracking disabled on '<workspace>' workspace. Creating time entry
    with 'end' value is not allowed". Starting a timer (no `end`) and stopping it still succeed.
  - **Locked periods.** Writes into a locked period return 403 code 1003 "Can't edit locked time
    entry." for PM, TM, and REGULAR. Expenses return code 1006 "Can't edit locked expense." or
    "Can't set expense to locked date.". OWNER and ADMIN bypass the lock.
  - **Delete prerequisites.** DELETE returns 400 until the entity is deactivated:
    "Cannot delete an active project|task|client", "Policy must be archived in order to be
    deleted", "Category must be archived to be deleted."
  - **Settings-gated 400s (code 501).** "Action cannot be performed because Original time view is
    disabled on workspace." (`timeViewMode=AGGREGATED_TIME_VIEW`). "You don't have permission to
    create break time entry since break feature is not enabled." (`type=BREAK` with breaks
    disabled; only the self create route enforces it). Required project, task, tags, or
    description each produce a distinct "Time entry couldn't be created…" message.
  - **Report windows.** Weekly reports need exactly seven days. Attendance needs whole weeks when
    the overtime period is WEEKLY.
  - **Role gates.**
    - `adminOnlyPages` containing `PROJECT`, `TEAM`, or `REPORTS` returns 403 to non-admins on
      the user list and user-group reads, and to REGULAR on the attendance report.
    - Timesheet and expense approval decisions each need a role in their own `approvalRoles`
      setting.
    - `whoCanCreateProjectsAndClients=EVERYONE` makes a creator the project manager of their own
      project. Client updates and deletes stay admin-only.
    - Recurring-assignment writes stay OWNER/ADMIN (or the managing PM) even when the scheduling
      setting allows anyone.
- **Surfaces affected:** generated SDK request/response types (additive or widening only).
  CLI `--time-view-mode` on `entries list`, `reports summary|detailed|weekly|attendance`, and
  `shared-reports view`; MCP `timeViewMode` on `clockify_entries_list`, the four time report
  tools, and `clockify_shared_reports_view`; SDK error classification gains
  `manual_time_tracking_disabled` and `entry_locked`, `active_resource_delete_blocked` now also
  covers time-off policies and expense categories, and the settings-gated 400s (Original time
  view, Breaks) report `feature_unavailable`.
- **Open questions:** the overlay still needs to go upstream to `apet97/go-clockify`
  (`docs/openapi/clockify-openapi.yaml`), followed by a source-lock refresh.
  `docs/openapi-source-lock.json` still names the pre-overlay upstream bytes on purpose;
  `make spec-sync-drift` accepts the overlay only while the provenance hashes match.
- **Status:** `compensated-in-corrected-spec`
