import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, type MockClockifyServer } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError, IntentResolutionError } from "../intents.js";

const matrix = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");
type MockOptions = NonNullable<Parameters<typeof createMockClockifyServer>[0]>;
let mock: MockClockifyServer;

async function sandbox(profile = "a", failRequest?: MockOptions["failRequest"]) {
    mock = createMockClockifyServer({
        roleProfile: { matrix, role: "member", profile },
        exactLastPage: true,
        ...(failRequest && { failRequest }),
    });
    const client = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen(), maxRetries: 0 });
    return client.workspace(mock.workspaceId).withContext({ role: "member", plan: "TRIAL", region: "global" });
}

afterEach(async () => {
    await mock.close();
});

describe("workspace ensure intents", () => {
    it("keeps a name-only create independent of project features from another request", async () => {
        const ws = (await sandbox()).withContext({ plan: "FREE",
            entity: { visibility: "private", costRate: true, budget: true } });
        const created = await ws.projects.ensure("Desk work");
        expect(created.sent).toEqual({ action: "projects.create", input: { name: "Desk work" } });
        expect(created.created).toBe(true);
    });

    it.each(["projects", "tags", "clients"] as const)("creates once and then reuses a named record in %s", async (resource) => {
        const ws = await sandbox();
        const created = await ws[resource].ensure("  Night shift  ");
        const record = mock.state[resource].find((row) => row.name === "Night shift")!;
        expect(created).toEqual({
            created: true,
            resolved: { id: record.id, name: record.name },
            sent: { action: `${resource}.create`, input: { name: "Night shift" } },
            returned: record,
            warnings: [expect.stringMatching(/unknown/i)],
        });
        const reused = await ws[resource].ensure("NIGHT SHIFT");
        expect(reused).toEqual({ ...created, created: false, sent: null, warnings: [] });
        expect(mock.requests.filter((request) => request.method === "POST")).toHaveLength(1);
    });

    it.each(["projects", "tags", "clients"] as const)("reuses the record of a name with two spaces, which Clockify stores with one, in %s", async (resource) => {
        const ws = await sandbox();
        const { returned } = await ws[resource].ensure("Field work");
        await expect(ws[resource].ensure("Field  work")).resolves.toMatchObject({ created: false, sent: null, returned });
        expect(mock.requests.filter((request) => request.method === "POST")).toHaveLength(1);
    });

    it("checks restrictions only if an exact active match cannot be reused", async () => {
        const ws = (await sandbox("c")).withContext({ historical: { profile: "c", case: "tag.create" } });
        const tag = mock.state.tags[0]!;
        const found = await ws.tags.ensure(String(tag.name));
        expect(found).toMatchObject({ created: false, sent: null, returned: tag, warnings: [] });
        await expect(ws.tags.ensure("New tag")).rejects.toBeInstanceOf(IntentRefusedError);
        expect(mock.requests.map((request) => request.method)).toEqual(["GET", "GET"]);
    });

    it("shares a single create across concurrent callers and records which call sent it", async () => {
        const ws = (await sandbox()).withContext({ historical: { profile: "a", case: "client.create" } });
        const [first, second] = await Promise.all([ws.clients.ensure("Café"), ws.clients.ensure("  CAFE\u0301  ")]);
        expect(first).toMatchObject({ created: true, warnings: [], sent: { action: "clients.create" } });
        expect(second).toEqual({ ...first, created: false, sent: null });
        expect(mock.requests.map((request) => request.method)).toEqual(["GET", "POST"]);
    });

    it("lists ambiguous matches across pages without sending a write", async () => {
        const ws = await sandbox();
        const first = { id: "111111111111111111111111", name: "Service", archived: false };
        const last = { id: "222222222222222222222222", name: "Service", archived: false };
        mock.state.projects.push(first, ...Array.from({ length: 200 }, (_, i) => ({
            id: (i + 10000).toString(16).padStart(24, "0"), name: `Service ${i}`, archived: false,
        })), last);
        const outcome = ws.projects.ensure("Service");
        await expect(outcome).rejects.toBeInstanceOf(IntentResolutionError);
        await expect(outcome).rejects.toMatchObject({
            kind: "ambiguous",
            candidates: [
                expect.objectContaining({ id: first.id, name: first.name }),
                expect.objectContaining({ id: last.id, name: last.name }),
            ],
        });
        expect(mock.requests.some((request) => request.method !== "GET")).toBe(false);
    });

    it("uses only an exact active match even if an archived record shares its name", async () => {
        const ws = await sandbox();
        const active = { id: "111111111111111111111111", name: "Service", archived: false };
        mock.state.tags.push(
            { ...active, id: "222222222222222222222222", archived: true },
            { ...active, id: "333333333333333333333333", name: "Service Desk" },
            active,
        );
        expect(await ws.tags.ensure("service")).toMatchObject({ created: false, returned: active, sent: null });
        expect(mock.requests.map((request) => request.method)).toEqual(["GET"]);
    });

    it("never creates from a partial search even if no match was visible on the first page", async () => {
        let page = 0;
        const ws = await sandbox("a", ({ method }) => method === "GET" && ++page === 2 ? 403 : undefined);
        mock.state.tags.push(...Array.from({ length: 201 }, (_, i) => ({
            id: (i + 10000).toString(16).padStart(24, "0"), name: `Service ${i}`, archived: false,
        })));
        await expect(ws.tags.ensure("Service 200")).rejects.toMatchObject({ kind: "incomplete" });
        expect(mock.requests.map((request) => request.method)).toEqual(["GET", "GET"]);
    });

    it("keeps the attempted write in the receipt if a concurrent creator wins", async () => {
        const winner = { id: "333333333333333333333333", name: "Night shift", archived: false };
        const ws = await sandbox("a", ({ method }) => {
            if (method !== "POST") return;
            mock.state.tags.push(winner);
            return 409;
        });
        const receipt = await ws.tags.ensure(winner.name);
        expect(receipt).toMatchObject({
            returned: winner,
            created: false,
            sent: { action: "tags.create", input: { name: winner.name } },
        });
        expect(receipt.warnings.join(" ")).toMatch(/second lookup/i);
        expect(mock.requests.map((request) => request.method)).toEqual(["GET", "POST", "GET"]);
    });

    it("rejects blank names before reading or writing", async () => {
        const ws = await sandbox();
        await expect(ws.projects.ensure("   ")).rejects.toBeInstanceOf(TypeError);
        expect(mock.requests).toEqual([]);
    });
});
