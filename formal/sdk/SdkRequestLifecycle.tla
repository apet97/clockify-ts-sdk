--------------------------- MODULE SdkRequestLifecycle ---------------------------
\* One logical SDK call through the real createClockifyClient pipeline:
\*
\*   generated request() / makePassthroughRequest()   wrapper/src/core/request.ts
\*     -> executeRequest + dispatchTemplate           (generated retry loop "G")
\*     -> composedFetchImpl                           wrapper/composed-fetch.ts ("C")
\*          runSingleAttempt (no retryPolicy) | runWithRetries (retryPolicy set)
\*     -> authenticatedBoundaryFetch                  wrapper/internal/authenticated-boundary-fetch.ts
\*     -> platform fetch (the network)
\*   then classifyWriteOutcome(err)                   wrapper/errors.ts
\*   or, for client.fetch(), the caller's read of the returned Response body
\*
\* wrapper/src/core/request.ts is generated (gitignored) from
\* scripts/sdk-codegen/emitter.mjs; line numbers below are request.ts lines.
\*
\* Wiring: wrapper/create-client.ts:464-476 (composedFetch wraps
\* authenticatedBoundaryFetch; a retryPolicy forces the generated client's
\* maxRetries to 0, but a per-request maxRetries still re-enables G, so both
\* loops can nest -- the model lets them).
\*
\* Granularity: one TLA+ action = one synchronous JS section between two
\* awaits.  Every await is a pc value, and Abort / TimerFires are enabled at
\* every non-terminal pc, so an AbortSignal can land at any await.
\*
\* G may abandon a C instance (its abortable() rejects on abort/timeout) while
\* that C promise keeps running: C instances are indexed by the G attempt that
\* started them and keep stepping after G settles.
\*
\* Cross-module latches (request.ts:277-310, composed-fetch.ts:375-394,
\* errors.ts:302-318), both non-enumerable symbol properties:
\*   BLOCKED_REDIRECT  composed-fetch sets it on its `input` (= G's timedAttempt)
\*                     in the same synchronous section that throws the
\*                     RedirectNotAllowedError, BEFORE awaiting onError;
\*                     dispatchTemplate's catch reads it (cBlocked).
\*   AMBIGUOUS_WRITE   each retry loop remembers that it re-sent a write
\*                     (gAmbig, cAmbig) and latches its final Response / error;
\*                     classifyWriteOutcome reads it first.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    GenMaxRetries,       \* largest generated maxRetries explored (0..GenMaxRetries)
    ComposedMaxRetries,  \* largest retryPolicy.maxRetries explored
    RmmChoices,          \* allowed values of retryMutationMethods
    PolicyChoices,       \* subset of {"none","readonly","putdelete"}
    MethodChoices,       \* subset of AllMethods
    TimeoutChoices,      \* allowed values of "timeoutInSeconds is set"
    PassthroughBodyRead, \* scope: model the caller's body read after client.fetch() returns
                         \* (TRUE in every run; FALSE reproduces the 3d7c6bf2 state space: the control run)
    \* ---- reverts: TRUE = the code before the fix (305c0fd7); FALSE = current code ----
    REVERT_F1,           \* executeRequest catch has no RedirectNotAllowedError stop and request()
                         \* wraps it status-less (before 1c628266: request.ts:121, 359-360)
    REVERT_F1_RESIDUAL,  \* no BLOCKED_REDIRECT latch (composed-fetch.ts:484/596, request.ts:438-439)
    REVERT_F2,           \* no AMBIGUOUS_WRITE latch anywhere; classifyWriteOutcome reads the status only
    \* ---- mutants (FALSE = current code) ----
    REVERT_AddonDropsLatch,        \* mapped add-on 401 loses the earlier write attempt
    REVERT_ErrorBodyDropsStatus,   \* interrupted error body throws its bare transport error
    MUT_RawResponseDropsLatch,      \* raw DELETE receipt loses a generated retry
    MUT_StrictJsonReturnsText,       \* malformed or mislabelled strict JSON is treated as a success
    REVERT_StrictReadDropsStatus,    \* strict body read outside the decode handler: its bare transport error escapes
    REVERT_LateResponseLeaks,        \* runWithRetries ignores a Response that resolves after it rejected
    REVERT_BodyLinksCollected,       \* nothing keeps the derived Requests alive once client.fetch() returns
    REVERT_GenLateResponseLeaks,     \* dispatchTemplate ignores a Response that resolves after it rejected
    MUT_IdemKeyRetriesPost,          \* G treats POST + Idempotency-Key as retryable
    MUT_ComposedAllowsPost,          \* mergeRetryPolicy stops rejecting POST in retryableMethods
    MUT_PlatformIgnoresAbort,        \* breaks assumption A1 (platform fetch rejects a pre-aborted signal)
    MUT_FollowRedirects,             \* request.ts:83 sends redirect "follow" AND the boundary stops rejecting it
    MUT_NoHostCheck,                 \* validatedBaseUrl + boundary validateClockifyBaseUrl both skipped
    MUT_DispatchTemplateNoClone,     \* composed-fetch.ts:576 dispatches `template` instead of `template.clone()`
    MUT_StatuslessIsDefinite,        \* classifyWriteOutcome: statusCode == null -> "definitely-failed"
    MUT_ComposedIgnoresBudget,       \* composed-fetch.ts:529/542 compare against the default maxRetries, not the configured one
    MUT_NoGenAmbiguous,              \* executeRequest never sets `ambiguous` (request.ts:365, 371)
    MUT_NoComposedAmbiguous,         \* runWithRetries never sets `ambiguous` (composed-fetch.ts:640, 665)
    MUT_PromoteDropsLatch,           \* promoteApiError's new instance does not copy the latch (errors.ts:306-308)
    MUT_BodySignalDetached           \* the timed attempt is sent with `signal: controller.signal` only
                                     \* (= code before fbfa7d55; request.ts:424)

AllMethods   == {"GET", "PUT", "DELETE", "POST", "PATCH"}
ReadOnly     == {"GET", "HEAD", "OPTIONS"}                \* request.ts:259, composed-fetch.ts:71/378
MutationOptIn == {"PUT", "DELETE"}                         \* request.ts:260
Writes       == {"PUT", "DELETE", "POST", "PATCH"}         \* isWrite: request.ts:321, composed-fetch.ts:611
GAttempts    == 0..GenMaxRetries
Statuses     == {"2xx", "3xx", "4xx", "5xx"}
\* 5xx stands for every RETRYABLE_STATUS_CODES member (408/429/500/502/503/504);
\* 4xx stands for a non-retryable 4xx that did NOT apply (assumption A2).
\* 3xx also stands for a browser `opaqueredirect` (status 0) under manual
\* redirect handling (composed-fetch.ts:411).

VARIABLES
    \* ---- environment, fixed in Init ----
    method, rmm, policy, genMax, cMax, idem, path, redirectMode, body,
    host, timeoutSet,
    \* ---- generated loop G (bodyRead: the caller's read of the Response G returned) ----
    gpc, gAttempt, gResp, winner, gAmbig, bodyRead,
    \* ---- composed loop C, one instance per G attempt ----
    \* (cLate: an attempt's abandoned response -- "abandoned": G stopped waiting for C;
    \*  "pending": the transport itself ignored the abort and may still answer)
    cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, cLate,
    \* ---- world ----
    userAborted, dispatches, applied, final,
    \* ---- ghost evidence ----
    dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
    dispatchAfterBlocked

env   == <<method, rmm, policy, genMax, cMax, idem, path, redirectMode, body,
           host, timeoutSet>>
gvars == <<gpc, gAttempt, gResp, winner, gAmbig, bodyRead>>
cvars == <<cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, cLate>>
ghost == <<dispatchedAfterAbort, authLeaked, replayFailedAfterDispatch, blockedSeen,
           dispatchAfterBlocked>>
vars  == <<env, gvars, cvars, userAborted, dispatches, applied, final, ghost>>

----------------------------------------------------------------------------
(* Derived decisions, each a pure function of code constants.              *)

\* executeRequest request.ts:319-320
GenMayRetry ==
    /\ genMax > 0
    /\ \/ method \in ReadOnly
       \/ rmm /\ method \in MutationOptIn
       \/ MUT_IdemKeyRetriesPost /\ method = "POST" /\ idem

\* mergeRetryPolicy composed-fetch.ts:435-460 (POST/PATCH rejected at
\* construction, so a "putdelete" policy is ["GET","HEAD","OPTIONS","PUT","DELETE"]).
ComposedRetryable ==
    CASE policy = "none"      -> {}
      [] policy = "readonly"  -> ReadOnly
      [] policy = "putdelete" -> ReadOnly \cup MutationOptIn
                                   \cup (IF MUT_ComposedAllowsPost THEN {"POST"} ELSE {})

\* The signal on the Request C and the platform fetch see for G attempt g.
\* Without timeoutInSeconds it is the attempt clone's, which follows the caller
\* signal (request.ts:388).  With it, timedAttempt carries
\* AbortSignal.any([template.signal, controller.signal]) (request.ts:424): the
\* caller signal directly, or the per-attempt controller that whichever of
\* caller-abort / timeout wins aborts (dispatchTemplate 396-414).  G's own
\* abortable(controller.signal) (427, 429) sees the same value while the attempt
\* runs, because onAbort sets the winner in the abort's own synchronous section.
\* composed-fetch passes the signal on unchanged: runSingleAttempt dispatches
\* `input` itself, buildRequestTemplate copies `signal: input.signal`
\* (composed-fetch.ts:697-712), and the boundary forwards `input` (A8).
CSigAborted(g) == userAborted \/ (timeoutSet /\ winner[g] # "none")

\* The same signal once G has returned a passthrough Response: dispatchTemplate's
\* finally (request.ts:442-445) has cleared the timer and removed onAbort, so the
\* controller never aborts again.  The current code still follows the caller
\* through AbortSignal.any; before fbfa7d55 (MUT_BodySignalDetached) a timed
\* attempt was tied to the controller alone, so a later caller abort reached nothing.
\* A derived Request follows its source's signal weakly: keepAbortable holds each
\* one for as long as the body can be read.  Without it (REVERT_BodyLinksCollected)
\* a collection after the call returned cut the chain, timed or not.
BodySigAborted ==
    CASE REVERT_BodyLinksCollected              -> FALSE
      [] MUT_BodySignalDetached /\ timeoutSet  -> winner[gAttempt] # "none"
      [] OTHER                                  -> CSigAborted(gAttempt)

\* `ambiguous ||= isWrite` when a loop decides to re-send (request.ts:365/371,
\* composed-fetch.ts:640/665).
GAmbigNext == IF REVERT_F2 \/ MUT_NoGenAmbiguous THEN gAmbig ELSE gAmbig \/ method \in Writes
CAmbigNext(g) == IF REVERT_F2 \/ MUT_NoComposedAmbiguous THEN cAmbig[g] ELSE cAmbig[g] \/ method \in Writes

\* The api4xx error carries AMBIGUOUS_WRITE: G's consume catch runs
\* remember(error, response) (request.ts:354), which latches when G re-sent a
\* write or C latched the Response it returned (composed-fetch.ts:663).  The
\* C instance gAttempt has resolved, so cAmbig[gAttempt] is final.
FinalLatched == ~REVERT_F2 /\ (gAmbig \/ cAmbig[gAttempt])

\* classifyWriteOutcome errors.ts:438-454 applied to what the call surfaces.
\* A caller may classify directly, after promotion, or after add-on mapping.
\* The last case represents a matching 401 in the abstract 4xx class. A 4xx
\* without a generated subclass (errorForResponse default, request.ts:232, e.g.
\* 409) is a base ClockifyApiError that promoteApiError replaces with a NEW
\* wrapper subclass instance (STATUS_TO_CTOR, errors.ts:278), which must copy the
\* latch (errors.ts:302-310); 400/401/403/404/405 pass through as the same object.
\* A passthrough call (makePassthroughRequest, consume = identity) returns every
\* HTTP status as a Response. The caller wraps it in ClockifyApiError
\* before classification, preserving the composed or generated response latch.
Classify(mapping) ==
    CASE final = "api4xx" -> IF FinalLatched
                                         /\ ~(path = "passthrough" /\ MUT_RawResponseDropsLatch /\ ~cAmbig[gAttempt])
                                         /\ ~(mapping = "promote" /\ MUT_PromoteDropsLatch)
                                         /\ ~(mapping = "addon" /\ REVERT_AddonDropsLatch)
                                         THEN "possibly-committed" ELSE "definitely-failed"
           [] final = "api5xx"      -> "possibly-committed"
           [] final = "apiNoStatus" -> IF MUT_StatuslessIsDefinite THEN "definitely-failed"
                                                                  ELSE "possibly-committed"
           [] final = "timeout"     -> "possibly-committed"
           \* the caller's raw signal.reason: AbortError/TimeoutError -> "possibly-committed"
           \* (errors.ts:444-446); any other reason value -> "unknown"
           [] final = "abort"       -> "possibly-committed"
           [] final = "blocked"     -> "unknown"     \* RedirectNotAllowedError is not a ClockifyApiError
           [] OTHER                 -> "none"

Settled == final # "pending"

----------------------------------------------------------------------------
Init ==
    /\ method \in MethodChoices
    /\ rmm \in RmmChoices
    /\ policy \in PolicyChoices
    /\ genMax \in GAttempts
    /\ cMax \in (IF policy = "none" THEN {0} ELSE 0..ComposedMaxRetries)
    \* Idempotency-Key is read by no guard; it is explored only where a mutant could use it.
    /\ idem \in (IF method = "POST" THEN BOOLEAN ELSE {FALSE})
    /\ path \in {"request", "passthrough"}
    \* request() always sends redirect "manual" (request.ts:83); passthrough takes
    \* init.redirect ?? input.redirect ?? "manual" (request.ts:669).
    /\ redirectMode \in (IF path = "request"
                           THEN {IF MUT_FollowRedirects THEN "follow" ELSE "manual"}
                           ELSE {"manual", "error", "follow"})
    \* Only a caller-supplied Request (passthrough) can carry a disturbed body.
    /\ body \in (IF path = "passthrough" THEN {"ok", "disturbed"} ELSE {"ok"})
    \* trusted = allowlisted Clockify/loopback host; untrusted-optin = non-Clockify
    \* HTTPS host with allowNonClockifyHttpsHost / routing.profile "custom" (the
    \* caller's explicit trust decision, create-client.ts:418).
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
    /\ dispatchAfterBlocked = FALSE

----------------------------------------------------------------------------
(* Pre-dispatch rejections that happen before any network I/O.             *)

\* makePassthroughRequest 669-672 rejects follow; with MUT_FollowRedirects the
\* boundary check authenticated-boundary-fetch.ts:171 is also gone.
PassthroughRejectsFollow == path = "passthrough" /\ redirectMode = "follow" /\ ~MUT_FollowRedirects
\* validatedBaseUrl request.ts:582-599 / validateClockifyBaseUrl at
\* create-client.ts:419-423 and again per dispatch at authenticated-boundary-fetch.ts:169.
HostRejected == host = "untrusted" /\ ~MUT_NoHostCheck

\* request(): what the caller finally sees for a thrown non-final cause
\* (request.ts:114-124): an aborted caller signal rethrows its reason,
\* everything else not already a ClockifyApiError is wrapped status-less.
\* (Passthrough rethrows the raw cause; a raw TypeError classifies "unknown",
\* which apiNoStatus over-approximates as "possibly-committed".)
WrapCause(cause) ==
    CASE cause = "timeout" -> "timeout"
      [] cause = "abort"   -> "abort"
      [] userAborted       -> "abort"
      [] OTHER             -> "apiNoStatus"

\* makePassthroughRequest's consume is the identity (request.ts:709), so a
\* passthrough call that reached consume returns the Response for every HTTP
\* status, and the caller then reads its body (one await, after G is done).
GSettle(outcome) ==
    /\ final' = outcome
    /\ gpc' = "done"
    /\ bodyRead' = IF PassthroughBodyRead /\ path = "passthrough" /\ outcome \in {"ok", "api4xx", "api5xx"}
                     THEN "pending" ELSE "none"
    /\ UNCHANGED gAmbig

GRetry ==                       \* `ambiguous ||= isWrite`; then abortableDelay
    /\ gpc' = "sleep"
    /\ gAmbig' = GAmbigNext
    /\ UNCHANGED <<final, bodyRead>>

\* executeRequest's catch (request.ts:358-367) for a cause dispatchTemplate threw.
\* Current code: a RedirectNotAllowedError is rethrown first (359-360) and
\* request() rethrows it unwrapped (121), on both paths.
GCatch(cause) ==
    IF cause = "blocked" /\ ~REVERT_F1
      THEN GSettle("blocked")
    ELSE IF cause = "abort"                 \* isAbortError(cause) -> rethrow (362)
      THEN GSettle("abort")
    ELSE IF cause = "timeout" /\ userAborted  \* timeout && template.signal.aborted (361)
      THEN GSettle("timeout")
    ELSE IF userAborted                     \* assertNotAborted(template.signal) (363)
      THEN GSettle("abort")
    ELSE IF ~GenMayRetry \/ gAttempt >= genMax
      THEN GSettle(WrapCause(cause))
    ELSE GRetry

----------------------------------------------------------------------------
(* G: executeRequest / dispatchTemplate (request.ts:312-446).              *)

\* One synchronous section: assertNotAborted, eager clone (first attempt,
\* request.ts:329), dispatchTemplate's assertNotAborted + template.clone(),
\* abortable() pre-check, then composedFetchImpl runs synchronously up to its
\* first await (the beforeRequest hook) -- composed-fetch.ts:258-339.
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
         \* Request.clone() / new Request() on a used body throws TypeError
         \* before anything is sent (eager clone or dispatchTemplate clone).
         THEN /\ GSettle("typeError") /\ UNCHANGED <<gAttempt, gResp, winner, cvars>>
       ELSE /\ gpc' = "wait"
            /\ cpc' = [cpc EXCEPT ![gAttempt] = "hook"]
            /\ cAttempt' = [cAttempt EXCEPT ![gAttempt] = 0]
            /\ UNCHANGED <<final, gAttempt, gResp, winner, gAmbig, bodyRead, cOut, cTemplateUsed, cApplied,
                           cAmbig, cBlocked, cLate>>
    /\ UNCHANGED <<env, userAborted, dispatches, applied, ghost>>

\* G's abortable() around fetchFn rejects the moment the attempt signal aborts
\* (request.ts:390-392 / 427-429 + 480-544); dispatchTemplate's catch
\* (432-441) first reads the BLOCKED_REDIRECT latch: if composed-fetch already
\* blocked a redirect for this attempt and the caller did not win, it rethrows
\* that RedirectNotAllowedError; otherwise throwWinner().
GAbandonOnSignal ==
    /\ gpc \in {"wait", "consume"}
    /\ CSigAborted(gAttempt)
    /\ LET timedOut == timeoutSet /\ winner[gAttempt] = "timeout"
       IN IF ~timedOut
            THEN GCatch("abort")      \* caller reason (an AbortError) -> isAbortError -> rethrow
          ELSE IF cBlocked[gAttempt] /\ ~REVERT_F1_RESIDUAL
            THEN GCatch("blocked")    \* request.ts:438-439
          ELSE GCatch("timeout")      \* ClockifyApiTimeoutError
    /\ cLate' = [cLate EXCEPT ![gAttempt] = IF gpc = "wait" /\ @ = "none" THEN "abandoned" ELSE @]
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked,
                   userAborted, dispatches, applied, ghost>>

\* C's Response reaches the abandoned G promise: abortable()'s onAbandoned hands
\* it to discardBody, detached from the rejection the caller already has.
GLateResponse(g) ==
    /\ cLate[g] = "abandoned" /\ cpc[g] = "resolved"
    /\ cLate' = [cLate EXCEPT ![g] = IF REVERT_GenLateResponseLeaks THEN "leaked" ELSE "discarded"]
    /\ UNCHANGED <<env, gvars, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, userAborted,
                   dispatches, applied, final, ghost>>

\* C rejected: dispatchTemplate rethrows it, executeRequest catch.
GOnCRejected ==
    /\ gpc = "wait"
    /\ ~CSigAborted(gAttempt)
    /\ cpc[gAttempt] = "rejected"
    /\ GCatch(cOut[gAttempt])
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, dispatches, applied, ghost>>

\* C resolved with a Response: the consume callback (request.ts:339-356).
GOnCResolved ==
    /\ gpc = "wait"
    /\ ~CSigAborted(gAttempt)
    /\ cpc[gAttempt] = "resolved"
    /\ LET s == cOut[gAttempt] IN
       IF GenMayRetry /\ gAttempt < genMax /\ s = "5xx"
         THEN /\ GRetry /\ UNCHANGED gResp      \* body.cancel(); retry outcome (369-373)
       ELSE /\ gpc' = "consume" /\ gResp' = s /\ UNCHANGED <<final, gAmbig, bodyRead>> \* await consume(response) -> parseBody
    /\ UNCHANGED <<env, gAttempt, winner, cvars, userAborted, dispatches, applied, ghost>>

\* parseBody resolved; trailing assertNotAborted / throwWinner already
\* covered by GAbandonOnSignal being enabled at "consume".  A non-2xx becomes
\* errorForResponse(...) and goes through remember(error, response) (354);
\* Classify reads that latch via FinalLatched.
HttpErrorOutcome == IF gResp = "4xx" THEN "api4xx" ELSE "api5xx"

GConsumeDone ==
    /\ gpc = "consume"
    /\ ~CSigAborted(gAttempt)
    /\ GSettle(CASE gResp = "2xx" -> "ok"
                 [] gResp \in {"4xx", "5xx"} -> HttpErrorOutcome
                 [] OTHER         -> "apiNoStatus")
    /\ UNCHANGED <<env, gAttempt, gResp, winner, cvars, userAborted, dispatches, applied, ghost>>

\* A typed caller opted in to strict JSON and the 2xx body is malformed.
GStrictDecodeFailed ==
    /\ gpc = "consume" /\ path = "request" /\ gResp = "2xx"
    /\ ~CSigAborted(gAttempt)
    /\ final' = IF MUT_StrictJsonReturnsText THEN "ok" ELSE "decodeError"
    /\ gpc' = "done" /\ bodyRead' = "invalidStrictJson"
    /\ UNCHANGED <<env, gAttempt, gResp, winner, gAmbig, cvars, userAborted, dispatches, applied, ghost>>

\* A typed caller opted in to strict JSON and the 2xx body stream fails. The
\* status and headers are already known, so the failed read is the decode error's
\* cause. A caller abort or timeout still wins through GAbandonOnSignal.
GStrictBodyReadFailed ==
    /\ gpc = "consume" /\ path = "request" /\ gResp = "2xx"
    /\ ~CSigAborted(gAttempt)
    /\ final' = IF REVERT_StrictReadDropsStatus THEN "typeError" ELSE "decodeError"
    /\ gpc' = "done" /\ bodyRead' = "failedStrictRead"
    /\ UNCHANGED <<env, gAttempt, gResp, winner, gAmbig, cvars, userAborted, dispatches, applied, ghost>>

\* A final typed HTTP error already has its status and headers when its
\* detail stream fails. The timed/caller signal race still takes precedence
\* through GAbandonOnSignal. Retry decisions preceded this read.
GErrorBodyReadFailed ==
    /\ gpc = "consume" /\ path = "request" /\ gResp \in {"4xx", "5xx"}
    /\ ~CSigAborted(gAttempt)
    /\ final' = IF REVERT_ErrorBodyDropsStatus THEN "typeError" ELSE HttpErrorOutcome
    /\ gpc' = "done" /\ bodyRead' = "failedHttpRead"
    /\ UNCHANGED <<env, gAttempt, gResp, winner, gAmbig, cvars, userAborted, dispatches, applied, ghost>>

\* abortableDelay (request.ts:546-561): rejects on caller abort, else next attempt.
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

----------------------------------------------------------------------------
(* C: composedFetchImpl (composed-fetch.ts).  Instance g keeps running     *)
(* even after G stopped waiting on it.                                     *)

RetryPath == policy # "none"

CReject(g, why) ==
    /\ cpc' = [cpc EXCEPT ![g] = "rejected"]
    /\ cOut' = [cOut EXCEPT ![g] = why]

\* latchBlockedRedirect(input, error) (composed-fetch.ts:391-394), called in
\* the catch at 484 / 596 in the same synchronous section that produced the
\* RedirectNotAllowedError, before onError is awaited.
LatchBlocked(g) ==
    cBlocked' = IF REVERT_F1_RESIDUAL THEN cBlocked ELSE [cBlocked EXCEPT ![g] = TRUE]

\* Resume after the beforeRequest hook.  Retry path: executeRetryableAttempt
\* 573-576 (assertSignalNotAborted, abortable pre-check, template.clone()).
\* Single path: runSingleAttempt 473 calls baseFetch directly -- no abort
\* check of its own; the platform fetch is trusted to reject (assumption A1).
\* Then authenticatedBoundaryFetch 165-181 runs synchronously and calls the
\* platform fetch: the dispatch.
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
         \* clone() of a consumed template throws; reached only after a dispatch
         THEN /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "typeError"]
              /\ replayFailedAfterDispatch' = TRUE
              /\ UNCHANGED <<cTemplateUsed, cApplied, cBlocked, dispatches, applied, dispatchedAfterAbort,
                             authLeaked, blockedSeen, dispatchAfterBlocked>>
       ELSE IF redirectMode = "follow" /\ ~MUT_FollowRedirects
         \* boundary: RedirectNotAllowedError.followNotAllowed() (171-176), latched
         THEN /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "blocked"]
              /\ LatchBlocked(g)
              /\ UNCHANGED <<cTemplateUsed, cApplied, dispatches, applied, ghost>>
       ELSE IF sig /\ rejectsAbort
         \* platform fetch rejects a pre-aborted signal with its reason (A1)
         THEN /\ cpc' = [cpc EXCEPT ![g] = "post"] /\ cOut' = [cOut EXCEPT ![g] = "abort"]
              /\ UNCHANGED <<cTemplateUsed, cApplied, cBlocked, dispatches, applied, ghost>>
       ELSE \* ---- network dispatch ----
            /\ cpc' = [cpc EXCEPT ![g] = "inflight"]
            /\ UNCHANGED <<cOut, cBlocked>>
            /\ dispatches' = dispatches + 1
            \* the server may or may not apply this attempt (fixed now, observed later)
            /\ \E a \in BOOLEAN :
                 /\ cApplied' = [cApplied EXCEPT ![g] = a /\ method \in Writes]
                 /\ applied' = applied + (IF a /\ method \in Writes THEN 1 ELSE 0)
            /\ dispatchedAfterAbort' = (dispatchedAfterAbort \/ sig)
            /\ authLeaked' = (authLeaked \/ host = "untrusted")
            /\ dispatchAfterBlocked' = (dispatchAfterBlocked \/ blockedSeen)
            /\ cTemplateUsed' = [cTemplateUsed EXCEPT ![g] =
                                   @ \/ (RetryPath /\ MUT_DispatchTemplateNoClone)]
            /\ UNCHANGED <<replayFailedAfterDispatch, blockedSeen>>
    /\ UNCHANGED <<env, gvars, cAttempt, cAmbig, cLate, userAborted, final>>

\* The in-flight fetch settles.  Status choices: a 4xx never applied (A2).
\* manual: the platform returns the 3xx unfollowed; assertNotRedirect throws
\*         (405-419) and the catch latches it (484 / 596).
\* error:  the platform rejects (TypeError) without following.
\* follow: the platform re-sends the request -- auth headers included -- to Location.
CRespond(g) ==
    /\ cpc[g] = "inflight"
    /\ ~CSigAborted(g)
    \* A2: a 4xx means this attempt was rejected before it applied; a write the
    \* server did not apply never answers 2xx.  GET is not a write (cApplied FALSE).
    /\ \E s \in (IF cApplied[g] THEN {"2xx", "3xx", "5xx", "neterr"}
               ELSE IF method \in Writes THEN {"3xx", "4xx", "5xx", "neterr"}
               ELSE Statuses \cup {"neterr"}) :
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
                   dispatchedAfterAbort, replayFailedAfterDispatch, dispatchAfterBlocked>>

\* abortable() (retry path, 735-781) / the platform fetch (single path)
\* rejects with the signal reason while the request is in flight.  On the retry
\* path abortable() rejects whatever the transport does, so the transport's
\* promise stays pending behind it.  On the single path the platform fetch rejects
\* (A1), or a custom transport ignores the signal: then C's own promise stays
\* pending and G's abortable() alone stops the wait.  The model retires C either
\* way, because no G action consumes C once its signal aborted.
CInflightAborted(g) ==
    /\ cpc[g] = "inflight"
    /\ CSigAborted(g)
    /\ cpc' = [cpc EXCEPT ![g] = "post"]
    /\ cOut' = [cOut EXCEPT ![g] = "abort"]
    /\ \E ignoresSignal \in (IF RetryPath THEN {TRUE} ELSE BOOLEAN) :
         cLate' = [cLate EXCEPT ![g] = IF ignoresSignal THEN "pending" ELSE @]
    /\ UNCHANGED <<env, gvars, cAttempt, cTemplateUsed, cApplied, cAmbig, cBlocked, userAborted,
                   dispatches, applied, final, ghost>>

\* The abandoned transport promise settles after all.  The abortable() that stopped
\* waiting (C's on the retry path, G's on the single path) hands a Response to
\* discardBody; a rejection carries no body.  It runs detached:
\* no other action waits for it, and Quiescent does not require it (a transport
\* may never answer).
CLateResponse(g) ==
    /\ cLate[g] = "pending"
    /\ \E o \in {"response", "rejection"} :
         cLate' = [cLate EXCEPT ![g] = CASE o = "rejection"          -> "rejected"
                                        [] RetryPath /\ REVERT_LateResponseLeaks     -> "leaked"
                                        [] ~RetryPath /\ REVERT_GenLateResponseLeaks -> "leaked"
                                        [] OTHER                    -> "discarded"]
    /\ UNCHANGED <<env, gvars, cpc, cAttempt, cOut, cTemplateUsed, cApplied, cAmbig, cBlocked, userAborted,
                   dispatches, applied, final, ghost>>

