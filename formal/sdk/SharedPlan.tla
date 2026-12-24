----------------------------- MODULE SharedPlan -----------------------------
\* One change of a plan, applied by two workers that share a journal
\* (wrapper/internal/plan-engine.ts dispatch, settleOutcome;
\* wrapper/internal/plan-journal.ts). AmbiguousWrite has the same loop for one
\* worker, with the visibility lag and the values that a read cannot show. Here
\* a read shows an applied write at once.
\*
\* A worker reserves the change ("pending"), sends it once and writes how it
\* ended. A lost answer is "reconcile". The worker then reads Clockify: found,
\* it commits an update and offers the record of a create as a candidate. Not
\* found, it marks the change "failed" and reserves it once more. Between these
\* two writes another worker can take the reservation and send. That worker may
\* still write how its send ended, so no other worker may write over its record.
\* With Recover (recoverPending) a pending record is read back once its owner can
\* no longer send: the source waits out the write deadline and the lag wait
\* (abandoned), the model waits until the owner has crashed.
\*
\* A write to the journal succeeds only on the revision that the worker saw
\* (compareAndSet). The loser takes an equal settlement of the winner, or ends
\* with a conflict.
EXTENDS Naturals

CONSTANTS
    Workers,
    \* Broken variant. FALSE describes the current code.
    PendingCheckedOnce  \* a pending record is looked for before the first round only

Kinds == {"update", "create"}
Live == {"send", "answer", "lost"}

VARIABLES
    kind, recover,
    journal,                     \* [state, rev, owner, candidate]
    applied,                     \* how often Clockify applied the change
    pc, held, resent, found,     \* each worker: step, the record it saw, its round, what it read
    outcome,
    preempted                    \* a record of a live owner was written over
vars == <<kind, recover, journal, applied, pc, held, resent, found, outcome, preempted>>

None == [state |-> "none", rev |-> 0, owner |-> "nobody", candidate |-> FALSE]

Init ==
    /\ kind \in Kinds /\ recover \in BOOLEAN
    /\ journal = None /\ applied = 0 /\ preempted = FALSE
    /\ pc = [w \in Workers |-> "reserve"]
    /\ held = [w \in Workers |-> None]
    /\ resent = [w \in Workers |-> FALSE]
    /\ found = [w \in Workers |-> FALSE]
    /\ outcome = [w \in Workers |-> "running"]

Go(w, step) == pc' = [pc EXCEPT ![w] = step]
End(w, how) == Go(w, "done") /\ outcome' = [outcome EXCEPT ![w] = how]

\* The record that w writes over the one that it saw.
Successor(w, state, candidate) ==
    [state |-> state, rev |-> held[w].rev + 1, owner |-> w, candidate |-> candidate]
Overwrites(w) ==
    journal.state = "pending" /\ journal.owner # w /\ pc[journal.owner] \in Live
Write(w, state, candidate) ==
    /\ journal.rev = held[w].rev
    /\ journal' = Successor(w, state, candidate)
    /\ held' = [held EXCEPT ![w] = journal']
    /\ preempted' = (preempted \/ Overwrites(w))

Reserve(w) ==
    /\ pc[w] = "reserve"
    /\ IF journal.state \in {"none", "failed"}
       THEN /\ journal' = [state |-> "pending", rev |-> journal.rev + 1, owner |-> w, candidate |-> FALSE]
            /\ Go(w, "send") /\ UNCHANGED outcome
       ELSE /\ UNCHANGED journal
            /\ IF journal.state = "committed" THEN End(w, "skipped") ELSE Go(w, "round") /\ UNCHANGED outcome
    /\ held' = [held EXCEPT ![w] = journal']
    /\ UNCHANGED <<kind, recover, applied, resent, found, preempted>>

\* The request reaches Clockify and is applied, or it is lost before that.
Send(w) ==
    /\ pc[w] = "send"
    /\ \/ applied' = applied + 1 /\ Go(w, "answer")
       \/ UNCHANGED applied /\ Go(w, "lost")
    /\ UNCHANGED <<kind, recover, journal, held, resent, found, outcome, preempted>>

LoseAnswer(w) ==
    /\ pc[w] = "answer" /\ Go(w, "lost")
    /\ UNCHANGED <<kind, recover, journal, applied, held, resent, found, outcome, preempted>>

