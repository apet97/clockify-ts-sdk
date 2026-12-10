--------------------------- MODULE WriteRecovery ---------------------------
EXTENDS Naturals

CONSTANTS DropMark, MarkLookup, ShareContext, IgnoreMark, DropAcknowledgement, OfferUnsafeDelay,
          KeepWriteAction, ForbiddenDropsReadBack
Calls == {1, 2}
Actions == {"none", "read", "write"}
VARIABLES phase, flagged, uncertain, wrongRecovery
vars == <<phase, flagged, uncertain, wrongRecovery>>
Init == /\ phase = [i \in Calls |-> "running"] /\ flagged = {} /\ uncertain = {}
        /\ wrongRecovery = FALSE

Fail(i,write,class) ==
    /\ phase[i] = "running"
    /\ LET ambiguous == class # "definitely-failed"
           mark == (write \/ MarkLookup) /\ ambiguous /\ ~DropMark
       IN /\ flagged' = IF mark THEN flagged \cup (IF ShareContext THEN Calls ELSE {i}) ELSE flagged
          /\ uncertain' = IF write /\ ambiguous THEN uncertain \cup {i} ELSE uncertain
    /\ UNCHANGED <<phase, wrongRecovery>>

\* offered: the action the handler's own recovery names. forbidden: the error is a 403 that explainForbidden
\* rewrites after errorResult, in the same invocation. An acknowledged write carries its 2xx status and a
\* rate limit is not a 403, so neither is explained.
ErrorResult(i,answered,limited,offered,forbidden) ==
    /\ phase[i] = "running" /\ phase' = [phase EXCEPT ![i] = "done"]
    /\ ~(forbidden /\ (answered \/ limited))
    /\ LET stage == IF answered /\ ~DropAcknowledgement THEN "applied_render_failed" ELSE "ordinary"
           override == ~answered /\ ~IgnoreMark /\ i \in flagged
           shown == IF answered THEN "none"
                    ELSE IF override /\ offered # "read" /\ ~KeepWriteAction THEN "none" ELSE offered
           specific == shown # "none" \/ (i \in flagged /\ ~ForbiddenDropsReadBack)
           replaced == forbidden /\ ~specific
           verify == (answered \/ override) /\ ~replaced
           action == IF replaced THEN "none" ELSE shown
           delay == limited /\ (~verify \/ OfferUnsafeDelay)
           unsafe == answered \/ i \in uncertain
       IN wrongRecovery' = (wrongRecovery \/ (verify # unsafe)
                            \/ (answered # (stage = "applied_render_failed"))
                            \/ (delay /\ unsafe)
                            \/ (action = "write" /\ unsafe))
    /\ UNCHANGED <<flagged, uncertain>>
Next == (\E i \in Calls :
           (\E w \in BOOLEAN, c \in {"definitely-failed","possibly-committed","unknown"} : Fail(i,w,c))
           \/ (\E ack, limited, forbidden \in BOOLEAN, offered \in Actions :
                 ErrorResult(i,ack,limited,offered,forbidden)))
        \/ ((\A i \in Calls : phase[i] = "done") /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
DispatchedWriteRecovery == ~wrongRecovery
=============================================================================
