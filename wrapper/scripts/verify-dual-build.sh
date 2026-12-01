#!/usr/bin/env bash
# Smoke test: verify the built dist/ exposes the public surface
# in both ESM and CJS module systems. Run after `npm run build`;
# used as a CI gate to catch any divergence between the two outputs.

set -euo pipefail

HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
WRAPPER_ROOT=$(cd -- "$HERE/.." && pwd)
cd "$WRAPPER_ROOT"

if [[ ! -d "dist/esm" || ! -d "dist/cjs" ]]; then
  echo "ERROR: dist/esm or dist/cjs missing. Run 'npm run build' first." >&2
  exit 1
fi

SURFACE="ClockifyApiClient,createClockifyClient,composedFetch,iterAll,iterPages,listExpensesFiltered,paginate,paginatedList,PaginatedList,verifyClockifyWebhook,constructEvent,createWebhookReceiver,createTestDelivery,undeliveredWebhookEvents,getClockifyWebhookEvent,WebhookSignatureMismatchError,CLOCKIFY_WEBHOOK_EVENT_NAMES,ClockifyApiError,ClockifyApiTimeoutError,getRequestIdFromError,BadRequestError,UnauthorizedError,ForbiddenError,NotFoundError,MethodNotAllowedError,withResponse,RateLimitError,ConflictError,InternalServerError,ServiceUnavailableError,AddonTokenRestrictionError,promoteApiError,classifyClockifyError,classifyWriteOutcome,clockifyErrorDetail,getStableErrorCode,isClockifyApiError,isRateLimitError,isConflictError,isInternalServerError,isServiceUnavailableError,mapAddonTokenRestriction,CLOCKIFY_ERROR_CODES,errorCodeEntry,errorCodeForMessage,errorCodeForStatus,recoveryForCode,retryableForCode,warnOnce,Workspace,wrapResource,otelHooks,clockifyHealth,clockifyDiagnostics,getRateLimit,getRateLimitFromError,requestOptions,withHeaders,withIdempotencyKey,withRequestTimeout,toOperationReceipt,toOperationErrorReceipt,toMinor,toMajor,expenseAmountToWire,invoiceItemUnitPriceToWire,invoiceItemUnitPriceFromWire,CLOCKIFY_AMOUNT_UNITS,invoiceUpdateBodyFromExisting,INVOICE_EDITABLE_FIELDS,INVOICE_PERCENT_FIELD_MAP,resolveRelativeDay,resolveInstant,resolvePeriod,REPORT_PERIODS,parseWeeklyDateTime,isExactWeeklyRange,looksLikeClockifyId,matchByName,suggestOptions,resolveEntityRef,resolveProjectTaskRefs,resolveUserRef,resolveUserRefs,resolveGroupRefs,resolveTagRefs,resolveUserFilter,ensureTag,ensureProject,ensureClient,archiveThenDeleteProject,archiveThenDeleteClient,summaryFilter,detailedFilter,weeklyFilter,detailedEntries,summaryGroups,reportTotals,mapBounded,runComposition,leftBehindNote"
EXPECTED_ROOT_SURFACE_COUNT=101

# Generated-core names the root barrel ALSO re-exports transitively through
# `export * from "./src/index.js"` (index.ts), on top of the curated names above.
# They are NOT part of the curated public API (docs/sdk-public-api.json rootSymbols):
# mostly SDK plumbing (RUNTIME, Supplier, request, bodyFromRequest, mergeHeaders, ...)
# plus a few generated types consumers do use (ClockifyApi, ClockifyApiEnvironment,
# HttpResponsePromise, the abort/connection error helpers). They are PINNED here so the
# exact-surface assertion below fails on any NEW accidental leak or silent removal
# (semver fragility). Narrowing the barrel to drop the pure-plumbing entries is a
# deliberate public-API decision tracked in wrapper/CHANGELOG.md; until then the root
# surface is frozen + gated rather than implicit + unchecked.
GENERATED_CORE="CLOCKIFY_SIGNATURE_HEADER,CLOCKIFY_LEGACY_SIGNATURE_HEADER,CLOCKIFY_WEBHOOK_EVENT_HEADER,ClockifyAbortError,ClockifyApi,ClockifyApiEnvironment,ClockifyConnectionError,Headers,HttpResponsePromise,INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE,KNOWN_PAGINATED_METHODS,NoOpAuthProvider,REQUEST_ID_HEADER,RUNTIME,Supplier,USER_AGENT_HEADER,abortRawResponse,bodyFromRequest,defaultUserAgent,generateRequestId,getBinaryResponse,getClockifySignatureToken,getErrorCode,isAbortError,isAuthProvider,isConnectionError,logging,makePassthroughRequest,mergeHeaders,mergeOnlyDefinedHeaders,pickDefined,request,resolveHeaders,toRawResponse,unknownRawResponse,url"

