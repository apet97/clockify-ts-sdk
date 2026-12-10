--------------------------- MODULE SdkRequestLifecycle ---------------------------
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    GenMaxRetries,
    ComposedMaxRetries,
    RmmChoices,
    PolicyChoices,
    MethodChoices,
    TimeoutChoices,
    PassthroughBodyRead,
    REVERT_F1,
    REVERT_F1_RESIDUAL,
    REVERT_F2,
    REVERT_AddonDropsLatch,
    REVERT_ErrorBodyDropsStatus,
    MUT_RawResponseDropsLatch,
    MUT_StrictJsonReturnsText,
    REVERT_StrictReadDropsStatus,
    REVERT_LateResponseLeaks,
    REVERT_GenLateResponseLeaks,
    MUT_IdemKeyRetriesPost,
    MUT_ComposedAllowsPost,
    MUT_PlatformIgnoresAbort,
    MUT_FollowRedirects,
    MUT_NoHostCheck,
    MUT_DispatchTemplateNoClone,
    MUT_StatuslessIsDefinite,
    MUT_ComposedIgnoresBudget,
    MUT_NoGenAmbiguous,
    MUT_NoComposedAmbiguous,
    MUT_PromoteDropsLatch,
    MUT_BodySignalDetached,
    MUT_BodyCutIsDefinite,
    MUT_BodyCutRetriesPost,
    REVERT_StrictCutIsDecodeError,
    MUT_SentFailureIsNeverSent,
    REVERT_WrapDropsLatch,
    MUT_BodyCutRetriesWrite,
    MUT_UnsentIgnoresAmbiguity,
    MUT_TimeoutIgnoresUnsentMark,
    MUT_TimeoutRetriesAnsweredWrite,
    MUT_BodyTimeoutRetriesWrite

AllMethods   == {"GET", "PUT", "DELETE", "POST", "PATCH"}
ReadOnly     == {"GET", "HEAD", "OPTIONS"}
MutationOptIn == {"PUT", "DELETE"}
Writes       == {"PUT", "DELETE", "POST", "PATCH"}
GAttempts    == 0..GenMaxRetries
Statuses     == {"2xx", "3xx", "4xx", "5xx"}

VARIABLES
    method, rmm, policy, genMax, cMax, idem, path, redirectMode, body,
    host, timeoutSet,
    gpc, gAttempt, gResp, winner, gAmbig, bodyRead,
    cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, cLate,
    userAborted, dispatches, applied, final,
    dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
    dispatchAfterBlocked, cutSeen, dispatchAfterCut, unsentTimeout

env   == <<method, rmm, policy, genMax, cMax, idem, path, redirectMode, body,
           host, timeoutSet>>
gvars == <<gpc, gAttempt, gResp, winner, gAmbig, bodyRead>>
cvars == <<cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, cLate>>
\* unsentTimeout is the NOT_SENT latch on the last timeout error; the rest are ghosts.
\* cutSeen: a write that received a 2xx status lost its answer, so it applied or may have: its
\* body was cut, or its timeout fired while a hook or the body read still ran (LostAnswer).
ghost == <<dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
           dispatchAfterBlocked, cutSeen, dispatchAfterCut, unsentTimeout>>
vars  == <<env, gvars, cvars, userAborted, dispatches, applied, final, ghost>>

GenMayRetry ==
    /\ genMax > 0
    /\ \/ method \in ReadOnly
       \/ rmm /\ method \in MutationOptIn
       \/ MUT_IdemKeyRetriesPost /\ method = "POST" /\ idem

ComposedRetryable ==
    CASE policy = "none"      -> {}
      [] policy = "readonly"  -> ReadOnly
      [] policy = "putdelete" -> ReadOnly \cup MutationOptIn
                                   \cup (IF MUT_ComposedAllowsPost THEN {"POST"} ELSE {})