Conflict(w) ==
    /\ journal.rev # held[w].rev
    /\ End(w, "conflict") /\ UNCHANGED <<journal, held, preempted>>

\* The owner writes how its send ended.
Finalize(w) ==
    /\ pc[w] \in {"answer", "lost"}
    /\ \/ pc[w] = "answer" /\ Write(w, "committed", FALSE) /\ End(w, "applied")
       \/ pc[w] = "lost" /\ Write(w, "reconcile", FALSE) /\ Go(w, "round") /\ UNCHANGED outcome
       \/ Conflict(w)
    /\ UNCHANGED <<kind, recover, applied, resent, found>>

Crash(w) ==
    /\ pc[w] \in Live /\ End(w, "crashed")
    /\ UNCHANGED <<kind, recover, journal, applied, held, resent, found, preempted>>

\* The head of the loop in settleOutcome. A record with a live owner, or with a
\* candidate, ends the call and stays as it is.
Abandoned(w) == recover /\ pc[held[w].owner] \notin Live
Round(w) ==
    /\ pc[w] = "round"
    /\ IF \/ /\ held[w].state = "pending" /\ ~Abandoned(w)
             /\ ~(PendingCheckedOnce /\ resent[w])
          \/ held[w].candidate
       THEN End(w, "reconcile")
       ELSE Go(w, "read") /\ UNCHANGED outcome
    /\ UNCHANGED <<kind, recover, journal, applied, held, resent, found, preempted>>

ReadBack(w) ==
    /\ pc[w] = "read" /\ Go(w, "settle")
    /\ found' = [found EXCEPT ![w] = applied > 0]
    /\ UNCHANGED <<kind, recover, journal, applied, held, resent, outcome, preempted>>

\* settleShared: the loser of an equal settlement takes the record of the winner.
SameSettlement(state, candidate) == journal.state = state /\ journal.candidate = candidate

Settle(w) ==
    /\ pc[w] = "settle"
    /\ IF found[w]
       THEN LET state == IF kind = "create" THEN "reconcile" ELSE "committed"
                how == IF kind = "create" THEN "reconcile" ELSE "applied"
            IN  /\ UNCHANGED resent
                /\ \/ Write(w, state, kind = "create") /\ End(w, how)
                   \/ /\ journal.rev # held[w].rev /\ SameSettlement(state, kind = "create")
                      /\ End(w, how) /\ UNCHANGED <<journal, held, preempted>>
                   \/ ~SameSettlement(state, kind = "create") /\ Conflict(w)
       ELSE IF resent[w] /\ kind = "create"
       THEN End(w, "reconcile") /\ UNCHANGED <<journal, held, resent, preempted>>
       ELSE \/ /\ Write(w, "failed", FALSE)
               /\ IF resent[w] THEN End(w, "failed") /\ UNCHANGED resent
                  ELSE Go(w, "reserve") /\ resent' = [resent EXCEPT ![w] = TRUE] /\ UNCHANGED outcome
            \/ Conflict(w) /\ UNCHANGED resent
    /\ UNCHANGED <<kind, recover, applied, found>>

Done == (\A w \in Workers : pc[w] = "done") /\ UNCHANGED vars

Next ==
    \/ \E w \in Workers :
         Reserve(w) \/ Send(w) \/ LoseAnswer(w) \/ Finalize(w) \/ Crash(w) \/ Round(w) \/ ReadBack(w) \/ Settle(w)
    \/ Done

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ journal.state \in {"none", "pending", "reconcile", "committed", "failed"}
    /\ applied \in Nat
    /\ \A w \in Workers :
         /\ pc[w] \in {"reserve", "round", "read", "settle", "done"} \cup Live
         /\ outcome[w] \in {"running", "skipped", "applied", "failed", "reconcile", "conflict", "crashed"}

\* No worker writes over the pending record of an owner that can still finish.
LiveOwnerKept == ~preempted
\* A change that the journal calls failed is not applied, so a later apply may send it.
FailedIsTruthful == journal.state = "failed" => applied = 0
\* A worker reports as applied only what Clockify applied.
ReportsAreTruthful ==
    \A w \in Workers : outcome[w] = "applied" => applied = 1
\* Two workers together apply the change at most once.
AppliedOnce == applied <= 1
=============================================================================
