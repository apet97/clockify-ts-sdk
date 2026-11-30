---------------------------- MODULE RequestLinks ----------------------------
\* What keeps one call's Requests alive, and for how long.
\*
\* SdkRequestLifecycle treats signals and bodies as facts; here they hang off
\* objects that a garbage collector may take at any step (Collect).  It rests on
\* these runtime facts:
\*   A9   a derived Request (constructor or clone) follows its source's signal
\*        weakly, so an abort reaches the transport only if every Request between
\*        the caller's signal and the transport is still alive when it fires.
\*   A10  undici 6 (node22): collecting a clone cancels the body of the Request it
\*        was cloned from, unless that body was cloned or sent again since.
\*   A11  an async frame keeps a variable only if it is used after the await, so
\*        before the response arrives a link lives because keepAbortable reads it later.
\*   A12  the transport holds the response stream until it ends or is cancelled, and
\*        collecting an unread Response cancels its stream.
\*   A13  cancelling one branch of a cloned body waits for the other branches.
\*   A14  a timed attempt follows AbortSignal.any([template, timer]), which lasts while
\*        the attempt listens to it, so it adds no link of its own.
\*
\* `Broken` names code facts a mutant removes; {} is the code at the sync commit.
EXTENDS Naturals

CONSTANT Broken

VARIABLES
    entry,        \* how the call was made
    composed,     \* composedFetch around the transport: absent (a bare ClockifyApiClient),
                  \* its single path, or its retry loop (retryPolicy)
    timed,        \* timeoutInSeconds: dispatchTemplate has a separate path for it
    retrier,      \* the loop that re-sends: both can be on, and the composed one may hand
                  \* its failure back to a generated retry
    node22,       \* A10 applies
    hookClone,    \* an afterResponse hook keeps an unread response.clone()
    phase, attempt,
    alive,        \* Requests not yet collected
    intact,       \* layers whose template body can still be replayed
    released,     \* layers whose releaseReplay cancelled the template and its clones
    userAborted, abortedAt, reached, replayFailed

env  == <<entry, composed, timed, retrier, node22, hookClone>>
vars == <<entry, composed, timed, retrier, node22, hookClone, phase, attempt, alive, intact, released,
          userAborted, abortedAt, reached, replayFailed>>

Has(fact) == fact \notin Broken
When(condition, set) == IF condition THEN set ELSE {}

HasG        == entry \in {"typed", "void", "fetch", "fetchRequest", "retarget"}
Typed       == entry \in {"typed", "void"}     \* the SDK reads the body before it returns
Passthrough == entry \in {"fetch", "fetchRequest", "retarget"}
policy      == composed = "retry"
FromRequest == entry \in {"fetchRequest", "retarget", "composedRequest"}
Layers      == When(HasG, {"G"}) \cup When(policy, {"C"})

\* retargetRequest returns its input unless the URL changed, so the template is
\* then propertyRequest itself.
Template(l) == IF l = "C" THEN "Ct" ELSE IF entry \in {"fetch", "fetchRequest"} THEN "P" ELSE "T"
Copy(l)     == IF l = "C" THEN "Cc" ELSE "Gc"    \* cloneOf for the latest attempt
Eager(l)    == IF l = "C" THEN "Ce" ELSE "Ge"    \* cloneOf before the first attempt
Sent(l)     == IF l = "C" THEN "Cs" ELSE "S"     \* new Request(copy, ...)

\* Every Request between the caller's signal and the transport.
Chain ==
    When(FromRequest, {"In"}) \cup When(Passthrough, {"P"})
      \cup UNION {{Template(l), Sent(l)} : l \in Layers}

\* keepAbortable's arguments, in each place it is called.
Kept ==
    When(HasG /\ Has(IF timed THEN "timed keeps template" ELSE "core keeps template"), {Template("G")})
      \cup When(HasG /\ Has(IF timed THEN "timed keeps sent" ELSE "core keeps sent"), {"S"})
      \cup When(Passthrough /\ Has("passthrough keeps property request"), {"P"})
      \cup When(HasG /\ FromRequest /\ Has("passthrough keeps input"), {"In"})
      \cup When(policy /\ Has("composed keeps template"), {"Ct"})
      \cup When(policy /\ Has("composed keeps sent"), {"Cs"})
      \cup When(policy /\ Has("composed keeps input"), When(HasG, {"S"}) \cup When(~HasG /\ FromRequest, {"In"}))
      \cup When(composed = "single" /\ Has("composed single keeps input"), When(HasG, {"S"}) \cup When(~HasG /\ FromRequest, {"In"}))

