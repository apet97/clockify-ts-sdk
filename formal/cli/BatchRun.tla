------------------------------ MODULE BatchRun ------------------------------
EXTENDS Naturals, FiniteSets

\* AM-4: only a read waits out a 429 and is sent again. A write is sent once.
\* Any answer to a write except a 2xx (a 429 with or without Clockify's
\* message, another 4xx, a lost answer, a create without an ID) leaves its
\* outcome unknown and stops the batch. Only a write that never left the
\* client (a refused connect) is "rejected".
CONSTANTS Rows, Workers, MaxWaits,
          ResendUnknown, ResendWrite429, ResendRefused, KeepGoingOnUnknown, KeepGoingOnLimit,
          IgnoreStop, WakeIgnoresStop, SkipSends, HideRefused, UnboundedWaits,
          SendBeforeCheck, DropInFlight, SplitTake, LostIsRejected, ReplyIsRejected, AcceptMissingId,
          KeepGoingOnOutput, WaitForReader, GivenUp

R == 1..Rows
VARIABLES mode, valid, kind, next, stopped, signals, out, phase, row, waits, sends, applied, maybe, outcome,
          halted, badResend, lateStart, wrong
vars == <<mode, valid, kind, next, stopped, signals, out, phase, row, waits, sends, applied, maybe, outcome,
          halted, badResend, lateStart, wrong>>

Init ==
    /\ mode \in {"stop", "continue"} /\ valid \in BOOLEAN /\ kind \in [R -> {"read", "write"}]
    /\ next = 1 /\ stopped = FALSE /\ signals = 0 /\ out = "read"
    /\ phase = [w \in Workers |-> IF valid \/ SendBeforeCheck THEN "idle" ELSE "done"]
    /\ row = [w \in Workers |-> 0] /\ waits = [w \in Workers |-> 0]
    /\ sends = [r \in R |-> 0] /\ applied = [r \in R |-> 0] /\ maybe = [r \in R |-> FALSE]
    /\ outcome = [r \in R |-> "none"]
    /\ halted = FALSE /\ badResend = FALSE /\ lateStart = FALSE /\ wrong = FALSE

Report(r, what) ==
    /\ outcome' = [outcome EXCEPT ![r] = what]
    /\ wrong' = (wrong \/ outcome[r] # "none")

Take(w) ==
    /\ phase[w] = "idle" /\ next <= Rows
    /\ next' = IF SplitTake THEN next ELSE next + 1
    /\ row' = [row EXCEPT ![w] = next] /\ waits' = [waits EXCEPT ![w] = 0]
    /\ IF stopped /\ ~IgnoreStop
       THEN /\ Report(next, "skipped") /\ phase' = [phase EXCEPT ![w] = "writing"]
            /\ sends' = IF SkipSends THEN [sends EXCEPT ![next] = @ + 1] ELSE sends
            /\ UNCHANGED lateStart
       ELSE /\ phase' = [phase EXCEPT ![w] = IF SplitTake THEN "taking" ELSE "flight"]
            /\ sends' = IF SplitTake THEN sends ELSE [sends EXCEPT ![next] = @ + 1]
            /\ lateStart' = (lateStart \/ halted)
            /\ UNCHANGED <<outcome, wrong>>
    /\ UNCHANGED <<mode, valid, kind, stopped, signals, out, applied, maybe, halted, badResend>>

Advance(w) ==
    /\ SplitTake /\ phase[w] = "taking"
    /\ next' = row[w] + 1 /\ phase' = [phase EXCEPT ![w] = "flight"]
    /\ sends' = [sends EXCEPT ![row[w]] = @ + 1]
    /\ UNCHANGED <<mode, valid, kind, stopped, signals, out, row, waits, applied, maybe, outcome, halted, badResend, lateStart, wrong>>