CSigAborted(g) == userAborted \/ (timeoutSet /\ winner[g] # "none")

BodySigAborted ==
    IF MUT_BodySignalDetached /\ timeoutSet THEN winner[gAttempt] # "none" ELSE CSigAborted(gAttempt)

GAmbigNext == IF REVERT_F2 \/ MUT_NoGenAmbiguous THEN gAmbig ELSE gAmbig \/ method \in Writes
CAmbigNext(g) == IF REVERT_F2 \/ MUT_NoComposedAmbiguous THEN cAmbig[g] ELSE cAmbig[g] \/ method \in Writes

FinalLatched == ~REVERT_F2 /\ (gAmbig \/ cAmbig[gAttempt])

\* The current attempt of a write received a 2xx status. composed-fetch marks the attempt
\* with it (ANSWERED_2XX) before any hook runs, and consume records it, so the generated
\* catch never sends the write again, whatever ended the attempt: a timeout that wins while
\* the afterResponse hook runs (gpc "wait") or while consume reads the body (gpc "consume").
\* A cut body ends the write in GBodyReadFailed.
LostAnswer == method \in Writes /\ cOut[gAttempt] = "2xx"
WriteAnswered == LostAnswer
    /\ ~(gpc = "wait" /\ MUT_TimeoutRetriesAnsweredWrite)
    /\ ~(gpc = "consume" /\ MUT_BodyTimeoutRetriesWrite)

Classify(mapping) ==
    CASE final = "api4xx" -> IF FinalLatched
                                         /\ ~(path = "passthrough" /\ MUT_RawResponseDropsLatch /\ ~cAmbig[gAttempt])
                                         /\ ~(mapping = "promote" /\ MUT_PromoteDropsLatch)
                                         /\ ~(mapping = "addon" /\ REVERT_AddonDropsLatch)
                                         THEN "possibly-committed" ELSE "definitely-failed"
           [] final = "api5xx"      -> "possibly-committed"
           [] final = "apiNoStatus" -> IF MUT_StatuslessIsDefinite THEN "definitely-failed"
                                                                  ELSE "possibly-committed"
           \* A 2xx whose body read failed: the server answered, so the write applied
           \* or may have.
           [] final = "bodyCut"     -> IF MUT_BodyCutIsDefinite THEN "definitely-failed"
                                                              ELSE "possibly-committed"
           \* A connect-phase failure sent nothing on its own attempt; an earlier
           \* ambiguous attempt of the same write still makes it possibly committed.
           [] final = "apiNeverSent" -> IF FinalLatched
                                           /\ ~(mapping = "promote" /\ MUT_PromoteDropsLatch)
                                           /\ ~REVERT_WrapDropsLatch
                                           THEN "possibly-committed" ELSE "definitely-failed"
           \* The transport held the attempt unsent (a request pacer) when the timer
           \* fired, and no earlier attempt of the write was ambiguous.
           [] final = "timeout"     -> IF unsentTimeout THEN "definitely-failed" ELSE "possibly-committed"
           [] final = "abort"       -> "possibly-committed"
           [] final = "blocked"     -> "unknown"
           [] OTHER                 -> "none"

Settled == final # "pending"

Init ==
    /\ method \in MethodChoices
    /\ rmm \in RmmChoices
    /\ policy \in PolicyChoices
    /\ genMax \in GAttempts
    /\ cMax \in (IF policy = "none" THEN {0} ELSE 0..ComposedMaxRetries)
    /\ idem \in (IF method = "POST" THEN BOOLEAN ELSE {FALSE})
    /\ path \in {"request", "passthrough"}
    /\ redirectMode \in (IF path = "request"
                           THEN {IF MUT_FollowRedirects THEN "follow" ELSE "manual"}
                           ELSE {"manual", "error", "follow"})
    /\ body \in (IF path = "passthrough" THEN {"ok", "disturbed"} ELSE {"ok"})
    /\ host \in {"trusted", "untrusted", "untrusted-optin"}
    /\ timeoutSet \in TimeoutChoices
    /\ gpc = "start" /\ gAttempt = 0 /\ gResp = "none" /\ gAmbig = FALSE /\ bodyRead = "none"
    /\ winner = [g \in GAttempts |-> "none"]
    /\ cpc = [g \in GAttempts |-> "idle"]
    /\ cAttempt = [g \in GAttempts |-> 0]
    /\ cOut = [g \in GAttempts |-> "none"]
    /\ cTemplateUsed = [g \in GAttempts |-> FALSE]
    /\ cApplied = [g \in GAttempts |-> FALSE]
    /\ cAmbig = [g \in GAttempts |-> FALSE]
    /\ cBlocked = [g \in GAttempts |-> FALSE]
    /\ cLate = [g \in GAttempts |-> "none"]
    /\ userAborted = FALSE /\ dispatches = 0 /\ applied = 0 /\ final = "pending"
    /\ dispatchedAfterAbort = FALSE /\ authLeaked = FALSE
    /\ replayFailedAfterDispatch = FALSE /\ blockedSeen = FALSE
    /\ dispatchAfterBlocked = FALSE /\ cutSeen = FALSE /\ dispatchAfterCut = FALSE
    /\ unsentTimeout = FALSE

PassthroughRejectsFollow == path = "passthrough" /\ redirectMode = "follow" /\ ~MUT_FollowRedirects
HostRejected == host = "untrusted" /\ ~MUT_NoHostCheck

\* client.fetch() rejects with the raw transport error, which classifies as
\* unknown; apiNoStatus stands for it, as it does for neterr.
WrapCause(cause) ==
    CASE cause = "timeout"  -> "timeout"
      [] cause = "abort"    -> "abort"
      [] userAborted        -> "abort"
      [] cause = "connfail" -> IF path = "request" THEN "apiNeverSent" ELSE "apiNoStatus"
      [] OTHER              -> "apiNoStatus"

GSettle(outcome) ==
    /\ final' = outcome
    /\ gpc' = "done"
    /\ bodyRead' = IF PassthroughBodyRead /\ path = "passthrough" /\ outcome \in {"ok", "api4xx", "api5xx"}
                     THEN "pending" ELSE "none"
    /\ UNCHANGED gAmbig

GRetry ==
    /\ gpc' = "sleep"
    /\ gAmbig' = GAmbigNext
    /\ UNCHANGED <<final, bodyRead>>

GCatch(cause) ==
    IF cause = "blocked" /\ ~REVERT_F1
      THEN GSettle("blocked")
    ELSE IF cause = "abort"
      THEN GSettle("abort")
    ELSE IF cause = "timeout" /\ userAborted
      THEN GSettle("timeout")
    ELSE IF userAborted
      THEN GSettle("abort")
    ELSE IF ~GenMayRetry \/ gAttempt >= genMax \/ WriteAnswered
      THEN GSettle(WrapCause(cause))
    ELSE GRetry

GStart ==
    /\ gpc = "start"
    /\ ~Settled
    /\ IF userAborted
         THEN /\ GSettle("abort") /\ UNCHANGED <<gAttempt, gResp, winner, cvars>>
       ELSE IF path = "passthrough" /\ (PassthroughRejectsFollow \/ HostRejected)
         THEN /\ GSettle("typeError") /\ UNCHANGED <<gAttempt, gResp, winner, cvars>>
       ELSE IF path = "request" /\ HostRejected
         THEN /\ GSettle("typeError") /\ UNCHANGED <<gAttempt, gResp, winner, cvars>>
       ELSE IF body = "disturbed"
         THEN /\ GSettle("typeError") /\ UNCHANGED <<gAttempt, gResp, winner, cvars>>
       ELSE /\ gpc' = "wait"
            /\ cpc' = [cpc EXCEPT ![gAttempt] = "hook"]
            /\ cAttempt' = [cAttempt EXCEPT ![gAttempt] = 0]
            /\ UNCHANGED <<final, gAttempt, gResp, winner, gAmbig, bodyRead, cOut, cTemplateUsed, cApplied,
                           cAmbig, cBlocked, cLate>>
    /\ UNCHANGED <<env, userAborted, dispatches, applied, ghost>>

GAbandonOnSignal ==
    /\ gpc \in {"wait", "consume"}
    /\ CSigAborted(gAttempt)
    /\ LET timedOut == timeoutSet /\ winner[gAttempt] = "timeout"
       IN IF ~timedOut
            THEN GCatch("abort")
          ELSE IF cBlocked[gAttempt] /\ ~REVERT_F1_RESIDUAL
            THEN GCatch("blocked")
          ELSE GCatch("timeout")
    /\ cLate' = [cLate EXCEPT ![gAttempt] = IF gpc = "wait" /\ @ = "none" THEN "abandoned" ELSE @]
    /\ cutSeen' = (cutSeen \/ LostAnswer)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked,
                   userAborted, dispatches, applied, dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch,
                   blockedSeen, dispatchAfterBlocked, dispatchAfterCut, unsentTimeout>>

GLateResponse(g) ==
    /\ cLate[g] = "abandoned" /\ cpc[g] = "resolved"
    /\ cLate' = [cLate EXCEPT ![g] = IF REVERT_GenLateResponseLeaks THEN "leaked" ELSE "discarded"]
    /\ UNCHANGED <<env, gvars, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, userAborted,
                   dispatches, applied, final, ghost>>

GOnCRejected ==
    /\ gpc = "wait"
    /\ ~CSigAborted(gAttempt)
    /\ cpc[gAttempt] = "rejected"
    /\ GCatch(cOut[gAttempt])
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, dispatches, applied, ghost>>

GOnCResolved ==
    /\ gpc = "wait"
    /\ ~CSigAborted(gAttempt)
    /\ cpc[gAttempt] = "resolved"
    /\ LET s == cOut[gAttempt] IN
       IF GenMayRetry /\ gAttempt < genMax /\ s = "5xx"
         THEN /\ GRetry /\ UNCHANGED gResp
       ELSE /\ gpc' = "consume" /\ gResp' = s /\ UNCHANGED <<final, gAmbig, bodyRead>>
    /\ UNCHANGED <<env, gAttempt, winner, cvars, userAborted, dispatches, applied, ghost>>

HttpErrorOutcome == IF gResp = "4xx" THEN "api4xx" ELSE "api5xx"

GConsumeDone ==
    /\ gpc = "consume"
    /\ ~CSigAborted(gAttempt)
    /\ GSettle(CASE gResp = "2xx" -> "ok"
                 [] gResp \in {"4xx", "5xx"} -> HttpErrorOutcome
                 [] OTHER         -> "apiNoStatus")
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, dispatches, applied, ghost>>

GStrictDecodeFailed ==
    /\ gpc = "consume" /\ path = "request" /\ gResp = "2xx"
    /\ ~CSigAborted(gAttempt)
    /\ final' = IF MUT_StrictJsonReturnsText THEN "ok" ELSE "decodeError"
    /\ gpc' = "done" /\ bodyRead' = "invalidStrictJson"
    /\ UNCHANGED <<env, gAttempt, gResp, winner, gAmbig, cvars, userAborted, dispatches, applied, ghost>>

\* The connection fails while a 2xx body is read, in either decoding mode: a
\* transport failure that keeps its status. A read is retried like a failure
\* before the headers; a write was answered 2xx, so it ends here.
GBodyReadFailed ==
    /\ gpc = "consume" /\ path = "request" /\ gResp = "2xx"
    /\ ~CSigAborted(gAttempt)
    /\ IF ((GenMayRetry /\ (method \in ReadOnly \/ MUT_BodyCutRetriesWrite))
            \/ (MUT_BodyCutRetriesPost /\ method = "POST")) /\ gAttempt < genMax
         THEN GRetry
       ELSE /\ final' = CASE REVERT_StrictReadDropsStatus  -> "typeError"
                           [] REVERT_StrictCutIsDecodeError -> "decodeError"
                           [] OTHER                         -> "bodyCut"
            /\ gpc' = "done" /\ bodyRead' = "failedRead"
            /\ UNCHANGED gAmbig
    /\ cutSeen' = (cutSeen \/ method \in Writes)
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, dispatches, applied,
                   dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
                   dispatchAfterBlocked, dispatchAfterCut, unsentTimeout>>

GErrorBodyReadFailed ==
    /\ gpc = "consume" /\ path = "request" /\ gResp \in {"4xx", "5xx"}
    /\ ~CSigAborted(gAttempt)
    /\ final' = IF REVERT_ErrorBodyDropsStatus THEN "typeError" ELSE HttpErrorOutcome
    /\ gpc' = "done" /\ bodyRead' = "failedHttpRead"
    /\ UNCHANGED <<env, gAttempt, gResp, winner, gAmbig, cvars, userAborted, dispatches, applied, ghost>>

GSleepAbort ==
    /\ gpc = "sleep" /\ userAborted
    /\ GSettle("abort")
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, dispatches, applied, ghost>>

GSleepDone ==
    /\ gpc = "sleep" /\ ~userAborted
    /\ gAttempt < GenMaxRetries
    /\ gAttempt' = gAttempt + 1
    /\ gpc' = "start"
    /\ UNCHANGED <<env, final, gResp, winner, gAmbig, bodyRead, cvars, userAborted, dispatches, applied, ghost>>

RetryPath == policy # "none"

CReject(g, why) ==
    /\ cpc' = [cpc EXCEPT ![g] = "rejected"]
    /\ cOut' = [cOut EXCEPT ![g] = why]

LatchBlocked(g) ==
    cBlocked' = IF REVERT_F1_RESIDUAL THEN cBlocked ELSE [cBlocked EXCEPT ![g] = TRUE]

CDispatch(g) ==
    /\ cpc[g] = "hook"
    /\ LET sig        == CSigAborted(g)
           rejectsAbort == ~MUT_PlatformIgnoresAbort
           cloneFails == RetryPath /\ cTemplateUsed[g]
       IN
       IF RetryPath /\ sig
         THEN /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "abort"]
              /\ UNCHANGED <<cTemplateUsed, cApplied, cBlocked, dispatches, applied, ghost>>
       ELSE IF cloneFails
         THEN /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "typeError"]
              /\ replayFailedAfterDispatch' = TRUE
              /\ UNCHANGED <<cTemplateUsed, cApplied, cBlocked, dispatches, applied, dispatchedAfterAbort,
                             authLeaked, blockedSeen, dispatchAfterBlocked, cutSeen, dispatchAfterCut,
                             unsentTimeout>>
       ELSE IF redirectMode = "follow" /\ ~MUT_FollowRedirects
         THEN /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "blocked"]
              /\ LatchBlocked(g)
              /\ UNCHANGED <<cTemplateUsed, cApplied, dispatches, applied, ghost>>
       ELSE IF sig /\ rejectsAbort
         THEN /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "abort"]
              /\ UNCHANGED <<cTemplateUsed, cApplied, cBlocked, dispatches, applied, ghost>>
       ELSE
            /\ cpc' = [cpc EXCEPT ![g] = "inflight"]
            /\ UNCHANGED <<cOut, cBlocked>>
            /\ dispatches' = dispatches + 1
            /\ \E a \in BOOLEAN :
                 /\ cApplied' = [cApplied EXCEPT ![g] = a /\ method \in Writes]
                 /\ applied' = applied + (IF a /\ method \in Writes THEN 1 ELSE 0)
            /\ dispatchedAfterAbort' = (dispatchedAfterAbort \/ sig)
            /\ authLeaked' = (authLeaked \/ host = "untrusted")
            /\ dispatchAfterBlocked' = (dispatchAfterBlocked \/ blockedSeen)
            /\ dispatchAfterCut' = (dispatchAfterCut \/ cutSeen)
            /\ cTemplateUsed' = [cTemplateUsed EXCEPT ![g] =
                                   @ \/ (RetryPath /\ MUT_DispatchTemplateNoClone)]
            /\ UNCHANGED <<replayFailedAfterDispatch, blockedSeen, cutSeen, unsentTimeout>>
    /\ UNCHANGED <<env, gvars, cAttempt, cAmbig, cLate, userAborted, final>>

