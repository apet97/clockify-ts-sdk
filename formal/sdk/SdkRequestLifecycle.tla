--------------------------- MODULE SdkRequestLifecycle ---------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS
    GenMaxRetries, ComposedMaxRetries, RmmChoices, PolicyChoices, MethodChoices,
    PassthroughBodyRead, MUT_TrustStreamError, MUT_AllowBadUtf8,
    MUT_AcceptRawFailure, MUT_DisableCreateId, MUT_IgnoreExtractor, MUT_NoComposedDeadline,
    REVERT_F1, REVERT_F1_RESIDUAL, REVERT_ErrorBodyDropsStatus,
    MUT_StrictJsonReturnsText, REVERT_StrictReadDropsStatus, REVERT_StrictCutIsDecodeError,
    REVERT_LateResponseLeaks, REVERT_GenLateResponseLeaks,
    MUT_IdemKeyRetriesPost, MUT_OptInAllWrites, MUT_ComposedAllowsPost, MUT_IgnoreAbort,
    MUT_FollowRedirects, MUT_NoHostCheck, MUT_DispatchTemplateNoClone,
    MUT_StatuslessIsDefinite, MUT_ComposedIgnoresBudget, MUT_BodySignalDetached,
    MUT_BodyCutIsDefinite, MUT_BodyCutRetriesPost, MUT_SentFailureIsNeverSent,
    MUT_BodyCutRetriesWrite, MUT_TimeoutIgnoresUnsentMark,
    MUT_TimeoutRetriesAnsweredWrite, MUT_BodyTimeoutRetriesWrite,
    MUT_CRetry429, MUT_GRetry429, MUT_CRetry5xx, MUT_GRetry5xx,
    MUT_CRetryIO, MUT_GRetryIO, MUT_RetryOversized, MUT_RetryDecode, MUT_RetryMissingId,
    MUT_ReadbackResends, MUT_ReadbackThird,
    MUT_RateLimitIsDefinite, MUT_ErrorReplyIsDefinite, MUT_IncompleteIsDefinite, MUT_MissingIdIsDefinite,
    MUT_IgnorePriorMark, MUT_IgnoreStatusPolicy, MUT_RetryTimeout,
    MUT_IgnoreRepeatClass, MUT_UseComposedOptIn, MUT_SkipConfirm, MUT_RetryConnect,
    REVERT_StatusListNotFinal, REVERT_CheckNotMarked, REVERT_QueueFullNotMarked

ReadOnly == {"GET", "HEAD", "OPTIONS"}
MutationOptIn == {"PUT", "DELETE"}
Writes == MutationOptIn \cup {"POST", "PATCH"}
\* AM-4: one repeat budget per call, shared by both loops. Its limit is at most
\* the larger configured count, so attempts index up to that.
MaxBudget == IF GenMaxRetries > ComposedMaxRetries THEN GenMaxRetries ELSE ComposedMaxRetries
GAttempts == 0..MaxBudget
Statuses == {"limited404", "2xx", "3xx", "4xx", "clockify429", "proxy429", "5xx"}
RateLimits == {"clockify429", "proxy429"}
Transport == {"timeout", "io", "connect", "abort", "redirect", "blocked", "queueFull", "oversized", "typeError"}
BodyFailures == {"bodyCut", "errorBodyCut", "oversized", "decodeError", "missingId"}
ReadbackPhases == {"settle", "readback1", "confirmWait", "readback2"}
ReadResults == {"found", "absent", "unreadable"}

\* Wire evidence is independent of the SDK's inspection. Only the first two
\* samples carry Clockify's own message within the 429 read limit. The
\* transports do not send a write again after any 429, so this model takes
\* each of them as an answer to a write that may have applied (A2). runWrite
\* takes Clockify's own message as the proof that it did not, and sends the
\* write again: that is in AmbiguousWrite.
\* Keep boundary values literal so changing the reader limit cannot move the
\* expected result along with it.
RefusalLimit == 65536
ResponseLimit == 32 * 1024 * 1024
RefusalBodies(wire) ==
    IF wire = "clockify429" THEN {
        [message |-> "Too many requests",  bytes |-> 64,    complete |-> TRUE],
        [message |-> "Too many requests!", bytes |-> 65536, complete |-> TRUE]}
    ELSE {
        [message |-> "Too many requests!", bytes |-> 65537, complete |-> TRUE],
        [message |-> "Too many requests!", bytes |-> 64,    complete |-> FALSE],
        [message |-> "unknown",            bytes |-> 64,    complete |-> TRUE],
        [message |-> "none",               bytes |-> 0,     complete |-> TRUE]}
Verified(sample) ==
    /\ sample.complete /\ sample.bytes <= RefusalLimit
    /\ sample.message \in {"Too many requests", "Too many requests!"}
RateAnswers(wire) ==
    {IF Verified(sample) THEN "clockify429" ELSE "proxy429" : sample \in RefusalBodies(wire)}

VARIABLES
    method, rmm, policy, genMax, cMax, allow429, idem, path, redirectMode, body, host, repeat, fixed,
    gpc, gAttempt, gResp, winner, bodyRead, reportedStatus, final,
    cpc, cAttempt, cOut, cTemplateUsed, cApplied, cBlocked, cLate,
    userAborted, dispatches, applied, spent, closed,
    uncertainSeen, dispatchesAtUncertainty, readbackCount, readbackResult,
    dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
    dispatchAfterBlocked, cutSeen, dispatchAfterCut, unsentTimeout

env == <<method, rmm, policy, genMax, cMax, allow429, idem, path, redirectMode, body, host, repeat, fixed>>
result == <<bodyRead, reportedStatus, final>>
gvars == <<gpc, gAttempt, gResp, winner, result>>
cvars == <<cpc, cAttempt, cOut, cTemplateUsed, cApplied, cBlocked, cLate>>
physical == <<dispatches, applied>>
budget == <<spent, closed>>
history == <<uncertainSeen, dispatchesAtUncertainty>>
marker == <<readbackCount, readbackResult>>
ghost == <<dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
           dispatchAfterBlocked, cutSeen, dispatchAfterCut, unsentTimeout>>
