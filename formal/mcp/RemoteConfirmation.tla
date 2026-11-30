---------------------------- MODULE RemoteConfirmation ----------------------------
\* Durable confirm_token lifecycle shared by every replica of the remote MCP
\* service through one PostgreSQL database.
\*
\*   preview  : defineGuardedTool "preview" (mcp/src/result.ts:451-488)
\*              -> PostgresConfirmationStore.issue (mcp/src/remote/confirmations.ts:74-183)
\*   commit   : defineGuardedTool "commit"  (result.ts:489-501)
\*              -> PostgresConfirmationStore.consume + verifyConsumedRow (185-274)
\*              -> handlers.execute(storedPreview): the Clockify dispatch
\*   sweep    : pruneExpiredConfirmations (284-306), run by issue() and by the
\*              60s interval of every replica (mcp/src/http-main.ts:746-770)
\*   admin    : PostgresCredentialStore.setCredential / revokeCredential /
\*              disablePrincipal (mcp/src/remote/credentials.ts:133-262)
\*   binding  : createPostgresContextResolver (mcp/src/remote/context.ts:36-51)
\*              loads the credential once per request; ctx.workspaceId is the
\*              credential's workspace, so scope.workspaceId == binding.workspaceId.
\*
\* Atomicity: one action = one SQL statement (autocommit statements and each
\* statement inside withTransaction, mcp/src/remote/sql.ts) or one synchronous JS
\* section.  Isolation is PostgreSQL's default READ COMMITTED (withTransaction
\* issues a bare BEGIN): each statement sees what was committed before it
\* started; row locks (FOR UPDATE, DELETE) block conflicting writers.
\* Replicas are not modelled separately: every request process is fully
\* concurrent with every other, which over-approximates any replica layout.
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Procs,          \* request processes (any replica)
    Principals,     \* e.g. {"pA","pB"}
    OAuthClients,   \* e.g. {"c1"} or {"c1","c2"}
    Scopes,         \* (tool_name, risk, business_args_hash) collapsed: {"s1","s2"}
    MaxActive,      \* MAX_ACTIVE_PREVIEWS (256), scaled down
    TTL,            \* CONFIRMATION_TTL_MS, in clock ticks
    MaxClock,
    AdminOps,       \* subset of {"rotate","revoke","disable"} that may run (at most once)
    MUT_SplitSelectDelete,   \* consume = SELECT row, then DELETE (check-then-act)
    MUT_DeleteOnlyOnMatch,   \* mismatched calls leave the row (no burn)
    MUT_HideExpiry,          \* report an expired owner row as unavailable
    MUT_NoOwnerPredicate,    \* DELETE ... WHERE token_hash = $1 only
    MUT_NoPrincipalLock,     \* issue() without SELECT ... FOR UPDATE on mcp_principals
    MUT_NoExpiryCheck,       \* verifyConsumedRow ignores `unexpired`
    MUT_NoRevisionCheck,     \* verifyConsumedRow ignores credential_revision AND
                             \* setCredential stops deleting the old revision's rows
                             \* (either guard alone is enough: both are removed)
    MUT_NoWorkspaceCheck     \* verifyConsumedRow ignores row.workspace_id (confirmations.ts:243)

Workspaces == {"w1", "w2"}
\* Principals and Scopes are interchangeable in every action: symmetry reduction.
Symmetry == Permutations(Principals) \cup Permutations(Scopes)
NoProc == 0        \* nobody holds the row lock
AdminHolder == 100 \* the admin transaction holds it

Roles ==
    [op : {"issue"}, pr : Principals, cl : OAuthClients, sc : Scopes]
    \cup [op : {"consume"}, pr : Principals, cl : OAuthClients, sc : Scopes, tgt : Procs]

VARIABLES
    role,        \* role[p]: what request p is
    pc,          \* program counter per process
    clock,
    \* ---- database (committed state) ----
    rows,        \* set of committed mcp_confirmations rows (token = issuing proc)
    cred,        \* cred[x] = [rev, ws, active] (mcp_credentials, one per principal)
    enabledP,    \* enabledP[x]: mcp_principals.disabled_at IS NULL
    lockHolder,  \* lockHolder[x]: who holds FOR UPDATE on mcp_principals row x
    \* ---- per-process locals ----
    binding,     \* [rev, ws] loaded by resolveContext
    txnStart,    \* now() inside issue()'s transaction
    seen,        \* row returned by consume's DELETE (or SELECT, under the mutant)
    tokenOut,    \* tokenOut[q]: issue q committed and returned its confirm_token
    \* ---- admin ----
    adminPc, adminOp, adminPr,
    \* ---- ghost evidence ----
    dispatches,  \* set of [tok, by, rev, ws, sc, fresh] Clockify dispatches
    removedBy,   \* removedBy[q]: who deleted token q's row
    mismatched   \* mismatched[q]: an owner call with the wrong scope/binding reached token q

