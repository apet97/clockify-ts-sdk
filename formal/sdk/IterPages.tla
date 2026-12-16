------------------------------- MODULE IterPages -------------------------------
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS StartPages, CallerLimits, HistoryCap, Fingerprints,
          YieldSkipped, AdjacentOnly, NotifySafety, UnboundedSeen,
          EvictNewest, WrongFirstSeen, ExtraRequest

VARIABLES phase, page, startPage, limit, limitKind, historyCap,
          seen, accepted, truncatedNotified, failure, requests, response

settings == <<startPage, limit, limitKind, historyCap>>
vars == <<phase, page, settings, seen, accepted, truncatedNotified, failure, requests, response>>
Terminal == {"complete", "incomplete", "truncated", "cancelled"}
Anonymous == "anonymous"
NoFailure == [kind |-> "none"]
NoResponse == [issue |-> "none", identity |-> Anonymous, more |-> FALSE]

\* Absent or matching page numbers are equivalent. A skip takes priority
\* over any fingerprint check. Empty pages with Last-Page false claim more.
Responses ==
    [issue : {"valid"}, identity : Fingerprints \cup {Anonymous}, more : BOOLEAN]
    \cup [issue : {"mismatch", "malformed", "emptyMore"}, identity : {Anonymous}, more : {TRUE}]

Init ==
    /\ startPage \in StartPages /\ page = startPage
    /\ historyCap = HistoryCap
    /\ limitKind \in {"safety", "caller"}
    /\ limit \in IF limitKind = "caller" THEN CallerLimits ELSE {HistoryCap}
    /\ phase = "ready" /\ requests = 0 /\ response = NoResponse
    /\ seen = [f \in {} |-> 0] /\ accepted = <<>>
    /\ truncatedNotified = FALSE /\ failure = NoFailure

Read ==
    /\ phase = "ready" /\ (page - startPage < limit \/ ExtraRequest)
    /\ requests' = requests + 1 /\ response' \in Responses
    /\ phase' = "check"
    /\ UNCHANGED <<settings, page, seen, accepted, truncatedNotified, failure>>

Skipped == response.issue # "valid"
Identity == IF DOMAIN seen # {} \/ response.more THEN response.identity ELSE Anonymous
Repeated == Identity \in DOMAIN seen /\ (~AdjacentOnly \/ seen[Identity] = page - 1)

Reject(reason) ==
    /\ phase' = "incomplete" /\ failure' = reason
    /\ UNCHANGED <<settings, page, seen, accepted, truncatedNotified, requests, response>>

Skip ==
    /\ phase = "check" /\ Skipped /\ ~YieldSkipped
    /\ Reject([kind |-> "skipped-page", page |-> page])

Repeat ==
    /\ phase = "check" /\ ~Skipped /\ Repeated
    /\ Reject([kind |-> "repeated-page", page |-> page,
               firstSeenAt |-> IF WrongFirstSeen THEN page - 1 ELSE seen[Identity]])

\* Page numbers strictly increase. The oldest retained fingerprint has
\* the least page number, even when anonymous pages intervene.
Victim ==
    CHOOSE f \in DOMAIN seen :
        \A other \in DOMAIN seen :
            IF EvictNewest THEN seen[f] >= seen[other] ELSE seen[f] <= seen[other]

Remember ==
    LET keys == IF ~UnboundedSeen /\ Cardinality(DOMAIN seen) >= historyCap
                THEN DOMAIN seen \ {Victim} ELSE DOMAIN seen
    IN [f \in keys \cup {Identity} |-> IF f = Identity THEN page ELSE seen[f]]

Accept ==
    /\ phase = "check" /\ (~Skipped \/ YieldSkipped) /\ ~Repeated
    /\ seen' = IF Identity = Anonymous THEN seen ELSE Remember
    /\ accepted' = Append(accepted, [number |-> page, identity |-> Identity, issue |-> response.issue])
    /\ phase' = "yielded"
    /\ UNCHANGED <<settings, page, requests, response, failure, truncatedNotified>>

Complete ==
    /\ phase = "yielded" /\ ~response.more
    /\ phase' = "complete"
    /\ UNCHANGED <<settings, page, seen, accepted, truncatedNotified, failure, requests, response>>

