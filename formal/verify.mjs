#!/usr/bin/env node
import { generatedRequestMatches, syncIssues } from "./sync.mjs";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HELP = `Formal verification runner (TLA+ / TLC).

  node formal/verify.mjs              current-code suite
  node formal/verify.mjs --mutants    broken variants and defence-in-depth controls
  node formal/verify.mjs --deep       larger SDK and SQL bounds
  node formal/verify.mjs --all        default, mutants and deep
  node formal/verify.mjs --only ID    one run, of any suite
  node formal/verify.mjs --list       run IDs
  node formal/verify.mjs --coverage   covered sources, functions and model actions
  node formal/verify.mjs --trace      print the counterexample of every violation

Exit codes, highest priority first:
  3  Java 11+ or the pinned tla2tools.jar is missing (checked first; nothing runs)
  1  unexpected result: a violated property, a finding that no longer reproduces, a mutant
     that was not caught, a parse error, a deadlock or a crash
  4  a sync pin, a covered source or a code anchor has drifted
  2  only documented open findings reproduced
  0  everything passed and no finding is open

TLA2TOOLS_JAR names another jar; a different sha256 is then a warning.`;

const FORMAL = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(FORMAL, "..");
const SYNC_COMMIT = "fd28986ba6ee10bbaaf01697ba9f1a42eab6b73f";
const JAR_VERSION = "v1.7.4";
const JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const DEFAULT_JAR = path.join(homedir(), ".cache", "tla2tools", JAR_VERSION, "tla2tools.jar");

const SDK = "sdk/SdkRequestLifecycle.tla";
const LINKS = "sdk/RequestLinks.tla";
const LINKS_CFG = "sdk/request-links.cfg";
const COMPOSE = "sdk/WorkPackageComposition.tla";
const CONFIRM = "mcp/RemoteConfirmation.tla";
const API_KEY = "mcp/ApiKeyConfirmation.tla";
const VERIFY_KEY = "mcp/KeyVerification.tla";
const VERIFY_CFG = "mcp/key-verification.cfg";
const RECOVERY = "mcp/WriteRecovery.tla";
const RECOVERY_CFG = "mcp/write-recovery.cfg";
const API_KEY_CFG = "mcp/api-key-confirm.cfg";
const DRAIN = "mcp/HttpDrain.tla";
const BATCH = "cli/BatchRun.tla";
const BATCH_CFG = "cli/batch-run.cfg";
const STREAM = "sdk/BoundedStream.tla";
const STREAM_CFG = "sdk/bounded-stream.cfg";
const READ_ONLY_CFG = "mcp/confirm-read-only.cfg";

const FINDINGS = {};

const DEFAULT_RUNS = [
    { id: "key-verification", spec: VERIFY_KEY, cfg: VERIFY_CFG, expect: "pass" },
    { id: "write-recovery", spec: RECOVERY, cfg: RECOVERY_CFG, expect: "pass" },
    { id: "api-key-confirm", spec: API_KEY, cfg: API_KEY_CFG, expect: "pass" },
    { id: "sdk-full", spec: SDK, cfg: "sdk/sdk-full.cfg", expect: "pass" },
    { id: "request-links", spec: LINKS, cfg: LINKS_CFG, expect: "pass" },
    { id: "compose-current", spec: COMPOSE, cfg: "sdk/compose-current.cfg", expect: "pass" },
    { id: "compose-ambiguous", spec: COMPOSE, cfg: "sdk/compose-ambiguous.cfg", expect: "pass" },
    { id: "confirm-race", spec: CONFIRM, cfg: "mcp/confirm-race.cfg", expect: "pass" },
    { id: "confirm-read-only", spec: CONFIRM, cfg: READ_ONLY_CFG, expect: "pass" },
    { id: "confirm-admin", spec: CONFIRM, cfg: "mcp/confirm-admin.cfg", expect: "pass" },
    { id: "confirm-clients", spec: CONFIRM, cfg: "mcp/confirm-clients.cfg", expect: "pass" },
    { id: "drain-current", spec: DRAIN, cfg: "mcp/drain-current.cfg", expect: "pass" },
    { id: "batch-run", spec: BATCH, cfg: BATCH_CFG, expect: "pass" },
    { id: "bounded-stream", spec: STREAM, cfg: STREAM_CFG, expect: "pass" },
];

