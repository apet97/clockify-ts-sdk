------------------------------- MODULE HttpDrain -------------------------------
\* SIGTERM admission drain of the remote MCP HTTP service.
\*
\*   shutdown()            mcp/src/http-main.ts:153-211 (drain body is a microtask)
\*   beginBoundedShutdown  http-main.ts:418-448 (25s SHUTDOWN_DEADLINE_MS -> process.exit(1))
\*   closeServer           http-main.ts:661-676 (server.close + 10s fallback + closeAllConnections)
\*   handler lifecycle     mcp/src/http.ts:151-219 (setReady / close / currentReadiness)
\*   dispatchHttpRequest   http.ts:259-317 (handlerState read once, at entry)
\*   mcpPost.handle        mcp/src/http-mcp-post.ts:167-225 -> serveAdmittedMcpPost 227-310
\*   cachedReadiness       http.ts:553-585 (single-flight DB probe, 1s cache, 5s bound)
\*   socket close -> AbortController.abort()  @modelcontextprotocol/node toNodeHandler
\*   pool.end()            pg-pool: new connect/query fails "Cannot use a pool after
\*                         calling end on the pool"; checked-out clients finish first.
\*
\* "Admitted" = passed currentReadiness() in serveAdmittedMcpPost
\* (http-mcp-post.ts:252); after that point nothing re-checks the lifecycle.
\* A request's work after admission is abstracted to: body read, context
\* resolution (DB), the tool's Clockify call (unbounded duration: the remote
\* Clockify timeout defaults to 180s, mcp/src/remote/context.ts:14), one more DB
\* statement (issue/consume), then the response.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Reqs,
    FIX_RecheckLifecycleAfterProbe,  \* F4 fix: currentReadiness re-reads lifecycleState after the await
    FIX_DrainAwaitsAdmitted,         \* F5 fix: drain waits for admitted handlers (bounded only by the 25s deadline)
    MUT_NoEntryGate,                 \* http.ts:302 + currentReadiness lifecycle check removed
    MUT_PoolEndFirst                 \* drain body ends the pool before closing the server

VARIABLES
    lifecycle,   \* handler lifecycleState: "ready" | "not_ready" | "closed"
    listening,   \* server accepts new connections
    spc,         \* shutdown pc
    deadline,    \* the 25s hard deadline fired (process.exit)
    pool,        \* "open" | "ending" | "ended"
    rpc,         \* request pc
    sock,        \* request socket: "none" | "open" | "closed" | "destroyed"
    drained,     \* setReady(false) has run
    \* ---- ghost evidence ----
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

----------------------------------------------------------------------------
\* A request arrives on a new connection and runs synchronously from the Node
\* handler through dispatchHttpRequest (handlerState read, http.ts:264/302)
\* and mcpPost.handle up to `await authenticate(request)` (http-mcp-post.ts:236).
\* A new request needs the listener, or (assumption A3) a keep-alive connection
\* that is still open while server.close() waits -- over-approximated as "some
\* connection is still open".
Arrive(r) ==
    /\ ~Exited /\ rpc[r] = "absent"
    /\ listening \/ (spc = "closing" /\ \E o \in Reqs : sock[o] = "open")
    /\ sock' = [sock EXCEPT ![r] = "open"]
    /\ arrivedAfterDrain' = [arrivedAfterDrain EXCEPT ![r] = drained]
    /\ R(r, IF lifecycle = "ready" \/ MUT_NoEntryGate THEN "gate" ELSE "rejected")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, drained,
                   admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* Bearer verification resolved; currentReadiness() = `lifecycleState === "ready"
\* && (await readiness())` reads the lifecycle, THEN awaits the probe.
AuthDone(r) ==
    /\ ~Exited /\ rpc[r] = "gate"
    /\ R(r, IF lifecycle = "ready" \/ MUT_NoEntryGate THEN "probe" ELSE "rejected")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* The readiness probe (encryption.assertKeyCoverage, a DB query when the 1s
\* cache is stale) resolves true.  Nothing re-reads lifecycleState here.
ProbeDone(r) ==
    /\ ~Exited /\ rpc[r] = "probe"
    /\ IF FIX_RecheckLifecycleAfterProbe /\ lifecycle # "ready"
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

\* One autocommit statement: resolveContext's credentials.load, or the guarded
\* tool's issue()/consume().  With the pool ending it throws.
DbStep(r, from, to) ==
    /\ ~Exited /\ rpc[r] = from
    /\ R(r, IF pool = "open" THEN to ELSE "failed")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* The tool's Clockify call settles (or is aborted because the socket was