vars == <<role, pc, clock, rows, cred, enabledP, lockHolder, binding, txnStart, seen,
          tokenOut, adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

Row(q) == CHOOSE r \in rows : r.tok = q
HasRow(q) == \E r \in rows : r.tok = q
Owner(q) == <<role[q].pr, role[q].cl>>

Init ==
    /\ role \in [Procs -> Roles]
    \* a consumer presents a token issued by an issue process (leaked or shared)
    /\ \A p \in Procs : role[p].op = "consume" => (role[p].tgt # p /\ role[role[p].tgt].op = "issue")
    /\ pc = [p \in Procs |-> "load"]
    /\ clock = 0
    /\ rows = {}
    /\ cred = [x \in Principals |-> [rev |-> 1, ws |-> "w1", active |-> TRUE]]
    /\ enabledP = [x \in Principals |-> TRUE]
    /\ lockHolder = [x \in Principals |-> NoProc]
    /\ binding = [p \in Procs |-> [rev |-> 0, ws |-> "none"]]
    /\ txnStart = [p \in Procs |-> 0]
    /\ seen = [p \in Procs |-> [resident |-> FALSE, reason |-> "none"]]
    /\ tokenOut = [p \in Procs |-> FALSE]
    /\ adminPc = IF AdminOps = {} THEN "done" ELSE "idle"
    /\ adminOp = "none" /\ adminPr = "none"
    /\ dispatches = {}
    /\ removedBy = [p \in Procs |-> "none"]
    /\ mismatched = [p \in Procs |-> FALSE]

Goto(p, l) == pc' = [pc EXCEPT ![p] = l]

----------------------------------------------------------------------------
\* resolveContext -> PostgresCredentialStore.load: one SELECT (credentials.ts:69-112).
Load(p) ==
    /\ pc[p] = "load"
    \* a consumer presents its token after the preview returned it (or after the
    \* preview failed, in which case the token was never stored)
    /\ role[p].op = "consume" => (tokenOut[role[p].tgt] \/ pc[role[p].tgt] = "done")
    /\ LET x == role[p].pr IN
       IF enabledP[x] /\ cred[x].active
         THEN /\ binding' = [binding EXCEPT ![p] = [rev |-> cred[x].rev, ws |-> cred[x].ws]]
              /\ Goto(p, IF role[p].op = "issue" THEN "prune" ELSE "delete")
         ELSE /\ Goto(p, "done") /\ UNCHANGED binding
    /\ UNCHANGED <<role, clock, rows, cred, enabledP, lockHolder, txnStart, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

\* pruneExpiredConfirmations: one DELETE of expired rows (confirmations.ts:292-302).
\* FOR UPDATE SKIP LOCKED only skips rows another statement is deleting.
SweepRows == {r \in rows : r.exp <= clock}
SweepEffect ==
    /\ rows' = rows \ SweepRows
    /\ removedBy' = [q \in Procs |-> IF \E r \in SweepRows : r.tok = q THEN "sweep" ELSE removedBy[q]]

----------------------------------------------------------------------------
\* issue(): prune (autocommit), then withTransaction:
\*   BEGIN                                   -> now() fixed for the transaction
\*   SELECT ... FROM mcp_principals ... FOR UPDATE        (95-101)
\*   SELECT ... FROM mcp_credentials (binding still current) (102-119)
\*   SELECT count(*) ... expires_at > now()  (quota)      (120-138)
\*   SELECT now() + ttl; seal; INSERT                      (139-180)
\*   COMMIT                                                 (sql.ts:11)
IssuePrune(p) ==
    /\ pc[p] = "prune"
    /\ SweepEffect
    /\ txnStart' = [txnStart EXCEPT ![p] = clock]      \* BEGIN
    /\ Goto(p, "lock")
    /\ UNCHANGED <<role, clock, cred, enabledP, lockHolder, binding, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches, mismatched>>

IssueLock(p) ==
    /\ pc[p] = "lock"
    /\ LET x == role[p].pr IN
       /\ MUT_NoPrincipalLock \/ lockHolder[x] = NoProc   \* blocks while another txn holds it
       /\ IF enabledP[x]
            THEN /\ lockHolder' = IF MUT_NoPrincipalLock THEN lockHolder
                                  ELSE [lockHolder EXCEPT ![x] = p]
                 /\ Goto(p, "cred")
            ELSE /\ Goto(p, "done") /\ UNCHANGED lockHolder   \* rowCount !== 1 -> throw, ROLLBACK
    /\ UNCHANGED <<role, clock, rows, cred, enabledP, binding, txnStart, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

Release(p, x) ==
    lockHolder' = IF lockHolder[x] = p THEN [lockHolder EXCEPT ![x] = NoProc] ELSE lockHolder

IssueCred(p) ==
    /\ pc[p] = "cred"
    /\ LET x == role[p].pr IN
       IF cred[x].active /\ cred[x].rev = binding[p].rev /\ cred[x].ws = binding[p].ws
         THEN /\ Goto(p, "quota") /\ UNCHANGED lockHolder
         ELSE /\ Goto(p, "done") /\ Release(p, x)
    /\ UNCHANGED <<role, clock, rows, cred, enabledP, binding, txnStart, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

IssueQuota(p) ==
    /\ pc[p] = "quota"
    /\ LET x == role[p].pr
           active == {r \in rows : r.pr = x /\ r.exp > txnStart[p]}
       IN IF Cardinality(active) >= MaxActive
            THEN /\ Goto(p, "done") /\ Release(p, x)
            ELSE /\ Goto(p, "insert") /\ UNCHANGED lockHolder
    /\ UNCHANGED <<role, clock, rows, cred, enabledP, binding, txnStart, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

\* INSERT is invisible to other statements until COMMIT, so the two are merged:
\* nothing else in this transaction reads the new row.
IssueCommit(p) ==
    /\ pc[p] = "insert"
    /\ LET x == role[p].pr IN
       /\ rows' = rows \cup {[tok |-> p, pr |-> x, cl |-> role[p].cl,
                              rev |-> binding[p].rev, ws |-> binding[p].ws,
                              sc |-> role[p].sc, exp |-> txnStart[p] + TTL]}
       /\ Release(p, x)
    /\ tokenOut' = [tokenOut EXCEPT ![p] = TRUE]
    /\ Goto(p, "done")
    /\ UNCHANGED <<role, clock, cred, enabledP, binding, txnStart, seen,
                   adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

