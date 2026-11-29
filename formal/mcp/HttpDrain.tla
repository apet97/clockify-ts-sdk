------------------------------- MODULE HttpDrain -------------------------------
\* SIGTERM admission drain of the remote MCP HTTP service.
\*
\*   shutdown()            mcp/src/http-main.ts:154-205 (drain body is a microtask)
\*   beginBoundedShutdown  http-main.ts:420-450 (25s SHUTDOWN_DEADLINE_MS -> process.exit(1))
\*   handler tracker       http-main.ts:143, 317, 331 (enter() per request, done when the
\*                         Node adapter's promise settles), createHandlerTracker 663-694
\*   closeServer           http-main.ts:704-724 (server.close; closeIdleConnections;
\*                         await idle-or-deadline; closeIdleConnections; await
\*                         closed-or-deadline; closeAllConnections)
\*   handler lifecycle     mcp/src/http.ts:151-225 (setReady / close / currentReadiness)
\*   dispatchHttpRequest   http.ts:267-321 (handlerState read once, at entry)
\*   mcpPost.handle        mcp/src/http-mcp-post.ts:173-231 -> serveAdmittedMcpPost 233-316
\*   cachedReadiness       http.ts:562-593 (single-flight DB probe, 1s cache, 5s bound)
\*   socket close -> AbortController.abort()  @modelcontextprotocol/node toNodeHandler
\*   pool.end()            pg-pool: new connect/query fails "Cannot use a pool after
\*                         calling end on the pool"; checked-out clients finish first.
\*
\* "Admitted" = passed currentReadiness() in serveAdmittedMcpPost
\* (http-mcp-post.ts:258); after that point nothing re-checks the lifecycle.
\* A request's work after admission is abstracted to: body read, context
\* resolution (DB), the tool's Clockify call (unbounded duration: the remote
\* Clockify timeout defaults to 180s, mcp/src/remote/context.ts:14), one more DB
\* statement (issue/consume), then the response.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Reqs,
    ConnectionChurn,      \* TRUE: a peer may disconnect mid-request, and a request may arrive on an
                          \* untracked kept-alive connection at any time while closeServer waits
    \* ---- reverts: TRUE = the code before the fix (305c0fd7); FALSE = current code ----
    REVERT_F4,            \* currentReadiness does not re-read lifecycleState after the await (before d6c0d67a)
    REVERT_F5,            \* closeServer = server.close + 10s fallback + closeAllConnections, no handler wait (before 561b9691)
    \* ---- mutants (FALSE = current code) ----
    MUT_NoEntryGate,      \* every lifecycle read removed: http.ts:310 and both reads in currentReadiness (158, 162)
    MUT_NoEntryCheck,     \* only http.ts:310 `handlerState !== "ready"` removed (layer run)
    MUT_NoPreProbeCheck,  \* only currentReadiness's pre-await `if (!isReady()) return false` removed (layer run)
    MUT_PoolEndFirst,     \* drain body ends the pool before closing the server
    MUT_NoHandlerWait,    \* closeServer skips `await Promise.race([handlers.idle(), deadline])` (http-main.ts:717)
    MUT_LocalDeadlineFirst \* breaks assumption A6: closeServer's own 25s timer fires while the process lives

VARIABLES
    lifecycle,   \* handler lifecycleState: "ready" | "not_ready" | "closed"
    listening,   \* server accepts new connections
    spc,         \* shutdown pc
    deadline,    \* the 25s hard deadline fired (process.exit)
    pool,        \* "open" | "ending" | "ended"
    rpc,         \* request pc
    sock,        \* request socket: "none" | "open" | "closed" | "destroyed" | "peer_closed"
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
\* handler (handlers.enter(), http-main.ts:317) through dispatchHttpRequest
\* (handlerState read, http.ts:272/310) and mcpPost.handle up to
\* `await authenticate(request)` (http-mcp-post.ts:242).
\* A new request needs the listener, or (assumption A3) a keep-alive connection
\* that is still open while closeServer waits -- over-approximated as "some
\* connection is still open" (with ConnectionChurn: at any time while closing,
\* since the model does not track idle kept-alive sockets).
Closing == spc \in {"closing", "closing_conns"}
Arrive(r) ==
    /\ ~Exited /\ rpc[r] = "absent"
    /\ listening \/ (Closing /\ (ConnectionChurn \/ \E o \in Reqs : sock[o] = "open"))
    /\ sock' = [sock EXCEPT ![r] = "open"]
    /\ arrivedAfterDrain' = [arrivedAfterDrain EXCEPT ![r] = drained]
    /\ R(r, IF lifecycle = "ready" \/ MUT_NoEntryGate \/ MUT_NoEntryCheck THEN "gate" ELSE "rejected")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, drained,
                   admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* Bearer verification resolved; currentReadiness() (http.ts:157-163) reads
