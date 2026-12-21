import { randomBytes, randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";

import { createContext } from "../src/client.js";
import { buildServer } from "../src/server.js";

const workspaceId = randomBytes(12).toString("hex");
const userId = randomBytes(12).toString("hex");
const invoice = { clientId: "c".repeat(24), currency: "USD", dueDate: "2026-12-31T00:00:00Z", issuedDate: "2026-12-01T00:00:00Z", number: "1" };
const entryId = randomBytes(12).toString("hex");
const projectId = randomBytes(12).toString("hex");
// The developer workspace's recorded role settings, with a lock date after every start below.
const locked = {
    onlyAdminsCreateProject: true, onlyAdminsCreateTag: false, onlyAdminsCreateTask: false,
    onlyAdminsSeeBillableRates: true, timeTrackingMode: "DEFAULT", lockTimeEntries: "2099-01-01T00:00:00Z",
};
const closing: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

/** A workspace on `plan` whose signed-in user holds `roles`; every write is recorded and answered. */
async function session(plan: string, roles: Array<{ role: string }>, settings: Record<string, unknown> = {}) {
    const writes: string[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        if (request.method !== "GET") {
            writes.push(`${request.method} ${pathname}`);
            return Response.json({ id: "inv-1" });
        }
        if (pathname.endsWith("/user")) return Response.json({ id: userId, email: "me@example.com" });
        if (pathname.endsWith(`/workspaces/${workspaceId}`)) {
            return Response.json({ id: workspaceId, featureSubscriptionType: plan, workspaceSettings: settings });
        }
        if (pathname.endsWith(`/workspaces/${workspaceId}/users`)) return Response.json([{ id: userId, status: "ACTIVE", roles }]);
        if (pathname.includes("/time-entries/")) return Response.json({ id: entryId, timeInterval: { start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" } });
        if (pathname.includes("/projects/")) return Response.json({ id: projectId, name: "P", public: true, billable: false, color: "#000000", archived: false });
        return Response.json([]);
    };
    const ctx = createContext({ apiKey: randomUUID(), workspaceId, fetch });
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "write-guard-test", version: "1" });
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const preview = async () => {
        const result = await client.callTool({ name: "clockify_api_invoices_create", arguments: { body: invoice, dry_run: true } });
        return { isError: result.isError === true, envelope: (result.structuredContent ?? {}) as Record<string, unknown> };
    };
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        return { isError: result.isError === true, envelope: (result.structuredContent ?? {}) as Record<string, unknown> };
    };
    return { preview, call, writes };
}

describe("MCP exact write guard", () => {
    it("refuses the preview of a write the workspace plan lacks, naming the required plan", async () => {
        const { preview, writes } = await session("FREE", []);
        const refused = await preview();
        expect(refused.isError).toBe(true);
        expect(refused.envelope).toMatchObject({ error: { code: "feature_unavailable" }, recovery: { retryable: false } });
        expect(JSON.stringify(refused.envelope)).toMatch(/Required plan: STANDARD/);
        expect(writes).toEqual([]);
    });

    it("refuses the preview of a write the measured role table denies", async () => {
        const { preview, writes } = await session("PRO", []);
        const refused = await preview();
        expect(refused.isError).toBe(true);
        expect(refused.envelope).toMatchObject({ error: { code: "role_access_restricted" } });
        expect(writes).toEqual([]);
    });

    it("issues the preview when the plan and the role allow the write", async () => {
        const { preview } = await session("PRO", [{ role: "WORKSPACE_ADMIN" }]);
        const issued = await preview();
        expect(issued.isError).toBe(false);
        expect((issued.envelope.data as { confirm_token?: unknown }).confirm_token).toEqual(expect.any(String));
    });
});

describe("MCP curated write guard", () => {
    it.each([
        ["clockify_entries_log", { description: "Work", start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" }],
        ["clockify_timer_start", { description: "Work" }],
        ["clockify_entries_update", { timeEntryId: entryId, start: "2026-12-01T09:00:00Z", dry_run: true }],
        ["clockify_entries_delete", { timeEntryId: entryId, dry_run: true }],
    ] as const)("%s refuses a member's entry before the lock date before anything is sent", async (tool, args) => {
        const { call, writes } = await session("PRO", [], locked);
        const refused = await call(tool, args);
        expect(refused.isError).toBe(true);
        expect(refused.envelope).toMatchObject({ error: { code: "role_access_restricted" } });
        expect(writes).toEqual([]);
    });

    it("clockify_projects_create refuses a private project on Free before anything is sent", async () => {
        const { call, writes } = await session("FREE", [{ role: "WORKSPACE_ADMIN" }]);
        const refused = await call("clockify_projects_create", { name: "Private", isPublic: false });
        expect(refused.envelope).toMatchObject({ error: { code: "feature_unavailable" } });
        expect(JSON.stringify(refused.envelope)).toMatch(/Required plan: BASIC/);
        expect(writes).toEqual([]);
    });

    it("clockify_projects_update refuses a project update the measured role table denies before anything is sent", async () => {
        // Role profile a is a recorded settings state in which a member's project update is refused.
        const { call, writes } = await session("PRO", [], { roleProfile: "a" });
        const refused = await call("clockify_projects_update", { projectId, name: "Renamed" });
        expect(refused.envelope).toMatchObject({ error: { code: "role_access_restricted" } });
        expect(writes).toEqual([]);
    });
});
