---------------------------- MODULE BoundedStream ----------------------------
EXTENDS Naturals, FiniteSets

\* mapBoundedStream in wrapper/bulk.ts. One generator loop pulls items from the
\* input, starts fn for each, buffers settled outcomes and yields them to one
\* consumer. Items, pulls, settlements, the caller's abort and the consumer
\* interleave freely; the input may throw on any pull.
\*
\* Settle(i) is one step: fn's promise settles and the stream's handler records the
\* outcome and, for a rejection with stopOnError, sets stopped. In the code these are
\* two events, and a start could fall between them: fn's promise rejects, its handler
\* waits in the microtask queue, and the loop starts the next item first. The code
\* closes that gap. With stopOnError and items running, the loop waits one event-loop
\* turn (a zero-delay timer) after it pulls an item and before it checks halted() and
\* starts it, and the handler of a settled promise, a bounded chain of microtasks, runs
\* before any timer callback. So no start falls between a rejection and its handler,
\* every behaviour of the code is one of the model's, and an item pulled after a
\* rejection settled is skipped, as PullItem says. Without stopOnError a start between
\* the two changes nothing the model checks.

CONSTANTS Items, Concurrency,
          SkipPermit, CountRunningOnly, StartAfterAbort, StartAfterClose,
          LoseInFlight, ReturnWithoutWait

I == 1..Items

VARIABLES st, nextItem, pulling, consumer, stopOnError,
          aborted, inputFailed, stopped, closed, exhausted, fnAborted, late
vars == <<st, nextItem, pulling, consumer, stopOnError,
          aborted, inputFailed, stopped, closed, exhausted, fnAborted, late>>

\* st[i]: unread, skipped (pulled after a halt, never started), running, ready (settled, not yet yielded), yielded.
\* consumer: waiting (awaits next(), the loop runs), holding (has an outcome, the loop is suspended at yield),
\* leaving (called return(), the finally block runs), left (return() resolved), ended (the loop finished).
Running == {i \in I : st[i] = "running"}
Ready == {i \in I : st[i] = "ready"}
Halted == aborted \/ inputFailed \/ stopped \/ closed \/ exhausted
Blocked == (aborted /\ ~StartAfterAbort) \/ (closed /\ ~StartAfterClose) \/ inputFailed \/ stopped \/ exhausted
Listening == consumer \in {"waiting", "holding"}
AbortRunning == [i \in I |-> fnAborted[i] \/ st[i] = "running"]

Init ==
    /\ st = [i \in I |-> "unread"] /\ nextItem = 1 /\ pulling = FALSE
    /\ consumer = "waiting" /\ stopOnError \in BOOLEAN
    /\ aborted = FALSE /\ inputFailed = FALSE /\ stopped = FALSE /\ closed = FALSE /\ exhausted = FALSE
    /\ fnAborted = [i \in I |-> FALSE] /\ late = FALSE

Pull ==
    /\ consumer = "waiting" /\ ~pulling /\ ~Halted
    /\ \/ SkipPermit
       \/ CountRunningOnly /\ Cardinality(Running) < Concurrency
       \/ Cardinality(Running) + Cardinality(Ready) < Concurrency
    /\ pulling' = TRUE
    /\ UNCHANGED <<st, nextItem, consumer, stopOnError, aborted, inputFailed, stopped, closed, exhausted, fnAborted, late>>

PullItem ==
    /\ pulling /\ nextItem <= Items
    /\ pulling' = FALSE /\ nextItem' = nextItem + 1
    /\ IF Blocked
       THEN st' = [st EXCEPT ![nextItem] = "skipped"] /\ UNCHANGED late
       ELSE st' = [st EXCEPT ![nextItem] = "running"] /\ late' = (late \/ Halted)
    /\ UNCHANGED <<consumer, stopOnError, aborted, inputFailed, stopped, closed, exhausted, fnAborted>>

PullEnd ==
    /\ pulling /\ nextItem > Items
    /\ pulling' = FALSE /\ exhausted' = TRUE
    /\ UNCHANGED <<st, nextItem, consumer, stopOnError, aborted, inputFailed, stopped, closed, fnAborted, late>>

