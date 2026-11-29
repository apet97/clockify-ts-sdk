------------------------ MODULE ApiKeyConfirmation ------------------------
EXTENDS Naturals, FiniteSets

\* Each issue/consume is one synchronous JS map transition. Random token IDs
\* are fresh, HMACs do not collide, time advances one tick per five-minute TTL.
\* A binding is the ordered pair (key fingerprint, workspace). The same key
\* may use multiple workspaces and two callers may share one workspace.
CONSTANTS KeepToken, IgnoreBinding, IgnoreExpiry, IgnoreCapacity, SkipVerification
Tokens == 1..5
Bindings == {<<"a","x">>, <<"a","y">>, <<"b","x">>, <<"b","y">>}
Owner == << <<"a","x">>, <<"a","y">>, <<"b","x">>, <<"a","x">>, <<"b","y">> >>
\* Model the upstream verdict for this request. Both keys can access x;
\* only a can access y. Verified at issue time is independent of later TTL expiry.
Verified == Bindings \ {<<"b","y">>}
VARIABLES live, issued, expires, size, now, uses, foreign, stale
vars == <<live, issued, expires, size, now, uses, foreign, stale>>
Init == /\ live = {} /\ issued = {} /\ now = 0
        /\ expires = [t \in Tokens |-> 0] /\ size = [t \in Tokens |-> 0]
        /\ uses = [t \in Tokens |-> 0] /\ foreign = FALSE /\ stale = FALSE

Fresh == {t \in live : now < expires[t]}
Bytes(rows, sizes) == Cardinality(UNION {{<<t,i>> : i \in 1..sizes[t]} : t \in rows})
Fits(rows, sizes) ==
    /\ Cardinality(rows) <= 2 /\ Bytes(rows, sizes) <= 3
    /\ \A b \in Bindings : LET owned == {t \in rows : Owner[t] = b} IN
           Cardinality(owned) <= 1 /\ Bytes(owned, sizes) <= 2

Issue(t, n) ==
    /\ t \notin issued
    /\ SkipVerification \/ Owner[t] \in Verified
    /\ LET rows == Fresh \cup {t} IN
       LET sizes == [size EXCEPT ![t] = n] IN
       /\ IgnoreCapacity \/ Fits(rows, sizes)
       /\ live' = rows /\ size' = sizes
    /\ issued' = issued \cup {t} /\ expires' = [expires EXCEPT ![t] = now + 1]
    /\ UNCHANGED <<now, uses, foreign, stale>>

Consume(t, b, matches) ==
    /\ t \in live /\ (IgnoreBinding \/ Owner[t] = b)
    /\ live' = IF KeepToken THEN live ELSE live \ {t}
    /\ foreign' = (foreign \/ b # Owner[t])
    /\ LET dispatch == matches /\ (IgnoreExpiry \/ now < expires[t]) IN
       /\ uses' = IF dispatch THEN [uses EXCEPT ![t] = @ + 1] ELSE uses
       /\ stale' = (stale \/ (dispatch /\ now >= expires[t]))
    /\ UNCHANGED <<issued, expires, size, now>>

Sweep == /\ live' = Fresh /\ UNCHANGED <<issued, expires, size, now, uses, foreign, stale>>
Tick == /\ now < 2 /\ now' = now + 1 /\ UNCHANGED <<live, issued, expires, size, uses, foreign, stale>>
Next == (\E t \in Tokens, n \in 1..3 : Issue(t,n))
        \/ (\E t \in Tokens, b \in Bindings, matches \in BOOLEAN : Consume(t,b,matches))
        \/ Sweep \/ Tick
Spec == Init /\ [][Next]_vars

SingleUse == \A t \in Tokens : uses[t] <= 1
BindingIsolation == ~foreign
ExpiryRespected == ~stale
VerifiedOwners == \A t \in live : Owner[t] \in Verified
CapacityBound == Fits(live, size)
=============================================================================
