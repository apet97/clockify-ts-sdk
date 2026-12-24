------------------------------ MODULE BatchRun ------------------------------
EXTENDS Naturals, FiniteSets

\* AM-4: only a read waits out a 429 and is sent again. A write is sent once,
\* except after Clockify's own rate-limit refusal ("own429"), which Clockify
\* answers before applying it: the SDK's resendRefusedWrite sends it again, at
\* most MaxRefusals times, its pause ended by the stop signal; refused every
\* time, it is "rejected" and stops the batch. Any other answer to a write
\* except a 2xx (a 429 with another body, another 4xx, a lost answer, a create
\* without an ID) leaves its outcome unknown and stops the batch. Only a write
\* that never left the client (a refused connect) or that Clockify refused
\* is "rejected".
\* When that refusal names a limit for each hour ("hourly"), a pause of seconds
\* does not help: the write is not sent again, is "rejected" and stops the batch.
\* A "current" row is a write that does not name the record that it changes,
\* such as the stop of the running timer. After a pause that can be another
\* record, so Clockify's own refusal ends the row: it is sent once. That one
\* refusal does not show that the limit outlasts the waits, so it stops only a
\* batch that stops after any failed row.
\* A "line" row is a "current" row that deletes a line of one invoice by its
\* number, and each such delete renumbers the lines after it. So it is "queued"
\* until each earlier "line" row has an outcome, and it is "rejected" without a
\* send when one of them was not applied or is "unknown".
CONSTANTS Rows, Workers, MaxWaits, MaxRefusals,
          ResendUnknown, ResendWrite429, ResendRefused, ResendCurrent, ResendHourly, KeepGoingOnUnknown, KeepGoingOnLimit,
          LineOvertakes, LineAfterLost,
          IgnoreStop, WakeIgnoresStop, SkipSends, HideRefused, UnboundedWaits,
          SendBeforeCheck, DropInFlight, SplitTake, LostIsRejected, ReplyIsRejected, AcceptMissingId,
          KeepGoingOnOutput, WaitForReader, GivenUp

R == 1..Rows
VARIABLES mode, valid, kind, next, stopped, signals, out, phase, row, waits, sends, applied, maybe, outcome,
          halted, badResend, lateStart, wrong, refused
vars == <<mode, valid, kind, next, stopped, signals, out, phase, row, waits, sends, applied, maybe, outcome,
          halted, badResend, lateStart, wrong, refused>>

Init ==
    /\ mode \in {"stop", "continue"} /\ valid \in BOOLEAN /\ kind \in [R -> {"read", "write", "current", "line"}]
    /\ next = 1 /\ stopped = FALSE /\ signals = 0 /\ out = "read"
    /\ phase = [w \in Workers |-> IF valid \/ SendBeforeCheck THEN "idle" ELSE "done"]
    /\ row = [w \in Workers |-> 0] /\ waits = [w \in Workers |-> 0]
    /\ sends = [r \in R |-> 0] /\ applied = [r \in R |-> 0] /\ maybe = [r \in R |-> FALSE]
    /\ outcome = [r \in R |-> "none"] /\ refused = [r \in R |-> 0]
    /\ halted = FALSE /\ badResend = FALSE /\ lateStart = FALSE /\ wrong = FALSE

Report(r, what) ==
    /\ outcome' = [outcome EXCEPT ![r] = what]
    /\ wrong' = (wrong \/ outcome[r] # "none")

\* The stop check and the send are one step.
Start(w, r) ==
    IF stopped /\ ~IgnoreStop
    THEN /\ Report(r, "skipped") /\ phase' = [phase EXCEPT ![w] = "writing"]
         /\ sends' = IF SkipSends THEN [sends EXCEPT ![r] = @ + 1] ELSE sends
         /\ UNCHANGED lateStart
    ELSE /\ phase' = [phase EXCEPT ![w] = IF SplitTake THEN "taking" ELSE "flight"]
         /\ sends' = IF SplitTake THEN sends ELSE [sends EXCEPT ![r] = @ + 1]
         /\ lateStart' = (lateStart \/ halted)
         /\ UNCHANGED <<outcome, wrong>>

Take(w) ==
    /\ phase[w] = "idle" /\ next <= Rows
    /\ next' = IF SplitTake THEN next ELSE next + 1
    /\ row' = [row EXCEPT ![w] = next] /\ waits' = [waits EXCEPT ![w] = 0]
    /\ IF kind[next] = "line"
       THEN phase' = [phase EXCEPT ![w] = "queued"] /\ UNCHANGED <<sends, lateStart, outcome, wrong>>
       ELSE Start(w, next)
    /\ UNCHANGED <<mode, valid, kind, stopped, signals, out, applied, maybe, halted, badResend, refused>>

EarlierLines(r) == {e \in R : e < r /\ kind[e] = "line"}
Held(r) == \E v \in Workers : row[v] = r /\ phase[v] \in {"queued", "taking", "flight", "waiting"}