CRespond(g) ==
    /\ cpc[g] = "inflight"
    /\ ~CSigAborted(g)
    \* connfail: the connection was never made (DNS, TCP connect, TLS), so the
    \* attempt cannot have applied.
    /\ \E s \in (IF cApplied[g] THEN {"2xx", "3xx", "5xx", "neterr"}
                                   \cup (IF MUT_SentFailureIsNeverSent THEN {"connfail"} ELSE {})
               ELSE IF method \in Writes THEN {"3xx", "4xx", "5xx", "neterr", "connfail"}
               ELSE Statuses \cup {"neterr", "connfail"}) :
         /\ cpc' = [cpc EXCEPT ![g] = "post"]
         /\ IF s = "3xx" /\ redirectMode = "manual"
              THEN /\ cOut' = [cOut EXCEPT ![g] = "blocked"] /\ blockedSeen' = TRUE
                   /\ LatchBlocked(g)
                   /\ UNCHANGED authLeaked
            ELSE IF s = "3xx" /\ redirectMode = "error"
              THEN /\ cOut' = [cOut EXCEPT ![g] = "neterr"] /\ UNCHANGED <<blockedSeen, authLeaked, cBlocked>>
            ELSE IF s = "3xx" /\ redirectMode = "follow"
              THEN /\ authLeaked' = TRUE /\ cOut' = [cOut EXCEPT ![g] = "2xx"]
                   /\ UNCHANGED <<blockedSeen, cBlocked>>
            ELSE /\ cOut' = [cOut EXCEPT ![g] = s] /\ UNCHANGED <<blockedSeen, authLeaked, cBlocked>>
    /\ UNCHANGED <<env, gvars, cAttempt, cTemplateUsed, cApplied, cAmbig, cLate, userAborted, dispatches, applied, final,
                   dispatchedAfterAbort, replayFailedAfterDispatch, dispatchAfterBlocked, cutSeen, dispatchAfterCut,
                   unsentTimeout>>