vars == <<env, gvars, cvars, userAborted, physical, budget, history, marker, ghost>>

Standalone == path = "composed"
Typed == path \in {"request", "create", "limitedUsers"}
ExpectsId == path = "create"
RetryPath == policy # "none"
ComposedRetryable ==
    CASE policy = "none" -> {}
      [] policy = "readonly" -> ReadOnly
      [] policy = "putdelete" -> ReadOnly \cup MutationOptIn
                                 \cup (IF MUT_ComposedAllowsPost THEN {"POST"} ELSE {})

\* AM-4 repeat classes (request.ts repeatClass). A read may repeat. A
\* harmless write has observed evidence that a repeat is harmless for the
\* caller's token type and may repeat only when the caller opts in. Every
\* other write, including any raw (passthrough or composed) write, is sent
\* once. A harmless POST or PATCH is modelled so the method gates are checked.
RepeatOptions ==
    IF method \in ReadOnly THEN {"read"}
    ELSE IF path \in {"passthrough", "composed"} THEN {"write"}
    ELSE {"write", "harmless"}

\* executeRequest: repeatable = read || (harmless-write && retryMutationMethods && PUT/DELETE).
GRepeatable ==
    /\ ~Standalone
    /\ \/ repeat = "read"
       \/ /\ rmm \/ (MUT_UseComposedOptIn /\ policy = "putdelete")
          /\ repeat = "harmless" \/ MUT_IgnoreRepeatClass
          /\ method \in MutationOptIn \/ MUT_OptInAllWrites
       \/ MUT_IdemKeyRetriesPost /\ method = "POST" /\ idem
\* runWithRetries: the policy's methods and a read or harmless class.
CRepeatable == RetryPath /\ method \in ComposedRetryable /\ repeat # "write"
\* The call's one budget (RepeatBudget). A per-call maxRetries fixes it at
\* the generated limit. Otherwise a repeatable composed loop raises it to the
\* larger of the two. A standalone composed fetch owns its budget.
Limit ==
    LET g == IF GRepeatable THEN genMax ELSE 0
        c == IF CRepeatable THEN cMax ELSE 0
    IN CASE Standalone -> c
         [] fixed -> g
         [] OTHER -> IF g > c THEN g ELSE c
\* A composed loop that declines a status its policy does not list closes the
\* budget: the generated loop has a status list of its own.
Spendable == spent < Limit /\ (~closed \/ REVERT_StatusListNotFinal)
Unlisted(s) == s \in {"limited404", "3xx", "4xx"} \/ (s \in RateLimits /\ ~allow429)
GenMayRetry == GRepeatable /\ Spendable
\* The pre-AM-4 opt-in that broken variants reuse to resend a write: an
\* opted-in PUT or DELETE within the generated count, whatever its class.
WriteMutantGate == rmm /\ method \in MutationOptIn /\ gAttempt < genMax

CSigAborted(g) == userAborted \/ winner[g] # "none"
BodySigAborted == IF MUT_BodySignalDetached THEN winner[gAttempt] # "none" ELSE CSigAborted(gAttempt)
LostAnswer == method \in Writes /\ cOut[gAttempt] = "2xx"
Settled == final # "pending"
PassthroughRejectsFollow == path = "passthrough" /\ redirectMode = "follow" /\ ~MUT_FollowRedirects
HostRejected == host = "untrusted" /\ ~MUT_NoHostCheck

\* A marked error comes from a retry loop, when an earlier attempt of a
\* repeated harmless write may have applied it (AmbiguousWrite), or from an
\* older client. Promotion and add-on remapping preserve this evidence.
Mappings == {"raw", "promote", "addon"}
Marked == {"marked", "marked-promote", "marked-addon"}
Classify(mapping) ==
    CASE mapping \in Marked /\ ~MUT_IgnorePriorMark -> "possibly-committed"
      [] final \in {"connect", "blocked"} -> "definitely-failed"
      [] final = "queueFull" /\ ~REVERT_QueueFullNotMarked -> "definitely-failed"
      [] final = "timeout" /\ unsentTimeout -> "definitely-failed"
      [] final \in RateLimits /\ MUT_RateLimitIsDefinite -> "definitely-failed"
      [] final = "4xx" /\ MUT_ErrorReplyIsDefinite -> "definitely-failed"
      [] final = "io" /\ MUT_StatuslessIsDefinite -> "definitely-failed"
      [] final = "bodyCut" /\ MUT_BodyCutIsDefinite -> "definitely-failed"
      [] final = "errorBodyCut" /\ gResp = "4xx" /\ MUT_IncompleteIsDefinite -> "definitely-failed"
      [] final = "missingId" /\ MUT_MissingIdIsDefinite -> "definitely-failed"
      [] final = "typeError" -> "unknown"
      [] final \in {"ok", "pending"} -> "none"
      [] OTHER -> "possibly-committed"

\* What runWrite says about one call that ended with an unmarked error. Two
\* cases are in AmbiguousWrite and not here: the resends after Clockify's own
\* 429, which end as refused, and the marked calls of the harmless class.
WriteOutcome ==
    CASE final = "ok" -> "created"
      [] Classify("promote") = "definitely-failed" -> "refused"
      [] OTHER -> "possibly-committed"

