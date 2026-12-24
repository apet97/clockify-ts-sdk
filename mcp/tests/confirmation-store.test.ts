import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";

import {
    canonicalJson,
    ConfirmationTokenStore,
    hashCanonical,
} from "../src/orchestration/confirmation.js";

function makeClock(start = 1_000_000) {
    const clock = { t: start };
    return { now: () => clock.t, clock };
}

const scope = {
    toolName: "clockify_projects_delete",
    workspaceId: "000000000000000000000900",
    risk: "destructive" as const,
    businessArgs: { projectId: "p-1" },
};
const preview = { action: "delete", projectId: "p-1" };

describe("ConfirmationTokenStore read", () => {
    it("gives the preview of the same call and keeps the token, also through a binding", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, now });
        const bound = store.forBinding("caller-one");
        const { confirmToken } = await bound.issue(scope, preview);

        await expect(bound.read(confirmToken, scope)).resolves.toEqual(preview);
        await expect(bound.read(confirmToken, { ...scope, businessArgs: { projectId: "p-2" } })).resolves.toBeUndefined();
        await expect(store.forBinding("caller-two").read(confirmToken, scope)).resolves.toBeUndefined();
        await expect(bound.consume(confirmToken, scope)).resolves.toEqual(preview);
        await expect(bound.read(confirmToken, scope)).resolves.toBeUndefined();

        const late = await bound.issue(scope, preview);
        clock.t += 1000;
        await expect(bound.read(late.confirmToken, scope)).resolves.toBeUndefined();
        await expect(bound.consume(late.confirmToken, scope)).rejects.toMatchObject({ confirmation: "expired" });
    });
});

describe("ConfirmationTokenStore TTL / expiry", () => {
    it("reports an expired token as expired after another preview pruned it", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, now });
        const late = await store.issue(scope, preview);
        clock.t += 1000;
        await store.issue(scope, { action: "other" });

        await expect(store.consume(late.confirmToken, scope)).rejects.toMatchObject({ confirmation: "expired", hint: expect.stringMatching(/dry_run/) as string });
    });

    it("reports a used token as unavailable, also once it would have expired", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, now });
        const used = await store.issue(scope, preview);
        await store.consume(used.confirmToken, scope);
        clock.t += 1000;
        await store.issue(scope, { action: "other" });

        await expect(store.consume(used.confirmToken, scope)).rejects.toMatchObject({ confirmation: "unavailable" });
    });

    it("accepts a token validated before the TTL elapses", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, now });
        const issued = await store.issue(scope, preview);

        clock.t += 999;

        await expect(store.consume(issued.confirmToken, scope)).resolves.toEqual(preview);
    });

    it("rejects a token once now reaches the expiry boundary", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, now });
        const issued = await store.issue(scope, preview);

        clock.t += 1000;

        await expect(store.consume(issued.confirmToken, scope)).rejects.toThrow(/expired/i);
    });

    it("rejects a token well past the TTL", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, now });
        const issued = await store.issue(scope, preview);

        clock.t += 10_000;

        await expect(store.consume(issued.confirmToken, scope)).rejects.toThrow(
            /expired|was not issued/i,
        );
    });

    it("substitutes the 5-minute default when ttlMs is negative", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: -5, now });
        const issued = await store.issue(scope, preview);

        clock.t += 1;

        await expect(store.consume(issued.confirmToken, scope)).resolves.toEqual(preview);
    });

    it("uses an exact five-minute expiry when configured TTL is invalid", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: Number.NaN, now });

        const issued = await store.issue(scope, preview);

        expect(issued.expiresAt).toBe(new Date(clock.t + 5 * 60 * 1000).toISOString());
    });

    it("substitutes the 5-minute default when ttlMs is zero", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 0, now });
        const issued = await store.issue(scope, preview);

        clock.t += 1;

        await expect(store.consume(issued.confirmToken, scope)).resolves.toEqual(preview);
    });

    it.each([Number.NaN, Number.POSITIVE_INFINITY])(
        "substitutes the 5-minute default when ttlMs is non-finite (%s)",
        async (ttlMs) => {
            const { now, clock } = makeClock();
            const store = new ConfirmationTokenStore({ ttlMs, now });
            const issued = await store.issue(scope, preview);

            clock.t += 1;

            await expect(store.consume(issued.confirmToken, scope)).resolves.toEqual(preview);
        },
    );

    it("prunes expired tokens before issuing a fresh token", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, now });
        const first = await store.issue(scope, preview);

        clock.t += 5000;

        const second = await store.issue(scope, preview);
        expect(second.confirmToken).not.toBe(first.confirmToken);
        await expect(store.consume(first.confirmToken, scope)).rejects.toThrow();
        await expect(store.consume(second.confirmToken, scope)).resolves.toEqual(preview);
    });
});