echo "==> ESM import smoke"
SURFACE="$SURFACE" GENERATED_CORE="$GENERATED_CORE" EXPECTED_ROOT_SURFACE_COUNT="$EXPECTED_ROOT_SURFACE_COUNT" node --input-type=module -e "
import('./dist/esm/index.js').then(m => {
  const surface = process.env.SURFACE.split(',');
  const generatedCore = process.env.GENERATED_CORE.split(',');
  const expectedCount = Number(process.env.EXPECTED_ROOT_SURFACE_COUNT);
  if (surface.length !== expectedCount) {
    console.error('ESM curated surface count drift:', surface.length, 'expected', expectedCount);
    process.exit(1);
  }
  const missing = surface.filter(name => typeof m[name] !== 'function' && typeof m[name] !== 'object');
  if (missing.length) {
    console.error('ESM missing curated exports:', missing);
    process.exit(1);
  }
  const expected = new Set([...surface, ...generatedCore]);
  const actual = Object.keys(m).filter(name => name !== 'default');
  const extra = actual.filter(name => !expected.has(name));
  const removed = [...expected].filter(name => !actual.includes(name));
  if (extra.length || removed.length) {
    if (extra.length) console.error('ESM root surface drift — names NOT in the pinned surface (curate or pin):', extra);
    if (removed.length) console.error('ESM root surface drift — pinned names missing from the barrel:', removed);
    process.exit(1);
  }
  console.log('OK: ESM exposes', surface.length, 'curated +', generatedCore.length, 'generated-core =', actual.length, 'root names (exact)');
});
"

echo "==> CJS require smoke"
SURFACE="$SURFACE" GENERATED_CORE="$GENERATED_CORE" EXPECTED_ROOT_SURFACE_COUNT="$EXPECTED_ROOT_SURFACE_COUNT" node -e "
const m = require('./dist/cjs/index.js');
const surface = process.env.SURFACE.split(',');
const generatedCore = process.env.GENERATED_CORE.split(',');
const expectedCount = Number(process.env.EXPECTED_ROOT_SURFACE_COUNT);
if (surface.length !== expectedCount) {
  console.error('CJS curated surface count drift:', surface.length, 'expected', expectedCount);
  process.exit(1);
}
const missing = surface.filter(name => typeof m[name] !== 'function' && typeof m[name] !== 'object');
if (missing.length) {
  console.error('CJS missing curated exports:', missing);
  process.exit(1);
}
const expected = new Set([...surface, ...generatedCore]);
const actual = Object.keys(m).filter(name => name !== 'default');
const extra = actual.filter(name => !expected.has(name));
const removed = [...expected].filter(name => !actual.includes(name));
if (extra.length || removed.length) {
  if (extra.length) console.error('CJS root surface drift — names NOT in the pinned surface (curate or pin):', extra);
  if (removed.length) console.error('CJS root surface drift — pinned names missing from the barrel:', removed);
  process.exit(1);
}
console.log('OK: CJS exposes', surface.length, 'curated +', generatedCore.length, 'generated-core =', actual.length, 'root names (exact)');
"