CInflightAborted(g) ==
    /\ cpc[g] = "inflight"
    /\ CSigAborted(g)
    /\ cpc' = [cpc EXCEPT ![g] = "post"]
    /\ cOut' = [cOut EXCEPT ![g] = "abort"]
    /\ \E ignoresSignal \in (IF RetryPath THEN {TRUE} ELSE BOOLEAN) :
         cLate' = [cLate EXCEPT ![g] = IF ignoresSignal THEN "pending" ELSE @]
    /\ UNCHANGED <<env, gvars, cAttempt, cTemplateUsed, cApplied, cAmbig, cBlocked, userAborted,
                   dispatches, applied, final, ghost>>

CLateResponse(g) ==
    /\ cLate[g] = "pending"
    /\ \E o \in {"response", "rejection"} :
         cLate' = [cLate EXCEPT ![g] = CASE o = "rejection"          -> "rejected"
                                        [] RetryPath /\ REVERT_LateResponseLeaks     -> "leaked"
                                        [] ~RetryPath /\ REVERT_GenLateResponseLeaks -> "leaked"
                                        [] OTHER                    -> "discarded"]
    /\ UNCHANGED <<env, gvars, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, userAborted,
                   dispatches, applied, final, ghost>>

IsError(o) == o \in {"abort", "blocked", "neterr", "connfail", "typeError"}