describe("ConfirmationTokenStore capacity", () => {
    it("accepts a preview that exactly fills the byte limit", async () => {
        const store = new ConfirmationTokenStore({ maxTotalBytes: 4 });

        const issued = await store.issue(scope, null);

        await expect(store.consume(issued.confirmToken, scope)).resolves.toBeNull();
    });

    it("rejects a new token when the entry limit is reached", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 2 });
        const first = await store.issue(scope, { value: "first" });
        const second = await store.issue(scope, { value: "second" });

        await expect(store.issue(scope, { value: "third" })).rejects.toThrow(
            /capacity|storage limit/i,
        );
        await expect(store.consume(first.confirmToken, scope)).resolves.toEqual({ value: "first" });
        await expect(store.consume(second.confirmToken, scope)).resolves.toEqual({
            value: "second",
        });
        const third = await store.issue(scope, { value: "third" });
        await expect(store.consume(third.confirmToken, scope)).resolves.toEqual({ value: "third" });
    });

    it("preserves existing tokens when a new preview exceeds the remaining byte limit", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 10, maxTotalBytes: 80 });
        const first = await store.issue(scope, { value: "a".repeat(40) });

        await expect(store.issue(scope, { value: "b".repeat(40) })).rejects.toThrow(
            /capacity|storage limit/i,
        );
        await expect(store.consume(first.confirmToken, scope)).resolves.toEqual({
            value: "a".repeat(40),
        });
        const second = await store.issue(scope, { value: "b".repeat(40) });
        await expect(store.consume(second.confirmToken, scope)).resolves.toEqual({
            value: "b".repeat(40),
        });
    });

    it("rejects one preview that exceeds the total byte limit", async () => {
        const store = new ConfirmationTokenStore({ maxTotalBytes: 16 });
        await expect(store.issue(scope, { value: "too-large" })).rejects.toThrow(/storage limit/i);
    });

    it("prunes a token at the exact expiry boundary before checking capacity", async () => {
        const { now, clock } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 1000, maxEntries: 1, now });
        const expired = await store.issue(scope, preview);

        clock.t += 1000;

        const replacement = await store.issue(scope, preview);
        await expect(store.consume(expired.confirmToken, scope)).rejects.toThrow(
            /not issued|expired/i,
        );
        await expect(store.consume(replacement.confirmToken, scope)).resolves.toEqual(preview);
    });
});

