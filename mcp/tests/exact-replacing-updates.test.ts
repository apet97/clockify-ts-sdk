import { randomBytes, randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createContext } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { createWorkspaceAccessMemo } from "../src/workspace-diagnostics.js";

const workspaceId = randomBytes(12).toString("hex");
const userId = randomBytes(12).toString("hex");
const closing: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

const project = {
    id: "p1",
    name: "Old",
    billable: true,
    public: false,
    archived: false,
    clientId: "c1",
    color: "#112233",
    note: "keep me",
};

async function session(records: Record<string, unknown>, plan = "PRO") {
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname.replace(`/api/v1/workspaces/${workspaceId}`, "");
        if (request.method === "GET") {
            return path in records ? Response.json(records[path]) : new Response("not found", { status: 404 });
        }
        const text = await request.text();
        const body: unknown = text === "" ? undefined : JSON.parse(text);
        sent.push({ method: request.method, path, body });
        return Response.json(body ?? {});
    });
    const ctx = createContext({ apiKey: randomUUID(), workspaceId, fetch });
    ctx.workspaceAccess = createWorkspaceAccessMemo(async () => ({ id: workspaceId, featureSubscriptionType: plan, workspaceSettings: {} }));
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "exact-replacing-updates-test", version: "1" });
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const block = result.content[0];
        return {
            isError: result.isError === true,
            text: block?.type === "text" ? block.text : "",
            data: ((result.structuredContent ?? {}) as { data?: Record<string, unknown> }).data ?? {},
        };
    };
    const write = async (name: string, args: Record<string, unknown>) => {
        const preview = await call(name, { ...args, dry_run: true });
        expect(preview.isError, preview.text).toBe(false);
        const done = await call(name, { ...args, confirm_token: preview.data.confirm_token });
        expect(done.isError, done.text).toBe(false);
        return preview.data.preview as Record<string, unknown>;
    };
    return { call, write, sent };
}

describe("exact tools for operations an update builder replaces", () => {
    it("carries the fields a project PUT would reset, and warns which were carried", async () => {
        const { write, sent } = await session({ "/projects/p1": project });
        const preview = await write("clockify_api_projects_update", { path: { projectId: "p1" }, body: { name: "New" } });
        const body = { name: "New", billable: true, isPublic: false, archived: false, clientId: "c1", color: "#112233", note: "keep me" };
        expect(sent).toEqual([{ method: "PUT", path: "/projects/p1", body }]);
        expect(preview.body).toEqual(body);
        expect(preview.carried).toEqual(expect.arrayContaining(["billable", "isPublic", "archived", "clientId", "color", "note"]));
        expect(JSON.stringify(preview.warnings)).toContain("isPublic");
    });

    it("sends isPublic: true for a project on the Free plan", async () => {
        const { write, sent } = await session({ "/projects/p1": project }, "FREE");
        await write("clockify_api_projects_update", { path: { projectId: "p1" }, body: { name: "New" } });
        expect(sent).toEqual([{ method: "PUT", path: "/projects/p1", body: expect.objectContaining({ name: "New", isPublic: true }) }]);
    });

    it("refuses a private project on the Free plan before anything is sent", async () => {
        const { call, sent } = await session({ "/projects/p1": project }, "FREE");
        const refused = await call("clockify_api_projects_update", { path: { projectId: "p1" }, body: { name: "New", isPublic: false }, dry_run: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/Free plan/);
        expect(sent).toEqual([]);
    });

    it("keeps what a bulk update of time entries leaves out, and names it in the preview", async () => {
        const stored = { description: "kept", projectId: "p1", taskId: "t1", tagIds: ["g1", "g2"] };
        const { write, sent } = await session({ "/time-entries/e1": { ...stored, id: "e1" }, "/time-entries/e2": { ...stored, id: "e2" } });
        const times = { start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z", billable: true };
        const preview = await write("clockify_api_time_entries_start_timer", {
            path: { userId }, body: [{ ...times, id: "e1" }, { ...times, id: "e2", description: "new", tagIds: [] }],
        });
        expect(sent).toEqual([{ method: "PUT", path: `/user/${userId}/time-entries`, body: [
            { ...times, ...stored, id: "e1" }, { ...times, ...stored, id: "e2", description: "new", tagIds: [] },
        ] }]);
        expect(preview.carried).toEqual(["[0].description", "[0].projectId", "[0].taskId", "[0].tagIds", "[1].projectId", "[1].taskId"]);
    });

    it("sends the caller's body unchanged for an operation no builder replaces", async () => {
        const { write, sent } = await session({});
        await write("clockify_api_tags_create", { body: { name: "Fresh" } });
        expect(sent).toEqual([{ method: "POST", path: "/tags", body: { name: "Fresh" } }]);
    });
});