----------------------------------------------------------------------------
\* consume(): one autocommit statement
\*   DELETE FROM mcp_confirmations WHERE token_hash = $1 AND principal_id = $2
\*     AND oauth_client_id = $3 RETURNING ..., (expires_at > now()) AS unexpired
\* A concurrent DELETE of the same row blocks on its row lock and then finds
\* nothing, so "find and remove" is one atomic step.
OwnerMatch(p, r) ==
    MUT_NoOwnerPredicate \/ (r.pr = role[p].pr /\ r.cl = role[p].cl)

\* verifyConsumedRow (229-274): the checks that run AFTER the row is gone.  Every
\* failed check throws (missing_or_used for an expired row, 236; mismatch for the
\* rest, 240-248) with the row already deleted; the order of the checks is
\* irrelevant because none of them dispatches.
Verified(p, r, fresh) ==
    /\ fresh \/ MUT_NoExpiryCheck
    /\ (r.rev = binding[p].rev) \/ MUT_NoRevisionCheck
    /\ (r.ws = binding[p].ws) \/ MUT_NoWorkspaceCheck   \* row.workspace_id !== scope.workspaceId (241)
    /\ r.sc = role[p].sc                       \* tool_name, risk, business_args_hash

ConsumeDelete(p) ==
    /\ pc[p] = "delete"
    /\ LET q == role[p].tgt IN
       IF HasRow(q) /\ OwnerMatch(p, Row(q))
         THEN LET r == Row(q)
                  fresh == r.exp > clock
                  ok == Verified(p, r, fresh)
              IN
              /\ seen' = [seen EXCEPT ![p] = [resident |-> TRUE, row |-> r, fresh |-> fresh,
                   reason |-> IF ~fresh THEN IF MUT_HideExpiry THEN "unavailable" ELSE "expired"
                              ELSE IF ok THEN "verified" ELSE "scope_mismatch"]]
              /\ IF MUT_SplitSelectDelete
                   THEN /\ Goto(p, "delete2")                \* SELECT only; DELETE comes later
                        /\ UNCHANGED <<rows, removedBy, mismatched>>
                 ELSE IF MUT_DeleteOnlyOnMatch /\ ~ok
                   THEN /\ Goto(p, "done")                   \* row left in place
                        /\ mismatched' = [mismatched EXCEPT ![q] = TRUE]
                        /\ UNCHANGED <<rows, removedBy>>
                 ELSE /\ rows' = rows \ {r}
                      /\ removedBy' = [removedBy EXCEPT ![q] =
                                         IF <<role[p].pr, role[p].cl>> = Owner(q) THEN "owner" ELSE "other"]
                      /\ mismatched' = [mismatched EXCEPT ![q] = @ \/ ~ok]
                      /\ Goto(p, IF ok THEN "execute" ELSE "done")  \* mismatch: thrown, row burned
         ELSE /\ Goto(p, "done")
              /\ seen' = [seen EXCEPT ![p] = [resident |-> FALSE, reason |-> "unavailable"]]
              /\ UNCHANGED <<rows, removedBy, mismatched>>
    /\ UNCHANGED <<role, clock, cred, enabledP, lockHolder, binding, txnStart, tokenOut,
                   adminPc, adminOp, adminPr, dispatches>>