Init ==
    /\ method \in MethodChoices
    /\ rmm \in RmmChoices
    /\ policy \in PolicyChoices
    /\ genMax \in GAttempts
    /\ cMax \in (IF RetryPath THEN 0..ComposedMaxRetries ELSE {0})
    /\ allow429 \in (IF RetryPath THEN BOOLEAN ELSE {TRUE})
    /\ idem \in (IF method = "POST" THEN BOOLEAN ELSE {FALSE})
    /\ path \in {"request", "passthrough"} \cup
        (IF method = "POST" THEN {"create", "limitedUsers"} ELSE {}) \cup
        (IF ~rmm /\ ~idem /\ genMax = 0 THEN {"composed"} ELSE {})
    /\ redirectMode \in (IF path # "passthrough"
                          THEN {IF MUT_FollowRedirects THEN "follow" ELSE "manual"}
                          ELSE {"manual", "error", "follow"})
    /\ body \in (IF path = "passthrough" THEN {"ok", "disturbed"} ELSE {"ok"})
    /\ host \in IF Standalone THEN {"trusted"} ELSE {"trusted", "untrusted", "untrusted-optin"}
    /\ repeat \in RepeatOptions
    /\ fixed \in (IF RetryPath /\ ~Standalone THEN BOOLEAN ELSE {FALSE})
    /\ gpc = "start" /\ gAttempt = 0 /\ gResp = "none" /\ bodyRead = "none"
    /\ reportedStatus = "none" /\ final = "pending"
    /\ winner = [g \in GAttempts |-> "none"]
    /\ cpc = [g \in GAttempts |-> "idle"]
    /\ cAttempt = [g \in GAttempts |-> 0]
    /\ cOut = [g \in GAttempts |-> "none"]
    /\ cTemplateUsed = [g \in GAttempts |-> FALSE]
    /\ cApplied = [g \in GAttempts |-> FALSE]
    /\ cBlocked = [g \in GAttempts |-> FALSE]
    /\ cLate = [g \in GAttempts |-> "none"]
    /\ userAborted = FALSE /\ dispatches = 0 /\ applied = 0 /\ spent = 0 /\ closed = FALSE
    /\ uncertainSeen = FALSE /\ dispatchesAtUncertainty = 0
    /\ readbackCount = 0 /\ readbackResult = "none"
    /\ dispatchedAfterAbort = FALSE /\ authLeaked = FALSE /\ replayFailedAfterDispatch = FALSE
    /\ blockedSeen = FALSE /\ dispatchAfterBlocked = FALSE
    /\ cutSeen = FALSE /\ dispatchAfterCut = FALSE /\ unsentTimeout = FALSE

RecordUncertainty(condition) ==
    IF method \in Writes /\ condition /\ ~uncertainSeen
      THEN /\ uncertainSeen' = TRUE /\ dispatchesAtUncertainty' = dispatches
      ELSE UNCHANGED history

GSettle(outcome, status, readState) ==
    /\ final' = outcome /\ reportedStatus' = status /\ bodyRead' = readState
    /\ gpc' = IF method \in Writes /\ ~Standalone THEN "classify" ELSE "done"
    /\ UNCHANGED budget

\* runAttempts spends one unit of the call's budget for every repeat.
GRetry ==
    /\ gpc' = "sleep" /\ spent' = spent + 1
    /\ UNCHANGED <<result, closed>>

WrapCause(cause) ==
    CASE cause = "connect" /\ path = "passthrough" -> "io"
      [] cause = "redirect" /\ REVERT_F1 -> "io"
      [] OTHER -> cause

\* Transport exceptions repeat only a repeatable call. A write that was
\* answered 2xx before its timeout was applied, so it does not repeat, the
\* harmless class included. The broken variants send a write class again. The
\* two timeout locations are separate so a hook race and a cut body have
\* distinct tests.
FaultyCatch(cause) ==
    \/ MUT_GRetryIO /\ cause = "io"
    \/ MUT_RetryConnect /\ cause = "connect"
    \/ cause = "timeout" /\ ((MUT_RetryTimeout /\ cpc[gAttempt] = "inflight")
       \/ (LostAnswer /\ ((gpc = "wait" /\ MUT_TimeoutRetriesAnsweredWrite)
                          \/ (gpc = "consume" /\ MUT_BodyTimeoutRetriesWrite))))