const MUTANT_RUNS = [
    m("mut-batch-resend-unknown", BATCH, BATCH_CFG, { ResendUnknown: "TRUE" }, "ResentOnlyAfter429", "send a row again after an unknown outcome"),
    m("mut-batch-apply-twice", BATCH, BATCH_CFG, { ResendUnknown: "TRUE" }, "AppliedAtMostOnce", "the same, seen as a duplicate write"),
    m("mut-batch-resend-refused", BATCH, BATCH_CFG, { ResendRefused: "TRUE" }, "ResentOnlyAfter429", "send a row again after any 4xx"),
    m("mut-batch-unbounded-waits", BATCH, BATCH_CFG, { UnboundedWaits: "TRUE" }, "ResentOnlyAfter429", "wait for a rate limit without a limit"),
    m("mut-batch-unknown-goes-on", BATCH, BATCH_CFG, { KeepGoingOnUnknown: "TRUE" }, "StopIsFinal", "--on-error continue passes over an unknown outcome"),
    m("mut-batch-limit-goes-on", BATCH, BATCH_CFG, { KeepGoingOnLimit: "TRUE" }, "StopIsFinal", "--on-error continue passes over a rate limit that outlasted the waits"),
    m("mut-batch-ignore-stop", BATCH, BATCH_CFG, { IgnoreStop: "TRUE" }, "StopIsFinal", "take a row without reading the stop signal"),
    m("mut-batch-wake-ignores-stop", BATCH, BATCH_CFG, { WakeIgnoresStop: "TRUE" }, "StopIsFinal", "send a waiting row after the batch stopped"),
    m("mut-batch-skip-sends", BATCH, BATCH_CFG, { SkipSends: "TRUE" }, "SkippedWasNotSent", "call the operation before the stop check"),
    m("mut-batch-hide-refused", BATCH, BATCH_CFG, { HideRefused: "TRUE" }, "EveryRowReportedOnce", "emit nothing for a rejected row"),
    m("mut-batch-drop-in-flight", BATCH, BATCH_CFG, { DropInFlight: "TRUE" }, "EveryRowReportedOnce", "exit on an interrupt without waiting for the requests in flight"),
    m("mut-batch-send-unchecked", BATCH, BATCH_CFG, { SendBeforeCheck: "TRUE" }, "InvalidBatchSendsNothing", "send rows before every row is checked"),
    m("mut-batch-split-take", BATCH, BATCH_CFG, { SplitTake: "TRUE" }, "AppliedAtMostOnce", "an await between reading a row and advancing past it"),
    m("mut-batch-rejected-may-apply", BATCH, BATCH_CFG, { LostIsRejected: "TRUE" }, "OutcomeIsTruthful", "report a lost answer to a write as rejected"),
    m("mut-batch-output-goes-on", BATCH, BATCH_CFG, { KeepGoingOnOutput: "TRUE" }, "StopIsFinal", "go on sending rows when the results cannot be written"),
    m("mut-batch-quit-rejected", BATCH, BATCH_CFG, { GivenUp: '"rejected"' }, "OutcomeIsTruthful", "report a write that the second interrupt gave up as rejected"),
    m("mut-batch-quit-skipped", BATCH, BATCH_CFG, { GivenUp: '"skipped"' }, "SkippedWasNotSent", "report a write that the second interrupt gave up as skipped"),
    m("mut-batch-wait-for-reader", BATCH, BATCH_CFG, { WaitForReader: "TRUE" }, "QuitEnds", "wait for an output that nobody reads after the second interrupt"),
    m("mut-batch-quit-silent", BATCH, BATCH_CFG, { GivenUp: '"none"' }, "EveryRowReportedOnce", "end on the second interrupt without the rows in flight"),
    m("mut-stream-skip-permit", STREAM, STREAM_CFG, { SkipPermit: "TRUE" }, "Permits", "bulk.ts pulls the next item without the concurrency check"),
    m("mut-stream-running-only", STREAM, STREAM_CFG, { CountRunningOnly: "TRUE" }, "Backpressure", "the concurrency check counts the running items but not the outcomes the consumer has not read"),
    m("mut-stream-start-after-abort", STREAM, STREAM_CFG, { StartAfterAbort: "TRUE" }, "NoLateStart", "an item pulled before the abort starts when it arrives after it"),
    m("mut-stream-start-after-close", STREAM, STREAM_CFG, { StartAfterClose: "TRUE" }, "NoLateStart", "an item that a slow input delivers after the consumer left starts"),
    m("mut-stream-lose-in-flight", STREAM, STREAM_CFG, { LoseInFlight: "TRUE" }, "EveryStartedYielded", "a stop, an abort or an input error ends the stream before the items in flight settle"),
    m("mut-stream-return-no-wait", STREAM, STREAM_CFG, { ReturnWithoutWait: "TRUE" }, "ReturnWaits", "the consumer's return() resolves before the items in flight settle"),
    m("mut-read-only-executes", CONFIRM, READ_ONLY_CFG, { MUT_NoReadOnlyCheck: "TRUE" }, "ReadOnlyNeverDispatches", "tool-authorization.ts readOnly check removed on one replica of a mixed deployment"),
    m("mut-read-only-burns", CONFIRM, READ_ONLY_CFG, { MUT_ReadOnlyAfterConsume: "TRUE" }, "ReadOnlyKeepsTokens", "result.ts authorizes after the confirmation was consumed"),
    m("mut-verification-slots", VERIFY_KEY, VERIFY_CFG, { IgnoreSlots: "TRUE" }, "ProbeSlotBound", "start a fifth key probe"),
    m("mut-duplicate-probe", VERIFY_KEY, VERIFY_CFG, { DuplicateProbe: "TRUE" }, "SingleFlight", "probe a fingerprint that already has a pending verification"),
    m("mut-positive-cache", VERIFY_KEY, VERIFY_CFG, { IgnorePositiveCache: "TRUE" }, "PositiveCacheHit", "probe before positive verdict expiry"),
    m("mut-negative-cache", VERIFY_KEY, VERIFY_CFG, { IgnoreNegativeCache: "TRUE" }, "NegativeCacheHit", "probe during the negative TTL"),
    m("mut-verdict-capacity", VERIFY_KEY, VERIFY_CFG, { IgnoreCacheSize: "TRUE" }, "VerdictCacheBound", "omit oldest verdict eviction"),
    m("mut-grace-at-start", VERIFY_KEY, VERIFY_CFG, { UseStartTime: "TRUE" }, "GraceAtCompletion", "measure grace before awaiting the probe"),
    m("mut-key-heavy", API_KEY, API_KEY_CFG, { AdmitHeavy: "TRUE" }, "OnlyLighterMayDisplace", "allow an equally heavy holder to evict a peer"),
    m("mut-key-byte-tie", API_KEY, API_KEY_CFG, { PreferFewerBytes: "TRUE" }, "HeaviestEviction", "prefer fewer bytes at equal entry count"),
    m("mut-key-newest", API_KEY, API_KEY_CFG, { EvictNewest: "TRUE" }, "HeaviestEviction", "evict the newest preview of the chosen holder"),
    m("mut-key-scope", API_KEY, API_KEY_CFG, { IgnoreScope: "TRUE" }, "ScopeRespected", "dispatch mismatched business scope"),
    m("mut-key-keep-mismatch", API_KEY, API_KEY_CFG, { KeepMismatch: "TRUE" }, "WrongCallBurnsToken", "keep an owner token after a mismatched call"),
    m("mut-key-reveal-foreign", API_KEY, API_KEY_CFG, { RevealForeign: "TRUE" }, "ConfirmationRecovery", "reveal a token in another binding"),
    m("mut-key-retry-unavailable", API_KEY, API_KEY_CFG, { RetryUnavailable: "TRUE" }, "ConfirmationRecovery", "offer a fresh preview without read-back"),
    m("mut-key-remember-consumed", API_KEY, API_KEY_CFG, { RememberConsumed: "TRUE" }, "ConfirmationRecovery",
        "confirmation.ts remembers the key consume deletes, as pruneExpired does: a second confirm of an executed preview reads expired and is offered a fresh preview"),
    m("mut-key-remember-unbound", API_KEY, API_KEY_CFG, { RememberUnbound: "TRUE" }, "ConfirmationRecovery",
        "confirmation.ts keys the expired memory by token alone: a confirm under another key or workspace learns that the token expired"),
    m("mut-key-forget-pruned", API_KEY, API_KEY_CFG, { ForgetPruned: "TRUE" }, "ConfirmationRecovery",
        "transitionConsume no longer reads expiredKeys (D1 reverted): the owner's token pruned unused at expiry reads as used"),
    m("mut-key-unbounded-memory", API_KEY, API_KEY_CFG, { UnboundedMemory: "TRUE" }, "ExpiredMemoryBound",
        "pruneExpired keeps every expired key, without the maxEntries cap"),
    m("mut-confirm-hide-expiry", CONFIRM, "mcp/confirm-clients.cfg", { MUT_HideExpiry: "TRUE" }, "ConfirmationRecovery", "collapse a resident expired row into an unknown token"),
    m("mut-write-drop-ack", RECOVERY, RECOVERY_CFG, { DropAcknowledgement: "TRUE" }, "DispatchedWriteRecovery", "drop the successful HTTP acknowledgement"),
    m("mut-write-unsafe-delay", RECOVERY, RECOVERY_CFG, { OfferUnsafeDelay: "TRUE" }, "DispatchedWriteRecovery", "offer a retry delay on an unsafe write"),
    m("mut-write-unmarked", RECOVERY, RECOVERY_CFG, { DropMark: "TRUE" }, "DispatchedWriteRecovery", "forget an ambiguous dispatched write"),
    m("mut-write-mark-lookup", RECOVERY, RECOVERY_CFG, { MarkLookup: "TRUE" }, "DispatchedWriteRecovery", "mark a failed lookup as a dispatched write"),
    m("mut-write-shared", RECOVERY, RECOVERY_CFG, { ShareContext: "TRUE" }, "DispatchedWriteRecovery", "share the verification flag across invocations"),
    m("mut-write-ignore-mark", RECOVERY, RECOVERY_CFG, { IgnoreMark: "TRUE" }, "DispatchedWriteRecovery", "return ordinary recovery after an ambiguous write"),
    m("mut-write-keep-write-action", RECOVERY, RECOVERY_CFG, { KeepWriteAction: "TRUE" }, "DispatchedWriteRecovery", "keep a write action in the read-back override"),
    m("mut-write-forbidden-drops-read-back", RECOVERY, RECOVERY_CFG, { ForbiddenDropsReadBack: "TRUE" }, "DispatchedWriteRecovery", "replace the read-back with the 403 explanation"),
    m("mut-write-repeat-limited-write", RECOVERY, RECOVERY_CFG, { RepeatWrite: "TRUE" }, "DispatchedWriteRecovery",
        "result.ts offerRepeatWhenRateLimited without the risk === \"read\" gate: a rate-limited write that may have applied offers itself again"),
    m("mut-key-unverified", API_KEY, API_KEY_CFG, { SkipVerification: "TRUE" }, "VerifiedOwners", "admit without an authenticated key"),
    m("mut-key-unbounded", API_KEY, API_KEY_CFG, { UnboundedGrace: "TRUE" }, "StaleAdmissionBound", "admit indefinitely on an old success"),
    m("mut-key-negative", API_KEY, API_KEY_CFG, { AcceptNegative: "TRUE" }, "NegativeDenied", "treat a definitive 401 as positive"),
    m("mut-key-evict-light", API_KEY, API_KEY_CFG, { EvictLight: "TRUE" }, "HeaviestEviction", "evict from a lighter holder"),
    m("mut-key-workspace-quota", API_KEY, API_KEY_CFG, { WorkspaceQuota: "TRUE" }, "KeyQuota", "count previews per workspace binding"),
    m("mut-key-refuse-light", API_KEY, API_KEY_CFG, { RefuseAtCapacity: "TRUE" }, "FairRefusal", "refuse every caller at global capacity"),
    m("mut-key-replay", API_KEY, API_KEY_CFG, { KeepToken: "TRUE" }, "SingleUse", "keep the token after consume"),
    m("mut-key-foreign", API_KEY, API_KEY_CFG, { IgnoreBinding: "TRUE" }, "BindingIsolation", "delete a foreign binding's token"),
    m("mut-key-expiry", API_KEY, API_KEY_CFG, { IgnoreExpiry: "TRUE" }, "ExpiryRespected", "dispatch an expired preview"),
    m("mut-key-capacity", API_KEY, API_KEY_CFG, { IgnoreCapacity: "TRUE" }, "CapacityBound", "insert without checking capacity"),
    m("mut-raw-response-latch", SDK, "sdk/sdk-full.cfg", { MUT_RawResponseDropsLatch: "TRUE" }, "WriteOutcomeSound",
        "generated retry drops ambiguity before the caller wraps a raw response"),
    m("mut-strict-json-success", SDK, "sdk/sdk-full.cfg", { MUT_StrictJsonReturnsText: "TRUE" }, "StrictDecodeKeepsStatus",
        "strict decoding returns malformed or mislabelled JSON as a typed success"),
    m("revert-sdk-24", SDK, "sdk/sdk-full.cfg", { REVERT_StrictReadDropsStatus: "TRUE" }, "BodyCutKeepsStatus",
        "SDK-24 fix and the 2xx-cut fix reverted: an interrupted 2xx body read surfaces its bare transport error"),
    m("revert-strict-cut-decode", SDK, "sdk/sdk-full.cfg", { REVERT_StrictCutIsDecodeError: "TRUE" }, "BodyCutKeepsStatus",
        "2xx-cut fix reverted in strict decoding: parseBody reads the body inside the JSON.parse try, so a cut reads as \"Invalid JSON response\""),
    m("mut-body-cut-definite", SDK, "sdk/sdk-full.cfg", { MUT_BodyCutIsDefinite: "TRUE" }, "WriteOutcomeSound",
        "errors.ts classifyWriteOutcome reads a connection error's 2xx status as an answer and calls the cut write definitely-failed"),
    m("mut-body-cut-retries-post", SDK, "sdk/sdk-full.cfg", { MUT_BodyCutRetriesPost: "TRUE" }, "NoUnsafeRedispatch",
        "request.ts retries a POST whose 2xx body was cut"),
    m("mut-sent-failure-never-sent", SDK, "sdk/sdk-full.cfg", { MUT_SentFailureIsNeverSent: "TRUE" }, "WriteOutcomeSound",
        "errors.ts NEVER_CONNECTED_CODES also lists a failure after the request was sent, such as ECONNRESET"),
    m("revert-wrap-drops-latch", SDK, "sdk/sdk-full.cfg", { REVERT_WrapDropsLatch: "TRUE" }, "WriteOutcomeSound",
        "request() wraps a transport error without copying the template's ambiguity mark, so a write re-sent after a 5xx whose last attempt failed to connect reads as never sent"),
    m("mut-body-cut-retries-write", SDK, "sdk/sdk-full.cfg", { MUT_BodyCutRetriesWrite: "TRUE" }, "BodyCutEndsWrite",
        "request.ts consume catch rethrows a write's 2xx body-read failure into the retry branch: an opted-in PUT or DELETE the server answered 2xx is sent again"),
    m("mut-unsent-ignores-ambiguity", SDK, "sdk/sdk-full.cfg", { MUT_UnsentIgnoresAmbiguity: "TRUE" }, "WriteOutcomeSound",
        "request.ts timer latches NOT_SENT without reading the template's ambiguity mark: a write re-sent after a 5xx whose retry timed out in a pacer's queue reads definitely failed"),
    m("mut-timeout-ignores-unsent-mark", SDK, "sdk/sdk-full.cfg", { MUT_TimeoutIgnoresUnsentMark: "TRUE" }, "WriteOutcomeSound",
        "request.ts timer latches NOT_SENT without the pacer's mark on the attempt: a write that was sent and then timed out reads definitely failed"),
    m("mut-timeout-retries-answered-write", SDK, "sdk/sdk-full.cfg", { MUT_TimeoutRetriesAnsweredWrite: "TRUE" }, "BodyCutEndsWrite",
        "request.ts catch retries a write whose attempt was answered 2xx when its timeout wins while an afterResponse hook still runs: an opted-in PUT or DELETE the server applied is sent again"),
    m("mut-body-timeout-retries-write", SDK, "sdk/sdk-full.cfg", { MUT_BodyTimeoutRetriesWrite: "TRUE" }, "BodyCutEndsWrite",
        "request.ts catch retries a write whose attempt was answered 2xx when its timeout wins while consume reads the body: an opted-in PUT or DELETE the server applied is sent again"),
    m("revert-sdk-34", SDK, "sdk/sdk-full.cfg", { REVERT_LateResponseLeaks: "TRUE" }, "AbandonedResponseIsReleased",
        "SDK-34 fix reverted: composed-fetch.ts abortable() ignores a Response that resolves after the abort rejected the call"),
    m("revert-sdk-34-generated", SDK, "sdk/sdk-full.cfg", { REVERT_GenLateResponseLeaks: "TRUE" }, "AbandonedResponseIsReleased",
        "SDK-34 fix reverted in the generated runtime: dispatchTemplate passes no onAbandoned to abortable()"),
    m("mut-idem-post", SDK, "sdk/sdk-full.cfg", { MUT_IdemKeyRetriesPost: "TRUE" }, "NoUnsafeRedispatch",
        "request.ts methodRetryable also accepts POST carrying Idempotency-Key"),
    m("mut-composed-budget", SDK, "sdk/sdk-full.cfg", { MUT_ComposedIgnoresBudget: "TRUE" }, "RetryBudget",
        "composed-fetch.ts compare attempt against the default maxRetries instead of the configured retryPolicy.maxRetries"),
    m("mut-composed-post", SDK, "sdk/sdk-full.cfg", { MUT_ComposedAllowsPost: "TRUE" }, "NoUnsafeRedispatch",
        "composed-fetch.ts mergeRetryPolicy stops rejecting POST"),
    m("mut-platform-abort", SDK, "sdk/sdk-full.cfg", { MUT_PlatformIgnoresAbort: "TRUE" }, "NoDispatchAfterAbort",
        "assumption A1 broken: the platform fetch sends a request whose signal is already aborted (runSingleAttempt has no check of its own)"),
    m("mut-follow", SDK, "sdk/sdk-full.cfg", { MUT_FollowRedirects: "TRUE" }, "AuthStaysOnTrustedOrigin",
        "request.ts redirect 'follow' + authenticated-boundary-fetch.ts check removed"),
    m("mut-no-host-check", SDK, "sdk/sdk-full.cfg", { MUT_NoHostCheck: "TRUE" }, "AuthStaysOnTrustedOrigin",
        "validatedBaseUrl (request.ts) and validateClockifyBaseUrl (authenticated-boundary-fetch.ts) removed"),
    m("mut-no-clone", SDK, "sdk/sdk-full.cfg", { MUT_DispatchTemplateNoClone: "TRUE" }, "ReplayIsComplete",
        "composed-fetch.ts dispatches `template` instead of `template.clone()`"),
    m("mut-statusless-definite", SDK, "sdk/sdk-full.cfg", { MUT_StatuslessIsDefinite: "TRUE" }, "WriteOutcomeSound",
        "errors.ts `if (status == null) return \"definitely-failed\"`"),
    m("revert-F1", SDK, "sdk/sdk-full.cfg", { REVERT_F1: "TRUE" }, "BlockedRedirectIsTerminal",
        "F1 fix reverted: executeRequest catch loses `if (isBlockedRedirectError(cause)) throw remember(cause)` and request() wraps it"),
    m("revert-F1-residual", SDK, "sdk/sdk-full.cfg", { REVERT_F1_RESIDUAL: "TRUE" }, "BlockedRedirectIsTerminal",
        "F1 residual fix reverted: no BLOCKED_REDIRECT latch; timeoutInSeconds fires while an async onError hook runs after the 3xx"),
    m("revert-F2", SDK, "sdk/sdk-full.cfg", { REVERT_F2: "TRUE" }, "WriteOutcomeSound",
        "F2 fix reverted: no ambiguity mark; classifyWriteOutcome reads the final status only"),
    m("mut-no-gen-ambiguous", SDK, "sdk/sdk-full.cfg", { MUT_NoGenAmbiguous: "TRUE" }, "WriteOutcomeSound",
        "request.ts `resent()` removed from the generated loop's retry branches"),
    m("mut-no-composed-ambiguous", SDK, "sdk/sdk-full.cfg", { MUT_NoComposedAmbiguous: "TRUE" }, "WriteOutcomeSound",
        "composed-fetch.ts `ambiguous ||= isWrite` removed from runWithRetries"),
    m("mut-promote-drops-latch", SDK, "sdk/sdk-full.cfg", { MUT_PromoteDropsLatch: "TRUE" }, "WriteOutcomeSound",
        "errors.ts promoteApiError stops copying the latch onto the new subclass instance"),
    m("revert-sdk-1", SDK, "sdk/sdk-full.cfg", { REVERT_AddonDropsLatch: "TRUE" }, "WriteOutcomeSound",
        "mapAddonTokenRestriction replaces a final 401 without copying the ambiguous write marker"),
    m("revert-sdk-9", SDK, "sdk/sdk-full.cfg", { REVERT_ErrorBodyDropsStatus: "TRUE" }, "ErrorBodyKeepsStatus",
        "parseBody rejects before errorForResponse can retain the received status"),
    m("mut-body-signal-detached", SDK, "sdk/sdk-full.cfg", { MUT_BodySignalDetached: "TRUE" }, "AbortCancelsPassthroughBody",
        "request.ts timed attempt sent with `signal: controller.signal` only (fbfa7d55 reverted): after headers, a caller abort no longer cancels a client.fetch() body read"),
    links("core-template", "core keeps template", "AbortReachesTransport", "the untimed path's keepAbortable omits the template"),
    links("core-sent", "core keeps sent", "AbortReachesTransport", "the untimed path's keepAbortable omits the attempt"),
    links("timed-template", "timed keeps template", "AbortReachesTransport", "the timed path's keepAbortable omits the template"),
    links("timed-sent", "timed keeps sent", "AbortReachesTransport", "the timed path's keepAbortable omits the attempt"),
    links("property-request", "passthrough keeps property request", "AbortReachesTransport", "client.fetch() keeps no property Request"),
    links("input", "passthrough keeps input", "AbortReachesTransport", "client.fetch() drops a Request input"),
    links("composed-template", "composed keeps template", "AbortReachesTransport", "composed keepAbortable omits the template"),
    links("composed-sent", "composed keeps sent", "AbortReachesTransport", "composed keepAbortable omits the attempt"),
    links("composed-input", "composed keeps input", "AbortReachesTransport", "the composed retry loop drops a Request input"),
    links("single-input", "composed single keeps input", "AbortReachesTransport", "the composed single path drops a Request input"),
    links("core-copy", "core keeps copy", "RetriedBodySurvives", "attemptOf clones the template without keeping the clone"),
    links("composed-copy", "composed keeps copy", "RetriedBodySurvives", "the composed attempt clones the template without keeping the clone"),
    links("composed-eager", "composed keeps eager", "RetriedBodySurvives", "the composed replay check clones the template without keeping the clone"),
    links("retry-cancel", "cancel is not awaited", "NeverWaitsOnCaller", "a retry waits for the body it discards to cancel"),
    links("void-cancel", "void cancel is not awaited", "NeverWaitsOnCaller", "a call that returns nothing waits for its body to cancel"),
    links("held-response", "map does not hold the response", "NeverWaitsOnCaller", "the links are keyed so that they hold the Response"),
    links("core-release", "core releases replay", "UploadIsFreed", "the generated loop never releases its replay copies"),
    links("composed-release", "composed releases replay", "UploadIsFreed", "the composed loop never releases its replay copies"),
    links("core-release-clones", "core releases clones", "UploadIsFreed", "the generated loop releases the template but not its unread clone"),
    links("composed-release-clones", "composed releases clones", "UploadIsFreed", "the composed loop releases the template but not its unread clone"),
    links("strong-map", "map is weak", "NothingOutlivesTheBody", "the links are kept in a Map"),
    layer("layer-core-eager", LINKS, LINKS_CFG, { Broken: '{"core keeps eager"}' }, "RetriedBodySurvives",
        "the generated replay check's clone is superseded by the attempt's in the same synchronous section"),
    m("mut-skip-rollback", COMPOSE, "sdk/compose-current.cfg", { MUT_SkipRollback: "TRUE" }, "CleanNoteIsTruthful",
        "compose.ts rollback(undos) never runs the undos"),
    m("mut-drop-no-undo", COMPOSE, "sdk/compose-current.cfg", { MUT_DropNoUndoWarning: "TRUE" }, "CleanNoteIsTruthful",
        "compose.ts no_undo warning removed"),
    m("mut-undo-reused", COMPOSE, "sdk/compose-current.cfg", { MUT_UndoReused: "TRUE" }, "NeverUndoReused",
        "compose.ts registers an undo for a reused entity"),
    m("revert-F3", COMPOSE, "sdk/compose-ambiguous.cfg", { REVERT_F3: "TRUE" }, "CleanNoteIsTruthful",
        "F3 fix reverted: no possibly_committed rollback warning"),
    m("mut-ok-drops-possibly-committed", COMPOSE, "sdk/compose-ambiguous.cfg", { MUT_OkDropsPossiblyCommitted: "TRUE" }, "OkReceiptIsTruthful",
        "compose.ts `if (ambiguous) warnings.push(ambiguous)` removed (1edf8485 reverted): an ok run reports a possibly-committed best-effort step only as step_failed"),
    m("mut-classifier-throw-escapes", COMPOSE, "sdk/compose-ambiguous.cfg", { MUT_ClassifierThrowEscapes: "TRUE" }, "StepFailureSettles",
        "compose.ts classifyStepFailure try/catch removed (1edf8485 reverted): a throwing classifyFailure escapes runComposition before rollback"),
    m("mut-split-consume", CONFIRM, "mcp/confirm-race.cfg", { MUT_SplitSelectDelete: "TRUE" }, "SingleUse",
        "confirmations.ts DELETE ... RETURNING split into SELECT then DELETE"),
    m("mut-no-burn", CONFIRM, "mcp/confirm-race.cfg", { MUT_DeleteOnlyOnMatch: "TRUE" }, "WrongCallBurnsToken",
        "consume deletes only when the call matches (mismatch leaves the token usable)"),
    m("mut-no-owner-predicate", CONFIRM, "mcp/confirm-race.cfg", { MUT_NoOwnerPredicate: "TRUE" }, "CrossPrincipalIsolation",
        "confirmations.ts DELETE drops `AND principal_id = $2 AND oauth_client_id = $3`"),
    m("mut-no-oauth-client-predicate", CONFIRM, "mcp/confirm-clients.cfg", { MUT_NoOwnerPredicate: "TRUE" }, "CrossPrincipalIsolation",
        "same, seen between two OAuth clients of one principal"),
    m("mut-no-principal-lock", CONFIRM, "mcp/confirm-race.cfg", { MUT_NoPrincipalLock: "TRUE" }, "QuotaBound",
        "confirmations.ts issue() without SELECT ... FOR UPDATE"),
    m("mut-no-expiry-check", CONFIRM, "mcp/confirm-race.cfg", { MUT_NoExpiryCheck: "TRUE" }, "ExpiryRespected",
        "confirmations.ts `if (row.unexpired !== true) return expired` removed"),
    m("mut-no-revision-check", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoRevisionCheck: "TRUE" }, "DispatchMatchesIssue",
        "confirmations.ts revision check AND credentials.ts rotation DELETE removed"),
    m("mut-no-workspace-guards", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoRevisionCheck: "TRUE", MUT_NoWorkspaceCheck: "TRUE" }, "CrossWorkspaceIsolation",
        "confirmations.ts workspace check AND the revision guard (revision comparison and deletion on rotation) removed"),
    layer("layer-workspace-check-alone", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoRevisionCheck: "TRUE" }, "CrossWorkspaceIsolation",
        "revision guard removed: confirmations.ts workspace check alone keeps P10b"),
    layer("layer-revision-guard-alone", CONFIRM, "mcp/confirm-admin.cfg", { MUT_NoWorkspaceCheck: "TRUE" }, "CrossWorkspaceIsolation",
        "workspace check removed: revision check + rotation DELETE alone keep P10b"),
    m("mut-no-entry-gate", DRAIN, "mcp/drain-current.cfg", { MUT_NoEntryGate: "TRUE" }, "LateArrivalsRejected",
        "every lifecycle read removed: http.ts `handlerState !== \"ready\"` and both isReady() reads in currentReadiness"),
    layer("layer-no-entry-check", DRAIN, "mcp/drain-current.cfg", { MUT_NoEntryCheck: "TRUE" }, "LateArrivalsRejected",
        "http.ts entry check removed: the two currentReadiness reads alone keep P15"),
    layer("layer-no-pre-probe-check", DRAIN, "mcp/drain-current.cfg", { MUT_NoPreProbeCheck: "TRUE" }, "NoAdmissionAfterDrain",
        "http.ts pre-await read removed: the post-await re-read alone keeps P17"),
    m("mut-pool-end-first", DRAIN, "mcp/drain-current.cfg", { MUT_PoolEndFirst: "TRUE" }, "PoolEndsLast",
        "http-main.ts pool.end() moved before closeServer"),
    m("revert-F4", DRAIN, "mcp/drain-current.cfg", { REVERT_F4: "TRUE" }, "NoAdmissionAfterDrain",
        "F4 fix reverted: currentReadiness returns `await readiness()` without re-reading lifecycleState"),
    m("revert-F5-cut", DRAIN, "mcp/drain-current.cfg", { REVERT_F5: "TRUE" }, "AdmittedRequestsDrain",
        "F5 fix reverted: closeServer's 10s fallback closeAllConnections() instead of awaiting handlers.idle()"),
    m("revert-F5-pool", DRAIN, "mcp/drain-current.cfg", { REVERT_F5: "TRUE" }, "PoolOutlivesAdmitted",
        "same revert, pool side: pool.end() runs under a live admitted handler"),
    m("mut-no-handler-wait", DRAIN, "mcp/drain-current.cfg", { MUT_NoHandlerWait: "TRUE" }, "PoolOutlivesAdmitted",
        "http-main.ts `await Promise.race([handlers.idle(), deadline])` removed (or handlers.enter()): a peer disconnect lets server.close resolve while the handler still runs"),
    m("mut-local-deadline-first", DRAIN, "mcp/drain-current.cfg", { MUT_LocalDeadlineFirst: "TRUE" }, "AdmittedRequestsDrain",
        "assumption A6 broken: closeServer's own SHUTDOWN_DEADLINE_MS timer fires before the process.exit(1) deadline"),
];

