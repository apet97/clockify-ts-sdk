---------------------------- MODULE RequestLinks ----------------------------
EXTENDS Naturals

CONSTANT Broken

VARIABLES
    entry,
    composed,
    timed,
    retrier,
    node22,
    hookClone,
    phase, attempt,
    alive,
    intact,
    released,
    userAborted, abortedAt, reached, replayFailed

env  == <<entry, composed, timed, retrier, node22, hookClone>>
vars == <<entry, composed, timed, retrier, node22, hookClone, phase, attempt, alive, intact, released,
          userAborted, abortedAt, reached, replayFailed>>

Has(fact) == fact \notin Broken
When(condition, set) == IF condition THEN set ELSE {}

HasG        == entry \in {"typed", "void", "fetch", "fetchRequest", "retarget"}
Typed       == entry \in {"typed", "void"}
Passthrough == entry \in {"fetch", "fetchRequest", "retarget"}
policy      == composed = "retry"
FromRequest == entry \in {"fetchRequest", "retarget", "composedRequest"}
Layers      == When(HasG, {"G"}) \cup When(policy, {"C"})

Template(l) == IF l = "C" THEN "Ct" ELSE IF entry \in {"fetch", "fetchRequest"} THEN "P" ELSE "T"
Copy(l)     == IF l = "C" THEN "Cc" ELSE "Gc"
Eager(l)    == IF l = "C" THEN "Ce" ELSE "Ge"
Sent(l)     == IF l = "C" THEN "Cs" ELSE "S"

Chain ==
    When(FromRequest, {"In"}) \cup When(Passthrough, {"P"})
      \cup UNION {{Template(l), Sent(l)} : l \in Layers}

Kept ==
    When(HasG /\ Has(IF timed THEN "timed keeps template" ELSE "core keeps template"), {Template("G")})
      \cup When(HasG /\ Has(IF timed THEN "timed keeps sent" ELSE "core keeps sent"), {"S"})
      \cup When(Passthrough /\ Has("passthrough keeps property request"), {"P"})
      \cup When(HasG /\ FromRequest /\ Has("passthrough keeps input"), {"In"})
      \cup When(policy /\ Has("composed keeps template"), {"Ct"})
      \cup When(policy /\ Has("composed keeps sent"), {"Cs"})
      \cup When(policy /\ Has("composed keeps input"), When(HasG, {"S"}) \cup When(~HasG /\ FromRequest, {"In"}))
      \cup When(composed = "single" /\ Has("composed single keeps input"), When(HasG, {"S"}) \cup When(~HasG /\ FromRequest, {"In"}))

Clones(l) ==
    When(Has(IF l = "C" THEN "composed keeps copy" ELSE "core keeps copy"), {Copy(l)})
      \cup When(l = retrier /\ Has(IF l = "C" THEN "composed keeps eager" ELSE "core keeps eager"), {Eager(l)})

Calling == {"hook", "inflight", "reading", "releasing", "backoff"}

Roots ==
    CASE phase = "inflight" -> {Template(l) : l \in Layers} \cup Kept
      [] phase = "hook" \/ (phase \in {"releasing", "backoff"} /\ retrier = "C") ->
            {Template(l) : l \in Layers} \cup (Kept \ {"Cs"})
      [] phase \in {"releasing", "backoff"} -> {Template("G")} \cup (Kept \ {"S", "Ct", "Cs"})
      [] phase = "reading" -> {Template("G")} \cup Kept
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

Start ==
    /\ phase = "start"
    /\ alive' = When(FromRequest, {"In"}) \cup When(Passthrough, {"P"})
                  \cup When(HasG, {Template("G"), "Gc", "S"}) \cup When(policy, {"Ct"})
                  \cup {Eager(l) : l \in Layers \cap {retrier}}
    /\ phase' = IF policy THEN "hook" ELSE "inflight"
    /\ UNCHANGED <<env, attempt, intact, released, userAborted, abortedAt, reached, replayFailed>>

Dispatch(l) ==
    IF l \in intact
      THEN /\ phase' = IF l = "G" /\ policy THEN "hook" ELSE "inflight"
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

RespondFinal ==
    /\ phase = "inflight" /\ ~userAborted
    /\ released' = {l \in Layers : Frees(l) /\ ~(Typed /\ l = "G")}
    /\ phase' = IF Typed THEN "reading" ELSE "body"
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

ReadDone ==
    /\ phase = "reading" /\ ~userAborted
    /\ entry = "void" /\ ~Has("void cancel is not awaited") => ~hookClone
    /\ released' = {l \in Layers : Frees(l)}
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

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

ResponseCollected ==
    /\ phase = "dropped" /\ Has("map does not hold the response")
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, released, userAborted, abortedAt, reached, replayFailed>>

Abort ==
    /\ phase \in Calling \cup {"body"} /\ ~userAborted
    /\ userAborted' = TRUE /\ abortedAt' = phase
    /\ reached' = (Chain \subseteq alive)
    /\ UNCHANGED <<env, phase, attempt, alive, intact, released, replayFailed>>

Latest(l) == IF l = "C" /\ phase = "hook" /\ attempt = 1 THEN "Ce" ELSE Copy(l)

Collect(o) ==
    /\ o \in alive \ Reachable
    /\ alive' = alive \ {o}
    /\ intact' = IF node22 THEN {l \in intact : l \notin Layers \/ Latest(l) # o} ELSE intact
    /\ UNCHANGED <<env, phase, attempt, released, userAborted, abortedAt, reached, replayFailed>>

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

AbortReachesTransport == abortedAt \in {"inflight", "reading", "body"} => reached

RetriedBodySurvives == ~replayFailed

NeverWaitsOnCaller == phase \notin {"body", "closed"} => ENABLED Step

Unread(l) == When(l = retrier, {Eager(l)})

Buffered ==
    UNION {{Template(l)} \cup Unread(l) : l \in Layers \ released}
      \cup UNION {Unread(l) : l \in {k \in released : ~Has(IF k = "C" THEN "composed releases clones" ELSE "core releases clones")}}
UploadIsFreed == phase \in {"body", "dropped"} => Buffered \cap Reachable = {}

NothingOutlivesTheBody == phase = "closed" => Reachable = {}
=============================================================================