IsError(o) == o \in {"abort", "blocked", "neterr", "typeError"}

\* Resume after afterResponse / onError hooks: runWithRetries 601-693
\* (classifyErrorAttempt 504-533, classifyResponseAttempt 535-553), or the
\* single-shot rethrow/return.  A retry decision sets `ambiguous ||= isWrite`
\* (640 / 665); the final failure / Response is remember()'d (638 / 663),
\* which latches it when cAmbig[g] holds.
\* The retry budget runWithRetries compares `attempt` against (composed-fetch.ts:529, 542).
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
                     \* classifyErrorAttempt: signal.aborted -> rethrow abortReason(signal)
              ELSE /\ cpc' = [cpc EXCEPT ![g] = "sleep"]
                   /\ cAmbig' = [cAmbig EXCEPT ![g] = CAmbigNext(g)]
       ELSE IF o = "5xx" /\ cAttempt[g] < CBudget /\ method \in ComposedRetryable
         THEN /\ cpc' = [cpc EXCEPT ![g] = "sleep"]   \* body cancel; assertSignalNotAborted at sleep
              /\ cAmbig' = [cAmbig EXCEPT ![g] = CAmbigNext(g)]
       ELSE /\ cpc' = [cpc EXCEPT ![g] = "resolved"] /\ UNCHANGED cAmbig
    /\ cOut' = [cOut EXCEPT ![g] = IF RetryPath /\ IsError(@) /\ CSigAborted(g) THEN "abort" ELSE @]
    /\ UNCHANGED <<env, gvars, cAttempt, cTemplateUsed, cApplied, cBlocked, cLate, userAborted, dispatches,
                   applied, final, ghost>>

