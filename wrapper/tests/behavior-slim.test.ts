// The ./behavior entry carries a projection of the behaviour model (scripts/generate/stages/runtime.mjs).
// This proves the projection changes no decision a reader of ./behavior makes: for every operation and
// every role, each reader answers the same from the slim data as from the full model, and dropping any
// allowlisted field the data uses would change an answer.
import { readdirSync, readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { RUNTIME_CLAIM_FIELDS, RUNTIME_CONTEXT_FIELDS, runtimeClaim } from "../../scripts/generate/stages/runtime.mjs";
import { behavior, inContext, weakestLabel, type Claim, type ClaimContext, type OperationBehavior } from "../behavior.js";
import { OPERATIONS } from "../generated/behavior-data.js";

type Family = Exclude<keyof OperationBehavior, "operationId">;
type View = Record<string, OperationBehavior>;
type BundleClaim = Record<string, unknown> & { id: string; label: string; subject?: string; context?: ClaimContext; conflict?: true };

const FAMILIES: readonly Family[] = ["effect", "clears", "lag", "pageSize", "errors", "nullability", "repeatSafe"];
const ROLES = ["owner", "admin", "team_manager", "project_manager", "member"] as const;
const bundle = JSON.parse(readFileSync(new URL("../../spec/model/behavior-model.json", import.meta.url), "utf8")) as {
    contexts: ClaimContext[];
    seen: Record<string, number[]>;
    operations: { operation: { action: string; operationId: string; claims: Record<Family, BundleClaim[]> } }[];
};

// The full model as the entry carried it before the projection: every claim, with every runtime field.
function fullItem(claim: BundleClaim): Claim {
    const item: Record<string, unknown> = { id: claim.id, label: claim.conflict ? "unknown" : claim.label };
    for (const key of ["subject", "field", "of"]) if (claim[key] !== undefined) item[key] = claim[key];
    if (claim.value !== undefined && !claim.conflict) item.value = claim.value;
    if (claim.conflict) item.conflict = true;
    if (Object.keys(claim.context ?? {}).length) item.context = claim.context;
    const seen = bundle.seen[claim.id];
    if (seen) item.seen = seen.map((index) => bundle.contexts[index]);
    return item as unknown as Claim;
}
const full: View = Object.fromEntries(bundle.operations.map(({ operation }) => [operation.action, {
    operationId: operation.operationId,
    ...Object.fromEntries(FAMILIES.map((family) => [family, operation.claims[family].map(fullItem)])),
} as OperationBehavior]));
const slim: View = Object.fromEntries(bundle.operations.map(({ operation }) => [operation.action, behavior(operation.action as never)]));

const applies = (claims: readonly Claim[], context: ClaimContext) =>
    claims.map((claim) => inContext(claim, context)).filter((claim): claim is Claim => claim !== undefined);
const value = (claim: Claim | undefined, key: string): unknown =>
    claim?.value !== null && typeof claim?.value === "object" ? (claim.value as Record<string, unknown>)[key] : undefined;
const text = (claim: Claim | undefined, key: string): string | undefined => {
    const found = value(claim, key);
    return typeof found === "string" ? found : undefined;
};

/**
 * Every decision a reader of ./behavior takes for one operation, asked as `role` (or as no role).
 * - add-on workflow and workspace doctor: the `.effect` claim's kind and label, and `repeatSafe[0]`;
 * - resend rule per role: the repeat-safety claims that hold for the role, with their labels;
 * - role verdict: whether the role's call was answered (`.answered.<role>`);
 * - update builders: the fields an omitted update observably resets or clears, without a role or as the owner;
 * - weakestLabel over the labels above;
 * - for the owner (the SDK's own key, the context every kept per-role row is measured in) and for a
 *   context naming every scope: each claim of every family as inContext returns it.
 */
function decisions(view: View, operation: string, role: string | undefined) {
    const op = view[operation]!;
    const context: ClaimContext = role === undefined ? {} : { role };
    const effect = op.effect.find(({ id }) => id.endsWith(".effect"));
    const effectHere = effect && inContext(effect, context);
    const repeatHere = applies(op.repeatSafe, context);
    const answered = role === undefined ? [] : applies(op.errors, context).filter(({ id }) => id.endsWith(`.answered.${role}`));
    const clears = [...new Set(op.clears
        .filter((claim) => claim.label === "observed")
        // Per-role clears rows other than the owner's are not projected (runtimeClaim in scripts/generate/stages/runtime.mjs).
        .filter((claim) => claim.context?.role === undefined || claim.context.role === "owner")
        .filter((claim) => ["reset", "cleared"].includes(text(claim, "onOmit") ?? ""))
        .map((claim) => `${text(claim, "field")}:${text(claim, "onOmit")}`))].sort();
    const labels = [effectHere?.label ?? "unknown", ...repeatHere.map(({ label }) => label), ...answered.map(({ label }) => label)];
    const out: Record<string, unknown> = {
        operationId: op.operationId,
        effect: [effect?.id, effect?.label, value(effect, "kind"), effectHere?.label],
        firstRepeat: [op.repeatSafe[0]?.id, op.repeatSafe[0]?.label, value(op.repeatSafe[0], "repeat")],
        repeat: repeatHere.map((claim) => [claim.id, claim.label, value(claim, "repeat")]),
        answered: answered.map((claim) => [claim.id, claim.label, value(claim, "status")]),
        clears,
        weakest: weakestLabel(...labels),
    };
    if (role === "owner") {
        const scoped: ClaimContext = { role, plan: "ENTERPRISE", tokenType: "apiKey", environment: "developer", region: "global" };
        for (const family of FAMILIES) {
            out[`owner.${family}`] = applies(op[family], context);
            out[`scoped.${family}`] = applies(op[family], scoped);
            // Each claim asked in its own context and in each context it was seen in.
            out[`own.${family}`] = op[family].filter((claim) => claim.context?.role === undefined || claim.context.role === "owner")
                .map((claim) => [claim.context ?? {}, ...(claim.seen ?? [])].map((asked) => inContext(claim, asked)));
        }
    }
    return out;
}

function mismatches(left: View, right: View): string[] {
    const found: string[] = [];
    for (const operation of Object.keys(left)) {
        for (const role of [undefined, ...ROLES]) {
            const a = JSON.stringify(decisions(left, operation, role));
            let b: string;
            try {
                b = JSON.stringify(decisions(right, operation, role));
            } catch (error) {
                b = `throws ${String(error)}`;
            }
            if (a !== b) found.push(`${operation} as ${role ?? "no role"}`);
        }
    }
    return found;
}

// A slim view with one field dropped everywhere, as if it left RUNTIME_CLAIM_FIELDS or RUNTIME_CONTEXT_FIELDS.
function without(view: View, drop: { claim?: string; context?: string }): View {
    const context = (c: ClaimContext) => {
        const copy = Object.fromEntries(Object.entries(c).filter(([key]) => key !== drop.context));
        return copy as ClaimContext;
    };
    const claim = (c: Claim) => {
        const copy: Record<string, unknown> = Object.fromEntries(Object.entries(c).filter(([key]) => key !== drop.claim));
        if (copy.context) copy.context = context(copy.context as ClaimContext);
        if (copy.seen) copy.seen = (copy.seen as ClaimContext[]).map(context);
        return copy as unknown as Claim;
    };
    return Object.fromEntries(Object.entries(view).map(([name, op]) => [name, {
        operationId: op.operationId,
        ...Object.fromEntries(FAMILIES.map((family) => [family, op[family].map(claim)])),
    } as OperationBehavior]));
}

describe("the ./behavior projection", () => {
    it("covers every one of the 175 operations, and keeps exactly the claims runtimeClaim selects, field for field", () => {
        expect(Object.keys(slim)).toHaveLength(175);
        expect(Object.keys(OPERATIONS).sort()).toEqual(Object.keys(full).sort());
        for (const { operation } of bundle.operations) {
            for (const family of FAMILIES) {
                const kept = operation.claims[family].filter((claim) => runtimeClaim(family, claim)).map(fullItem);
                expect(slim[operation.action]![family], `${operation.action} ${family}`).toEqual(kept);
            }
        }
    });

    it("gives every reader the same decision from the slim data as from the full model, for every operation and role", () => {
        const compared = Object.keys(full).length * (ROLES.length + 1);
        expect(compared).toBe(175 * 6);
        expect(mismatches(full, slim)).toEqual([]);
    });

    it("would change a decision if a field the data uses left the allowlist", () => {
        const used = (key: string, inClaims: boolean) => Object.values(full).some((op) => FAMILIES.some((family) => op[family].some((claim) =>
            inClaims ? (claim as unknown as Record<string, unknown>)[key] !== undefined
                : [claim.context ?? {}, ...(claim.seen ?? [])].some((c) => (c as Record<string, unknown>)[key] !== undefined))));
        for (const field of RUNTIME_CLAIM_FIELDS) {
            if (!used(field, true)) continue;
            expect(mismatches(full, without(slim, { claim: field })).length, `claim field ${field}`).toBeGreaterThan(0);
        }
        for (const field of RUNTIME_CONTEXT_FIELDS) {
            if (!used(field, false)) continue;
            expect(mismatches(full, without(slim, { context: field })).length, `context field ${field}`).toBeGreaterThan(0);
        }
        // seen and settings in particular: inContext weakens an observed label by seen, and settings is a condition.
        expect(mismatches(full, without(slim, { claim: "seen" })).length).toBeGreaterThan(0);
        expect(mismatches(full, without(slim, { context: "settings" })).length).toBeGreaterThan(0);
    });

    it("is read at run time only through ./behavior: no other wrapper module imports the generated data", () => {
        const root = new URL("../", import.meta.url);
        const files = (dir: string): string[] => readdirSync(new URL(dir, root), { withFileTypes: true }).flatMap((entry) =>
            entry.isDirectory() ? (["tests", "node_modules", "dist", "examples"].includes(entry.name) ? [] : files(`${dir}${entry.name}/`))
                : entry.name.endsWith(".ts") ? [`${dir}${entry.name}`] : []);
        const importers = files("").filter((file) => readFileSync(new URL(file, root), "utf8").includes("generated/behavior-data"));
        expect(importers).toEqual(["behavior.ts"]);
    });
});
