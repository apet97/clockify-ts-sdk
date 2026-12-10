import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";

// Approved time and a user's own day, through the stdio transport against the role-aware mock, which answers as
// Clockify did when measured on 2026-12-10 (the C2 round).

const MCP_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const MCP_ROOT = path.resolve(import.meta.dirname, "..");
const MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");

type Envelope = {
    ok: boolean;
    data?: Record<string, unknown> & { confirm_token?: string; entries?: Array<{ id: string; description: string }>; totals?: { entries: number } };
    error?: { code: string; message: string; status?: number; serverCode?: number };
    recovery?: { hint?: string; tool?: string; retryable?: boolean };
};
type Role = "owner" | "member" | "project_manager" | "team_manager";
type MockOptions = Omit<NonNullable<Parameters<typeof createMockClockifyServer>[0]>, "roleProfile">;

let close: () => Promise<void> = async () => {};
afterEach(async () => {
    await close();
    close = async () => {};
});

async function session(role: Role, options: MockOptions = {}) {
    const mock: MockClockifyServer = createMockClockifyServer({ ...options, roleProfile: { matrix: MATRIX, role, profile: "a" } });
    const baseUrl = await mock.listen(0);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    Object.assign(env, {
        CLOCKIFY_API_KEY: "mock-api-key-for-approved-time-tests",
        CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
        CLOCKIFY_BASE_URL: baseUrl,
        CLOCKIFY_MCP_TOOLS: "full",
    });
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", MCP_ENTRY], cwd: MCP_ROOT, env });
    const client = new Client({ name: "approved-time-test", version: "0.0.0" });
    await client.connect(transport);
    close = async () => {
        await client.close();
        await mock.close();
    };
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Envelope> =>
        (await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope;
    return { call, mock };
}

type MockEntry = { id: string; description: string; timeInterval: { start: string; end: string | null } };
const entries = (mock: MockClockifyServer) => mock.state.entries as unknown as MockEntry[];

function approveOwnEntry(mock: MockClockifyServer): MockEntry {
    const own = entries(mock).find((item) => item.id === FX.entries.own.id)!;
    const day = Date.parse(own.timeInterval.start);
    mock.state.approvals!.push({
        id: "000000000000000000001302",
        owner: { userId: mock.userId },
        dateRange: { start: new Date(day - 86_400_000).toISOString(), end: new Date(day + 86_400_000).toISOString() },
        status: { state: "APPROVED" },
    });
    return own;
}

function expectApprovalStep(result: Envelope) {
    expect(result.ok).toBe(false);
    expect(result.error).toMatchObject({ code: "entry_approved", status: 403, serverCode: 4005 });
    expect(result.recovery?.retryable).toBe(false);
    expect(result.recovery?.hint).toMatch(/withdraw/i);
    expect(result.recovery?.hint).toContain("Approve timesheets");
    expect(result.recovery?.hint).not.toMatch(/CLOCKIFY_API_KEY|workspace ID/);
}

describe("an entry in an approved period", () => {
    it.each(["member", "owner"] as const)("clockify_fix_entry tells the %s that the approval must be withdrawn first", async (role) => {
        const { call, mock } = await session(role);
        const own = approveOwnEntry(mock);

        const result = await call("clockify_fix_entry", { entry_id: own.id, new_description: "Edited after approval" });

        expectApprovalStep(result);
        expect(own.description).toBe(FX.entries.own.description);
    });

    it("clockify_entries_update gives the owner the same step after the confirmed write is refused", async () => {
        const { call, mock } = await session("owner");
        const own = approveOwnEntry(mock);
        const args = { timeEntryId: own.id, start: own.timeInterval.start, end: own.timeInterval.end, projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id, description: "Edited" };

        const preview = await call("clockify_entries_update", { ...args, dry_run: true });
        const result = await call("clockify_entries_update", { ...args, confirm_token: preview.data?.confirm_token });

        expectApprovalStep(result);
    });
});

// A user in Los Angeles reviews 2023-10-11. Their day runs from 07:00Z that day to 07:00Z the next.
const LA_DAY = [
    ["evening before", "2023-10-11T03:00:00Z", false],
    ["midnight", "2023-10-11T07:00:00Z", true],
    ["morning", "2023-10-11T10:00:00Z", true],
    ["late evening", "2023-10-12T05:00:00Z", true],
    ["next midnight", "2023-10-12T07:00:00Z", false],
    ["next morning", "2023-10-12T08:00:00Z", false],
] as const;

function seedDay(mock: MockClockifyServer, rows: ReadonlyArray<readonly [string, string, boolean]>) {
    const own = entries(mock).find((item) => item.id === FX.entries.own.id)!;
    mock.state.entries = rows.map(([description, start], index) => ({
        ...structuredClone(own),
        id: "0000000000000000000013" + String(index + 10),
        description,
        timeInterval: { start, end: new Date(Date.parse(start) + 1_800_000).toISOString().replace(/\.\d{3}Z$/, "Z"), duration: "PT30M" },
    }));
}

describe("a day reviewed in the user's own time zone", () => {
    it.each([
        ["reads start and end as the user's wall-clock time (measured)", "user_wall_clock"],
        ["honours the Z", "instant"],
    ] as const)("holds exactly that day's entries when the list route %s", async (_label, entryListWindow) => {
        const { call, mock } = await session("owner", { userTimeZone: "America/Los_Angeles", entryListWindow });
        seedDay(mock, LA_DAY);

        const result = await call("clockify_review_day", { date: "2023-10-11", include_entries: true, max_rows: 50 });

        expect(result.error).toBeUndefined();
        expect(result.data?.entries?.map((entry) => entry.description)).toEqual(LA_DAY.filter(([, , inDay]) => inDay).map(([description]) => description));
        expect(result.data?.totals?.entries).toBe(3);
    });

    // Santiago moved its clocks from 00:00 to 01:00 on 2023-09-03 (that day starts at 04:00Z) and from 00:00 back to
    // 23:00 of the day before on 2024-04-07 (2024-04-06 has two 23:30s and ends at 04:00Z).
    const SANTIAGO = [
        ["Saturday morning", "2023-09-02T13:00:00Z"],
        ["Saturday 23:30", "2023-09-03T03:30:00Z"],
        ["Sunday 01:00", "2023-09-03T04:00:00Z"],
        ["Sunday morning", "2023-09-03T12:00:00Z"],
        ["First 23:30", "2024-04-07T02:30:00Z"],
        ["Second 23:30", "2024-04-07T03:30:00Z"],
        ["Sunday 00:00", "2024-04-07T04:00:00Z"],
    ] as const;

    it.each(["user_wall_clock", "instant"] as const)(
        "counts each Santiago entry in the day and week of its local date across a skipped and a repeated hour (%s)",
        async (entryListWindow) => {
            const { call, mock } = await session("owner", { userTimeZone: "America/Santiago", entryListWindow });
            seedDay(mock, SANTIAGO.map(([description, start]) => [description, start, true] as const));
            mock.workspace!.workspaceSettings.weekStart = "SUNDAY";
            const names = async (tool: string, args: Record<string, unknown>) => {
                const result = await call(tool, { ...args, include_entries: true, max_rows: 50 });
                expect(result.error).toBeUndefined();
                return result.data?.entries?.map((entry) => entry.description).sort();
            };

            expect(await names("clockify_review_day", { date: "2023-09-02" })).toEqual(["Saturday 23:30", "Saturday morning"]);
            expect(await names("clockify_review_day", { date: "2023-09-03" })).toEqual(["Sunday 01:00", "Sunday morning"]);
            expect(await names("clockify_review_week", { week_start: "2023-08-27" })).toEqual(["Saturday 23:30", "Saturday morning"]);
            expect(await names("clockify_review_week", { week_start: "2023-09-03" })).toEqual(["Sunday 01:00", "Sunday morning"]);
            expect(await names("clockify_review_day", { date: "2024-04-06" })).toEqual(["First 23:30", "Second 23:30"]);
            expect(await names("clockify_review_day", { date: "2024-04-07" })).toEqual(["Sunday 00:00"]);
            expect(await names("clockify_review_week", { week_start: "2024-03-31" })).toEqual(["First 23:30", "Second 23:30"]);
            expect(await names("clockify_review_week", { week_start: "2024-04-07" })).toEqual(["Sunday 00:00"]);
        },
    );

    it("clockify_fix_entry finds the entry that starts between start_after and start_before, not one that starts hours later", async () => {
        const { call, mock } = await session("owner", { userTimeZone: "America/Los_Angeles", entryListWindow: "user_wall_clock" });
        seedDay(mock, [["Pick me", "2023-10-11T10:00:00Z", true], ["Pick me", "2023-10-11T17:00:00Z", false]]);

        const result = await call("clockify_fix_entry", {
            description_contains: "Pick me",
            start_after: "2023-10-11T09:00:00Z",
            start_before: "2023-10-11T11:00:00Z",
            new_description: "Picked",
        });

        expect(result.error).toBeUndefined();
        expect(entries(mock).map((entry) => [entry.timeInterval.start, entry.description])).toEqual([
            ["2023-10-11T10:00:00Z", "Picked"],
            ["2023-10-11T17:00:00Z", "Pick me"],
        ]);
    });
});
