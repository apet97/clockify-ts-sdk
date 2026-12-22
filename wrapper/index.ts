export * from "./src/index.js";
export {
    BadRequestError,
    ForbiddenError,
    MethodNotAllowedError,
    NotFoundError,
    UnauthorizedError,
} from "./src/api/errors/index.js";
export {
    AddonTokenRestrictionError,
    ClockifyAbortError,
    ClockifyConnectionError,
    CLOCKIFY_ERROR_CODES,
    classifyClockifyError,
    classifyWriteOutcome,
    clockifyErrorDetail,
    ConflictError,
    errorCodeEntry,
    errorCodeForMessage,
    errorCodeForStatus,
    getErrorCode,
    getStableErrorCode,
    InternalServerError,
    isAbortError,
    isClockifyApiError,
    isConflictError,
    isConnectionError,
    isInternalServerError,
    isRateLimitError,
    isServiceUnavailableError,
    mapAddonTokenRestriction,
    PartialOperationError,
    promoteApiError,
    RateLimitError,
    recoveryForCode,
    retryableForCode,
    ServiceUnavailableError,
    type ClockifyErrorClassification,
    type ClockifyErrorCode,
    type ClockifyErrorCodeEntry,
    type PartialOperation,
    type WriteOutcomeClassification,
} from "./errors.js";
export {
    createClockifyClient,
    type ClockifyClient,
    type ClockifyClientEnhancements,
    type CreateClockifyClientOptions,
} from "./create-client.js";
export { Workspace, wrapResource } from "./scoped-client.js";
export { checkRole, roleSettings, type MeasuredRole, type RoleCheck } from "./role-guard.js";
export {
    decideWrite, RoleDeniedError, writeGuard,
    type WorkspaceWriteFacts, type WriteFacts, type WriteGuardOptions, type WritePolicy, type WriteRequest, type WriteVerdict,
} from "./write-guard.js";
export {
    PlanUnavailableError, SettingsConflictError, checkPlan, checkSetting, checkSettings, featureAvailable, featureFlags,
    normalizePlan, planEntity, planFeatureFlags, planGuard, settingUsesFeature, settingsForPlan, unavailableAnswer, workspacePlanFacts,
    type PlanGuard, type PlanNeed, type RequiredFieldFacts, type SettingsConflictReason, type TimerWarning, type UnavailableAnswer,
    type WorkspacePlanFacts,
} from "./plan-guard.js";
export {
    composedFetch,
    defaultUserAgent,
    generateRequestId,
    getRequestIdFromError,
    REQUEST_ID_HEADER,
    USER_AGENT_HEADER,
    type ComposedFetchHooks,
    type ComposedFetchOptions,
    type ErrorContext,
    type RequestContext,
    type ResponseContext,
    type RetryContext,
    type RetryPolicy,
} from "./composed-fetch.js";
export {
    iterAll,
    iterPages,
    KNOWN_PAGINATED_METHODS,
    type IterOptions,
    type KnownPaginatedMethod,
    type PageEnvelope,
    type PaginatedRequest,
} from "./iter.js";
export {
    listExpensesFiltered,
    type ExpenseListFetcher,
    type ExpenseListOptions,
    type ExpenseListResult,
} from "./expense-list.js";
export {
    paginatedList,
    PaginatedList,
    type PaginatedListToArrayOptions,
    type PaginatedListCollectOptions,
    type PaginatedListCollectResult,
} from "./paginated-list.js";
export {
    withResponse,
    type ResponseAwarePromise,
    type WithResponseResult,
} from "./with-response.js";
export {
    CLOCKIFY_LEGACY_SIGNATURE_HEADER,
    CLOCKIFY_SIGNATURE_HEADER,
    CLOCKIFY_WEBHOOK_EVENT_HEADER,
    constructEvent,
    createTestDelivery,
    createWebhookReceiver,
    getClockifySignatureToken,
    getClockifyWebhookEvent,
    undeliveredWebhookEvents,
    verifyClockifyWebhook,
    WebhookSignatureMismatchError,
    type ConstructEventInput,
    type TestDeliveryInput,
    type UndeliveredStatus,
    type UndeliveredWebhookEvent,
    type UndeliveredWebhookEventsOptions,
    type VerifyClockifyWebhookInput,
    type WebhookDelivery,
    type WebhookHandlers,
    type WebhookHeadersInput,
    type WebhookNodeRequest,
    type WebhookNodeResponse,
    type WebhookReceipt,
    type WebhookReceiver,
    type WebhookReceiverOptions,
    type WebhookToken,
} from "./webhooks.js";
export {
    CLOCKIFY_WEBHOOK_EVENT_NAMES,
    type ClockifyWebhookEvent,
    type WebhookEventName,
    type WebhookEventOf,
} from "./webhook-events.js";
export { otelHooks, type OtelHooksOptions, type OtelLikeSpan } from "./otel-hooks.js";
export { clockifyHealth, type HealthCheckResult } from "./health.js";
export {
    clockifyDiagnostics,
    type ClockifyDiagnosticCheck,
    type ClockifyDiagnosticsInput,
    type ClockifyDiagnosticsReadiness,
    type ClockifyDiagnosticsResult,
    type ClockifyDiagnosticsSource,
    type ClockifyDiagnosticsStatus,
} from "./diagnostics.js";
export {
    createRequestPacer,
    getRateLimit,
    getRateLimitFromError,
    type RateLimitSnapshot,
    type RequestPacer,
    type RequestPacerOptions,
    type RequestPacerStats,
    type RequestPacerWait,
} from "./rate-limit.js";
export {
    requestOptions,
    withHeaders,
    withIdempotencyKey,
    withRequestTimeout,
    type ClockifyHeaderValue,
    type ClockifyRequestHeaders,
    type ClockifyRequestOptions,
} from "./request-options.js";
export {
    toOperationErrorReceipt,
    toOperationReceipt,
    type ClockifyOperationErrorReceipt,
    type ClockifyOperationReceipt,
    type ClockifyOperationResult,
    type OperationReceiptOptions,
} from "./operation-receipt.js";
export {
    CLOCKIFY_AMOUNT_UNITS,
    INVOICE_ITEM_UNIT_PRICE_WIRE_SCALE,
    expenseAmountToWire,
    invoiceItemFromWire,
    invoiceItemToWire,
    invoiceItemUnitPriceFromWire,
    invoiceItemUnitPriceToWire,
    toMajor,
    toMinor,
    type AmountUnit,
    type InvoiceItemAmounts,
} from "./money.js";
export {
    INVOICE_EDITABLE_FIELDS,
    INVOICE_PERCENT_FIELD_MAP,
    invoiceUpdateBodyFromExisting,
} from "./invoice-body.js";
export {
    REPORT_PERIODS,
    isExactWeeklyRange,
    parseWeeklyDateTime,
    resolveInstant,
    resolvePeriod,
    resolveRelativeDay,
    type ReportPeriod,
    type WeeklyDateTime,
} from "./dates.js";
export {
    looksLikeClockifyId,
    matchByName,
    resolveEntityRef,
    resolveGroupRefs,
    resolveProjectTaskRefs,
    resolveTagRefs,
    resolveUserFilter,
    resolveUserRef,
    resolveUserRefs,
    suggestOptions,
    type ArchivedFilter,
    type ClarifyOption,
    type ClarifyResult,
    type NameMatch,
    type ResolveEntityResult,
} from "./resolve.js";