GCatch(cause) ==
    IF cause = "blocked" THEN GSettle("blocked", "none", "none")
    ELSE IF cause = "redirect" /\ ~REVERT_F1 THEN GSettle("redirect", "3xx", "none")
    ELSE IF cause = "abort" \/ (userAborted /\ cause # "timeout") THEN GSettle("abort", "none", "none")
    ELSE IF ~userAborted /\ cause # "oversized"
              /\ \/ GenMayRetry /\ ~(cause = "timeout" /\ LostAnswer)
                 \/ WriteMutantGate /\ FaultyCatch(cause)
      THEN GRetry
      ELSE GSettle(WrapCause(cause), IF cause = "timeout" /\ LostAnswer THEN "2xx" ELSE "none", "none")

\* admitWrite: the client's write policy judges a write once, after the checks of the call and before its first
\* attempt. It sends only reads. beforeFirstAttempt puts NOT_SENT on its refusal, on a failed check of the call and on
\* the error of a supplier, so each is classified as a request that was blocked before the send. The caller's abort
\* reason gets no mark. The mark does not count on an AbortError or a TimeoutError of a policy or a supplier, such as a
\* token request with a timeout of its own: that call settles as "abort", although the caller did not abort it.
PolicyRefuses == method \in Writes /\ ~Standalone /\ gAttempt = 0

GStart ==
    /\ gpc = "start" /\ ~Settled
    /\ IF userAborted
         THEN /\ GSettle("abort", "none", "none") /\ UNCHANGED cvars
       ELSE IF PassthroughRejectsFollow \/ HostRejected \/ body = "disturbed"
         THEN /\ GSettle(IF REVERT_CheckNotMarked THEN "typeError" ELSE "blocked", "none", "none") /\ UNCHANGED cvars
       ELSE \/ /\ PolicyRefuses /\ UNCHANGED cvars
               /\ \E outcome \in {"blocked", "abort"} : GSettle(outcome, "none", "none")
            \/ /\ gpc' = "wait"
               /\ cpc' = [cpc EXCEPT ![gAttempt] = "hook"]
               /\ cAttempt' = [cAttempt EXCEPT ![gAttempt] = 0]
               /\ UNCHANGED <<result, cOut, cTemplateUsed, cApplied, cBlocked, cLate>>
    /\ UNCHANGED <<budget, env, gAttempt, gResp, winner, userAborted, physical, history, marker, ghost>>

GAbandonOnSignal ==
    /\ gpc \in {"wait", "consume"} /\ CSigAborted(gAttempt)
    /\ LET timedOut == winner[gAttempt] = "timeout"
       IN IF ~timedOut THEN GCatch("abort")
          ELSE IF cBlocked[gAttempt] THEN GCatch("redirect")
          ELSE GCatch("timeout")
    /\ cLate' = [cLate EXCEPT ![gAttempt] = IF gpc = "wait" /\ @ = "none" THEN "abandoned" ELSE @]
    /\ cutSeen' = (cutSeen \/ LostAnswer)
    /\ RecordUncertainty(~unsentTimeout)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cBlocked,
                   userAborted, physical, marker, dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch,
                   blockedSeen, dispatchAfterBlocked, dispatchAfterCut, unsentTimeout>>

GLateResponse(g) ==
    /\ cLate[g] = "abandoned" /\ cpc[g] = "resolved"
    /\ cLate' = [cLate EXCEPT ![g] = IF REVERT_GenLateResponseLeaks THEN "leaked" ELSE "discarded"]
    /\ UNCHANGED <<budget, env, gvars, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cBlocked,
                   userAborted, physical, history, marker, ghost>>

GOnCRejected ==
    /\ gpc = "wait" /\ ~CSigAborted(gAttempt) /\ cpc[gAttempt] = "rejected"
    /\ GCatch(cOut[gAttempt])
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, history, marker, ghost>>

\* shouldRetryResponse: a repeatable call repeats on any of these statuses.
\* The body is never evidence.
ReadRetry(s) == s \in RateLimits \cup {"5xx", "408"}

GOnCResolved ==
    /\ gpc = "wait" /\ ~CSigAborted(gAttempt) /\ cpc[gAttempt] = "resolved"
    /\ LET s == cOut[gAttempt]
           retry == \/ GenMayRetry /\ ReadRetry(s)
                    \/ /\ WriteMutantGate
                       /\ \/ MUT_GRetry429 /\ s \in RateLimits
                          \/ MUT_GRetry5xx /\ s = "5xx"
       IN IF retry
            THEN /\ GRetry /\ UNCHANGED gResp
            ELSE /\ gpc' = "consume" /\ gResp' = s /\ UNCHANGED <<result, budget>>
    /\ UNCHANGED <<env, gAttempt, winner, cvars, userAborted, physical, history, marker, ghost>>

Consuming == gpc = "consume" /\ ~CSigAborted(gAttempt)
TypedSuccess == Consuming /\ Typed /\ gResp = "2xx"
PassesBody == PassthroughBodyRead /\ path = "passthrough"

RawFailure == path = "passthrough" /\ method \in Writes /\ gResp # "2xx"

GConsumeDone ==
    /\ Consuming /\ gResp # "limited404" /\ ~RawFailure
    /\ method \in Writes /\ gResp = "2xx" => cApplied[gAttempt]
    /\ GSettle(IF gResp = "2xx" THEN "ok" ELSE gResp, gResp, IF PassesBody THEN "pending" ELSE "none")
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, history, marker, ghost>>

GStrictDecodeFailed ==
    /\ TypedSuccess
    /\ \E error \in {"invalidStrictJson", "invalidUtf8"} :
        IF MUT_RetryDecode /\ WriteMutantGate
        THEN GRetry
        ELSE GSettle(IF MUT_StrictJsonReturnsText \/ (MUT_AllowBadUtf8 /\ error = "invalidUtf8")
                     THEN "ok" ELSE "decodeError", gResp, error)
    /\ RecordUncertainty(TRUE)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, marker, ghost>>

CreateExtractor(option) ==
    IF option = "custom" /\ ~MUT_IgnoreExtractor THEN "custom"
    ELSE IF option = "disabled" /\ MUT_DisableCreateId THEN "disabled"
    ELSE "entityId"

GMissingId ==
    /\ TypedSuccess /\ ExpectsId /\ cApplied[gAttempt]
    /\ \E option \in {"custom", "disabled", "default"}, customId \in BOOLEAN :
        LET valid == option = "custom" /\ customId
            accepted == CASE CreateExtractor(option) = "custom" -> customId
                          [] CreateExtractor(option) = "disabled" -> TRUE
                          [] OTHER -> FALSE
        IN /\ IF MUT_RetryMissingId /\ ~valid /\ gAttempt < genMax
              THEN GRetry
              ELSE GSettle(IF accepted THEN "ok" ELSE "missingId", gResp,
                           IF valid THEN "customId" ELSE "missingId")
           /\ RecordUncertainty(~valid)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, marker, ghost>>

GLimitedUser404 ==
    /\ Consuming /\ gResp = "limited404"
    /\ GSettle("limited404", "4xx", "empty404")
    /\ RecordUncertainty(TRUE)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, marker, ghost>>

GRawFailure ==
    /\ Consuming /\ RawFailure
    /\ \E inspected \in {"complete", "interrupted", "oversized", "timedOut"} :
        LET verdict == CASE MUT_AcceptRawFailure -> "ok"
                         [] inspected = "complete" -> gResp
                         [] inspected = "oversized" -> "oversized"
                         [] inspected = "timedOut" -> "timeout"
                         [] OTHER -> "errorBodyCut"
        IN /\ GSettle(verdict, gResp, IF inspected = "complete" THEN "rawError" ELSE "rawReadFailed")
           /\ RecordUncertainty(inspected # "complete")
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, marker, ghost>>

\* A stream interrupted within the limit and a stream that exceeded it
\* both retain the status. Only the former can reach a read retry.
ReadFault(limit, bytes, interrupted) == IF bytes > limit THEN "oversized" ELSE interrupted
ReadFaults(limit, interrupted) ==
    {ReadFault(limit, bytes, interrupted) : bytes \in {limit, limit + 1}}

LocalBodyError(fault) == fault = "oversized" \/ (MUT_TrustStreamError /\ fault = "foreign429")
BodyReadFailed(fault) == ~LocalBodyError(fault)

GBodyReadFailed ==
    /\ TypedSuccess
    /\ \E fault \in ReadFaults(ResponseLimit, "bodyCut") \cup {"foreign429"} :
       LET retry == IF ~BodyReadFailed(fault) THEN fault = "oversized" /\ MUT_RetryOversized /\ WriteMutantGate
                    ELSE \/ repeat = "read" /\ GenMayRetry
                         \/ MUT_BodyCutRetriesWrite /\ WriteMutantGate
                         \/ MUT_BodyCutRetriesPost /\ method = "POST" /\ gAttempt < genMax
       IN IF retry THEN GRetry
          ELSE IF fault = "foreign429" THEN
              IF LocalBodyError(fault) THEN GSettle("clockify429", "clockify429", "foreignError")
              ELSE GSettle("bodyCut", gResp, "foreignError")
          ELSE IF REVERT_StrictReadDropsStatus THEN GSettle("typeError", "none", "failedRead")
          ELSE IF REVERT_StrictCutIsDecodeError THEN GSettle("decodeError", gResp, "failedRead")
          ELSE GSettle(fault, gResp, "failedRead")
    /\ cutSeen' = (cutSeen \/ method \in Writes)
    /\ RecordUncertainty(TRUE)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, marker,
                   dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
                   dispatchAfterBlocked, dispatchAfterCut, unsentTimeout>>

GErrorBodyReadFailed ==
    /\ Consuming /\ Typed /\ gResp \notin {"2xx", "clockify429", "limited404"}
    /\ \E fault \in ReadFaults(IF gResp = "proxy429" THEN RefusalLimit ELSE ResponseLimit, "errorBodyCut") :
         GSettle(fault, IF REVERT_ErrorBodyDropsStatus THEN "none" ELSE gResp, "failedHttpRead")
    /\ RecordUncertainty(TRUE)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, marker, ghost>>

GSleepAbort ==
    /\ gpc = "sleep" /\ userAborted
    /\ GSettle("abort", "none", "none")
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, physical, history, marker, ghost>>

GSleepDone ==
    /\ gpc = "sleep" /\ ~userAborted /\ gAttempt < MaxBudget
    /\ gAttempt' = gAttempt + 1 /\ gpc' = "start" /\ gResp' = "none"
    /\ UNCHANGED <<budget, env, result, winner, cvars, userAborted, physical, history, marker, ghost>>

CReject(g, why) ==
    /\ cpc' = [cpc EXCEPT ![g] = "rejected"]
    /\ cOut' = [cOut EXCEPT ![g] = why]

\* The authenticated boundary can refuse to follow before a send, and a pacer
\* with a full queue can refuse the request. A redirect returned after a send
\* has a status and is a different outcome. Below a retry policy the pacer marks
\* a copy. The client then withdraws the mark of the error, and the refusal is
\* one more "io". A standalone write passes that error on with its mark.
CBlockedBeforeSend(g) ==
    /\ cpc[g] = "hook" /\ ~CSigAborted(g)
    /\ \E why \in (IF ~RetryPath THEN {"blocked", "queueFull"}
                   ELSE IF Standalone /\ method \in Writes THEN {"queueFull"} ELSE {}) : CReject(g, why)
    /\ UNCHANGED <<budget, env, gvars, cAttempt, cTemplateUsed, cApplied, cBlocked, cLate,
                   userAborted, physical, history, marker, ghost>>

\* Count the permission at the actual send, independently of either
\* layer's retry decision. Zero denotes no outstanding refusal.
CDispatch(g) ==
    /\ cpc[g] = "hook"
    /\ LET sig == CSigAborted(g) IN
       IF sig /\ ~MUT_IgnoreAbort
         THEN /\ CReject(g, "abort") /\ UNCHANGED <<cTemplateUsed, cApplied, physical, ghost>>
       ELSE IF RetryPath /\ cTemplateUsed[g]
         THEN /\ CReject(g, "typeError") /\ replayFailedAfterDispatch' = TRUE
              /\ UNCHANGED <<cTemplateUsed, cApplied, physical, dispatchedAfterAbort,
                             authLeaked, blockedSeen, dispatchAfterBlocked, cutSeen, dispatchAfterCut,
                             unsentTimeout>>
       ELSE /\ cpc' = [cpc EXCEPT ![g] = "inflight"]
            /\ cOut' = [cOut EXCEPT ![g] = "none"]
            /\ dispatches' = dispatches + 1
            /\ \E hit \in (IF method \in Writes THEN BOOLEAN ELSE {FALSE}) :
                 /\ cApplied' = [cApplied EXCEPT ![g] = hit]
                 /\ applied' = applied + (IF hit THEN 1 ELSE 0)
            /\ dispatchedAfterAbort' = (dispatchedAfterAbort \/ sig)
            /\ authLeaked' = (authLeaked \/ host = "untrusted")
            /\ dispatchAfterBlocked' = (dispatchAfterBlocked \/ blockedSeen)
            /\ dispatchAfterCut' = (dispatchAfterCut \/ cutSeen)
            /\ cTemplateUsed' = [cTemplateUsed EXCEPT ![g] = RetryPath /\ MUT_DispatchTemplateNoClone]
            /\ UNCHANGED <<replayFailedAfterDispatch, blockedSeen, cutSeen, unsentTimeout>>
    /\ UNCHANGED <<budget, env, gvars, cAttempt, cBlocked, cLate, userAborted, history, marker>>

\* AM-4: any answer except a 2xx can accompany an applied write, a 429 with
\* Clockify's message and a complete 4xx included. A 2xx means it applied
\* (GConsumeDone checks the typed paths). A never-connected attempt cannot
\* have applied.
Responses(g) ==
    (Statuses \ (IF path = "limitedUsers" THEN {} ELSE {"limited404"})) \cup {"io", "oversized"}
    \cup (IF ~cApplied[g] \/ MUT_SentFailureIsNeverSent THEN {"connect"} ELSE {})
    \cup (IF method \in ReadOnly THEN {"408"} ELSE {})

LatchBlocked(g) ==
    cBlocked' = IF REVERT_F1_RESIDUAL THEN cBlocked ELSE [cBlocked EXCEPT ![g] = TRUE]

CRespond(g) ==
    /\ cpc[g] = "inflight" /\ ~CSigAborted(g)
    /\ \E s \in Responses(g) :
         /\ ~Typed /\ method \in Writes /\ s = "2xx" => cApplied[g]
         /\ cpc' = [cpc EXCEPT ![g] = "post"]
         /\ IF s = "3xx" /\ redirectMode = "manual"
              THEN \E intercept \in (IF RetryPath THEN {TRUE} ELSE BOOLEAN) :
                   /\ cOut' = [cOut EXCEPT ![g] = IF intercept THEN "redirect" ELSE "3xx"]
                   /\ blockedSeen' = (blockedSeen \/ intercept)
                   /\ IF intercept THEN LatchBlocked(g) ELSE UNCHANGED cBlocked
                   /\ UNCHANGED authLeaked
            ELSE IF s = "3xx" /\ redirectMode = "error"
              THEN /\ cOut' = [cOut EXCEPT ![g] = "io"] /\ UNCHANGED <<blockedSeen, authLeaked, cBlocked>>
            ELSE IF s = "3xx" /\ redirectMode = "follow"
              THEN /\ authLeaked' = TRUE /\ cOut' = [cOut EXCEPT ![g] = "2xx"]
                   /\ UNCHANGED <<blockedSeen, cBlocked>>
            ELSE IF s \in RateLimits
              THEN /\ \E answer \in RateAnswers(s) : cOut' = [cOut EXCEPT ![g] = answer]
                   /\ UNCHANGED <<blockedSeen, authLeaked, cBlocked>>
            ELSE /\ cOut' = [cOut EXCEPT ![g] = s] /\ UNCHANGED <<blockedSeen, authLeaked, cBlocked>>
         /\ RecordUncertainty(s \in {"limited404", "3xx", "4xx", "5xx", "clockify429", "proxy429", "io", "oversized"})
    /\ UNCHANGED <<budget, env, gvars, cAttempt, cTemplateUsed, cApplied, cLate, userAborted, physical,
                   marker, dispatchedAfterAbort, replayFailedAfterDispatch,
                   dispatchAfterBlocked, cutSeen, dispatchAfterCut, unsentTimeout>>

CInflightAborted(g) ==
    /\ cpc[g] = "inflight" /\ CSigAborted(g)
    /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "abort"]
    /\ \E ignoresSignal \in (IF RetryPath THEN {TRUE} ELSE BOOLEAN) :
         cLate' = [cLate EXCEPT ![g] = IF ignoresSignal THEN "pending" ELSE @]
    /\ UNCHANGED <<budget, env, gvars, cAttempt, cTemplateUsed, cApplied, cBlocked, userAborted,
                   physical, history, marker, ghost>>

CLateResponse(g) ==
    /\ cLate[g] = "pending"
    /\ \E o \in {"response", "rejection"} :
         cLate' = [cLate EXCEPT ![g] = CASE o = "rejection" -> "rejected"
                                        [] RetryPath /\ REVERT_LateResponseLeaks -> "leaked"
                                        [] ~RetryPath /\ REVERT_GenLateResponseLeaks -> "leaked"
                                        [] OTHER -> "discarded"]
    /\ UNCHANGED <<budget, env, gvars, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cBlocked, userAborted,
                   physical, history, marker, ghost>>

