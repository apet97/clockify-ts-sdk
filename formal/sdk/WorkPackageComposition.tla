------------------------- MODULE WorkPackageComposition -------------------------
EXTENDS Integers, FiniteSets, Sequences, TLC

CONSTANTS
    Required,
    AmbiguousErrors,
    UndoChoices,
    REVERT_F3,
    MUT_SkipRollback,
    MUT_DropNoUndoWarning,
    MUT_UndoReused,
    MUT_OkDropsPossiblyCommitted,
    MUT_ClassifierThrowEscapes

\* The client, the project and the task are required, a tag is best effort. Beside a project_id there is no client step.
McpWorkPackageSteps == <<{TRUE}, {TRUE}, {TRUE}, {FALSE}>>

N == Len(Required)
Steps == 1..N

RunOutcomes == {"reuse", "created", "failDefinite"}
               \cup (IF AmbiguousErrors THEN {"failAmbiguous"} ELSE {})

VARIABLES
    i,
    phase,
    exists,
    reusedGone,
    undos,
    unrollbackable,
    ambiguous,
    okWarned,
    rbIndex,
    rbWarnings,
    status

vars == <<i, phase, exists, reusedGone, undos, unrollbackable, ambiguous, okWarned, rbIndex, rbWarnings, status>>

Init ==
    /\ i = 1 /\ phase = "run"
    /\ exists = [k \in Steps |-> FALSE]
    /\ reusedGone = FALSE
    /\ undos = <<>> /\ unrollbackable = {} /\ ambiguous = {} /\ okWarned = {}
    /\ rbIndex = 0 /\ rbWarnings = 0 /\ status = "running"

RunStep ==
    /\ phase = "run" /\ i <= N
    /\ \E o \in RunOutcomes :
       CASE o = "reuse" ->
              /\ undos' = IF MUT_UndoReused THEN Append(undos, -i) ELSE undos
              /\ i' = i + 1
              /\ UNCHANGED <<phase, exists, unrollbackable, ambiguous, okWarned, rbIndex, status>>
         [] o = "created" ->
              /\ exists' = [exists EXCEPT ![i] = TRUE]
              /\ \E hasUndo \in UndoChoices :
                   IF hasUndo THEN /\ undos' = Append(undos, i) /\ UNCHANGED unrollbackable
                   ELSE /\ unrollbackable' = unrollbackable \cup {i} /\ UNCHANGED undos
              /\ i' = i + 1
              /\ UNCHANGED <<phase, ambiguous, okWarned, rbIndex, status>>
         [] o \in {"failDefinite", "failAmbiguous"} ->
              /\ \E appliedAnyway \in (IF o = "failAmbiguous" THEN BOOLEAN ELSE {FALSE}) :
                   exists' = [exists EXCEPT ![i] = appliedAnyway]
              /\ ambiguous' = IF o = "failAmbiguous" THEN ambiguous \cup {i} ELSE ambiguous
              /\ \E escapes \in (IF o = "failAmbiguous" /\ MUT_ClassifierThrowEscapes
                                 THEN BOOLEAN ELSE {FALSE}) :
                   IF escapes
                     THEN /\ phase' = "done" /\ status' = "escaped"
                          /\ UNCHANGED <<i, okWarned, rbIndex>>
                   ELSE \E must \in Required[i] :
                        IF must
                        THEN /\ phase' = "rollback" /\ rbIndex' = Len(undos)
                             /\ UNCHANGED <<i, okWarned, status>>
                        ELSE /\ i' = i + 1
                             /\ okWarned' = IF o = "failAmbiguous" /\ ~MUT_OkDropsPossiblyCommitted
                                              THEN okWarned \cup {i} ELSE okWarned
                             /\ UNCHANGED <<phase, rbIndex, status>>
              /\ UNCHANGED <<undos, unrollbackable>>
    /\ UNCHANGED <<reusedGone, rbWarnings>>

AllStepsDone ==
    /\ phase = "run" /\ i > N
    /\ phase' = "done" /\ status' = "ok"
    /\ UNCHANGED <<i, exists, reusedGone, undos, unrollbackable, ambiguous, okWarned, rbIndex, rbWarnings>>

UndoStep ==
    /\ phase = "rollback" /\ rbIndex > 0 /\ ~MUT_SkipRollback
    /\ LET k == undos[rbIndex] IN
       \E ok \in BOOLEAN :
         /\ IF ok
              THEN /\ IF k > 0 THEN exists' = [exists EXCEPT ![k] = FALSE] ELSE UNCHANGED exists
                   /\ reusedGone' = (reusedGone \/ k < 0)
                   /\ UNCHANGED rbWarnings
              ELSE /\ rbWarnings' = rbWarnings + 1 /\ UNCHANGED <<exists, reusedGone>>
    /\ rbIndex' = rbIndex - 1
    /\ UNCHANGED <<i, phase, undos, unrollbackable, ambiguous, okWarned, status>>

FinishFailed ==
    /\ phase = "rollback" /\ (rbIndex = 0 \/ MUT_SkipRollback)
    /\ LET noUndo   == IF unrollbackable # {} /\ ~MUT_DropNoUndoWarning THEN 1 ELSE 0
           ambWarns == IF REVERT_F3 THEN 0 ELSE Cardinality(ambiguous)
       IN rbWarnings' = rbWarnings + noUndo + ambWarns
    /\ phase' = "done" /\ status' = "failed"
    /\ UNCHANGED <<i, exists, reusedGone, undos, unrollbackable, ambiguous, okWarned, rbIndex>>

Done == phase = "done" /\ UNCHANGED vars

Next == RunStep \/ AllStepsDone \/ UndoStep \/ FinishFailed \/ Done
Spec == Init /\ [][Next]_vars

SaysClean == status = "failed" /\ rbWarnings = 0

CleanNoteIsTruthful == SaysClean => \A k \in Steps : ~exists[k]

CreatedSteps == unrollbackable \cup ({undos[j] : j \in 1..Len(undos)} \cap Steps)

OkReceiptIsTruthful ==
    status = "ok" =>
        /\ ambiguous \subseteq okWarned
        /\ \A k \in Steps : exists[k] => k \in CreatedSteps \cup okWarned

StepFailureSettles == phase = "done" => status \in {"ok", "failed"}

NeverUndoReused == ~reusedGone
=============================================================================