CBudget == IF MUT_ComposedIgnoresBudget THEN ComposedMaxRetries ELSE cMax

CPost(g) ==
    /\ cpc[g] = "post"
    /\ LET o == cOut[g] IN
       IF ~RetryPath
         THEN /\ IF IsError(o) THEN cpc' = [cpc EXCEPT ![g] = "rejected"]
                               ELSE cpc' = [cpc EXCEPT ![g] = "resolved"]
              /\ UNCHANGED cAmbig
       ELSE IF IsError(o)
         THEN IF o = "blocked" \/ CSigAborted(g) \/ o = "abort"
                   \/ cAttempt[g] >= CBudget \/ method \notin ComposedRetryable
                THEN /\ cpc' = [cpc EXCEPT ![g] = "rejected"] /\ UNCHANGED cAmbig
              ELSE /\ cpc' = [cpc EXCEPT ![g] = "sleep"]
                   /\ cAmbig' = [cAmbig EXCEPT ![g] = CAmbigNext(g)]
       ELSE IF o = "5xx" /\ cAttempt[g] < CBudget /\ method \in ComposedRetryable
         THEN /\ cpc' = [cpc EXCEPT ![g] = "sleep"]
              /\ cAmbig' = [cAmbig EXCEPT ![g] = CAmbigNext(g)]
       ELSE /\ cpc' = [cpc EXCEPT ![g] = "resolved"] /\ UNCHANGED cAmbig
    /\ cOut' = [cOut EXCEPT ![g] = IF RetryPath /\ IsError(@) /\ CSigAborted(g) THEN "abort" ELSE @]
    /\ UNCHANGED <<env, gvars, cAttempt, cTemplateUsed, cApplied, cBlocked, cLate, userAborted, dispatches,
                   applied, final, ghost>>

