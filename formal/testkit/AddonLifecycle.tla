--------------------------- MODULE AddonLifecycle ---------------------------
EXTENDS Naturals

CONSTANTS
    Slots,               \* the lifecycle calls that can be open at the same time
    MaxInstallations,
    \* The broken variants. The code has none of them.
    IgnoreTarget,        \* the answer for an older installation counts for the current one
    RestoreSettings,     \* SETTINGS_UPDATED switches the add-on on
    IgnoreDeadline,      \* a call without an answer never ends
    EndAfterSend,        \* a removal does not count before the add-on hears of it
    AcceptFailedInstall, \* an error answer to INSTALLED opens the tokens too
    JudgeCurrent,        \* the current installation decides about every token, and not the token's own
    FirstAnswerOpens,    \* one answer opens the tokens while another INSTALLED still waits for its answer
    AnswerUndoesEnd,     \* the answer to INSTALLED switches on an add-on that was switched off during the call
    IgnoreRemovedStatus, \* the status INACTIVE closes the tokens, and DELETED does not
    NeverOpens           \* no answer to INSTALLED switches the add-on on

Installations == 1..MaxInstallations
States == {"ACTIVE", "INACTIVE", "DELETED"}
Events == {"INSTALLED", "DELETED", "SETTINGS_UPDATED", "STATUS_CHANGED"}
Idle == [event |-> "idle", target |-> 0, off |-> FALSE]

VARIABLES
    status, installation,   \* the status of the add-on, and its current installation
    expired,                \* whether the installation token of the current installation has expired
    calls, failed, removed, \* for each installation: its open INSTALLED calls, whether the last one failed, and whether it was removed
    pending,                \* the open calls. off: INACTIVE is the last status that was sent during this INSTALLED
    \* The code has none of these. Only the properties read them.
    answered,               \* for each installation: whether the add-on answered its last finished INSTALLED with success
    ended,                  \* whether the last INSTALLED, DELETED or STATUS_CHANGED that was sent ends the access
    staleChange, settingsChange, revived, unopened
code == <<status, installation, expired, calls, failed, removed, pending>>
vars == <<code, answered, ended, staleChange, settingsChange, revived, unopened>>

\* The opposite of closed, for a token of installation n that has not expired: its installation token or a user token. A page can be
\* opened at any time, so a user token can live longer than the installation token.
Works(n) ==
    LET own == IF JudgeCurrent THEN installation ELSE n
    IN /\ n <= installation
       /\ calls[own] = 0 /\ ~removed[own] /\ ~failed[own] /\ own = installation
       /\ status = "ACTIVE" \/ (IgnoreRemovedStatus /\ status = "DELETED")
Working == {n \in Installations : Works(n)}

\* A new host is an add-on that was installed before.
Init ==
    /\ status = "ACTIVE" /\ installation = 1 /\ expired = FALSE
    /\ calls = [n \in Installations |-> 0]
    /\ failed = [n \in Installations |-> FALSE] /\ removed = [n \in Installations |-> FALSE]
    /\ pending = [i \in Slots |-> Idle]
    /\ answered = [n \in Installations |-> n = 1] /\ ended = FALSE
    /\ staleChange = FALSE /\ settingsChange = FALSE /\ revived = FALSE /\ unopened = FALSE

SentStatus(event, value) ==
    CASE event = "DELETED" -> IF EndAfterSend THEN status ELSE "DELETED"
      [] event = "STATUS_CHANGED" -> IF status = "DELETED" THEN status ELSE value
      [] event = "SETTINGS_UPDATED" -> IF RestoreSettings THEN "ACTIVE" ELSE status
      [] event = "INSTALLED" -> status

