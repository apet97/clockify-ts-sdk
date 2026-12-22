import { randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createContext } from "../src/client.js";
import { buildServer } from "../src/server.js";

// A tool that answers ok has changed what it says it changed: each case writes with a tool and reads the record from the twin, which
// answers as the recordings of Clockify do.

type Json = Record<string, unknown>;

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

async function session() {
    const twin = createClockifyEmulator({ rateLimit: false });
    const sent: { method: string; path: string; body: unknown }[] = [];
    const fetch: typeof globalThis.fetch = async (input, init) => {
        const request = new Request(input, init);
        if (request.method !== "GET") {
            const text = await request.clone().text();
            sent.push({ method: request.method, path: new URL(request.url).pathname, body: text === "" ? undefined : JSON.parse(text) });
        }
        return twin.fetch(request);
    };
    const ctx = createContext({ apiKey: randomUUID(), workspaceId: twin.workspaceId, fetch });
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "writes-read-back-test", version: "1" });
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const call = async (name: string, args: Json) => {
        const result = await client.callTool({ name, arguments: args });
        return { isError: result.isError === true, text: JSON.stringify(result.structuredContent ?? result.content), data: ((result.structuredContent as { data?: Json } | undefined)?.data ?? {}) };
    };
    const write = async (name: string, args: Json) => {
        const preview = await call(name, { ...args, dry_run: true });
        expect(preview.isError, preview.text).toBe(false);
        const done = await call(name, { ...args, confirm_token: preview.data.confirm_token });
        expect(done.isError, done.text).toBe(false);
        return done.data;
    };
    return { twin, client: ctx.client, workspaceId: twin.workspaceId, sent, call, write };
}

describe("a project estimate", () => {
    async function newProject() {
        const world = await session();
        const target = { workspaceId: world.workspaceId, projectId: String((await world.client.projects.create({ workspaceId: world.workspaceId, name: "New project" })).id) };
        world.sent.length = 0;
        const estimates = async () => {
            const { timeEstimate, budgetEstimate } = await world.client.projects.get(target);
            return { timeEstimate, budgetEstimate };
        };
        return { ...world, projectId: target.projectId, estimates };
    }

    it.each([
        ["time", { timeEstimate: "PT40H" }, { timeEstimate: { estimate: "PT40H", type: "MANUAL", active: true } }],
        ["money", { budgetEstimate: 100000 }, { budgetEstimate: { estimate: 100000, type: "MANUAL", active: true } }],
    ])("that the tool sets on a new project is in force: %s", async (_kind, args, stored) => {
        const { projectId, write, estimates } = await newProject();
        await write("clockify_projects_estimates_update", { projectId, ...args });
        expect(await estimates()).toMatchObject(stored);
    });

    it("that the exact tool sets on a new project is in force", async () => {
        const { projectId, write, estimates } = await newProject();
        await write("clockify_api_projects_update_estimate", { path: { projectId }, body: { timeEstimate: { estimate: "PT40H", active: true } } });
        expect(await estimates()).toMatchObject({ timeEstimate: { estimate: "PT40H", type: "MANUAL", active: true } });
    });

    it.each([
        ["the tool, with active: false", "clockify_projects_estimates_update", (projectId: string) => ({ projectId, timeEstimate: "PT40H", active: false }), /drops a new amount with active: false.*PT0S/],
        ["the exact tool, without active", "clockify_api_projects_update_estimate", (projectId: string) => ({ path: { projectId }, body: { timeEstimate: { estimate: "PT40H" } } }), /active: true/],
        ["the tool, with two amounts", "clockify_projects_estimates_update", (projectId: string) => ({ projectId, timeEstimate: "PT40H", budgetEstimate: 5000 }), /budgetEstimate or timeEstimate/],
    ])("that Clockify would drop is refused before anything is sent: %s", async (_case, name, args, message) => {
        const { projectId, call, sent } = await newProject();
        const refused = await call(name, { ...args(projectId), dry_run: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(message);
        expect(sent).toEqual([]);
    });

    it("turns the other one off, which keeps its amount, and is turned off by its own amount with active: false", async () => {
        const { projectId, write, estimates } = await newProject();
        await write("clockify_projects_estimates_update", { projectId, timeEstimate: "PT40H" });
        await write("clockify_projects_estimates_update", { projectId, budgetEstimate: 100000 });
        expect(await estimates()).toMatchObject({ timeEstimate: { estimate: "PT40H", active: false }, budgetEstimate: { estimate: 100000, active: true } });
        await write("clockify_projects_estimates_update", { projectId, budgetEstimate: 100000, active: false });
        expect(await estimates()).toMatchObject({ timeEstimate: { estimate: "PT40H", active: false }, budgetEstimate: { estimate: 100000, active: false } });
    });
});

describe("a time-off request", () => {
    const policy = "Mock Vacation";
    // No recording shows a request with halfDayPeriod "NOT_DEFINED". Clockify writes that value itself into a request without a half day.
    it.each([
        ["clockify_request_time_off", { policy, start: "2027-02-01", days: 1 }],
        ["clockify_time_off_requests_submit", { policyId: policy, start: "2027-02-01", days: 1 }],
        ["clockify_time_off_requests_create_for_user", { policyId: policy, userId: "me", start: "2027-02-01", days: 1, note: "Family" }],
    ])("for whole days is filed without a half: %s", async (name, args) => {
        const { write, sent } = await session();
        const filed = await write(name, args);
        expect(filed.timeOffPeriod).toMatchObject({ halfDay: false, period: { start: "2027-02-01T00:00:00Z", end: "2027-02-01T23:59:59Z" } });
        expect(sent).toHaveLength(1);
        expect(sent[0]!.body).toMatchObject({ timeOffPeriod: { isHalfDay: false } });
        expect(sent[0]!.body).not.toHaveProperty("timeOffPeriod.halfDayPeriod");
    });

    it.each([
        ["clockify_request_time_off", { policy, start: "2027-02-01", days: 1, half_day: true, half_day_period: "SECOND_HALF" }],
        ["clockify_time_off_requests_submit", { policyId: policy, start: "2027-02-01", days: 1, isHalfDay: true, halfDayPeriod: "SECOND_HALF" }],
    ])("for half a day names the half: %s", async (name, args) => {
        const { call } = await session();
        const preview = await call(name, { ...args, dry_run: true });
        expect(preview.text).toContain('"isHalfDay":true,"halfDayPeriod":"SECOND_HALF"');
    });
});