\* Mutant only: the separate DELETE that does not check rowCount.
ConsumeDelete2(p) ==
    /\ pc[p] = "delete2"
    /\ LET q == role[p].tgt
           r == seen[p].row
           ok == Verified(p, r, seen[p].fresh)
       IN /\ rows' = rows \ {r}
          /\ removedBy' = [removedBy EXCEPT ![q] = IF r \in rows THEN "owner" ELSE @]
          /\ mismatched' = [mismatched EXCEPT ![q] = @ \/ ~ok]
          /\ Goto(p, IF ok THEN "execute" ELSE "done")
    /\ UNCHANGED <<role, clock, cred, enabledP, lockHolder, binding, txnStart, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches>>

\* return outcome.preview; `await handlers.execute(storedPreview, extra)`:
\* the side-effecting Clockify request, made with the request's own credential.
Execute(p) ==
    /\ pc[p] = "execute"
    /\ dispatches' = dispatches \cup
         {[tok |-> role[p].tgt, by |-> p, pr |-> role[p].pr, cl |-> role[p].cl,
           rev |-> binding[p].rev, ws |-> binding[p].ws, sc |-> role[p].sc,
           fresh |-> seen[p].fresh]}
    /\ Goto(p, "done")
    /\ UNCHANGED <<role, clock, rows, cred, enabledP, lockHolder, binding, txnStart, seen,
                   tokenOut, adminPc, adminOp, adminPr, removedBy, mismatched>>

----------------------------------------------------------------------------
\* Admin operations: withTransaction { findPrincipalForUpdate ... ; UPDATE ;
\* DELETE FROM mcp_confirmations WHERE credential_id/principal_id ; COMMIT }.
\* The deleted rows stay row-locked until COMMIT, so a concurrent consume DELETE
\* waits and then finds nothing: lock, then one atomic commit step.
AdminLock ==
    /\ adminPc = "idle"
    /\ \E op \in AdminOps, x \in Principals :
         /\ lockHolder[x] = NoProc
         /\ lockHolder' = [lockHolder EXCEPT ![x] = AdminHolder]
         /\ adminOp' = op /\ adminPr' = x /\ adminPc' = "locked"
    /\ UNCHANGED <<role, pc, clock, rows, cred, enabledP, binding, txnStart, seen, tokenOut,
                   dispatches, removedBy, mismatched>>

AdminCommit ==
    /\ adminPc = "locked"
    /\ LET x == adminPr
           gone == {r \in rows : r.pr = x}
       IN /\ rows' = IF adminOp = "rotate" /\ MUT_NoRevisionCheck THEN rows ELSE rows \ gone
          /\ removedBy' = IF adminOp = "rotate" /\ MUT_NoRevisionCheck THEN removedBy
                           ELSE [q \in Procs |-> IF \E r \in gone : r.tok = q THEN "admin" ELSE removedBy[q]]
          \* setCredential: revision + 1, workspace may stay or move
          /\ \E w \in Workspaces :
               cred' = CASE adminOp = "rotate" ->
                              [cred EXCEPT ![x] = [rev |-> @.rev + 1, ws |-> w, active |-> TRUE]]
                         [] adminOp = "revoke" -> [cred EXCEPT ![x].active = FALSE]
                         [] OTHER -> cred
          /\ enabledP' = IF adminOp = "disable" THEN [enabledP EXCEPT ![x] = FALSE] ELSE enabledP
          /\ lockHolder' = [lockHolder EXCEPT ![x] = NoProc]
    /\ adminPc' = "done"
    /\ UNCHANGED <<role, pc, clock, binding, txnStart, seen, tokenOut, adminOp, adminPr,
                   dispatches, mismatched>>