CSleep(g) ==
    /\ cpc[g] = "sleep"
    /\ IF CSigAborted(g)
         THEN CReject(g, "abort")
       ELSE /\ cAttempt[g] < ComposedMaxRetries
            /\ cpc' = [cpc EXCEPT ![g] = "hook"]
            /\ UNCHANGED cOut
    /\ cAttempt' = [cAttempt EXCEPT ![g] = IF CSigAborted(g) THEN @ ELSE @ + 1]
    /\ UNCHANGED <<env, gvars, cTemplateUsed, cApplied, cAmbig, cBlocked, cLate, userAborted, dispatches,
                   applied, final, ghost>>

Abort ==
    /\ ~userAborted
    /\ \/ \E g \in GAttempts : cpc[g] \notin {"idle", "resolved", "rejected"} \/ ~Settled
       \/ bodyRead = "pending"
    /\ userAborted' = TRUE
    /\ winner' = IF timeoutSet /\ ~Settled /\ winner[gAttempt] = "none"
                   THEN [winner EXCEPT ![gAttempt] = "caller"] ELSE winner
    /\ UNCHANGED <<env, gpc, gAttempt, gResp, gAmbig, bodyRead, cvars, dispatches, applied, final, ghost>>

\* On the generated loop's own path the transport is handed the attempt itself: one
\* not dispatched yet when the timer fires is still in its queue (a request pacer),
\* which marks it unsent while the abort is delivered. The timer latches that on
\* its error unless an earlier attempt of the write was ambiguous.
TimerFires ==
    /\ timeoutSet
    /\ gpc \in {"wait", "consume"}
    /\ winner[gAttempt] = "none"
    /\ winner' = [winner EXCEPT ![gAttempt] = "timeout"]
    /\ unsentTimeout' = (~RetryPath /\ (cpc[gAttempt] = "hook" \/ MUT_TimeoutIgnoresUnsentMark)
                          /\ (~gAmbig \/ MUT_UnsentIgnoresAmbiguity))
    /\ UNCHANGED <<env, gpc, gAttempt, gResp, gAmbig, bodyRead, cvars, userAborted, dispatches, applied, final,
                   dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen, dispatchAfterBlocked,
                   cutSeen, dispatchAfterCut>>

