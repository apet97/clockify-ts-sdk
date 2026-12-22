--------------------------- MODULE AddonLifecycle ---------------------------
EXTENDS Naturals

CONSTANTS Slots, MaxInstallations, IgnoreTarget, RestoreSettings, IgnoreDeadline, EndAfterSend, AcceptFailedInstall

\* handling and failed belong to the current installation: its INSTALLED call waits for an answer, or its last answer was
\* an error or none. answered: the add-on answered INSTALLED of the current installation with success.
VARIABLES status, installation, valid, handling, failed, answered, pending, staleChange, settingsChange, revived, lateEnd
vars == <<status, installation, valid, handling, failed, answered, pending, staleChange, settingsChange, revived, lateEnd>>
States == {"ACTIVE", "INACTIVE", "DELETED"}
Events == {"INSTALLED", "DELETED", "SETTINGS_UPDATED", "STATUS_CHANGED"}
Idle == [event |-> "idle", target |-> 0]

\* closed: the installation token works from the answer to INSTALLED until the add-on is switched off or removed.
Works == valid /\ status = "ACTIVE" /\ ~handling /\ ~failed
Ends(event, value) == event = "DELETED" \/ (event = "STATUS_CHANGED" /\ value = "INACTIVE")

\* A new host is an add-on that was installed before.
Init ==
    /\ status = "ACTIVE" /\ installation = 1 /\ valid = TRUE
    /\ handling = FALSE /\ failed = FALSE /\ answered = TRUE
    /\ pending = [i \in Slots |-> Idle]
    /\ staleChange = FALSE /\ settingsChange = FALSE /\ revived = FALSE /\ lateEnd = FALSE

SentStatus(event, value) ==
    CASE event = "DELETED" -> IF EndAfterSend THEN status ELSE "DELETED"
      [] event = "STATUS_CHANGED" -> IF status = "DELETED" THEN status ELSE value
      [] event = "SETTINGS_UPDATED" -> IF RestoreSettings THEN "ACTIVE" ELSE status
      [] event = "INSTALLED" -> status

\* sendLifecycle: a removal and a status change count before the add-on hears of them. INSTALLED counts after its answer.
Dispatch(i, event, value) ==
    LET new == event = "INSTALLED" /\ (status = "DELETED" \/ ~valid)
    IN /\ pending[i] = Idle
       /\ new => installation < MaxInstallations
       /\ installation' = IF new THEN installation + 1 ELSE installation
       /\ valid' = (new \/ (valid /\ (event # "DELETED" \/ EndAfterSend)))
       /\ status' = SentStatus(event, value)
       /\ handling' = (handling \/ event = "INSTALLED")
       /\ failed' = (failed /\ event # "INSTALLED")
       /\ answered' = (answered /\ ~new)
       /\ pending' = [pending EXCEPT ![i] = [event |-> event, target |-> installation']]
       /\ settingsChange' = (settingsChange \/ (event = "SETTINGS_UPDATED" /\ status' # status))
       /\ revived' = (revived \/ (status = "DELETED" /\ status' # status))
       /\ lateEnd' = (lateEnd \/ (Ends(event, value) /\ Works'))
       /\ UNCHANGED staleChange

\* Only INSTALLED waits for the answer. The add-on can be removed before it answers.
Finish(i, ok) ==
    LET call == pending[i]
        current == call.target = installation
        own == call.event = "INSTALLED" /\ current
        installs == ok /\ ((own /\ valid) \/ (IgnoreTarget /\ call.event = "INSTALLED"))
    IN /\ call # Idle
       /\ status' = IF installs THEN "ACTIVE" ELSE status
       /\ handling' = (handling /\ ~own)
       /\ failed' = IF own THEN ~ok /\ ~AcceptFailedInstall ELSE failed
       /\ answered' = (answered \/ (installs /\ own))
       /\ staleChange' = (staleChange \/ (~current /\ status' # status))
       /\ revived' = (revived \/ (status = "DELETED" /\ status' # status /\ ~(own /\ valid /\ ok)))
       /\ pending' = [pending EXCEPT ![i] = Idle]
       /\ UNCHANGED <<installation, valid, settingsChange, lateEnd>>

\* A call without an answer ends as one that failed.
Timeout(i) == ~IgnoreDeadline /\ Finish(i, FALSE)

Expire ==
    /\ valid /\ valid' = FALSE
    /\ UNCHANGED <<status, installation, handling, failed, answered, pending, staleChange, settingsChange, revived, lateEnd>>

Next ==
    \/ \E i \in Slots, event \in Events, value \in {"ACTIVE", "INACTIVE"} : Dispatch(i, event, value)
    \/ \E i \in Slots, ok \in BOOLEAN : Finish(i, ok)
    \/ \E i \in Slots : Timeout(i)
    \/ Expire

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ status \in States /\ installation \in 1..MaxInstallations /\ valid \in BOOLEAN
    /\ handling \in BOOLEAN /\ failed \in BOOLEAN /\ answered \in BOOLEAN
StaleIgnored == ~staleChange
SettingsPreserveStatus == ~settingsChange
OnlyInstallRevives == ~revived
DispatchBounded == \A i \in Slots : pending[i] # Idle => ENABLED Timeout(i)
\* The token of an installation works only after the add-on answered its INSTALLED.
AccessNeedsAnswer == Works => answered
\* The token has ended before the add-on hears that it is switched off or removed.
AccessEndsFirst == ~lateEnd
=============================================================================