\* sendLifecycle up to the request. A removal and a status change count before the add-on hears of them.
Dispatch(i, event, value) ==
    LET install == event = "INSTALLED"
        new == install /\ (status = "DELETED" \/ expired)
        n == IF new THEN installation + 1 ELSE installation
    IN /\ pending[i] = Idle
       /\ new => installation < MaxInstallations
       /\ installation' = n /\ expired' = (expired /\ ~new)
       /\ status' = SentStatus(event, value)
       /\ calls' = IF install THEN [calls EXCEPT ![n] = @ + 1] ELSE calls
       /\ failed' = IF install THEN [failed EXCEPT ![n] = FALSE] ELSE failed
       /\ removed' = IF event = "DELETED" /\ ~EndAfterSend THEN [removed EXCEPT ![n] = TRUE] ELSE removed
       /\ pending' = [j \in Slots |->
            IF j = i THEN [event |-> event, target |-> n, off |-> FALSE]
            ELSE IF event = "STATUS_CHANGED" /\ pending[j].event = "INSTALLED" /\ pending[j].target = n
                 THEN [pending[j] EXCEPT !.off = (value = "INACTIVE")]
            ELSE pending[j]]
       /\ ended' = CASE event = "SETTINGS_UPDATED" -> ended
                     [] event = "STATUS_CHANGED" -> value = "INACTIVE"
                     [] OTHER -> event = "DELETED"
       /\ settingsChange' = (settingsChange \/ (event = "SETTINGS_UPDATED" /\ status' # status))
       /\ revived' = (revived \/ (status = "DELETED" /\ status' # status))
       /\ UNCHANGED <<answered, staleChange, unopened>>

\* The end of a call. Only a success of INSTALLED counts, for the installation that it was sent for. It does not undo a later INACTIVE.
Finish(i, ok) ==
    LET call == pending[i]
        n == call.target
        install == call.event = "INSTALLED"
        current == n = installation
        counts == ok /\ install /\ current /\ ~removed[n] /\ ~expired
    IN /\ call # Idle
       /\ status' = IF ~(counts /\ ~NeverOpens) /\ ~(ok /\ install /\ IgnoreTarget) THEN status
                    ELSE IF ~call.off \/ AnswerUndoesEnd THEN "ACTIVE"
                    ELSE IF status = "DELETED" THEN "INACTIVE" ELSE status
       /\ calls' = IF install THEN [calls EXCEPT ![n] = IF FirstAnswerOpens THEN 0 ELSE @ - 1] ELSE calls
       /\ failed' = IF install THEN [failed EXCEPT ![n] = ~ok /\ ~AcceptFailedInstall] ELSE failed
       /\ answered' = IF install THEN [answered EXCEPT ![n] = ok] ELSE answered
       /\ pending' = [pending EXCEPT ![i] = Idle]
       /\ UNCHANGED <<installation, expired, removed, ended, settingsChange>>
       /\ staleChange' = (staleChange \/ (~current /\ status' # status))
       /\ revived' = (revived \/ (status = "DELETED" /\ status' # status /\ ~counts))
       /\ unopened' = (unopened \/ (counts /\ ~call.off /\ calls'[n] = 0 /\ (installation \notin Working)'))

\* A call without an answer ends like one that failed.
Timeout(i) == ~IgnoreDeadline /\ Finish(i, FALSE)

Expire ==
    /\ ~expired /\ expired' = TRUE
    /\ UNCHANGED <<status, installation, calls, failed, removed, pending, answered, ended, staleChange, settingsChange, revived, unopened>>

Next ==
    \/ \E i \in Slots, event \in Events, value \in {"ACTIVE", "INACTIVE"} : Dispatch(i, event, value)
    \/ \E i \in Slots, ok \in BOOLEAN : Finish(i, ok)
    \/ \E i \in Slots : Timeout(i)
    \/ Expire

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ status \in States /\ installation \in Installations /\ expired \in BOOLEAN
    /\ calls \in [Installations -> Nat]
    /\ {failed, removed, answered} \subseteq [Installations -> BOOLEAN]
    /\ pending \in [Slots -> [event : Events \cup {"idle"}, target : Installations \cup {0}, off : BOOLEAN]]
    /\ ended \in BOOLEAN
StaleIgnored == ~staleChange
SettingsPreserveStatus == ~settingsChange
OnlyInstallRevives == ~revived
DispatchBounded == \A i \in Slots : pending[i] # Idle => ENABLED Timeout(i)

\* These are about the tokens of every installation, and not only of the current one.
OnlyCurrentWorks == Working \subseteq {installation}
OnlyActiveWorks == Working # {} => status = "ACTIVE"
AccessNeedsAnswer == \A n \in Working : answered[n]
AccessWaits == \A n \in Working, i \in Slots : pending[i].event = "INSTALLED" => pending[i].target # n
\* The access has ended before the add-on hears that it is switched off or removed, and no answer to an older call brings it back.
AccessEndsFirst == ended => Working = {}
\* The other direction: a success opens the tokens, when no end was sent during the call and no other INSTALLED waits.
SuccessOpens == ~unopened
=============================================================================
