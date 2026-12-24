--------------------------- MODULE AmbiguousWrite ---------------------------
\* AM-4 for one logical call, end to end. A write is sent once. A reply is
\* proof that a write was ignored in one case only: Clockify's own rate-limit
\* refusal ("own429", a 429 whose message is "Too many requests!" or "Too many
\* requests"), which Clockify answers before applying the write (rate.*.applied
\* owner-stated no, decided 2026-12-20). Every client sends such a write again
\* through the one shared loop (write-outcome.ts sendWhileRefused), at most
\* RefusalRetries times; a signal, beforeResend, plan's write deadline or a
\* refusal that names an hourly limit may end the resends early, and the write is
\* then refused, never applied.
\* Every other failure after a send (a 429 with another body, another error
\* reply, 5xx, timeout, disconnect or a created record without an ID) is
\* ambiguous and is never resent blindly. An ambiguous write is resolved
\* by reading Clockify back (confirmed, absent-confirmed or unreadable) or is
\* reported as possibly committed. Reads repeat within one budget per call,
\* shared by every retrying layer.
\* A harmless write is a PUT or a DELETE with observed evidence that a repeat
\* changes nothing more. The SDK's loops repeat it, only by opt-in, from the same
\* budget. A call that ended so is judged by all its attempts: Clockify's own
\* refusal of the last one proves nothing about an earlier one that was sent and
\* not refused.
\*
\* Clients (code in wrapper/, cli/ and, for "addon", A's addon-sdk/src/client):
\*   sdk    runWrite + resolveUncertainWrite (write-outcome.ts, lag.ts): resends
\*          a write only after Clockify's own refusal, within retry.refusedWrites; reads
\*          through the generated loop and composedFetch, one RepeatBudget.
\*   plan   applyPlan dispatch + settleOutcome (internal/plan-engine.ts,
\*          internal/plan-readback.ts): resends after Clockify's own refusal within
\*          the write deadline (resendRefusedWrite); the only client that sends an
\*          unsettled write again, once, and only after a settled, complete,
\*          twice-empty search.
\*   batch  clk115 batch attempt() (cli/src/commands/batch.ts): no read-back, an
\*          ambiguous write is "unknown"; a write Clockify refused is resent through
\*          resendRefusedWrite; a read waits out a 429 a bounded number of times
\*          with the SDK's own retries fixed at zero.
\*   addon  ClockifyAddonClient.send: a read repeats within maxAttempts, a write
\*          is resent only after Clockify's own refusal (the peer SDK's
\*          resendRefusedWrite) and an ambiguous write surfaces as an error.
EXTENDS Naturals