\* sleep() composed-fetch.ts:856-875
CSleep(g) ==
    /\ cpc[g] = "sleep"
    /\ IF CSigAborted(g)
         THEN CReject(g, "abort")
       ELSE /\ cAttempt[g] < ComposedMaxRetries
            /\ cpc' = [cpc EXCEPT ![g] = "hook"]   \* loop top + beforeRequest await
            /\ UNCHANGED cOut
    /\ cAttempt' = [cAttempt EXCEPT ![g] = IF CSigAborted(g) THEN @ ELSE @ + 1]
    /\ UNCHANGED <<env, gvars, cTemplateUsed, cApplied, cAmbig, cBlocked, cLate, userAborted, dispatches,
                   applied, final, ghost>>

----------------------------------------------------------------------------
(* Environment events.                                                     *)

Abort ==
    /\ ~userAborted
    /\ \/ \E g \in GAttempts : cpc[g] \notin {"idle", "resolved", "rejected"} \/ ~Settled
       \/ bodyRead = "pending"     \* the caller may still abort while it reads the body
    /\ userAborted' = TRUE
    \* dispatchTemplate onAbort: win({kind:"caller"}) for the live attempt; once G
    \* has settled, its finally removed the listener (request.ts:442-445).
    /\ winner' = IF timeoutSet /\ ~Settled /\ winner[gAttempt] = "none"
                   THEN [winner EXCEPT ![gAttempt] = "caller"] ELSE winner
    /\ UNCHANGED <<env, gpc, gAttempt, gResp, gAmbig, bodyRead, cvars, dispatches, applied, final, ghost>>

