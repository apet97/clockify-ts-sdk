--------------------------- MODULE FaultControls ---------------------------
EXTENDS Naturals

CONSTANTS Targets, Occurrences, IgnoreOwner, IgnoreTarget, KeepConsumed, IgnoreCaller
VARIABLES kind, count, aim, phase, target, remaining, delivered, wrongRead
vars == <<kind, count, aim, phase, target, remaining, delivered, wrongRead>>

\* A request is the add-on's when it sends X-Addon-Token, otherwise a person's.
Callers == {"addon", "user"}

Init ==
    /\ kind \in {"not-visible", "stale-rates"} /\ count \in 1..Occurrences
    /\ aim \in {"any"} \cup Callers
    /\ phase = "pending" /\ target = 0 /\ remaining = count /\ delivered = 0
    /\ wrongRead = FALSE

Stored(id, previous) ==
    /\ phase = "pending" /\ (kind = "not-visible" \/ previous)
    /\ target' = id /\ phase' = "written"
    /\ UNCHANGED <<kind, count, aim, remaining, delivered, wrongRead>>

Aimed(caller) == aim = "any" \/ aim = caller

Matches(id, owner, caller) ==
    /\ phase = "written" /\ (id = target \/ IgnoreTarget)
    /\ kind # "stale-rates" \/ owner \/ IgnoreOwner
    /\ Aimed(caller) \/ IgnoreCaller

Take(id, owner, caller) ==
    /\ IF Matches(id, owner, caller)
       THEN /\ delivered' = delivered + 1
            /\ remaining' = IF remaining > 0 THEN remaining - 1 ELSE 0
            /\ phase' = IF remaining' = 0 /\ ~KeepConsumed THEN "consumed" ELSE "written"
            /\ wrongRead' = (wrongRead \/ id # target \/ (kind = "stale-rates" /\ ~owner) \/ ~Aimed(caller))
       ELSE UNCHANGED <<phase, remaining, delivered, wrongRead>>
    /\ UNCHANGED <<kind, count, aim, target>>

Next ==
    \/ \E id \in Targets, previous \in BOOLEAN : Stored(id, previous)
    \/ \E id \in Targets, owner \in BOOLEAN, caller \in Callers : Take(id, owner, caller)
Spec == Init /\ [][Next]_vars

TargetBound == IF phase = "pending" THEN target = 0 /\ delivered = 0 ELSE target \in Targets
MatchingReadsOnly == ~wrongRead
ConsumptionBound ==
    /\ remaining + delivered = count
    /\ (phase = "consumed") = (delivered = count)
=============================================================================
