# Resolve a counterexample or a source drift

## Counterexample

1. Run the failing ID with `--only ID --trace`. Translate each action of the shortest trace into a call, an await, a synchronous section or a SQL statement. If a line number in a record moved, use the current symbol and the source diff. A statechart can help. A clean search counts the whole graph. On a violation, the counts can change with worker scheduling.
2. Test that the trace is possible under the [assumptions](bounds.md). Under A2, an applied write cannot return a verified Clockify refusal, but an unverified 429 can follow an applied write. Read the complete response, the body size and the last dispatch before you decide which case it is. If the transition is impossible, correct the model. If TLC did not finish, read its error and check the free disk space before you run the ID again.
3. Reproduce a possible trace outside TLC. Order concurrent calls with gated promises, and record the statements:

   | Area | How to drive it |
   | --- | --- |
   | Client | Give `createClockifyClient` a fake fetch. |
   | Composition | Run `runComposition` with step closures. |
   | Admission | Start `createClockifyMcpHttpHandler` with stub authentication, context and a gated readiness probe. |
   | SQL | Start `PostgresConfirmationStore` over a fake pool that does each statement atomically. Report that the result depends on A4, the unlocked SELECT included. |

   Run TypeScript source with the `tsx` of the repository, after `scripts/generate-package-versions.mjs` wrote the package version files. To test `dist`, build the package first.
4. If a pending change caused the defect, keep the run red. Report the trace and the harm.
5. If the owner accepts an existing defect, record it in `FINDINGS` of the runner. Add a run that expects that finding and invariant. The reproduction then exits with 2.
6. When the defect is fixed, update the actions and the anchors. Keep the old behaviour as a revert mutant, restore the passing run and close the finding. A change of a promise needs an explicit decision about the property and its harm.

## Source drift

1. Read the whole changed file against its pin. For generated request code, include the tracked emitter.
2. Update the affected action where the interleaving really is.
3. Match source whitespace exactly, also in string literals. Pin a repeated statement with its context, so that another occurrence cannot replace a deleted one.
4. Check the operator and source names with `--coverage`.
5. Run `node --test formal/sync.test.mjs`. It checks the complete generated request literal.
6. Add a mutant for a fault that the earlier proof can miss.
7. To keep an earlier state space, disable the new behaviour and compare under the old invariants and the same bounds. [Earlier controls](findings.md) show examples.

## Surviving mutant

A surviving mutant can be equivalent, unreachable under the bounds or observed by the wrong invariant. Run it alone. Find a concrete input that shows the difference before you change the assertion. A violation with another name, or a TLC error, does not kill it.
