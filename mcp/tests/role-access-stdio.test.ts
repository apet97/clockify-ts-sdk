import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";

// A script drives the server over stdio the way Code Mode does: it calls a tool, reads structuredContent,
// branches on the error code and takes the route the recovery names. Clockify is the role-aware mock, which
// answers as the live API answered each role in spec/evidence/role-access-matrix.json.

const MCP_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const MCP_ROOT = path.resolve(import.meta.dirname, "..");
const MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");

type Envelope = {
    ok: boolean;
    data?: Record<string, unknown>;
    ids?: Record<string, string>;
    warnings?: Array<{ code: string }>;
    next?: Array<{ tool: string; args?: Record<string, unknown> }>;
    error?: { code: string; message: string; status?: number };
    recovery?: { hint?: string; tool?: string; args?: Record<string, unknown>; retryable?: boolean };
};

let close: () => Promise<void> = async () => {};
afterEach(async () => {
    await close();
    close = async () => {};
});

async function session(role: "member" | "project_manager" | "team_manager", profile: string) {
    const mock: MockClockifyServer = createMockClockifyServer({ roleProfile: { matrix: MATRIX, role, profile } });
    const baseUrl = await mock.listen(0);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    Object.assign(env, {
        CLOCKIFY_API_KEY: "mock-api-key-for-role-tests",
        CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
        CLOCKIFY_BASE_URL: baseUrl,
        CLOCKIFY_MCP_TOOLS: "full",
    });
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", MCP_ENTRY], cwd: MCP_ROOT, env });
    const client = new Client({ name: "role-code-mode-test", version: "0.0.0" });
    await client.connect(transport);
    close = async () => {
        await client.close();
        await mock.close();
    };
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Envelope> =>
        (await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope;
    const served = () => mock.requests.map((request) => `${request.method} ${request.status} ${request.case ?? "-"}`);
    return { call, served, mock };
}

const yesterdayAt = (hour: number) => {
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    return `${day}T${String(hour).padStart(2, "0")}:00:00Z`;
};

describe("a script working as a member where task lists are closed and a task is required", () => {
    it("logs an hour on a task by name, though Clockify refuses the task list", async () => {
        const { call, served } = await session("member", "b");

        const logged = await call("clockify_log_work", {
            project: FX.projects.joined.name,
            task: FX.tasks.joined.name,
            start: yesterdayAt(9),
            end: yesterdayAt(10),
            description: "Role test",
        });

        expect(logged.error).toBeUndefined();
        expect(logged.ok).toBe(true);
        expect(served()).toContain("GET 403 tasks.list_joined");
        expect(served().some((line) => line.startsWith("POST 201"))).toBe(true);
    });

    it("reads its role and the required fields first, then branches on the error code of a refused entry", async () => {
        const { call, served } = await session("member", "b");

        const status = await call("clockify_status");
        const access = status.data?.access as { role: string; requiredFields: string[]; limits: Array<{ setting: string }> };
        expect(access.role).toBe("member");
        expect(access.requiredFields).toContain("task");
        expect(access.limits.map((limit) => limit.setting)).toContain("Access projects information");

        // The script leaves the task out, as a user who does not know the rule would.
        const entry = { project: FX.projects.joined.name, start: yesterdayAt(11), end: yesterdayAt(12) };
        const refused = await call("clockify_log_work", entry);
        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.recovery?.hint).toContain("Time entry required fields");
        expect(served().filter((line) => line.startsWith("POST"))).toEqual([]);

        // It branches on the code and takes the route the recovery names: the same call with a task.
        const retried = refused.error?.code === "invalid_request" ? await call("clockify_log_work", { ...entry, task: FX.tasks.joined.name }) : refused;
        expect(retried.error).toBeUndefined();
        expect(retried.ok).toBe(true);
    });

    it("is told how to stop a timer that lacks the task, and stops it in one call", async () => {
        const { call } = await session("member", "b");

        const started = await call("clockify_start_work", { project: FX.projects.joined.name });
        expect(started.ok).toBe(true);
        expect(started.warnings?.map((warning) => warning.code)).toContain("required_field_missing");

        const refused = await call("clockify_stop_work");
        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.recovery?.tool).toBe("clockify_fix_entry");

        const stopped = await call("clockify_stop_work", { task: FX.tasks.joined.name });
        expect(stopped.error).toBeUndefined();
        expect(stopped.ok).toBe(true);
    });

    it("lists the tasks of a project through the project read", async () => {
        const { call } = await session("member", "b");

        const tasks = await call("clockify_tasks_list", { projectId: FX.projects.joined.id });

        expect(tasks.error).toBeUndefined();
        expect((tasks.data as unknown as Array<{ name: string }>).map((task) => task.name)).toEqual([FX.tasks.joined.name]);
    });
});

