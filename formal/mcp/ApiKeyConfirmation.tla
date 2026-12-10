------------------------ MODULE ApiKeyConfirmation ------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS KeepToken, IgnoreBinding, IgnoreExpiry, IgnoreCapacity, SkipVerification,
          UnboundedGrace, AcceptNegative, EvictLight, WorkspaceQuota, RefuseAtCapacity,
          PreferFewerBytes, EvictNewest, IgnoreScope, KeepMismatch, AdmitHeavy, RevealForeign, RetryUnavailable,
          RememberConsumed, RememberUnbound, ForgetPruned, UnboundedMemory

Binding == << <<"a","x">>, <<"a","y">>, <<"b","x">>, <<"a","x">>, <<"c","x">>, <<"c","y">>, <<"a","y">> >>
Size == <<1, 2, 2, 2, 2, 3, 2>>
Tokens == DOMAIN Binding
Keys == {"a","b","c"}
Bindings == Keys \X {"x","y"}
Owner(t) == Binding[t][1]
Owned(rows,k) == {t \in rows : Owner(t) = k}
Bytes(rows) == Cardinality(UNION {{<<t,i>> : i \in 1..Size[t]} : t \in rows})
GlobalFits(rows) == Cardinality(rows) <= 3 /\ Bytes(rows) <= 5
QuotaFits(rows) == Cardinality(rows) <= 2 /\ Bytes(rows) <= 3
Heaviest(rows,k) == \A other \in Keys : Cardinality(Owned(rows,k)) >= Cardinality(Owned(rows,other))

RECURSIVE MakeRoom(_, _)

MakeRoom(rows,t) ==
    IF GlobalFits(rows \cup {t}) \/ IgnoreCapacity THEN [kept |-> rows, fair |-> TRUE]
    ELSE LET holders == {k \in Keys : Owned(rows,k) # {}}
             lighter == {k \in holders : ~Heaviest(rows,k)}
             leaders == {k \in holders : Heaviest(rows,k)}
             byBytes == {h \in leaders : \A peer \in leaders : Bytes(Owned(rows,h)) >= Bytes(Owned(rows,peer))}
             k == IF EvictLight /\ lighter # {} THEN CHOOSE h \in lighter : TRUE
                  ELSE IF PreferFewerBytes /\ leaders \ byBytes # {} THEN CHOOSE h \in leaders \ byBytes : TRUE
                  ELSE CHOOSE h \in byBytes : TRUE
             victim == CHOOSE v \in Owned(rows,k) : \A w \in Owned(rows,k) : IF EvictNewest THEN v >= w ELSE v <= w
             rest == MakeRoom(rows \ {victim}, t)
         IN [kept |-> rest.kept, fair |-> k \in byBytes /\ (\A w \in Owned(rows,k) : victim <= w) /\ rest.fair]

\* remembered: the expired keys pruneExpired deleted unused (expiredKeys). A key holds the binding, so only that
\* binding's consume finds one, and that consume forgets it. The memory keeps the maxEntries newest (3 here, the
\* entry count of GlobalFits). Every live token expires at the same Tick and tokens are issued in increasing order,
\* so pruning order is token order and the oldest key is the smallest token.
Remember(rows) == IF UnboundedMemory THEN rows ELSE {t \in rows : Cardinality({u \in rows : u > t}) < 3}

VARIABLES live, expired, lastToken, used, now, lastSuccess, violations, remembered
vars == <<live, expired, lastToken, used, now, lastSuccess, violations, remembered>>
Init == /\ live = {} /\ expired = {} /\ lastToken = 0 /\ used = {}
        /\ now = 1 /\ lastSuccess = [k \in Keys |-> 0] /\ violations = {} /\ remembered = {}
Flag(condition, name) == IF condition THEN {name} ELSE {}