BodyReadDone ==
    /\ bodyRead = "pending" /\ ~BodySigAborted
    /\ bodyRead' = "done"
    /\ UNCHANGED <<env, gpc, gAttempt, gResp, winner, gAmbig, cvars, userAborted, dispatches, applied, final, ghost>>

BodyReadCancelled ==
    /\ bodyRead = "pending" /\ BodySigAborted
    /\ bodyRead' = "cancelled"
    /\ UNCHANGED <<env, gpc, gAttempt, gResp, winner, gAmbig, cvars, userAborted, dispatches, applied, final, ghost>>

Quiescent ==
    /\ Settled
    /\ bodyRead # "pending"
    /\ \A g \in GAttempts : cpc[g] \in {"idle", "resolved", "rejected"}
    /\ UNCHANGED vars

Next ==
    \/ GStart \/ GAbandonOnSignal \/ GOnCRejected \/ GOnCResolved \/ GConsumeDone \/ GStrictDecodeFailed
    \/ GBodyReadFailed \/ GErrorBodyReadFailed
    \/ GSleepAbort \/ GSleepDone
    \/ \E g \in GAttempts : CDispatch(g) \/ CRespond(g) \/ CInflightAborted(g) \/ CLateResponse(g) \/ GLateResponse(g) \/ CPost(g) \/ CSleep(g)
    \/ Abort \/ TimerFires
    \/ BodyReadDone \/ BodyReadCancelled
    \/ Quiescent

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ gpc \in {"start", "wait", "consume", "sleep", "done"}
    /\ \A g \in GAttempts : cpc[g] \in {"idle", "hook", "inflight", "post", "sleep", "resolved", "rejected"}
    /\ final \in {"pending", "ok", "api4xx", "api5xx", "apiNoStatus", "apiNeverSent", "bodyCut", "timeout", "abort",
                  "typeError", "blocked", "decodeError"}
    /\ gAmbig \in BOOLEAN
    /\ bodyRead \in {"none", "pending", "done", "cancelled", "failedHttpRead", "invalidStrictJson", "failedRead"}
    /\ \A g \in GAttempts : cAmbig[g] \in BOOLEAN /\ cBlocked[g] \in BOOLEAN
    /\ \A g \in GAttempts : cLate[g] \in {"none", "abandoned", "pending", "discarded", "leaked", "rejected"}
    /\ cutSeen \in BOOLEAN /\ dispatchAfterCut \in BOOLEAN /\ unsentTimeout \in BOOLEAN