CONSTANTS
    Clients,          \* subset of {"sdk", "plan", "batch", "addon"}
    InnerMax,         \* composed (inner) loop: policy maxRetries
    OuterMax,         \* generated (outer) loop: client maxRetries
    BatchWaits,       \* retry.batchWaits
    AddonAttempts,    \* addon.attempts (initial attempt included)
    RefusalRetries,   \* retry.refusedWrites: runWrite's resends after Clockify's own refusal
    \* Broken variants. All FALSE describes the current code.
    ResendAfter429,   \* a write answered with a 429 of another body (a proxy's) is sent again
    TrustFirstAbsence,\* plan resends after one empty search, before the absence wait
    SeparateBudgets,  \* pre-AM-4: each loop has its own counter, the inner one restarts per outer attempt
    ReplyIsRefusal,   \* pre-AM-4: a 429 or 4xx reply to a write is reported as never applied
    RefusalMayApply,  \* the measured fact undone: Clockify's own refusal may still apply the write
    HiddenIsAbsent,   \* plan calls an update not applied whose effect a read does not show
    LastReplyDecides  \* the reply that ended the loops is judged alone, without the attempts before it

Max(a, b) == IF a > b THEN a ELSE b

\* "429" is a 429 with another body, which may come from something in front of
\* Clockify after the write was applied. "own429" is Clockify's own refusal.
Ambiguous == {"429", "errorReply", "5xx", "timeout", "disconnect", "missingId"}
Answers == Ambiguous \cup {"ok", "own429"}
\* Every client reads Clockify's refusal as proof; a 429 with another body stays
\* ambiguous.
Unsettled(c) == Ambiguous
\* A read repeats after a rate limit or a transient failure. An error reply
\* (another 4xx) is final. The batch loop repeats a read only after a 429.
ReadRepeats(c) == IF c = "batch" THEN {"429", "own429"} ELSE {"429", "own429", "5xx", "timeout", "disconnect", "notSent"}
\* A harmless write repeats on the same failures.
HarmlessRepeats == {"429", "own429", "5xx", "timeout", "disconnect", "notSent"}
\* These two prove that the attempt before a repeat did not apply the write
\* (request.ts failureMayHaveApplied, answerMayHaveApplied).
Clears == {"own429", "notSent"}
Replies == {"429", "own429", "errorReply", "5xx"}
HasReadBack(c) == c \in {"sdk", "plan"}
\* One budget per call. The SDK's two loops share the larger configured
\* limit. The batch loop owns its budget (the SDK's is fixed at zero).
Limit(c) == CASE c = "sdk" -> Max(InnerMax, OuterMax)
              [] c = "batch" -> BatchWaits
              [] c = "addon" -> AddonAttempts - 1
              [] OTHER -> 0
Layers(c) == IF c = "sdk" THEN {"inner", "outer"} ELSE {"outer"}
Terminal == {"ok", "failed", "created", "notSent", "refused", "confirmed", "absent", "flagged"}

VARIABLES
    client, kind, readBack,      \* the call; kind is "read", "write" or "harmless"
    hidden,                      \* the record looks the same with and without the write
    pc, answer, outcome,         \* client state
    sends, spent, innerSpent, outerSpent,    \* physical sends and budget use
    applied, visible,            \* Clockify: applications and read visibility
    resent, absentProof, blind,  \* plan resend, its proof, and any unproven resend
    refusals,                    \* runWrite's resends after Clockify's own refusal
    uncertain                    \* an attempt before the last one may have applied (RepeatBudget.mayHaveApplied)
budget == <<spent, innerSpent, outerSpent>>
vars == <<client, kind, readBack, hidden, pc, answer, outcome, sends, spent, innerSpent, outerSpent,
          applied, visible, resent, absentProof, blind, refusals, uncertain>>

Init ==
    /\ client \in Clients
    /\ kind \in CASE client = "plan" -> {"write"}
                  [] client = "sdk" -> {"read", "write", "harmless"}
                  [] OTHER -> {"read", "write"}
    /\ readBack \in (IF client = "sdk" THEN BOOLEAN ELSE {HasReadBack(client)})
    /\ hidden \in (IF client = "plan" THEN BOOLEAN ELSE {FALSE})
    /\ pc = "send" /\ answer = "none" /\ outcome = "pending"
    /\ sends = 0 /\ spent = 0 /\ innerSpent = 0 /\ outerSpent = 0
    /\ applied = 0 /\ visible = FALSE
    /\ resent = FALSE /\ absentProof = FALSE /\ blind = FALSE
    /\ refusals = 0 /\ uncertain = FALSE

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
    /\ UNCHANGED <<client, kind, readBack, hidden, outcome, spent, innerSpent, outerSpent, applied, visible, resent, refusals, uncertain>>

\* Clockify may apply a write whatever it answers, except that a 2xx means it
\* applied. Visibility to reads can lag behind the application. A harmless
\* write that is applied again changes nothing more.
Respond ==
    /\ pc = "wait"
    /\ \E a \in Answers, hit \in (IF kind = "read" THEN {FALSE} ELSE BOOLEAN) :
         /\ a \in {"ok", "missingId"} => (kind # "read" => hit)
         /\ a = "missingId" => kind = "write"
         /\ (a = "own429" /\ ~RefusalMayApply) => ~hit
         /\ answer' = a /\ pc' = "decide"
         /\ applied' = CASE ~hit -> applied
                         [] kind = "harmless" -> 1
                         [] OTHER -> applied + 1
    /\ UNCHANGED <<client, kind, readBack, hidden, outcome, sends, spent, innerSpent, outerSpent, visible, resent, absentProof, blind, refusals, uncertain>>

Show ==
    /\ applied > 0 /\ ~visible
    /\ visible' = TRUE
    /\ UNCHANGED <<client, kind, readBack, hidden, pc, answer, outcome, sends, spent, innerSpent, outerSpent, applied, resent, absentProof, blind, refusals, uncertain>>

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
    /\ UNCHANGED <<client, kind, readBack, hidden, answer, sends, applied, visible, resent, absentProof, blind, refusals, uncertain>>

\* The loops repeat a harmless write from the call's one budget and remember
\* whether an attempt may have applied it. A signal may end them sooner: then
\* DecideWrite judges the call without this step.
RepeatHarmless ==
    /\ pc = "decide" /\ kind = "harmless" /\ answer \in HarmlessRepeats
    /\ \E layer \in Layers(client) : CanRepeat(layer) /\ Spend(layer)
    /\ pc' = "send"
    /\ uncertain' = (uncertain \/ answer \notin Clears)
    /\ UNCHANGED <<client, kind, readBack, hidden, answer, outcome, sends, applied, visible, resent, absentProof, blind, refusals>>

\* The answer that ended the call, unless an earlier attempt leaves it open.
Verdict ==
    IF uncertain /\ answer # "ok" /\ ~(LastReplyDecides /\ answer \in Replies) THEN "uncertain" ELSE answer

DecideWrite ==
    /\ pc = "decide" /\ kind # "read"
    /\ CASE Verdict = "ok" -> Finish("created") /\ UNCHANGED <<absentProof, refusals, budget>>
         [] Verdict = "notSent" -> Finish("notSent") /\ UNCHANGED <<absentProof, refusals, budget>>
         \* Clockify refused this send before applying it, and every earlier send
         \* was refused too: the refusal is the proof that permits the resend.
         \* A signal, beforeResend, the plan's write deadline or a refusal for an
         \* hourly limit may end it sooner.
         \* The resend is a new call with a budget of its own.
         [] Verdict = "own429" /\ refusals < RefusalRetries ->
              \/ /\ pc' = "send" /\ refusals' = refusals + 1 /\ absentProof' = TRUE /\ UNCHANGED outcome
                 /\ spent' = 0 /\ innerSpent' = 0 /\ outerSpent' = 0
              \/ Finish("refused") /\ UNCHANGED <<absentProof, refusals, budget>>
         [] Verdict = "own429" -> Finish("refused") /\ UNCHANGED <<absentProof, refusals, budget>>
         [] ResendAfter429 /\ kind = "write" /\ Verdict = "429" -> pc' = "send" /\ UNCHANGED <<outcome, absentProof, refusals, budget>>
         [] ReplyIsRefusal /\ Verdict \in {"429", "errorReply"} -> Finish("notSent") /\ UNCHANGED <<absentProof, refusals, budget>>
         [] readBack -> pc' = "settle" /\ UNCHANGED <<outcome, absentProof, refusals, budget>>
         [] OTHER -> Finish("flagged") /\ UNCHANGED <<absentProof, refusals, budget>>
    /\ UNCHANGED <<client, kind, readBack, hidden, answer, sends, applied, visible, resent, blind, uncertain>>

\* Read-back. Each wait can end the search (cancelled, deadline): unreadable.
\* A search sees an applied write once it is visible. The absence wait is
\* assumed to outlast Clockify's visibility lag (bounds.md A16b). For a hidden
\* write (an update of a plan that only gives the same rate a new `since`) the
\* record proves nothing, so the search ends unreadable.
Settle ==
    /\ pc = "settle"
    /\ \/ pc' = "search1" /\ UNCHANGED outcome
       \/ Finish("flagged")
    /\ UNCHANGED <<client, kind, readBack, hidden, answer, sends, spent, innerSpent, outerSpent, applied, visible, resent, absentProof, blind, refusals, uncertain>>

Absent ==
    IF client = "plan" /\ ~resent
    THEN pc' = "send" /\ resent' = TRUE /\ absentProof' = TRUE /\ UNCHANGED outcome
    ELSE IF client = "plan"
    THEN \* an update or a delete ends failed, a create stays reconcile
         (Finish("absent") \/ Finish("flagged")) /\ UNCHANGED <<resent, absentProof>>
    ELSE Finish("absent") /\ UNCHANGED <<resent, absentProof>>

Search(first) ==
    /\ pc = IF first THEN "search1" ELSE "search2"
    /\ \E result \in {IF hidden THEN (IF HiddenIsAbsent THEN "absent" ELSE "unreadable")
                      ELSE IF visible THEN "found" ELSE "absent", "unreadable"} :
         CASE result = "found" -> Finish("confirmed") /\ UNCHANGED <<resent, absentProof>>
           [] result = "unreadable" -> Finish("flagged") /\ UNCHANGED <<resent, absentProof>>
           [] first /\ ~TrustFirstAbsence -> pc' = "confirmWait" /\ UNCHANGED <<outcome, resent, absentProof>>
           [] OTHER -> Absent
    /\ UNCHANGED <<client, kind, readBack, hidden, answer, sends, spent, innerSpent, outerSpent, applied, visible, blind, refusals, uncertain>>

ConfirmWait ==
    /\ pc = "confirmWait"
    /\ \/ pc' = "search2" /\ visible' = (visible \/ applied > 0) /\ UNCHANGED outcome
       \/ Finish("flagged") /\ UNCHANGED visible
    /\ UNCHANGED <<client, kind, readBack, hidden, answer, sends, spent, innerSpent, outerSpent, applied, resent, absentProof, blind, refusals, uncertain>>

Done == pc = "done" /\ UNCHANGED vars

Next ==
    \/ Attempt \/ Respond \/ Show \/ DecideRead \/ RepeatHarmless \/ DecideWrite
    \/ Settle \/ Search(TRUE) \/ ConfirmWait \/ Search(FALSE) \/ Done

Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

TypeOK ==
    /\ pc \in {"send", "wait", "decide", "settle", "search1", "confirmWait", "search2", "done"}
    /\ answer \in Answers \cup {"none", "notSent"}
    /\ outcome \in Terminal \cup {"pending"}
    /\ sends \in Nat /\ spent \in Nat /\ applied \in Nat /\ refusals \in Nat /\ uncertain \in BOOLEAN

\* No write is sent again without a settled proof that it was not applied. Only
\* a harmless write needs no proof.
NoBlindResend == ~blind
\* Only plan apply sends a write twice after an unsettled answer, and never
\* more; every client also sends again after each of Clockify's own refusals.
WriteSentAtMostOnce == kind = "write" => sends - refusals <= (IF client = "plan" THEN 2 ELSE 1)
\* A write is resent after Clockify's own refusal within its bound.
RefusalsBounded == refusals <= RefusalRetries /\ (refusals > 0 => kind # "read")
\* A harmless write repeats within the one budget of its call. Each resend after
\* Clockify's own refusal is a new call.
HarmlessRepeatsBounded == kind = "harmless" => sends <= (1 + Limit(client)) * (1 + refusals)
\* No duplicate committed write from the client's own sends.
NoDuplicateApplication == applied <= 1
\* Reads repeat within the call's one budget.
ReadBudgetBounded == kind = "read" => sends <= 1 + Limit(client)
\* What the client reports matches Clockify.
OutcomeTruthful ==
    /\ outcome \in {"created", "confirmed"} => applied = 1
    /\ outcome \in {"absent", "notSent", "refused"} => applied = 0
\* Every write with an attempt that may have applied, the last one or an earlier
\* one, and no success ends confirmed, confirmed absent or flagged as possibly
\* committed.
AmbiguousEnds ==
    pc = "done" /\ kind # "read" /\ (answer \in Unsettled(client) \/ (uncertain /\ answer # "ok")) =>
        outcome \in {"confirmed", "absent", "flagged"}

\* Liveness under weak fairness: every call ends, and an ambiguous write
\* reaches its resolution.
Terminates == <>(pc = "done")
AmbiguousResolves ==
    (kind # "read" /\ pc = "decide" /\ answer \in Unsettled(client)) ~> outcome \in {"confirmed", "absent", "flagged", "created", "notSent", "refused"}
=============================================================================