describe("ConfirmationTokenStore canonical-hash invariance", () => {
    it("consumes an array preview with its exact canonical contents", async () => {
        const { now } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 60_000, now });
        const arrayPreview = [
            { id: "p-1", action: "delete" },
            { id: "p-2", action: "archive" },
        ];

        const issued = await store.issue(scope, arrayPreview);
        const consumed = await store.consume(issued.confirmToken, scope);

        expect(consumed).toEqual(arrayPreview);
        expect(Array.isArray(consumed)).toBe(true);
    });

    it("stores a canonical preview clone and returns it after scoped consumption", async () => {
        const { now } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 60_000, now });
        const scope = {
            toolName: "clockify_projects_delete",
            workspaceId: "000000000000000000000900",
            risk: "destructive" as const,
            businessArgs: { projectId: "p-1", nested: { b: 2, a: 1 } },
        };
        const source = { z: 2, a: { value: "original" }, omitted: undefined };
        const issued = await store.issue(scope, source);
        source.a.value = "mutated";

        const consumed = await store.consume(issued.confirmToken, {
            ...scope,
            businessArgs: { nested: { a: 1, b: 2 }, projectId: "p-1" },
        });

        expect(consumed).toEqual({ a: { value: "original" }, z: 2 });
        expect(issued.previewHash).toBe(hashCanonical({ a: { value: "original" }, z: 2 }));
    });

    it("binds a preview token to tool, workspace, risk, and arguments", async () => {
        const { now } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 60_000, now });
        const scope = {
            toolName: "clockify_projects_delete",
            workspaceId: "000000000000000000000900",
            risk: "destructive" as const,
            businessArgs: { projectId: "p-1" },
        };

        for (const changed of [
            { ...scope, toolName: "clockify_tasks_delete" },
            { ...scope, workspaceId: "000000000000000000000901" },
            { ...scope, risk: "business_write" as const },
            { ...scope, businessArgs: { projectId: "p-2" } },
        ]) {
            const issued = await store.issue(scope, { id: "p-1" });
            await expect(store.consume(issued.confirmToken, changed)).rejects.toThrow(
                /does not match/i,
            );
            await expect(store.consume(issued.confirmToken, scope)).rejects.toThrow(
                /already used|not issued/i,
            );
        }
    });

    it("validates when equivalent args arrive with keys in a different order", async () => {
        const { now } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 60_000, now });
        const argsAtIssue = { b: 2, a: 1, nested: { y: 2, x: 1 } };
        const argsAtConfirm = { nested: { x: 1, y: 2 }, a: 1, b: 2 };

        const issued = await store.issue(
            {
                toolName: "clockify_projects_delete",
                workspaceId: "ws",
                risk: "destructive",
                businessArgs: argsAtIssue,
            },
            { preview: true },
        );

        await expect(
            store.consume(issued.confirmToken, {
                toolName: "clockify_projects_delete",
                workspaceId: "ws",
                risk: "destructive",
                businessArgs: argsAtConfirm,
            }),
        ).resolves.toEqual({ preview: true });
    });

    it("rejects when args actually differ", async () => {
        const { now } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 60_000, now });
        const issued = await store.issue(
            {
                toolName: "clockify_projects_delete",
                workspaceId: "ws",
                risk: "destructive",
                businessArgs: { a: 1 },
            },
            { p: 1 },
        );

        await expect(
            store.consume(issued.confirmToken, {
                toolName: "clockify_projects_delete",
                workspaceId: "ws",
                risk: "destructive",
                businessArgs: { a: 2 },
            }),
        ).rejects.toThrow(/does not match/i);
    });

    it("rejects a bogus token outright", async () => {
        const { now } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 60_000, now });
        await store.issue(scope, preview);

        await expect(store.consume("not-a-real-token", scope)).rejects.toThrow(
            /was not issued|expired|already used/i,
        );
    });

    it("is one-use even with identical args", async () => {
        const { now } = makeClock();
        const store = new ConfirmationTokenStore({ ttlMs: 60_000, now });
        const issued = await store.issue(scope, preview);

        await expect(store.consume(issued.confirmToken, scope)).resolves.toEqual(preview);
        await expect(store.consume(issued.confirmToken, scope)).rejects.toThrow();
    });
});

describe("hashCanonical order independence", () => {
    it("preserves own top-level and nested __proto__ keys in canonical JSON", () => {
        const value = JSON.parse(
            '{"z":1,"__proto__":{"polluted":"top"},"nested":{"__proto__":{"polluted":"nested"}}}',
        ) as Record<string, unknown>;

        expect(canonicalJson(value)).toBe(
            '{"__proto__":{"polluted":"top"},"nested":{"__proto__":{"polluted":"nested"}},"z":1}',
        );
        expect(({} as { polluted?: string }).polluted).toBeUndefined();
    });

    it("does not hash-collide previews that differ only in an own __proto__ value", () => {
        const first = JSON.parse('{"__proto__":{"value":"first"}}') as unknown;
        const second = JSON.parse('{"__proto__":{"value":"second"}}') as unknown;

        expect(hashCanonical(first)).not.toBe(hashCanonical(second));
    });

    it("round-trips own __proto__ keys through the stored canonical preview", async () => {
        const store = new ConfirmationTokenStore();
        const source = JSON.parse(
            '{"__proto__":{"top":true},"nested":{"__proto__":{"inner":true}}}',
        ) as unknown;
        const issued = await store.issue(scope, source);

        const consumed = (await store.consume(issued.confirmToken, scope)) as Record<
            string,
            unknown
        >;

        expect(Object.prototype.hasOwnProperty.call(consumed, "__proto__")).toBe(true);
        expect(Object.prototype.hasOwnProperty.call(consumed.nested, "__proto__")).toBe(true);
        expect(consumed).toEqual(source);
        expect(({} as { top?: boolean; inner?: boolean }).top).toBeUndefined();
    });

    it("produces the same digest for deeply reordered keys", () => {
        const a = hashCanonical({ z: 1, a: { d: 4, c: 3 }, m: [{ q: 1, p: 2 }] });
        const b = hashCanonical({ a: { c: 3, d: 4 }, m: [{ p: 2, q: 1 }], z: 1 });

        expect(a).toBe(b);
    });

    it("changes the digest when a value changes", () => {
        expect(hashCanonical({ a: 1 })).not.toBe(hashCanonical({ a: 2 }));
    });

    it("does not conflate array order", () => {
        expect(hashCanonical([1, 2, 3])).not.toBe(hashCanonical([3, 2, 1]));
    });

    it("is independent of generated object key insertion order", () => {
        const jsonLeaf = fc.oneof(
            fc.integer(),
            fc.string({ maxLength: 12 }),
            fc.boolean(),
            fc.constant(null),
        );

        fc.assert(
            fc.property(
                fc.dictionary(fc.string({ minLength: 1, maxLength: 8 }), jsonLeaf, {
                    maxKeys: 12,
                }),
                (record) => {
                    const reversed = Object.fromEntries(Object.entries(record).reverse());
                    expect(hashCanonical(record)).toBe(hashCanonical(reversed));
                },
            ),
        );
    });
});

