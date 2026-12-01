---------------------------- MODULE RemoteConfirmation ----------------------------
EXTENDS Naturals, FiniteSets, TLC

CONSTANTS
    Procs,
    Principals,
    OAuthClients,
    Scopes,
    MaxActive,
    TTL,
    MaxClock,
    AdminOps,
    MUT_SplitSelectDelete,
    MUT_DeleteOnlyOnMatch,
    MUT_HideExpiry,
    MUT_NoOwnerPredicate,
    MUT_NoPrincipalLock,
    MUT_NoExpiryCheck,
    MUT_NoRevisionCheck,
    MUT_NoWorkspaceCheck,
    ReadOnlyProcs,
    MUT_NoReadOnlyCheck,
    MUT_ReadOnlyAfterConsume

Workspaces == {"w1", "w2"}
Symmetry == Permutations(Principals) \cup Permutations(Scopes)
NoProc == 0
AdminHolder == 100

Roles ==
    [op : {"issue"}, pr : Principals, cl : OAuthClients, sc : Scopes]
    \cup [op : {"consume"}, pr : Principals, cl : OAuthClients, sc : Scopes, tgt : Procs]

VARIABLES
    role,
    pc,
    clock,
    rows,
    cred,
    enabledP,
    lockHolder,
    binding,
    txnStart,
    seen,
    tokenOut,
    adminPc, adminOp, adminPr,
    dispatches,
    removedBy,
    mismatched

vars == <<role, pc, clock, rows, cred, enabledP, lockHolder, binding, txnStart, seen,
          tokenOut, adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

Row(q) == CHOOSE r \in rows : r.tok = q
HasRow(q) == \E r \in rows : r.tok = q
Owner(q) == <<role[q].pr, role[q].cl>>

Init ==
    /\ role \in [Procs -> Roles]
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
RefusedAtOnce(p) == p \in ReadOnlyProcs /\ ~MUT_NoReadOnlyCheck /\ ~MUT_ReadOnlyAfterConsume
RefusedLate(p) == p \in ReadOnlyProcs /\ MUT_ReadOnlyAfterConsume

Load(p) ==
    /\ pc[p] = "load"
    /\ role[p].op = "consume" => (tokenOut[role[p].tgt] \/ pc[role[p].tgt] = "done")
    /\ LET x == role[p].pr IN
       IF enabledP[x] /\ cred[x].active
         THEN /\ binding' = [binding EXCEPT ![p] = [rev |-> cred[x].rev, ws |-> cred[x].ws]]
              /\ Goto(p, IF RefusedAtOnce(p) THEN "done" ELSE IF role[p].op = "issue" THEN "prune" ELSE "delete")
         ELSE /\ Goto(p, "done") /\ UNCHANGED binding
    /\ UNCHANGED <<role, clock, rows, cred, enabledP, lockHolder, txnStart, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches, removedBy, mismatched>>

SweepRows == {r \in rows : r.exp <= clock}

SweepEffect ==
    /\ rows' = rows \ SweepRows
    /\ removedBy' = [q \in Procs |-> IF \E r \in SweepRows : r.tok = q THEN "sweep" ELSE removedBy[q]]

IssuePrune(p) ==
    /\ pc[p] = "prune"
    /\ SweepEffect
    /\ txnStart' = [txnStart EXCEPT ![p] = clock]
    /\ Goto(p, "lock")
    /\ UNCHANGED <<role, clock, cred, enabledP, lockHolder, binding, seen, tokenOut,
                   adminPc, adminOp, adminPr, dispatches, mismatched>>

IssueLock(p) ==
    /\ pc[p] = "lock"
    /\ LET x == role[p].pr IN
       /\ MUT_NoPrincipalLock \/ lockHolder[x] = NoProc
       /\ IF enabledP[x]
            THEN /\ lockHolder' = IF MUT_NoPrincipalLock THEN lockHolder
                                  ELSE [lockHolder EXCEPT ![x] = p]
                 /\ Goto(p, "cred")
            ELSE /\ Goto(p, "done") /\ UNCHANGED lockHolder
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

