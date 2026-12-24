// Jest, and Vitest with --pool=vmThreads, run a test file in a VM context that gets structuredClone from outside. The copies that it
// makes there have another Object.prototype and another Array.prototype than the code of the emulator.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { runInNewContext } from "node:vm";
import { createClockifyEmulator } from "../emulator.mjs";
import { isDeepStrictEqual } from "../entry-shapes.mjs";

const foreignClone = runInNewContext(`(function clone(value) {
    if (Array.isArray(value)) return Array.from(value, clone);
    if (value === null || typeof value !== "object" || !["Object", "Array"].includes(value.constructor?.name)) return value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clone(item)]));
})`);
const own = globalThis.structuredClone;
beforeEach(() => { globalThis.structuredClone = foreignClone; });
afterEach(() => { globalThis.structuredClone = own; });

test("the twin answers in a VM context as in plain Node.js", async () => {
    const twin = createClockifyEmulator({ rateLimit: false });
    const base = "/workspaces/" + twin.workspaceId;
    const send = async (path, method = "GET", body) => {
        const answer = await twin.fetch(base + path, { method, ...(body && { body: JSON.stringify(body) }) });
        return [answer.status, await answer.json()];
    };
    const [status, projects] = await send("/projects");
    assert.equal(status, 200, JSON.stringify(projects));
    assert.ok(projects.length > 0);
    const [created, tag] = await send("/tags", "POST", { name: "Local" });
    assert.equal(created, 201, JSON.stringify(tag));
    assert.equal((await send("/time-entries", "POST", { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z" }))[0], 201);
    assert.equal((await send("/user/" + twin.userId + "/time-entries"))[1].length > 0, true);
});

test("plain data is equal by its keys and values, whatever realm made it", () => {
    const value = { roles: [{ role: "PROJECT_MANAGER", entities: [{ id: "a" }] }], none: null, half: 0.5 };
    assert.equal(isDeepStrictEqual(value, foreignClone(value)), true);
    assert.equal(isDeepStrictEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
    assert.equal(isDeepStrictEqual(NaN, NaN), true);
    for (const [left, right] of [[{ a: 1 }, { a: "1" }], [{ a: undefined }, {}], [{ a: undefined }, { b: undefined }], [[], {}], [[1], [1, 2]], [null, {}], [[1, 2], [2, 1]], [undefined, null]]) {
        assert.equal(isDeepStrictEqual(left, right), false, JSON.stringify([left, right]));
    }
});