const DEEP_RUNS = [
    { id: "sdk-deep", spec: SDK, cfg: "sdk/sdk-deep.cfg", expect: "pass" },
    { id: "confirm-deep", spec: CONFIRM, cfg: "mcp/confirm-deep.cfg", expect: "pass" },
];

function m(id, spec, base, set, invariant, breaks) {
    return { id, spec, base, set, only: [invariant], breaks, expect: { mutant: true, invariant } };
}
function links(id, fact, invariant, breaks) {
    return m(`links-${id}`, LINKS, LINKS_CFG, { Broken: `{"${fact}"}` }, invariant, breaks);
}
function layer(id, spec, base, set, invariant, breaks) {
    return { id, spec, base, set, only: [invariant], breaks, layer: true, expect: "pass" };
}

const GENERATED = "wrapper/src/core/request.ts";
const EMITTER = "scripts/sdk-codegen/emitter.mjs";
const ANCHORS = [
    a("mcp/src/http-auth.ts", "remember: bounded verdict caches", [
        "cache.delete(fingerprint); if (cache.size >= max) cache.delete(cache.keys().next().value!); cache.set(fingerprint, until);",
    ]),
    a("mcp/src/http-auth.ts", "probeKey and keyVerifier: key-only verification, caching and bounded fallback", [
        'const MAX_VERIFICATIONS = 4;',
        'const NEGATIVE_TTL_MS = 30_000; const VERIFICATION_GRACE_MS = 60_000;',
        'const url = "https://api.clockify.me/api/v1/user";',
        'case 200: return { status: 200 }; case 401: return { status: 401 };',
        'if (freshUntil !== undefined && freshUntil > performance.now()) return { status: 200 };',
        'if ((rejectedUntil.get(fingerprint) ?? 0) > performance.now()) return { status: 401 };',
        'const existing = pending.get(fingerprint); if (existing) return existing;',
        'const withinGrace = () => freshUntil !== undefined && performance.now() < freshUntil + VERIFICATION_GRACE_MS;',
        'if (pending.size >= MAX_VERIFICATIONS) {',
        'return withinGrace() ? { status: 200 } : { status: 503, retryAfter: "1" };',
        'remember(verifiedUntil, fingerprint, performance.now() + ttlSeconds * 1_000, maxVerdicts);',
        'else if (verdict.status === 401) { verifiedUntil.delete(fingerprint);',
        'remember(rejectedUntil, fingerprint, performance.now() + NEGATIVE_TTL_MS, maxVerdicts);',
        'else if (withinGrace()) { return { status: 200 }',
        '}).finally(() => pending.delete(fingerprint)); pending.set(fingerprint, verification);',
        'options.verificationTtlSeconds ?? 60,',
        "setInterval(() => { tokens.pruneExpired(); }, 60_000); timer.unref();",
        'const binding = fingerprint + ":" + workspaceId;',
        'tokens.forBinding(binding,', '}, fingerprint);',
        'const verdict = await verifyKey(fingerprint, key); switch (verdict.status)',
        'case 401: return Response.json',
    ]),
    a("mcp/src/orchestration/confirmation.ts", "issueBound, transitionConsume, pruneExpired and makeRoom: scoped consumption, a bounded binding-keyed memory of tokens pruned unused at expiry, and fair per-key capacity (Request, Consume, Sweep, Remember)", [
        "this.pruneExpired(); const previewJson = requireCanonicalJson(preview);",
        "this.makeRoom(previewBytes, owner);",
        "this.tokens.set(key, stored); this.totalBytes += previewBytes;",
        'const key = storageKey(binding, confirmToken); const stored = this.tokens.get(key); if (!stored) return this.expiredKeys.delete(key) ? { kind: "expired" } : { kind: "missing_or_used" }; this.deleteStored(key, stored);',
        'if (this.now() >= stored.expiresAt) return { kind: "expired" };',
        "stored.toolName !== scope.toolName || stored.workspaceId !== scope.workspaceId || stored.risk !== scope.risk || stored.businessArgsHash !== hashCanonical(scope.businessArgs)",
        'return { kind: "verified", preview: stored.preview };',
        "if (now < stored.expiresAt) continue; this.deleteStored(token, stored); this.expiredKeys.add(token); " +
            "if (this.expiredKeys.size > this.maxEntries) this.expiredKeys.delete(this.expiredKeys.values().next().value!);",
        "if (entries >= this.bindingEntries || (holder?.bytes ?? 0) + previewBytes > this.bindingBytes)",
        "while (this.tokens.size >= this.maxEntries || this.totalBytes + previewBytes > this.maxTotalBytes)",
        "candidate.tokens.size > heaviest.tokens.size || (candidate.tokens.size === heaviest.tokens.size && candidate.bytes > heaviest.bytes)",
        "(!evicted && entries >= heaviest.tokens.size)",
        "const oldest = heaviest.tokens.values().next().value!; this.deleteStored(oldest, this.tokens.get(oldest)!);",
        // Only pruneExpired remembers a key: consume and eviction delete through this body, which remembers nothing.
        "private deleteStored(token: string, stored: StoredConfirmation): void { if (!this.tokens.delete(token)) return; " +
            "if (stored.owner !== undefined) { const holder = this.holders.get(stored.owner)!; holder.tokens.delete(token); " +
            "holder.bytes -= stored.previewBytes; if (holder.tokens.size === 0) this.holders.delete(stored.owner); } " +
            "this.totalBytes = Math.max(0, this.totalBytes - stored.previewBytes); }",
        "function storageKey(binding: string | undefined, token: string): string { return JSON.stringify([binding, token]); }",
    ]),
    ...gen("G: read-only + opt-in retry sets, isWrite (GenMayRetry, Writes)", [
        'const RETRYABLE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]); const RETRYABLE_MUTATION_METHODS = new Set(["PUT", "DELETE"]);',
        "const methodRetryable = RETRYABLE_METHODS.has(method) || (options.retryMutationMethods && RETRYABLE_MUTATION_METHODS.has(method)); " +
            "const mayRetry = options.maxRetries > 0 && methodRetryable; const isWrite = !RETRYABLE_METHODS.has(method);",
        "const resent = (): void => { if (isWrite) markAmbiguous(template); }; " +
            "const ambiguous = (): boolean => isAmbiguous(template);",
        "if (ambiguous() || isAmbiguous(response)) markAmbiguous(error);",
    ]),
    ...gen("G: the ambiguity marks live in a WeakSet shared through the global symbol registry, so a hook that freezes the Response or error cannot drop one (FinalLatched, Classify)", [
        'const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??= new WeakSet<object>()) as WeakSet<object>;',
        'if (typeof target === "object" && target !== null) ambiguousWrites.add(target);',
        'return typeof target === "object" && target !== null && ambiguousWrites.has(target);',
    ]),
    ...gen("G: a write that received a 2xx status is never sent again: composed-fetch marks the attempt with the status before its hooks, consume records it, the catch reads both and the timeout error keeps it (LostAnswer, WriteAnswered, BodyCutEndsWrite)", [
        "let current: Request | undefined; let answeredStatus: number | undefined; " +
            "const writeAnswer = (): number | undefined => { if (!isWrite) return undefined; const marked = latched(current, ANSWERED_2XX); " +
            'return answeredStatus ?? (typeof marked === "number" ? marked : undefined); };',
        "async (response): Promise<ExecuteOutcome<T>> => { if (response.ok) answeredStatus = response.status;",
        "} catch (caught) { const answer = writeAnswer(); const cause = answer !== undefined && caught instanceof ClockifyApiTimeoutError && caught.statusCode === undefined " +
            "? new ClockifyApiTimeoutError(caught.message, { cause: caught.cause, statusCode: answer }) : caught;",
        "if (!mayRetry || attempt >= options.maxRetries || answer !== undefined) throw remember(cause);",
    ]),
    ...gen("G: the composed loop's latch on the attempt it was given reaches the template, whatever became of the error or response a hook was handed (CAmbigNext, FinalLatched)", [
        "const send = async (attempt: Request): Promise<Response> => { current = attempt; answeredStatus = undefined; if (options.readsWholeBody) latch(attempt, READS_WHOLE_BODY, true); " +
            "try { return await fetchFn(attempt); } finally { if (isAmbiguous(attempt)) resent(); } };",
        "outcome = await dispatchTemplate( send, template,",
    ]),
    ...gen("request() always sends redirect manual (Init redirectMode)", [
        'const init: RequestInit = { method: operation.method, headers, redirect: "manual", signal: requestOptions?.abortSignal ?? null };',
    ]),
    ...gen("G consume: HTTP errors are remember()'d, a retry outcome latches ambiguity (GOnCResolved, GConsumeDone, FinalLatched)", [
        'if (ambiguous()) markAmbiguous(response); return { kind: "complete", value: await consume(response) };',
        'if (latched(error, BODY_READ_FAILED) === true && !isWrite) throw remember(error, response); return { kind: "error", error: remember(error, response) };',
        'if (outcome.kind === "complete") { releaseReplay(template); return outcome.value; } if (outcome.kind === "error") throw new FinalResponseError(outcome.error); ' +
            "resent(); assertNotAborted(template.signal); await abortableDelay(retryDelayMs(outcome.response, attempt), template.signal);",
    ]),
    ...gen("Strict JSON success: the body is read before the decode handler, so only a parse failure is a decode error, whatever the media type (GStrictDecodeFailed)", [
        'const text = await response.text(); if (jsonDecoding === "strict") { try { return JSON.parse(text); } catch (cause) { ' +
            'throw new ClockifyResponseDecodeError({ message: "Invalid JSON response", statusCode: response.status, rawResponse: toRawResponse(response), cause }); } }',
    ]),
    ...gen("A 2xx whose body read fails is a transport failure marked for the retry branch and for promotion, keeping its status; only a read is retried (GBodyReadFailed, BodyCutEndsWrite)", [
        "try { data = await parseBody(response, operation.responseType, requestOptions?.jsonDecoding); } catch (cause) { throw bodyReadFailure(response, rawResponse, cause); }",
        "if (cause instanceof ClockifyApiError || cause instanceof ClockifyApiTimeoutError || isAbortError(cause)) return cause;",
        'const error = new ClockifyApiError({ message: "The response body could not be read" + detail, statusCode: response.status, rawResponse, cause }); ' +
            "latch(error, BODY_READ_FAILED, true); return error;",
        'const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");',
    ]),
    ...gen("Interrupted final error body retains the received status and read failure (GErrorBodyReadFailed)", [
        'if (!response.ok) { let body: unknown; try { body = await parseBody(response, "json"); } catch (cause) {',
        'const error = errorForResponse(response.status, undefined, rawResponse); Object.defineProperty(error, "cause", { value: cause, writable: true, configurable: true }); throw error;',
    ]),
    ...gen("G catch: blocked redirect terminal first, then retry branch with ambiguity (GCatch; F1, F2)", [
        "if (isBlockedRedirectError(cause)) throw remember(cause); " +
            "if (cause instanceof ClockifyApiTimeoutError && template.signal.aborted) throw cause; " +
            "if (isAbortError(cause)) throw cause; assertNotAborted(template.signal); " +
            "if (!mayRetry || attempt >= options.maxRetries || answer !== undefined) throw remember(cause); resent(); " +
            "await abortableDelay(retryDelayMs(undefined, attempt), template.signal); continue;",
    ]),
    ...gen("G: every attempt dispatches a fresh clone (GStart)", [
        "const copy = cloneOf(template); return new Request(copy, { ...preservedRequestInit(copy), headers: copy.headers, signal });",
        "const attempt = attemptOf(template, template.signal); const response = await abortable(template.signal, () => fetchFn(attempt), discardBody);",
    ]),
    ...gen("G: a response that resolves after its attempt was abandoned is released, detached from the rejection (GAbandonOnSignal, GLateResponse)", [
        "async function discardBody(response: Response): Promise<void> { try { await response.body?.cancel(); } catch {",
        "(value) => { if (settled) { void onAbandoned?.(value); return; } finish(() => resolve(value)); },",
    ]),
    ...gen("dispatchTemplate: timed attempt follows the caller signal too; catch reads the BLOCKED_REDIRECT latch before throwWinner; finally drops timer + listener (CSigAborted, BodySigAborted, GAbandonOnSignal; F1 residual, fbfa7d55)", [
        "timedAttempt = attemptOf(template, AbortSignal.any([template.signal, controller.signal]));",
        "const response = await abortable(controller.signal, () => fetchFn(sent), discardBody);",
        "const blocked = latched(timedAttempt, BLOCKED_REDIRECT); " +
            'if (blocked !== undefined && winner?.kind !== "caller") throw blocked; throwWinner(); throw cause;',
        '} finally { clearTimeout(timeout); template.signal.removeEventListener("abort", onAbort); }',
    ]),
    ...gen("the timer reads the transport's unsent mark on the attempt once its abort has run, before any hook, and latches it only with no earlier ambiguous attempt (TimerFires unsentTimeout)", [
        'const error = new ClockifyApiTimeoutError("Request timed out"); win({ kind: "timeout", error });',
        "if (latched(timedAttempt, NOT_SENT) === true && !isAmbiguous(template)) latch(error, NOT_SENT, true);",
        "timedAttempt = attemptOf(template, AbortSignal.any([template.signal, controller.signal]));",
    ]),
    ...gen("passthrough rejects redirect follow (PassthroughRejectsFollow)", [
        'const effectiveRedirect = init.redirect ?? (input instanceof Request ? input.redirect : "manual"); if (effectiveRedirect === "follow") {',
    ]),
    ...gen("passthrough returns every HTTP status as a Response (Classify passthrough)", [
        "{ maxRetries, timeoutInSeconds, retryMutationMethods, readsWholeBody: false }, (response) => keepAbortable(response, propertyRequest, ...(input instanceof Request ? [input] : [])), );",
    ]),
    ...gen("the links from the caller signal to the transport last as long as the body (Kept; L1, L5)", [
        "const bodyRequests = new WeakMap<object, readonly Request[]>();",
        'const body: unknown = response.body; if (typeof body === "object" && body !== null) bodyRequests.set(body, [...(bodyRequests.get(body) ?? []), ...requests]); return response;',
        "consume(keepAbortable(response, template, attempt))",
        "consume(keepAbortable(response, template, sent))",
    ]),
    ...gen("a template keeps its clones, so a collection cannot cancel the body a later attempt replays (Clones; L2)", [
        "const clones = new WeakMap<Request, Request[]>();",
        "const copy = template.clone(); clones.set(template, [...(clones.get(template) ?? []), copy]); return copy;",
    ]),
    ...gen("the eager clone and the first attempt's share a synchronous section (Start; layer-core-eager)", [
        "if (mayRetry) cloneOf(template); for (let attempt = 0; ; attempt++) { assertNotAborted(template.signal); let outcome: ExecuteOutcome<T>; try { outcome = await dispatchTemplate(",
    ]),
    ...gen("no attempt follows: the template and its clones release the upload (RespondFinal; L4)", [
        "for (const { body } of [template, ...(clones.get(template) ?? [])]) void body?.cancel().catch(() => undefined);",
    ]),
    ...gen("a call that returns nothing does not wait for its body to cancel (ReadDone; L3)", [
        "void discardBody(response); return undefined;",
    ]),
    ...gen("a retryable response is released without waiting for its cancel (GOnCResolved; RespondRetryable, L3)", [
        'void discardBody(response); return { kind: "retry", response };',
    ]),
    ...gen("a Request whose URL changes is rebuilt from the property Request (Template)", [
        "const template = await abortable(effectiveSignal, () => retargetRequest(propertyRequest, target, init));",
    ]),
    a("wrapper/composed-fetch.ts", "C: a template keeps its clones (Clones; L2)", [
        "const clones = new WeakMap<Request, Request[]>();",
        "const copy = template.clone(); clones.set(template, [...(clones.get(template) ?? []), copy]); return copy;",
    ]),
    a("wrapper/composed-fetch.ts", "C: the eager clone outlives the beforeRequest hook (Clones; L2)", [
        "if (retryPolicy.maxRetries > 0 && retryPolicy.retryableMethods.includes(method)) { cloneOf(template); }",
    ]),
    a("wrapper/composed-fetch.ts", "C: no attempt follows: the template and its clones release the upload (RespondFinal; L4)", [
        "for (const { body } of [template, ...(clones.get(template) ?? [])]) void body?.cancel().catch(() => undefined);",
    ]),
    a("wrapper/composed-fetch.ts", "C: a retryable response is released without waiting for its cancel (CPost; RespondRetryable, L3)", [
        "void discardBody(response); assertSignalNotAborted(template.signal); const delayMs",
    ]),
    a("wrapper/composed-fetch.ts", "C: the links from the caller signal to the transport last as long as the body (Kept; L1, L5)", [
        "const bodyRequests = new WeakMap<object, readonly Request[]>();",
        'const body: unknown = response?.body; if (typeof body === "object" && body !== null) bodyRequests.set(body, requests);',
    ]),
    ...gen("request() rethrow mapping: RedirectNotAllowedError unwrapped (WrapCause, final blocked)", [
        "if (cause instanceof FinalResponseError) throw cause.cause; if (cause instanceof ClockifyApiTimeoutError) throw cause; " +
            "if (cause instanceof ClockifyApiError) throw cause;",
        "if (isBlockedRedirectError(cause)) throw cause; " +
            "if (requestOptions?.abortSignal?.aborted) throw abortReason(requestOptions.abortSignal); " +
            'const error = new ClockifyApiError({ message: cause instanceof Error ? cause.message : "Request failed", cause });',
        "if (isAmbiguous(template)) markAmbiguous(error); throw error;",
    ]),
    a("wrapper/composed-fetch.ts", "C: default retryable methods + POST/PATCH rejected (ComposedRetryable)", [
        'retryableMethods: ["GET", "HEAD", "OPTIONS"],',
        '(method) => method === "POST" || method === "PATCH",',
    ]),
    a("wrapper/composed-fetch.ts", "C: redirect default manual", [
        'init?.redirect ?? (input instanceof Request ? input.redirect : "manual");',
    ]),
    a("wrapper/composed-fetch.ts", "C: blocked redirect latched on input before any hook (LatchBlocked; F1 residual)", [
        "function latchBlockedRedirect(input: RequestInfo | URL, error: unknown): void { " +
            "if (error instanceof RedirectNotAllowedError) latch(input, BLOCKED_REDIRECT, error); }",
        'if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {',
        "throw RedirectNotAllowedError.blockedResponse(response.status, location);",
    ]),
    a("wrapper/composed-fetch.ts", "C single path: no abort check before baseFetch (assumption A1); latch before onError", [
        "await safeHook(hooks?.beforeRequest, ctx); try { const response = await baseFetch(input, init); if (input instanceof Request) keepAbortable(response, input);",
        "assertNotRedirect(response, redirect);",
        "} catch (error) { latchBlockedRedirect(input, error); const durationMs = Date.now() - start; " +
            "await safeHook(hooks?.onError, { ...ctx, error, durationMs });",
    ]),
    a("wrapper/composed-fetch.ts", "C retry path: abort pre-check + clone per attempt (CDispatch); latch in the catch", [
        "assertSignalNotAborted(template.signal); const sent = new Request(cloneOf(template), preservedInit(template)); " +
            "const response = await abortable(template.signal, () => baseFetch(sent), discardBody);",
        "assertNotRedirect(response, template.redirect); const durationMs = Date.now() - start; if (readAhead && response.ok) await readToEnd(response, template.signal); " +
            'keepAbortable(response, template, sent, ...(input instanceof Request ? [input] : [])); return { kind: "response", response, durationMs };',
        'latchBlockedRedirect(input, error); return { kind: "error", error, durationMs: Date.now() - start };',
    ]),
    a("wrapper/composed-fetch.ts", "C retry path: a response that resolves after the abort rejection is released, detached from it (CInflightAborted, CLateResponse)", [
        "async function discardBody(response: Response): Promise<void> { try { await response.body?.cancel(); } catch {",
        '(value) => { if (state === "settled") { void onAbandoned?.(value); return; } finish(() => { resolve(value); }); },',
    ]),
    a("wrapper/composed-fetch.ts", "C: classifyErrorAttempt order (CPost)", [
        "if (error instanceof RedirectNotAllowedError) {",
        "if (signal.aborted) {",
        "if (isAbortError(error)) {",
        "if (attempt >= policy.maxRetries || !policy.retryableMethods.includes(method)) {",
    ]),
    a("wrapper/composed-fetch.ts", "C: retry budget is the configured retryPolicy.maxRetries (CBudget)", [
        "maxRetries: user.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries,",
        "attempt >= policy.maxRetries || !policy.retryableStatusCodes.includes(response.status) ||",
    ]),
    a("wrapper/composed-fetch.ts", "C: runWithRetries ambiguity latch on both retry branches (CAmbigNext; F2)", [
        "const isWrite = !READ_ONLY_METHODS.has(base.method); let ambiguous = false;",
        "const remember = <T>(final: T): T => { if (ambiguous) { markAmbiguous(final); markAmbiguous(input); } return final; };",
        "if (!disposition.retry) { throw remember(disposition.failure); } ambiguous ||= isWrite; " +
            "const delayMs = computeRetryDelay(attempt, undefined, policy);",
        "if (!disposition.retry) { releaseReplay(template); return remember(disposition.response); } ambiguous ||= isWrite;",
    ]),
    a("wrapper/composed-fetch.ts", "C: an attempt answered 2xx is marked on the input with its status before any afterResponse hook runs, on both paths (CRespond 2xx, WriteAnswered)", [
        'const ANSWERED_2XX = Symbol.for("@apet97/clockify115-sdk.answered2xx");',
        "if (response?.ok) latch(input, ANSWERED_2XX, response.status); const durationMs = Date.now() - start; await safeHook(hooks?.afterResponse, { ...ctx, response, durationMs });",
        "const { response, durationMs } = outcome; if (response.ok) latch(input, ANSWERED_2XX, response.status); await safeHook(hooks?.afterResponse, { ...ctx, response, durationMs });",
    ]),
    a("wrapper/composed-fetch.ts", "C: the ambiguity marks live in the shared WeakSet, so a hook that freezes the final Response or error cannot drop one (CAmbigNext, FinalLatched)", [
        'const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??= new WeakSet<object>()) as WeakSet<object>;',
        'if (typeof target === "object" && target !== null) ambiguousWrites.add(target);',
    ]),
    a("wrapper/composed-fetch.ts", "C: only a typed read's 2xx body is read ahead, and only while a retry remains, so a cut is an attempt error within the same budget (CRespond neterr, CPost, RetryBudget)", [
        "input instanceof Request && Reflect.get(input, READS_WHOLE_BODY) === true && READ_ONLY_METHODS.has(base.method) && policy.retryableMethods.includes(base.method);",
        "readsWholeBody && attempt < policy.maxRetries,",
    ]),
    a("wrapper/bulk.ts", "start puts the item's controller in flight before fn runs, so an abort fn itself causes reaches it, and observes fn's promise directly, a synchronous throw included (PullItem running, Settle; InFlightSeesAbort, NoLateStart); the loop reads only within the permit (Pull; Permits, Backpressure); an abort aborts every item in flight (Abort); the finally waits until none runs (End, ReturnDone; EveryStartedYielded, ReturnWaits)", [
        "inflight.add(controller); try { Promise.resolve(fn(item, index, controller.signal)).then((value) => {",
        "failure ??= { error: reason }; for (const controller of inflight) controller.abort(reason);",
        "if (!pulling && !halted() && inflight.size + ready.length < concurrency) void pull();",
        "for (const controller of inflight) controller.abort(); while (inflight.size > 0) await sleep();",
    ]),
    a("wrapper/bulk.ts", "with stopOnError and items running, the loop waits one event-loop turn before it starts a pulled item, so the handler of every rejection that settled before the start has run (Settle before PullItem; the header of BoundedStream.tla)", [
        "if (stopOnError && inflight.size > 0) await new Promise((resolve) => setTimeout(resolve)); if (!halted()) start(step.value, nextIndex++);",
    ]),
    a("wrapper/rate-limit.ts", "pacer: a held request is marked unsent inside the abort listener, a released one sent (TimerFires unsentTimeout)", [
        'const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");',
        "if (!(input instanceof Request) || (!sent && Reflect.get(input, NOT_SENT) === false)) return;",
        "markSent(input, true); const waitedMs = now - enqueuedAt;",
        "queue.splice(queue.indexOf(start), 1);",
        "markSent(input, false);",
    ]),
    a("wrapper/internal/authenticated-boundary-fetch.ts", "boundary: host check + follow rejection per dispatch", [
        "validateClockifyBaseUrl(destination, allowNonClockifyHttpsHost);",
        'if (redirect === "follow") {',
        "throw RedirectNotAllowedError.followNotAllowed();",
        'if (redirect === undefined) return await dispatch(input, { ...init, redirect: "manual" }); return await dispatch(input, init);',
    ]),
    a("wrapper/create-client.ts", "pipeline wiring + retry layer handoff", [
        "fetch: authenticatedBoundaryFetch(rawFetch, allowAlternateHost),",
        "const effectiveMaxRetries = retryPolicy !== undefined ? 0 : maxRetries;",
    ]),
    a("wrapper/errors.ts", "promoteApiError keeps the latch; classifyWriteOutcome reads it first (Classify)", [
        "return preserveAmbiguousAttempt(err, promoteUnlatched(err));",
        'if (promoted !== err && hadAmbiguousAttempt(err) && typeof promoted === "object" && promoted !== null) { ambiguousWrites.add(promoted); }',
        'const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??= new WeakSet<object>()) as WeakSet<object>;',
        'const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");',
        "(ambiguousWrites.has(value) || (value as Record<symbol, unknown>)[AMBIGUOUS_WRITE] === true);",
        "return marked(err) || (err instanceof ClockifyApiError && marked(err.rawResponse));",
        'if (hadAmbiguousAttempt(err)) return "possibly-committed"; if (err instanceof ClockifyApiTimeoutError) { return Reflect.get(err, NOT_SENT) === true ? "definitely-failed" : "possibly-committed"; }',
        'if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError")) { return "possibly-committed"; }',
        'const promoted = promoteApiError(err); if (!(promoted instanceof ClockifyApiError)) return "unknown"; const status = promoted.statusCode;',
        'if (promoted instanceof ClockifyConnectionError) { return status == null && failedToConnect(promoted.cause) ? "definitely-failed" : "possibly-committed"; } ' +
            'if (status == null) return "possibly-committed"; if (status >= 500) return "possibly-committed"; if (status >= 400) return "definitely-failed";',
    ]),
    a("wrapper/errors.ts", "a marked body-read failure promotes to a connection error that keeps its status (Classify bodyCut)", [
        'const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");',
        "if (Reflect.get(err, BODY_READ_FAILED) === true) {",
        "return new ClockifyConnectionError({ statusCode, body, rawResponse, cause, message: text });",
    ]),
    a("wrapper/errors.ts", "only a connect-phase code on the cause or its cause proves nothing was sent (CRespond connfail, Classify apiNeverSent)", [
        'const NEVER_CONNECTED_CODES = new Set([ "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT",',
        "for (let depth = 0; depth < 2 && typeof link === \"object\" && link !== null; depth++) {",
        'if (typeof code === "string" && NEVER_CONNECTED_CODES.has(code)) return true;',
    ]),
    a("wrapper/errors.ts", "A mapped add-on restriction keeps the write latch (Classify)", [
        'if (!bodyMentionsAddonRestriction(err.body)) return err; return preserveAmbiguousAttempt(err, new AddonTokenRestrictionError({',
    ]),
    a("wrapper/compose.ts", "runComposition / rollback / leftBehindNote; possibly-committed failures reported (F3), on the ok path too, and a throwing classifier is possibly-committed (RunStep; 1edf8485)", [
        'if (rollbackWarnings.length === 0) return "Nothing partial was left behind.";',
        'try { return (step.classifyFailure ?? classifyWriteOutcome)(err); } catch { return "possibly-committed"; }',
        "for (let i = undos.length - 1; i >= 0; i -= 1) {",
        'classifyStepFailure(step, err) === "definitely-failed" ? undefined : { code: "possibly_committed",',
        "if (ambiguous) possiblyCommitted.push(ambiguous); if (!step.required) {",
        "if (ambiguous) warnings.push(ambiguous); continue; }",
        "const { rolledBack, rollbackWarnings } = await rollback(undos); if (unrollbackable.length > 0) {",
        "rollbackWarnings.push(...possiblyCommitted);",
        "if (result.undo) undos.push({ refs: result.created, undo: result.undo }); else unrollbackable.push(...result.created);",
    ]),
    a("mcp/src/tools/workflows/resolve.ts", "create_work_package step order + per-step write tracker (McpWorkPackageSteps)", [
        'label: "client", classifyFailure: clientWrite.classify, required: false,', "clientWrite.sending();",
        'label: "project", classifyFailure: projectWrite.classify, required: true,', "projectWrite.sending();",
        'label: "task", classifyFailure: taskWrite.classify, required: true,', "taskWrite.sending();",
        "label: `tag:${name}`, classifyFailure: tagWrite.classify, required: false,", "tagWrite.sending();",
        "const outcome = await runComposition(steps);",
        "leftBehindNote(outcome.status.rollbackWarnings)",
        "if (outcome.warnings.length > 0) {",
        "changed, warnings: outcome.warnings, next,",
        'classify: (err) => (sent ? classifyWriteOutcome(err) : "definitely-failed"),',
    ]),
    a("mcp/src/remote/confirmations.ts", "consume: one autocommit DELETE ... RETURNING keyed by owner (ConsumeDelete)", [
        "const consumed = await this.pool.query<ConfirmationRow>( `DELETE FROM mcp_confirmations WHERE token_hash = $1 AND principal_id = $2 AND oauth_client_id = $3",
        "(expires_at > now()) AS unexpired`,",
        "const outcome = this.verifyConsumedRow(consumed.rows[0], scope);",
    ]),
    a("mcp/src/remote/confirmations.ts", "verifyConsumedRow checks after the delete (Verified)", [
        'if (!row) return { kind: "missing_or_used" };',
        'if (row.unexpired !== true) return { kind: "expired" };',
        "row.credential_id !== this.binding.credentialId || revision !== this.binding.credentialRevision || " +
            "row.workspace_id !== scope.workspaceId || row.tool_name !== scope.toolName || row.risk !== scope.risk || " +
            "row.business_args_hash !== hashCanonical(scope.businessArgs)",
    ]),
    a("mcp/src/remote/confirmations.ts", "issue: prune, principal FOR UPDATE, credential, quota, insert (Issue*)", [
        "await pruneExpiredConfirmations(this.pool, REQUEST_CLEANUP_BATCH);",
        "return await withTransaction(this.pool, async (connection) => {",
        '"SELECT id FROM mcp_principals WHERE id = $1 AND disabled_at IS NULL FOR UPDATE",',
        "FROM mcp_credentials",
        "FROM mcp_confirmations WHERE principal_id = $1 AND expires_at > now()`,",
        "count >= MAX_ACTIVE_PREVIEWS ||",
        "await insertConfirmation(connection, {",
    ]),
    a("mcp/src/remote/confirmations.ts", "sweep: one DELETE of expired rows (SweepEffect)", [
        "WHERE expires_at <= now()",
        "FOR UPDATE SKIP LOCKED",
    ]),
    a("mcp/src/remote/sql.ts", "withTransaction: bare BEGIN = READ COMMITTED", [
        'await connection.query("BEGIN");',
        'await connection.query("COMMIT");',
    ]),
    a("mcp/src/result.ts", "dispatchedWrite, errorResult, offerRepeatWhenRateLimited, explainForbidden and invokeTool: invocation-local read-back recovery; only a read repeats itself after a rate limit (ErrorResult repeat)", [
        "if (outcome && classifyWriteOutcome(cause) !== \"definitely-failed\") { outcome.needsVerification = true;",
        "if (!acknowledged && writeOutcome.getStore()?.needsVerification) {",
        "const { tool, args } = envelope.recovery ?? {}; envelope.recovery = { retryable: false,",
        '...(tool !== undefined && riskForTool(tool) === "read" && { tool, ...(args && { args }) }),',
        'if (code !== "rate_limited" && code !== "rate_limited_retry_after") return;',
        "if (envelope.recovery?.tool !== undefined && envelope.recovery.tool !== tool) return;",
        "...routeDelegatedAction({ tool, args }),",
        "const specific = envelope.changed !== undefined || envelope.recovery?.tool !== undefined || writeOutcome.getStore()?.needsVerification === true;",
        ": { hint: explanation, retryable: false };",
        'result = errorResult(name, err, recovery); } if (readArgs && risk === "read") offerRepeatWhenRateLimited(result, name, readArgs); try { await explainForbidden(server, name, result);',
        "const call = () => delegatingSurface.run(surface, () => readOnlyCall.run(isReadOnly(server), run));",
        'risk === "read" ? call() : writeOutcome.run({ needsVerification: false }, call)',
    ]),
    a("mcp/src/rate-limit-budget.ts", "a spent budget refuses a write before it is sent and never touches a write's answer, so the SDK classification ErrorResult takes as input stays truthful (Fail, ErrorResult limited)", [
        "if (budget?.refused) { if (retried) return refusedRead(budget.refused); throw budget.refused; } const response = await dispatch(input, init); if (!budget || response.status !== 429 || !retried) return response;",
    ]),
    a("mcp/src/result.ts", "defineGuardedTool: same scope at issue and consume, execute the stored preview", [
        "toolName: name, workspaceId, risk, businessArgs: transition.businessArgs,",
        "const issued = await store.issue(scope, preview);",
        "toolName: name, workspaceId: ctx.workspaceId, risk, businessArgs: transition.businessArgs,",
        "const storedPreview = (await confirmationStore(ctx).consume(",
        "return await handlers.execute(storedPreview, extra);",
    ]),
    a("mcp/src/result.ts", "every invocation is authorized before its handler, and so before its confirmation is consumed (RefusedAtOnce)", [
        "throwIfRequestAborted(); await authorizeToolRequest(server, name); result = await handler();",
    ]),
    a("mcp/src/tool-authorization.ts", "a read-only deployment refuses everything but a read (RefusedAtOnce)", [
        'if (authorization.readOnly && risk !== "read") { throw new ToolAuthorizationError(',
        "await authorization.authorizeTool?.({ toolName, risk });",
    ]),
    a("mcp/src/server.ts", "both servers carry the deployment's read-only setting (ReadOnlyProcs)", [
        "configureToolAuthorization(server, ctx.authorizeTool, readOnly);",
        'if (!operation || (readOnly && operation.risk !== "read")) return undefined;',
        "configureToolAuthorization(exactServer, ctx.authorizeTool, readOnly);",
    ]),
    a("cli/src/commands/batch.ts", "every row is checked before the client exists (SendBeforeCheck)", [
        "const rows = await parseRows(",
        "const client = await services.buildClient(config, this);",
    ]),
    a("cli/src/commands/batch.ts", "taking a row, the stop check and the call share a synchronous section (Take)", [
        "while (next < rows.length) { const row = rows[next++]!; const result = stop.signal.aborted ? { ...described(row), outcome: \"skipped\" as Outcome } : await attempt(sdk, client, row, control);",
    ]),
    a("cli/src/commands/batch.ts", "only a 429 is sent again, after a bounded wait which the stop signal ends (Answer, Wake)", [
        "const RATE_LIMIT_WAITS = 3; const LONGEST_WAIT_MS = 60_000;",
        "for (let waits = 0; ; waits += 1) { try { const options = { maxRetries: 0, abortSignal: quit.signal }; const data = await responseData(row.operation, await sdk.callOperation(client, row.operation.name, row.input, options));",
        "if (promoted instanceof sdk.RateLimitError) {",
        "if (waits < RATE_LIMIT_WAITS && wait <= LONGEST_WAIT_MS) { await delay(wait, undefined, { signal: stop.signal }).catch(() => undefined); if (!stop.signal.aborted) continue; if (interrupted(control)) control.cut += 1; } stop.abort(); } if (quit.signal.aborted) control.cut += 1;",
        'row.operation.effect === "read" ? "failed" : sdk.classifyWriteOutcome(err) === "definitely-failed" ? "rejected" : "unknown";',
    ]),
    a("cli/src/commands/batch.ts", "an unknown outcome stops both modes, and every result is reported (Answer, GiveUp, Report)", [
        'if (result.outcome === "unknown" || (result.outcome !== "ok" && opts.onError === "stop")) stop.abort(); results.push(result); if (streams) await report([rowLine(result, output)]);',
        "if (!streams) await report(dataLines(results, output));",
    ]),
    a("cli/src/commands/batch.ts", "an output that cannot be written, or that nobody reads after the second interrupt, stops the batch, and its results go to stderr (LoseOutput, Write)", [
        "try { for (const line of lines) await writeLine(line, interrupts.abandoned); } catch { unwritten += 1; stop.abort(); }",
        "for (const result of results) console.error(JSON.stringify(result));",
    ]),
    a("cli/src/commands/batch.ts", "an interrupt stops the batch, the second aborts the requests in flight, and the command waits for every worker (Interrupt, GiveUp, Finish)", [
        "const interrupts = watchInterrupts( () => { printWarning(\"Waiting for the requests in flight. Interrupt again to give them up.\", output); stop.abort(INTERRUPTED); }, () => { quit.abort(); }, );",
        "await Promise.all(Array.from({ length: Math.min(opts.concurrency, rows.length) }, worker));",
    ]),
    a("cli/src/interrupts.ts", "the first signal stops, and the second gives up and stops waiting for a reader (Interrupt, Write)", [
        'const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;',
        "const release = () => { for (const signal of SIGNALS) process.off(signal, handle); };",
        'if (exitCode === undefined) { exitCode = signalExitCode(signal); onStop(); } else if (signal !== "SIGHUP") { release(); onQuit(); setTimeout(() => { abandoned.abort(); }, UNREAD_OUTPUT_MS).unref(); }',
        "for (const signal of SIGNALS) process.on(signal, handle);",
    ]),
    a("cli/src/stdout.ts", "a write ends when it is taken, fails or is abandoned (Write)", [
        "if (abandoned?.aborted) { abandon(); return; }",
        'abandoned?.addEventListener("abort", abandon);',
        "if (err) reject(err); else resolve();",
    ]),
    a("mcp/src/remote/credentials.ts", "admin paths delete confirmations under the principal lock (AdminCommit)", [
        '"DELETE FROM mcp_confirmations WHERE principal_id = $1",',
        '"DELETE FROM mcp_confirmations WHERE credential_id = $1",',
        '"DELETE FROM mcp_confirmations WHERE credential_id = $1",',
    ]),
    a("mcp/src/remote/context.ts", "binding workspace = context workspace", [
        "workspaceId: credential.workspaceId,",
        "workspaceId: credential.workspaceId,",
        "confirmationStore,",
    ]),
    a("mcp/src/http.ts", "admission gates: pre-await read, probe, post-await re-read, entry check (Arrive, AuthDone, ProbeDone; F4)", [
        'const isReady = (): boolean => lifecycleState === "ready";',
        "async function currentReadiness(): Promise<boolean> { if (!isReady()) return false; const probed = await readiness();",
        "return probed && isReady();",
        "const handlerState = context.state();",
        'if (handlerState !== "ready") {',
    ]),
    a("mcp/src/http-mcp-post.ts", "admission point: readiness after authentication", [
        "const authResult = await authenticate();",
        "if (!(await readiness())) {",
    ]),
    a("mcp/src/http-main.ts", "drain order + handler tracking (Sigterm, HandlerRunning, ServiceClose, PoolEnd; F5)", [
        "const SHUTDOWN_DEADLINE_MS = 25_000;",
        "const handlers = createHandlerTracker();",
        "const drainPromise = Promise.resolve().then(async () => {",
        "service?.setReady(false);",
        "if (server) await closeServer(server, handlers);",
        "await service?.close();",
        "await pool?.end();",
        "const handlerDone = handlers.enter(); void nodeHandler(boundedRequest, response).catch(() => {",
        "}).finally(handlerDone);",
    ]),
    a("mcp/src/http-main.ts", "process deadline armed synchronously after shutdown() queues the drain (Deadline; A6)", [
        "const pending = shutdown(reason); if (runtime.state.kind === \"draining\" && runtime.state.deadline === undefined) { const deadline = setTimeout(() => {",
        "process.exit(1); }, SHUTDOWN_DEADLINE_MS);",
    ]),
    a("mcp/src/http-main.ts", "closeServer: wait for handlers, then connections, force-close last (HandlersIdle, CloseResolved; F5)", [
        "active -= 1; if (active > 0) return;",
        "if (active === 0) return Promise.resolve();",
        "async function closeServer(server: Server, handlers: HandlerTracker): Promise<void> { const closed = new Promise<void>((resolve) => { server.close(() => {",
        "server.closeIdleConnections(); let timer: ReturnType<typeof setTimeout> | undefined;",
        "timer = setTimeout(resolve, SHUTDOWN_DEADLINE_MS);",
        "await Promise.race([handlers.idle(), deadline]); server.closeIdleConnections(); await Promise.race([closed, deadline]);",
        "} finally { clearTimeout(timer); } server.closeAllConnections(); }",
    ]),
];
function a(file, model, fragments) {
    return { file, model, fragments };
}
function gen(model, fragments) {
    return [a(GENERATED, model, fragments), a(EMITTER, model, fragments)];
}