PullError ==
    /\ pulling
    /\ pulling' = FALSE /\ exhausted' = TRUE /\ inputFailed' = TRUE
    /\ UNCHANGED <<st, nextItem, consumer, stopOnError, aborted, stopped, closed, fnAborted, late>>

Settle(i) ==
    /\ st[i] = "running"
    /\ st' = [st EXCEPT ![i] = "ready"]
    /\ \E ok \in BOOLEAN : stopped' = (stopped \/ (stopOnError /\ ~ok))
    /\ UNCHANGED <<nextItem, pulling, consumer, stopOnError, aborted, inputFailed, closed, exhausted, fnAborted, late>>

Yield ==
    /\ consumer = "waiting"
    /\ \E i \in Ready : st' = [st EXCEPT ![i] = "yielded"]
    /\ consumer' = "holding"
    /\ UNCHANGED <<nextItem, pulling, stopOnError, aborted, inputFailed, stopped, closed, exhausted, fnAborted, late>>

End ==
    /\ consumer = "waiting" /\ Halted /\ Ready = {}
    /\ Running = {} \/ LoseInFlight
    /\ consumer' = "ended"
    /\ UNCHANGED <<st, nextItem, pulling, stopOnError, aborted, inputFailed, stopped, closed, exhausted, fnAborted, late>>

ConsumerNext ==
    /\ consumer = "holding" /\ consumer' = "waiting"
    /\ UNCHANGED <<st, nextItem, pulling, stopOnError, aborted, inputFailed, stopped, closed, exhausted, fnAborted, late>>

ConsumerLeave ==
    /\ consumer = "holding" /\ consumer' = "leaving"
    /\ closed' = TRUE /\ fnAborted' = AbortRunning
    /\ UNCHANGED <<st, nextItem, pulling, stopOnError, aborted, inputFailed, stopped, exhausted, late>>

ReturnDone ==
    /\ consumer = "leaving" /\ (Running = {} \/ ReturnWithoutWait)
    /\ consumer' = "left"
    /\ UNCHANGED <<st, nextItem, pulling, stopOnError, aborted, inputFailed, stopped, closed, exhausted, fnAborted, late>>

Abort ==
    /\ ~aborted /\ aborted' = TRUE
    /\ fnAborted' = IF Listening THEN AbortRunning ELSE fnAborted
    /\ UNCHANGED <<st, nextItem, pulling, consumer, stopOnError, inputFailed, stopped, closed, exhausted, late>>

Finished == consumer \in {"ended", "left"}

Next ==
    \/ Pull \/ PullItem \/ PullEnd \/ PullError
    \/ \E i \in I : Settle(i)
    \/ Yield \/ End \/ ConsumerNext \/ ConsumerLeave \/ ReturnDone \/ Abort
    \/ (Finished /\ UNCHANGED vars)

\* Abort is the caller's choice and gets no fairness. The input answers every
\* pull, every fn settles, and the consumer reads or leaves.
Fairness ==
    /\ WF_vars(Pull) /\ WF_vars(Yield) /\ WF_vars(End) /\ WF_vars(ReturnDone)
    /\ WF_vars(PullItem \/ PullEnd \/ PullError)
    /\ \A i \in I : WF_vars(Settle(i))
    /\ WF_vars(ConsumerNext \/ ConsumerLeave)
Spec == Init /\ [][Next]_vars /\ Fairness

Permits == Cardinality(Running) <= Concurrency
Backpressure == Cardinality(Running) + Cardinality(Ready) <= Concurrency
NoLateStart == ~late
EveryStartedYielded == consumer = "ended" => \A i \in I : st[i] \in {"unread", "skipped", "yielded"}
ReturnWaits == consumer = "left" => Running = {}
InFlightSeesAbort == (aborted \/ closed) => \A i \in Running : fnAborted[i]

Terminates == <>Finished
EveryCallSettles == <>[](Running = {})
=============================================================================