\* timeoutInSeconds timer for the live G attempt (request.ts:411-414).
TimerFires ==
    /\ timeoutSet
    /\ gpc \in {"wait", "consume"}
    /\ winner[gAttempt] = "none"
    /\ winner' = [winner EXCEPT ![gAttempt] = "timeout"]
    /\ UNCHANGED <<env, gpc, gAttempt, gResp, gAmbig, bodyRead, cvars, userAborted, dispatches, applied, final, ghost>>

\* The caller's `await response.text()` (or any body read) on a passthrough
\* Response.  The platform errors the body stream when the request's signal
\* aborts (assumption A8), so a read completes only while that signal is live.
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
    \/ GStrictBodyReadFailed \/ GErrorBodyReadFailed
    \/ GSleepAbort \/ GSleepDone
    \/ \E g \in GAttempts : CDispatch(g) \/ CRespond(g) \/ CInflightAborted(g) \/ CLateResponse(g) \/ GLateResponse(g) \/ CPost(g) \/ CSleep(g)
    \/ Abort \/ TimerFires
    \/ BodyReadDone \/ BodyReadCancelled
    \/ Quiescent

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------
(* Properties.  Each one is a plain promise; see formal/README.md.         *)

TypeOK ==
    /\ gpc \in {"start", "wait", "consume", "sleep", "done"}
    /\ \A g \in GAttempts : cpc[g] \in {"idle", "hook", "inflight", "post", "sleep", "resolved", "rejected"}
    /\ final \in {"pending", "ok", "api4xx", "api5xx", "apiNoStatus", "timeout", "abort", "typeError", "blocked", "decodeError"}
    /\ gAmbig \in BOOLEAN
    /\ bodyRead \in {"none", "pending", "done", "cancelled", "failedHttpRead", "invalidStrictJson", "failedStrictRead"}
    /\ \A g \in GAttempts : cAmbig[g] \in BOOLEAN /\ cBlocked[g] \in BOOLEAN
    /\ \A g \in GAttempts : cLate[g] \in {"none", "abandoned", "pending", "discarded", "leaked", "rejected"}

