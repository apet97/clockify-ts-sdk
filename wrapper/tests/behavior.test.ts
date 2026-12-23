import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { runtimeClaim } from "../../scripts/generate/stages/runtime.mjs";
import { behavior, inContext, policy, weakestLabel, type Claim } from "../behavior.js";
import { MODEL_SOURCES, OPERATIONS } from "../generated/behavior-data.js";
import { OPERATION_NAMES } from "../operations-data.js";

const bundle = JSON.parse(readFileSync(new URL("../../spec/model/behavior-model.json", import.meta.url), "utf8")) as {
    sources: { sha256: string }[];
    registry: { sha256: string };
    operations: { operation: { action: string; operationId: string; claims: Record<string, { id: string; label: string; subject?: string; context?: { role?: string } }[]> } }[];
    policies: { policies: { id: string; value: unknown }[] };
};

describe("behavior", () => {
    it("has one generated view per SDK operation, naming each kept claim and label without evidence", () => {
        expect(Object.keys(OPERATIONS).sort()).toEqual([...OPERATION_NAMES].sort());
        for (const { operation } of bundle.operations) {
            const view = behavior(operation.action as never);
            expect(view.operationId).toBe(operation.operationId);
            for (const [family, claims] of Object.entries(operation.claims)) {
                const items = view[family as keyof typeof view] as readonly Claim[];
                expect(items.map(({ id, label }) => [id, label])).toEqual(
                    claims.filter((c) => runtimeClaim(family, c)).map((c) => [c.id, (c as { conflict?: unknown }).conflict ? "unknown" : c.label]),
                );
                for (const item of items) expect(item).not.toHaveProperty("evidence");
            }
        }
        expect(MODEL_SOURCES).toEqual({ official: bundle.sources[0]?.sha256, registry: bundle.registry.sha256 });
    });

    it("rejects an unknown operation at run time as well", () => {
        expect(() => behavior("tags.nope" as never)).toThrow(/Unknown Clockify operation tags\.nope/);
    });

    it("exposes every policy value from the model, deeply frozen", () => {
        for (const { id, value } of bundle.policies.policies) {
            const [group, key] = id.split(/\.(.*)/s) as [string, string];
            expect((policy as Record<string, Record<string, unknown>>)[group]?.[key], id).toEqual(value);
        }
        expect(Object.isFrozen(policy)).toBe(true);
        expect(Object.isFrozen(policy.lag)).toBe(true);
        expect(Object.isFrozen(policy.errors.match[0])).toBe(true);
        expect(Object.isFrozen(OPERATIONS["tags.update"].effect[0])).toBe(true);
        expect(() => {
            (policy.lag as { notFoundPause: number }).notFoundPause = 1;
        }).toThrow(TypeError);
    });

    it("orders labels strongest first and returns the weakest", () => {
        expect(weakestLabel("observed", "documented")).toBe("documented");
        expect(weakestLabel("documented", "inferred", "observed")).toBe("inferred");
        expect(weakestLabel("observed", "unknown")).toBe("unknown");
        expect(weakestLabel("documented", "owner-stated")).toBe("owner-stated");
        expect(weakestLabel("owner-stated", "inferred")).toBe("inferred");
        expect(weakestLabel("observed")).toBe("observed");
        expect(weakestLabel()).toBe("unknown");
        expect(() => weakestLabel("certain" as never)).toThrow(TypeError);
    });
});