echo "==> CJS subpath smoke"
SUBPATH_COUNT=$(grep -cE "require\('\\./dist/cjs/" "$0")
export SUBPATH_COUNT
node -e "
const cf = require('./dist/cjs/composed-fetch.js');
const cc = require('./dist/cjs/create-client.js');
const it = require('./dist/cjs/iter.js');
const ex = require('./dist/cjs/expense-list.js');
const wh = require('./dist/cjs/webhooks.js');
const pg = require('./dist/cjs/pagination.js');
const wr = require('./dist/cjs/with-response.js');
const er = require('./dist/cjs/errors.js');
const dp = require('./dist/cjs/deprecation.js');
if (typeof cf.composedFetch !== 'function') { console.error('CJS subpath composed-fetch broken'); process.exit(1); }
if (typeof cc.createClockifyClient !== 'function' || typeof cc.resolveServiceBaseUrl !== 'function') { console.error('CJS subpath create-client broken'); process.exit(1); }
if (typeof it.RepeatedPageError !== 'function') { console.error('CJS subpath iter.RepeatedPageError missing'); process.exit(1); }
if (typeof it.iterAll !== 'function') { console.error('CJS subpath iter broken'); process.exit(1); }
if (typeof ex.listExpensesFiltered !== 'function') { console.error('CJS subpath expense-list broken'); process.exit(1); }
if (typeof wh.verifyClockifyWebhook !== 'function') { console.error('CJS subpath webhooks broken'); process.exit(1); }
const named = (subpath, exported, names) => {
  const missing = names.split(' ').filter(name => typeof exported[name] !== 'function' && typeof exported[name]?.apply !== 'function');
  if (missing.length) { console.error('CJS subpath', subpath, 'missing:', missing); process.exit(1); }
};
named('updates', require('./dist/cjs/updates.js'), 'UnsafeUpdateError clientUpdate taskUpdate tagUpdate projectUpdate timeEntryUpdate customFieldUpdate expenseCategoryUpdate timeOffPolicyUpdate holidayUpdate webhookUpdate invoiceUpdate webhookTriggerSource expenseChangeFields');
named('lookup', require('./dist/cjs/lookup.js'), 'findHoliday findCustomField findUserGroup findExpenseCategory findTimeOffRequest listGroupMembers expenseCategoriesOf webhooksOf');
named('timer', require('./dist/cjs/timer.js'), 'findRunningEntry runningEntryOf stopRunningEntry');
named('requests', require('./dist/cjs/requests.js'), 'defined typedApprovalRequest');
named('operations', require('./dist/cjs/operations.js'), 'OperationInputError operations findOperation searchOperations operationInputProblems callOperation');
if (require('./dist/cjs/operations.js').operations().size !== 175) { console.error('CJS subpath operations: expected 175 operations'); process.exit(1); }
if (typeof wh.createWebhookReceiver !== 'function') { console.error('CJS subpath webhooks.createWebhookReceiver broken'); process.exit(1); }
if (typeof pg.paginate !== 'function') { console.error('CJS subpath pagination broken'); process.exit(1); }
const pl = require('./dist/cjs/paginated-list.js');
if (typeof pl.paginatedList !== 'function') { console.error('CJS subpath paginated-list.paginatedList broken'); process.exit(1); }
if (typeof pl.PaginatedList !== 'function') { console.error('CJS subpath paginated-list.PaginatedList broken'); process.exit(1); }
if (typeof wr.withResponse !== 'function') { console.error('CJS subpath with-response broken'); process.exit(1); }
if (typeof er.ClockifyResponseDecodeError !== 'function') { console.error('CJS subpath errors.ClockifyResponseDecodeError missing'); process.exit(1); }
if (typeof er.RateLimitError !== 'function') { console.error('CJS subpath errors broken'); process.exit(1); }
if (typeof er.promoteApiError !== 'function') { console.error('CJS subpath errors.promoteApiError broken'); process.exit(1); }
if (typeof er.classifyClockifyError !== 'function') { console.error('CJS subpath errors.classifyClockifyError missing'); process.exit(1); }
if (typeof er.classifyWriteOutcome !== 'function') { console.error('CJS subpath errors.classifyWriteOutcome missing'); process.exit(1); }
if (typeof er.getStableErrorCode !== 'function') { console.error('CJS subpath errors.getStableErrorCode missing'); process.exit(1); }
if (!Array.isArray(er.CLOCKIFY_ERROR_CODES)) { console.error('CJS subpath errors.CLOCKIFY_ERROR_CODES missing'); process.exit(1); }
if (typeof er.errorCodeForStatus !== 'function') { console.error('CJS subpath errors.errorCodeForStatus missing'); process.exit(1); }
if (typeof dp.warnOnce !== 'function') { console.error('CJS subpath deprecation.warnOnce broken'); process.exit(1); }
const we = require('./dist/cjs/webhook-events.js');
if (!Array.isArray(we.CLOCKIFY_WEBHOOK_EVENT_NAMES)) { console.error('CJS subpath webhook-events.CLOCKIFY_WEBHOOK_EVENT_NAMES missing'); process.exit(1); }
if (we.CLOCKIFY_WEBHOOK_EVENT_NAMES.length !== 51) { console.error('CJS subpath webhook-events: expected 51 events, got', we.CLOCKIFY_WEBHOOK_EVENT_NAMES.length); process.exit(1); }
const sc = require('./dist/cjs/scoped-client.js');
if (typeof sc.Workspace !== 'function') { console.error('CJS subpath scoped-client.Workspace broken'); process.exit(1); }
if (typeof sc.wrapResource !== 'function') { console.error('CJS subpath scoped-client.wrapResource broken'); process.exit(1); }
const dates = require('./dist/cjs/dates.js');
if (typeof dates.parseWeeklyDateTime !== 'function') { console.error('CJS subpath dates.parseWeeklyDateTime broken'); process.exit(1); }
if (typeof dates.isExactWeeklyRange !== 'function') { console.error('CJS subpath dates.isExactWeeklyRange broken'); process.exit(1); }
const oh = require('./dist/cjs/otel-hooks.js');
if (typeof oh.otelHooks !== 'function') { console.error('CJS subpath otel-hooks.otelHooks broken'); process.exit(1); }
const hh = require('./dist/cjs/health.js');
if (typeof hh.clockifyHealth !== 'function') { console.error('CJS subpath health.clockifyHealth broken'); process.exit(1); }
const dg = require('./dist/cjs/diagnostics.js');
if (typeof dg.clockifyDiagnostics !== 'function') { console.error('CJS subpath diagnostics.clockifyDiagnostics broken'); process.exit(1); }
const rl = require('./dist/cjs/rate-limit.js');
if (typeof rl.getRateLimit !== 'function') { console.error('CJS subpath rate-limit.getRateLimit broken'); process.exit(1); }
if (typeof rl.getRateLimitFromError !== 'function') { console.error('CJS subpath rate-limit.getRateLimitFromError broken'); process.exit(1); }
const ro = require('./dist/cjs/request-options.js');
if (typeof ro.requestOptions !== 'function') { console.error('CJS subpath request-options.requestOptions broken'); process.exit(1); }
if (typeof ro.withHeaders !== 'function') { console.error('CJS subpath request-options.withHeaders broken'); process.exit(1); }
if (typeof ro.withIdempotencyKey !== 'function') { console.error('CJS subpath request-options.withIdempotencyKey broken'); process.exit(1); }
if (typeof ro.withRequestTimeout !== 'function') { console.error('CJS subpath request-options.withRequestTimeout broken'); process.exit(1); }
const or = require('./dist/cjs/operation-receipt.js');
if (typeof or.toOperationReceipt !== 'function') { console.error('CJS subpath operation-receipt.toOperationReceipt broken'); process.exit(1); }
if (typeof or.toOperationErrorReceipt !== 'function') { console.error('CJS subpath operation-receipt.toOperationErrorReceipt broken'); process.exit(1); }
if (typeof or.entityId !== 'function') { console.error('CJS subpath operation-receipt.entityId broken'); process.exit(1); }
const mn = require('./dist/cjs/money.js');
if (typeof mn.toMinor !== 'function') { console.error('CJS subpath money.toMinor broken'); process.exit(1); }
if (typeof mn.toMajor !== 'function') { console.error('CJS subpath money.toMajor broken'); process.exit(1); }
if (typeof mn.expenseAmountToWire !== 'function') { console.error('CJS subpath money.expenseAmountToWire broken'); process.exit(1); }
const ib = require('./dist/cjs/invoice-body.js');
if (typeof ib.invoiceUpdateBodyFromExisting !== 'function') { console.error('CJS subpath invoice-body.invoiceUpdateBodyFromExisting broken'); process.exit(1); }
const dt = require('./dist/cjs/dates.js');
if (typeof dt.resolveRelativeDay !== 'function') { console.error('CJS subpath dates.resolveRelativeDay broken'); process.exit(1); }
if (typeof dt.resolvePeriod !== 'function') { console.error('CJS subpath dates.resolvePeriod broken'); process.exit(1); }
const rs = require('./dist/cjs/resolve.js');
if (typeof rs.resolveEntityRef !== 'function') { console.error('CJS subpath resolve.resolveEntityRef broken'); process.exit(1); }
if (typeof rs.matchByName !== 'function') { console.error('CJS subpath resolve.matchByName broken'); process.exit(1); }
const en = require('./dist/cjs/ensure.js');
if (typeof en.ensureTag !== 'function') { console.error('CJS subpath ensure.ensureTag broken'); process.exit(1); }
if ('findOrCreateClient' in en) { console.error('CJS subpath ensure.findOrCreateClient must be removed'); process.exit(1); }
if (typeof en.archiveThenDeleteProject !== 'function') { console.error('CJS subpath ensure.archiveThenDeleteProject broken'); process.exit(1); }
if (typeof en.archiveThenDeleteClient !== 'function') { console.error('CJS subpath ensure.archiveThenDeleteClient broken'); process.exit(1); }
const rq = require('./dist/cjs/requests.js');
if (!Array.isArray(rq.AUDIT_LOG_ACTIONS)) { console.error('CJS subpath requests.AUDIT_LOG_ACTIONS broken'); process.exit(1); }
const rep = require('./dist/cjs/reports.js');
if (typeof rep.summaryFilter !== 'function') { console.error('CJS subpath reports.summaryFilter broken'); process.exit(1); }
if (typeof rep.detailedEntries !== 'function') { console.error('CJS subpath reports.detailedEntries broken'); process.exit(1); }
const bk = require('./dist/cjs/bulk.js');
if (typeof bk.mapBounded !== 'function') { console.error('CJS subpath bulk.mapBounded broken'); process.exit(1); }
const ec = require('./dist/cjs/error-codes.js');
if (typeof ec.recoveryForCode !== 'function') { console.error('CJS subpath error-codes.recoveryForCode broken'); process.exit(1); }
const cmp = require('./dist/cjs/compose.js');
if (typeof cmp.runComposition !== 'function') { console.error('CJS subpath compose.runComposition broken'); process.exit(1); }
if (typeof cmp.leftBehindNote !== 'function') { console.error('CJS subpath compose.leftBehindNote broken'); process.exit(1); }
console.log('OK: All ' + process.env.SUBPATH_COUNT + ' CJS subpaths resolve');
"