describe("ConfirmationError", () => {
    it.each([
        [
            "unavailable",
            "confirmation token was not issued, expired, or was already used",
            "Read back the affected records before starting a fresh preview. A previous write may have applied.",
        ],
        [
            "expired",
            "confirmation token expired",
            "Start a fresh dry_run preview and review it before confirming.",
        ],
        [
            "scope_mismatch",
            "confirmation token does not match this tool call",
            "Check the tool and arguments, then start a fresh dry_run preview and review it before confirming.",
        ],
    ] as const)("states what happened and the safe next step for %s", async (reason, message, hint) => {
        vi.resetModules();
        const { ConfirmationError } = await import("../src/orchestration/confirmation.js");

        expect(new ConfirmationError(reason)).toMatchObject({ confirmation: reason, message, hint });
    });
});

describe("ConfirmationTokenStore limits", () => {
    const json = (bytes: number) => "x".repeat(bytes - 2);

    it("accepts a four-mebibyte preview by default and nothing larger", async () => {
        vi.resetModules();
        const fresh = await import("../src/orchestration/confirmation.js");
        const limit = 4 * 1024 * 1024;

        await expect(new fresh.ConfirmationTokenStore().issue(scope, json(limit))).resolves.toBeDefined();
        await expect(new fresh.ConfirmationTokenStore().issue(scope, json(limit + 1))).rejects.toThrow(
            "confirmation preview exceeds the storage limit",
        );
    });

    it.each([undefined, 0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
        "holds 256 entries when maxEntries is %s",
        async (maxEntries) => {
            const store = new ConfirmationTokenStore(maxEntries === undefined ? {} : { maxEntries });
            for (let index = 0; index < 256; index += 1) await store.issue(scope, preview);

            await expect(store.issue(scope, preview)).rejects.toThrow("at capacity");
        },
    );

    it("reports a full store with an Error", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 1 });
        await store.issue(scope, preview);

        const failure: unknown = await store.issue(scope, preview).catch((error: unknown) => error);

        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe(
            "confirmation preview storage is at capacity; consume or wait for an existing token to expire",
        );
    });

    it("returns the bytes of a consumed preview to the total", async () => {
        const store = new ConfirmationTokenStore({ maxTotalBytes: 30 });
        const first = await store.issue(scope, json(10));
        await store.issue(scope, json(10));
        await store.consume(first.confirmToken, scope);

        await expect(store.issue(scope, json(21))).rejects.toThrow("at capacity");
        await expect(store.issue(scope, json(20))).resolves.toBeDefined();
    });

    it.each([undefined, () => 1, Symbol("preview")])("refuses a preview with no JSON form", async (value) => {
        await expect(new ConfirmationTokenStore().issue(scope, value)).rejects.toThrow(
            "confirmation preview must be JSON serializable",
        );
    });

    it("refuses a stored preview that no longer matches its digest, and spends the token", async () => {
        const store = new ConfirmationTokenStore();
        const issued = await store.issue(scope, { action: "delete", projectId: "p-1" });
        for (const stored of store["tokens"].values()) stored.preview = { action: "delete", projectId: "p-2" };

        await expect(store.consume(issued.confirmToken, scope)).rejects.toThrow(
            "confirmation token preview integrity check failed",
        );
        await expect(store.consume(issued.confirmToken, scope)).rejects.toMatchObject({
            confirmation: "unavailable",
        });
    });
});