const COVERAGE = [
    [GENERATED, "request, bodyReadFailure, makePassthroughRequest, executeRequest, dispatchTemplate, isBlockedRedirectError, attemptOf, cloneOf, releaseReplay, keepAbortable, discardBody, abortable, abortableDelay, validatedBaseUrl", SDK, "GStart, GCatch, GRetry, GAbandonOnSignal, GLateResponse, GOnCResolved, GOnCRejected, GConsumeDone, GStrictDecodeFailed, GBodyReadFailed, GErrorBodyReadFailed, GSettle, GSleepDone, GSleepAbort, TimerFires, Abort, BodyReadDone, BodyReadCancelled, WrapCause"],
    [EMITTER, "requestRuntimeSourceWithTimeoutAndRetry (source of generated request.ts)", SDK, "GenMayRetry, GAmbigNext, FinalLatched, WriteAnswered, BodySigAborted"],
    [GENERATED, "makePassthroughRequest, retargetRequest, executeRequest, dispatchTemplate, attemptOf, keepAbortable, cloneOf, releaseReplay, parseBody", LINKS, "Kept, Clones, Roots, Start, Dispatch, RespondRetryable, BackoffDone, RespondFinal, ReadDone, CallRejects"],
    ["wrapper/composed-fetch.ts", "composedFetch, runSingleAttempt, runWithRetries, executeRetryableAttempt, keepAbortable, cloneOf, releaseReplay", LINKS, "Kept, Clones, Roots, Start, HookDone, Dispatch, RespondRetryable, RespondFinal"],
    ["wrapper/composed-fetch.ts", "composedFetch, runSingleAttempt, runWithRetries, executeRetryableAttempt, latchBlockedRedirect, classifyErrorAttempt, classifyResponseAttempt, assertNotRedirect, mergeRetryPolicy, buildRequestTemplate, keepAbortable, abortable, discardBody, sleep", SDK, "CDispatch, CRespond, CInflightAborted, CLateResponse, CPost, CSleep, LatchBlocked, CAmbigNext, ComposedRetryable, CSigAborted, BodySigAborted"],
    ["wrapper/internal/redirect-not-allowed-error.ts", "RedirectNotAllowedError", SDK, "LatchBlocked, WrapCause"],
    ["wrapper/internal/authenticated-boundary-fetch.ts", "authenticatedBoundaryFetch, validateClockifyBaseUrl", SDK, "HostRejected, PassthroughRejectsFollow, CDispatch"],
    ["wrapper/create-client.ts", "createClockifyClient", SDK, "GenMayRetry, ComposedRetryable"],
    ["wrapper/errors.ts", "classifyWriteOutcome, failedToConnect, promoteApiError, promoteUnlatched, mapAddonTokenRestriction, preserveAmbiguousAttempt, hadAmbiguousAttempt", SDK, "Classify, CRespond"],
    ["wrapper/rate-limit.ts", "createRequestPacer (slot, markSent)", SDK, "TimerFires, Classify"],
    ["wrapper/compose.ts", "runComposition, rollback, classifyStepFailure, leftBehindNote", COMPOSE, "RunStep, AllStepsDone, UndoStep, FinishFailed"],
    ["mcp/src/tools/workflows/resolve.ts", "createWorkPackage, createTracker", COMPOSE, "McpWorkPackageSteps, RunStep, UndoStep, SaysClean"],
    ["mcp/src/http-auth.ts", "probeKey, remember, keyVerifier", VERIFY_KEY, "Start, Finish, Remember"],
    ["mcp/src/http-auth.ts", "apiKeyStrategy", API_KEY, "Request, Sweep"],
    ["mcp/src/orchestration/confirmation.ts", "forBinding, issueBound, makeRoom, deleteStored, transitionConsume, pruneExpired, storageKey", API_KEY, "Request, MakeRoom, Consume, Sweep, Tick, Remember"],
    ["mcp/src/result.ts", "dispatchedWrite, invokeTool, errorResult, offerRepeatWhenRateLimited, explainForbidden", RECOVERY, "Fail, ErrorResult"],
    ["mcp/src/rate-limit-budget.ts", "rateLimitBudgetFetch, withRateLimitBudget, rateLimitRefusal", RECOVERY, "Fail, ErrorResult"],
    ["mcp/src/result.ts", "classifyGuardedCall, defineGuardedTool, confirmationStore", CONFIRM, "IssueCommit, ConsumeDelete, Execute"],
    ["mcp/src/tool-authorization.ts", "authorizeToolRequest, configureToolAuthorization", CONFIRM, "Load, RefusedAtOnce"],
    ["mcp/src/server.ts", "buildServer", CONFIRM, "Load, RefusedAtOnce"],
    ["cli/src/commands/batch.ts", "parseRows, attempt, registerBatchCommand", BATCH, "Take, Answer, Wake, Interrupt, GiveUp, LoseOutput, Write, Finish"],
    ["wrapper/bulk.ts", "mapBoundedStream, streamBounded (start, pull, onAbort, the loop and its finally)", STREAM, "Pull, PullItem, PullEnd, PullError, Settle, Yield, End, ConsumerNext, ConsumerLeave, ReturnDone, Abort"],
    ["cli/src/interrupts.ts", "watchInterrupts", BATCH, "Interrupt, Write"],
    ["cli/src/stdout.ts", "writeLine", BATCH, "LoseOutput, Write"],
    ["mcp/src/remote/confirmations.ts", "issue, consume, verifyConsumedRow, pruneExpiredConfirmations, insertConfirmation", CONFIRM, "IssuePrune, IssueLock, IssueCred, IssueQuota, IssueCommit, ConsumeDelete, Verified, Execute, Sweep"],
    ["mcp/src/remote/credentials.ts", "load, disablePrincipal, setCredential, revokeCredential", CONFIRM, "Load, AdminLock, AdminCommit"],
    ["mcp/src/remote/context.ts", "createPostgresContextResolver", CONFIRM, "Load"],
    ["mcp/src/remote/sql.ts", "withTransaction", CONFIRM, "IssueLock, IssueCommit, AdminCommit"],
    ["mcp/migrations/001_remote.sql", "principal, credential and confirmation schema", CONFIRM, "Row, OwnerMatch"],
    ["mcp/src/http-main.ts", "shutdown, beginBoundedShutdown, createHandlerTracker, closeServer", DRAIN, "Sigterm, HandlerRunning, HandlersIdle, CloseResolved, CloseFallback, ServiceClose, PoolEnd, Deadline"],
    ["mcp/src/http.ts", "createClockifyMcpHttpHandler (isReady, currentReadiness, setReady, close), dispatchHttpRequest, cachedReadiness", DRAIN, "Arrive, AuthDone, ProbeDone"],
    ["mcp/src/http-mcp-post.ts", "createMcpPostPipeline (handle), serveAdmittedMcpPost", DRAIN, "AuthDone, ProbeDone, DbStep, Work"],
    ["mcp/src/http-node.ts", "toClockifyMcpNodeHandler", DRAIN, "Arrive, ClientDisconnect, HandlerRunning"],
];
const COVERED_FILES = [...new Set([...COVERAGE.map(([file]) => file), ...ANCHORS.map(anchor => anchor.file)])];

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
if (flag("--help") || flag("-h")) {
    console.log(HELP);
    process.exit(0);
}
if (flag("--coverage")) {
    for (const [file, functions, spec, actions] of COVERAGE) {
        console.log(`${file}: ${functions} -> formal/${spec}: ${actions}`);
    }
    process.exit(0);
}
const onlyIndex = args.indexOf("--only");
const only = onlyIndex === -1 ? undefined : args[onlyIndex + 1];
const ALL_RUNS = [...DEFAULT_RUNS, ...MUTANT_RUNS, ...DEEP_RUNS];
if (flag("--list")) {
    for (const r of ALL_RUNS) console.log(`${r.id.padEnd(30)} ${r.cfg ?? `${r.base} + ${JSON.stringify(r.set)}`}`);
    process.exit(0);
}
let runs;
if (only !== undefined) {
    runs = ALL_RUNS.filter((r) => r.id === only);
    if (runs.length === 0) die(1, `unknown run id ${JSON.stringify(only)} (see --list)`);
} else {
    runs = [];
    if (!flag("--mutants") && !flag("--deep") || flag("--all")) runs.push(...DEFAULT_RUNS);
    if (flag("--mutants") || flag("--all")) runs.push(...MUTANT_RUNS);
    if (flag("--deep") || flag("--all")) runs.push(...DEEP_RUNS);
}
const showTrace = flag("--trace");

