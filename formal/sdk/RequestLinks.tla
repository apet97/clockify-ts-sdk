---------------------------- MODULE RequestLinks ----------------------------
EXTENDS Naturals

CONSTANT Broken

VARIABLES
    entry,
    composed,
    retrier,
    node22,
    hookClone,
    phase, attempt,
    alive,
    intact,
    uploads,
    userAborted, abortedAt, reached, replayFailed

env  == <<entry, composed, retrier, node22, hookClone>>
vars == <<env, phase, attempt, alive, intact, uploads,
          userAborted, abortedAt, reached, replayFailed>>

Has(fact) == fact \notin Broken
When(condition, set) == IF condition THEN set ELSE {}

HasG        == entry \in {"typed", "void", "fetch", "fetchRequest", "retarget"}
Typed       == entry \in {"typed", "void"}
Passthrough == entry \in {"fetch", "fetchRequest", "retarget"}
policy      == composed = "retry"
FromRequest == entry \in {"fetchRequest", "retarget", "composedRequest"}
CallerSignal == entry = "composed" /\ composed = "single"
Layers      == When(HasG, {"G"}) \cup When(policy, {"C"})

Template(l) == IF l = "C" THEN "Ct" ELSE IF entry \in {"fetch", "fetchRequest"} THEN "P" ELSE "T"
Copy(l)     == CASE l = "C" -> "Cc"
                 [] retrier = "G" /\ Has("core preflights") -> "Gp"
                 [] OTHER -> "Gc"
Sent(l)     == IF l = "C" THEN "Cs" ELSE "S"
Templates   == {Template(l) : l \in Layers}
Attempts    == {Sent(l) : l \in Layers}

Chain ==
    When(FromRequest, {"In"}) \cup When(Passthrough, {"P"}) \cup When(CallerSignal, {"Sig"})
      \cup UNION {{Template(l), Sent(l)} : l \in Layers}

Kept ==
    When(HasG /\ Has("core keeps template"), {Template("G")})
      \cup When(HasG /\ Has("core keeps sent"), {"S"})
      \cup When(Passthrough /\ Has("passthrough keeps property request"), {"P"})
      \cup When(HasG /\ FromRequest /\ Has("passthrough keeps input"), {"In"})
      \cup When(policy /\ Has("composed keeps template"), {"Ct"})
      \cup When(policy /\ Has("composed keeps sent"), {"Cs"})
      \cup When(policy /\ Has("composed keeps input"), When(HasG, {"S"}) \cup When(~HasG /\ FromRequest, {"In"}))
      \cup When(composed = "single" /\ Has("composed single keeps input"), When(HasG, {"S"}) \cup When(~HasG /\ FromRequest, {"In"}))
      \cup When(CallerSignal /\ Has("composed single keeps caller"), {"Sig"})

Calling == {"hook", "inflight", "reading", "releasing", "backoff"}

\* Both loops use runAttempts. Its finally keeps latestClone live until
\* the loop exits. The composed preflight also crosses beforeRequest.
Active == CASE phase \in {"hook", "inflight"} -> Layers
            [] phase \in {"releasing", "backoff"} /\ retrier = "C" -> Layers
            [] phase \in Calling -> {"G"}
            [] OTHER -> {}

Clones(l) ==
    IF l = "C" /\ phase = "hook" THEN When(Has("composed keeps preflight"), {"Cc"})
    ELSE When(Has(IF l = "C" THEN "composed keeps copy" ELSE "core keeps copy"), {Copy(l)})

Roots ==
    CASE phase = "inflight" -> Templates \cup Attempts \cup Kept \cup When(CallerSignal, {"Sig"})
      [] phase = "hook" \/ (phase \in {"releasing", "backoff"} /\ retrier = "C") ->
            Templates \cup When(HasG, {"S"}) \cup (Kept \ {"Cs"})
      [] phase \in {"releasing", "backoff"} -> {Template("G")} \cup (Kept \ {"S", "Ct", "Cs"})
      [] phase = "reading" -> {Template("G"), "S"} \cup Kept
      [] phase \in {"body", "dropped"}       -> Kept
      [] OTHER                               -> When(~Has("map is weak"), Kept)