Dequeue(w) ==
    LET r == row[w] IN
    /\ phase[w] = "queued" /\ (LineOvertakes \/ \A e \in EarlierLines(r) : ~Held(e))
    /\ IF ~LineAfterLost /\ ~LineOvertakes /\ \E e \in EarlierLines(r) : outcome[e] \notin {"ok", "skipped"}
       THEN Report(r, "rejected") /\ phase' = [phase EXCEPT ![w] = "writing"] /\ UNCHANGED <<sends, lateStart>>
       ELSE Start(w, r)
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, out, row, waits, applied, maybe, halted, badResend, refused>>

Advance(w) ==
    /\ SplitTake /\ phase[w] = "taking"
    /\ next' = row[w] + 1 /\ phase' = [phase EXCEPT ![w] = "flight"]
    /\ sends' = [sends EXCEPT ![row[w]] = @ + 1]
    /\ UNCHANGED <<mode, valid, kind, stopped, signals, out, row, waits, applied, maybe, outcome, halted, badResend, lateStart, wrong, refused>>

\* Answers: ok; notSent (a refused connect); refused (another 4xx); rate (a 429
\* within the wait cap, for a write one with another body than Clockify's own);
\* busy (a 429 that asks for longer than the cap); own429 (Clockify's own
\* refusal of a write, never applied); hourly (the same refusal for an hourly
\* limit); lost (no answer); postMissingId (a create without an ID).
Answer(w, answer, hit) ==
    LET r == row[w]
        isWrite == kind[r] # "read"
        own == answer \in {"own429", "hourly"}
        uncertain == isWrite /\ ~own /\ answer \notin {"ok", "notSent"}
        commits == isWrite /\ (answer = "ok" \/ (uncertain /\ hit))
        retryable == answer = "rate" /\ (~isWrite \/ ResendWrite429)
        rateStop == (~isWrite /\ answer \in {"rate", "busy"}) \/ (kind[r] = "write" /\ own)
        wait == retryable /\ ~stopped /\ (UnboundedWaits \/ waits[w] < MaxWaits)
        refusal == (answer = "own429" \/ (ResendHourly /\ answer = "hourly")) /\ (kind[r] = "write" \/ ResendCurrent) /\ ~stopped /\ waits[w] < MaxRefusals
        resend == wait \/ refusal \/ (ResendUnknown /\ isWrite /\ answer = "lost") \/ (ResendRefused /\ answer = "refused")
        final == CASE answer = "ok" \/ (AcceptMissingId /\ answer = "postMissingId") -> "ok"
                   [] ~isWrite -> "failed"
                   [] own \/ answer = "notSent" -> "rejected"
                   [] (answer = "lost" /\ LostIsRejected) \/ (answer \in {"refused", "rate", "busy"} /\ ReplyIsRejected)
                      -> "rejected"
                   [] OTHER -> "unknown"
        stops == \/ (final = "unknown" /\ ~KeepGoingOnUnknown)
                 \/ (rateStop /\ ~KeepGoingOnLimit)
                 \/ (mode = "stop" /\ final # "ok")
    IN
    /\ phase[w] = "flight" /\ (hit => uncertain) /\ (answer = "postMissingId" => isWrite /\ hit)
    /\ (own => isWrite)
    /\ applied' = IF commits THEN [applied EXCEPT ![r] = @ + 1] ELSE applied
    /\ maybe' = [maybe EXCEPT ![r] = @ \/ uncertain]
    /\ IF resend
       THEN /\ phase' = [phase EXCEPT ![w] = "waiting"] /\ waits' = [waits EXCEPT ![w] = @ + 1]
            /\ badResend' = (badResend \/ stopped \/ IF refusal
                                                    THEN waits[w] >= MaxRefusals \/ answer = "hourly"
                                                    ELSE waits[w] >= MaxWaits \/ answer # "rate" \/ isWrite)
            /\ refused' = IF refusal THEN [refused EXCEPT ![r] = @ + 1] ELSE refused
            /\ UNCHANGED <<outcome, wrong, stopped, halted>>
       ELSE /\ phase' = [phase EXCEPT ![w] = "writing"]
            /\ IF HideRefused /\ final = "rejected" THEN UNCHANGED <<outcome, wrong, refused>> ELSE Report(r, final)
            /\ stopped' = (stopped \/ stops)
            /\ halted' = (halted \/ final = "unknown" \/ rateStop \/ (mode = "stop" /\ final # "ok"))
            /\ UNCHANGED <<waits, badResend, refused>>
    /\ UNCHANGED <<mode, valid, kind, next, signals, out, row, sends, lateStart>>

Wake(w) ==
    LET r == row[w] IN
    /\ phase[w] = "waiting"
    /\ IF stopped /\ ~WakeIgnoresStop
       THEN /\ phase' = [phase EXCEPT ![w] = "writing"]
            /\ Report(r, IF kind[r] = "read" THEN "failed" ELSE "rejected")
            /\ UNCHANGED <<sends, lateStart, refused>>
       ELSE /\ phase' = [phase EXCEPT ![w] = "flight"] /\ sends' = [sends EXCEPT ![r] = @ + 1]
            /\ lateStart' = (lateStart \/ halted)
            /\ UNCHANGED <<outcome, wrong, refused>>
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, out, row, waits, applied, maybe, halted, badResend, refused>>

Interrupt ==
    /\ signals < 2 /\ signals' = signals + 1 /\ stopped' = TRUE /\ halted' = TRUE
    /\ IF DropInFlight
       THEN phase' = [w \in Workers |-> IF phase[w] \in {"flight", "waiting"} THEN "idle" ELSE phase[w]]
       ELSE UNCHANGED phase
    /\ UNCHANGED <<mode, valid, kind, next, out, row, waits, sends, applied, maybe, outcome, badResend, lateStart, wrong, refused>>

GiveUp(w) ==
    LET r == row[w]
        isWrite == kind[r] # "read"
    IN
    /\ signals = 2 /\ phase[w] = "flight" /\ phase' = [phase EXCEPT ![w] = "writing"]
    /\ \E hit \in BOOLEAN : applied' = IF isWrite /\ hit THEN [applied EXCEPT ![r] = @ + 1] ELSE applied
    /\ maybe' = [maybe EXCEPT ![r] = @ \/ isWrite]
    /\ Report(r, IF isWrite THEN GivenUp ELSE "failed")
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, out, row, waits, sends, halted, badResend, lateStart, refused>>

LoseOutput ==
    /\ out = "read" /\ out' \in {"broken", "unread"}
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, phase, row, waits, sends, applied, maybe, outcome, halted, badResend, lateStart, wrong, refused>>

Write(w) ==
    /\ phase[w] = "writing" /\ (out = "unread" => signals = 2 /\ ~WaitForReader)
    /\ phase' = [phase EXCEPT ![w] = "idle"]
    /\ stopped' = (stopped \/ (out # "read" /\ ~KeepGoingOnOutput))
    /\ halted' = (halted \/ out # "read")
    /\ UNCHANGED <<mode, valid, kind, next, signals, out, row, waits, sends, applied, maybe, outcome, badResend, lateStart, wrong, refused>>

Finish(w) ==
    /\ phase[w] = "idle" /\ next > Rows /\ phase' = [phase EXCEPT ![w] = "done"]
    /\ UNCHANGED <<mode, valid, kind, next, stopped, signals, out, row, waits, sends, applied, maybe, outcome, halted, badResend, lateStart, wrong, refused>>

Ended == \A w \in Workers : phase[w] = "done"

Step(w) == Take(w) \/ Dequeue(w) \/ Advance(w) \/ Wake(w) \/ GiveUp(w) \/ Write(w) \/ Finish(w)

Next ==
    \/ \E w \in Workers : Step(w)
    \/ \E w \in Workers, a \in {"ok", "notSent", "refused", "rate", "busy", "own429", "hourly", "lost", "postMissingId"},
          hit \in BOOLEAN : Answer(w, a, hit)
    \/ Interrupt \/ LoseOutput
    \/ (Ended /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

InvalidBatchSendsNothing == ~valid => \A r \in R : sends[r] = 0
AppliedAtMostOnce == \A r \in R : applied[r] <= 1
ReadsResentOnlyAfter429 == ~badResend /\ \A r \in R : sends[r] <= 1 + (IF kind[r] = "read" THEN MaxWaits ELSE MaxRefusals)
\* A write is sent again only after Clockify's own refusal of each earlier send.
WriteSentOnce == \A r \in R : kind[r] # "read" => sends[r] <= 1 + refused[r] /\ refused[r] <= MaxRefusals
CurrentSentOnce == \A r \in R : kind[r] \in {"current", "line"} => sends[r] <= 1
\* The number of a line is right only after each earlier delete was applied.
LinesInOrder == \A r \in R : kind[r] = "line" /\ sends[r] > 0 => \A e \in EarlierLines(r) : outcome[e] = "ok"
StopIsFinal == ~lateStart
UnknownStopsBatch == (\E r \in R : outcome[r] = "unknown") => stopped
SkippedWasNotSent == \A r \in R : outcome[r] = "skipped" => sends[r] = 0
OutcomeIsTruthful == \A r \in R : kind[r] # "read" =>
    /\ outcome[r] = "ok" => applied[r] = 1
    /\ outcome[r] = "rejected" => applied[r] = 0 /\ ~maybe[r]
    /\ maybe[r] => outcome[r] = "unknown"
QuitEnds == signals = 2 /\ ~Ended => \E w \in Workers : ENABLED Step(w)
EveryRowReportedOnce == ~wrong /\ ((valid /\ Ended) => \A r \in R : outcome[r] # "none")
=============================================================================