\* A repeatable call repeats on a configured status or a non-terminal
\* transport failure, spending the call's budget. An unlisted status ends the
\* call, also when the policy repeats nothing. The broken variants resend
\* an opted-in PUT or DELETE of the write class, as before AM-4.
CPost(g) ==
    /\ cpc[g] = "post"
    /\ LET o == cOut[g]
           status == IF o \in RateLimits THEN allow429 \/ MUT_IgnoreStatusPolicy
                     ELSE o \in {"io", "connect", "408", "5xx"}
           mayRepeat == IF MUT_ComposedIgnoresBudget THEN cAttempt[g] < ComposedMaxRetries ELSE Spendable
           mutant == /\ policy = "putdelete" /\ method \in MutationOptIn /\ cAttempt[g] < cMax
                     /\ \/ MUT_CRetry429 /\ o \in RateLimits
                        \/ MUT_CRetry5xx /\ o = "5xx"
                        \/ MUT_CRetryIO /\ o = "io"
       IN IF RetryPath /\ ~CSigAborted(g) /\ ((CRepeatable /\ mayRepeat /\ status) \/ mutant)
            THEN cpc' = [cpc EXCEPT ![g] = "sleep"] /\ spent' = spent + 1 /\ UNCHANGED closed
            ELSE /\ cpc' = [cpc EXCEPT ![g] = IF o \in Transport THEN "rejected" ELSE "resolved"]
                 /\ closed' = (closed \/ (RetryPath /\ ~CSigAborted(g) /\ Unlisted(o)))
                 /\ UNCHANGED spent
    /\ UNCHANGED <<env, gvars, cOut, cAttempt, cTemplateUsed, cApplied, cBlocked, cLate, userAborted,
                   physical, history, marker, ghost>>