\* Answers: ok; notSent (a refused connect); refused (another 4xx); rate (a 429
\* within the wait cap, whatever its message); busy (a 429 that asks for longer
\* than the cap); lost (no answer); postMissingId (a create without an ID).
Answer(w, answer, hit) ==
    LET r == row[w]
        isWrite == kind[r] = "write"
        uncertain == isWrite /\ answer \notin {"ok", "notSent"}
        commits == isWrite /\ (answer = "ok" \/ (uncertain /\ hit))
        retryable == answer = "rate" /\ (~isWrite \/ ResendWrite429)
        rateStop == ~isWrite /\ answer \in {"rate", "busy"}
        wait == retryable /\ ~stopped /\ (UnboundedWaits \/ waits[w] < MaxWaits)
        resend == wait \/ (ResendUnknown /\ isWrite /\ answer = "lost") \/ (ResendRefused /\ answer = "refused")
        final == CASE answer = "ok" \/ (AcceptMissingId /\ answer = "postMissingId") -> "ok"
                   [] ~isWrite -> "failed"
                   [] answer = "notSent" -> "rejected"
                   [] (answer = "lost" /\ LostIsRejected) \/ (answer \in {"refused", "rate", "busy"} /\ ReplyIsRejected)
                      -> "rejected"
                   [] OTHER -> "unknown"
        stops == \/ (final = "unknown" /\ ~KeepGoingOnUnknown)
                 \/ (rateStop /\ ~KeepGoingOnLimit)
                 \/ (mode = "stop" /\ final # "ok")
    IN
    /\ phase[w] = "flight" /\ (hit => uncertain) /\ (answer = "postMissingId" => isWrite /\ hit)
    /\ applied' = IF commits THEN [applied EXCEPT ![r] = @ + 1] ELSE applied
    /\ maybe' = [maybe EXCEPT ![r] = @ \/ uncertain]
    /\ IF resend
       THEN /\ phase' = [phase EXCEPT ![w] = "waiting"] /\ waits' = [waits EXCEPT ![w] = @ + 1]
            /\ badResend' = (badResend \/ stopped \/ waits[w] >= MaxWaits \/ answer # "rate" \/ isWrite)
            /\ UNCHANGED <<outcome, wrong, stopped, halted>>
       ELSE /\ phase' = [phase EXCEPT ![w] = "writing"]
            /\ IF HideRefused /\ final = "rejected" THEN UNCHANGED <<outcome, wrong>> ELSE Report(r, final)
            /\ stopped' = (stopped \/ stops)
            /\ halted' = (halted \/ final = "unknown" \/ rateStop \/ (mode = "stop" /\ final # "ok"))
            /\ UNCHANGED <<waits, badResend>>
    /\ UNCHANGED <<mode, valid, kind, next, signals, out, row, sends, lateStart>>

Wake(w) ==
    LET r == row[w] IN
    /\ phase[w] = "waiting"
    /\ IF stopped /\ ~WakeIgnoresStop
       THEN /\ phase' = [phase EXCEPT ![w] = "writing"]
            /\ Report(r, IF kind[r] = "write" THEN "rejected" ELSE "failed")
            /\ UNCHANGED <<sends, lateStart>>
       ELSE /\ phase' = [phase EXCEPT ![w] = "flight"] /\ sends' = [sends EXCEPT ![r] = @ + 1]
            /\ lateStart' = (lateStart \/ halted)
            /\ UNCHANGED <<outcome, wrong>>
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, out, row, waits, applied, maybe, halted, badResend>>

Interrupt ==
    /\ signals < 2 /\ signals' = signals + 1 /\ stopped' = TRUE /\ halted' = TRUE
    /\ IF DropInFlight
       THEN phase' = [w \in Workers |-> IF phase[w] \in {"flight", "waiting"} THEN "idle" ELSE phase[w]]
       ELSE UNCHANGED phase
    /\ UNCHANGED <<mode, valid, kind, next, out, row, waits, sends, applied, maybe, outcome, badResend, lateStart, wrong>>

GiveUp(w) ==
    LET r == row[w]
        isWrite == kind[r] = "write"
    IN
    /\ signals = 2 /\ phase[w] = "flight" /\ phase' = [phase EXCEPT ![w] = "writing"]
    /\ \E hit \in BOOLEAN : applied' = IF isWrite /\ hit THEN [applied EXCEPT ![r] = @ + 1] ELSE applied
    /\ maybe' = [maybe EXCEPT ![r] = @ \/ isWrite]
    /\ Report(r, IF isWrite THEN GivenUp ELSE "failed")
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, out, row, waits, sends, halted, badResend, lateStart>>

LoseOutput ==
    /\ out = "read" /\ out' \in {"broken", "unread"}
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, phase, row, waits, sends, applied, maybe, outcome, halted, badResend, lateStart, wrong>>

Write(w) ==
    /\ phase[w] = "writing" /\ (out = "unread" => signals = 2 /\ ~WaitForReader)
    /\ phase' = [phase EXCEPT ![w] = "idle"]
    /\ stopped' = (stopped \/ (out # "read" /\ ~KeepGoingOnOutput))
    /\ halted' = (halted \/ out # "read")
    /\ UNCHANGED <<mode, valid, kind, next, signals, out, row, waits, sends, applied, maybe, outcome, badResend, lateStart, wrong>>

Finish(w) ==
    /\ phase[w] = "idle" /\ next > Rows /\ phase' = [phase EXCEPT ![w] = "done"]
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, out, row, waits, sends, applied, maybe, outcome, halted, badResend, lateStart, wrong>>

Ended == \A w \in Workers : phase[w] = "done"

Step(w) == Take(w) \/ Advance(w) \/ Wake(w) \/ GiveUp(w) \/ Write(w) \/ Finish(w)

Next ==
    \/ \E w \in Workers : Step(w)
    \/ \E w \in Workers, a \in {"ok", "notSent", "refused", "rate", "busy", "lost", "postMissingId"},
          hit \in BOOLEAN : Answer(w, a, hit)
    \/ Interrupt \/ LoseOutput
    \/ (Ended /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

InvalidBatchSendsNothing == ~valid => \A r \in R : sends[r] = 0
AppliedAtMostOnce == \A r \in R : applied[r] <= 1
ReadsResentOnlyAfter429 == ~badResend /\ \A r \in R : sends[r] <= 1 + MaxWaits
WriteSentOnce == \A r \in R : kind[r] = "write" => sends[r] <= 1
StopIsFinal == ~lateStart
UnknownStopsBatch == (\E r \in R : outcome[r] = "unknown") => stopped
SkippedWasNotSent == \A r \in R : outcome[r] = "skipped" => sends[r] = 0
OutcomeIsTruthful == \A r \in R : kind[r] = "write" =>
    /\ outcome[r] = "ok" => applied[r] = 1
    /\ outcome[r] = "rejected" => applied[r] = 0 /\ ~maybe[r]
    /\ maybe[r] => outcome[r] = "unknown"
QuitEnds == signals = 2 /\ ~Ended => \E w \in Workers : ENABLED Step(w)
EveryRowReportedOnce == ~wrong /\ ((valid /\ Ended) => \A r \in R : outcome[r] # "none")
=============================================================================
