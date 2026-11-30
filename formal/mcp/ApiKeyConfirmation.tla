------------------------ MODULE ApiKeyConfirmation ------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS KeepToken, IgnoreBinding, IgnoreExpiry, IgnoreCapacity, SkipVerification,
          UnboundedGrace, AcceptNegative, EvictLight, WorkspaceQuota, RefuseAtCapacity,
          PreferFewerBytes, EvictNewest, IgnoreScope, KeepMismatch, AdmitHeavy, RevealForeign, RetryUnavailable

\* Token numbers encode insertion order. A request can choose any later fresh
\* number, or just read. Two workspaces per key share a quota. Token sizes and
\* quotas are scaled down. Each token lives one tick; positive TTL and grace
\* each last one tick. A zero last-success denotes no usable positive verdict.
Binding == << <<"a","x">>, <<"a","y">>, <<"b","x">>, <<"a","x">>, <<"c","x">>, <<"c","y">>, <<"a","y">> >>
\* Three size-two tokens exceed the global byte cap before the entry cap;
\* two size-two previews of a across x and y likewise exceed its byte quota.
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

\* makeRoom decides eligibility once, then re-selects a heaviest holder for
\* each deletion. Equal counts prefer more bytes. Tokens of each holder
\* are ordered by insertion. All deletions and insertion are atomic.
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

VARIABLES live, expired, lastToken, used, now, lastSuccess, violations
vars == <<live, expired, lastToken, used, now, lastSuccess, violations>>
Init == /\ live = {} /\ expired = {} /\ lastToken = 0 /\ used = {}
        /\ now = 1 /\ lastSuccess = [k \in Keys |-> 0] /\ violations = {}
Flag(condition, name) == IF condition THEN {name} ELSE {}

\* keyVerifier: "no" covers both a probe 401 and its short-lived cached
\* result. "busy" covers exhausted slots and inconclusive probe replies.
\* Time is sampled at the admission decision, after any pending probe.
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
        reason == IF ~found THEN IF RevealForeign /\ t \in live THEN "foreign" ELSE "unavailable"
                  ELSE IF t \in expired /\ ~IgnoreExpiry THEN "expired"
                  ELSE IF ~matches /\ ~IgnoreScope THEN "scope_mismatch" ELSE "verified"
        dispatch == reason = "verified"
        next == IF reason = "unavailable" /\ ~RetryUnavailable THEN "read_back"
                ELSE IF dispatch THEN "execute" ELSE "preview"
    IN /\ live' = IF ~found \/ KeepToken \/ (KeepMismatch /\ ~matches) THEN live ELSE live \ {t}
       /\ expired' = expired \ (live \ live')
       /\ used' = IF dispatch THEN used \cup {t} ELSE used
       /\ violations' = violations \cup Flag(dispatch /\ t \in used, "replay")
            \cup Flag(dispatch /\ ~matches, "scope") \cup Flag(found /\ ~matches /\ t \in live', "keptMismatch")
            \cup Flag(found /\ ~owner, "foreign") \cup Flag(dispatch /\ t \in expired, "expiry")
            \cup Flag(~owner /\ (reason # "unavailable" \/ next # "read_back"), "unsafeRecovery")
            \cup Flag(owner /\ t \in expired /\ reason # "expired", "unsafeRecovery")
            \cup Flag(owner /\ t \notin expired /\ ~matches /\ reason # "scope_mismatch", "unsafeRecovery")
       /\ UNCHANGED <<now, lastToken, lastSuccess>>

Sweep == /\ live' = live \ expired /\ expired' = {} /\ UNCHANGED <<now,lastToken,lastSuccess,used,violations>>
\* An unrelated successful probe may evict a cached positive verdict.
Forget(k) == /\ lastSuccess[k] # 0 /\ lastSuccess' = [lastSuccess EXCEPT ![k] = 0]
             /\ UNCHANGED <<live,expired,lastToken,used,now,violations>>
Tick == /\ now < 3 /\ now' = now + 1 /\ expired' = live /\ UNCHANGED <<live,lastToken,lastSuccess,used,violations>>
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
KeyQuota == \A k \in Keys : QuotaFits(Owned(live,k))
=============================================================================