CSleep(g) ==
    /\ cpc[g] = "sleep"
    /\ IF CSigAborted(g)
         THEN CReject(g, "abort")
       ELSE /\ cAttempt[g] < MaxBudget
            /\ cpc' = [cpc EXCEPT ![g] = "hook"]
            /\ UNCHANGED cOut
    /\ cAttempt' = [cAttempt EXCEPT ![g] = IF CSigAborted(g) THEN @ ELSE @ + 1]
    /\ UNCHANGED <<budget, env, gvars, cTemplateUsed, cApplied, cBlocked, cLate, userAborted,
                   physical, history, marker, ghost>>

Abort ==
    /\ ~userAborted
    /\ \/ ~Settled \/ bodyRead = "pending"
       \/ \E g \in GAttempts : cpc[g] \notin {"idle", "resolved", "rejected"}
    /\ userAborted' = TRUE
    /\ winner' = IF gpc \in {"wait", "consume"} /\ winner[gAttempt] = "none"
                   THEN [winner EXCEPT ![gAttempt] = "caller"] ELSE winner
    /\ UNCHANGED <<budget, env, gpc, gAttempt, gResp, result, cvars, physical, history, marker, ghost>>

\* The timer runs through consume. A queued attempt can prove NOT_SENT
\* only when the pacer sees the original, writable attempt Request. A full
\* queue marks that Request too, and the error hook can still run then.
TimerFires ==
    /\ ~Standalone /\ gpc \in {"wait", "consume"} /\ winner[gAttempt] = "none"
    /\ winner' = [winner EXCEPT ![gAttempt] = "timeout"]
    /\ unsentTimeout' \in (IF MUT_TimeoutIgnoresUnsentMark THEN {TRUE}
                           ELSE IF ~RetryPath /\ (cpc[gAttempt] = "hook" \/ cOut[gAttempt] = "queueFull")
                             THEN BOOLEAN ELSE {FALSE})
    /\ UNCHANGED <<budget, env, gpc, gAttempt, gResp, result, cvars, userAborted, physical, history, marker,
                   dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
                   dispatchAfterBlocked, cutSeen, dispatchAfterCut>>

