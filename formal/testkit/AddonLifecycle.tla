--------------------------- MODULE AddonLifecycle ---------------------------
EXTENDS Naturals

CONSTANTS Slots, MaxInstallations, IgnoreTarget, RestoreSettings, IgnoreDeadline

VARIABLES status, installation, valid, pending, staleChange, settingsChange, revived
vars == <<status, installation, valid, pending, staleChange, settingsChange, revived>>
States == {"ACTIVE", "INACTIVE", "DELETED"}
Events == {"INSTALLED", "DELETED", "SETTINGS_UPDATED", "STATUS_CHANGED"}
Idle == [event |-> "idle", target |-> 0, value |-> "ACTIVE"]

Init ==
    /\ status = "ACTIVE" /\ installation = 1 /\ valid = TRUE
    /\ pending = [i \in Slots |-> Idle]
    /\ staleChange = FALSE /\ settingsChange = FALSE /\ revived = FALSE

Dispatch(i, event, value) ==
    /\ pending[i] = Idle
    /\ IF event = "INSTALLED" /\ (status = "DELETED" \/ ~valid)
       THEN /\ installation < MaxInstallations
            /\ installation' = installation + 1 /\ valid' = TRUE
       ELSE UNCHANGED <<installation, valid>>
    /\ pending' = [pending EXCEPT ![i] = [event |-> event, target |-> installation', value |-> value]]
    /\ UNCHANGED <<status, staleChange, settingsChange, revived>>

NextStatus(call) ==
    CASE call.event = "SETTINGS_UPDATED" -> IF RestoreSettings THEN "ACTIVE" ELSE status
      [] call.event = "STATUS_CHANGED" -> IF status = "DELETED" THEN status ELSE call.value
      [] call.event = "INSTALLED" -> IF valid /\ call.target = installation THEN "ACTIVE" ELSE status
      [] call.event = "DELETED" -> "DELETED"

Finish(i, ok) ==
    LET call == pending[i]
        current == call.target = installation
        apply == ok /\ (current \/ IgnoreTarget)
    IN /\ call # Idle
       /\ status' = IF apply THEN NextStatus(call) ELSE status
       /\ valid' = (valid /\ ~(apply /\ call.event = "DELETED"))
       /\ staleChange' = (staleChange \/ (~current /\ <<status', valid'>> # <<status, valid>>))
       /\ settingsChange' = (settingsChange \/ (call.event = "SETTINGS_UPDATED" /\ status' # status))
       /\ revived' = (revived \/ (status = "DELETED" /\ status' # status /\
                         ~(current /\ valid /\ ok /\ call.event = "INSTALLED")))
       /\ pending' = [pending EXCEPT ![i] = Idle]
       /\ UNCHANGED installation

Timeout(i) ==
    /\ ~IgnoreDeadline /\ pending[i] # Idle
    /\ pending' = [pending EXCEPT ![i] = Idle]
    /\ UNCHANGED <<status, installation, valid, staleChange, settingsChange, revived>>

Expire ==
    /\ valid /\ valid' = FALSE
    /\ UNCHANGED <<status, installation, pending, staleChange, settingsChange, revived>>

Next ==
    \/ \E i \in Slots, event \in Events, value \in {"ACTIVE", "INACTIVE"} : Dispatch(i, event, value)
    \/ \E i \in Slots, ok \in BOOLEAN : Finish(i, ok)
    \/ \E i \in Slots : Timeout(i)
    \/ Expire

Spec == Init /\ [][Next]_vars

TypeOK == status \in States /\ installation \in 1..MaxInstallations /\ valid \in BOOLEAN
StaleIgnored == ~staleChange
SettingsPreserveStatus == ~settingsChange
OnlyInstallRevives == ~revived
DispatchBounded == \A i \in Slots : pending[i] # Idle => ENABLED Timeout(i)
=============================================================================
