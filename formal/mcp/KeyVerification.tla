--------------------------- MODULE KeyVerification ---------------------------
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS Slots, MaxUnverified, CacheSize, PositiveTTL, NegativeTTL, Grace, LastTick,
          IgnoreSlots, IgnoreNegativeCache, IgnorePositiveCache, IgnoreCacheSize,
          DuplicateProbe, UseStartTime, IgnoreCrowd, DropTurn, FreePassedTurn
Keys == {"a", "b"}
Remove(cache,k) == SelectSeq(cache, LAMBDA entry : entry.key # k)

Until(cache,k) ==
    LET hits == {i \in DOMAIN cache : cache[i].key = k}
    IN IF hits = {} THEN 0 ELSE cache[CHOOSE i \in hits : TRUE].until

Remember(cache,k,until) ==
    LET rest == Remove(cache,k)
        kept == IF ~IgnoreCacheSize /\ Len(rest) >= CacheSize THEN Tail(rest) ELSE rest
    IN Append(kept, [key |-> k, until |-> until])

\* pending: the check of each key, whether its probe runs or waits for a turn, and how many requests wait for its verdict.
\* others, waiting: the checks of other keys whose probe runs, and those that wait. running: the slots the code counts as used.
VARIABLES now, pos, neg, pending, others, waiting, running, fault
vars == <<now, pos, neg, pending, others, waiting, running, fault>>
Idle == [started |-> 0, until |-> 0, probing |-> FALSE, requests |-> 0]
Init == /\ now = 1 /\ pos = <<>> /\ neg = <<>>
        /\ pending = [k \in Keys |-> Idle] /\ others = 0 /\ waiting = 0 /\ running = 0 /\ fault = "none"
Waits(k) == pending[k] # Idle /\ ~pending[k].probing
Probing == others + Cardinality({k \in Keys : pending[k].probing})
Unverified == others + waiting + pending["a"].requests + pending["b"].requests
Full == running >= Slots
Crowded == ~IgnoreCrowd /\ Unverified >= MaxUnverified
Within(until, clock) == until # 0 /\ clock < until + Grace
\* No verdict answers the request at once. In its grace period a key needs none while every slot is in use.
Unknown(k) == /\ IgnorePositiveCache \/ Until(pos,k) <= now
              /\ IgnoreNegativeCache \/ Until(neg,k) <= now
              /\ ~(Full /\ Within(Until(pos,k), now))

\* The first request for a key. It probes at once, or waits for a turn.
Start(k) ==
    /\ Unknown(k) /\ ~Crowded
    /\ DuplicateProbe \/ pending[k] = Idle
    /\ LET runs == IgnoreSlots \/ ~Full
       IN /\ pending' = [pending EXCEPT ![k] = [started |-> now, until |-> Until(pos,k),
                                                probing |-> runs, requests |-> @.requests + 1]]
          /\ running' = IF runs THEN running + 1 ELSE running
    /\ fault' = CASE Until(pos,k) > now -> "positive"
                  [] Until(neg,k) > now -> "negative"
                  [] pending[k] # Idle -> "duplicate"
                  [] OTHER -> "none"
    /\ UNCHANGED <<now, pos, neg, others, waiting>>

\* A further request for a key whose check runs or waits.
Join(k) ==
    /\ Unknown(k) /\ ~Crowded /\ pending[k] # Idle
    /\ pending' = [pending EXCEPT ![k].requests = @ + 1]
    /\ UNCHANGED <<now, pos, neg, others, waiting, running, fault>>

\* The end of a probe: its slot passes to a check that waits, or becomes free. checks and rest: what remains without that probe.
Release(checks, rest) ==
    LET passed == IF FreePassedTurn THEN running - 1 ELSE running
    IN \/ \E k \in Keys : /\ ~DropTurn /\ checks[k] # Idle /\ ~checks[k].probing
                          /\ pending' = [checks EXCEPT ![k].probing = TRUE]
                          /\ others' = rest /\ waiting' = waiting /\ running' = passed
       \/ /\ ~DropTurn /\ waiting > 0
          /\ pending' = checks /\ others' = rest + 1 /\ waiting' = waiting - 1 /\ running' = passed
       \/ /\ DropTurn \/ (waiting = 0 /\ \A k \in Keys : checks[k] = Idle \/ checks[k].probing)
          /\ pending' = checks /\ others' = rest /\ waiting' = waiting /\ running' = running - 1

Answered(k,reply) ==
    LET until == pending[k].until
        sampled == IF UseStartTime THEN pending[k].started ELSE now
    IN fault' = IF reply = "busy" /\ Within(until,sampled) /\ ~Within(until,now) THEN "stale" ELSE "none"

Finish(k,reply) ==
    /\ pending[k].probing /\ Release([pending EXCEPT ![k] = Idle], others)
    /\ pos' = CASE reply = "yes" -> Remember(pos,k,now + PositiveTTL)
               [] reply = "no" -> Remove(pos,k) [] OTHER -> pos
    /\ neg' = CASE reply = "no" -> Remember(neg,k,now + NegativeTTL)
               [] reply = "yes" -> Remove(neg,k) [] OTHER -> neg
    /\ Answered(k,reply) /\ UNCHANGED now

\* The wait for a turn has a deadline. The check then ends without a probe, like one that got no answer.
TimedOut(k) ==
    /\ Waits(k) /\ pending' = [pending EXCEPT ![k] = Idle]
    /\ Answered(k,"busy") /\ UNCHANGED <<now, pos, neg, others, waiting, running>>

OtherStart ==
    /\ ~Crowded
    /\ IF Full THEN waiting' = waiting + 1 /\ UNCHANGED <<others, running>>
               ELSE others' = others + 1 /\ running' = running + 1 /\ UNCHANGED waiting
    /\ UNCHANGED <<now,pos,neg,pending,fault>>
OtherFinish == /\ others > 0 /\ Release(pending, others - 1) /\ UNCHANGED <<now,pos,neg,fault>>
OtherTimedOut == /\ waiting > 0 /\ waiting' = waiting - 1 /\ UNCHANGED <<now,pos,neg,pending,others,running,fault>>
Tick == /\ now < LastTick /\ now' = now + 1 /\ UNCHANGED <<pos,neg,pending,others,waiting,running,fault>>
Next == (\E k \in Keys : Start(k) \/ Join(k) \/ TimedOut(k) \/ (\E r \in {"yes","no","busy"} : Finish(k,r)))
        \/ OtherStart \/ OtherFinish \/ OtherTimedOut \/ Tick
Spec == Init /\ [][Next]_vars

ProbeSlotBound == Probing <= Slots
\* Also the requests that repeat a key count, so a stranger leaves the other request slots free.
UnverifiedBound == Unverified <= MaxUnverified
\* A check waits only while every slot has a probe.
TurnsPassOn == (waiting > 0 \/ \E k \in Keys : Waits(k)) => Probing >= Slots
SingleFlight == fault # "duplicate"
PositiveCacheHit == fault # "positive"
NegativeCacheHit == fault # "negative"
GraceAtCompletion == fault # "stale"
VerdictCacheBound == /\ Len(pos) <= CacheSize /\ Len(neg) <= CacheSize
=============================================================================
