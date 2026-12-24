import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { main } from "../src/index.js";

const MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");

let mock: MockClockifyServer | undefined;
let out: string[];
let err: string[];

beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(console, "log").mockImplementation((msg?: unknown) => void out.push(String(msg ?? "")));
    vi.spyOn(console, "error").mockImplementation((msg?: unknown) => void err.push(String(msg ?? "")));
    for (const name of ["CLOCKIFY_PROFILE", "CLOCKIFY_REGION", "CLOCKIFY_SUBDOMAIN", "CLOCKIFY_HOME"]) vi.stubEnv(name, undefined);
});

afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await mock?.close();
    mock = undefined;
});

async function against(options: Parameters<typeof createMockClockifyServer>[0]) {
    mock = createMockClockifyServer(options);
    vi.stubEnv("CLOCKIFY_BASE_URL", await mock.listen(0));
    vi.stubEnv("CLOCKIFY_API_KEY", "mock-api-key-for-recovery-tests");
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", mock.workspaceId);
    return mock;
}

const asRole = (role: "member" | "team_manager", profile: string) => against({ roleProfile: { matrix: MATRIX, role, profile } });

async function clk(...argv: string[]) {
    out.length = 0;
    err.length = 0;
    const code = await main(["node", "clk115", ...argv]);
    return { code, out: out.join("\n"), err: err.join("\n") };
}

function argvOf(command: string): string[] {
    return [...command.matchAll(/'((?:[^']|'"'"')*)'|(\S+)/g)].map((match) => (match[1] !== undefined ? match[1].replaceAll("'\"'\"'", "'") : match[2]!));
}

/** Under profile f (tag and description required) Clockify starts a timer without them, which it then refuses to stop. Returns what `start` warned. */
async function strandedTimer(): Promise<string> {
    const warned: string[] = [];
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation((text) => warned.push(String(text)) > 0);
    const started = await clk("--json", "start", "--project", FX.projects.joined.name, "--task", FX.tasks.joined.name);
    stderr.mockRestore();
    expect(started.code).toBe(0);
    return warned.join("");
}

const served = () => mock!.requests.map((request) => `${request.method} ${request.status} ${request.case ?? "-"}`);

describe("a report for a role that may not see amounts", () => {
    it("runs again without amounts, with the same filters, and says the amounts are left out", async () => {
        await asRole("team_manager", "b");
        const report = await clk("--json", "reports", "summary", "--period", "this_month", "--groups", "USER,PROJECT");

        expect(report.code).toBe(0);
        expect(served().filter((line) => line.startsWith("POST"))).toEqual(["POST 403 report.summary_amounts", "POST 200 report.summary_own"]);
        expect(report.err).toMatch(/run without them/);
        expect(report.err).not.toMatch(/complete/i);
        expect(report.err).toMatch(/allowed to see/);
        expect(JSON.parse(report.out)).toBeTypeOf("object");
    });
});

describe("a timer that lacks the fields the workspace requires", () => {
    it("is started with a warning whose command sets them and stops it, and that command works", async () => {
        await asRole("member", "f");
        const warning = await strandedTimer();
        expect(warning).toMatch(/^warning: This workspace requires tagIds \(forceTags\) and description \(forceDescription\), and this timer starts without them\./);
        const command = /`(clk115 [^`]+)`/.exec(warning)?.[1] ?? "";
        const stopped = await clk(...argvOf(command).slice(1).map((word) => (word === "<tag>" ? FX.tag.name : word === "<description>" ? "Role test" : word)));
        expect(stopped.err).toBe("");
        expect(stopped.code).toBe(0);
        expect(served().filter((line) => line.startsWith("PATCH"))).toEqual(["PATCH 200 timer.stop_with_task"]);
    });

    it("is refused with the exact command that sets them and stops it, and that command works", async () => {
        await asRole("member", "f");
        await strandedTimer();

        const refused = await clk("--json", "stop");
        expect(refused.code).toBe(1);
        const error = JSON.parse(refused.err.split("\n").at(-1)!) as { code: string; recovery: string };
        expect(error.code).toBe("invalid_request");
        const command = /`(clk115 [^`]+)`/.exec(error.recovery)?.[1] ?? "";
        expect(command).toContain(" stop ");
        expect(command).toContain("--tag");
        expect(command).toContain("--description");

        const filled = argvOf(command).map((word) => (word === "<tag>" ? FX.tag.name : word === "<description>" ? "Role test" : word));
        const stopped = await clk(...filled.slice(1));
        expect(stopped.code).toBe(0);
        expect(served().filter((line) => line.startsWith("PATCH"))).toEqual(["PATCH 400 timer.stop_without_tag_or_description", "PATCH 200 timer.stop_with_task"]);
    });
});

