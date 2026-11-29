------------------------- MODULE WorkPackageComposition -------------------------
\* runComposition + rollback + leftBehindNote (wrapper/compose.ts:92-222) driving
\* the MCP create_work_package steps (mcp/src/tools/workflows/resolve.ts:31-358):
\*   client (required: false) -> project (required: true)
\*   -> task (required: true) -> tag (required: false)
\*
\* One action = one step.run() settling, or one undo() settling.  Every
\* step.run() ends in exactly one create write (clients/projects/tasks/tags
\* .create) or a reuse, so "what the server did" is one bit per step.
\* A thrown create is either definitely-failed (4xx: nothing applied, assumption
\* A2 of SdkRequestLifecycle) or possibly-committed (timeout / connection error /
\* 5xx: the server may have applied it) -- classifyWriteOutcome's vocabulary.
\* runComposition judges each throw with classifyStepFailure (compose.ts:119-125):
\* step.classifyFailure ?? classifyWriteOutcome, and a classifier that throws
\* counts as "possibly-committed" -- so a classifier throw is one more way to
\* reach "failAmbiguous" below, never an escape from runComposition.  Anything
\* but "definitely-failed" becomes a possibly_committed warning (183-190): it is
\* pushed to possiblyCommitted and reported as a rollback warning on failure
\* (205), and a best-effort step also pushes it to `warnings` (195), which an
\* ok run returns (221) and create_work_package forwards in its success
\* receipt (resolve.ts:363-372).
\* create_work_package's classifyFailure (createTracker, resolve.ts:804-815)
\* says "definitely-failed" only for a throw before the create was sent (a
\* read: nothing written); after it, classifyWriteOutcome decides.  A throw
\* after the create returned is a non-SDK error ("unknown") -> also reported.
\* So "failDefinite" = nothing applied relies on P5 + A2 (SdkRequestLifecycle).
EXTENDS Integers, FiniteSets, Sequences, TLC

CONSTANTS
    Required,            \* <<FALSE, TRUE, TRUE, FALSE>> = resolve.ts step order
    AmbiguousErrors,     \* TRUE: a create may fail possibly-committed
    UndoChoices,         \* {TRUE} = every create registers undo (MCP); {TRUE,FALSE} = generic API
    REVERT_F3,                    \* TRUE = code before 6a60b553: no possibly_committed warning
    MUT_SkipRollback,             \* rollback() never runs the undos
    MUT_DropNoUndoWarning,        \* compose.ts:199-204 removed
    MUT_UndoReused,               \* a reuse also registers an undo
    MUT_OkDropsPossiblyCommitted, \* compose.ts:195 removed (= code before 1edf8485):
                                  \*   a best-effort ambiguous failure warns only step_failed
    MUT_ClassifierThrowEscapes    \* compose.ts:119-125 try/catch removed (= code before
                                  \*   1edf8485): a throwing classifyFailure escapes
                                  \*   runComposition, skipping rollback and the receipt

\* create_work_package order, resolve.ts:36-39, 108-111, 174-177, 291-294.
McpWorkPackageSteps == <<FALSE, TRUE, TRUE, FALSE>>

N == Len(Required)
Steps == 1..N

\* What step.run() can do.
\*   reuse        : found by name, nothing written        (returns reused)
\*   created      : create applied, returns created (+ undo?)
\*   failDefinite : create threw 4xx, nothing applied
\*   failAmbiguous: create threw timeout/5xx/network; server may have applied
RunOutcomes == {"reuse", "created", "failDefinite"}
               \cup (IF AmbiguousErrors THEN {"failAmbiguous"} ELSE {})

VARIABLES
    i,            \* next step to run
    phase,        \* "run" | "rollback" | "done"
    exists,       \* exists[k]: step k's entity is in the workspace because THIS run wrote it
    reusedGone,   \* a pre-existing (reused) entity was deleted by rollback
    undos,        \* sequence of step indices whose undo was registered (compose.ts:216)
    unrollbackable, \* steps that created without an undo (compose.ts:217)
    ambiguous,    \* steps whose create threw possibly-committed
    okWarned,     \* best-effort steps whose possibly_committed warning is in `warnings` (195)
    rbIndex,      \* rollback cursor (runs undos in REVERSE)
    rbWarnings,   \* number of rollbackWarnings
    status        \* "running" | "ok" | "failed" | "escaped" (runComposition rejected)

vars == <<i, phase, exists, reusedGone, undos, unrollbackable, ambiguous, okWarned, rbIndex, rbWarnings, status>>

Init ==
    /\ i = 1 /\ phase = "run"
    /\ exists = [k \in Steps |-> FALSE]
    /\ reusedGone = FALSE
    /\ undos = <<>> /\ unrollbackable = {} /\ ambiguous = {} /\ okWarned = {}
    /\ rbIndex = 0 /\ rbWarnings = 0 /\ status = "running"

\* `result = await step.run()` settles (compose.ts:177-218).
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
              \* Under MUT_ClassifierThrowEscapes the "possibly-committed" verdict
              \* may instead be a classifier throw that leaves runComposition.
              /\ \E escapes \in (IF o = "failAmbiguous" /\ MUT_ClassifierThrowEscapes
                                 THEN BOOLEAN ELSE {FALSE}) :
                   IF escapes
                     THEN /\ phase' = "done" /\ status' = "escaped"
                          /\ UNCHANGED <<i, okWarned, rbIndex>>
                   ELSE IF Required[i]
                   \* required: roll back everything registered so far (198)
                   THEN /\ phase' = "rollback" /\ rbIndex' = Len(undos)
                        /\ UNCHANGED <<i, okWarned, status>>
                   \* best-effort (191-196): warnings.push(step_failed), then the
                   \* possibly_committed warning too, and continue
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

\* rollback(): `await entry.undo()` for i = undos.length-1 .. 0 (compose.ts:127-144).
\* An undo either removes the entity or throws (rollback_failed warning; the
\* entity may remain -- e.g. archive succeeded but delete threw).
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

\* compose.ts:198-206: no_undo warning, then every possibly_committed warning
\* (`rollbackWarnings.push(...possiblyCommitted)`), then status "failed".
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

----------------------------------------------------------------------------
\* leftBehindNote(rollbackWarnings) is "Nothing partial was left behind." exactly
\* when rollbackWarnings is empty (compose.ts:92-97); create_work_package puts it
\* in its error message (resolve.ts:336-338).
SaysClean == status = "failed" /\ rbWarnings = 0

\* P7. When a failed composition says "Nothing partial was left behind.", no
\* entity that this run wrote is left in the workspace.
CleanNoteIsTruthful == SaysClean => \A k \in Steps : ~exists[k]

\* Steps the ok receipt lists in `created` (compose.ts:209): every create,
\* with or without an undo.
CreatedSteps == unrollbackable \cup ({undos[j] : j \in 1..Len(undos)} \cap Steps)

\* P7b. An ok composition never presents a possibly-committed best-effort step
\* as cleanly absent: each one has a possibly_committed warning in `warnings`,
\* so every entity this run may have written is either listed as created or
\* flagged possibly_committed.
OkReceiptIsTruthful ==
    status = "ok" =>
        /\ ambiguous \subseteq okWarned
        /\ \A k \in Steps : exists[k] => k \in CreatedSteps \cup okWarned

\* P7c. A step failure never escapes runComposition: every run settles as ok
\* or failed, so a required failure always reaches rollback and the receipt.
StepFailureSettles == phase = "done" => status \in {"ok", "failed"}

\* P8. Rollback only ever deletes what this run created -- never a reused entity.
NeverUndoReused == ~reusedGone
=============================================================================
