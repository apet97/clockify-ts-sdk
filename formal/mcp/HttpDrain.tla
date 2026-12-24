------------------------------- MODULE HttpDrain -------------------------------
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Reqs,
    ConnectionChurn,
    REVERT_F4,
    REVERT_F5,
    MUT_NoEntryGate,
    MUT_NoEntryCheck,
    MUT_NoPreProbeCheck,
    MUT_PoolEndFirst,
    MUT_NoHandlerWait,
    MUT_LocalDeadlineFirst,
    MUT_NoLastCut,
    MUT_NoBodyCut

VARIABLES
    lifecycle,
    listening,
    spc,
    deadline,
    pool,
    rpc,
    sock,
    drained,
    arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted

vars == <<lifecycle, listening, spc, deadline, pool, rpc, sock, drained,
          arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Admitted == {"body", "db1", "work", "db2", "respond"}
Live(r) == rpc[r] \in {"gate", "probe"} \cup Admitted
Exited == spc = "exited"

Init ==
    /\ lifecycle = "ready" /\ listening = TRUE
    /\ spc = "running" /\ deadline = FALSE /\ pool = "open"
    /\ rpc = [r \in Reqs |-> "absent"]
    /\ sock = [r \in Reqs |-> "none"]
    /\ drained = FALSE
    /\ arrivedAfterDrain = [r \in Reqs |-> FALSE]
    /\ admittedAfterDrain = FALSE
    /\ cut = FALSE
    /\ poolClosedUnderAdmitted = FALSE

R(r, l) == rpc' = [rpc EXCEPT ![r] = l]

Closing == spc \in {"closing", "closing_conns"}

\* "partial": nothing or half a header has arrived. "open": a request runs, or the rest of its refused body is awaited.
\* "kept": the socket is idle, and its client may keep it for as long as it likes.
Connected(r) == sock[r] \in {"partial", "open", "kept"}

\* What server.closeIdleConnections() reaches.
IdleClosed == [r \in Reqs |-> IF sock[r] = "kept" THEN "closed" ELSE sock[r]]
AllDestroyed == [r \in Reqs |-> IF Connected(r) THEN "destroyed" ELSE sock[r]]
CutsAdmitted == \E r \in Reqs : rpc[r] \in Admitted /\ sock[r] = "open"

Connect(r) ==
    /\ listening /\ ~Exited /\ rpc[r] = "absent" /\ sock[r] = "none"
    /\ sock' = [sock EXCEPT ![r] = "partial"]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Arrive(r) ==
    /\ ~Exited /\ rpc[r] = "absent"
    /\ \/ sock[r] = "partial"
       \/ sock[r] = "none" /\ (listening \/ (Closing /\ (ConnectionChurn \/ \E o \in Reqs : Connected(o))))
    /\ sock' = [sock EXCEPT ![r] = "open"]
    /\ arrivedAfterDrain' = [arrivedAfterDrain EXCEPT ![r] = drained]
    /\ R(r, IF lifecycle = "ready" \/ MUT_NoEntryGate \/ MUT_NoEntryCheck THEN "gate" ELSE "rejected")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, drained,
                   admittedAfterDrain, cut, poolClosedUnderAdmitted>>

AuthDone(r) ==
    /\ ~Exited /\ rpc[r] = "gate"
    /\ R(r, IF lifecycle = "ready" \/ MUT_NoEntryGate \/ MUT_NoPreProbeCheck THEN "probe" ELSE "rejected")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

ProbeDone(r) ==
    /\ ~Exited /\ rpc[r] = "probe"
    /\ IF ~REVERT_F4 /\ ~MUT_NoEntryGate /\ lifecycle # "ready"
         THEN /\ R(r, "rejected") /\ UNCHANGED admittedAfterDrain
         ELSE /\ R(r, "body")
              /\ admittedAfterDrain' = (admittedAfterDrain \/ drained)
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, cut, poolClosedUnderAdmitted>>

BodyRead(r) ==
    /\ ~Exited /\ rpc[r] = "body"
    /\ R(r, "db1")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

DbStep(r, from, to) ==
    /\ ~Exited /\ rpc[r] = from
    /\ R(r, IF pool = "open" THEN to ELSE "failed")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Work(r) ==
    /\ ~Exited /\ rpc[r] = "work"
    /\ R(r, IF sock[r] \in {"destroyed", "peer_closed"} THEN "failed" ELSE "db2")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Respond(r) ==
    /\ ~Exited /\ rpc[r] = "respond"
    /\ R(r, "done")
    /\ sock' = [sock EXCEPT ![r] = IF @ = "open" THEN "kept" ELSE @]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

ClientDisconnect(r) ==
    /\ ConnectionChurn /\ ~Exited
    /\ Live(r) /\ sock[r] = "open"
    /\ sock' = [sock EXCEPT ![r] = "peer_closed"]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* The rest of a refused body arrives and the socket stays, or its time ends and the socket is destroyed.
Finish(r) ==
    /\ ~Exited /\ rpc[r] \in {"rejected", "failed"} /\ sock[r] = "open"
    /\ \E end \in {"kept", "closed"} : sock' = [sock EXCEPT ![r] = end]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

