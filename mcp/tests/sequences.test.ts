import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";

// Each scenario follows the action a tool returned, verbatim, through the stdio transport, and then checks the
// state that Clockify (the role-aware mock) holds afterwards. A hint that exists is not enough: it must run.

const MCP_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const MCP_ROOT = path.resolve(import.meta.dirname, "..");
const MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");

type Ref = { type: string; id: string; state?: string };
type Envelope = {
    ok: boolean;
    data?: Record<string, unknown>;
    ids?: Record<string, string>;
    changed?: { created?: Ref[]; updated?: Ref[]; deleted?: Ref[] };
    warnings?: Array<{ code: string; message?: string }>;
    next?: Array<{ tool: string; args?: Record<string, unknown> }>;
    error?: { code: string; message: string; status?: number };
    recovery?: { hint?: string; tool?: string; args?: Record<string, unknown>; retryable?: boolean };
};

let close: () => Promise<void> = async () => {};
afterEach(async () => {
    await close();
    close = async () => {};
});

async function session(role: "owner" | "member" | "project_manager" | "team_manager" | "admin", profile: string, tools = "full") {
    // "admin" is the plain mock: every route answers as it does for a workspace admin.
    const mock: MockClockifyServer = createMockClockifyServer(role === "admin" ? {} : { roleProfile: { matrix: MATRIX, role, profile } });
    const baseUrl = await mock.listen(0);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    Object.assign(env, {
        CLOCKIFY_API_KEY: "mock-api-key-for-sequence-tests",
        CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
        CLOCKIFY_BASE_URL: baseUrl,
        CLOCKIFY_MCP_TOOLS: tools,
    });
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", MCP_ENTRY], cwd: MCP_ROOT, env });
    const client = new Client({ name: "sequence-test", version: "0.0.0" });
    await client.connect(transport);
    close = async () => {
        await client.close();
        await mock.close();
    };
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Envelope> =>
        (await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope;
    const served = () => mock.requests.map((request) => `${request.method} ${request.status} ${request.case ?? "-"}`);
    return { call, served, mock, client };
}

type MockEntry = { id: string; taskId?: string; description?: string; timeInterval: { end: string | null } };
const entryIn = (mock: MockClockifyServer, id: string | undefined) =>
    (mock.state.entries as unknown as MockEntry[]).find((item) => item.id === id) as MockEntry;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");

describe("a timer repaired and stopped with an explicit end", () => {
    it("completes once and returns a receipt for the stopped entry", async () => {
        const { call, served, mock } = await session("member", "b");
        const started = await call("clockify_start_work", { project: FX.projects.joined.name, start: hoursAgo(2) });
        expect(started.ok).toBe(true);
        const entryId = started.ids?.entryId;
        const end = hoursAgo(1);

        const stopped = await call("clockify_stop_work", { task: FX.tasks.joined.name, end });

        expect(stopped.error).toBeUndefined();
        expect(stopped.ok).toBe(true);
        expect(stopped.changed?.updated?.map((ref) => ref.id)).toEqual([entryId]);
        expect(served().filter((line) => line.includes(" 404 "))).toEqual([]);
        const entry = entryIn(mock, entryId);
        expect(entry.taskId).toBe(FX.tasks.joined.id);
        expect(Date.parse(String(entry.timeInterval.end))).toBe(Date.parse(end));

        // The receipt's next step runs, and no timer is left running.
        const status = await call("clockify_status");
        expect(status.ok).toBe(true);
        expect((status.data as { runningTimer?: unknown } | undefined)?.runningTimer ?? null).toBeNull();
    });

    it("keeps the repair in the receipt when the stop is refused afterwards", async () => {
        // Profile f needs a tag and a description: the description is set, the tag is still missing.
        const { call, mock } = await session("member", "f");
        const started = await call("clockify_start_work", { project: FX.projects.joined.name, task: FX.tasks.joined.name, start: hoursAgo(2) });
        expect(started.ok).toBe(true);
        const entryId = started.ids?.entryId;

        const refused = await call("clockify_stop_work", { description: "Repaired", end: hoursAgo(1) });

        expect(refused.ok).toBe(false);
        expect(refused.error?.message).toMatch(/tag/i);
        expect(refused.changed?.updated?.map((ref) => ref.id)).toEqual([entryId]);
        const entry = entryIn(mock, entryId);
        expect(entry.description).toBe("Repaired");
        expect(entry.timeInterval.end).toBeNull();
    });
});

describe("a full-replacement write confirmed after someone else changed the record", () => {
    it("refuses the stale invoice body, and a fresh preview keeps the other writer's edit", async () => {
        const { call, mock } = await session("admin", "-");
        const invoice = mock.state.invoices[0] as { id: string; note: string };

        const preview = await call("clockify_invoices_update", { invoiceId: invoice.id, subject: "New subject", dry_run: true });
        expect(preview.ok).toBe(true);
        const confirm = preview.next?.[0];
        expect(confirm?.args?.confirm_token).toBeTruthy();

        invoice.note = "Edited by someone else";
        const refused = await call(confirm!.tool, confirm!.args);

        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("conflict");
        expect(refused.recovery?.hint).toMatch(/dry_run/);
        expect(mock.state.lastInvoicePut).toBeNull();
        expect(invoice.note).toBe("Edited by someone else");

        const again = await call("clockify_invoices_update", { invoiceId: invoice.id, subject: "New subject", dry_run: true });
        const applied = await call(again.next![0]!.tool, again.next![0]!.args);
        expect(applied.ok).toBe(true);
        expect(mock.state.lastInvoicePut).toMatchObject({ subject: "New subject", note: "Edited by someone else" });
    });

    it("refuses the stale body when the other writer changed the same field the preview sets", async () => {
        const { call, mock } = await session("admin", "-");
        const invoice = mock.state.invoices[0] as { id: string; subject: string };

        const preview = await call("clockify_invoices_update", { invoiceId: invoice.id, subject: "New subject", dry_run: true });
        invoice.subject = "Subject set by someone else";
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(mock.state.lastInvoicePut).toBeNull();
        expect(invoice.subject).toBe("Subject set by someone else");
    });

    it("refuses a membership replacement after someone else changed the project's members", async () => {
        const { call, mock } = await session("owner", "a");
        const project = (mock.state.projects as Array<{ id: string; memberships: Array<{ userId: string }> }>).find((item) => item.id === FX.projects.joined.id)!;
        const others = project.memberships.filter((member) => member.userId !== FX.otherUserId);

        const preview = await call("clockify_projects_memberships_update", { projectId: project.id, memberships: others.map((member) => ({ userId: member.userId })), dry_run: true });
        expect(preview.ok).toBe(true);
        project.memberships = [...project.memberships, { ...project.memberships[0]!, userId: "0000000000000000000000ff" }];
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(project.memberships.map((member) => member.userId)).toContain("0000000000000000000000ff");
    });

    it("refuses an estimate replacement after someone else changed that estimate", async () => {
        const { call, mock } = await session("owner", "a");
        const project = (mock.state.projects as Array<{ id: string; timeEstimate: { estimate: string } }>).find((item) => item.id === FX.projects.joined.id)!;

        const preview = await call("clockify_projects_estimates_update", { projectId: project.id, timeEstimate: "PT40H", dry_run: true });
        expect(preview.ok).toBe(true);
        project.timeEstimate = { ...project.timeEstimate, estimate: "PT10H" };
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(project.timeEstimate.estimate).toBe("PT10H");
    });

    it("refuses a demo cleanup after a matched project was renamed, before anything is deleted", async () => {
        const { call, mock } = await session("owner", "a");
        const seeded = await call("clockify_demo_seed", { prefix: "DEMO-safe" });
        expect(seeded.error).toBeUndefined();
        const preview = await call("clockify_demo_cleanup", { prefix: "DEMO-safe", dry_run: true });
        expect(preview.error, JSON.stringify(mock.requests.filter((request: { status: number }) => request.status === 404))).toBeUndefined();
        const project = (mock.state.projects as Array<{ id: string; name: string }>).find((item) => item.name.startsWith("DEMO-safe"))!;
        project.name = "Renamed by someone else";
        const before = mock.requests.length;

        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(mock.requests.slice(before).filter((request: { method: string }) => request.method !== "GET")).toEqual([]);
        expect(project.name).toBe("Renamed by someone else");
    });

    it("refuses the stale archive body of a project delete", async () => {
        const { call, mock } = await session("admin", "-");
        const project = mock.state.projects[0] as { id: string; name: string; note?: string };
        project.note = "Before the preview";

        const preview = await call("clockify_projects_delete", { projectId: project.id, dry_run: true });
        expect(preview.ok).toBe(true);
        project.note = "Changed after the preview";
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("conflict");
        expect(project.note).toBe("Changed after the preview");
    });
});