function die(code, message) {
    console.error(`formal/verify.mjs: ${message}`);
    process.exit(code);
}

function checkToolchain() {
    try {
        execFileSync("java", ["-version"], { stdio: "ignore" });
    } catch (error) {
        die(3, `java not found on PATH (need Java 11+): ${error.message}`);
    }
    const jar = process.env.TLA2TOOLS_JAR || DEFAULT_JAR;
    if (!existsSync(jar)) {
        die(3, `tla2tools.jar not found at ${jar}\n  install ${JAR_VERSION}:\n` +
            `  mkdir -p ~/.cache/tla2tools/${JAR_VERSION} && curl -fsSL -o ~/.cache/tla2tools/${JAR_VERSION}/tla2tools.jar ` +
            `https://github.com/tlaplus/tlaplus/releases/download/${JAR_VERSION}/tla2tools.jar\n  or set TLA2TOOLS_JAR`);
    }
    const sha = createHash("sha256").update(readFileSync(jar)).digest("hex");
    if (sha !== JAR_SHA256) {
        if (process.env.TLA2TOOLS_JAR) {
            console.warn(`WARNING: ${jar} sha256 ${sha} is not the pinned ${JAR_VERSION} (${JAR_SHA256}); results may differ`);
        } else {
            die(3, `${jar} sha256 ${sha} is not the pinned tla2tools ${JAR_VERSION} (${JAR_SHA256})`);
        }
    }
    return jar;
}