describe("inContext", () => {
    const trial = { role: "owner", plan: "TRIAL", tokenType: "apiKey", region: "global", environment: "production" } as const;
    const observed: Claim<{ status: number }> = {
        id: "x.outcome", label: "observed", value: { status: 200 }, context: { role: "owner" }, seen: [trial],
    };

    it("keeps an observation inside a seen context", () => {
        expect(inContext(observed, { role: "owner", plan: "TRIAL" })).toBe(observed);
        expect(inContext(observed, {})?.label).toBe("observed");
    });

    it("downgrades an observation made only on TRIAL when asked for ENTERPRISE, or for another token", () => {
        expect(inContext(observed, { plan: "ENTERPRISE" })?.label).toBe("inferred");
        expect(inContext(observed, { role: "owner", plan: "ENTERPRISE" })?.label).toBe("inferred");
        expect(inContext(observed, { tokenType: "addon" })?.label).toBe("inferred");
        expect(inContext({ ...observed, context: { plan: "TRIAL" }, seen: [trial] }, { plan: "ENTERPRISE" })?.label).toBe("inferred");
    });

    it("does not apply a claim whose condition differs", () => {
        expect(inContext(observed, { role: "member" })).toBeUndefined();
    });

    it("compares a state condition regardless of key order", () => {
        const stated: Claim = { id: "s", label: "inferred", context: { state: { archived: false, visibility: "public" } } };
        expect(inContext(stated, { state: { visibility: "public", archived: false } })).toBe(stated);
        expect(inContext(stated, { state: { visibility: "private", archived: false } })).toBeUndefined();
    });

    it("keeps a settings claim while every setting that both sides name is equal", () => {
        const claim: Claim = { id: "s", label: "inferred", context: { settings: { schedulingEnabled: false, assignmentsEnabled: false } } };
        expect(inContext(claim, { settings: { schedulingEnabled: false, assignmentsEnabled: false, isProjectPublicByDefault: true } })).toBe(claim);
        expect(inContext(claim, { settings: { schedulingEnabled: false } })).toBe(claim);
        expect(inContext(claim, { settings: { isProjectPublicByDefault: true } })).toBe(claim);
        expect(inContext(claim, { settings: { schedulingEnabled: false, assignmentsEnabled: true } })).toBeUndefined();
    });

    it("compares a state condition as a whole, because its keys also name what a probe sent", () => {
        const probe: Claim = { id: "s", label: "inferred", context: { state: { archived: false, omitted: "name" } } };
        expect(inContext(probe, { state: { archived: false } })).toBeUndefined();
    });

    it("treats a conflict as unknown and never raises a label", () => {
        expect(inContext({ ...observed, conflict: true }, { role: "owner" })?.label).toBe("unknown");
        expect(inContext({ id: "u", label: "unknown" }, { plan: "TRIAL" })?.label).toBe("unknown");
        expect(inContext({ id: "i", label: "inferred" }, { plan: "TRIAL" })?.label).toBe("inferred");
        const documented: Claim = { id: "d", label: "documented", context: { plan: "FREE" } };
        expect(inContext(documented, { plan: "FREE" })?.label).toBe("documented");
        expect(inContext(documented, { plan: "ENTERPRISE" })?.label).toBe("inferred");
    });

    it("reports a generated observed claim as observed for ENTERPRISE only when it was seen on ENTERPRISE", () => {
        let checked = 0, seenThere = 0;
        for (const view of Object.values(OPERATIONS)) {
            for (const claims of [view.effect, view.clears, view.lag, view.pageSize, view.errors, view.nullability, view.repeatSafe]) {
                for (const claim of claims) {
                    if (claim.label !== "observed") continue;
                    checked++;
                    // The invoice scale claims were recorded in the ENTERPRISE developer workspace; the rest on TRIAL.
                    const there = (claim.seen ?? []).some((seen) => seen.plan === "ENTERPRISE");
                    if (there) seenThere++;
                    expect(inContext(claim, { plan: "ENTERPRISE" })?.label ?? "inferred").toBe(there ? "observed" : "inferred");
                }
            }
        }
        expect(checked).toBeGreaterThan(seenThere);
        expect(seenThere).toBeGreaterThan(0);
    });

    it("reports the time-window rule of the entry list as observed only for a measured caller time zone", () => {
        const bounds = behavior("timeEntries.listForUser").effect.filter((claim) => /\.filter\.(start|end)$/.test(claim.id));
        expect(bounds.map((claim) => [claim.id.split(".").at(-1), claim.label, claim.value])).toEqual([
            ["start", "observed", expect.objectContaining({ match: "range", zone: "caller", bound: "inclusive", clockChange: "offset-before" })],
            ["end", "observed", expect.objectContaining({ match: "range", zone: "caller", bound: "exclusive", clockChange: "offset-before" })],
        ]);
        for (const claim of bounds) {
            expect(inContext(claim, { callerTimeZone: "Europe/Belgrade" })?.label).toBe("observed");
            expect(inContext(claim, { callerTimeZone: "Etc/UTC", role: "member" })?.label).toBe("observed");
            expect(inContext(claim, { callerTimeZone: "Europe/Belgrade", tokenType: "addon" })?.label).toBe("observed");
            // Not measured: a third time zone, and an add-on token whose installing user is in UTC.
            expect(inContext(claim, { callerTimeZone: "America/New_York" })?.label).toBe("inferred");
            expect(inContext(claim, { callerTimeZone: "Etc/UTC", tokenType: "addon" })?.label).toBe("inferred");
        }
    });
});