\* The clones map: a live template's entry.
Clones(l) ==
    When(Has(IF l = "C" THEN "composed keeps copy" ELSE "core keeps copy"), {Copy(l)})
      \cup When(l = retrier /\ Has(IF l = "C" THEN "composed keeps eager" ELSE "core keeps eager"), {Eager(l)})

Calling == {"hook", "inflight", "reading", "releasing", "backoff"}

Roots ==
    CASE phase = "inflight" -> {Template(l) : l \in Layers} \cup Kept
      \* The composed attempt is not made yet, or is dead; every outer frame still waits.
      [] phase = "hook" \/ (phase \in {"releasing", "backoff"} /\ retrier = "C") ->
            {Template(l) : l \in Layers} \cup (Kept \ {"Cs"})
      \* The generated attempt is dead, and the composed call inside it has returned.
      [] phase \in {"releasing", "backoff"} -> {Template("G")} \cup (Kept \ {"S", "Ct", "Cs"})
      [] phase = "reading" -> {Template("G")} \cup Kept
      \* keyed by the response stream, which the caller or (A12) the transport holds
      [] phase \in {"body", "dropped"}       -> Kept
      [] OTHER                               -> When(~Has("map is weak"), Kept)

Reachable == Roots \cup UNION {Clones(l) : l \in {k \in Layers : Template(k) \in Roots}}

Init ==
    /\ entry \in {"typed", "void", "fetch", "fetchRequest", "retarget", "composed", "composedRequest"}
    /\ composed \in {"single", "retry"} \cup When(HasG, {"absent"})
    /\ timed \in {FALSE} \cup When(HasG, {TRUE})
    /\ retrier \in When(HasG, {"G"}) \cup When(policy, {"C"}) \cup When(Layers = {}, {"none"})
    /\ node22 \in BOOLEAN /\ hookClone \in BOOLEAN
    /\ phase = "start" /\ attempt = 1 /\ alive = {} /\ intact = {"G", "C"} /\ released = {}
    /\ userAborted = FALSE /\ abortedAt = "none" /\ reached = FALSE /\ replayFailed = FALSE

\* executeRequest up to its first await: the eager clone, then attemptOf in the same
\* synchronous section.  composedFetchImpl then makes its template and eager clone
\* and awaits the beforeRequest hook.
Start ==
    /\ phase = "start"
    /\ alive' = When(FromRequest, {"In"}) \cup When(Passthrough, {"P"})
                  \cup When(HasG, {Template("G"), "Gc", "S"}) \cup When(policy, {"Ct"})
                  \cup {Eager(l) : l \in Layers \cap {retrier}}
    /\ phase' = IF policy THEN "hook" ELSE "inflight"
    /\ UNCHANGED <<env, attempt, intact, released, userAborted, abortedAt, reached, replayFailed>>

\* Cloning the template for an attempt: a cancelled body cannot be replayed.
Dispatch(l) ==
    IF l \in intact
      THEN /\ phase' = IF l = "G" /\ policy THEN "hook" ELSE "inflight"
           \* A new generated attempt starts a new composed call, with its own template.
           /\ alive' = (IF l = "G" THEN alive \ {"Ct", "Ce", "Cc", "Cs"} ELSE alive)
                         \cup {Copy(l), Sent(l)} \cup When(l = "G" /\ policy, {"Ct"})
           /\ intact' = IF l = "G" THEN intact \cup {"C"} ELSE intact
           /\ released' = IF l = "G" THEN {} ELSE released
           /\ UNCHANGED replayFailed
      ELSE phase' = "closed" /\ replayFailed' = TRUE /\ UNCHANGED <<alive, intact, released>>

HookDone ==
    /\ phase = "hook" /\ ~userAborted
    /\ Dispatch("C")
    /\ UNCHANGED <<env, attempt, userAborted, abortedAt, reached>>

Frees(l) == IF l = "C" THEN Has("composed releases replay") ELSE Has("core releases replay")

\* A retryable status, which the composed loop returns when the generated one retries. The discarded body's cancel is never awaited, because a
\* hook's unread clone holds it open.
RespondRetryable ==
    /\ phase = "inflight" /\ ~userAborted /\ retrier # "none" /\ attempt = 1
    /\ phase' = IF Has("cancel is not awaited") THEN "backoff" ELSE "releasing"
    /\ released' = IF retrier = "G" THEN {l \in Layers \ {"G"} : Frees(l)} ELSE released
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

CancelSettles ==
    /\ phase = "releasing" /\ ~hookClone
    /\ phase' = "backoff"
    /\ UNCHANGED <<env, attempt, alive, intact, released, userAborted, abortedAt, reached, replayFailed>>

