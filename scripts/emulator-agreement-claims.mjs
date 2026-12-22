// What the behaviour model's outcome claims (spec/model/derived/) say about one operation, for the agreement gate.
// The twin's model decisions carry no citation of their own, so the gate finds the recorded row behind each answer here.
import { fallbackRoles } from "../testkit/emulator-outcomes.mjs";

/**
 * `claimsOf(action)` gives the derived claims of an operation. `citable(file)` says whether a prediction may cite the
 * recording. Only claims about an API key count.
 */
export function outcomeClaims(claimsOf, citable) {
    const known = new Map();
    const outcomes = (action) => {
        if (!known.has(action)) {
            known.set(action, claimsOf(action).filter(({ subject, label, context }) => subject === "outcome" &&
                label === "observed" && context.role && (context.tokenType ?? "apiKey") === "apiKey"));
        }
        return known.get(action);
    };
    return {
        /** A recorded row that shows this answer to this role, or to the role whose answers stand in for it. */
        cite(action, role, status) {
            for (const actor of fallbackRoles[role] ?? [role]) {
                for (const claim of outcomes(action)) {
                    if (claim.context.role !== actor) continue;
                    for (const { value, evidence } of claim.conflict ?? [claim]) {
                        if (value.status !== status) continue;
                        const row = evidence.flatMap(({ rows = [] }) => rows).find(item => citable(item.split("#")[0]));
                        if (row) return row;
                    }
                }
            }
        },
        /**
         * The status that every claim about this role and plan gives, whatever the settings and the target are. Undefined
         * when two claims differ, or when one claim holds two recorded answers.
         */
        always(action, role, plan) {
            const mine = outcomes(action).filter(({ context }) => context.role === role && (context.plan ?? plan) === plan);
            const statuses = new Set(mine.map(({ value }) => value?.status));
            const [status] = statuses;
            return statuses.size === 1 ? status : undefined;
        },
    };
}
