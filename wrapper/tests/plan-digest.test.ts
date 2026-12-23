import { describe, expect, it, vi } from "vitest";

import { planDigest, snapshotJson } from "../internal/plan-digest.js";

function example() {
    const body = { description: "Čaj ☕", tagIds: ["Z", "A"], customFieldValues: { "2": 3.5, "10": null }, billable: false };
    return { workspaceId: "000000000000000000000001", items: [{ kind: "create", body }, { kind: "delete", id: "abc" }] };
}

describe("plan identity", () => {
    const expected = "e421270d3e84132160d27b67cfae967e7fb0a88fd9a96058608b8b7e47d0f24b";

    it("keeps the same digest across JSON storage and reordered record keys", async () => {
        const plan = example();
        const reordered = {
            items: [
                { kind: "create", body: { billable: false, tagIds: ["Z", "A"], description: "Čaj ☕", customFieldValues: { "10": null, "2": 3.5 } } },
                { id: "abc", kind: "delete" },
            ],
            workspaceId: plan.workspaceId,
        };
        expect(await planDigest(plan)).toBe(expected);
        expect(await planDigest(JSON.parse(JSON.stringify(reordered)))).toBe(expected);
    });

    it("binds the digest to the workspace, write order and nested data before the caller can mutate them", async () => {
        const plan = example();
        const pending = planDigest(plan);
        plan.items[0]!.body!.tagIds.reverse();
        expect(await pending).toBe(expected);
        expect(await planDigest(plan)).not.toBe(expected);
        expect(await planDigest({ ...example(), items: example().items.reverse() })).not.toBe(expected);
        expect(await planDigest({ ...example(), workspaceId: "another" })).not.toBe(expected);
    });

    it("escapes separators and distinguishes a literal string from multiple fields", async () => {
        expect(await planDigest({ a: 'b","c":"d' })).not.toBe(await planDigest({ a: "b", c: "d" }));
        expect(await planDigest(["a,b"])).not.toBe(await planDigest(["a", "b"]));
    });
});

describe("plan snapshots", () => {
    it("deeply freezes a copy without freezing the caller, including reused objects and null-prototype records", () => {
        const body = Object.assign(Object.create(null) as { tags: string[] }, { tags: ["alpha"] });
        const input = [{ body }, { body }];
        const saved = snapshotJson(input);
        body.tags.push("beta");
        expect(JSON.parse(JSON.stringify(saved))).toEqual([{ body: { tags: ["alpha"] } }, { body: { tags: ["alpha"] } }]);
        expect(() => saved.pop()).toThrow(TypeError);
        expect(() => { saved[0]!.body = body; }).toThrow(TypeError);
        expect(() => { saved[1]!.body.tags = []; }).toThrow(TypeError);
        expect(() => saved[0]!.body.tags.push("new")).toThrow(TypeError);
    });

    it("rejects fields that JSON would omit, coerce or replace, including nested array values", async () => {
        for (const invalid of [undefined, NaN, Infinity, -Infinity, 1n, Symbol("tag"), () => null]) {
            expect(() => snapshotJson({ body: { description: invalid } })).toThrow(TypeError);
            await expect(planDigest({ items: [invalid] })).rejects.toThrow(TypeError);
        }
    });

    it("takes a negative zero as the 0 that JSON sends", async () => {
        expect(Object.is(snapshotJson({ amount: -0 }).amount, 0)).toBe(true);
        expect(await planDigest([-0])).toBe(await planDigest([0]));
    });

    it("does not execute accessors or serialization hooks", () => {
        const read = vi.fn(() => "surprise");
        const nested = Object.defineProperty({}, "description", { enumerable: true, get: read });
        const array = Object.defineProperty(["original"], "0", { enumerable: true, get: read });
        for (const body of [nested, array, { toJSON: read }, { [Symbol("hidden")]: "value" },
            Object.defineProperty({}, "hidden", { value: true })]) {
            expect(() => snapshotJson({ items: [{ body }] })).toThrow(TypeError);
        }
        expect(read).not.toHaveBeenCalled();
    });

    it("rejects sparse arrays, hidden indices and extra array properties", () => {
        const missing = new Array<unknown>(2);
        missing[1] = "last";
        for (const array of [
            missing, Object.assign(missing.slice(), { extra: 1 }), Object.assign(["a"], { extra: true }),
            Object.defineProperty(["a"], "0", { enumerable: false }), Object.assign([], { [Symbol("hidden")]: "tag" }),
        ]) expect(() => snapshotJson({ tagIds: array })).toThrow(TypeError);
    });

    it("refuses inherited state, built-in objects, custom arrays and cycles", () => {
        class CustomList extends Array<string> {}
        const cycle: unknown[] = [];
        cycle.push({ related: cycle });
        for (const value of [new Date(0), new Set(), new Map(), new Uint8Array(1), Object.create({ inherited: 1 }), new CustomList(), cycle]) {
            expect(() => snapshotJson({ value })).toThrow(TypeError);
        }
    });

    it.each(["__proto__", "prototype", "constructor", "toJSON"])("rejects nested %s keys restored from JSON", async (key) => {
        const restored: unknown = JSON.parse(`{"items":[{"body":{"${key}":{"changed":true}}}]}`);
        await expect(planDigest(restored)).rejects.toThrow(TypeError);
    });
});
