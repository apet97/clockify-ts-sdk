import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as fixtures, type MockClockifyServer } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";

const matrix = fileURLToPath(new URL("../../spec/evidence/role-access-matrix.json", import.meta.url));
const start = "2026-01-15T10:00:00.000Z";
const end = "2026-01-15T10:30:00.000Z";
let mock: MockClockifyServer;

/** A workspace whose first write of each method is refused with Clockify's own 429, which applies nothing. `meanwhile` runs at the refusal. */
async function refusingOnce(meanwhile: (method: string) => void = () => undefined) {
    mock = createMockClockifyServer({ roleProfile: { matrix, role: "member", profile: "a" }, exactLastPage: true });
    const baseUrl = await mock.listen();
    const refused = new Set<string>();
    const client = createClockifyClient({
        apiKey: "mock", baseUrl, maxRetries: 0,
        fetch: async (input, init) => {
            const method = init?.method ?? (input instanceof Request ? input.method : "GET");
            if (method !== "GET" && !refused.has(method)) {
                refused.add(method);
                meanwhile(method);
                return Response.json({ code: 429, message: "Too many requests!" }, { status: 429, headers: { "Retry-After": "0" } });
            }
            return fetch(input, init);
        },
    });
    return client.workspace(mock.workspaceId).withContext({ role: "member", plan: "TRIAL", region: "global" });
}

const writes = () => mock.requests.filter(({ method }) => method !== "GET").map(({ method }) => method);

afterEach(async () => {
    await mock.close();
});

describe("intents resend a write after Clockify's own 429", () => {
    it("ws.work.log", async () => {
        const ws = (await refusingOnce()).withContext({ userId: mock.userId });
        const receipt = await ws.work.log({ start, duration: "30m", description: "Handover", project: fixtures.projects.public.name });
        expect(receipt.returned).toEqual(mock.state.entries.at(-1));
        expect(writes()).toEqual(["POST"]);
    });

    it("ws.work.start and ws.work.stop", async () => {
        const base = await refusingOnce();
        const ws = (await base.withSettings("member")).withContext({ userId: mock.userId });
        const began = await ws.work.start({ start, project: fixtures.projects.public.name });
        expect(began.returned).toMatchObject({ timeInterval: { start, end: null } });
        const stopped = await ws.work.stop({ end });
        expect(stopped.returned).toMatchObject({ id: began.returned.id, timeInterval: { start, end } });
        expect(writes()).toEqual(["POST", "PATCH"]);
    });

    it("ws.work.start starts no timer over one that the user started by hand during the pause", async () => {
        const byHand = { start: "2026-01-15T10:05:00.000Z", end: null };
        const base = await refusingOnce(() => { mock.state.entries.push({ ...structuredClone(mock.state.entries[0]!), id: "f".repeat(24), userId: mock.userId, timeInterval: byHand }); });
        const ws = (await base.withSettings("member")).withContext({ userId: mock.userId });
        await expect(ws.work.start({ start, project: fixtures.projects.public.name })).rejects.toMatchObject({ name: "IntentRefusedError", message: "A timer is already running." });
        expect(writes()).toEqual([]);
    });

    it("ws.work.stop stops no other timer that the user started by hand during the pause", async () => {
        const base = await refusingOnce((method) => {
            if (method !== "PATCH") return;
            const first = mock.state.entries.at(-1)!;
            mock.state.entries.push({ ...structuredClone(first), id: "f".repeat(24), timeInterval: { start: "2026-01-15T10:05:00.000Z", end: null } });
            first.timeInterval = { start, end: "2026-01-15T10:05:00.000Z" };
        });
        const ws = (await base.withSettings("member")).withContext({ userId: mock.userId });
        await ws.work.start({ start, project: fixtures.projects.public.name });
        await expect(ws.work.stop({ end })).rejects.toMatchObject({ name: "IntentRefusedError" });
        expect(writes()).toEqual(["POST"]);
        expect(mock.state.entries.at(-1)).toMatchObject({ timeInterval: { end: null } });
    });

    it.each(["projects", "tags", "clients"] as const)("%s.ensure", async (resource) => {
        const ws = await refusingOnce();
        const created = await ws[resource].ensure("Night shift");
        expect(created.created).toBe(true);
        expect(mock.state[resource].filter((row) => row.name === "Night shift")).toHaveLength(1);
        expect(writes()).toEqual(["POST"]);
    });
});
