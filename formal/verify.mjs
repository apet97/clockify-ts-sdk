#!/usr/bin/env node
import { firstMissingFragment, formatPins, generatedRequestMatches, missingCoverageNames, pinIssues } from "./sync.mjs";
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
  node formal/verify.mjs --only ID    one run, of any suite, on every core
  node formal/verify.mjs --except ID  the current-code suite without one run
  node formal/verify.mjs --list       run IDs
  node formal/verify.mjs --coverage   covered sources, functions and model actions
  node formal/verify.mjs --anchors    code anchors, coverage names and the generated runtime only, without TLC
  node formal/verify.mjs --pins       compare the covered sources with their reviewed content pins, without TLC
  node formal/verify.mjs --pin        after reviewing covered changes, pin the covered sources by content
  node formal/verify.mjs --trace      print the counterexample of every violation

Exit codes, highest priority first:
  3  Java 11+ or the pinned tla2tools.jar is missing (checked first; nothing runs)
  1  unexpected result: a violated property, a finding that no longer reproduces, a mutant
     that was not caught, a parse error, a deadlock or a crash
  4  a reviewed-source pin, a covered source or a code anchor has drifted
  2  only documented open findings reproduced
  0  everything passed and no finding is open

TLA2TOOLS_JAR names another jar; a different sha256 is then a warning.`;

const FORMAL = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(FORMAL, "..");
// Covered sources are pinned by content (see sync.mjs), so a merge never re-pins a commit.
const PINS = path.join(FORMAL, "reviewed-source.pins");
const JAR_VERSION = "v1.7.4";
const JAR_SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const DEFAULT_JAR = path.join(homedir(), ".cache", "tla2tools", JAR_VERSION, "tla2tools.jar");

const SDK = "sdk/SdkRequestLifecycle.tla";
const LINKS = "sdk/RequestLinks.tla";
const LINKS_CFG = "sdk/request-links.cfg";
const COMPOSE = "sdk/WorkPackageComposition.tla";
const AMBIG = "sdk/AmbiguousWrite.tla";
const AMBIG_CFG = "sdk/ambiguous-write.cfg";
const SHARED = "sdk/SharedPlan.tla";
const SHARED_CFG = "sdk/shared-plan.cfg";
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
const ADDON = "testkit/AddonLifecycle.tla";
const ADDON_CFG = "testkit/addon.cfg";
const FAULTS = "testkit/FaultControls.tla";
const FAULTS_CFG = "testkit/faults.cfg";
const ITER = "sdk/IterPages.tla";
const ITER_CFG = "sdk/iter-pages.cfg";
const READ_ONLY_CFG = "mcp/confirm-read-only.cfg";
const ASK_CFG = "mcp/confirm-ask.cfg";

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
    { id: "confirm-ask", spec: CONFIRM, cfg: ASK_CFG, expect: "pass" },
    { id: "confirm-admin", spec: CONFIRM, cfg: "mcp/confirm-admin.cfg", expect: "pass" },
    { id: "confirm-clients", spec: CONFIRM, cfg: "mcp/confirm-clients.cfg", expect: "pass" },
    { id: "drain-current", spec: DRAIN, cfg: "mcp/drain-current.cfg", expect: "pass" },
    { id: "batch-run", spec: BATCH, cfg: BATCH_CFG, expect: "pass" },
    { id: "bounded-stream", spec: STREAM, cfg: STREAM_CFG, expect: "pass" },
    { id: "addon-lifecycle", spec: ADDON, cfg: ADDON_CFG, expect: "pass" },
    { id: "fault-controls", spec: FAULTS, cfg: FAULTS_CFG, expect: "pass" },
    { id: "iter-pages", spec: ITER, cfg: ITER_CFG, expect: "pass" },
    { id: "ambiguous-write", spec: AMBIG, cfg: AMBIG_CFG, expect: "pass" },
    { id: "shared-plan", spec: SHARED, cfg: SHARED_CFG, expect: "pass" },
    // Planted bug, checked on every run: TLC must find the duplicate that resending after a 429 of another body
    // (not Clockify's own refusal, which runWrite may resend) causes.
    { id: "planted-resend-after-429", spec: AMBIG, cfg: "sdk/ambiguous-write-resend-429.cfg",
        breaks: "a write answered with a proxy's 429 is sent again", expect: { mutant: true, invariant: "NoDuplicateApplication" } },
];

const MUTANT_RUNS = [
    m("mut-addon-stale", ADDON, ADDON_CFG, { IgnoreTarget: "TRUE" }, "StaleIgnored", "apply a previous installation's reply"),
    m("mut-addon-settings", ADDON, ADDON_CFG, { RestoreSettings: "TRUE" }, "SettingsPreserveStatus", "reactivate the add-on after a settings update"),
    m("mut-addon-no-timeout", ADDON, ADDON_CFG, { IgnoreDeadline: "TRUE" }, "DispatchBounded", "wait indefinitely for an in-process handler"),
    m("mut-addon-late-end", ADDON, ADDON_CFG, { EndAfterSend: "TRUE" }, "AccessEndsFirst", "keep the installation token while the add-on hears of its removal"),
    m("mut-addon-failed-install", ADDON, ADDON_CFG, { AcceptFailedInstall: "TRUE" }, "AccessNeedsAnswer", "accept the installation token after the add-on answered INSTALLED with an error"),
    m("mut-addon-old-token", ADDON, ADDON_CFG, { JudgeCurrent: "TRUE" }, "OnlyCurrentWorks", "judge the token of an older installation by the state of the current one"),
    m("mut-addon-first-answer", ADDON, ADDON_CFG, { FirstAnswerOpens: "TRUE" }, "AccessWaits", "accept a token after one answer while another INSTALLED still waits"),
    m("mut-addon-undone-end", ADDON, ADDON_CFG, { AnswerUndoesEnd: "TRUE" }, "AccessEndsFirst", "switch the add-on on with the answer to an INSTALLED during which it was switched off"),
    m("mut-addon-removed-status", ADDON, ADDON_CFG, { IgnoreRemovedStatus: "TRUE" }, "OnlyActiveWorks", "accept a page token while the add-on has the status DELETED"),
    m("mut-addon-never-opens", ADDON, ADDON_CFG, { NeverOpens: "TRUE" }, "SuccessOpens", "keep the tokens of a new installation closed after a success"),
    m("mut-fault-owner", FAULTS, FAULTS_CFG, { IgnoreOwner: "TRUE" }, "MatchingReadsOnly", "serve stale rates to a member"),
    m("mut-fault-target", FAULTS, FAULTS_CFG, { IgnoreTarget: "TRUE" }, "MatchingReadsOnly", "consume read lag on a different record"),
    m("mut-fault-retained", FAULTS, FAULTS_CFG, { KeepConsumed: "TRUE" }, "ConsumptionBound", "retain a control after its final occurrence"),
    m("mut-fault-caller", FAULTS, FAULTS_CFG, { IgnoreCaller: "TRUE" }, "MatchingReadsOnly", "deliver a fault aimed at one caller to the other"),
    m("mut-iter-yield-skipped", ITER, ITER_CFG, { YieldSkipped: "TRUE" }, "SkippedNeverYielded", "yield a page that failed its number or empty-page check"),
    m("mut-iter-miss-nonadjacent", ITER, ITER_CFG, { AdjacentOnly: "TRUE" }, "RepeatedNeverAccepted", "compare only with the preceding page"),
    m("mut-iter-notify-safety", ITER, ITER_CFG, { NotifySafety: "TRUE" }, "SafeLimitNeverNotifiesTruncated", "call onTruncated on a safety failure"),
    m("mut-iter-unbounded-seen", ITER, ITER_CFG, { UnboundedSeen: "TRUE" }, "SeenBounded", "ignore the safety cap for a larger caller limit"),
    m("mut-iter-truncate-at-cap", ITER, ITER_CFG, { TruncateAtCap: "TRUE" }, "EndIsTruthful", "report truncation instead of a page-limit failure at the safety cap"),
    m("mut-iter-wrong-first", ITER, ITER_CFG, { WrongFirstSeen: "TRUE" }, "FirstSeenAccurate", "report the previous page for a non-adjacent repeat"),
    m("mut-iter-extra-request", ITER, ITER_CFG, { ExtraRequest: "TRUE" }, "RequestsWithinLimit", "read one page past the selected limit"),
    m("mut-batch-missing-create-id", BATCH, BATCH_CFG, { AcceptMissingId: "TRUE" }, "OutcomeIsTruthful", "report success for a POST create without its required ID"),
    m("mut-batch-resend-429", BATCH, BATCH_CFG, { ResendWrite429: "TRUE" }, "WriteSentOnce", "AM-4 reverted: a write answered 429 waits and is sent again"),
    m("mut-batch-reply-rejected", BATCH, BATCH_CFG, { ReplyIsRejected: "TRUE" }, "OutcomeIsTruthful", "AM-4 reverted: a write answered 429 or another 4xx is reported as rejected"),
    m("mut-batch-delay-stop", BATCH, BATCH_CFG, { KeepGoingOnUnknown: "TRUE" }, "UnknownStopsBatch", "leave the stop signal clear when reporting an unknown write"),
    m("mut-batch-resend-unknown", BATCH, BATCH_CFG, { ResendUnknown: "TRUE" }, "ReadsResentOnlyAfter429", "send a row again after an unknown outcome"),
    m("mut-batch-apply-twice", BATCH, BATCH_CFG, { ResendUnknown: "TRUE" }, "AppliedAtMostOnce", "the same, seen as a duplicate write"),
    m("mut-batch-resend-refused", BATCH, BATCH_CFG, { ResendRefused: "TRUE" }, "ReadsResentOnlyAfter429", "send a row again after any 4xx"),
    m("mut-batch-resend-current", BATCH, BATCH_CFG, { ResendCurrent: "TRUE" }, "CurrentSentOnce", "send a write that does not name its record again after Clockify's own refusal"),
    m("mut-batch-resend-hourly", BATCH, BATCH_CFG, { ResendHourly: "TRUE" }, "ReadsResentOnlyAfter429", "send a write again after a refusal that names an hourly limit"),
    m("mut-batch-line-overtakes", BATCH, BATCH_CFG, { LineOvertakes: "TRUE" }, "LinesInOrder", "send the delete of an invoice line before the earlier one of that invoice has its result"),
    m("mut-batch-line-after-lost", BATCH, BATCH_CFG, { LineAfterLost: "TRUE" }, "LinesInOrder", "send the delete of an invoice line after an earlier one of that invoice that was not applied"),
    m("mut-batch-unbounded-waits", BATCH, BATCH_CFG, { UnboundedWaits: "TRUE" }, "ReadsResentOnlyAfter429", "wait for a rate limit without a limit"),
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
    m("mut-ask-act-without-yes", CONFIRM, ASK_CFG, { MUT_ActWithoutYes: "TRUE" }, "WriteNeedsYes", "result.ts runs the write after a no"),
    m("mut-ask-no-keeps-token", CONFIRM, ASK_CFG, { MUT_NoKeepsToken: "TRUE" }, "NoUsesUpToken", "result.ts answers a no without consuming the token"),
    m("mut-ask-reply-unchecked", CONFIRM, ASK_CFG, { MUT_ReplyUnchecked: "TRUE" }, "NothingSentIsTruthful", "result.ts ignores that its consume did not find the token: after a yes to a second question, the reply to a no says that nothing was sent"),
    m("mut-verification-slots", VERIFY_KEY, VERIFY_CFG, { IgnoreSlots: "TRUE" }, "ProbeSlotBound", "start a fifth key probe"),
    m("mut-duplicate-probe", VERIFY_KEY, VERIFY_CFG, { DuplicateProbe: "TRUE" }, "SingleFlight", "probe a fingerprint that already has a pending verification"),
    m("mut-positive-cache", VERIFY_KEY, VERIFY_CFG, { IgnorePositiveCache: "TRUE" }, "PositiveCacheHit", "probe before positive verdict expiry"),
    m("mut-negative-cache", VERIFY_KEY, VERIFY_CFG, { IgnoreNegativeCache: "TRUE" }, "NegativeCacheHit", "probe during the negative TTL"),
    m("mut-verdict-capacity", VERIFY_KEY, VERIFY_CFG, { IgnoreCacheSize: "TRUE" }, "VerdictCacheBound", "omit oldest verdict eviction"),
    m("mut-grace-at-start", VERIFY_KEY, VERIFY_CFG, { UseStartTime: "TRUE" }, "GraceAtCompletion", "measure grace before awaiting the probe"),
    m("mut-verification-crowd", VERIFY_KEY, VERIFY_CFG, { IgnoreCrowd: "TRUE" }, "UnverifiedBound", "let any number of requests wait for a verdict"),
    m("mut-verification-drop-turn", VERIFY_KEY, VERIFY_CFG, { DropTurn: "TRUE" }, "TurnsPassOn", "free the slot at the end of a probe and leave the next check waiting"),
    m("mut-verification-free-turn", VERIFY_KEY, VERIFY_CFG, { FreePassedTurn: "TRUE" }, "ProbeSlotBound", "count the slot as free although the next check took it"),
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
    m("mut-write-ignore-applied", RECOVERY, RECOVERY_CFG, { IgnoreApplied: "TRUE" }, "DispatchedWriteRecovery",
        "report a call whose earlier write stays applied as an ordinary failure that can be repeated"),
    m("mut-write-repeat-used-token", RECOVERY, RECOVERY_CFG, { RepeatUsedToken: "TRUE" }, "DispatchedWriteRecovery",
        "result.ts offerNewPreview removed (d6915251d reverted): a confirmed call that applied nothing offers itself again with its used token"),
    m("mut-write-preview-always", RECOVERY, RECOVERY_CFG, { PreviewAlways: "TRUE" }, "DispatchedWriteRecovery",
        "result.ts offerNewPreview without the retryable check: a write that may have applied reads as not applied"),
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
    m("mut-sdk-trust-stream-error", SDK, "sdk/sdk-full.cfg", { MUT_TrustStreamError: "TRUE", MethodChoices: '{"POST"}' }, "ForeignErrorKeepsStatus", "use a stream exception that claims a verified 429 instead of the outer 2xx"),
    m("mut-sdk-invalid-utf8", SDK, "sdk/sdk-full.cfg", { MUT_AllowBadUtf8: "TRUE", MethodChoices: '{"POST"}' }, "StrictDecodeKeepsStatus", "accept invalid UTF-8 after replacement"),
    m("mut-sdk-accept-raw-error", SDK, "sdk/sdk-full.cfg", { MUT_AcceptRawFailure: "TRUE", MethodChoices: '{"POST"}' }, "RawErrorInspected", "accept a failed raw Response as a successful ID-less write"),
    m("mut-sdk-disable-create-id", SDK, "sdk/sdk-full.cfg", { MUT_DisableCreateId: "TRUE", MethodChoices: '{"POST"}' }, "CreateIdChecked", "allow false to suppress the required create ID"),
    m("mut-sdk-ignore-extractor", SDK, "sdk/sdk-full.cfg", { MUT_IgnoreExtractor: "TRUE", MethodChoices: '{"POST"}' }, "CreateIdChecked", "ignore a valid custom create ID"),
    m("mut-sdk-no-composed-deadline", SDK, "sdk/sdk-full.cfg", { MUT_NoComposedDeadline: "TRUE", MethodChoices: '{"DELETE"}' }, "ComposedAttemptBounded", "stop the standalone deadline before inspecting a retryable 429"),
    m("mut-sdk-opt-in-post", SDK, "sdk/sdk-full.cfg", { MUT_OptInAllWrites: "TRUE", MethodChoices: '{"POST"}' }, "NoUnsafeRedispatch",
        "executeRequest drops isRetryableMutation: retryMutationMethods repeats a harmless-class POST"),
    m("mut-sdk-opt-in-patch", SDK, "sdk/sdk-deep.cfg", { MUT_OptInAllWrites: "TRUE", MethodChoices: '{"PATCH"}' }, "NoUnsafeRedispatch",
        "executeRequest drops isRetryableMutation: retryMutationMethods repeats a harmless-class PATCH"),
    m("mut-sdk-ignore-repeat-class", SDK, "sdk/sdk-full.cfg", { MUT_IgnoreRepeatClass: "TRUE" }, "NoUnsafeRedispatch",
        "AM-4 reverted in executeRequest: retryMutationMethods alone makes a PUT or DELETE repeatable, without harmless-write evidence"),
    m("mut-sdk-resend-429", SDK, "sdk/sdk-full.cfg", { MUT_GRetry429: "TRUE" }, "WriteSentAtMostOnce",
        "AM-4 reverted in the generated loop: an opted-in PUT or DELETE answered 429 is sent again"),
    m("mut-composed-resend-429", SDK, "sdk/sdk-full.cfg", { MUT_CRetry429: "TRUE" }, "AtMostOneApplication",
        "AM-4 reverted in the composed loop: a PUT or DELETE answered 429 is sent again and applies twice"),
    m("mut-sdk-resend-5xx", SDK, "sdk/sdk-full.cfg", { MUT_GRetry5xx: "TRUE" }, "UncertainStopsWrites",
        "send a write again after a server failure"),
    m("mut-composed-resend-5xx", SDK, "sdk/sdk-full.cfg", { MUT_CRetry5xx: "TRUE" }, "NoUnsafeRedispatch",
        "use the configured 5xx status list for a write"),
    m("mut-sdk-apply-twice", SDK, "sdk/sdk-full.cfg", { MUT_CRetry5xx: "TRUE" }, "AtMostOneApplication",
        "apply both the write with a lost answer and its retry"),
    m("mut-sdk-resend-io", SDK, "sdk/sdk-full.cfg", { MUT_GRetryIO: "TRUE" }, "NoUnsafeRedispatch",
        "retry a generated write in the transport catch"),
    m("mut-sdk-resend-connect", SDK, "sdk/sdk-full.cfg", { MUT_RetryConnect: "TRUE" }, "NoUnsafeRedispatch",
        "use a proven connect failure as permission to resend a write"),
    m("mut-composed-resend-io", SDK, "sdk/sdk-full.cfg", { MUT_CRetryIO: "TRUE" }, "UncertainStopsWrites",
        "enter the composed retry delay after an I/O failure on a write"),
    m("mut-sdk-resend-timeout", SDK, "sdk/sdk-full.cfg", { MUT_RetryTimeout: "TRUE" }, "UncertainStopsWrites",
        "the generated catch retries a timed-out write"),
    m("mut-sdk-resend-oversized", SDK, "sdk/sdk-full.cfg", { MUT_RetryOversized: "TRUE" }, "UncertainStopsWrites",
        "send a write again when the response exceeds the byte limit"),
    m("mut-sdk-resend-decode", SDK, "sdk/sdk-full.cfg", { MUT_RetryDecode: "TRUE" }, "UncertainStopsWrites",
        "retry an undecodable successful write"),
    m("mut-sdk-resend-missing-id", SDK, "sdk/sdk-full.cfg", { MUT_RetryMissingId: "TRUE" }, "UncertainStopsWrites",
        "repeat a create whose answer has no usable ID"),
    m("mut-sdk-readback-resends", SDK, "sdk/sdk-full.cfg", { MUT_ReadbackResends: "TRUE" }, "UncertainStopsWrites",
        "dispatch another write after two empty marker searches"),
    m("mut-sdk-readback-third", SDK, "sdk/sdk-full.cfg", { MUT_ReadbackThird: "TRUE" }, "ReadbackBound",
        "confirm the second absence with a third lookup"),
    m("mut-sdk-disabled-429", SDK, "sdk/sdk-full.cfg", { MUT_IgnoreStatusPolicy: "TRUE" }, "ComposedRespectsPolicy",
        "repeat a harmless write after a 429 when the policy's statuses exclude 429"),
    m("mut-sdk-borrow-opt-in", SDK, "sdk/sdk-full.cfg", { MUT_UseComposedOptIn: "TRUE" }, "GeneratedRespectsPolicy",
        "let a composed method choice enable an unrequested generated retry"),
    m("mut-sdk-skip-confirm", SDK, "sdk/sdk-full.cfg", { MUT_SkipConfirm: "TRUE" }, "ReadbackOrder",
        "return absent before waiting for the second marker search"),
    m("mut-sdk-429-definite", SDK, "sdk/sdk-full.cfg", { MUT_RateLimitIsDefinite: "TRUE" }, "WriteOutcomeSound",
        "AM-4 reverted in errors.ts classifyWriteOutcome: a 429 is definitely-failed"),
    m("mut-sdk-error-reply-definite", SDK, "sdk/sdk-full.cfg", { MUT_ErrorReplyIsDefinite: "TRUE" }, "WriteOutcomeSound",
        "AM-4 reverted in errors.ts classifyWriteOutcome: a complete 4xx reply is definitely-failed"),
    m("mut-sdk-incomplete-definite", SDK, "sdk/sdk-full.cfg", { MUT_IncompleteIsDefinite: "TRUE" }, "RefusalEvidence",
        "treat an interrupted HTTP error body as proof of refusal"),
    m("mut-sdk-missing-id-definite", SDK, "sdk/sdk-full.cfg", { MUT_MissingIdIsDefinite: "TRUE" }, "RefusalEvidence",
        "treat a missing create ID as proof the request failed"),
    m("mut-sdk-ignore-prior-mark", SDK, "sdk/sdk-full.cfg", { MUT_IgnorePriorMark: "TRUE" }, "RefusalEvidence",
        "ignore prior uncertainty on a previously marked error"),
    m("mut-strict-json-success", SDK, "sdk/sdk-full.cfg", { MUT_StrictJsonReturnsText: "TRUE" }, "StrictDecodeKeepsStatus",
        "parseBody returns malformed or mislabelled JSON as a typed success"),
    m("revert-sdk-24", SDK, "sdk/sdk-full.cfg", { REVERT_StrictReadDropsStatus: "TRUE" }, "BodyCutKeepsStatus",
        "SDK-24 fix and the 2xx-cut fix reverted: an interrupted 2xx body read surfaces its bare transport error"),
    m("revert-strict-cut-decode", SDK, "sdk/sdk-full.cfg", { REVERT_StrictCutIsDecodeError: "TRUE" }, "BodyCutKeepsStatus",
        "2xx-cut fix reverted in strict decoding: parseBody reads the body inside the JSON.parse try, so a cut reads as an answer that is not JSON"),
    m("mut-body-cut-definite", SDK, "sdk/sdk-full.cfg", { MUT_BodyCutIsDefinite: "TRUE" }, "WriteOutcomeSound",
        "errors.ts classifyWriteOutcome reads a connection error's 2xx status as an answer and calls the cut write definitely-failed"),
    m("mut-body-cut-retries-post", SDK, "sdk/sdk-full.cfg", { MUT_BodyCutRetriesPost: "TRUE" }, "NoUnsafeRedispatch",
        "request.ts retries a POST whose 2xx body was cut"),
    m("mut-sent-failure-never-sent", SDK, "sdk/sdk-full.cfg", { MUT_SentFailureIsNeverSent: "TRUE" }, "WriteOutcomeSound",
        "request.ts NEVER_CONNECTED_CODES also lists a failure after the request was sent, such as ECONNRESET"),
    m("mut-body-cut-retries-write", SDK, "sdk/sdk-full.cfg", { MUT_BodyCutRetriesWrite: "TRUE" }, "BodyCutEndsWrite",
        "request.ts consume catch rethrows a write's 2xx body-read failure into the retry branch: an opted-in PUT or DELETE the server answered 2xx is sent again"),
    m("mut-timeout-ignores-unsent-mark", SDK, "sdk/sdk-full.cfg", { MUT_TimeoutIgnoresUnsentMark: "TRUE" }, "WriteOutcomeSound",
        "request.ts timer latches NOT_SENT without the pacer's mark on the attempt: a write that was sent and then timed out reads definitely failed"),
    m("mut-timeout-retries-answered-write", SDK, "sdk/sdk-full.cfg", { MUT_TimeoutRetriesAnsweredWrite: "TRUE" }, "BodyCutEndsWrite",
        "request.ts catch retries a write whose attempt was answered 2xx when its timeout wins while an afterResponse hook still runs: an opted-in PUT or DELETE the server applied is sent again"),
    m("mut-body-timeout-retries-write", SDK, "sdk/sdk-full.cfg", { MUT_BodyTimeoutRetriesWrite: "TRUE" }, "BodyCutEndsWrite",
        "request.ts catch retries a write whose attempt was answered 2xx when its timeout wins while consume reads the body: an opted-in PUT or DELETE the server applied is sent again"),
    m("revert-sdk-34", SDK, "sdk/sdk-full.cfg", { REVERT_LateResponseLeaks: "TRUE" }, "AbandonedResponseIsReleased",
        "SDK-34 fix reverted: the composed send omits discardBody on a late response"),
    m("revert-sdk-34-generated", SDK, "sdk/sdk-full.cfg", { REVERT_GenLateResponseLeaks: "TRUE" }, "AbandonedResponseIsReleased",
        "SDK-34 fix reverted in the generated runtime: dispatchTemplate passes no onAbandoned to abortable()"),
    m("mut-idem-post", SDK, "sdk/sdk-full.cfg", { MUT_IdemKeyRetriesPost: "TRUE" }, "NoUnsafeRedispatch",
        "enable retries for POST carrying Idempotency-Key"),
    m("mut-composed-budget", SDK, "sdk/sdk-full.cfg", { MUT_ComposedIgnoresBudget: "TRUE" }, "RetryBudget",
        "runWithRetries counts its own retries instead of spending the call's one RepeatBudget"),
    m("revert-status-list-not-final", SDK, "sdk/sdk-full.cfg", { REVERT_StatusListNotFinal: "TRUE" }, "UnlistedStatusEndsCall",
        "82bdc5a99 reverted: runWithRetries leaves the budget open after a status outside retryableStatusCodes, and the loop of the client repeats a 429 that the policy does not list"),
    m("revert-check-not-marked", SDK, "sdk/sdk-full.cfg", { REVERT_CheckNotMarked: "TRUE" }, "RefusalEvidence",
        "d69a8b27f reverted: beforeFirstAttempt puts no NOT_SENT on a failed check of the call, so a write that was never sent is reported as unknown"),
    m("revert-queue-full-not-marked", SDK, "sdk/sdk-full.cfg", { REVERT_QueueFullNotMarked: "TRUE" }, "RefusalEvidence",
        "d69a8b27f reverted: dispatchTemplate withdraws the mark of a pacer with a full queue, so a write that was never sent is reported as possibly committed"),
    m("mut-composed-post", SDK, "sdk/sdk-full.cfg", { MUT_ComposedAllowsPost: "TRUE" }, "NoUnsafeRedispatch",
        "accept POST in mergeRetryPolicy and in the composed method check"),
    m("mut-dispatch-after-abort", SDK, "sdk/sdk-full.cfg", { MUT_IgnoreAbort: "TRUE" }, "NoDispatchAfterAbort",
        "omit the signal check before calling the transport after beforeRequest"),
    m("mut-follow", SDK, "sdk/sdk-full.cfg", { MUT_FollowRedirects: "TRUE" }, "AuthStaysOnTrustedOrigin",
        "request.ts redirect 'follow' + authenticated-boundary-fetch.ts check removed"),
    m("mut-no-host-check", SDK, "sdk/sdk-full.cfg", { MUT_NoHostCheck: "TRUE" }, "AuthStaysOnTrustedOrigin",
        "validatedBaseUrl (request.ts) and validateClockifyBaseUrl (authenticated-boundary-fetch.ts) removed"),
    m("mut-no-clone", SDK, "sdk/sdk-full.cfg", { MUT_DispatchTemplateNoClone: "TRUE" }, "ReplayIsComplete",
        "runAttempts dispatches the composed template itself and cannot clone it for the next attempt"),
    m("mut-statusless-definite", SDK, "sdk/sdk-full.cfg", { MUT_StatuslessIsDefinite: "TRUE" }, "WriteOutcomeSound",
        "errors.ts `if (status == null) return \"definitely-failed\"`"),
    m("revert-F1", SDK, "sdk/sdk-full.cfg", { REVERT_F1: "TRUE" }, "BlockedRedirectIsTerminal",
        "F1 fix reverted: executeRequest no longer treats a blocked redirect as terminal"),
    m("revert-F1-residual", SDK, "sdk/sdk-full.cfg", { REVERT_F1_RESIDUAL: "TRUE" }, "BlockedRedirectIsTerminal",
        "F1 residual fix reverted: no BLOCKED_REDIRECT latch; timeoutInSeconds fires while an async onError hook runs after the 3xx"),
    m("revert-sdk-9", SDK, "sdk/sdk-full.cfg", { REVERT_ErrorBodyDropsStatus: "TRUE" }, "ErrorBodyKeepsStatus",
        "parseBody rejects before errorForResponse can retain the received status"),
    m("mut-body-signal-detached", SDK, "sdk/sdk-full.cfg", { MUT_BodySignalDetached: "TRUE" }, "AbortCancelsPassthroughBody",
        "request.ts timed attempt sent with `signal: controller.signal` only (fbfa7d55 reverted): after headers, a caller abort no longer cancels a client.fetch() body read"),
    m("mut-ambiguous-resend-429", AMBIG, AMBIG_CFG, { ResendAfter429: "TRUE" }, "NoBlindResend",
        "a write answered with a 429 of another body than Clockify's own refusal is sent again without a read-back"),
    m("mut-ambiguous-own429-applies", AMBIG, AMBIG_CFG, { RefusalMayApply: "TRUE" }, "NoDuplicateApplication",
        "runWrite's resend after Clockify's own 429 rests on the measured refusal: were that answer to apply the write, the resend would duplicate it"),
    m("mut-ambiguous-trust-first-absence", AMBIG, AMBIG_CFG, { TrustFirstAbsence: "TRUE" }, "NoDuplicateApplication",
        "plan apply resends after one empty search, before lag.confirmedAbsent waits out the visibility lag"),
    m("mut-ambiguous-separate-budgets", AMBIG, AMBIG_CFG, { SeparateBudgets: "TRUE" }, "ReadBudgetBounded",
        "the generated and composed loops each keep a counter and the inner one restarts per outer attempt"),
    m("mut-ambiguous-reply-refusal", AMBIG, AMBIG_CFG, { ReplyIsRefusal: "TRUE" }, "OutcomeTruthful",
        "AM-4 reverted: a write answered 429 or another 4xx is reported as never applied"),
    m("mut-ambiguous-last-reply", AMBIG, AMBIG_CFG, { LastReplyDecides: "TRUE" }, "OutcomeTruthful",
        "runAttempts does not mark what ends the call: an attempt of a harmless write applied it, the last one got Clockify's own refusal, and the call is reported as never applied"),
    m("mut-ambiguous-hidden-absent", AMBIG, AMBIG_CFG, { HiddenIsAbsent: "TRUE" }, "NoDuplicateApplication",
        "readBackChange calls an update not applied whose effect a read does not show, such as the since of the same rate, and plan apply sends it again"),
    m("mut-ambiguous-hidden-failed", AMBIG, AMBIG_CFG, { HiddenIsAbsent: "TRUE" }, "OutcomeTruthful",
        "after that false absence the plan reports as not applied an update that Clockify applied"),
    m("mut-shared-pending-once", SHARED, SHARED_CFG, { PendingCheckedOnce: "TRUE" }, "LiveOwnerKept",
        "settleOutcome looks for a pending record before its first round only: the second round settles the live reservation of another worker"),
    m("mut-shared-false-failed", SHARED, SHARED_CFG, { PendingCheckedOnce: "TRUE" }, "FailedIsTruthful",
        "the second round marks the reservation of another worker as failed, and Clockify then applies the write of that worker"),
    links("core-template", "core keeps template", "AbortReachesTransport", "dispatchTemplate omits the template from keepAbortable"),
    links("core-sent", "core keeps sent", "AbortReachesTransport", "dispatchTemplate omits the attempt from keepAbortable"),
    links("property-request", "passthrough keeps property request", "AbortReachesTransport", "client.fetch() keeps no property Request"),
    links("input", "passthrough keeps input", "AbortReachesTransport", "client.fetch() drops a Request input"),
    links("composed-template", "composed keeps template", "AbortReachesTransport", "composed keepAbortable omits the template"),
    links("composed-sent", "composed keeps sent", "AbortReachesTransport", "composed keepAbortable omits the attempt"),
    links("composed-input", "composed keeps input", "AbortReachesTransport", "the composed retry loop drops a Request input"),
    links("single-input", "composed single keeps input", "AbortReachesTransport", "the composed single path drops a Request input"),
    links("single-caller", "composed single keeps caller", "AbortReachesTransport", "the composed single path drops the caller signal of a URL call"),
    links("core-copy", "core keeps copy", "RetriedBodySurvives", "the generated loop drops latestClone during an attempt or backoff"),
    links("composed-copy", "composed keeps copy", "RetriedBodySurvives", "the composed loop drops latestClone during an attempt or backoff"),
    links("composed-eager", "composed keeps preflight", "RetriedBodySurvives", "a composed preflight clone is orphaned while beforeRequest runs"),
    links("retry-cancel", "cancel is not awaited", "NeverWaitsOnCaller", "a retry waits for the body it discards to cancel"),
    links("void-cancel", "void cancel is not awaited", "NeverWaitsOnCaller", "a call that returns nothing waits for its body to cancel"),
    links("held-response", "map does not hold the response", "NeverWaitsOnCaller", "the links are keyed so that they hold the Response"),
    links("early-response", "releases unused upload on success", "UploadIsFreed", "clear pending before cleanup when the server answers before reading an upload"),
    links("core-release", "core releases replay", "UploadIsFreed", "the generated loop never releases its replay copies"),
    links("composed-release", "composed releases replay", "UploadIsFreed", "the composed loop never releases its replay copies"),
    links("core-release-pending", "core releases pending", "UploadIsFreed", "the generated loop leaves its pending upload open"),
    links("composed-release-pending", "composed releases pending", "UploadIsFreed", "the composed loop leaves its pending upload open"),
    links("composed-release-preflight", "composed releases preflight", "UploadIsFreed", "an abort during beforeRequest leaves the preflight upload open"),
    links("strong-map", "map is weak", "NothingOutlivesTheBody", "the links are kept in a Map"),
    layer("layer-core-eager", LINKS, LINKS_CFG, { Broken: '{"core preflights"}' }, "RetriedBodySurvives",
        "without generated preflight, nextRequest makes the same retained copy synchronously"),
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
    m("mut-undoes-used", COMPOSE, "sdk/compose-ambiguous.cfg", { MUT_UndoesUsed: "TRUE" }, "UsedRecordStays",
        "compose.ts rollback() ignores `keep`: the client of a project that may exist is deleted, and the project loses it"),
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
        "http-main.ts wait for `handlers.idle()` in closeServer removed (or handlers.enter()): a peer disconnect lets server.close resolve while the handler still runs"),
    m("mut-local-deadline-first", DRAIN, "mcp/drain-current.cfg", { MUT_LocalDeadlineFirst: "TRUE" }, "AdmittedRequestsDrain",
        "assumption A6 broken: closeServer's own SHUTDOWN_DEADLINE_MS timer fires before the process.exit(1) deadline"),
    m("mut-no-last-cut", DRAIN, "mcp/drain-current.cfg", { MUT_NoLastCut: "TRUE" }, "IdleDrainEnds",
        "http-main.ts closeServer waits for `closed` without LAST_CONNECTIONS_MS: a client with half a header or a kept socket holds the drain until the deadline"),
    m("mut-no-body-cut", DRAIN, "mcp/drain-current.cfg", { MUT_NoBodyCut: "TRUE" }, "IdleDrainEnds",
        "http-main.ts closeServer without LAST_BODIES_MS: a client that never sends the rest of an accepted body holds the drain until the deadline"),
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
    a("testkit/addon.mjs", "Dispatch and Timeout bound loopback and in-process delivery", [
        "if (!Number.isSafeInteger(dispatchTimeoutMs) || dispatchTimeoutMs < 1 || dispatchTimeoutMs > maxDispatchTimeoutMs) {",
        "const controller = new AbortController();",
        "const { signal } = controller;",
        "const timeout = handler ? Promise.withResolvers() : undefined;",
        "const dispatchTimer = setTimeout(() => {",
        "const error = timedOut(request, call);",
        "controller.abort(error);",
        "timeout?.reject(error);",
        "}, dispatchTimeoutMs);",
        "if (!handler) return await fetch(request, { signal });",
        "const deliveryRequest = new Request(request, { signal });",
        "const delivery = Promise.resolve(handler(deliveryRequest)).then(result => {",
        "if (deliveryRequest.signal.aborted) {",
        "releaseDelivery(result);",
        "throw deliveryRequest.signal.reason;",
        "return await Promise.race([delivery, timeout.promise]);",
        "} finally {",
        "clearTimeout(dispatchTimer);",
    ]),
    a("testkit/addon.mjs", "A token works from the answer to its own INSTALLED until the add-on is switched off or removed (Works, Dispatch, Finish, Expire)", [
        "return credential?.exp > seconds() ? credential : undefined;",
        "get subscriptions() { return status === \"ACTIVE\" ? installation.hooks : []; },",
        "const issued = { paths, hooks, calls: new Set(), failed: false, removed: false };\n        return Object.assign(issued, { authToken: installationToken(issued) });",
        "let installation = issueInstallation();",
        "let status = \"ACTIVE\";",
        "const unusual = own => own.calls.size ? \"while the add-on handles INSTALLED\" : own.removed ? removedAddon : own.failed ? failedInstall :\n" +
            "        own !== installation || status === \"DELETED\" ? removedAddon : status === \"INACTIVE\" ? \"while the add-on is inactive\" : undefined;",
        "const when = unusual(own);\n        if (!when) return undefined;",
        "const { kind, bearer } = credential, inactive = closed(credential);\n        if (inactive) return inactive;",
        "const inactive = closed(credential);\n        if (inactive) return inactive;",
        "if (type === \"INSTALLED\" && (status === \"DELETED\" || !tokens.read(installation.authToken))) {",
        "installation = issueInstallation();",
        "const target = installation;",
        "case \"SETTINGS_UPDATED\": return send();",
        "if (status !== \"DELETED\") status = payload.status;\n                for (const call of target.calls) call.status = payload.status;\n                return send();",
        "status = \"DELETED\";\n                target.removed = true;\n                return send();",
        "target.calls.add(call);\n                target.failed = false;",
        "result = await send();",
        "target.calls.delete(call);\n                    target.failed = !result?.ok;",
        "if (result?.ok && target === installation && !target.removed && tokens.read(target.authToken)) {",
        "if (call.status !== \"INACTIVE\") status = \"ACTIVE\";\n                        else if (status === \"DELETED\") status = \"INACTIVE\";",
        "...(timezone !== undefined && { timezone }) }, { user, role }, installation);",
    ]),
    a("testkit/emulator-faults.mjs", "Stored binds a waiting control. Take consumes only matching reads from the aimed caller", [
        "const maxFaults = 100;",
        "const maxOccurrences = 10_000;",
        "bounded(remaining, 1, maxOccurrences, \"remaining\");",
        "return { ...count, resource, status: status ?? 404, target: { kind: \"next\" } };",
        "return { ...count, resource: \"projects\", target: { kind: \"next\" } };",
        "const aimed = (fault, caller) => fault.caller === \"any\" || fault.caller === caller;",
        "if (!aimed(fault, caller)) return false;",
        "return (fault.kind !== \"stale-rates\" || role === \"owner\") && fault.target.kind === \"written\" &&",
        "action === fault.resource + \".get\" && prepared?.id === fault.target.id;",
        "bounded(queue.length + 1, 1, maxFaults, \"Queued faults\");",
        "queue.push(control(fault));",
        "const index = queue.findIndex(fault => matches(fault, action, prepared, page, role, caller));",
        "if (index < 0) return none;",
        "if (--fault.remaining === 0) queue.splice(index, 1);",
        "if (!queue.length || !row?.id) return;",
        "const waiting = kind => queue.find(f => f.kind === kind && f.resource === resource && f.target.kind === \"next\");",
        "if (lag) lag.target = { kind: \"written\", id: row.id };",
        "const rates = previous && waiting(\"stale-rates\");",
        "if (rates) rates.target = { kind: \"written\", id: row.id, previous };",
    ]),
    a("scripts/sdk-codegen/emitter.mjs", "ExpectsId comes from the operation spec", [
        "if (operation.expectsId) lines.push(\"    expectsId: true,\");",
    ]),
    a("mcp/src/http-auth.ts", "remember: bounded verdict caches", [
        "cache.delete(fingerprint);\n    if (cache.size >= max) cache.delete(cache.keys().next().value!);\n    cache.set(fingerprint, until);",
    ]),
    a("mcp/src/http-auth.ts", "probeKey and keyVerifier: key-only verification, caching and bounded fallback", [
        'const MAX_VERIFICATIONS = 4;',
        "const NEGATIVE_TTL_MS = 30_000;\nconst VERIFICATION_GRACE_MS = 60_000;",
        'const url = "https://api.clockify.me/api/v1/user";',
        "case 200:\n                return { status: 200 };\n            case 401:\n                return { status: 401 };",
        "const full = () => running >= MAX_VERIFICATIONS;",
        "if (!full()) {\n            running += 1;\n            return true;",
        "waiting.delete(start);\n                resolve(false);\n            }, KEY_PROBE_TIMEOUT_MS);\n            waiting.add(start);",
        'if (!(await turn())) return { status: 503, retryAfter: "1" };',
        "const verdict = await probeKey(key);\n            const [next] = waiting;\n            if (next) next();\n            else running -= 1;",
        'if (freshUntil !== undefined && freshUntil > performance.now()) return { status: 200 };',
        'if ((rejectedUntil.get(fingerprint) ?? 0) > performance.now()) return { status: 401 };',
        'const withinGrace = () => freshUntil !== undefined && performance.now() < freshUntil + VERIFICATION_GRACE_MS;',
        "const crowded = unverified >= maxUnverified;",
        "if ((crowded || probes.full()) && withinGrace()) return { status: 200 };\n        if (crowded) return",
        "unverified += 1;\n        try {",
        "return await (pending.get(fingerprint) ?? check(fingerprint, key, withinGrace));\n        } finally {\n            unverified -= 1;",
        'remember(verifiedUntil, fingerprint, performance.now() + ttlSeconds * 1_000, maxVerdicts);',
        "else if (verdict.status === 401) {\n                verifiedUntil.delete(fingerprint);",
        'remember(rejectedUntil, fingerprint, performance.now() + NEGATIVE_TTL_MS, maxVerdicts);',
        "else if (withinGrace()) {\n                return { status: 200 }",
        "}).finally(() => pending.delete(fingerprint));\n        pending.set(fingerprint, verification);",
        'options.verificationTtlSeconds ?? DEFAULT_VERIFICATION_TTL_SECONDS,',
        "setInterval(() => {\n                    tokens.pruneExpired();\n                }, TOKEN_PRUNE_INTERVAL_MS);\n                timer.unref();",
        'const binding = fingerprint + ":" + workspaceId;',
        'tokens.forBinding(binding,', '}, fingerprint);',
        "const verdict = await verifyKey(fingerprint, key);\n                    switch (verdict.status)",
        "case 401:\n                            return Response.json",
    ]),
    a("mcp/src/orchestration/confirmation.ts", "Only pruneExpired remembers unused tokens. Consume and eviction delete without remembering (Request, Consume, Sweep, Remember)", [
        "this.pruneExpired();\n        const previewJson = requireCanonicalJson(preview);",
        "this.makeRoom(previewBytes, owner);",
        "this.tokens.set(key, stored);\n        this.totalBytes += previewBytes;",
        "const key = storageKey(binding, confirmToken);\n" +
            "        const stored = this.tokens.get(key);\n" +
            '        if (!stored) return this.expiredKeys.delete(key) ? { kind: "expired" } : { kind: "missing_or_used" };\n' +
            "        this.deleteStored(key, stored);\n        return this.verifyStored(stored, scope);",
        'if (this.now() >= stored.expiresAt) return { kind: "expired" };',
        "stored.toolName !== scope.toolName ||\n" +
            "            stored.workspaceId !== scope.workspaceId ||\n" +
            "            stored.risk !== scope.risk ||\n" +
            "            stored.businessArgsHash !== hashCanonical(scope.businessArgs)",
        'return { kind: "verified", preview: stored.preview };',
        "if (now < stored.expiresAt) continue;\n" +
            "            this.deleteStored(token, stored);\n" +
            "            this.expiredKeys.add(token);\n" +
            "            if (this.expiredKeys.size > this.maxEntries) this.expiredKeys.delete(this.expiredKeys.values().next().value!);",
        "if (entries >= this.bindingEntries || (holder?.bytes ?? 0) + previewBytes > this.bindingBytes)",
        "while (this.tokens.size >= this.maxEntries || this.totalBytes + previewBytes > this.maxTotalBytes)",
        "candidate.tokens.size > heaviest.tokens.size ||\n" +
            "                    (candidate.tokens.size === heaviest.tokens.size && candidate.bytes > heaviest.bytes)",
        "(!evicted && entries >= heaviest.tokens.size)",
        "const oldest = heaviest.tokens.values().next().value!;\n            this.deleteStored(oldest, this.tokens.get(oldest)!);",
        "private deleteStored(token: string, stored: StoredConfirmation): void {\n" +
            "        if (!this.tokens.delete(token)) return;\n" +
            "        if (stored.owner !== undefined) {\n" +
            "            const holder = this.holders.get(stored.owner)!;\n" +
            "            holder.tokens.delete(token);\n" +
            "            holder.bytes -= stored.previewBytes;\n" +
            "            if (holder.tokens.size === 0) this.holders.delete(stored.owner);\n" +
            "        }\n" +
            "        this.totalBytes = Math.max(0, this.totalBytes - stored.previewBytes);\n" +
            "    }",
        "function storageKey(binding: string | undefined, token: string): string {\n    return JSON.stringify([binding, token]);\n}",
    ]),
    ...gen("GStart and GenMayRetry use the effective per-call options and manual redirects", [
        "const DEFAULT_MAX_RETRIES = retry.transport;",
        "const maxRetries = validateMaxRetries(requestOptions?.maxRetries ?? clientOptions.maxRetries ?? DEFAULT_MAX_RETRIES);",
        "const timeoutInSeconds = validateTimeout(requestOptions?.timeoutInSeconds ?? clientOptions.timeoutInSeconds);",
        "const retryMutationMethods = requestOptions?.retryMutationMethods ?? clientOptions.retryMutationMethods ?? retry.mutationDefault;",
        "assertNotAborted(requestOptions?.abortSignal);",
        'const init: RequestInit = { method: operation.method, headers, redirect: "manual", signal: requestOptions?.abortSignal ?? null };',
        'const readsWholeBody = operation.responseType !== "binary" && operation.responseType !== "mixed" && operation.responseType !== "void";',
    ]),
    ...gen("The write policy judges a write once, before its first attempt, and its refusal is marked as never sent. A call that began an attempt withdraws that mark from what it rejects with (PolicyRefuses)", [
        "await abortable(signal, () => policy(write));\n    assertNotAborted(signal);",
        "return await prepare();\n    } catch (error) {\n        if (!signal?.aborted || error !== abortReason(signal)) latch(error, NOT_SENT, true);\n        throw error;",
        'if (repeat !== "read" && operation.operationId !== undefined) {\n        await admitWrite(clientOptions, {',
        "const { template, options } = await beforeFirstAttempt(requestOptions?.abortSignal, () => prepareRequest(clientOptions, operation, requestOptions));",
        "return await executeRequest(",
        "Object.defineProperty(error, NOT_SENT, { value: false, configurable: false });",
        "const queueFull = winner === undefined && latched(timedAttempt, NOT_SENT) === true && latched(cause, NOT_SENT) === true;",
        'if (timedAttempt !== undefined && winner?.kind !== "timeout" && !queueFull) withdrawNotSent(winner?.kind === "caller" ? winner.reason : cause);',
        'const repeat = repeatClass({ method }, clientTokenType(clientOptions, requestOptions));\n    if (repeat !== "read") {',
        "await admitWrite(clientOptions, {",
        "await beforeFirstAttempt(effectiveSignal,",
    ]),
    ...gen("GErrorBodyReadFailed preserves HTTP context and marks incomplete error bodies", [
        "const rawResponse = toRawResponse(response);\n                if (!response.ok) {",
        'body = await parseBody(response, signal, "json", "tolerant");',
        "if (localBodyError(response, cause) &&",
        "(cause instanceof ClockifyApiTimeoutError || cause instanceof ResponseTooLargeError)) throw cause;",
        "latch(rawResponse, BODY_READ_FAILED, true);",
        "const error = errorForResponse(response.status, undefined, rawResponse);",
        'Object.defineProperty(error, "cause", { value: cause, writable: true, configurable: true });',
        "if (response.status === 404 && body === undefined && operation.emptyNotFoundIsAmbiguous === true) {",
        "latch(rawResponse, Symbol.for(\"@apet97/clockify115-sdk.ambiguousWrite\"), true);",
        "throw errorForResponse(response.status, body, rawResponse);",
    ]),
    ...gen("GBodyReadFailed preserves status on the connection error", [
        "data = await parseBody(response, signal, operation.responseType, requestOptions?.jsonDecoding ?? (asksForFile(operation.body) ? \"tolerant\" : undefined));",
        "throw bodyReadFailure(response, rawResponse, cause);",
        "Object.defineProperty(rawResponse, \"expectsId\", { value: operation.expectsId === true });",
        "const bodyErrors = new WeakMap<Response, unknown>();",
        "bodyErrors.set(response, error);",
        "return cause !== undefined && bodyErrors.get(response) === cause;",
        "if (localBodyError(response, cause)) {",
        "if (cause instanceof TypeError) {",
        "return new ClockifyResponseDecodeError({ message: \"Invalid UTF-8 response\", statusCode: response.status, rawResponse, cause });",
        "return cause;",
        "latch(rawResponse, BODY_READ_FAILED, true);",
        'const error = new ClockifyConnectionError({ message: "The response body could not be read" + detail, statusCode: response.status, rawResponse, cause });',
        "latch(error, BODY_READ_FAILED, true);\n    return error;",
    ]),
    ...gen("WrapCause keeps final errors, redirects and size failures intact", [
        "throw nameRequest(callFailure(cause, requestOptions?.abortSignal), operation);",
        "if (cause instanceof FinalResponseError) return cause.cause;",
        "if (cause instanceof ClockifyApiTimeoutError) return cause;",
        "if (cause instanceof ClockifyApiError) return cause;",
        "if (isBlockedRedirectError(cause) || cause instanceof ResponseTooLargeError) return cause;",
        "if (signal?.aborted) return abortReason(signal);",
        'const lost = cause != null && (cause as { name?: unknown }).name !== "AbortError";',
        'const error = new (lost ? ClockifyConnectionError : ClockifyApiError)({ message: cause instanceof Error ? cause.message : "Request failed", cause });',
        "if (latched(cause, NOT_SENT) === true) latch(error, NOT_SENT, true);\n    if (latched(cause, AMBIGUOUS_WRITE) === true) latch(error, AMBIGUOUS_WRITE, true);\n    return error;",
    ]),
    ...gen("GStrictDecodeFailed and ReadDone distinguish JSON parsing from body reads and void cleanup", [
        'if (responseType === "void" || response.status === 204) {\n        void discardBody(response);\n        return undefined;',
        'const text = await readResponse(source, signal);\n    if (text === "" && jsonDecoding !== "strict") return undefined;',
        'if (jsonDecoding !== "tolerant") {\n        try {\n            return JSON.parse(text);',
        "throw markBodyError(response, new ClockifyResponseDecodeError({",
        "statusCode: response.status, rawResponse: toRawResponse(response), cause,",
        'if (response.status === 429 || mediaType === "application/json" || mediaType?.endsWith("+json")) {',
        "return JSON.parse(text);",
        "return text;",
    ]),
    ...gen("ReadOnly, MutationOptIn and ReadRetry", [
        "const RETRYABLE_STATUS_CODES = retry.statuses;",
        "const READ_ONLY_METHODS = retry.readMethods;",
        "return retry.readMethods.includes(method);",
        'function isRetryableMutation(method: string): boolean {\n    return retry.optInMethods.includes(method);',
    ]),
    ...gen("RepeatOptions: the repeat class comes from the declared effect and observed harmless-write evidence; a raw write is never repeatable (AM-4)", [
        "export function repeatClass(",
        'const effect = operation.effect ?? (isReadOnlyMethod(operation.method.toUpperCase()) ? "read" : undefined);',
        'if (effect === "read") return "read";',
        'if (operation.operationId === undefined || effect === undefined || tokenType === undefined) return "write";',
        'if (own.some((claim) => claim.repeat !== "safe")) return "write";',
        '? "harmless-write" : "write";',
        "const canRetry = (): boolean => budget.spent < budget.limit;",
        "budget.spent++;",
        "fixed: options.explicitRetries,",
        "const repeat = repeatClass({ method }, clientTokenType(clientOptions, requestOptions));",
    ]),
    ...gen("Verified names Clockify's own 429 message, which AmbiguousWrite reads as own429", [
        "export function isClockifyRateLimitBody(body: unknown): boolean {",
        'if (typeof body !== "object" || body === null || !Object.hasOwn(body, "message")) return false;',
        'const message: unknown = Reflect.get(body, "message");',
        "[errorsMatchHttpApiKeyLimit, errorsMatchHttpAddonLimit].some((matcher) => new RegExp(matcher.pattern, matcher.flags).test(message));",
    ]),
    ...gen("ReadFault and RateAnswers use inclusive limits and strict UTF-8 for text and JSON", [
        "const MAX_REFUSAL_BYTES = deadlines.refusal;",
        "export const DEFAULT_MAX_RESPONSE_BYTES = deadlines.body;",
        "export const READ_DEADLINE_MS = deadlines.read;",
        "export const WRITE_DEADLINE_MS = deadlines.write;",
        "export async function readResponse(response: Response, signal: AbortSignal, decode = true): Promise<string> {",
        'if (!reader) return "";',
        "const limit = response.status === 429 ? MAX_REFUSAL_BYTES : DEFAULT_MAX_RESPONSE_BYTES;",
        "const decoder = decode && new TextDecoder(\"utf-8\", { fatal: true });",
        "return await abortable(signal, async () => {",
        "for (let chunks = 0; chunks <= limit; chunks++) {",
        "const { done, value } = await reader.read();",
        "if (!done) bytes += value.byteLength;",
        "if (bytes > limit) break;",
        "if (done) return decoder ? text + decoder.decode() : \"\";",
        "if (decoder) text += decoder.decode(value, { stream: true });",
        "throw markBodyError(response, cause);",
        "throw markBodyError(response, new ResponseTooLargeError(limit, response.status));",
        "void reader.cancel(error).catch(() => undefined);",
        "reader.releaseLock();",
    ]),
    ...gen("CPost and GOnCResolved share one status gate. The body does not decide it", [
        "export function shouldRetryResponse(response: Response, repeatable: boolean, statuses: readonly number[]): boolean {",
        "return repeatable && statuses.includes(response.status);",
    ]),
    ...gen("Shared attempt markers for blocked redirects, body reads, timeouts and answers", [
        'const BLOCKED_REDIRECT = Symbol.for("@apet97/clockify115-sdk.blockedRedirect");',
        'const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");',
        'const READS_WHOLE_BODY = Symbol.for("@apet97/clockify115-sdk.readsWholeBody");',
        'const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");',
        'const ANSWERED_2XX = Symbol.for("@apet97/clockify115-sdk.answered2xx");',
    ]),
    ...gen("Only a listed connect code in the first two causes proves a connection was never made", [
        'const NEVER_CONNECTED_CODES = new Set([\n    "ECONNREFUSED",\n    "ENOTFOUND",\n    "EAI_AGAIN",\n    "UND_ERR_CONNECT_TIMEOUT",',
        '"ERR_TLS_HANDSHAKE_TIMEOUT",',
        "const CONNECT_ERROR_DEPTH = 2;",
        'for (let depth = 0; depth < CONNECT_ERROR_DEPTH && typeof link === "object" && link !== null; depth++) {',
        'if (typeof code === "string" && NEVER_CONNECTED_CODES.has(code)) return true;',
        "link = (link as { cause?: unknown }).cause;",
    ]),
    ...gen("Clears: an attempt that is repeated cleared its write only when it never left the client or Clockify's own rate limit refused it (Clears, RepeatHarmless)", [
        "const unsent = cause instanceof ClockifyApiTimeoutError ? latched(cause, NOT_SENT) === true : failedToConnect(cause);",
        "return !read && !unsent;",
        "if (read || response.status !== 429) {\n        void discardBody(response);\n        return !read;",
        "return !isClockifyRateLimitBody(JSON.parse(await readResponse(response, signal)));",
        "return true;",
    ]),
    ...gen("Both loops keep that on the call's one budget, and whatever ends the call carries it, an answered last failure included (uncertain, Verdict)", [
        "if (outcome.mayHaveApplied) budget.mayHaveApplied = true;",
        "if (budget.mayHaveApplied) latch(cause instanceof FinalResponseError ? cause.cause : cause, AMBIGUOUS_WRITE, true);\n        throw cause;",
        "mayHaveApplied: false,",
    ]),
    ...gen("RequestLinks keeps the latest preflight or fallback clone through each attempt", [
        "async function runAttempts<T>(",
        "let latestClone: Request | undefined;",
        "let pending: Request | undefined;",
        "const body = request?.body;",
        "if (body && !body.locked && !request.bodyUsed) void body.cancel().catch(() => undefined);",
        "const cloneForAttempt = () => {\n        const copy = template.clone();",
        "cancelUpload(latestClone);",
        "latestClone = copy;",
        "for (let attempt = 0; ; attempt++) {",
        "assertNotAborted(template.signal);",
        "const preflight = canRetry() ? cloneForAttempt() : undefined;",
        "const outcome = await run(attempt, canRetry, (signal) => {",
        "const copy = preflight ?? cloneForAttempt();",
        "pending = new Request(copy, { ...preservedRequestInit(copy), headers: copy.headers, signal });",
        "return pending;",
    ]),
    ...gen("RespondRetryable releases pending uploads before backoff. The finally releases every retained branch", [
        "if (outcome.kind === \"complete\") return outcome.value;",
        "cancelUpload(pending);",
        "pending = undefined;",
        "await outcome.report?.();",
        "await abortableDelay(outcome.delayMs, template.signal);",
        "} finally {\n        cancelUpload(pending);\n        cancelUpload(latestClone);\n        cancelUpload(template);",
    ]),
    ...gen("GenMayRetry limits mutation attempts to explicitly enabled methods", [
        "const read = options.repeat === \"read\";",
        "const repeatable = read || (options.repeat === \"harmless-write\" && options.retryMutationMethods && isRetryableMutation(template.method));",
        "const deadline = options.timeoutInSeconds ?? (read ? deadlines.read : deadlines.write) / 1000;",
        "limit: repeatable ? options.maxRetries : 0,",
        "if (options.readsWholeBody) latch(attempt, READS_WHOLE_BODY, true);",
        "return fetchFn(attempt);",
        "return runAttempts<T>(template, budget, async (attempt, canRetry, nextRequest) => {",
    ]),
    ...gen("GOnCResolved discards retry answers without waiting. Only a read can retry an interrupted body", [
        "return await dispatchTemplate(send, template, nextRequest, deadline, async (response, signal): Promise<ExecuteOutcome<T>> => {",
        "if (canRetry() && shouldRetryResponse(response, repeatable, RETRYABLE_STATUS_CODES)) {",
        'const mayHaveApplied = await answerMayHaveApplied(response, read, signal);\n                    return repeatAfter({ response }, retryDelayMs(response, attempt), mayHaveApplied);',
        'return { kind: "complete", value: await consume(response, signal) };',
        "if (read && latched(error, BODY_READ_FAILED) === true) throw error;",
        "throw new FinalResponseError(error);",
    ]),
    ...gen("GCatch stops on a final response, blocked redirect, terminal error, caller abort or a call that may not repeat", [
        '({ kind: "retry", delayMs, mayHaveApplied, report: () => budget.onRepeat?.(cause, delayMs, template.signal) });',
        "} catch (cause) {\n            if (cause instanceof FinalResponseError || isBlockedRedirectError(cause) || isTerminalTransportError(cause)) throw cause;",
        "if (cause instanceof ClockifyApiTimeoutError && template.signal.aborted) throw cause;",
        "if (!read && cause instanceof ClockifyApiTimeoutError && cause.statusCode !== undefined) throw cause;",
        "assertNotAborted(template.signal);",
        "if (!repeatable || !canRetry()) throw cause;",
        "return repeatAfter({ error: cause }, retryDelayMs(undefined, attempt), failureMayHaveApplied(cause, read));",
        'function isTerminalTransportError(cause: unknown): boolean {\n    return cause instanceof ResponseTooLargeError || (typeof cause === "object" && cause !== null && "name" in cause && cause.name === "AbortError");',
    ]),
    ...gen("Kept appends the requests and signals of both layers to the weak response-body entry", [
        "const bodyLinks = new WeakMap<object, readonly unknown[]>();",
        "const body: unknown = response?.body;",
        'if (typeof body === "object" && body !== null) bodyLinks.set(body, [...(bodyLinks.get(body) ?? []), ...links]);',
        "return response;",
    ]),
    ...gen("TimerFires captures an answered write status and samples NOT_SENT after abort delivery", [
        "assertNotAborted(template.signal);",
        "if (winner !== undefined) return;",
        "winner = candidate;",
        'controller.abort(candidate.kind === "caller" ? candidate.reason : candidate.error);',
        'const onAbort = (): void => win({ kind: "caller", reason: abortReason(template.signal) });',
        'template.signal.addEventListener("abort", onAbort, { once: true });',
        "const timeout = setTimeout(() => {",
        "const status = answeredStatus ?? latched(timedAttempt, ANSWERED_2XX);",
        'const statusCode = !isReadOnlyMethod(template.method) && typeof status === "number" ? status : undefined;',
        'const error = new ClockifyApiTimeoutError("Request timed out", { statusCode });',
        'win({ kind: "timeout", error });',
        "if (latched(timedAttempt, NOT_SENT) === true) latch(error, NOT_SENT, true);",
        "}, Math.min(timeoutInSeconds * 1000, MAX_TIMER_MS));",
    ]),
    ...gen("Dispatch follows both signals through consume and checks BLOCKED_REDIRECT before the timer winner", [
        "timedAttempt = nextRequest(AbortSignal.any([template.signal, controller.signal]));",
        "const sent = timedAttempt;",
        "const response = await abortable(controller.signal, () => fetchFn(sent), discardBody);",
        "throwWinner();",
        "if (response.ok) answeredStatus = response.status;",
        "const value = await abortable(controller.signal, () => consume(keepAbortable(response, template, sent), controller.signal));",
        "throwWinner();",
        "const blocked = latched(timedAttempt, BLOCKED_REDIRECT);",
        'if (blocked !== undefined && winner?.kind !== "caller") throw blocked;',
        "throwWinner();",
        "clearTimeout(timeout);",
        'template.signal.removeEventListener("abort", onAbort);',
    ]),
    ...gen("GLateResponse and CLateResponse release abandoned bodies", [
        "async function discardBody(response: Response, reason?: unknown): Promise<void> {",
        "await response.body?.cancel(reason);",
        "if (signal.aborted) return Promise.reject(signal.reason);",
        "Promise.resolve(start()).then((value) => {",
        "detach();",
        "if (signal.aborted) void onAbandoned?.(value);",
        "else resolve(value);",
    ]),
    ...gen("HostRejected and PassthroughRejectsFollow protect authenticated calls", [
        'if (/[?#]/.test(parsed.href)) throw new TypeError("ClockifyApiClient: base URL must not contain a query string or fragment");',
        'if (!loopback && parsed.protocol !== "https:") throw new TypeError("ClockifyApiClient: base URL must use HTTPS for non-loopback hosts");',
        "if (!loopback && !CLOCKIFY_API_HOSTS.has(host) && !isApprovedWorkspaceSubdomainHost(host) && !allowNonClockifyHttpsHost) {",
        'throw new TypeError("ClockifyApiClient: base URL host " + JSON.stringify(parsed.hostname) + " is not an allowlisted Clockify host");',
        "const retryMutationMethods = requestOptions?.retryMutationMethods ?? clientOptions.retryMutationMethods ?? retry.mutationDefault;",
        'if (target.origin !== baseUrl.origin) throw new TypeError("ClockifyApiClient.fetch: refusing authenticated cross-origin request from " + baseUrl.origin + " to " + target.origin);',
        'const effectiveRedirect = init.redirect ?? (input instanceof Request ? input.redirect : "manual");',
        'if (effectiveRedirect === "follow") {',
        'throw new TypeError("ClockifyApiClient.fetch: redirect follow is not allowed for authenticated requests");',
        "const effectiveSignal = requestOptions?.abortSignal ?? init.signal ?? (input instanceof Request ? input.signal : undefined);",
    ]),
    ...gen("Retargeting and passthrough consumption keep the property and input Requests", [
        "const propertyRequest = new Request(input instanceof Request ? input : target, propertyInit);",
        "const template = await abortable(effectiveSignal, () => retargetRequest(propertyRequest, target, init));",
        "explicitRetries: requestOptions?.maxRetries !== undefined,",
        "readsWholeBody: false,",
        "(response) => keepAbortable(response, propertyRequest, ...(input instanceof Request ? [input] : [])),",
    ]),
    a("wrapper/composed-fetch.ts", "CDispatch checks cancellation after the hook and keeps the single-path input and caller signal", [
        'const method = (init?.method ?? request?.method ?? "GET").toUpperCase();',
        "const shared = transport.repeatBudget(input);",
        'const redirect = init?.redirect ?? request?.redirect ?? "manual";',
        'const effectiveRedirect = redirect === "follow" && !transport.isReadOnlyMethod(method) ? "manual" : redirect;',
        "...init,",
        "method,",
        "redirect: effectiveRedirect,",
        "const timedByClient = init?.signal === undefined && shared !== undefined;",
        "if (!retryPolicy) {",
        "const caller = init?.signal === undefined ? request?.signal : init.signal;",
        "return timedAttempt(method, caller, timedByClient, signal => dispatch(input, effectiveRedirect, ctx, hooks, async () => {",
        "const response = await baseFetch(input, { ...finalInit, signal });",
        "return transport.keepAbortable(response, request, caller);",
        "const template = new Request(input, {",
        "...(request ? transport.preservedRequestInit(request) : {}),",
        "return runWithRetries(baseFetch, input, template, retryPolicy, hooks, base, timedByClient);",
    ]),
    a("wrapper/composed-fetch.ts", "LatchBlocked covers manual redirects and opaque redirects", [
        'if (redirect !== "manual") return;',
        'if ((response.status >= 300 && response.status < 400) || response.type === "opaqueredirect") {',
        "throw RedirectNotAllowedError.blockedResponse(response.status, location);",
    ]),
    a("wrapper/composed-fetch.ts", "ComposedRetryable and CRepeatable use the configured method, status and retry sets", [
        "const retryableMethods = (\n        user.retryableMethods ?? retry.readMethods\n    ).map((method) => method.toUpperCase());",
        'const unsafeMethod = retryableMethods.find(\n        (method) => method === "POST" || method === "PATCH",\n    );',
        'if (unsafeMethod !== undefined) {\n        throw new TypeError("composedFetch: retryableMethods cannot include " + unsafeMethod);',
        "maxRetries: retry.composedCount, initialDelayMs: retry.composedBase, maxDelayMs: retry.composedCap, jitter: retry.composedSpread / 100,",
        "retryableStatusCodes: retry.statuses,",
        "...user,",
        "retryableMethods,",
        "validateRetryPolicy(policy);",
    ]),
    a("wrapper/composed-fetch.ts", "CRespond records success or a blocked redirect before awaiting user hooks", [
        "await safeHook(signal, hooks?.beforeRequest, ctx);",
        "response = await transport.abortable(signal, send, transport.discardBody);",
        "assertNotRedirect(response, redirect);",
        "if (hasSuccessStatus(response)) {",
        "transport.latch(input, transport.ANSWERED_2XX, response.status);",
        "if (readAhead) await transport.readResponse(response.clone(), signal, false);",
        "await safeHook(signal, hooks?.afterResponse, { ...ctx, response, durationMs });",
        "if (response) void transport.discardBody(response, error);",
        "if (error instanceof RedirectNotAllowedError) transport.latch(input, transport.BLOCKED_REDIRECT, error);",
        "await safeHook(signal, hooks?.onError, { ...ctx, error, durationMs });",
        "throw error;",
    ]),
    a("wrapper/composed-fetch.ts", "CDispatch uses runAttempts and keeps the template, sent Request and input through the response body", [
        "const repeat = shared?.repeat ?? (transport.isReadOnlyMethod(template.method) ? \"read\" : \"write\");",
        "const read = repeat === \"read\";",
        "const repeatable = policy.retryableMethods.includes(shared && read ? \"GET\" : template.method) &&",
        "const budget = shared ?? { repeat, fixed: true, limit: repeatable ? policy.maxRetries : 0, spent: 0, mayHaveApplied: false };",
        "const readAhead = read && input instanceof Request && Reflect.get(input, transport.READS_WHOLE_BODY) === true;",
        "return transport.runAttempts<Response>(template, budget, (attempt, mayRetry, nextRequest) => timedAttempt(template.method, template.signal, timedByClient, async signal => {",
        "const sent = nextRequest(signal);",
        "const response = requireResponse(await baseFetch(sent));",
        "return transport.keepAbortable(response, template, sent, ...(input instanceof Request ? [input] : []));",
    ]),
    a("wrapper/composed-fetch.ts", "CPost repeats only a repeatable call, on a configured status or a transport failure, from the call's one budget (Limit), and closes it on a status that the policy does not list (Unlisted, UnlistedStatusEndsCall)", [
        "const canRetry = repeatable && mayRetry();",
        "response = await dispatch(input, template.redirect, ctx, hooks, send, signal, canRetry && readAhead);",
        "if (!canRetry || !transport.shouldRetryResponse(response, repeatable, policy.retryableStatusCodes)) {",
        "if (!response.ok && !policy.retryableStatusCodes.includes(response.status)) budget.limit = budget.spent;",
        'return { kind: "complete", value: response };',
        "mayHaveApplied = await transport.answerMayHaveApplied(response, read, signal);",
        "signal.throwIfAborted();",
        "if (error instanceof RedirectNotAllowedError) throw error;",
        "signal.throwIfAborted();",
        "if (!canRetry || transport.isTerminalTransportError(error)) {",
        "throw error instanceof Error ? error : new Error(String(error), { cause: error });",
        "mayHaveApplied = transport.failureMayHaveApplied(error, read);",
        "const delayMs = computeRetryDelay(attempt, response, policy);",
        "await reportRetry(signal, hooks, ctx, cause, delayMs);",
        'return { kind: "retry", delayMs, mayHaveApplied };',
    ]),
    a("wrapper/composed-fetch.ts", "ComposedDeadline spans dispatch, hooks and refusal inspection on each attempt", [
        "async function timedAttempt<T>(method: string, caller: AbortSignal | null | undefined, timedByClient: boolean, run: (signal: AbortSignal) => Promise<T>): Promise<T> {",
        "caller?.throwIfAborted();",
        "if (timedByClient && caller) return await run(caller);",
        "const deadline = transport.isReadOnlyMethod(method) ? transport.READ_DEADLINE_MS : transport.WRITE_DEADLINE_MS;",
        "const timer = setTimeout(() => { controller.abort(new DOMException(\"Timeout\", \"TimeoutError\")); }, deadline);",
        "return await run(caller ? AbortSignal.any([caller, controller.signal]) : controller.signal);",
        "clearTimeout(timer);",
        "return transport.runAttempts<Response>(template, budget, (attempt, mayRetry, nextRequest) => timedAttempt(template.method, template.signal, timedByClient, async signal => {",
        "if (!canRetry || !transport.shouldRetryResponse(response, repeatable, policy.retryableStatusCodes)) {",
        "await reportRetry(signal, hooks, ctx, cause, delayMs);",
        "await transport.abortable(signal, () => pending);",
    ]),
    a("wrapper/bulk.ts", "start puts the item's controller in flight before fn runs, so an abort fn itself causes reaches it, and observes fn's promise directly, a synchronous throw included (PullItem running, Settle; InFlightSeesAbort, NoLateStart); the loop reads only within the permit (Pull; Permits, Backpressure); an abort aborts every item in flight (Abort); the finally waits until none runs (End, ReturnDone; EveryStartedYielded, ReturnWaits)", [
        "inflight.add(controller);\n        try {\n            Promise.resolve(fn(item, index, controller.signal)).then((value) => {",
        "failure ??= { error: reason };\n        for (const controller of inflight) controller.abort(reason);",
        "if (!pulling && !halted() && inflight.size + ready.length < concurrency) void pull();",
        "for (const controller of inflight) controller.abort();\n        while (inflight.size > 0) await sleep();",
    ]),
    a("wrapper/bulk.ts", "with stopOnError and items running, the loop waits one event-loop turn before it starts a pulled item, so the handler of every rejection that settled before the start has run (Settle before PullItem; the header of BoundedStream.tla)", [
        "if (stopOnError && inflight.size > 0) await new Promise((resolve) => setTimeout(resolve));\n" +
            "                if (!halted()) start(step.value, nextIndex++);",
    ]),
    a("wrapper/rate-limit.ts", "Only an unsent request can carry NOT_SENT when TimerFires samples it", [
        'const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");',
        "if (!(input instanceof Request) || (!sent && Reflect.get(input, NOT_SENT) === false)) return;",
        "Object.defineProperty(input, NOT_SENT, { value: !sent, configurable: true });",
        "function rejectUnsent(input: RequestInfo | URL, signal: AbortSignal, reject: (reason: unknown) => void): void {",
        "markSent(input, false);",
        "reject(signal.reason);",
        "queue[0]!(now);",
        "queue.shift();",
        "timer = setTimeout(release, Math.max(0, (next < slowUntil ? Math.min(dueAt, slowUntil) : dueAt) - next));",
        "onWait?.({ waitedMs, requestsPerSecond: rateAt(now) });",
        "if (signal?.aborted) {",
        "markSent(input, false);",
        "throw signal.reason;",
        "markSent(input, true);",
        "const response = await (upstream ?? fetch)(input, init);",
        "if (response.status === 429) {",
        "slowUntil = clock() + cooldownMs;",
        "if (signal?.aborted) {",
        "rejectUnsent(input, signal, reject);",
        "if (queue.length >= MAX_PACED_QUEUE) {",
        "markSent(input, false);",
        "Object.defineProperty(full, NOT_SENT, { value: true, configurable: true });",
        "signal?.removeEventListener(\"abort\", abort);",
        "resolve(send(input, init, signal, now, now - enqueuedAt));",
        "queue.splice(queue.indexOf(start), 1);",
        "rejectUnsent(input, signal!, reject);",
        'signal?.addEventListener("abort", abort, { once: true });',
        "if (queue.push(start) === 1) release();",
    ]),
    a("wrapper/bounded-fetch.ts", "The deadline covers headers and body and a write never follows a redirect", [
        "const { fetch: send = globalThis.fetch, deadlineMs, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES } = options;",
        "caller?.throwIfAborted();",
        'const method = (init?.method ?? request?.method ?? "GET").toUpperCase();',
        "const read = isReadOnlyMethod(method);",
        "const signal = caller ? AbortSignal.any([caller, controller.signal]) : controller.signal;",
        "const timer = setTimeout(() => {",
        "const error = new ClockifyApiTimeoutError(\"Response deadline expired.\", { statusCode: bounded?.status });",
        "controller.abort(bounded ? markBodyError(bounded, error) : error);",
        "}, deadlineMs ?? (read ? READ_DEADLINE_MS : WRITE_DEADLINE_MS));",
        "const response = await abortable(signal, () => send(input, {",
        '...init, method, signal, redirect: !read && redirect === "follow" ? "manual" : redirect,',
        "}), discardBody);",
        "void discardBody(response);",
        "signal.throwIfAborted();",
    ]),
    a("wrapper/bounded-fetch.ts", "ReadFault includes oversized headers or streamed bytes and cancels the exchange", [
        'return (!encoding || encoding === "identity") && length !== null && /^\\d+$/.test(length) && Number(length) > limit;',
        'if (method !== "HEAD" && oversized(response.headers, maxResponseBytes)) {',
        "const error = new ResponseTooLargeError(maxResponseBytes, response.status);",
        "void discardBody(response, error);",
        "throw error;",
        "clearTimeout(timer);",
        'signal.removeEventListener("abort", abort);',
        "reader.releaseLock();",
        "void reader.cancel(signal.reason).catch(() => undefined);",
        "finish();",
        'signal.addEventListener("abort", abort, { once: true });',
        "if (chunk.done) {\n                            stream.close();\n                            finish();",
        "received += chunk.value.byteLength;",
        "if (received > maxResponseBytes) {",
        "controller.abort(markBodyError(bounded!, new ResponseTooLargeError(maxResponseBytes, response.status)));",
        "cancel(reason) {\n                    controller.abort(reason);",
    ]),
    a("wrapper/internal/authenticated-boundary-fetch.ts", "boundary: host check + follow rejection per dispatch", [
        "validateClockifyBaseUrl(destination, allowNonClockifyHttpsHost);",
        'if (redirect === "follow") {',
        "throw RedirectNotAllowedError.followNotAllowed();",
        'if (redirect === undefined) return await dispatch(input, { ...init, redirect: "manual" });\n        return await dispatch(input, init);',
    ]),
    a("wrapper/create-client.ts", "pipeline wiring + retry layer handoff", [
        "fetch: authenticatedBoundaryFetch(rawFetch, allowAlternateHost),",
        "const effectiveMaxRetries = retryPolicy !== undefined ? retry.composedInner : maxRetries;",
    ]),
    a("wrapper/errors.ts", "Error promotion preserves the marks of the retry loops and of older clients (Classify)", [
        "return preserveAmbiguousAttempt(err, promoteUnlatched(err));",
        'if (promoted !== err && hadAmbiguousAttempt(err) && typeof promoted === "object" && promoted !== null) {\n' +
            "        ambiguousWrites.add(promoted);\n" +
            "    }",
        'const ambiguousWrites = ((globalThis as Record<symbol, unknown>)[Symbol.for("@apet97/clockify115-sdk.ambiguousWrites")] ??=\n' +
            "    new WeakSet<object>()) as WeakSet<object>;",
        'const AMBIGUOUS_WRITE = Symbol.for("@apet97/clockify115-sdk.ambiguousWrite");',
        "(ambiguousWrites.has(value) || (value as Record<symbol, unknown>)[AMBIGUOUS_WRITE] === true);",
        "if (err instanceof PartialOperationError && err.operation.applied.length > 0) return true;",
        "return marked(err) || (err instanceof ClockifyApiError && marked(err.rawResponse));",
    ]),
    a("wrapper/errors.ts", "Classify handles prior marks, pre-dispatch denial, returned redirects, NOT_SENT and size errors", [
        "export function classifyWriteOutcome(err: unknown): WriteOutcomeClassification {",
        'if (hadAmbiguousAttempt(err)) return "possibly-committed";',
        'if (err instanceof Error && err.name === "RedirectNotAllowedError" && "status" in err) {',
        'return err.status === undefined ? "definitely-failed" : "possibly-committed";',
        "if (err instanceof ClockifyApiTimeoutError) {",
        'return Reflect.get(err, NOT_SENT) === true ? "definitely-failed" : "possibly-committed";',
        'if (err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError" ||\n        err instanceof ResponseTooLargeError || err.cause instanceof ResponseTooLargeError)) {\n        return "possibly-committed";',
        'if (typeof err === "object" && err !== null && Reflect.get(err, NOT_SENT) === true) return "definitely-failed";',
    ]),
    a("wrapper/errors.ts", "RefusalEvidence: only a connection that was never made proves a write failed. Every answered write is possibly-committed (AM-4)", [
        "const promoted = promoteApiError(err);",
        'if (!(promoted instanceof ClockifyApiError)) return "unknown";',
        "const status = promoted.statusCode;",
        "if (promoted instanceof ClockifyConnectionError) {",
        'return status == null && failedToConnect(promoted.cause) ? "definitely-failed" : "possibly-committed";',
        'return "possibly-committed";',
        'const NOT_SENT = Symbol.for("@apet97/clockify115-sdk.notSent");',
    ]),
    a("wrapper/errors.ts", "a marked body-read failure promotes to a connection error that keeps its status (Classify bodyCut)", [
        'const BODY_READ_FAILED = Symbol.for("@apet97/clockify115-sdk.bodyReadFailed");',
        "if (Reflect.get(err, BODY_READ_FAILED) === true) {",
        "return new ClockifyConnectionError({ statusCode, body, rawResponse, cause, message: text });",
    ]),
    a("wrapper/errors.ts", "An add-on restriction preserves earlier uncertainty (Classify)", [
        "if (!bodyMentionsAddonRestriction(err.body)) return err;\n    return preserveAmbiguousAttempt(err, new AddonTokenRestrictionError({",
    ]),
    a("wrapper/write-outcome.ts", "Refused requires a definite failure. Other write failures require verification", [
        "function failure(error: unknown): Refused | Uncertain {",
        "const promoted = promoteApiError(error);",
        'if (classifyWriteOutcome(error) === "definitely-failed") {',
        'return { status: "refused", reason: { kind: "not-sent" }, statusCode: 0, error };',
        'if (limit instanceof ResponseTooLargeError) return uncertain("body-too-large", error, status ?? limit.statusCode);',
        'if (error instanceof RedirectNotAllowedError) return uncertain("redirect", error, error.status);',
        "if (error instanceof ClockifyResponseDecodeError || error instanceof SyntaxError) {\n        return uncertain(\"unreadable-response\", error, status);",
        'return uncertain("timeout", error, status);',
        'return { ...uncertain("rate-limited", error, status), ...(retryAfterMs === undefined ? {} : { retryAfterMs }) };',
        'if (status !== undefined && status >= 500) return uncertain("server-error", error, status);',
        'if (status !== undefined && status >= 300 && status < 400) return uncertain("redirect", error, status);',
        'return uncertain("io", error, status);',
    ]),
    a("wrapper/write-outcome.ts", "GMissingId includes absent or blank IDs when the write requires an ID", [
        'extractId: WriteOptions<T>["extractId"] = entityId,',
        "const raw = extractId === entityId && value instanceof Response && value.ok;\n    if (extractId !== false && !raw) {",
        'if (extractId === entityId && (value == null || typeof value !== "object")) {',
        'return uncertain("unreadable-response", new Error("The response did not contain a record."), statusCode);',
        "const id = extractId(value);",
        'if (typeof id !== "string" || !id.trim()) {',
        'return uncertain("missing-id", new Error("The record has no ID."), statusCode);',
        'return uncertain("unreadable-response", error, statusCode);',
        'return { status: "created", value };',
    ]),
    a("wrapper/write-outcome.ts", "WaitForMarker and ReadMarker reject unusable matches and failed searches", [
        "export async function resolveUncertainWrite<T>(",
        "await lag.pause(lagPolicy.uncertainCreate);",
        "await lag.pauseSince(settlement.writtenAt, lagPolicy.currentEntry * settlement.writeDeadlineMs);",
        "const result = await lag.confirmedAbsent(readBack);",
        "switch (result.status) {",
        'case "absent":',
        'case "unreadable":',
        "return result;",
        'case "found": {',
        "const checked = checkAnswer(result.value, extractId);",
        'if (checked.status === "created") return result;',
        'return { status: "unreadable", reason: checked.cause, error: checked.error };',
        'return { status: "unreadable", reason: "The marker search did not complete.", error };',
    ]),
    a("wrapper/write-outcome.ts", "Resolve runs the write once (resent only after Clockify's own refusal, modelled in AmbiguousWrite) and starts a supplied search only on uncertainty", [
        "async function rawFailure(response: Response): Promise<Refused | Uncertain> {",
        "const timer = setTimeout(() => { controller.abort(); }, deadlines.write);",
        "text = await readResponse(response.clone(), controller.signal);",
        "if (error instanceof ResponseTooLargeError) return uncertain(\"body-too-large\", error, statusCode);",
        "return uncertain(controller.signal.aborted ? \"timeout\" : \"unreadable-response\", error, statusCode);",
        "clearTimeout(timer);",
        "body = JSON.parse(text);",
        "return failure(new ClockifyApiError({ statusCode, rawResponse: response, body }));",
        "const pending = write();",
        "const { data, rawResponse } = \"withRawResponse\" in pending",
        "? await pending.withRawResponse()",
        ": { data: await pending, rawResponse: undefined };",
        "if (data instanceof Response && !data.ok) return await rawFailure(data);",
        "const extractId = rawResponse?.expectsId === true",
        "? typeof options.extractId === \"function\" ? options.extractId : entityId",
        ": options.extractId ?? (rawResponse?.expectsId === false ? false : entityId);",
        "return checkAnswer(data, extractId, data instanceof Response ? data.status : rawResponse?.status);",
        "return failure(error);",
        'if (outcome.status === "possibly-committed" && options.readBack) {',
        "return resolveUncertainWrite(options.readBack, options);",
        "return outcome;",
    ]),
    a("wrapper/write-outcome.ts", "DecideWrite: only Clockify's own refusal (own429) is resent, within retry.refusedWrites, after beforeResend, by the one loop every client uses; a signal, a deadline or an hourly limit ends it refused; it never applied (AmbiguousWrite, BatchRun, WriteRecovery)", [
        "if (!isClockifyRateLimitRefusal(error)) return undefined;",
        '...(/\\bper hour\\b/i.test(rateLimitSentence(body) ?? "") && { hourly: true }),',
        "const retries = options.rateLimitRetries ?? retry.refusedWrites;",
        "const result = await send();",
        "const refusal = refusalOf(result);",
        "if (!refusal) return { result, sends };",
        "if (sends > retries || refusal.hourly) return { result, sends, refusal };",
        "if (options.deadline !== undefined && Date.now() + wait >= options.deadline) return { result, sends, refusal };",
        "if (!(await pause(wait, options.signal))) return { result, sends, refusal };",
        "await options.beforeResend?.();",
        "if (options.signal?.aborted || (options.deadline !== undefined && Date.now() >= options.deadline)) return { result, sends, refusal };",
        "const refusal = options.refusal ?? clockifyRefusal;",
        "(answer) => answer.ok && answer.error === undefined ? undefined : refusal(answer.error),",
        "if (!result.ok) throw result.error;",
        "() => sendOnce(write, options),",
        '(answer) => answer.status === "possibly-committed" && answer.cause === "rate-limited" ? clockifyRefusal(answer.error) : undefined,',
        'reason: { kind: "rate-limited", sends, ...(refusal.retryAfterMs === undefined ? {} : { retryAfterMs: refusal.retryAfterMs }) },',
    ]),
    a("wrapper/errors.ts", "own429: one 429 with Clockify's own message and no earlier ambiguous attempt (AmbiguousWrite)", [
        "if (hadAmbiguousAttempt(err)) return false;",
        "promoted.statusCode === 429 && Reflect.get(promoted, BODY_READ_FAILED) !== true &&",
    ]),
    a("wrapper/lag.ts", "WaitForMarker uses scaled, abortable waits. Only first absence reaches confirmation", [
        "const { scale = lagPolicy.scale, signal = new AbortController().signal, sleep } = options;",
        "signal.throwIfAborted();",
        "const remaining = Math.min(transport.MAX_TIMER_MS, Math.ceil(ms * scale - Math.max(0, elapsed)));",
        "if (remaining <= 0) return;",
        "if (sleep) await transport.abortable(signal, () => sleep(remaining));",
        "else await transport.abortableDelay(remaining, signal);",
        "async confirmedAbsent(readBack) {",
        "const first = await transport.abortable(signal, readBack);",
        "switch (first.status) {",
        'case "found":',
        'case "unreadable":',
        "return first;",
        'case "absent":',
        "await wait(lagPolicy.absence);",
        "return transport.abortable(signal, readBack);",
    ]),
    a("wrapper/operation-receipt.ts", "RefusalEvidence controls the replaySafe flag. GMissingId uses the default string ID extractor", [
        "if ((options.expectsId || response.response.expectsId) && !entityId(response.data)) {",
        "throw new ClockifyResponseDecodeError({",
        "message: \"The created record has no ID.\", statusCode: response.status, rawResponse: response.response,",
        'const replaySafe = context ? classifyWriteOutcome(error) === "definitely-failed" : undefined;',
        "retryable: replaySafe !== false && classification?.retryable === true,",
        "...(replaySafe !== undefined && { replaySafe }),",
        "recovery: replaySafe === false ? [READ_BACK_RECOVERY, ...recovery] : suggested,",
        "export function entityId(value: unknown): string | undefined {",
        'if (value && typeof value === "object" && "id" in value) {',
        "const id = value.id;",
        'return typeof id === "string" && id.trim() ? id : undefined;',
    ]),
    a("wrapper/internal/plan-engine.ts", "DecideWrite and Absent: a reservation is sent once, and again only after Clockify's own refusal within the write deadline. Only a read-back that finds it not applied permits one more send (AmbiguousWrite). Each resend first confirms what the plan read", [
        "response = await resendRefusedWrite<unknown>(() => callOperation(client, change.action, { ...request, workspaceId }, {",
        'maxRetries: retry.plan, retryMutationMethods: false, jsonDecoding: "strict",',
        "deadline,\n            beforeResend: async () => {\n                resend.unsent = true;\n                await confirm();",
        "if (Date.now() >= deadline) throw DEADLINE_PASSED;",
        'const reapply = classifyWriteOutcome(error) === "definitely-failed" || isClockifyRateLimitRefusal(error) ||\n            (retry.planReapply429 && promoteApiError(error) instanceof RateLimitError);',
        'const status = reapply ? "failed" : "reconcile";',
        "for (let resent = false; ;) {",
        'if (record.state === "pending") {\n            const live = env.recoverPending ? abandoned(record) : "A pending write may still have a live owner.";\n            if (live) return { ...outcome, reason: live };',
        "return { ...outcome, reason: CANDIDATE_WAITS, candidate: record.candidate };",
        "const result = await readBackChange(client, workspaceId, env.owner, sent, env.lag, claimed);",
        'if (result.outcome === "applied") {',
        'if (result.outcome === "unknown") {',
        "if (result.candidate === undefined) return { ...outcome, reason: result.reason };",
        "return { ...outcome, record: offered, reason: result.reason, candidate: result.candidate };",
        'if (resent && item.kind === "create") return { ...outcome, reason: "A second attempt was also uncertain." };',
        'await resolveMutation(journal, item.journalKey, record, { outcome: "not-applied" });',
        "outcome = await dispatch(client, workspaceId, journal, item, () => env.confirm(item));",
        "resent = true;",
    ]),
    a("wrapper/internal/plan-readback.ts", "Search: a create is not applied only after resolveUncertainWrite's settled, twice-empty, complete search (AmbiguousWrite)", [
        'if (fresh.length > 1) return { status: "unreadable", reason: "More than one new record matches this create.", error: undefined };',
        "const found = await resolveUncertainWrite(() => searchCreated(client, workspaceId, entryOwnerId, change, excluded), { lag });",
        'case "found": return { outcome: "unknown", reason: CANDIDATE_REASON, candidate: String(found.value.id) };',
        'case "absent": return { outcome: "not-applied" };',
        'case "unreadable": return { outcome: "unknown", reason: found.reason };',
        'if (!untouched(item, result.value)) return { outcome: "unknown", reason: "Someone else changed the record." };',
        'return reason === undefined ? { outcome: "not-applied" } : { outcome: "unknown", reason };',
    ]),
    a("wrapper/internal/redirect-not-allowed-error.ts", "CBlockedBeforeSend lacks the status that accompanies a returned redirect", [
        'this.name = "RedirectNotAllowedError";',
        "this.status = status;",
        "static blockedResponse(status: number, location?: string): RedirectNotAllowedError {",
        "status,\n            location,",
        "static followNotAllowed(): RedirectNotAllowedError {",
        "return new RedirectNotAllowedError(\n            \"Cannot follow authenticated redirects.\",\n        );",
    ]),
    a("wrapper/iter.ts", "Read preserves envelope metadata and validates the selected page budget", [
        "const { data, source = [], ...rest } = await pageResponse(response);",
        "return { ...rest, source: [...source, fields(data).page], data: itemsOf(data) };",
        "export const MAX_WALK_PAGES = paging.walk;",
        "const DEFAULT_PAGE_SIZE = paging.default;",
        "const MAX_PAGE_SIZE = paging.cap;",
        "const { pageSize = DEFAULT_PAGE_SIZE, startPage = paging.start, maxPages = Infinity } = options;",
        "const limit = Math.min(maxPages, MAX_WALK_PAGES);",
        "positive(\"pageSize\", pageSize, MAX_PAGE_SIZE);",
        "positive(\"startPage\", startPage);",
        "if (maxPages !== Infinity) {",
        "positive(\"maxPages\", maxPages);",
        "positive(\"final page\", startPage - 1 + maxPages);",
        "const seen = new Int32Array(limit * PAGE_WORDS);",
        "let page = startPage;",
        "for (; page - startPage < limit; page++) {",
        "positive(\"next page\", page);",
        "const { data, rawResponse, page: reported, source = [] } = await pageResponse(",
        "fetcher({ ...baseRequest, page, \"page-size\": pageSize } as TRequest),",
    ]),
    a("wrapper/iter.ts", "Skip and Repeat reject before yield. Remember retains all identified pages", [
        "{ kind: \"repeated-page\", page, firstSeenAt },",
        "const { partial, lastPageHeader } = pageMetadata(rawResponse);",
        "const received = [reported, ...source, data.page, headerPage(headers?.get(\"X-Page\")), headerPage(headers?.get(\"X-Page-Number\"))]",
        ".find(value => value !== undefined && value !== page);",
        "const hasNextPage = !(lastPageHeader ?? count !== pageSize);",
        "const skipped = received !== undefined || (hasNextPage && !count);",
        "if (partial || count > pageSize || skipped || (hasNextPage && count < pageSize)) options.onPartialPage?.({ page, count, ...partial && { partial } });",
        "if (skipped) throw new IncompletePagesError({",
        "kind: \"skipped-page\", page,",
        "...typeof received === \"number\" && { requested: page, received },",
        "const identity = (page > startPage || hasNextPage) && pageWords(items);",
        "if (identity) {",
        "let offset = 0;",
        "const same = (word: number, j: number) => word === seen[offset + j];",
        "for (let first = startPage; first < page; first++, offset += PAGE_WORDS) {",
        "if (identity.every(same)) {",
        "throw new RepeatedPageError(page, count, undefined, first);",
        "seen.set(identity, offset);",
        "options.onPage?.({ page, count });",
        "yield { items, page, pageSize, hasNextPage };",
    ]),
    a("wrapper/iter.ts", "Complete precedes PageLimit or Truncate", [
        "yield { items, page, pageSize, hasNextPage };",
        "if (!hasNextPage) return;",
        "if (maxPages > limit) throw new IncompletePagesError({ kind: \"page-limit\", limit });",
        "options.onTruncated?.({ lastPage: page - 1, pageSize });",
    ]),
    a("wrapper/internal/page-fingerprint.ts", "Identity includes the ordered digest, endpoint hashes and count", [
        "return value && typeof value === \"object\" ? value : {};",
        "const key = fields(value).id;",
        "return typeof key === \"string\" ? key : \"\";",
        "export function pageWords(",
        "keyOf: (row: unknown) => string = row => id(row) || id(fields(row).approvalRequest),",
        "for (const item of items) {",
        "const key = keyOf(item);",
        "last = key.length;",
        "length += last;",
        "order = (order * 65_599) ^ last;",
        "for (let i = 0; i < key.length; i++) {",
        "const code = key.charCodeAt(i);",
        "last = (last * 65_599) ^ code;",
        "order = Math.imul(order ^ code, 16_777_619);",
        "first ??= last;",
        "if (length) return [order, first!, last, items.length] as const;",
        "return undefined;",
    ]),
    a("wrapper/internal/response-page.ts", "Read preserves metadata. Skip checks supplied page numbers and Last-Page", [
        "return response.withRawResponse?.() ?? { data: await response };",
        "const marker = headers?.get(\"Last-Page\")?.trim().toLowerCase();",
        "const last = marker === \"true\";",
        "const valid = last || marker === \"false\";",
        "...valid && { lastPageHeader: last },",
        "...(status !== 200 || headers?.get(\"Content-Range\") != null || (marker != null && !valid)) && { partial: true },",
        "export function headerPage(value?: string | null): number | string | undefined {",
        "value = value?.trim();",
        "if (value && value !== \"unknown\") return /^\\d+$/.test(value) ? +value : value;",
        "return undefined;",
    ]),
    a("wrapper/compose.ts", "runComposition / rollback / leftBehindNote; possibly-committed failures reported (F3), on the ok path too, and a throwing classifier is possibly-committed (RunStep; 1edf8485)", [
        'if (rollbackWarnings.length === 0) return "Nothing partial was left behind.";',
        'try {\n        return (step.classifyFailure ?? classifyWriteOutcome)(err);\n    } catch {\n        return "possibly-committed";\n    }',
        "for (let i = undos.length - 1; i >= keep; i -= 1) {",
        "keep = i;\n        }\n    }\n    if (keep > 0) {",
        'classifyStepFailure(step, err) === "definitely-failed"\n' +
            "                    ? undefined\n" +
            "                    : {\n" +
            '                          code: "possibly_committed",',
        "possiblyCommitted.push(ambiguous);\n                keep = undos.length;\n            }\n            if (!step.required) {",
        "if (ambiguous) warnings.push(ambiguous);\n                continue;\n            }",
        "const { rolledBack, rollbackWarnings } = await rollback(undos, keep);\n            if (unrollbackable.length > 0) {",
        "rollbackWarnings.push(...possiblyCommitted);",
        "if (result.undo) undos.push({ refs: result.created, undo: result.undo });\n            else {\n                unrollbackable.push(...result.created);\n                keep = undos.length;\n            }",
    ]),
    a("mcp/src/tools/workflows/resolve.ts", "create_work_package step order + per-step write tracker (McpWorkPackageSteps)", [
        "if (!projectId && !clientId && str(args.client)) {",
        'label: "client",\n            classifyFailure: clientWrite.classify,\n            required: true,', "clientWrite.sending();",
        'label: "project",\n        classifyFailure: projectWrite.classify,\n        required: true,', "projectWrite.sending();",
        'label: "task",\n            classifyFailure: taskWrite.classify,\n            required: true,', "taskWrite.sending();",
        "label: `tag:${name}`,\n            classifyFailure: tagWrite.classify,\n            required: false,", "tagWrite.sending();",
        "const outcome = await runComposition(steps);",
        "leftBehindNote(outcome.status.rollbackWarnings)",
        "changed,\n            warnings: [...kept, ...outcome.warnings],\n            next: packageNext(projectId, taskId, tagIds),",
        'classify: (err) => (sent && !provesNotApplied(err) ? "possibly-committed" : "definitely-failed"),',
    ]),
    a("mcp/src/remote/confirmations.ts", "consume: one autocommit DELETE ... RETURNING keyed by owner (ConsumeDelete)", [
        "expires_at, (expires_at > now()) AS unexpired`;",
        "const consumed = await this.pool.query<ConfirmationRow>(\n" +
            "            `DELETE FROM mcp_confirmations\n" +
            "                  WHERE token_hash = $1\n" +
            "                    AND principal_id = $2\n" +
            "                    AND oauth_client_id = $3",
        "RETURNING ${CONFIRMATION_COLUMNS}`,",
        "const outcome = this.verifyConsumedRow(consumed.rows[0], scope);",
    ]),
    a("mcp/src/remote/confirmations.ts", "read: one SELECT under the owner's key with the same checks as consume (Read)", [
        "`SELECT ${CONFIRMATION_COLUMNS}\n               FROM mcp_confirmations\n              WHERE token_hash = $1\n                AND principal_id = $2\n                AND oauth_client_id = $3`,",
        "const outcome = this.verifyConsumedRow(found.rows[0], scope);",
        'return outcome.kind === "verified" ? outcome.preview : undefined;',
    ]),
    a("mcp/src/remote/confirmations.ts", "verifyConsumedRow checks after the delete (Verified)", [
        'if (!row) return { kind: "missing_or_used" };',
        'if (row.unexpired !== true) return { kind: "expired" };',
        "row.credential_id !== this.binding.credentialId ||\n" +
            "            revision !== this.binding.credentialRevision ||\n" +
            "            row.workspace_id !== scope.workspaceId ||\n" +
            "            row.tool_name !== scope.toolName ||\n" +
            "            row.risk !== scope.risk ||\n" +
            "            row.business_args_hash !== hashCanonical(scope.businessArgs)",
    ]),
    a("mcp/src/remote/confirmations.ts", "issue: prune, principal FOR UPDATE, credential, quota, insert (Issue*)", [
        "await pruneExpiredConfirmations(this.pool, REQUEST_CLEANUP_BATCH);",
        "return await withTransaction(this.pool, async (connection) => {",
        '"SELECT id FROM mcp_principals WHERE id = $1 AND disabled_at IS NULL FOR UPDATE",',
        "FROM mcp_credentials",
        "FROM mcp_confirmations\n                  WHERE principal_id = $1\n                    AND expires_at > now()`,",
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
    a("mcp/src/result.ts", "dispatchedWrite, errorResult, offerRepeatWhenRateLimited, explainForbidden and invokeTool: invocation-local read-back recovery; a write is resent only after Clockify's own refusal, which is never flagged; only a read repeats itself after a rate limit; a call whose earlier write stays applied does not (ErrorResult repeat and partial, Fail refused)", [
        'return refusedByBudget(err) || classifyWriteOutcome(err) === "definitely-failed" || isClockifyRateLimitRefusal(err);',
        "return resendRefusedWrite(async () => {\n        try {\n            return await send();\n        } catch (cause) {",
        "if (outcome && !provesNotApplied(cause)) {\n                outcome.needsVerification = true;",
        "refusal: (error) => refusedByBudget(error) ? undefined : clockifyRefusal(error),",
        "envelope.error.stage = \"applied_render_failed\";",
        "if (staysApplied(changed)) {\n" +
            "        envelope.error.stage ??= \"partially_applied\";\n" +
            "        if (envelope.recovery.retryable) envelope.recovery = { retryable: false, hint: PARTIALLY_APPLIED };",
        "if (!acknowledged && outcome?.needsVerification) {",
        "const { tool, args, hint } = envelope.recovery ?? {};",
        "envelope.recovery = {\n            retryable: false,",
        '...(tool !== undefined && riskForTool(tool) === "read" && { tool, ...(args && { args }) }),',
        'if (code !== "rate_limited" && code !== "rate_limited_retry_after") return;',
        "if (envelope.recovery?.tool !== undefined && envelope.recovery.tool !== tool) return;",
        "...routeDelegatedAction({ tool, args }),",
        "if (!result.isError || envelope?.recovery?.retryable !== true) return;",
        "hint: `Nothing was applied, but the confirm_token is used up. ${wait}Run this call with dry_run:true, then confirm with the new token.`,\n        retryable: false,",
        "...routeDelegatedAction({ tool, args: { ...args, dry_run: true } }),",
        "offerNewPreview(result, name, transition.businessArgs);",
        "const specific = envelope.changed !== undefined || envelope.recovery?.tool !== undefined;",
        "const verify = writeOutcome.getStore()?.needsVerification === true ? VERIFY_WRITE : undefined;",
        ': { hint: [explanation, verify].filter(Boolean).join(" "), retryable: false };',
        "result = err instanceof AmbiguousNameError ? whichRecord(name, err, args) : errorResult(name, err, recovery);\n" +
            "        }\n" +
            '        if (risk === "read") offerRepeatWhenRateLimited(result, name, args);\n' +
            "        try {\n" +
            "            await explainForbidden(server, name, result);",
        "const call = () => delegatingSurface.run(surface, () => readOnlyCall.run(isReadOnly(server), run));",
        'risk === "read" ? call() : writeOutcome.run({ needsVerification: false, timer: new Map() }, call)',
    ]),
    a("mcp/src/rate-limit-budget.ts", "a spent budget refuses a write before it is sent and never touches a write's answer, so the SDK classification ErrorResult takes as input stays truthful (Fail, ErrorResult limited)", [
        "if (budget?.refused) {\n" +
            "            if (retried) return refusedRead(budget.refused);\n" +
            "            throw budget.refused;\n" +
            "        }\n" +
            "        const response = await dispatch(input, init);\n" +
            "        if (!budget || response.status !== 429 || !retried) return response;",
    ]),
    a("mcp/src/result.ts", "defineGuardedTool: same scope at issue and consume, execute the stored preview", [
        "toolName: name,\n" +
            "                            workspaceId,\n" +
            "                            risk,\n" +
            "                            businessArgs: transition.businessArgs,",
        "const issued = await store.issue(scope, preview);",
        "toolName: name,\n" +
            "                            workspaceId: ctx.workspaceId,\n" +
            "                            risk,\n" +
            "                            businessArgs: transition.businessArgs,",
        'const answer = asks ? personsAnswer(extra) : "accept";',
        "const pending = await confirmationStore(ctx).read(transition.confirmToken, scope);",
        'if (answer === "decline" || answer === "cancel") {',
        '.then(() => true, (err: unknown) => err instanceof ConfirmationError && err.confirmation !== "unavailable");\n                            throw notConfirmed(answer, withdrawn);',
        "const storedPreview = (await confirmationStore(ctx).consume(",
        'if (answer !== "accept") throw notConfirmed(answer);',
        "result = await handlers.execute(storedPreview, extra, transition.businessArgs);",
    ]),
    a("mcp/src/result.ts", "every invocation is authorized before its handler, and so before its confirmation is consumed (RefusedAtOnce)", [
        "throwIfRequestAborted();\n            await authorizeToolRequest(server, name);\n            const outcome = await handler();",
    ]),
    a("mcp/src/ask-person.ts", "which calls ask, what counts as a yes, and what the reply to a no says (AskProcs, Answer, NothingSentIsTruthful)", [
        'if ((risk !== "destructive" && risk !== "privileged") || unattended.has(server)) return false;',
        'return answer.action === "accept" && answer.content?.[QUESTION] !== true ? "decline" : answer.action;',
        "    if (!withdrawn) {\n        return new GuidedError(",
        "The person said no. Nothing was sent to Clockify.",
        "The person closed the question without an answer. Nothing was sent to Clockify.",
    ]),
    a("mcp/src/tool-authorization.ts", "a read-only deployment refuses everything but a read (RefusedAtOnce)", [
        'if (authorization.readOnly && risk !== "read") {\n        throw new ToolAuthorizationError(',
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
    a("cli/src/commands/batch.ts", "taking a row, the stop check and the call share a synchronous section (Take, Start)", [
        "const send = (row: Row) =>\n" +
            '                stop.signal.aborted ? { ...described(row), outcome: "skipped" as Outcome } : attempt(sdk, client, row, control);',
        "while (next < rows.length) {\n" +
            "                    const row = rows[next++]!;\n" +
            '                    const result = await (row.operation.name === "invoiceItems.delete" ? deleteLine(row) : send(row));',
    ]),
    a("cli/src/commands/batch.ts", "the delete of an invoice line waits for the earlier one of that invoice, and is rejected without a send when that was not applied (Dequeue)", [
        "const LINES_CHANGED = {\n" +
            '    outcome: "rejected" as Outcome,',
        "const earlier = lineDeletes.get(invoiceId);",
        "const before = (await earlier)?.outcome;\n" +
            '                    return before === "rejected" || before === "unknown" ? { ...described(row), ...LINES_CHANGED } : send(row);',
        "lineDeletes.set(invoiceId, result);",
    ]),
    a("cli/src/commands/batch.ts", "Answer and Wake: only a read waits out a 429. A write is resent only after Clockify's own refusal, ended by the stop signal, and refused every time is rejected and stops the batch; one that does not name the record that it changes is sent once, and its refusal stops no other row; a write answered with another 429 or any other error reply is unknown and stops the batch (AM-4)", [
        "const RATE_LIMIT_WAITS = policy.retry.batchWaits;",
        "const FIRST_WAIT_MS = policy.retry.batchBase;",
        "const LONGEST_WAIT_MS = policy.retry.batchCap;",
        "const READ_BACK = \"Read the record back. The write may have applied. Do not send this row again.\";",
        "const record = sdk.currentRecord(row.operation, row.input);",
        "for (let waits = 0; ; waits += 1) {",
        "const options = { maxRetries: policy.retry.batchInner, abortSignal: quit.signal };",
        "const call = () => sdk.callOperation(client, row.operation.name, row.input, options);",
        'const once = row.operation.effect === "read" || record !== undefined;',
        "const answer = once ? await call() : await sdk.resendRefusedWrite(call, { signal: stop.signal });",
        "const data = await responseData(row.operation, answer);",
        "if (row.operation.expectsId && !sdk.entityId(data)) throw new Error(\"The created record has no ID.\");",
        "return { ...described(row), outcome: \"ok\" as Outcome, data: data ?? null };",
        "const promoted = sdk.promoteApiError(err);",
        'const refused = row.operation.effect !== "read" && sdk.isClockifyRateLimitRefusal(err);',
        "if (refused && record === undefined) stop.abort();",
        "if (promoted instanceof sdk.RateLimitError && (row.operation.effect === \"read\" || policy.retry.batchWrite429)) {",
        "const wait = promoted.retryAfterMs ?? FIRST_WAIT_MS * 2 ** waits;",
        "if (waits < RATE_LIMIT_WAITS && wait <= LONGEST_WAIT_MS) {",
        "await delay(wait, undefined, { signal: stop.signal }).catch(() => undefined);",
        "if (!stop.signal.aborted) continue;",
        "if (interrupted(control)) control.cut += 1;",
        "stop.abort();",
        "if (quit.signal.aborted) control.cut += 1;",
        "const outcome: Outcome =\n                row.operation.effect === \"read\"\n                    ? \"failed\"\n                    : refused || sdk.classifyWriteOutcome(err) === \"definitely-failed\" ? \"rejected\" : \"unknown\";",
        "...(outcome === \"unknown\"\n                    ? { recovery: [READ_BACK, hasOwnAdvice(err) && classified?.recovery]",
    ]),
    a("cli/src/commands/batch.ts", "an unknown outcome stops both modes, and every result is reported (Answer, GiveUp, Report)", [
        'if (result.outcome === "unknown" || (result.outcome !== "ok" && opts.onError === "stop")) stop.abort();\n' +
            "                    results.push(result);\n" +
            "                    if (streams) await report([rowLine(result, output)]);",
        "if (!streams) await report(dataLines(results, output));",
    ]),
    a("cli/src/commands/batch.ts", "an output that cannot be written, or that nobody reads after the second interrupt, stops the batch, and its results go to stderr (LoseOutput, Write)", [
        "try {\n" +
            "                    for (const line of lines) await writeLine(line, interrupts.abandoned);\n" +
            "                } catch {\n" +
            "                    unwritten += 1;\n" +
            "                    stop.abort();\n" +
            "                }",
        "for (const result of results) console.error(JSON.stringify(result));",
    ]),
    a("cli/src/commands/batch.ts", "an interrupt stops the batch, the second aborts the requests in flight, and the command waits for every worker (Interrupt, GiveUp, Finish)", [
        "const interrupts = watchInterrupts(\n" +
            "                () => {\n" +
            '                    printWarning("Waiting for the requests in flight. Interrupt again to give them up.", output);\n' +
            "                    stop.abort(INTERRUPTED);\n" +
            "                },\n" +
            "                () => {\n" +
            "                    quit.abort();\n" +
            "                },\n" +
            "            );",
        "await Promise.all(Array.from({ length: Math.min(opts.concurrency, rows.length) }, worker));",
    ]),
    a("cli/src/interrupts.ts", "the first signal stops, and the second gives up and stops waiting for a reader (Interrupt, Write)", [
        'const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;',
        "const release = () => {\n        for (const signal of SIGNALS) process.off(signal, handle);\n    };",
        "if (exitCode === undefined) {\n" +
            "            exitCode = signalExitCode(signal);\n" +
            "            onStop();\n" +
            '        } else if (signal !== "SIGHUP") {\n' +
            "            release();\n" +
            "            onQuit();\n" +
            "            setTimeout(() => {\n" +
            "                abandoned.abort();\n" +
            "            }, UNREAD_OUTPUT_MS).unref();\n" +
            "        }",
        "for (const signal of SIGNALS) process.on(signal, handle);",
    ]),
    a("cli/src/stdout.ts", "a write ends when it is taken, fails or is abandoned (Write)", [
        "if (abandoned?.aborted) {\n            abandon();\n            return;\n        }",
        'abandoned?.addEventListener("abort", abandon);',
        "if (err) reject(err);\n            else resolve();",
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
        "async function currentReadiness(): Promise<boolean> {\n        if (!isReady()) return false;\n        const probed = await readiness();",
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
        "const handlerDone = handlers.enter(request);\n            void nodeHandler(boundedRequest, response).catch(() => {",
        "}).finally(handlerDone);",
    ]),
    a("mcp/src/http-main.ts", "process deadline armed synchronously after shutdown() queues the drain (Deadline; A6)", [
        "const pending = shutdown(reason);\n" +
            '        if (runtime.state.kind === "draining" && runtime.state.deadline === undefined) {\n' +
            "            const deadline = setTimeout(() => {",
        "process.exit(1);\n            }, SHUTDOWN_DEADLINE_MS);",
    ]),
    a("mcp/src/http-main.ts", "closeServer: wait for handlers, then briefly for connections, force-close last (HandlersIdle, DropIncomplete, CloseResolved, LastCut; F5)", [
        "if (!running.delete(request) || running.size > 0) return;",
        "if (running.size === 0) return Promise.resolve();",
        "for (const request of running) if (!request.complete) request.destroy();",
        "async function closeServer(server: Server, handlers: HandlerTracker): Promise<void> {\n" +
            "    const closed = new Promise<void>((resolve) => {\n" +
            "        server.close(() => {",
        "server.closeIdleConnections();\n    const lastCut = performance.now() + SHUTDOWN_DEADLINE_MS - LAST_CONNECTIONS_MS;",
        "timer = setTimeout(resolve, ms);",
        "const lastBodies = setTimeout(() => { handlers.dropIncomplete(); }, LAST_BODIES_MS);",
        "await Promise.race([handlers.idle(), wait(SHUTDOWN_DEADLINE_MS)]);\n        server.closeIdleConnections();",
        "await Promise.race([closed, wait(Math.min(LAST_CONNECTIONS_MS, lastCut - performance.now()))]);",
        "} finally {\n        clearTimeout(timer);\n        clearTimeout(lastBodies);\n    }\n    server.closeAllConnections();\n}",
    ]),
];
function a(file, model, fragments) {
    return { file, model, fragments };
}
function gen(model, fragments) {
    return [a(GENERATED, model, fragments), a(EMITTER, model, fragments)];
}

const COVERAGE = [
    ["testkit/addon.mjs", "emulateAddon, signer, read, receiver, timedOut, dispatch, issueInstallation, unusual, closed, refusal, exchange, sendLifecycle, viewerToken", ADDON, "Init, Works, SentStatus, Dispatch, Finish, Timeout, Expire, StaleIgnored, SettingsPreserveStatus, OnlyInstallRevives, DispatchBounded, OnlyCurrentWorks, OnlyActiveWorks, AccessNeedsAnswer, AccessWaits, AccessEndsFirst, SuccessOpens"],
    ["testkit/emulator-faults.mjs", "faultControls, control, inject, stored, aimed, matches, take", FAULTS, "Init, Stored, Aimed, Matches, Take, TargetBound, MatchingReadsOnly, ConsumptionBound"],
    [GENERATED, "request, prepareRequest, callFailure, makePassthroughRequest, preparePassthrough, validatedBaseUrl, runAttempts, executeRequest, dispatchTemplate, isBlockedRedirectError, isTerminalTransportError, abortable, discardBody, abortableDelay", SDK, "GStart, GenMayRetry, GeneratedRespectsPolicy, GCatch, GRetry, GAbandonOnSignal, GLateResponse, GOnCResolved, GOnCRejected, GSettle, GSleepDone, GSleepAbort, TimerFires, Abort, BodyReadDone, BodyReadCancelled, WrapCause"],
    [GENERATED, "repeatClass, isReadOnlyMethod, isRetryableMutation, isClockifyRateLimitBody, failedToConnect, shouldRetryResponse, readResponse, parseBody, markBodyError, localBodyError, bodyReadFailure", SDK, "RepeatOptions, GRepeatable, Limit, Spendable, WriteSentAtMostOnce, ReadOnly, MutationOptIn, ReadRetry, Verified, RateAnswers, ReadFault, LocalBodyError, BodyReadFailed, GConsumeDone, GStrictDecodeFailed, GBodyReadFailed, GErrorBodyReadFailed, GLimitedUser404, ForeignErrorKeepsStatus, Empty404Uncertain"],
    [EMITTER, "writeCore, operationSpecSource, requestRuntimeSourceWithTimeoutAndRetry", SDK, "ExpectsId, GenMayRetry, Verified, RateAnswers, ReadFault, GOnCResolved, GCatch, BodySigAborted, TimerFires"],
    [GENERATED, "makePassthroughRequest, retargetRequest, runAttempts, cloneForAttempt, cancelUpload, dispatchTemplate, keepAbortable, parseBody", LINKS, "Kept, Clones, Roots, Active, Start, Dispatch, RespondRetryable, BackoffDone, RespondFinal, ReadDone, CallRejects"],
    [EMITTER, "requestRuntimeSourceWithTimeoutAndRetry", LINKS, "Kept, Clones, Preflight, FreePending, FreeTemplates, ReleaseOnReturn"],
    ["wrapper/composed-fetch.ts", "composedFetch, dispatch, runWithRetries", LINKS, "Kept, Clones, Roots, Start, HookDone, Dispatch, RespondRetryable, RespondFinal"],
    ["wrapper/composed-fetch.ts", "composedFetch, dispatch, runWithRetries, safeHook, timedAttempt, assertNotRedirect, mergeRetryPolicy", SDK, "CDispatch, CRespond, ComposedDeadline, ComposedAttemptBounded, CInflightAborted, CLateResponse, CPost, CSleep, LatchBlocked, CRepeatable, Limit, Unlisted, Spendable, UnlistedStatusEndsCall, ComposedRetryable, CSigAborted, ComposedRespectsPolicy"],
    ["wrapper/internal/redirect-not-allowed-error.ts", "RedirectNotAllowedError, followNotAllowed, blockedResponse", SDK, "CBlockedBeforeSend, LatchBlocked, WrapCause, Classify"],
    ["wrapper/internal/authenticated-boundary-fetch.ts", "authenticatedBoundaryFetch, validateClockifyBaseUrl", SDK, "HostRejected, PassthroughRejectsFollow, CBlockedBeforeSend, CDispatch"],
    ["wrapper/create-client.ts", "createClockifyClient", SDK, "GenMayRetry, ComposedRetryable"],
    [GENERATED, "admitWrite, beforeFirstAttempt, withdrawNotSent", SDK, "GStart, PolicyRefuses, Classify, RefusalEvidence"],
    ["wrapper/write-guard.ts", "writeGuard, decideWrite, identify, readWorkspace", SDK, "PolicyRefuses"],
    ["wrapper/plan-guard.ts", "planGuard, checkPlan, checkSettings, readRequiredFields", SDK, "PolicyRefuses"],
    ["wrapper/role-guard.ts", "checkRole", SDK, "PolicyRefuses"],
    ["wrapper/internal/role-lookup.ts", "createRoleLookup, applies", SDK, "PolicyRefuses"],
    ["wrapper/errors.ts", "classifyWriteOutcome, promoteApiError, promoteUnlatched, mapAddonTokenRestriction, preserveAmbiguousAttempt, hadAmbiguousAttempt", SDK, "Classify, CRespond, RefusalEvidence, WriteOutcomeSound"],
    ["wrapper/rate-limit.ts", "createRequestPacer, release, send, rejectUnsent, markSent", SDK, "CBlockedBeforeSend, CDispatch, TimerFires, Classify"],
    ["wrapper/bounded-fetch.ts", "boundedFetch, oversized, finish, abort", SDK, "CDispatch, CRespond, ReadFault, TimerFires, GBodyReadFailed, GErrorBodyReadFailed"],
    ["wrapper/operation-receipt.ts", "toOperationReceipt, toOperationErrorReceipt, entityId", SDK, "Classify, RefusalEvidence, GMissingId"],
    ["wrapper/write-outcome.ts", "runWrite, rawFailure, checkAnswer, failure, resolveUncertainWrite", SDK, "Classify, WriteOutcome, GRawFailure, RawErrorInspected, GMissingId, CreateExtractor, CreateIdChecked, Resolve, WaitForMarker, ReadMarker, UncertainStopsWrites"],
    ["wrapper/lag.ts", "createClockifyLag, wait, confirmedAbsent", SDK, "WaitForMarker, ReadMarker, ReadbackOrder, ReadbackBound"],
    ["wrapper/iter.ts", "mapPage, positive, iterPages, IncompletePagesError, RepeatedPageError", ITER, "Init, Read, Skip, Repeat, Accept, Remember, Advance, Complete, Truncate, PageLimit, Cancel"],
    ["wrapper/internal/page-fingerprint.ts", "pageWords, fields, id", ITER, "Identity, Repeated, Remember, SeenIsComplete"],
    ["wrapper/internal/response-page.ts", "pageResponse, pageMetadata, headerPage", ITER, "Read, Skipped, Skip, Complete"],
    ["wrapper/compose.ts", "runComposition, rollback, classifyStepFailure, leftBehindNote", COMPOSE, "RunStep, AllStepsDone, UndoStep, FinishFailed"],
    ["mcp/src/tools/workflows/resolve.ts", "createWorkPackage, createTracker", COMPOSE, "McpWorkPackageSteps, RunStep, UndoStep, SaysClean"],
    ["mcp/src/http-auth.ts", "probeKey, probeQueue, remember, keyVerifier", VERIFY_KEY, "Start, Join, Release, Finish, TimedOut, Remember"],
    ["mcp/src/http-auth.ts", "apiKeyStrategy", API_KEY, "Request, Sweep"],
    ["mcp/src/orchestration/confirmation.ts", "forBinding, issueBound, makeRoom, deleteStored, transitionConsume, verifyStored, pruneExpired, storageKey", API_KEY, "Request, MakeRoom, Consume, Sweep, Tick, Remember"],
    ["mcp/src/result.ts", "dispatchedWrite, provesNotApplied, invokeTool, errorResult, staysApplied, offerRepeatWhenRateLimited, offerNewPreview, explainForbidden", RECOVERY, "Fail, Apply, ErrorResult"],
    ["mcp/src/rate-limit-budget.ts", "rateLimitBudgetFetch, withRateLimitBudget, rateLimitRefusal, refusedByBudget", RECOVERY, "Fail, ErrorResult"],
    ["mcp/src/write-guard.ts", "guidedWriteGuard", RECOVERY, "Fail"],
    ["mcp/src/result.ts", "classifyGuardedCall, defineGuardedTool, confirmationStore", CONFIRM, "IssueCommit, Read, Answer, MayAct, ConsumeDelete, Execute"],
    ["mcp/src/ask-person.ts", "asksPerson, personsAnswer, notConfirmed, configureUnattended", CONFIRM, "Read, Answer, MayAct, SaidNo, SaysNothingSent"],
    ["mcp/src/tool-authorization.ts", "authorizeToolRequest, configureToolAuthorization", CONFIRM, "Load, RefusedAtOnce"],
    ["mcp/src/server.ts", "buildServer", CONFIRM, "Load, RefusedAtOnce"],
    ["wrapper/errors.ts", "promoteApiError, classifyWriteOutcome", BATCH, "Answer, OutcomeIsTruthful, WriteSentOnce"],
    ["wrapper/write-outcome.ts", "clockifyRefusal, sendWhileRefused, resendRefusedWrite", BATCH, "Answer, Wake, ReadsResentOnlyAfter429, WriteSentOnce"],
    ["wrapper/internal/current-record.ts", "currentRecord", BATCH, "Init, Answer, CurrentSentOnce"],
    ["cli/src/commands/batch.ts", "parseRows, attempt, registerBatchCommand", BATCH, "Take, Start, Dequeue, LinesInOrder, Answer, ReadsResentOnlyAfter429, WriteSentOnce, UnknownStopsBatch, OutcomeIsTruthful, Wake, Interrupt, GiveUp, LoseOutput, Write, Finish"],
    [GENERATED, "repeatClass, runAttempts, executeRequest, failedToConnect, failureMayHaveApplied, answerMayHaveApplied", AMBIG, "Limit, CanRepeat, Spend, ReadBudgetBounded, RepeatHarmless, Clears, Verdict, HarmlessRepeatsBounded"],
    ["wrapper/composed-fetch.ts", "runWithRetries", AMBIG, "Limit, CanRepeat, Spend, RepeatHarmless"],
    ["wrapper/errors.ts", "classifyWriteOutcome, hadAmbiguousAttempt, isClockifyRateLimitRefusal", AMBIG, "Attempt, Verdict, DecideWrite"],
    ["wrapper/write-outcome.ts", "runWrite, sendOnce, refusalPauseMs, pause, failure, resolveUncertainWrite", AMBIG, "DecideWrite, Settle, Search, ConfirmWait, OutcomeTruthful, AmbiguousEnds, RefusalsBounded"],
    ["wrapper/lag.ts", "confirmedAbsent", AMBIG, "Search, ConfirmWait"],
    ["wrapper/internal/plan-engine.ts", "dispatch, settleOutcome", AMBIG, "Attempt, DecideWrite, Absent, NoBlindResend, WriteSentAtMostOnce"],
    ["wrapper/internal/plan-readback.ts", "readBackChange, searchCreated", AMBIG, "Search, Absent"],
    ["wrapper/internal/plan-readback.ts", "undecidable, notShown, unshown, untouched", AMBIG, "Search, NoDuplicateApplication, OutcomeTruthful"],
    ["wrapper/internal/plan-engine.ts", "dispatch, settleOutcome, settleShared, abandoned", SHARED, "Reserve, Finalize, Round, ReadBack, Settle, LiveOwnerKept, FailedIsTruthful"],
    ["wrapper/internal/name-key.ts", "storedName, withoutEnd", AMBIG, "Search, Absent"],
    ["cli/src/commands/batch.ts", "attempt", AMBIG, "ReadRepeats, DecideRead, DecideWrite"],
    ["wrapper/bulk.ts", "mapBoundedStream, streamBounded, start, pull, onAbort", STREAM, "Pull, PullItem, PullEnd, PullError, Settle, Yield, End, ConsumerNext, ConsumerLeave, ReturnDone, Abort"],
    ["cli/src/interrupts.ts", "watchInterrupts", BATCH, "Interrupt, Write"],
    ["cli/src/stdout.ts", "writeLine", BATCH, "LoseOutput, Write"],
    ["mcp/src/remote/confirmations.ts", "issue, read, consume, verifyConsumedRow, pruneExpiredConfirmations, insertConfirmation", CONFIRM, "IssuePrune, IssueLock, IssueCred, IssueQuota, IssueCommit, Read, ConsumeDelete, Verified, Execute, Sweep"],
    ["mcp/src/remote/credentials.ts", "load, disablePrincipal, setCredential, revokeCredential", CONFIRM, "Load, AdminLock, AdminCommit"],
    ["mcp/src/remote/context.ts", "createPostgresContextResolver", CONFIRM, "Load"],
    ["mcp/src/remote/sql.ts", "withTransaction", CONFIRM, "IssueLock, IssueCommit, AdminCommit"],
    ["mcp/migrations/001_remote.sql", "mcp_principals, mcp_credentials, mcp_confirmations", CONFIRM, "Row, OwnerMatch"],
    ["mcp/src/http-main.ts", "shutdown, beginBoundedShutdown, createHandlerTracker, closeServer", DRAIN, "Sigterm, HandlerRunning, HandlersIdle, DropIncomplete, CloseResolved, LastCut, CloseFallback, ServiceClose, PoolEnd, Deadline"],
    ["mcp/src/http.ts", "createClockifyMcpHttpHandler, isReady, currentReadiness, setReady, close, dispatchHttpRequest, cachedReadiness", DRAIN, "Arrive, AuthDone, ProbeDone"],
    ["mcp/src/http-mcp-post.ts", "createMcpPostPipeline, handle, serveAdmittedMcpPost", DRAIN, "AuthDone, ProbeDone, DbStep, Work"],
    ["mcp/src/http-node.ts", "toClockifyMcpNodeHandler, endRefusedRequest, endStalledResponse", DRAIN, "Connect, Arrive, Finish, ClientDisconnect, HandlerRunning"],
];
const COVERED_FILES = [...new Set([...COVERAGE.map(([file]) => file), ...ANCHORS.map(anchor => anchor.file)])];
// The generated runtime is untracked; generatedRequestMatches ties it to the pinned emitter.
const PINNED_FILES = COVERED_FILES.filter((file) => file !== GENERATED).sort();
const MODELS = new Map(PINNED_FILES.map((file) => [file, [...new Set(COVERAGE.filter(([f]) => f === file).map(([, , spec]) => "formal/" + spec))]]));
const readCovered = (file) => existsSync(path.join(ROOT, file)) ? readFileSync(path.join(ROOT, file), "utf8") : undefined;
const pinDrift = () => pinIssues(existsSync(PINS) ? readFileSync(PINS, "utf8") : "", PINNED_FILES, readCovered, MODELS);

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
if (flag("--pin")) {
    writeFileSync(PINS, formatPins(PINNED_FILES, readCovered));
    console.log(`Pinned ${PINNED_FILES.length} covered sources in ${path.relative(ROOT, PINS)}.`);
    process.exit(0);
}
if (flag("--pins")) {
    const drift = pinDrift();
    console.log(drift.length > 0 ? "DRIFT: " + drift.join("\n       ") : `${PINNED_FILES.length} covered sources match their reviewed pins.`);
    process.exit(drift.length > 0 ? 4 : 0);
}
if (flag("--anchors")) {
    const drift = checkAnchors();
    console.log(drift.length > 0 ? "DRIFT: these code facts the models are built on are gone. Re-derive the named model part, then rerun:"
        : `${ANCHORS.length} anchors and ${COVERAGE.length} coverage rows match the source.`);
    printDrift(drift);
    process.exit(drift.length > 0 ? 4 : 0);
}
const onlyIndex = args.indexOf("--only");
const only = onlyIndex === -1 ? undefined : args[onlyIndex + 1];
const exceptIndex = args.indexOf("--except");
const ALL_RUNS = [...DEFAULT_RUNS, ...MUTANT_RUNS, ...DEEP_RUNS];
if (flag("--list")) {
    for (const r of ALL_RUNS) console.log(`${r.id.padEnd(30)} ${r.cfg ?? `${r.base} + ${JSON.stringify(r.set)}`}`);
    process.exit(0);
}
let runs;
if (exceptIndex !== -1) {
    const except = args[exceptIndex + 1];
    runs = DEFAULT_RUNS.filter((r) => r.id !== except);
    if (runs.length !== DEFAULT_RUNS.length - 1) die(1, `--except needs the id of one run of the current-code suite, not ${JSON.stringify(except)}`);
} else if (only !== undefined) {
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

function checkAnchors() {
    const drift = [];
    for (const [file, functions, spec, operators] of COVERAGE) {
        const source = path.join(ROOT, file);
        const model = path.join(FORMAL, spec);
        const missing = missingCoverageNames(existsSync(source) ? readFileSync(source, "utf8") : "", functions,
            existsSync(model) ? readFileSync(model, "utf8") : "", operators);
        if (missing.length) drift.push({ file, model: spec, missing: missing.join(", ") });
    }
    for (const anchor of ANCHORS) {
        const file = path.join(ROOT, anchor.file);
        if (!existsSync(file)) {
            drift.push({ ...anchor, missing: "(file is gone)" });
            continue;
        }
        const missing = firstMissingFragment(readFileSync(file, "utf8"), anchor.fragments);
        if (missing !== undefined) drift.push({ ...anchor, missing });
    }
    const runtime = path.join(ROOT, GENERATED);
    const emitter = path.join(ROOT, EMITTER);
    if (existsSync(runtime) && existsSync(emitter) &&
        !generatedRequestMatches(readFileSync(runtime, "utf8"), readFileSync(emitter, "utf8"))) {
        drift.push({ file: GENERATED, model: "generated SDK runtime differs from its emitter", missing: "regenerate with make sdk-codegen" });
    }
    return drift;
}

function printDrift(drift) {
    for (const d of drift) console.log(`  ${d.file}: ${d.model}\n      missing: ${d.missing}`);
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
    if (expect === "pass") return { ...p, verdict: p.pass && result.code === 0 ? "PASS" : "UNEXPECTED" };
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
const sync = pinDrift();
console.log(`TLC: ${jar} (${JAR_VERSION})   reviewed sources: ${PINNED_FILES.length} pinned by content   runs: ${runs.length}`);
const t0 = Date.now();
const CORES = Math.max(2, cpus().length);
const HEAVY = new Set(["api-key-confirm", "sdk-full", "sdk-deep", "confirm-deep", "confirm-race", "confirm-clients"]);
const want = (run) => runs.length === 1 ? CORES : Math.min(CORES, HEAVY.has(run.id) ? Math.max(2, Math.floor(CORES / 2)) : 2);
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
    printDrift(drift);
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
console.log(`\nexit ${exitCode} (${{ 0: "all clear", 1: "UNEXPECTED result -- see above", 2: "only known findings", 4: "source drift -- review the correspondence, then pin with --pin" }[exitCode]})`);
process.exit(exitCode);