Reachable == Roots \cup UNION {Clones(l) : l \in Active}

Preflight == When(retrier = "C", {"Cc"})
FirstUploads == Templates \cup When(HasG, {"S"}) \cup Preflight
FreeTemplates == {Template(l) : l \in {k \in Layers :
    Has(IF k = "C" THEN "composed releases replay" ELSE "core releases replay")}}
FreePending == {Sent(l) : l \in {k \in Layers :
    Has(IF k = "C" THEN "composed releases pending" ELSE "core releases pending")}}

Init ==
    /\ entry \in {"typed", "void", "fetch", "fetchRequest", "retarget", "composed", "composedRequest"}
    /\ composed \in {"single", "retry"} \cup When(HasG, {"absent"})
    /\ retrier \in When(HasG, {"G"}) \cup When(policy, {"C"}) \cup When(Layers = {}, {"none"})
    /\ node22 \in BOOLEAN /\ hookClone \in BOOLEAN
    /\ phase = "start" /\ attempt = 1 /\ alive = {} /\ intact = {"G", "C"} /\ uploads = {}
    /\ userAborted = FALSE /\ abortedAt = "none" /\ reached = FALSE /\ replayFailed = FALSE

Start ==
    /\ phase = "start"
    /\ alive' = When(FromRequest, {"In"}) \cup When(Passthrough, {"P"}) \cup When(CallerSignal, {"Sig"})
                  \cup When(HasG, {Template("G"), Copy("G"), "S"}) \cup When(policy, {"Ct"})
                  \cup Preflight
    /\ uploads' = FirstUploads
    /\ phase' = IF policy THEN "hook" ELSE "inflight"
    /\ UNCHANGED <<env, attempt, intact, userAborted, abortedAt, reached, replayFailed>>

Dispatch(l) ==
    IF l \in intact
      THEN /\ phase' = IF l = "G" /\ policy THEN "hook" ELSE "inflight"
           /\ alive' = (IF l = "G" THEN alive \ {"Ct", "Cc", "Cs"} ELSE alive)
                         \cup {Copy(l), Sent(l)} \cup When(l = "G" /\ policy, {"Ct"})
           /\ intact' = IF l = "G" THEN intact \cup {"C"} ELSE intact
           /\ uploads' = IF l = "G" THEN FirstUploads ELSE (uploads \ {"Cc"}) \cup {"Cs"}
           /\ UNCHANGED replayFailed
      ELSE phase' = "closed" /\ replayFailed' = TRUE /\ UNCHANGED <<alive, intact, uploads>>

HookDone ==
    /\ phase = "hook" /\ ~userAborted
    /\ Dispatch("C")
    /\ UNCHANGED <<env, attempt, userAborted, abortedAt, reached>>

RespondRetryable ==
    /\ phase = "inflight" /\ ~userAborted /\ retrier # "none" /\ attempt = 1
    /\ phase' = IF Has("cancel is not awaited") THEN "backoff" ELSE "releasing"
    /\ uploads' = IF retrier = "G"
                    THEN uploads \ ({"Cs"} \cup (FreeTemplates \cap {"Ct"}) \cup (FreePending \cap {"S"}))
                    ELSE uploads \ (FreePending \cap {"Cs"})
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

CancelSettles ==
    /\ phase = "releasing" /\ ~hookClone
    /\ phase' = "backoff"
    /\ UNCHANGED <<env, attempt, alive, intact, uploads, userAborted, abortedAt, reached, replayFailed>>

BackoffDone ==
    /\ phase = "backoff" /\ ~userAborted
    /\ attempt' = 2
    /\ IF retrier = "C"
       THEN /\ phase' = "hook" /\ alive' = (alive \ {"Cs"}) \cup Preflight
            /\ uploads' = uploads \cup Preflight /\ UNCHANGED <<intact, replayFailed>>
       ELSE Dispatch("G")
    /\ UNCHANGED <<env, userAborted, abortedAt, reached>>