Request(t, probe, preview) ==
    LET k == Owner(t)
        last == lastSuccess[k]
        fresh == last # 0 /\ now < last + 1
        verdict == IF fresh THEN "cached" ELSE probe
        good == verdict \in {"yes","cached"}
        grace == verdict = "busy" /\ last # 0 /\ (UnboundedGrace \/ now < last + 2)
        admit == good \/ grace \/ SkipVerification \/ (AcceptNegative /\ verdict = "no")
        rows == live \ expired
        owned == IF WorkspaceQuota THEN {v \in rows : Binding[v] = Binding[t]} ELSE Owned(rows,k)
        full == ~QuotaFits(owned \cup {t})
        pressure == ~GlobalFits(rows \cup {t})
        refuse == ~IgnoreCapacity /\ (full \/ (pressure /\ (RefuseAtCapacity \/ (~AdmitHeavy /\ Heaviest(rows,k)))))
        issue == preview /\ admit /\ ~refuse
        room == IF issue THEN MakeRoom(rows,t) ELSE [kept |-> rows, fair |-> TRUE]
    IN /\ preview => t > lastToken
       /\ lastSuccess' = CASE verdict = "yes" -> [lastSuccess EXCEPT ![k] = now]
                          [] verdict = "no" -> [lastSuccess EXCEPT ![k] = 0]
                          [] OTHER -> lastSuccess
       /\ lastToken' = IF issue THEN t ELSE lastToken
       /\ live' = IF issue THEN room.kept \cup {t} ELSE IF preview /\ admit THEN rows ELSE live
       /\ expired' = IF preview /\ admit THEN {} ELSE expired
       /\ remembered' = IF preview /\ admit THEN Remember(remembered \cup (live \cap expired)) ELSE remembered
       /\ violations' = violations
           \cup Flag(admit /\ ~good /\ last = 0, "unverified")
           \cup Flag(admit /\ verdict = "busy" /\ last # 0 /\ now >= last + 2, "grace")
           \cup Flag(admit /\ verdict = "no", "negative")
           \cup Flag(preview /\ admit /\ refuse /\ QuotaFits(Owned(rows,k) \cup {t}) /\ ~Heaviest(rows,k), "refusal")
           \cup Flag(issue /\ pressure /\ Heaviest(rows,k), "heavy")
           \cup Flag(~room.fair, "eviction")
       /\ UNCHANGED <<now, used>>

Consume(t,b,matches) ==
    LET owner == t \in live /\ Binding[t] = b
        found == t \in live /\ (owner \/ IgnoreBinding)
        ownPruned == t \in remembered /\ Binding[t] = b
        recalled == ~found /\ ~ForgetPruned /\ t \in remembered /\ (Binding[t] = b \/ RememberUnbound)
        reason == IF ~found THEN IF RevealForeign /\ t \in live THEN "foreign"
                                ELSE IF recalled THEN "expired" ELSE "unavailable"
                  ELSE IF t \in expired /\ ~IgnoreExpiry THEN "expired"
                  ELSE IF ~matches /\ ~IgnoreScope THEN "scope_mismatch" ELSE "verified"
        dispatch == reason = "verified"
        next == IF reason = "unavailable" /\ ~RetryUnavailable THEN "read_back"
                ELSE IF dispatch THEN "execute" ELSE "preview"
    IN /\ live' = IF ~found \/ KeepToken \/ (KeepMismatch /\ ~matches) THEN live ELSE live \ {t}
       /\ expired' = expired \ (live \ live')
       /\ used' = IF dispatch THEN used \cup {t} ELSE used
       /\ remembered' = Remember((IF recalled THEN remembered \ {t} ELSE remembered)
                                  \cup (IF RememberConsumed /\ t \in live \ live' THEN {t} ELSE {}))
       /\ violations' = violations \cup Flag(dispatch /\ t \in used, "replay")
            \cup Flag(dispatch /\ ~matches, "scope") \cup Flag(found /\ ~matches /\ t \in live', "keptMismatch")
            \cup Flag(found /\ ~owner, "foreign") \cup Flag(dispatch /\ t \in expired, "expiry")
            \* Only the owner's own token that expired unused, resident or remembered after pruning, may say
            \* expired; every other unknown token reads alike and is sent to a read-back. A fresh preview is
            \* never offered for a token that executed, which would invite the same write again.
            \cup Flag(~owner /\ ~ownPruned /\ (reason # "unavailable" \/ next # "read_back"), "unsafeRecovery")
            \cup Flag(owner /\ t \in expired /\ reason # "expired", "unsafeRecovery")
            \cup Flag(ownPruned /\ reason # "expired", "unsafeRecovery")
            \cup Flag(next = "preview" /\ t \in used, "unsafeRecovery")
            \cup Flag(owner /\ t \notin expired /\ ~matches /\ reason # "scope_mismatch", "unsafeRecovery")
       /\ UNCHANGED <<now, lastToken, lastSuccess>>

Sweep == /\ live' = live \ expired /\ expired' = {} /\ remembered' = Remember(remembered \cup (live \cap expired))
         /\ UNCHANGED <<now,lastToken,lastSuccess,used,violations>>
Forget(k) == /\ lastSuccess[k] # 0 /\ lastSuccess' = [lastSuccess EXCEPT ![k] = 0]
             /\ UNCHANGED <<live,expired,lastToken,used,now,violations,remembered>>
Tick == /\ now < 3 /\ now' = now + 1 /\ expired' = live
        /\ UNCHANGED <<live,lastToken,lastSuccess,used,violations,remembered>>
Next == (\E t \in Tokens, p \in {"yes","no","busy"}, preview \in BOOLEAN : Request(t,p,preview))
        \/ (\E t \in Tokens, b \in Bindings, m \in BOOLEAN : Consume(t,b,m)) \/ Sweep \/ Tick \/ (\E k \in Keys : Forget(k))
Spec == Init /\ [][Next]_vars

ConfirmationRecovery == "unsafeRecovery" \notin violations
VerifiedOwners == "unverified" \notin violations
StaleAdmissionBound == "grace" \notin violations
NegativeDenied == "negative" \notin violations
ScopeRespected == "scope" \notin violations
WrongCallBurnsToken == "keptMismatch" \notin violations
OnlyLighterMayDisplace == "heavy" \notin violations
FairRefusal == "refusal" \notin violations
HeaviestEviction == "eviction" \notin violations
SingleUse == "replay" \notin violations
BindingIsolation == "foreign" \notin violations
ExpiryRespected == "expiry" \notin violations
CapacityBound == GlobalFits(live)
ExpiredMemoryBound == Cardinality(remembered) <= 3
KeyQuota == \A k \in Keys : QuotaFits(Owned(live,k))
=============================================================================