describe("ConfirmationTokenStore bindings share one store", () => {
    const json = (bytes: number) => "x".repeat(bytes - 2);
    const held = async (view: { consume: ConfirmationTokenStore["consume"] }, token: string) =>
        view.consume(token, scope).then(
            () => true,
            () => false,
        );

    it("never displaces an unbound token for a bound one", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 1 });
        const unbound = await store.issue(scope, preview);

        await expect(store.forBinding("a").issue(scope, preview)).rejects.toMatchObject({
            message: expect.stringContaining("at capacity") as string,
        });
        await expect(store.consume(unbound.confirmToken, scope)).resolves.toEqual(preview);
    });

    it("never displaces a bound token for an unbound one", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 1 });
        const a = store.forBinding("a");
        const bound = await a.issue(scope, preview);

        await expect(store.issue(scope, preview)).rejects.toMatchObject({
            message: expect.stringContaining("at capacity") as string,
        });
        await expect(a.consume(bound.confirmToken, scope)).resolves.toEqual(preview);
    });

    it("does not let the heaviest holder displace an equal one", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 2 });
        const [a, b] = [store.forBinding("a"), store.forBinding("b")];
        const first = await a.issue(scope, preview);
        const second = await b.issue(scope, preview);

        await expect(b.issue(scope, preview)).rejects.toMatchObject({
            message: expect.stringContaining("at capacity") as string,
        });
        expect(await held(a, first.confirmToken)).toBe(true);
        expect(await held(b, second.confirmToken)).toBe(true);
    });

    it("takes room from the holder with the most tokens, whatever their size", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 4 });
        const [a, b, c] = [store.forBinding("a"), store.forBinding("b"), store.forBinding("c")];
        const large = await a.issue(scope, json(400));
        const oldest = await b.issue(scope, json(10));
        const newer = [await b.issue(scope, json(10)), await b.issue(scope, json(10))];

        await c.issue(scope, preview);

        expect(await held(a, large.confirmToken)).toBe(true);
        expect(await held(b, oldest.confirmToken)).toBe(false);
        for (const { confirmToken } of newer) expect(await held(b, confirmToken)).toBe(true);
    });

    it("keeps the first heaviest holder when a later one only stores more bytes", async () => {
        const store = new ConfirmationTokenStore({ maxEntries: 3 });
        const [a, b, c] = [store.forBinding("a"), store.forBinding("b"), store.forBinding("c")];
        const oldest = await a.issue(scope, json(10));
        await a.issue(scope, json(10));
        const large = await b.issue(scope, json(400));

        await c.issue(scope, preview);

        expect(await held(a, oldest.confirmToken)).toBe(false);
        expect(await held(b, large.confirmToken)).toBe(true);
    });

    it.each([
        ["the larger holder", 10, 20, "b"],
        ["the earlier holder on a tie", 10, 10, "a"],
    ] as const)("breaks an equal token count by taking from %s", async (_label, bytesA, bytesB, loser) => {
        const store = new ConfirmationTokenStore({ maxEntries: 2 });
        const views = { a: store.forBinding("a"), b: store.forBinding("b") };
        const tokens = {
            a: (await views.a.issue(scope, json(bytesA))).confirmToken,
            b: (await views.b.issue(scope, json(bytesB))).confirmToken,
        };

        await store.forBinding("c").issue(scope, preview);

        expect(await held(views.a, tokens.a)).toBe(loser !== "a");
        expect(await held(views.b, tokens.b)).toBe(loser !== "b");
    });

    it("takes several tokens for one large preview once the request is eligible", async () => {
        const store = new ConfirmationTokenStore({ maxTotalBytes: 40 });
        const [a, b] = [store.forBinding("a"), store.forBinding("b")];
        const taken = [await a.issue(scope, json(10)), await a.issue(scope, json(10))];
        await b.issue(scope, json(10));

        const issued = await b.issue(scope, json(25));

        for (const { confirmToken } of taken) expect(await held(a, confirmToken)).toBe(false);
        expect(await held(b, issued.confirmToken)).toBe(true);
    });

    it("returns a consumed preview's bytes to its binding's quota", async () => {
        const store = new ConfirmationTokenStore({ bindingBytes: 30 });
        const a = store.forBinding("a");
        const first = await a.issue(scope, json(10));
        await a.issue(scope, json(10));
        await a.consume(first.confirmToken, scope);

        await expect(a.issue(scope, json(10))).resolves.toBeDefined();
        await expect(a.issue(scope, json(10))).resolves.toBeDefined();
        await expect(a.issue(scope, json(3))).rejects.toMatchObject({
            message: expect.stringContaining("at capacity") as string,
        });
    });

    it("forgets a binding once its last token is consumed", async () => {
        const store = new ConfirmationTokenStore();
        const a = store.forBinding("a");
        const issued = await a.issue(scope, preview);
        expect(store["holders"].size).toBe(1);

        await a.consume(issued.confirmToken, scope);

        expect(store["holders"].size).toBe(0);
    });
});
