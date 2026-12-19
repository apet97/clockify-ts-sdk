--------------------------- MODULE AmbiguousWrite ---------------------------
\* AM-4 for one logical call, end to end. A write is sent once. A reply is
\* never proof that a write was ignored: only a send that never left the client
\* is "not sent". Every other failure after a send (429 with or without
\* Clockify's message, another error reply, 5xx, timeout, disconnect or a
\* created record without an ID) is ambiguous. An ambiguous write is resolved
\* by reading Clockify back (confirmed, absent-confirmed or unreadable) or is
\* reported as possibly committed. Reads repeat within one budget per call,
\* shared by every retrying layer.
\*
\* Clients (code in wrapper/, cli/ and, for "addon", A's addon-sdk/src/client):
\*   sdk    runWrite + resolveUncertainWrite (write-outcome.ts, lag.ts); reads
\*          through the generated loop and composedFetch, one RepeatBudget.
\*   plan   applyPlan dispatch + settleOutcome (internal/plan-engine.ts,
\*          internal/plan-readback.ts): the only client that sends again, once,
\*          and only after a settled, complete, twice-empty search.
\*   batch  clk115 batch attempt() (cli/src/commands/batch.ts): no read-back, an
\*          ambiguous write is "unknown"; a read waits out a 429 a bounded
\*          number of times with the SDK's own retries fixed at zero.
\*   addon  ClockifyAddonClient.send: a read repeats within maxAttempts, a write
\*          is sent once and an ambiguous write surfaces as an error.
EXTENDS Naturals

CONSTANTS
    Clients,          \* subset of {"sdk", "plan", "batch", "addon"}
    InnerMax,         \* composed (inner) loop: policy maxRetries
    OuterMax,         \* generated (outer) loop: client maxRetries
    BatchWaits,       \* retry.batchWaits
    AddonAttempts,    \* addon.attempts (initial attempt included)
    \* Broken variants. All FALSE describes the current code.
    ResendAfter429,   \* pre-AM-4: a write answered 429 is sent again
    TrustFirstAbsence,\* plan resends after one empty search, before the absence wait
    SeparateBudgets,  \* pre-AM-4: each loop has its own counter, the inner one restarts per outer attempt
    ReplyIsRefusal    \* pre-AM-4: a 429 or 4xx reply to a write is reported as never applied

Max(a, b) == IF a > b THEN a ELSE b

Ambiguous == {"429", "errorReply", "5xx", "timeout", "disconnect", "missingId"}
Answers == Ambiguous \cup {"ok"}
\* A read repeats after a rate limit or a transient failure. An error reply
\* (another 4xx) is final. The batch loop repeats a read only after a 429.
ReadRepeats(c) == IF c = "batch" THEN {"429"} ELSE {"429", "5xx", "timeout", "disconnect", "notSent"}
HasReadBack(c) == c \in {"sdk", "plan"}
\* One budget per call. The SDK's two loops share the larger configured
\* limit. The batch loop owns its budget (the SDK's is fixed at zero).
Limit(c) == CASE c = "sdk" -> Max(InnerMax, OuterMax)
              [] c = "batch" -> BatchWaits
              [] c = "addon" -> AddonAttempts - 1
              [] OTHER -> 0
Layers(c) == IF c = "sdk" THEN {"inner", "outer"} ELSE {"outer"}
Terminal == {"ok", "failed", "created", "notSent", "confirmed", "absent", "flagged"}

VARIABLES
    client, kind, readBack,      \* the call
    pc, answer, outcome,         \* client state
    sends, spent, innerSpent, outerSpent,    \* physical sends and budget use
    applied, visible,            \* Clockify: applications and read visibility
    resent, absentProof, blind   \* plan resend, its proof, and any unproven resend
vars == <<client, kind, readBack, pc, answer, outcome, sends, spent, innerSpent, outerSpent,
          applied, visible, resent, absentProof, blind>>

Init ==
    /\ client \in Clients
    /\ kind \in (IF client = "plan" THEN {"write"} ELSE {"read", "write"})
    /\ readBack \in (IF client = "sdk" THEN BOOLEAN ELSE {HasReadBack(client)})
    /\ pc = "send" /\ answer = "none" /\ outcome = "pending"
    /\ sends = 0 /\ spent = 0 /\ innerSpent = 0 /\ outerSpent = 0
    /\ applied = 0 /\ visible = FALSE
    /\ resent = FALSE /\ absentProof = FALSE /\ blind = FALSE

Finish(o) == pc' = "done" /\ outcome' = o

\* An attempt either never leaves the client (refused connect, a redirect
\* blocked before the send, a pacer timeout before the send) or is sent.
Attempt ==
    /\ pc = "send"
    /\ \E leaves \in BOOLEAN :
         IF leaves
         THEN /\ sends' = sends + 1 /\ pc' = "wait"
              /\ blind' = (blind \/ (kind = "write" /\ sends > 0 /\ ~absentProof))
              /\ absentProof' = FALSE
              /\ UNCHANGED answer
         ELSE /\ answer' = "notSent" /\ pc' = "decide"
              /\ UNCHANGED <<sends, blind, absentProof>>
    /\ UNCHANGED <<client, kind, readBack, outcome, spent, innerSpent, outerSpent, applied, visible, resent>>

\* Clockify may apply a write whatever it answers, except that a 2xx means it
\* applied. Visibility to reads can lag behind the application.
Respond ==
    /\ pc = "wait"
    /\ \E a \in Answers, hit \in (IF kind = "write" THEN BOOLEAN ELSE {FALSE}) :
         /\ a \in {"ok", "missingId"} => (kind = "write" => hit)
         /\ a = "missingId" => kind = "write"
         /\ answer' = a /\ pc' = "decide"
         /\ applied' = applied + (IF hit THEN 1 ELSE 0)
    /\ UNCHANGED <<client, kind, readBack, outcome, sends, spent, innerSpent, outerSpent, visible, resent, absentProof, blind>>

Show ==
    /\ applied > 0 /\ ~visible
    /\ visible' = TRUE
    /\ UNCHANGED <<client, kind, readBack, pc, answer, outcome, sends, spent, innerSpent, outerSpent, applied, resent, absentProof, blind>>

\* A layer may repeat a read only from the call's one budget. The broken
\* variant gives each layer its own counter and restarts the inner one on every
\* outer attempt, as nested loops did before AM-4.
CanRepeat(layer) ==
    IF SeparateBudgets /\ client = "sdk"
    THEN IF layer = "inner" THEN innerSpent < InnerMax ELSE outerSpent < OuterMax
    ELSE spent < Limit(client)
Spend(layer) ==
    /\ spent' = spent + 1
    /\ innerSpent' = CASE ~SeparateBudgets -> innerSpent
                       [] layer = "inner" -> innerSpent + 1
                       [] OTHER -> 0
    /\ outerSpent' = IF SeparateBudgets /\ layer = "outer" THEN outerSpent + 1 ELSE outerSpent

DecideRead ==
    /\ pc = "decide" /\ kind = "read"
    /\ IF answer = "ok" THEN Finish("ok") /\ UNCHANGED <<spent, innerSpent, outerSpent>>
       ELSE IF answer \in ReadRepeats(client) /\ \E layer \in Layers(client) : CanRepeat(layer)
       THEN \E layer \in Layers(client) :
              /\ CanRepeat(layer) /\ Spend(layer)
              /\ pc' = "send" /\ UNCHANGED outcome
       ELSE Finish("failed") /\ UNCHANGED <<spent, innerSpent, outerSpent>>
    /\ UNCHANGED <<client, kind, readBack, answer, sends, applied, visible, resent, absentProof, blind>>

DecideWrite ==
    /\ pc = "decide" /\ kind = "write"
    /\ CASE answer = "ok" -> Finish("created")
         [] answer = "notSent" -> Finish("notSent")
         [] ResendAfter429 /\ answer = "429" -> pc' = "send" /\ UNCHANGED outcome
         [] ReplyIsRefusal /\ answer \in {"429", "errorReply"} -> Finish("notSent")
         [] readBack -> pc' = "settle" /\ UNCHANGED outcome
         [] OTHER -> Finish("flagged")
    /\ UNCHANGED <<client, kind, readBack, answer, sends, spent, innerSpent, outerSpent, applied, visible, resent, absentProof, blind>>

\* Read-back. Each wait can end the search (cancelled, deadline): unreadable.
\* A search sees an applied write once it is visible. The absence wait is
\* assumed to outlast Clockify's visibility lag (bounds.md A16b).
Settle ==
    /\ pc = "settle"
    /\ \/ pc' = "search1" /\ UNCHANGED outcome
       \/ Finish("flagged")
    /\ UNCHANGED <<client, kind, readBack, answer, sends, spent, innerSpent, outerSpent, applied, visible, resent, absentProof, blind>>

Absent ==
    IF client = "plan" /\ ~resent
    THEN pc' = "send" /\ resent' = TRUE /\ absentProof' = TRUE /\ UNCHANGED outcome
    ELSE IF client = "plan"
    THEN Finish("flagged") /\ UNCHANGED <<resent, absentProof>>
    ELSE Finish("absent") /\ UNCHANGED <<resent, absentProof>>

Search(first) ==
    /\ pc = IF first THEN "search1" ELSE "search2"
    /\ \E result \in {IF visible THEN "found" ELSE "absent", "unreadable"} :
         CASE result = "found" -> Finish("confirmed") /\ UNCHANGED <<resent, absentProof>>
           [] result = "unreadable" -> Finish("flagged") /\ UNCHANGED <<resent, absentProof>>
           [] first /\ ~TrustFirstAbsence -> pc' = "confirmWait" /\ UNCHANGED <<outcome, resent, absentProof>>
           [] OTHER -> Absent
    /\ UNCHANGED <<client, kind, readBack, answer, sends, spent, innerSpent, outerSpent, applied, visible, blind>>

ConfirmWait ==
    /\ pc = "confirmWait"
    /\ \/ pc' = "search2" /\ visible' = (visible \/ applied > 0) /\ UNCHANGED outcome
       \/ Finish("flagged") /\ UNCHANGED visible
    /\ UNCHANGED <<client, kind, readBack, answer, sends, spent, innerSpent, outerSpent, applied, resent, absentProof, blind>>

Done == pc = "done" /\ UNCHANGED vars

Next ==
    \/ Attempt \/ Respond \/ Show \/ DecideRead \/ DecideWrite
    \/ Settle \/ Search(TRUE) \/ ConfirmWait \/ Search(FALSE) \/ Done

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TypeOK ==
    /\ pc \in {"send", "wait", "decide", "settle", "search1", "confirmWait", "search2", "done"}
    /\ answer \in Answers \cup {"none", "notSent"}
    /\ outcome \in Terminal \cup {"pending"}
    /\ sends \in Nat /\ spent \in Nat /\ applied \in Nat

\* No write is sent again without a settled proof that it was not applied.
NoBlindResend == ~blind
\* Only plan apply sends a write twice, and never more.
WriteSentAtMostOnce == kind = "write" => sends <= (IF client = "plan" THEN 2 ELSE 1)
\* No duplicate committed write from the client's own sends.
NoDuplicateApplication == applied <= 1
\* Reads repeat within the call's one budget.
ReadBudgetBounded == kind = "read" => sends <= 1 + Limit(client)
\* What the client reports matches Clockify.
OutcomeTruthful ==
    /\ outcome \in {"created", "confirmed"} => applied = 1
    /\ outcome \in {"absent", "notSent"} => applied = 0
\* Every write whose last attempt ended ambiguously ends confirmed, confirmed
\* absent or flagged as possibly committed.
AmbiguousEnds ==
    pc = "done" /\ kind = "write" /\ answer \in Ambiguous => outcome \in {"confirmed", "absent", "flagged"}

\* Liveness under weak fairness: every call ends, and an ambiguous write
\* reaches its resolution.
Terminates == <>(pc = "done")
AmbiguousResolves ==
    (kind = "write" /\ pc = "decide" /\ answer \in Ambiguous) ~> outcome \in {"confirmed", "absent", "flagged", "created", "notSent"}
=============================================================================
