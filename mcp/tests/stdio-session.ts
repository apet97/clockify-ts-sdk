import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach } from "vitest";

import { createMockClockifyServer, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";

const MCP_ROOT = path.resolve(import.meta.dirname, "..");
export const ROLE_MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");
const ENTRIES = {
    src: ["--import", "tsx", path.join(MCP_ROOT, "src/index.ts")],
    dist: [path.join(MCP_ROOT, "dist/index.js")],
} as const;

export type MockRole = "owner" | "member" | "project_manager" | "team_manager";
export type MockOptions = Omit<NonNullable<Parameters<typeof createMockClockifyServer>[0]>, "roleProfile">;

type Ref = { type: string; id: string; state?: string };
export type Envelope = {
    ok: boolean;
    action?: string;
    data?: Record<string, unknown>;
    ids?: Record<string, string>;
    changed?: { created?: Ref[]; updated?: Ref[]; deleted?: Ref[]; reused?: Ref[] };
    warnings?: Array<{ code: string; message?: string }>;
    clarification?: { question?: string; field?: string; candidates?: unknown[] };
    next?: Array<{ tool: string; args?: Record<string, unknown>; reason?: string; needs?: string[] }>;
    error?: { code: string; message: string; status?: number; confirmation?: string; stage?: string };
    recovery?: { hint?: string; tool?: string; args?: Record<string, unknown>; retryable?: boolean; retryAfterSeconds?: number };
};

export type SessionOptions = MockOptions & {
    /** The tool surface, as CLOCKIFY_MCP_TOOLS takes it. */
    tools?: string;
    /** src runs the TypeScript through tsx; dist runs the build, which starts about three times faster. */
    entry?: keyof typeof ENTRIES;
    clientName?: string;
};

export type StdioSession = Awaited<ReturnType<typeof openStdioSession>>;

/** "admin" is the plain mock: every route answers as it does for a workspace admin. */
export async function openStdioSession(role: MockRole | "admin", profile: string, options: SessionOptions = {}) {
    const { tools = "full", entry = "src", clientName = "stdio-session-test", ...mockOptions } = options;
    const mock: MockClockifyServer = createMockClockifyServer(role === "admin" ? mockOptions : { ...mockOptions, roleProfile: { matrix: ROLE_MATRIX, role, profile } });
    const baseUrl = await mock.listen(0);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    Object.assign(env, {
        CLOCKIFY_API_KEY: "mock-api-key-for-stdio-tests",
        CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
        CLOCKIFY_BASE_URL: baseUrl,
        CLOCKIFY_MCP_TOOLS: tools,
    });
    const transport = new StdioClientTransport({ command: process.execPath, args: [...ENTRIES[entry]], cwd: MCP_ROOT, env });
    const client = new Client({ name: clientName, version: "0.0.0" });
    await client.connect(transport);
    const close = async () => {
        await client.close();
        await mock.close();
    };
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Envelope> =>
        (await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope;
    const served = () => mock.requests.map((request) => `${request.method} ${request.status} ${request.case ?? "-"}`);
    /**
     * A timer started in Clockify itself, not through the server. Clockify starts one that lacks a field the workspace
     * requires; the server's write guard refuses to.
     */
    const startTimerInClockify = async (body: Record<string, unknown>): Promise<string> => {
        const response = await fetch(`${baseUrl}/workspaces/${mock.workspaceId}/time-entries`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-api-key": env.CLOCKIFY_API_KEY! },
            body: JSON.stringify({ start: new Date().toISOString(), ...body }),
        });
        if (response.status !== 201) throw new Error(`The mock did not start the timer: ${response.status} ${await response.text()}`);
        return ((await response.json()) as { id: string }).id;
    };
    return { call, served, mock, client, close, startTimerInClockify };
}

/** Returns an open function whose sessions close after each test. */
export function stdioSessions(defaults: SessionOptions = {}) {
    const open: Array<() => Promise<void>> = [];
    afterEach(async () => {
        for (const close of open.splice(0)) await close();
    });
    return async (role: MockRole | "admin", profile: string, options: SessionOptions = {}) => {
        const session = await openStdioSession(role, profile, { ...defaults, ...options });
        open.push(session.close);
        return session;
    };
}