Sweep ==
    /\ SweepRows # {}
    /\ SweepEffect
    /\ UNCHANGED <<role, pc, clock, cred, enabledP, lockHolder, binding, txnStart, seen,
                   tokenOut, adminPc, adminOp, adminPr, dispatches, mismatched>>

Tick ==
    /\ clock < MaxClock
    /\ clock' = clock + 1
    /\ UNCHANGED <<role, pc, rows, cred, enabledP, lockHolder, binding, txnStart, seen,
                   tokenOut, adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

Terminated == (\A p \in Procs : pc[p] = "done") /\ adminPc \in {"idle", "done"} /\ UNCHANGED vars

Next ==
    \/ \E p \in Procs :
         \/ Load(p) \/ IssuePrune(p) \/ IssueLock(p) \/ IssueCred(p) \/ IssueQuota(p)
         \/ IssueCommit(p) \/ ConsumeDelete(p) \/ ConsumeDelete2(p) \/ Execute(p)
    \/ AdminLock \/ AdminCommit \/ Sweep \/ Tick \/ Terminated

Spec == Init /\ [][Next]_vars

----------------------------------------------------------------------------
\* P9. Single use: however requests race across replicas, one confirm_token
\* causes at most one Clockify dispatch.
SingleUse == \A q \in Procs : Cardinality({d \in dispatches : d.tok = q}) <= 1

\* P10. A dispatch happens only for the principal, OAuth client, exact tool
\* call (tool, risk, business args), credential revision and workspace the
\* token was issued under (binding[q] is the issuing request's binding).
DispatchMatchesIssue ==
    \A d \in dispatches :
        LET q == d.tok IN
        /\ d.pr = role[q].pr /\ d.cl = role[q].cl /\ d.sc = role[q].sc
        /\ d.rev = binding[q].rev /\ d.ws = binding[q].ws

\* P10b. Cross-workspace isolation: a token never dispatches into a workspace
\* other than the one it was issued in, even after setCredential moves the
\* principal's credential to another workspace. Two independent guards hold
\* it: the revision check plus the rotation DELETE, and the workspace check in
\* verifyConsumedRow. The mutant suite removes each one alone (still holds)
\* and both together (violated).
CrossWorkspaceIsolation == \A d \in dispatches : d.ws = binding[d.tok].ws

\* P11. Wrong-argument burn: once the owner presents the token with a
\* mismatching call, that token never dispatches -- not even a later replay
\* with the original arguments.
WrongCallBurnsToken == \A q \in Procs : mismatched[q] => ~\E d \in dispatches : d.tok = q

\* P12. Isolation: nobody but the owning principal + OAuth client can consume
\* or burn a token; other removals are only expiry sweeps and the owner's
\* own credential/principal administration.
CrossPrincipalIsolation ==
    /\ \A q \in Procs : removedBy[q] \in {"none", "owner", "sweep", "admin"}
    /\ \A d \in dispatches : <<d.pr, d.cl>> = Owner(d.tok)

\* Scope and expiry may be disclosed only for the row removed by this owner.
ConfirmationRecovery == \A p \in Procs :
    IF ~seen[p].resident THEN seen[p].reason \in {"none","unavailable"}
    ELSE LET hit == seen[p] IN
         /\ <<role[p].pr, role[p].cl>> = Owner(hit.row.tok)
         /\ hit.reason = IF ~hit.fresh THEN "expired"
                         ELSE IF Verified(p, hit.row, TRUE) THEN "verified" ELSE "scope_mismatch"

\* P13. Expiry: a token is never honoured after expires_at.
ExpiryRespected == \A d \in dispatches : d.fresh

\* P14. Per-principal quota: never more than MaxActive unexpired previews.
QuotaBound ==
    \A x \in Principals : Cardinality({r \in rows : r.pr = x /\ r.exp > clock}) <= MaxActive
=============================================================================