\* P1. A write that is not explicitly opted in is put on the wire at most once.
\* POST and PATCH never more than once, Idempotency-Key or not.
NoUnsafeRedispatch ==
    dispatches > 1 =>
        \/ method \in ReadOnly
        \/ method \in MutationOptIn /\ (rmm \/ policy = "putdelete")

\* P1b. Retries are bounded by the two configured budgets.
RetryBudget == dispatches <= (1 + genMax) * (1 + cMax)

\* P2. X-Api-Key / X-Addon-Token only ever reach the validated origin: never
\* an unvalidated host, never a redirect target.
AuthStaysOnTrustedOrigin == ~authLeaked

\* P3. Once the caller's AbortSignal (or the per-attempt timeout) has fired,
\* no layer -- including an abandoned background composed loop -- sends
\* another request for that attempt.
NoDispatchAfterAbort == ~dispatchedAfterAbort

\* P3b. Once the caller aborts, a client.fetch() Response body that is still
\* being read is tied to an aborted signal, so the read is cancelled (A8) --
\* with timeoutInSeconds too, after its timer and listener are gone.
AbortCancelsPassthroughBody == (bodyRead = "pending" /\ userAborted) => BodySigAborted

\* P4. Every dispatch carries a fresh clone of an unconsumed template; a body
\* that cannot be replayed is rejected before anything is sent.
ReplayIsComplete == ~replayFailedAfterDispatch