BackoffDone ==
    /\ phase = "backoff" /\ ~userAborted
    /\ attempt' = 2
    /\ IF retrier = "C" THEN phase' = "hook" /\ UNCHANGED <<alive, intact, released, replayFailed>> ELSE Dispatch("G")
    /\ UNCHANGED <<env, userAborted, abortedAt, reached>>

\* No attempt follows: each layer frees its replay copies, the generated one after
\* the consumer, which for a typed call reads the body.
RespondFinal ==
    /\ phase = "inflight" /\ ~userAborted
    /\ released' = {l \in Layers : Frees(l) /\ ~(Typed /\ l = "G")}
    /\ phase' = IF Typed THEN "reading" ELSE "body"
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

\* A call that returns nothing discards its body instead of reading it.
ReadDone ==
    /\ phase = "reading" /\ ~userAborted
    /\ entry = "void" /\ ~Has("void cancel is not awaited") => ~hookClone
    /\ released' = {l \in Layers : Frees(l)}
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

\* The caller's promise rejects whatever the transport does (abortable).
CallRejects ==
    /\ phase \in Calling /\ userAborted
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, released, userAborted, abortedAt, reached, replayFailed>>

ReadEnds ==
    /\ phase = "body"
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, released, userAborted, abortedAt, reached, replayFailed>>

DropResponse ==
    /\ phase = "body"
    /\ phase' = "dropped"
    /\ UNCHANGED <<env, attempt, alive, intact, released, userAborted, abortedAt, reached, replayFailed>>

\* A12: possible only while nothing the transport reaches holds the Response.
ResponseCollected ==
    /\ phase = "dropped" /\ Has("map does not hold the response")
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, released, userAborted, abortedAt, reached, replayFailed>>

Abort ==
    /\ phase \in Calling \cup {"body"} /\ ~userAborted
    /\ userAborted' = TRUE /\ abortedAt' = phase
    /\ reached' = (Chain \subseteq alive)
    /\ UNCHANGED <<env, phase, attempt, alive, intact, released, replayFailed>>

\* The clone made last from layer l's template: Ce until the hook returns, else the copy.
Latest(l) == IF l = "C" /\ phase = "hook" /\ attempt = 1 THEN "Ce" ELSE Copy(l)

Collect(o) ==
    /\ o \in alive \ Reachable
    /\ alive' = alive \ {o}
    /\ intact' = IF node22 THEN {l \in intact : l \notin Layers \/ Latest(l) # o} ELSE intact
    /\ UNCHANGED <<env, phase, attempt, released, userAborted, abortedAt, reached, replayFailed>>

\* Everything that can happen without the caller doing something more.
Step ==
    \/ Start \/ HookDone \/ RespondRetryable \/ CancelSettles \/ BackoffDone \/ RespondFinal
    \/ ReadDone \/ CallRejects \/ ResponseCollected

Done == phase = "closed" /\ UNCHANGED vars

Next == Step \/ ReadEnds \/ DropResponse \/ Abort \/ (\E o \in alive : Collect(o)) \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ phase \in {"start", "body", "dropped", "closed"} \cup Calling
    /\ attempt \in 1..2
    /\ alive \subseteq {"In", "P", "T", "Ge", "Gc", "S", "Ct", "Ce", "Cc", "Cs"}
    /\ intact \subseteq {"G", "C"} /\ released \subseteq {"G", "C"}
    /\ userAborted \in BOOLEAN /\ reached \in BOOLEAN /\ replayFailed \in BOOLEAN

\* L1. An abort while the transport is working reaches it, whatever was collected.
AbortReachesTransport == abortedAt \in {"inflight", "reading", "body"} => reached

\* L2. A collection never costs a retry its body.
RetriedBodySurvives == ~replayFailed

\* L3. Until the caller holds the body, the call can always move without the caller:
\* it never waits for a clone a hook kept, and a dropped response can be collected.
NeverWaitsOnCaller == phase \notin {"body", "closed"} => ENABLED Step

\* L4. While the caller holds the response, no copy of the upload is reachable.
Unread(l) == When(l = retrier, {Eager(l)})
Buffered ==
    UNION {{Template(l)} \cup Unread(l) : l \in Layers \ released}
      \cup UNION {Unread(l) : l \in {k \in released : ~Has(IF k = "C" THEN "composed releases clones" ELSE "core releases clones")}}
UploadIsFreed == phase \in {"body", "dropped"} => Buffered \cap Reachable = {}

\* L5. Once the body is gone, so is everything kept for it.
NothingOutlivesTheBody == phase = "closed" => Reachable = {}
=============================================================================