describe("a script working as a member where every entry needs a tag and a description", () => {
    it("is refused before the write, branches on the code and logs the entry with both", async () => {
        const { call, served } = await session("member", "f");

        const entry = { project: FX.projects.joined.name, task: FX.tasks.joined.name, start: yesterdayAt(9), end: yesterdayAt(10) };
        const refused = await call("clockify_log_work", entry);
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.error?.message).toContain("tag");
        expect(refused.error?.message).toContain("description");
        expect(served().filter((line) => line.startsWith("POST"))).toEqual([]);

        const retried = refused.error?.code === "invalid_request" ? await call("clockify_log_work", { ...entry, tag: FX.tag.name, description: "Role test" }) : refused;
        expect(retried.error).toBeUndefined();
        expect(served()).toContain("POST 201 entry.create_past_with_tag_and_description");
    });

    it("stops a timer that lacks both by setting them in the same call", async () => {
        const { call, served } = await session("member", "f");

        const started = await call("clockify_start_work", { project: FX.projects.joined.name, task: FX.tasks.joined.name });
        expect(started.ok).toBe(true);
        expect(started.warnings?.map((warning) => warning.code)).toContain("required_field_missing");

        const refused = await call("clockify_stop_work");
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.recovery?.hint).toContain("Time entry required fields");

        const stopped = await call("clockify_stop_work", { tag: FX.tag.name, description: "Role test" });
        expect(stopped.error).toBeUndefined();
        expect(stopped.ok).toBe(true);
        expect(served().filter((line) => line.startsWith("PATCH"))).toEqual(["PATCH 400 timer.stop_without_tag_or_description", "PATCH 200 timer.stop_with_task"]);
    });
});

describe("a script working as a team manager who may not see amounts", () => {
    it("gets the team's week without amounts, and is told so", async () => {
        const { call, served } = await session("team_manager", "b");

        const week = await call("clockify_reports_summary", {
            dateRangeStart: yesterdayAt(0),
            dateRangeEnd: yesterdayAt(23),
            summaryFilter: { groups: ["USER", "PROJECT"] },
        });

        expect(week.error).toBeUndefined();
        expect(week.warnings?.map((warning) => warning.code)).toEqual(["amounts_hidden"]);
        expect(served()).toContain("POST 403 report.summary_amounts");
    });

    it("starts a timer on a task named without its project", async () => {
        const { call } = await session("team_manager", "b");

        const started = await call("clockify_start_work", { task: FX.tasks.joined.name });

        expect(started.error).toBeUndefined();
        expect(started.warnings ?? []).toEqual([]);
    });
});

describe("a script working where the creation switches are off", () => {
    it("is told which switch closes task creation and who can change it", async () => {
        const { call } = await session("project_manager", "c");

        const refused = await call("clockify_tasks_create", { projectId: FX.projects.joined.id, name: "Research" });

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain('"Create tasks on projects"');
        expect(refused.recovery?.hint).toContain("Workspace settings > Roles & permissions");
        expect(refused.recovery?.retryable).toBe(false);
    });
});
