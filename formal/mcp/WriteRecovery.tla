--------------------------- MODULE WriteRecovery ---------------------------
EXTENDS Naturals

CONSTANTS DropMark, MarkLookup, ShareContext, IgnoreMark, DropAcknowledgement, OfferUnsafeDelay,
          KeepWriteAction, ForbiddenDropsReadBack, RepeatWrite
Calls == {1, 2}
Actions == {"none", "read", "write"}
\* risk: how each invocation's tool is registered. invokeTool runs only a non-read invocation inside a
\* writeOutcome context, so only there can a dispatched write set the flag; a tool registered as a read sends
\* no write (read-only deployments rely on the same registration).
VARIABLES risk, phase, flagged, uncertain, wrongRecovery
vars == <<risk, phase, flagged, uncertain, wrongRecovery>>
Init == /\ risk \in [Calls -> {"read", "write"}]
        /\ phase = [i \in Calls |-> "running"] /\ flagged = {} /\ uncertain = {}
        /\ wrongRecovery = FALSE

Fail(i,write,class) ==
    /\ phase[i] = "running"
    /\ write => risk[i] = "write"
    /\ LET ambiguous == class \notin {"definitely-failed", "refused"}
           mark == (write \/ MarkLookup) /\ ambiguous /\ ~DropMark /\ risk[i] = "write"
       IN /\ flagged' = IF mark THEN flagged \cup (IF ShareContext THEN Calls ELSE {i}) ELSE flagged
          /\ uncertain' = IF write /\ ambiguous THEN uncertain \cup {i} ELSE uncertain
    /\ UNCHANGED <<risk, phase, wrongRecovery>>

\* offered: the action the handler's own recovery names. forbidden: the error is a 403 that explainForbidden
\* rewrites after errorResult, in the same invocation. An acknowledged write carries its 2xx status and a
\* rate limit is not a 403, so neither is explained; only a write's handler reports an acknowledged write.
\* limited: the error is a rate limit. Between errorResult and explainForbidden, invokeTool has a rate-limited
\* read offer the same call again (offerRepeatWhenRateLimited), unless its recovery names another tool.
\* AM-4: any answer to a dispatched write except a 2xx flags it, a 429 with another body and every other 4xx
\* included (the SDK classifies them possibly-committed); an error reply's own advice is appended as text only.
\* Clockify's own rate-limit refusal ("refused") is never applied: dispatchedWrite sends the write again through
\* resendRefusedWrite, and a write refused every time is not flagged. When
\* explainForbidden replaces an unspecific recovery, it keeps the read-back advice of a flagged invocation.
ErrorResult(i,answered,limited,offered,forbidden) ==
    /\ phase[i] = "running" /\ phase' = [phase EXCEPT ![i] = "done"]
    /\ ~(forbidden /\ (answered \/ limited))
    /\ answered => risk[i] = "write"
    /\ LET stage == IF answered /\ ~DropAcknowledgement THEN "applied_render_failed" ELSE "ordinary"
           override == ~answered /\ ~IgnoreMark /\ i \in flagged
           kept == IF answered THEN "none"
                   ELSE IF override /\ offered # "read" /\ ~KeepWriteAction THEN "none" ELSE offered
           repeat == limited /\ (risk[i] = "read" \/ RepeatWrite)
           shown == IF repeat /\ kept = "none" THEN risk[i] ELSE kept
           specific == shown # "none"
           replaced == forbidden /\ ~specific
           verify == (answered \/ override) /\ ~(replaced /\ ForbiddenDropsReadBack)
           action == IF replaced THEN "none" ELSE shown
           delay == limited /\ (~verify \/ OfferUnsafeDelay)
           unsafe == answered \/ i \in uncertain
       IN wrongRecovery' = (wrongRecovery \/ (verify # unsafe)
                            \/ (answered # (stage = "applied_render_failed"))
                            \/ (delay /\ unsafe)
                            \/ (action = "write" /\ unsafe))
    /\ UNCHANGED <<risk, flagged, uncertain>>
Next == (\E i \in Calls :
           (\E w \in BOOLEAN, c \in {"definitely-failed","refused","possibly-committed","unknown"} : Fail(i,w,c))
           \/ (\E ack, limited, forbidden \in BOOLEAN, offered \in Actions :
                 ErrorResult(i,ack,limited,offered,forbidden)))
        \/ ((\A i \in Calls : phase[i] = "done") /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars
DispatchedWriteRecovery == ~wrongRecovery
=============================================================================