const norm = (text) => text.replace(/\s+/g, " ");
function checkAnchors() {
    const drift = [];
    for (const anchor of ANCHORS) {
        const file = path.join(ROOT, anchor.file);
        if (!existsSync(file)) {
            drift.push({ ...anchor, missing: "(file is gone)" });
            continue;
        }
        const text = norm(readFileSync(file, "utf8"));
        let from = 0;
        for (const fragment of anchor.fragments) {
            const at = text.indexOf(norm(fragment), from);
            if (at === -1) {
                drift.push({ ...anchor, missing: fragment });
                break;
            }
            from = at + norm(fragment).length;
        }
    }
    const runtime = path.join(ROOT, GENERATED);
    const emitter = path.join(ROOT, EMITTER);
    if (existsSync(runtime) && existsSync(emitter) &&
        !generatedRequestMatches(readFileSync(runtime, "utf8"), readFileSync(emitter, "utf8"))) {
        drift.push({ file: GENERATED, model: "generated SDK runtime differs from its emitter", missing: "regenerate with make sdk-codegen" });
    }
    return drift;
}

function cfgFor(run, scratch) {
    const specName = path.basename(run.spec, ".tla");
    const file = path.join(scratch, `${specName}.cfg`);
    if (run.cfg) {
        writeFileSync(file, readFileSync(path.join(FORMAL, run.cfg)));
        return file;
    }
    let text = readFileSync(path.join(FORMAL, run.base), "utf8");
    for (const [name, value] of Object.entries(run.set ?? {})) {
        const re = new RegExp(`^(\\s*${name}\\s*=\\s*).*$`, "m");
        if (!re.test(text)) die(1, `${run.id}: constant ${name} not found in ${run.base}`);
        text = text.replace(re, `$1${value}`);
    }
    if (run.only) {
        text = text.replace(/^INVARIANTS[\s\S]*$/m, `INVARIANTS\n${run.only.map((i) => `    ${i}`).join("\n")}\n`);
    }
    writeFileSync(file, `\\* generated by formal/verify.mjs from ${run.base}\n${text}`);
    return file;
}

