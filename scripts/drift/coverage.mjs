// Which model claims a run checked and why it could not check the rest, so the
// suite's reach is visible in every report instead of implied by a PASS.

import { SDK_ASSUMPTIONS } from "./assumptions.mjs";
import { subjectOf, uncheckable } from "./expect.mjs";

export const COVERAGE_STATES = Object.freeze({
    checked: "checked by this run",
    "context-differs": "operation probed, but the claim's context (role, environment, state or request) did not apply",
    "not-probed": "a comparator exists, but the suite does not call this operation",
    "no-comparator": "the suite has no comparator for this kind of claim",
    "no-value": "the model holds no checkable value (label unknown, conflicting evidence or no value)",
});

/** Every claim of the model: operation claims, derived claims and shared claims, with the operation they belong to. */
function allClaims(model) {
    const out = [];
    for (const entry of model.operations) {
        const operationId = entry.operation.operationId;
        for (const claim of [...Object.values(entry.operation.claims).flat(), ...(entry.derived?.claims ?? [])]) out.push({ claim, operationId });
    }
    for (const claim of model.shared?.claims ?? []) out.push({ claim, operationId: undefined });
    return out;
}

/** Coverage of one run: per-claim states, counts per subject, and the status of each SDK assumption. */
export function coverage(model, run) {
    // A check that the workspace plan made impossible checked nothing.
    const steps = (run?.steps ?? []).map((s) => ({ ...s, checks: s.checks.filter((c) => c.result !== "unavailable") }));
    const probed = new Set(steps.filter((s) => !s.abstained).map((s) => s.operationId));
    const checked = new Map();
    for (const check of steps.flatMap((s) => s.checks)) {
        if (!check.claim) continue;
        const results = checked.get(check.claim) ?? new Set();
        results.add(check.result);
        checked.set(check.claim, results);
    }
    const totals = Object.fromEntries(Object.keys(COVERAGE_STATES).map((k) => [k, 0]));
    const bySubject = {};
    const checkedClaims = [];
    for (const { claim, operationId } of allClaims(model)) {
        const subject = subjectOf(claim) ?? claim.family ?? "other";
        let state;
        if (checked.has(claim.id)) {
            state = "checked";
            checkedClaims.push(claim.id);
        } else if (claim.label === "unknown" || claim.conflict || claim.value === undefined) state = "no-value";
        else if (uncheckable(subject, claim.value)) state = "no-comparator";
        else if (operationId && probed.has(operationId)) state = "context-differs";
        else state = "not-probed";
        totals[state] += 1;
        bySubject[subject] ??= Object.fromEntries(Object.keys(COVERAGE_STATES).map((k) => [k, 0]));
        bySubject[subject][state] += 1;
    }
    const skipped = new Map((run?.unchecked ?? []).map((u) => [u.id, u.reason]));
    const assumptions = SDK_ASSUMPTIONS.map((a) => {
        const rows = steps.flatMap((s) => s.checks).filter((c) => c.assumption === a.id || (c.claim === a.basis && a.source === "claim"));
        const results = [...new Set(rows.map((c) => c.result))].sort();
        const status = results.includes("drift") ? "drift" : results.includes("inconclusive") ? "inconclusive" : results.length ? "pass" : "unchecked";
        return {
            id: a.id, basis: a.basis, source: a.source, statement: a.statement, status, checks: rows.length,
            ...(status === "unchecked" && { reason: skipped.get(a.id) ?? "no probe reached it in this run" }),
        };
    });
    return {
        totals: { claims: Object.values(totals).reduce((a, b) => a + b, 0), ...totals },
        bySubject,
        operationsProbed: probed.size,
        operationsInModel: model.operations.length,
        checkedClaims: checkedClaims.sort(),
        assumptions,
        headersSeen: run?.headers ?? [],
    };
}