Advance ==
    /\ phase = "yielded" /\ response.more
    /\ (page - startPage + 1 < limit \/ (ExtraRequest /\ requests = limit))
    /\ page' = page + 1 /\ phase' = "ready" /\ response' = NoResponse
    /\ UNCHANGED <<settings, seen, accepted, truncatedNotified, failure, requests>>

Exhausted == phase = "yielded" /\ response.more /\ page - startPage + 1 = limit

Truncate ==
    /\ Exhausted /\ limitKind = "caller"
    /\ phase' = "truncated" /\ truncatedNotified' = TRUE
    /\ UNCHANGED <<settings, page, seen, accepted, failure, requests, response>>

PageLimit ==
    /\ Exhausted /\ limitKind = "safety"
    /\ phase' = "incomplete" /\ failure' = [kind |-> "page-limit", limit |-> limit]
    /\ truncatedNotified' = NotifySafety
    /\ UNCHANGED <<settings, page, seen, accepted, requests, response>>

Cancel ==
    /\ (phase = "yielded" \/ (phase = "ready" /\ requests = 0))
    /\ phase' = "cancelled"
    /\ UNCHANGED <<settings, page, seen, accepted, truncatedNotified, failure, requests, response>>

Next ==
    \/ Read \/ Skip \/ Repeat \/ Accept \/ Complete \/ Advance \/ Truncate \/ PageLimit \/ Cancel
    \/ (phase \in Terminal /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

\* The accepted sequence is a trace for the invariants. Reconstruct the
\* retained window from it independently of the implementation's map.
Identified == SelectSeq(accepted, LAMBDA item : item.identity # Anonymous)
Window == {i \in DOMAIN Identified : i + historyCap > Len(Identified)}

TypeOK ==
    /\ phase \in Terminal \cup {"ready", "check", "yielded"}
    /\ limitKind \in {"caller", "safety"} /\ limit > 0 /\ startPage > 0 /\ historyCap > 0
    /\ DOMAIN seen \subseteq Fingerprints /\ Anonymous \notin Fingerprints
    /\ response \in Responses \cup {NoResponse}
    /\ truncatedNotified \in BOOLEAN
    /\ failure.kind \in {"none", "skipped-page", "repeated-page", "page-limit"}

AcceptedPagesConsecutive ==
    \A i \in DOMAIN accepted : accepted[i].number = startPage + i - 1

SkippedNeverYielded ==
    /\ \A i \in DOMAIN accepted : accepted[i].issue = "valid"
    /\ failure.kind = "skipped-page" => failure.page = page /\ Len(accepted) + 1 = requests

RepeatedNeverAccepted ==
    \A i, j \in DOMAIN Identified :
        i < j /\ j <= i + historyCap => Identified[i].identity # Identified[j].identity

FirstSeenAccurate ==
    failure.kind = "repeated-page" =>
        /\ Len(accepted) + 1 = requests /\ failure.page = page
        /\ \E i \in Window : Identified[i].identity = response.identity
                              /\ Identified[i].number = failure.firstSeenAt

SafeLimitNeverNotifiesTruncated == limitKind = "safety" => ~truncatedNotified

EndIsTruthful ==
    /\ (phase = "incomplete") = (failure.kind # "none")
    /\ (phase = "truncated") = truncatedNotified
    /\ phase = "complete" => ~response.more /\ Len(accepted) = requests
    /\ phase = "truncated" => limitKind = "caller" /\ response.more /\ requests = limit
    /\ failure.kind = "page-limit" =>
         limitKind = "safety" /\ response.more /\ requests = limit /\ failure.limit = limit

RequestsWithinLimit ==
    /\ Len(accepted) <= requests /\ requests <= limit
    /\ phase = "check" => page = startPage + requests - 1

SeenBounded == Cardinality(DOMAIN seen) <= historyCap

SeenIsFIFO ==
    /\ DOMAIN seen = {Identified[i].identity : i \in Window}
    /\ \A i \in Window : seen[Identified[i].identity] = Identified[i].number
=============================================================================