export {
    archiveThenDeleteClient,
    archiveThenDeleteProject,
    ensureClient,
    ensureProject,
    ensureTag,
    type ArchiveThenDeleteAdapter,
    type ArchiveThenDeleteArchiveInput,
    type ArchiveThenDeleteEntityOptions,
    type ArchiveThenDeleteResult,
    type ArchiveThenDeleteTarget,
    type EnsureResult,
    type FindOrCreateOptions,
    type NamedRecord,
} from "./ensure.js";

export {
    attendanceEntries,
    attendanceTimes,
    detailedAmount,
    detailedEntries,
    detailedFields,
    detailedFilter,
    detailedRowId,
    detailedTags,
    expenseReportAmount,
    HIDE_AMOUNT,
    reportTotals,
    runTimeReport,
    summaryFilter,
    summaryGroups,
    weeklyFilter,
    type DetailedAmount,
    type DetailedField,
    type DetailedFilter,
    type DetailedReportResponse,
    type SummaryFilter,
    type SummaryReportResponse,
    type TimeReportRun,
    type WeeklyFilter,
    type WeeklyReportResponse,
} from "./reports.js";

export {
    mapBounded,
    mapBoundedStream,
    type BulkFailure,
    type BulkOutcome,
    type BulkResult,
    type MapBoundedOptions,
    type MapBoundedStreamOptions,
} from "./bulk.js";

export {
    leftBehindNote,
    runComposition,
    type CompositionOutcome,
    type CompositionStatus,
    type CompositionStep,
    type StepResult,
} from "./compose.js";

export type { ClockifyApi as ClockifyRequestTypes } from "./requests.js";
export type { Action, Capability, CapabilityContext, CapabilityEntity, CapabilityMatch, CapabilityPlan, CapabilitySnapshot, WorkspaceRole } from "./capabilities.js";
export type { WorkspaceAccess, WorkspaceCaller } from "./workspace-access.js";
export type { EnsureIntentReceipt, IntentCandidate, IntentLookup, IntentRef, NamedIntents, ResolvedIntentRef, ResolvedWork, WorkIntents, WorkLogInput, WorkReceipt, WorkStartInput, WorkStopInput, WorkStopReceipt, WorkspaceContext } from "./intents.js";
export type { ApplyOptions, ApplyResult, ChangeDiff, JournalRecord, PlanCounts, PlanJournal, PlanProgress, PlannedChange, WorkspaceChange, WorkspacePlan } from "./plan.js";
export type { SyncKind, SyncKey, SyncRecord, SyncSnapshot, SyncBatch, SyncStorage, SyncOptions, SyncResult, ReconciliationOptions, ReconciliationSchedule, SyncWebhookOptions, SyncReceiver, WorkspaceSync } from "./sync.js";
export type { SyncPostgresPool } from "./sync-postgres.js";
export type { ChangeCursor, RecordChange, ChangeSnapshot, ChangeCheckpoint, ChangePage, ChangeStorage, SQLiteChangeStore, ChangeFeedOptions, ChangeWebhookOptions, ChangeFeed } from "./changes.js";
export type { ReportDateRange, ReportFilters, ReportMeasure, ReportKind, ReportTimeTotals, ReportResult, DetailedPage, ReportQuery, CurrencyAmounts, ReportAmountBreakdown, ReportAmountType, UnknownReportAmount, ReportPageOptions, ReportDifference, ReportReconciliation, ReportWarning } from "./report-query.js";
export type { EntityKind, EntityId, IdInput, WorkspaceId, ProjectId, UserId, ClientId, TagId, TaskId, TimeEntryId, CustomFieldId, AddonId, AssignmentId, BalanceAssignmentId, CategoryId, ExpenseId, FileId, HolidayId, InvoiceId, PolicyId, RequestId, WebhookId, CurrencyId, MinorUnits, MajorUnits, ReportedMinorUnits, DurationSeconds } from "./domain.js";