ReleaseOnReturn == IF Has("releases unused upload on success") THEN FreePending ELSE {}

RespondFinal(early) ==
    /\ phase = "inflight" /\ ~userAborted
    /\ LET consumed == IF early THEN {} ELSE Attempts
           returning == Layers \ When(Typed, {"G"})
           freed == (FreeTemplates \cup ReleaseOnReturn) \cap
                    ({Template(l) : l \in returning} \cup {Sent(l) : l \in returning})
       IN uploads' = uploads \ (consumed \cup freed)
    /\ phase' = IF Typed THEN "reading" ELSE "body"
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

ReadDone ==
    /\ phase = "reading" /\ ~userAborted
    /\ entry = "void" /\ ~Has("void cancel is not awaited") => ~hookClone
    /\ uploads' = uploads \ (FreeTemplates \cup ReleaseOnReturn)
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

CallRejects ==
    /\ phase \in Calling /\ userAborted
    /\ phase' = "closed"
    /\ uploads' = uploads \ (FreeTemplates \cup FreePending \cup When(Has("composed releases preflight"), {"Cc"}))
    /\ UNCHANGED <<env, attempt, alive, intact, userAborted, abortedAt, reached, replayFailed>>

ReadEnds ==
    /\ phase = "body"
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, uploads, userAborted, abortedAt, reached, replayFailed>>

DropResponse ==
    /\ phase = "body"
    /\ phase' = "dropped"
    /\ UNCHANGED <<env, attempt, alive, intact, uploads, userAborted, abortedAt, reached, replayFailed>>

ResponseCollected ==
    /\ phase = "dropped" /\ Has("map does not hold the response")
    /\ phase' = "closed"
    /\ UNCHANGED <<env, attempt, alive, intact, uploads, userAborted, abortedAt, reached, replayFailed>>

Abort ==
    /\ phase \in Calling \cup {"body"} /\ ~userAborted
    /\ userAborted' = TRUE /\ abortedAt' = phase
    /\ reached' = (Chain \subseteq alive)
    /\ UNCHANGED <<env, phase, attempt, alive, intact, uploads, replayFailed>>

Collect(o) ==
    /\ o \in alive \ Reachable
    /\ alive' = alive \ {o}
    /\ intact' = IF node22 THEN {l \in intact : l \notin Layers \/ Copy(l) # o} ELSE intact
    /\ UNCHANGED <<env, phase, attempt, uploads, userAborted, abortedAt, reached, replayFailed>>

Step ==
    \/ Start \/ HookDone \/ RespondRetryable \/ CancelSettles \/ BackoffDone \/ (\E early \in BOOLEAN : RespondFinal(early))
    \/ ReadDone \/ CallRejects \/ ResponseCollected

Done == phase = "closed" /\ UNCHANGED vars

Next == Step \/ ReadEnds \/ DropResponse \/ Abort \/ (\E o \in alive : Collect(o)) \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ phase \in {"start", "body", "dropped", "closed"} \cup Calling
    /\ attempt \in 1..2
    /\ alive \subseteq {"In", "P", "Sig", "T", "Gp", "Gc", "S", "Ct", "Cc", "Cs"}
    /\ intact \subseteq {"G", "C"} /\ uploads \subseteq Templates \cup Attempts \cup Preflight
    /\ userAborted \in BOOLEAN /\ reached \in BOOLEAN /\ replayFailed \in BOOLEAN

AbortReachesTransport == abortedAt \in {"inflight", "reading", "body"} => reached

RetriedBodySurvives == ~replayFailed

NeverWaitsOnCaller == phase \notin {"body", "closed"} => ENABLED Step

UploadIsFreed ==
    /\ phase \in {"body", "dropped", "closed"} => uploads = {}
    /\ phase = "backoff" =>
         /\ Sent(retrier) \notin uploads
         /\ retrier = "G" => "Ct" \notin uploads

NothingOutlivesTheBody == phase = "closed" => Reachable = {}
=============================================================================