describe("a name that two projects share", () => {
    it("lists the matching IDs and a lookup command scoped to that name", async () => {
        const server = await against({});
        const projects = server.state.projects as Array<Record<string, unknown>>;
        projects.push({ id: "aaaaaaaaaaaaaaaaaaaaaa01", name: "Twin", archived: false }, { id: "aaaaaaaaaaaaaaaaaaaaaa02", name: "Twin", archived: false });

        const refused = await clk("--json", "start", "--project", "Twin");
        expect(refused.code).toBe(1);
        const error = JSON.parse(refused.err.split("\n").at(-1)!) as { recovery: string; candidates?: unknown };
        expect(error.recovery).toContain("aaaaaaaaaaaaaaaaaaaaaa01");
        expect(error.recovery).toContain("aaaaaaaaaaaaaaaaaaaaaa02");
        const lookup = /`(clk115 [^`]+)`/.exec(error.recovery)?.[1] ?? "";
        const listed = await clk(...argvOf(lookup).slice(1));
        expect(listed.code).toBe(0);
        expect(JSON.parse(listed.out).map((row: { id: string }) => row.id)).toEqual(expect.arrayContaining(["aaaaaaaaaaaaaaaaaaaaaa01", "aaaaaaaaaaaaaaaaaaaaaa02"]));
    });
});

describe("doctor with a region it cannot route", () => {
    it("recommends fixing the region, not running status", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "mock-api-key-for-recovery-tests");
        vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "aaaaaaaaaaaaaaaaaaaaaaaa");
        vi.stubEnv("CLOCKIFY_BASE_URL", undefined);
        vi.stubEnv("CLOCKIFY_REGION", "atlantis");

        const doctor = await clk("--json", "doctor");
        const receipt = JSON.parse(doctor.out) as { readiness: string; next: string[] };
        expect(receipt.readiness).toBe("configuration_incomplete");
        expect(receipt.next.join(" ")).not.toContain("clk115 status");
        expect(receipt.next.join(" ")).toMatch(/region/i);
    });
});

describe("a timer repaired while it stops", () => {
    type Entry = { id: string; projectId?: string | null; taskId?: string | null; timeInterval: { end: string | null } };
    const entries = () => mock!.state.entries as unknown as Entry[];

    it("removes the old project's task when only the project changes", async () => {
        await asRole("member", "a");
        expect((await clk("--json", "start", "--project", FX.projects.joined.name, "--task", FX.tasks.joined.name)).code).toBe(0);

        const stopped = await clk("--json", "stop", "--project", FX.projects.public.name);

        expect(stopped.err).toBe("");
        expect(stopped.code).toBe(0);
        const entry = entries().find((item) => item.id === JSON.parse(stopped.out).ids.entryId);
        expect(entry?.projectId).toBe(FX.projects.public.id);
        expect(entry?.taskId ?? null).toBeNull();
        expect(entry?.timeInterval.end).toBeTruthy();
    });

    it("names only the fields still missing after the repair, with Clockify's status and code", async () => {
        await asRole("member", "f");
        await strandedTimer();

        const refused = await clk("--json", "stop", "--description", "Fixed");

        expect(refused.code).toBe(1);
        const error = JSON.parse(refused.err.split("\n").at(-1)!) as { recovery: string; status?: number; serverCode?: number };
        const command = /`(clk115 [^`]+)`/.exec(error.recovery)?.[1] ?? "";
        expect(command).toContain("--tag");
        expect(command).not.toContain("--description");
        expect(error).toMatchObject({ status: 400, serverCode: 501 });
    });
});

describe("a failure's lookup command", () => {
    it("keeps the workspace it was run for", async () => {
        const server = await against({});
        const projects = server.state.projects as Array<Record<string, unknown>>;
        projects.push({ id: "aaaaaaaaaaaaaaaaaaaaaa01", name: "Twin", archived: false }, { id: "aaaaaaaaaaaaaaaaaaaaaa02", name: "Twin", archived: false });

        const refused = await clk("--json", "--workspace", server.workspaceId, "start", "--project", "Twin");
        const error = JSON.parse(refused.err.split("\n").at(-1)!) as { recovery: string };
        const lookup = /`(clk115 [^`]+)`/.exec(error.recovery)?.[1] ?? "";
        expect(argvOf(lookup)).toEqual(expect.arrayContaining(["--workspace", server.workspaceId]));
    });

    it("does not send the role back to a task list it may not read", async () => {
        const server = await asRole("member", "b");
        const tasks = (server as unknown as { tasks: Array<Record<string, unknown>> }).tasks;
        tasks.push({ ...tasks.find((task) => task.id === FX.tasks.joined.id), id: "aaaaaaaaaaaaaaaaaaaaaa09" });

        const refused = await clk("--json", "start", "--project", FX.projects.joined.name, "--task", FX.tasks.joined.name);
        expect(refused.code).toBe(1);
        const error = JSON.parse(refused.err.split("\n").at(-1)!) as { recovery: string };
        expect(served()).toContain("GET 403 tasks.list_joined");
        expect(error.recovery).toContain("aaaaaaaaaaaaaaaaaaaaaa09");
        expect(error.recovery).not.toContain("tasks list");
    });
});

it("a refused connection names the setting for a proxy, which Node.js needs beside HTTPS_PROXY", async () => {
    await (await against({})).close();
    mock = undefined;
    const { code, err: printed } = await clk("tags", "list", "--json");
    expect(code).toBe(1);
    expect(printed).toContain('"code":"connection_error"');
    expect(printed).toContain("set NODE_USE_ENV_PROXY=1 beside HTTPS_PROXY");
});