for declarations in dist/esm/requests.d.ts dist/cjs/requests.d.ts; do
  grep -Fqx 'export type { ClockifyApi };' "$declarations" || { echo "ERROR: $declarations missing ClockifyApi type export" >&2; exit 1; }
  grep -Fq 'export type ClockifyRequestBody<T extends object> =' "$declarations" || { echo "ERROR: $declarations missing ClockifyRequestBody type export" >&2; exit 1; }
  grep -Fqx 'export { AUDIT_LOG_ACTIONS } from "./src/api/types/AuditLogAction.js";' "$declarations" || { echo "ERROR: $declarations missing AUDIT_LOG_ACTIONS export" >&2; exit 1; }
  grep -Fqx 'export type { AuditLogAction } from "./src/api/types/AuditLogAction.js";' "$declarations" || { echo "ERROR: $declarations missing AuditLogAction type export" >&2; exit 1; }
done

for declarations in dist/esm/ensure.d.ts dist/cjs/ensure.d.ts; do
  grep -Fq 'export interface ArchiveThenDeleteAdapter<TCurrent extends object>' "$declarations" || { echo "ERROR: $declarations missing ArchiveThenDeleteAdapter" >&2; exit 1; }
  if grep -Fq 'ArchiveThenDeleteResource' "$declarations"; then
    echo "ERROR: $declarations still exposes removed ArchiveThenDeleteResource" >&2
    exit 1
  fi
done

echo "==> Dual-build smoke PASSED"