\* destroyed: requestSignalFetch aborts it -- an in-flight write is then ambiguous).
Work(r) ==
    /\ ~Exited /\ rpc[r] = "work"
    /\ R(r, IF sock[r] = "destroyed" THEN "failed" ELSE "db2")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Respond(r) ==
    /\ ~Exited /\ rpc[r] = "respond"
    /\ R(r, "done")
    /\ sock' = [sock EXCEPT ![r] = IF @ = "open" THEN "closed" ELSE @]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* A rejected/failed request's response ends its connection too.
Finish(r) ==
    /\ ~Exited /\ rpc[r] \in {"rejected", "failed"} /\ sock[r] = "open"
    /\ sock' = [sock EXCEPT ![r] = "closed"]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

----------------------------------------------------------------------------
\* SIGTERM -> onSignal -> beginBoundedShutdown -> shutdown(): runtime.state =
\* draining, deadline armed, drain body queued with Promise.resolve().then(...).
\* That microtask runs right after the signal-handler macrotask -- no I/O
\* callback can run in between -- so handler + drain-body prefix are one step:
\* setReady(false); closeServer(): closeIdleConnections(); server.close(finish).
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
    /\ UNCHANGED <<deadline, rpc, sock, arrivedAfterDrain, admittedAfterDrain, cut>>

\* server.close's callback: every connection has closed.
\* (With FIX_DrainAwaitsAdmitted, also every admitted handler has settled.)
CloseResolved ==
    /\ spc = "closing"
    /\ \A r \in Reqs : sock[r] # "open"
    /\ FIX_DrainAwaitsAdmitted => \A r \in Reqs : rpc[r] \notin Admitted
    /\ spc' = "service_close"
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* The unref'd 10s fallback in closeServer fires first; then
\* server.closeAllConnections() destroys every live socket.
CloseFallback ==
    /\ spc = "closing" /\ ~FIX_DrainAwaitsAdmitted
    /\ \E r \in Reqs : sock[r] = "open"
    /\ sock' = [r \in Reqs |-> IF sock[r] = "open" THEN "destroyed" ELSE sock[r]]
    /\ cut' = (cut \/ \E r \in Reqs : rpc[r] \in Admitted /\ sock[r] = "open")
    /\ spc' = "service_close"
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, drained,
                   arrivedAfterDrain, admittedAfterDrain, poolClosedUnderAdmitted>>

\* service.close(): lifecycleState = "closed"; await mcpPost.close().
ServiceClose ==
    /\ spc = "service_close"
    /\ lifecycle' = "closed"
    /\ spc' = "pool_end"
    /\ UNCHANGED <<listening, deadline, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* await pool?.end()
PoolEnd ==
    /\ spc = "pool_end"
    /\ IF pool = "open" THEN PoolEndingEffect ELSE UNCHANGED <<pool, poolClosedUnderAdmitted>>
    /\ spc' = "stopped"      \* clearShutdownDeadline(); runtime.state = stopped
    /\ UNCHANGED <<lifecycle, listening, deadline, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut>>

\* The 25s deadline (armed synchronously in beginBoundedShutdown, cleared when
\* the drain finishes) can only fire after the 10s closeServer fallback would
\* have, i.e. once closeServer has returned -- or, with the F5 fix, while it waits.
Deadline ==
    /\ spc \in {"service_close", "pool_end"} \cup (IF FIX_DrainAwaitsAdmitted THEN {"closing"} ELSE {})
    /\ deadline' = TRUE
    /\ spc' = "exited"
    /\ UNCHANGED <<lifecycle, listening, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Quiet ==
    /\ \/ Exited
       \/ /\ spc = "stopped"
          /\ \A r \in Reqs : ~Live(r) /\ sock[r] # "open"
    /\ UNCHANGED vars

Next ==
    \/ \E r \in Reqs :
         \/ Arrive(r) \/ AuthDone(r) \/ ProbeDone(r) \/ BodyRead(r)
         \/ DbStep(r, "db1", "work") \/ Work(r) \/ DbStep(r, "db2", "respond")
         \/ Respond(r) \/ Finish(r)
    \/ Sigterm \/ CloseResolved \/ CloseFallback \/ ServiceClose \/ PoolEnd
    \/ Deadline \/ Quiet

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------
\* P15. A request that arrives after the drain has begun is never admitted.
LateArrivalsRejected == \A r \in Reqs : (arrivedAfterDrain[r] => rpc[r] \notin Admitted \cup {"done"})

\* P16. Shared DB resources are released last: the pool starts ending only
\* after the listener and the MCP handler are closed.
PoolEndsLast == pool # "open" => (lifecycle = "closed" /\ ~listening)

\* P17. Once setReady(false) has run, zero requests become admitted.
NoAdmissionAfterDrain == ~admittedAfterDrain

\* P18. Every admitted request finishes before its connection is torn down,
\* unless the 25s hard deadline fired.
AdmittedRequestsDrain == ~cut

\* P19. The pool is never ended while an admitted request may still need it.
PoolOutlivesAdmitted == ~poolClosedUnderAdmitted
=============================================================================