\* the lifecycle (`if (!isReady()) return false`), THEN awaits the probe.
AuthDone(r) ==
    /\ ~Exited /\ rpc[r] = "gate"
    /\ R(r, IF lifecycle = "ready" \/ MUT_NoEntryGate \/ MUT_NoPreProbeCheck THEN "probe" ELSE "rejected")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* The readiness probe (encryption.assertKeyCoverage, a DB query when the 1s
\* cache is stale) resolves true; `return probed && isReady()` re-reads the
\* lifecycle after the await (http.ts:159-162, F4 fix).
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

\* One autocommit statement: resolveContext's credentials.load, or the guarded
\* tool's issue()/consume().  With the pool ending it throws.
DbStep(r, from, to) ==
    /\ ~Exited /\ rpc[r] = from
    /\ R(r, IF pool = "open" THEN to ELSE "failed")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* The tool's Clockify call settles (or is aborted because the socket was
\* destroyed or the peer went away: requestSignalFetch aborts it -- an in-flight
\* write is then ambiguous).
Work(r) ==
    /\ ~Exited /\ rpc[r] = "work"
    /\ R(r, IF sock[r] \in {"destroyed", "peer_closed"} THEN "failed" ELSE "db2")
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

Respond(r) ==
    /\ ~Exited /\ rpc[r] = "respond"
    /\ R(r, "done")
    /\ sock' = [sock EXCEPT ![r] = IF @ = "open" THEN "closed" ELSE @]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* The peer closes its connection while the handler still runs.  toNodeHandler's
\* res.on("close") aborts the request signal, but `await handler.fetch(request)`
\* keeps going: DB statements still run, only the Clockify call is aborted (Work).
\* The socket no longer counts for server.close, the handler still counts for
\* handlers.idle() -- the case that makes the handler wait load-bearing.
ClientDisconnect(r) ==
    /\ ConnectionChurn /\ ~Exited
    /\ Live(r) /\ sock[r] = "open"
    /\ sock' = [sock EXCEPT ![r] = "peer_closed"]
    /\ UNCHANGED <<lifecycle, listening, spc, deadline, pool, rpc, drained,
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
\* setReady(false); closeServer(): server.close(cb); closeIdleConnections();
\* arm its own deadline; `await Promise.race([handlers.idle(), deadline])`
\* (http-main.ts:705-717).  (REVERT_F5: closeIdleConnections(); server.close(finish).)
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

\* A handler counted by handlers.enter() is running until the Node adapter's
\* promise settles (`.finally(handlerDone)`): after its response is written
\* (Respond / Finish).  Assumption A7: in JSON response mode the adapter
\* awaits the whole Fetch handler, tool call included, before writing.
HandlerRunning(r) ==
    \/ Live(r)
    \/ rpc[r] \in {"rejected", "failed"} /\ sock[r] = "open"

\* handlers.idle() resolved (http-main.ts:717): no handler is running.  Then
\* closeIdleConnections() and `await Promise.race([closed, deadline])` (718-719).
HandlersIdle ==
    /\ spc = "closing" /\ ~REVERT_F5
    /\ MUT_NoHandlerWait \/ \A r \in Reqs : ~HandlerRunning(r)
    /\ spc' = "closing_conns"
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* server.close's callback: every connection has closed; closeAllConnections()
\* (723) then finds nothing.  REVERT_F5: this is the first await.
CloseResolved ==
    /\ spc = IF REVERT_F5 THEN "closing" ELSE "closing_conns"
    /\ \A r \in Reqs : sock[r] # "open"
    /\ spc' = "service_close"
    /\ UNCHANGED <<lifecycle, listening, deadline, pool, rpc, sock, drained,
                   arrivedAfterDrain, admittedAfterDrain, cut, poolClosedUnderAdmitted>>

\* REVERT_F5 only: the unref'd 10s fallback in the old closeServer fires
\* first; then server.closeAllConnections() destroys every live socket.
\* MUT_LocalDeadlineFirst: the current closeServer's own SHUTDOWN_DEADLINE_MS
\* timer (713) wins either race while the process lives, and the same
\* closeAllConnections() (723) runs.  A6 says it cannot: see Deadline.
CloseFallback ==
    /\ \/ spc = "closing" /\ REVERT_F5
       \/ Closing /\ ~REVERT_F5 /\ MUT_LocalDeadlineFirst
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

\* The 25s process deadline (armed synchronously in beginBoundedShutdown,
\* cleared when the drain finishes; http-main.ts:427-435) fires while
\* closeServer waits or after it returned.  A6: it is armed before the drain
\* microtask arms closeServer's own 25s timer, equal-duration Node timers
\* fire in arming order and process.exit(1) is synchronous, so closeServer's
\* local deadline branch never runs in a signal/runtime shutdown.
\* (REVERT_F5: only after the 10s fallback, i.e. once closeServer returned.)
Deadline ==
    /\ spc \in {"service_close", "pool_end"} \cup (IF REVERT_F5 THEN {} ELSE {"closing", "closing_conns"})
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
         \/ Respond(r) \/ Finish(r) \/ ClientDisconnect(r)
    \/ Sigterm \/ HandlersIdle \/ CloseResolved \/ CloseFallback \/ ServiceClose \/ PoolEnd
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