\* P5. classifyWriteOutcome never says "definitely-failed" about a write that
\* the server applied during this call -- neither on the thrown error nor on
\* promoteApiError or mapAddonTokenRestriction applied to that error.
WriteOutcomeSound ==
    (Settled /\ method \in Writes
       /\ (\E mapping \in {"raw", "promote", "addon"} : Classify(mapping) = "definitely-failed"))
      => applied = 0

\* P3c. A Response that arrives after its attempt was abandoned (caller abort or
\* timeout) has no consumer, so the SDK releases its body.
AbandonedResponseIsReleased == \A g \in GAttempts : cLate[g] # "leaked"

\* P5c. Opt-in strict decoding reports a malformed or unreadable 2xx body with its
\* HTTP context; it never returns the text or the bare read failure.
StrictDecodeKeepsStatus ==
    bodyRead \in {"invalidStrictJson", "failedStrictRead"} => (gResp = "2xx" /\ final = "decodeError")

\* P5b. Body transport failure after final HTTP headers preserves the HTTP class.
ErrorBodyKeepsStatus ==
    bodyRead = "failedHttpRead" =>
        (gResp = "4xx" /\ final = "api4xx") \/ (gResp = "5xx" /\ final = "api5xx")

\* P6. A blocked redirect is a deliberate security stop: nothing is re-sent
\* after it (composed-fetch.ts:504-514, request.ts:359-360, redirect-not-allowed-error.ts:10-14).
BlockedRedirectIsTerminal == ~dispatchAfterBlocked
=============================================================================
