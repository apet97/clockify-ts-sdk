--------------------------- MODULE FaultControls ---------------------------
EXTENDS Naturals

CONSTANTS Targets, Occurrences, IgnoreOwner, IgnoreTarget, KeepConsumed
VARIABLES kind, count, phase, target, remaining, delivered, wrongRead
vars == <<kind, count, phase, target, remaining, delivered, wrongRead>>

Init ==
    /\ kind \in {"not-visible", "stale-rates"} /\ count \in 1..Occurrences
    /\ phase = "pending" /\ target = 0 /\ remaining = count /\ delivered = 0
    /\ wrongRead = FALSE

Stored(id, previous) ==
    /\ phase = "pending" /\ (kind = "not-visible" \/ previous)
    /\ target' = id /\ phase' = "written"
    /\ UNCHANGED <<kind, count, remaining, delivered, wrongRead>>

Matches(id, owner) ==
    /\ phase = "written" /\ (id = target \/ IgnoreTarget)
    /\ kind # "stale-rates" \/ owner \/ IgnoreOwner

Take(id, owner) ==
    /\ IF Matches(id, owner)
       THEN /\ delivered' = delivered + 1
            /\ remaining' = IF remaining > 0 THEN remaining - 1 ELSE 0
            /\ phase' = IF remaining' = 0 /\ ~KeepConsumed THEN "consumed" ELSE "written"
            /\ wrongRead' = (wrongRead \/ id # target \/ (kind = "stale-rates" /\ ~owner))
       ELSE UNCHANGED <<phase, remaining, delivered, wrongRead>>
    /\ UNCHANGED <<kind, count, target>>

Next ==
    \/ \E id \in Targets, previous \in BOOLEAN : Stored(id, previous)
    \/ \E id \in Targets, owner \in BOOLEAN : Take(id, owner)
Spec == Init /\ [][Next]_vars

TargetBound == IF phase = "pending" THEN target = 0 /\ delivered = 0 ELSE target \in Targets
MatchingReadsOnly == ~wrongRead
ConsumptionBound ==
    /\ remaining + delivered = count
    /\ (phase = "consumed") = (delivered = count)
=============================================================================