ComposedDeadline ==
    /\ Standalone /\ ~userAborted
    /\ ~(MUT_NoComposedDeadline /\ cpc[gAttempt] = "post" /\ cOut[gAttempt] \in RateLimits
         /\ method \in ComposedRetryable /\ cAttempt[gAttempt] < cMax /\ allow429)
    /\ gpc = "wait" /\ cpc[gAttempt] \in {"hook", "inflight", "post"}
    /\ CReject(gAttempt, "timeout")
    /\ cLate' = [cLate EXCEPT ![gAttempt] = IF cpc[gAttempt] = "inflight" THEN "pending" ELSE @]
    /\ RecordUncertainty(TRUE)
    /\ UNCHANGED <<budget, env, gvars, cAttempt, cTemplateUsed, cApplied, cBlocked, userAborted, physical, marker, ghost>>

BodyReadDone ==
    /\ bodyRead = "pending" /\ ~BodySigAborted
    /\ bodyRead' = "done"
    /\ UNCHANGED <<budget, env, gpc, gAttempt, gResp, winner, reportedStatus, final, cvars,
                   userAborted, physical, history, marker, ghost>>

BodyReadCancelled ==
    /\ bodyRead = "pending" /\ BodySigAborted
    /\ bodyRead' = "cancelled"
    /\ UNCHANGED <<budget, env, gpc, gAttempt, gResp, winner, reportedStatus, final, cvars,
                   userAborted, physical, history, marker, ghost>>

Resolve(readBack) ==
    /\ gpc = "classify"
    /\ gpc' = IF readBack /\ WriteOutcome = "possibly-committed" THEN "settle" ELSE "done"
    /\ RecordUncertainty(WriteOutcome = "possibly-committed")
    /\ UNCHANGED <<budget, env, gAttempt, gResp, winner, result, cvars, userAborted, physical, marker, ghost>>

\* Each wait either finishes, starting one lookup, or fails (including
\* cancellation). A failed search or an invalid found record is unreadable.
WaitForMarker ==
    /\ gpc \in {"settle", "confirmWait"}
    /\ \/ /\ gpc' = IF gpc = "settle" THEN "readback1" ELSE "readback2"
          /\ readbackCount' = readbackCount + 1 /\ UNCHANGED readbackResult
       \/ /\ gpc' = "done" /\ readbackResult' = "unreadable" /\ UNCHANGED readbackCount
    /\ UNCHANGED <<budget, env, gAttempt, gResp, winner, result, cvars, userAborted, physical, history, ghost>>

ReadMarker ==
    /\ gpc \in {"readback1", "readback2"}
    /\ readbackResult' \in ReadResults
    /\ IF readbackResult' = "absent" /\ gpc = "readback2" /\ MUT_ReadbackResends
         THEN /\ gpc' = "start" /\ final' = "pending" /\ reportedStatus' = "none" /\ bodyRead' = "none"
       ELSE /\ gpc' = IF readbackResult' = "absent" /\ ~MUT_SkipConfirm /\ (gpc = "readback1" \/ MUT_ReadbackThird)
                      THEN "confirmWait" ELSE "done"
            /\ UNCHANGED result
    /\ UNCHANGED <<budget, env, gAttempt, gResp, winner, cvars, userAborted, physical, history, readbackCount, ghost>>

Quiescent ==
    /\ gpc = "done" /\ bodyRead # "pending"
    /\ \A g \in GAttempts : cpc[g] \in {"idle", "resolved", "rejected"}
    /\ UNCHANGED vars

Next ==
    \/ GStart \/ GAbandonOnSignal \/ GOnCRejected \/ GOnCResolved \/ GConsumeDone
    \/ GLimitedUser404 \/ GRawFailure \/ ComposedDeadline
    \/ GStrictDecodeFailed \/ GMissingId \/ GBodyReadFailed \/ GErrorBodyReadFailed
    \/ GSleepAbort \/ GSleepDone
    \/ \E g \in GAttempts : CDispatch(g) \/ CBlockedBeforeSend(g) \/ CRespond(g) \/ CInflightAborted(g)
                            \/ CLateResponse(g) \/ GLateResponse(g) \/ CPost(g) \/ CSleep(g)
    \/ Abort \/ TimerFires \/ BodyReadDone \/ BodyReadCancelled
    \/ \E readBack \in BOOLEAN : Resolve(readBack)
    \/ WaitForMarker \/ ReadMarker \/ Quiescent

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ method \in Writes \cup ReadOnly
    /\ gpc \in {"start", "wait", "consume", "sleep", "classify", "done"} \cup ReadbackPhases
    /\ gAttempt \in GAttempts /\ repeat \in RepeatOptions /\ spent \in Nat /\ closed \in BOOLEAN
    /\ gResp \in Statuses \cup {"408", "none"} /\ reportedStatus \in Statuses \cup {"408", "none"}
    /\ final \in Statuses \cup Transport \cup BodyFailures \cup {"ok", "pending", "timeout", "408"}
    /\ bodyRead \in {"none", "pending", "done", "cancelled", "failedHttpRead", "invalidStrictJson", "failedRead", "missingId",
                    "customId", "empty404", "invalidUtf8", "foreignError", "rawError", "rawReadFailed"}
    /\ \A g \in GAttempts :
         /\ cpc[g] \in {"idle", "hook", "inflight", "post", "sleep", "resolved", "rejected"}
         /\ cOut[g] \in Statuses \cup Transport \cup {"none", "408"}
         /\ cBlocked[g] \in BOOLEAN /\ cApplied[g] \in BOOLEAN
         /\ cLate[g] \in {"none", "abandoned", "pending", "discarded", "leaked", "rejected"}
         /\ winner[g] \in {"none", "caller", "timeout"} /\ cAttempt[g] \in GAttempts
    /\ uncertainSeen \in BOOLEAN /\ dispatchesAtUncertainty \in 0..dispatches
    /\ cutSeen \in BOOLEAN /\ dispatchAfterCut \in BOOLEAN /\ unsentTimeout \in BOOLEAN
    /\ readbackCount \in Nat /\ readbackResult \in ReadResults \cup {"none"}