PoolEndingEffect ==
    /\ pool' = "ending"
    /\ poolClosedUnderAdmitted' = (poolClosedUnderAdmitted \/ (\E r \in Reqs : rpc[r] \in Admitted))

Sigterm ==
    /\ spc = "running"
    /\ lifecycle' = IF lifecycle = "closed" THEN "closed" ELSE "not_ready"
    /\ drained' = TRUE
    /\ listening' = FALSE
    /\ IF MUT_PoolEndFirst THEN PoolEndingEffect ELSE UNCHANGED <<pool, poolClosedUnderAdmitted>>
    /\ spc' = "closing"
    /\ sock' = IdleClosed
    /\ UNCHANGED <<deadline, rpc, arrivedAfterDrain, admittedAfterDrain, cut>>

\* The handler of a refused request ends before its socket: the rest of the body has a second to arrive.
HandlerRunning(r) == Live(r)

HandlersIdle ==
    /\ spc = "closing" /\ ~REVERT_F5
    /\ MUT_NoHandlerWait \/ \A r \in Reqs : ~HandlerRunning(r)
    /\ spc' = "closing_conns"
    /\ sock' = IdleClosed
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* LAST_BODIES_MS after SIGTERM. The request has changed nothing, so this is no cut of admitted work.
DropIncomplete ==
    /\ spc = "closing" /\ ~MUT_NoBodyCut
    /\ \E r \in Reqs :
         /\ rpc[r] = "body"
         /\ R(r, "failed")
         /\ sock' = [sock EXCEPT ![r] = IF @ = "open" THEN "destroyed" ELSE @]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

CloseResolved ==
    /\ spc = IF REVERT_F5 THEN "closing" ELSE "closing_conns"
    /\ \A r \in Reqs : ~Connected(r)
    /\ spc' = "service_close"
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* LAST_CONNECTIONS_MS after the last handler, whatever the clients do.
LastCut ==
    /\ spc = "closing_conns" /\ ~MUT_NoLastCut
    /\ \E r \in Reqs : Connected(r)
    /\ sock' = AllDestroyed
    /\ cut' = (cut \/ CutsAdmitted)
    /\ spc' = "service_close"
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, poolClosedUnderAdmitted>>

CloseFallback ==
    /\ \/ spc = "closing" /\ REVERT_F5
       \/ Closing /\ ~REVERT_F5 /\ MUT_LocalDeadlineFirst
    /\ \E r \in Reqs : Connected(r)
    /\ sock' = AllDestroyed
    /\ cut' = (cut \/ CutsAdmitted)
    /\ spc' = "service_close"
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, poolClosedUnderAdmitted>>

ServiceClose ==
    /\ spc = "service_close"
    /\ lifecycle' = "closed"
    /\ spc' = "pool_end"
    /\ UNCHANGED <<listening, deadline, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

PoolEnd ==
    /\ spc = "pool_end"
    /\ IF pool = "open" THEN PoolEndingEffect ELSE UNCHANGED <<pool, poolClosedUnderAdmitted>>
    /\ spc' = "stopped"
    /\ UNCHANGED <<lifecycle, listening, deadline, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut>>

Deadline ==
    /\ spc \in {"service_close", "pool_end"} \cup (IF REVERT_F5 THEN {} ELSE {"closing", "closing_conns"})
    /\ deadline' = TRUE
    /\ spc' = "exited"
    /\ UNCHANGED <<lifecycle, listening, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Quiet ==
    /\ \/ Exited
       \/ /\ spc = "stopped"
          /\ \A r \in Reqs : ~Live(r) /\ ~Connected(r)
    /\ UNCHANGED vars

Next ==
    \/ \E r \in Reqs :
         \/ Connect(r) \/ Arrive(r) \/ AuthDone(r) \/ ProbeDone(r) \/ BodyRead(r)
         \/ DbStep(r, "db1", "work") \/ Work(r) \/ DbStep(r, "db2", "respond")
         \/ Respond(r) \/ Finish(r) \/ ClientDisconnect(r)
    \/ Sigterm \/ HandlersIdle \/ DropIncomplete \/ CloseResolved \/ LastCut \/ CloseFallback \/ ServiceClose \/ PoolEnd
    \/ Deadline \/ Quiet

Spec == Init /\ [][Next]_vars

LateArrivalsRejected == \A r \in Reqs : (arrivedAfterDrain[r] => rpc[r] \notin Admitted \cup {"done"})

PoolEndsLast == pool # "open" => (lifecycle = "closed" /\ ~listening)

NoAdmissionAfterDrain == ~admittedAfterDrain

AdmittedRequestsDrain == ~cut

PoolOutlivesAdmitted == ~poolClosedUnderAdmitted

\* Each of these steps brings the drain nearer to its end, and none waits for a client. So a drain in which no handler runs,
\* or only handlers that wait for a body, ends before the deadline.
DrainStep == HandlersIdle \/ DropIncomplete \/ CloseResolved \/ LastCut \/ ServiceClose \/ PoolEnd
IdleDrainEnds ==
    (spc \notin {"running", "stopped", "exited"} /\ \A r \in Reqs : ~HandlerRunning(r) \/ rpc[r] = "body") => ENABLED DrainStep
=============================================================================