OwnerMatch(p, r) ==
    MUT_NoOwnerPredicate \/ (r.pr = role[p].pr /\ r.cl = role[p].cl)

Verified(p, r, fresh) ==
    /\ fresh \/ MUT_NoExpiryCheck
    /\ (r.rev = binding[p].rev) \/ MUT_NoRevisionCheck
    /\ (r.ws = binding[p].ws) \/ MUT_NoWorkspaceCheck
    /\ r.sc = role[p].sc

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
                   THEN /\ Goto(p, "delete2")
                        /\ UNCHANGED <<rows, removedBy, mismatched>>
                 ELSE IF MUT_DeleteOnlyOnMatch /\ ~ok
                   THEN /\ Goto(p, "done")
                        /\ mismatched' = [mismatched EXCEPT ![q] = TRUE]
                        /\ UNCHANGED <<rows, removedBy>>
                 ELSE /\ rows' = rows \ {r}
                      /\ removedBy' = [removedBy EXCEPT ![q] =
                                         IF <<role[p].pr, role[p].cl>> = Owner(q) THEN "owner" ELSE "other"]
                      /\ mismatched' = [mismatched EXCEPT ![q] = @ \/ ~ok]
                      /\ Goto(p, IF ok /\ ~RefusedLate(p) THEN "execute" ELSE "done")
         ELSE /\ Goto(p, "done")
              /\ seen' = [seen EXCEPT ![p] = [resident |-> FALSE, reason |-> "unavailable"]]
              /\ UNCHANGED <<rows, removedBy, mismatched>>
    /\ UNCHANGED <<role, clock, cred, enabledP, lockHolder, binding, txnStart, tokenOut,
                   adminPc, adminOp, adminPr, dispatches>>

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

Execute(p) ==
    /\ pc[p] = "execute"
    /\ dispatches' = dispatches \cup
         {[tok |-> role[p].tgt, by |-> p, pr |-> role[p].pr, cl |-> role[p].cl,
           rev |-> binding[p].rev, ws |-> binding[p].ws, sc |-> role[p].sc,
           fresh |-> seen[p].fresh]}
    /\ Goto(p, "done")
    /\ UNCHANGED <<role, clock, rows, cred, enabledP, lockHolder, binding, txnStart, seen,
                   tokenOut, adminPc, adminOp, adminPr, removedBy, mismatched>>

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

SingleUse == \A q \in Procs : Cardinality({d \in dispatches : d.tok = q}) <= 1

DispatchMatchesIssue ==
    \A d \in dispatches :
        LET q == d.tok IN
        /\ d.pr = role[q].pr /\ d.cl = role[q].cl /\ d.sc = role[q].sc
        /\ d.rev = binding[q].rev /\ d.ws = binding[q].ws

CrossWorkspaceIsolation == \A d \in dispatches : d.ws = binding[d.tok].ws

WrongCallBurnsToken == \A q \in Procs : mismatched[q] => ~\E d \in dispatches : d.tok = q

ReadOnlyNeverDispatches == \A d \in dispatches : d.by \notin ReadOnlyProcs
ReadOnlyKeepsTokens == \A p \in ReadOnlyProcs : ~seen[p].resident /\ ~tokenOut[p] /\ ~HasRow(p)

CrossPrincipalIsolation ==
    /\ \A q \in Procs : removedBy[q] \in {"none", "owner", "sweep", "admin"}
    /\ \A d \in dispatches : <<d.pr, d.cl>> = Owner(d.tok)

ConfirmationRecovery == \A p \in Procs :
    IF ~seen[p].resident THEN seen[p].reason \in {"none","unavailable"}
    ELSE LET hit == seen[p] IN
         /\ <<role[p].pr, role[p].cl>> = Owner(hit.row.tok)
         /\ hit.reason = IF ~hit.fresh THEN "expired"
                         ELSE IF Verified(p, hit.row, TRUE) THEN "verified" ELSE "scope_mismatch"

ExpiryRespected == \A d \in dispatches : d.fresh

QuotaBound ==
    \A x \in Principals : Cardinality({r \in rows : r.pr = x /\ r.exp > clock}) <= MaxActive
=============================================================================