\* AM-4: a write of the write class is sent at most once, by either loop.
WriteSentAtMostOnce == method \in Writes /\ repeat = "write" => dispatches <= 1
\* Only an opted-in harmless PUT or DELETE is ever sent again.
NoUnsafeRedispatch ==
    method \in Writes /\ dispatches > 1 =>
        /\ repeat = "harmless" /\ method \in MutationOptIn
        /\ (rmm \/ policy = "putdelete")

AtMostOneApplication == method \in Writes /\ repeat = "write" => applied <= 1
\* Both loops spend one budget per call.
RetryBudget == dispatches <= 1 + Limit
\* retryableStatusCodes decides for the call: neither loop repeats after it
\* declined a status.
UnlistedStatusEndsCall == closed => gpc # "sleep" /\ cpc[gAttempt] # "sleep"
UncertainStopsWrites == repeat = "write" /\ uncertainSeen => dispatches = dispatchesAtUncertainty

GeneratedRespectsPolicy ==
    method \in Writes /\ gpc = "sleep" =>
        repeat = "harmless" /\ rmm /\ method \in MutationOptIn

ComposedRespectsPolicy ==
    \A g \in GAttempts : cpc[g] = "sleep" /\ method \in Writes =>
        /\ policy = "putdelete" /\ method \in MutationOptIn /\ repeat = "harmless"
        /\ cOut[g] \in RateLimits => allow429

ReadbackBound == readbackCount <= 2

ReadbackOrder ==
    /\ (gpc \in ReadbackPhases \/ readbackResult # "none") =>
         method \in Writes /\ ~Standalone /\ uncertainSeen /\ WriteOutcome = "possibly-committed"
    /\ gpc = "settle" => readbackCount = 0
    /\ gpc = "readback1" => readbackCount = 1
    /\ gpc = "confirmWait" => readbackCount = 1 /\ readbackResult = "absent"
    /\ gpc = "readback2" => readbackCount = 2 /\ readbackResult = "absent"
    /\ gpc = "done" /\ readbackResult = "absent" => readbackCount = 2

AuthStaysOnTrustedOrigin == ~authLeaked
NoDispatchAfterAbort == ~dispatchedAfterAbort
AbortCancelsPassthroughBody == (bodyRead = "pending" /\ userAborted) => BodySigAborted
ReplayIsComplete == ~replayFailedAfterDispatch
AbandonedResponseIsReleased == \A g \in GAttempts : cLate[g] # "leaked"
BlockedRedirectIsTerminal == ~dispatchAfterBlocked
BodyCutEndsWrite == repeat = "write" => ~dispatchAfterCut

\* Scoped to the write class: a harmless write may have applied on an earlier
\* attempt of the same call (exclusions.md).
WriteOutcomeSound ==
    Settled /\ method \in Writes /\ repeat = "write" =>
        \A mapping \in Mappings \cup Marked :
            Classify(mapping) = "definitely-failed" => applied = 0 /\ ~uncertainSeen

RefusalEvidence ==
    Settled /\ method \in Writes /\ final # "ok" =>
        /\ \A mapping \in Marked : Classify(mapping) = "possibly-committed"
        /\ \A mapping \in Mappings :
            IF final \in {"connect", "blocked", "queueFull"} \/ (final = "timeout" /\ unsentTimeout)
              THEN Classify(mapping) = "definitely-failed"
              ELSE Classify(mapping) = "possibly-committed"

StrictDecodeKeepsStatus ==
    bodyRead \in {"invalidStrictJson", "invalidUtf8"} => gResp = "2xx" /\ reportedStatus = gResp /\ final = "decodeError"

ComposedAttemptBounded ==
    Standalone /\ ~userAborted /\ gpc = "wait" /\ cpc[gAttempt] \in {"hook", "inflight", "post"}
        => ENABLED ComposedDeadline

CreateIdChecked ==
    /\ bodyRead = "missingId" => WriteOutcome = "possibly-committed" /\ reportedStatus = "2xx"
    /\ bodyRead = "customId" => WriteOutcome = "created"

RawErrorInspected ==
    /\ bodyRead = "rawError" => final = gResp /\ reportedStatus = gResp /\ WriteOutcome # "created"
    /\ bodyRead = "rawReadFailed" => WriteOutcome = "possibly-committed" /\ reportedStatus = gResp

Empty404Uncertain ==
    bodyRead = "empty404" => reportedStatus = "4xx" /\ WriteOutcome = "possibly-committed"

ForeignErrorKeepsStatus ==
    bodyRead = "foreignError" => final = "bodyCut" /\ reportedStatus = gResp /\ gResp = "2xx"

BodyCutKeepsStatus ==
    bodyRead = "failedRead" => gResp = "2xx" /\ reportedStatus = gResp /\ final \in {"bodyCut", "oversized"}

ErrorBodyKeepsStatus ==
    bodyRead = "failedHttpRead" =>
        gResp \notin {"none", "2xx"} /\ reportedStatus = gResp /\ final \in {"errorBodyCut", "oversized"}

AnsweredTimeoutKeepsStatus ==
    final = "timeout" /\ LostAnswer => reportedStatus = "2xx"
=============================================================================
