--------------------------- MODULE KeyVerification ---------------------------
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS Slots, CacheSize, PositiveTTL, NegativeTTL, Grace, LastTick,
          IgnoreSlots, IgnoreNegativeCache, IgnorePositiveCache, IgnoreCacheSize,
          DuplicateProbe, UseStartTime
Keys == {"a", "b"}
Remove(cache,k) == SelectSeq(cache, LAMBDA entry : entry.key # k)
Until(cache,k) ==
    LET hits == {i \in DOMAIN cache : cache[i].key = k}
    IN IF hits = {} THEN 0 ELSE cache[CHOOSE i \in hits : TRUE].until
Remember(cache,k,until) ==
    LET rest == Remove(cache,k)
        kept == IF ~IgnoreCacheSize /\ Len(rest) >= CacheSize THEN Tail(rest) ELSE rest
    IN Append(kept, [key |-> k, until |-> until])

VARIABLES now, pos, neg, pending, others, fault
vars == <<now, pos, neg, pending, others, fault>>
Idle == [started |-> 0, until |-> 0]
Init == /\ now = 1 /\ pos = <<>> /\ neg = <<>>
        /\ pending = [k \in Keys |-> Idle] /\ others = 0 /\ fault = "none"
Count == others + Cardinality({k \in Keys : pending[k] # Idle})
Within(until, clock) == until # 0 /\ clock < until + Grace

\* A fresh hit returns immediately; join an existing promise before testing
\* the global slot count. Both cases leave verifier state unchanged.
Start(k) ==
    /\ (IgnorePositiveCache \/ Until(pos,k) <= now) /\ (IgnoreNegativeCache \/ Until(neg,k) <= now)
    /\ (DuplicateProbe \/ pending[k] = Idle) /\ (IgnoreSlots \/ Count < Slots)
    /\ pending' = [pending EXCEPT ![k] = [started |-> now, until |-> Until(pos,k)]]
    /\ fault' = CASE Until(pos,k) > now -> "positive"
                  [] Until(neg,k) > now -> "negative"
                  [] pending[k] # Idle -> "duplicate"
                  [] OTHER -> "none"
    /\ UNCHANGED <<now, pos, neg, others>>

\* 200 and 401 replace opposing verdicts. On 429/503 keyVerifier uses the
\* captured freshUntil but reads the clock again after awaiting the probe.
Finish(k,reply) ==
    /\ pending[k] # Idle /\ pending' = [pending EXCEPT ![k] = Idle]
    /\ pos' = CASE reply = "yes" -> Remember(pos,k,now + PositiveTTL)
               [] reply = "no" -> Remove(pos,k) [] OTHER -> pos
    /\ neg' = CASE reply = "no" -> Remember(neg,k,now + NegativeTTL)
               [] reply = "yes" -> Remove(neg,k) [] OTHER -> neg
    /\ LET until == pending[k].until
           sampled == IF UseStartTime THEN pending[k].started ELSE now
       IN fault' = IF reply = "busy" /\ Within(until,sampled) /\ ~Within(until,now)
                   THEN "stale" ELSE "none"
    /\ UNCHANGED <<now, others>>

\* Additional distinct fingerprints can occupy the remaining real slots.
OtherStart == /\ Count < Slots /\ others' = others + 1 /\ UNCHANGED <<now,pos,neg,pending,fault>>
OtherFinish == /\ others > 0 /\ others' = others - 1 /\ UNCHANGED <<now,pos,neg,pending,fault>>
Tick == /\ now < LastTick /\ now' = now + 1 /\ UNCHANGED <<pos,neg,pending,others,fault>>
Next == (\E k \in Keys : Start(k) \/ (\E r \in {"yes","no","busy"} : Finish(k,r)))
        \/ OtherStart \/ OtherFinish \/ Tick
Spec == Init /\ [][Next]_vars

ProbeSlotBound == Count <= Slots
SingleFlight == fault # "duplicate"
PositiveCacheHit == fault # "positive"
NegativeCacheHit == fault # "negative"
GraceAtCompletion == fault # "stale"
VerdictCacheBound == /\ Len(pos) <= CacheSize /\ Len(neg) <= CacheSize
=============================================================================