NoUnsafeRedispatch ==
    dispatches > 1 =>
        \/ method \in ReadOnly
        \/ method \in MutationOptIn /\ (rmm \/ policy = "putdelete")

RetryBudget == dispatches <= (1 + genMax) * (1 + cMax)

AuthStaysOnTrustedOrigin == ~authLeaked

NoDispatchAfterAbort == ~dispatchedAfterAbort

AbortCancelsPassthroughBody == (bodyRead = "pending" /\ userAborted) => BodySigAborted

ReplayIsComplete == ~replayFailedAfterDispatch

WriteOutcomeSound ==
    (Settled /\ method \in Writes
       /\ (\E mapping \in {"raw", "promote", "addon"} : Classify(mapping) = "definitely-failed"))
      => applied = 0

AbandonedResponseIsReleased == \A g \in GAttempts : cLate[g] # "leaked"

StrictDecodeKeepsStatus ==
    bodyRead = "invalidStrictJson" => (gResp = "2xx" /\ final = "decodeError")

BodyCutKeepsStatus ==
    bodyRead = "failedRead" => (gResp = "2xx" /\ final = "bodyCut")

ErrorBodyKeepsStatus ==
    bodyRead = "failedHttpRead" =>
        (gResp = "4xx" /\ final = "api4xx") \/ (gResp = "5xx" /\ final = "api5xx")

BlockedRedirectIsTerminal == ~dispatchAfterBlocked

\* A write that received a 2xx status was applied, or may have been: nothing sends it again,
\* whether its body is cut or its timeout fires while a hook or the body read still runs.
BodyCutEndsWrite == ~dispatchAfterCut
=============================================================================