function runTlc(jar, run, workers) {
    const scratch = mkdtempSync(path.join(tmpdir(), `tlc-${run.id}-`));
    const cfg = cfgFor(run, scratch);
    const spec = path.join(scratch, path.basename(run.spec));
    writeFileSync(spec, readFileSync(path.join(FORMAL, run.spec)));
    const started = Date.now();
    return new Promise((resolve) => {
        const child = spawn("java", [
            `-Djava.io.tmpdir=${scratch}`,
            "-XX:+UseParallelGC", "-cp", jar, "tlc2.TLC",
            "-workers", String(workers), "-metadir", path.join(scratch, "states"),
            "-cleanup", "-config", cfg, spec,
        ], { cwd: path.dirname(spec), stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", (d) => { out += d; });
        child.stderr.on("data", (d) => { out += d; });
        child.on("close", (code) => {
            rmSync(scratch, { recursive: true, force: true });
            resolve({ run, out, code, seconds: (Date.now() - started) / 1000 });
        });
    });
}

function parse(out) {
    const num = (re) => { const x = out.match(re); return x ? x[1] : undefined; };
    const violated = out.match(/Error: Invariant (\w+) is violated/);
    const final = out.match(/^([\d,]+) states generated, ([\d,]+) distinct states found, \d+ states left on queue\./m);
    return {
        pass: out.includes("Model checking completed. No error has been found."),
        violated: violated?.[1],
        deadlock: out.includes("Error: Deadlock reached."),
        generated: final?.[1],
        distinct: final?.[2],
        depth: num(/depth of the complete state graph search is (\d+)/),
        actions: [...out.matchAll(/^State \d+: <(\w+)/gm)].map((x) => x[1]),
    };
}

function judge(result) {
    const p = parse(result.out);
    const { expect } = result.run;
    if (expect === "pass") return { ...p, verdict: p.pass ? "PASS" : "UNEXPECTED" };
    if (expect.finding) {
        if (p.violated === expect.invariant) return { ...p, verdict: "FINDING" };
        if (p.pass) return { ...p, verdict: "UNEXPECTED", note: `finding ${expect.finding} no longer reproduces -- if the code was fixed, re-derive the model and change this run to expect "pass"` };
        return { ...p, verdict: "UNEXPECTED" };
    }
    if (expect.mutant) {
        if (p.violated === expect.invariant) return { ...p, verdict: "CAUGHT" };
        return { ...p, verdict: "UNEXPECTED", note: `mutant not caught by ${expect.invariant}` };
    }
    return { ...p, verdict: "UNEXPECTED" };
}

function traceExcerpt(out) {
    const start = out.indexOf("Error: The behavior up to this point is:");
    if (start === -1) return out.split("\n").filter((l) => /Error|error|line \d+/.test(l)).slice(0, 15).join("\n");
    const tail = out.slice(start).split("\n");
    const end = tail.findIndex((l) => /states generated|Finished in/.test(l));
    return tail.slice(0, end === -1 ? 200 : end).join("\n");
}

const jar = checkToolchain();
const drift = checkAnchors();
const skill = path.join(ROOT, ".claude/skills/verify-clockify-invariants/SKILL.md");
const sync = syncIssues(ROOT, SYNC_COMMIT, existsSync(skill) ? readFileSync(skill, "utf8") : "", COVERED_FILES);
console.log(`TLC: ${jar} (${JAR_VERSION})   sync commit: ${SYNC_COMMIT}   runs: ${runs.length}`);
const t0 = Date.now();
const CORES = Math.max(2, cpus().length);
const HEAVY = new Set(["sdk-full", "sdk-deep", "confirm-deep", "confirm-race", "confirm-clients"]);
const want = (run) => Math.min(CORES, HEAVY.has(run.id) ? Math.max(2, Math.floor(CORES / 2)) : 2);
const results = [];
const queue = [...runs].sort((x, y) => want(y) - want(x));
let free = CORES;
await new Promise((done) => {
    let active = 0;
    const pump = () => {
        while (queue.length > 0 && (active === 0 || want(queue[0]) <= free)) {
            const run = queue.shift();
            const workers = want(run);
            free -= workers;
            active += 1;
            void runTlc(jar, run, workers).then((result) => {
                results.push({ ...result, ...judge(result) });
                free += workers;
                active -= 1;
                if (queue.length === 0 && active === 0) done();
                else pump();
            });
        }
    };
    if (queue.length === 0) done();
    else pump();
});
results.sort((x, y) => runs.indexOf(x.run) - runs.indexOf(y.run));

const order = { PASS: 0, CAUGHT: 0, FINDING: 1, UNEXPECTED: 2 };
for (const r of results) {
    const what = r.verdict === "FINDING" ? `${r.run.expect.finding} ${r.violated} violated (known finding)`
        : r.verdict === "CAUGHT" ? `${r.violated} violated, as required`
        : r.verdict === "PASS" ? "all invariants hold"
        : r.pass ? "checked invariant held unexpectedly"
        : r.violated ? `${r.violated} VIOLATED` : r.deadlock ? "DEADLOCK" : "TLC did not complete (rerun once; if it repeats, read the excerpt: it may be a parse error)";
    console.log(`${r.verdict.padEnd(10)} ${r.run.id.padEnd(30)} ${what.padEnd(48)} ` +
        `generated=${r.generated ?? "?"} distinct=${r.distinct ?? "?"} depth=${r.depth ?? "?"} ${r.seconds.toFixed(1)}s`);
    if (r.verdict !== "PASS" && r.actions.length > 0) {
        console.log(`           shortest trace: ${r.actions.join(" -> ")}`);
    }
    if (r.run.breaks && r.verdict !== "UNEXPECTED") console.log(`           ${r.run.layer ? "layer" : r.run.expect === "pass" ? "fix" : "break"}: ${r.run.breaks}`);
    if (r.note) console.log(`           ${r.note}`);
    if (r.verdict === "UNEXPECTED" || (showTrace && r.violated)) {
        console.log(traceExcerpt(r.out).split("\n").map((l) => `           | ${l}`).join("\n"));
    }
}
console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)}s`);

if (drift.length > 0) {
    console.log("\nDRIFT: these code facts the models are built on are gone. The PASS lines above checked the model of the OLD code and are not evidence about the new code. Re-derive the named model part, then rerun:");
    for (const d of drift) console.log(`  ${d.file}: ${d.model}\n      missing: ${d.missing}`);
}
if (sync.length > 0) {
    console.log("\nDRIFT: " + sync.join("\n       "));
}
const findings = [...new Set(results.filter((r) => r.verdict === "FINDING").map((r) => r.run.expect.finding))];
if (findings.length > 0) {
    console.log("\nOpen findings reproduced:");
    for (const f of findings) console.log(`  ${f}: ${FINDINGS[f]}`);
}
const worst = Math.max(0, ...results.map((r) => order[r.verdict]));
const exitCode = worst === 2 ? 1 : drift.length > 0 || sync.length > 0 ? 4 : worst === 1 ? 2 : 0;
console.log(`\nexit ${exitCode} (${{ 0: "all clear", 1: "UNEXPECTED result -- see above", 2: "only known findings", 4: "source or sync drift -- review the correspondence before advancing the pin" }[exitCode]})`);
process.exit(exitCode);
