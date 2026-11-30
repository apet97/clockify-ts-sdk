--------------------------- MODULE WriteRecovery ---------------------------
EXTENDS Naturals

CONSTANTS DropMark, MarkLookup, ShareContext, IgnoreMark, DropAcknowledgement, OfferUnsafeDelay
Calls == {1, 2}
VARIABLES phase, flagged, uncertain, wrongRecovery
vars == <<phase, flagged, uncertain, wrongRecovery>>
Init == /\ phase = [i \in Calls |-> "running"] /\ flagged = {} /\ uncertain = {}
        /\ wrongRecovery = FALSE

\* One invocation may handle a best-effort failure and continue. Only a
\* rejected promise passed to dispatchedWrite may set its sticky ALS flag.
Fail(i,write,class) ==
    /\ phase[i] = "running"
    /\ LET ambiguous == class # "definitely-failed"
           mark == (write \/ MarkLookup) /\ ambiguous /\ ~DropMark
       IN /\ flagged' = IF mark THEN flagged \cup (IF ShareContext THEN Calls ELSE {i}) ELSE flagged
          /\ uncertain' = IF write /\ ambiguous THEN uncertain \cup {i} ELSE uncertain
    /\ UNCHANGED <<phase, wrongRecovery>>

\* The tool's ordinary recovery may itself be non-retryable. Check when
\* errorResult overrides it with the specific read-back-before-retry hint.
ErrorResult(i,answered,limited) ==
    /\ phase[i] = "running" /\ phase' = [phase EXCEPT ![i] = "done"]
    /\ LET stage == IF answered /\ ~DropAcknowledgement THEN "applied_render_failed" ELSE "ordinary"
           verify == answered \/ (~IgnoreMark /\ i \in flagged)
           delay == limited /\ (~verify \/ OfferUnsafeDelay)
       IN wrongRecovery' = (wrongRecovery \/ (verify # (answered \/ i \in uncertain))
                            \/ (answered # (stage = "applied_render_failed"))
                            \/ (delay /\ (answered \/ i \in uncertain)))
    /\ UNCHANGED <<flagged, uncertain>>
Next == (\E i \in Calls :
           (\E w \in BOOLEAN, c \in {"definitely-failed","possibly-committed","unknown"} : Fail(i,w,c))
           \/ (\E ack, limited \in BOOLEAN : ErrorResult(i,ack,limited)))
        \/ ((\A i \in Calls : phase[i] = "done") /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
DispatchedWriteRecovery == ~wrongRecovery
=============================================================================
