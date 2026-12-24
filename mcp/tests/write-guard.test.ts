import { randomBytes, randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";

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
    vi.restoreAllMocks();
    for (const close of closing.splice(0)) await close();
});

/** A workspace on `plan` whose signed-in user holds `roles`; every write is recorded and answered. `refuse` can answer it instead. */
async function session(
    plan: string, roles: Array<{ role: string }>, settings: Record<string, unknown> = {}, customFields: unknown[] = [],
    refuse: (write: number) => Response | undefined = () => undefined,
) {
    const writes: string[] = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const { pathname } = new URL(request.url);
        if (request.method !== "GET") {
            writes.push(`${request.method} ${pathname}`);
            return refuse(writes.length) ?? Response.json({ id: "inv-1" });
        }
        if (pathname.endsWith("/user")) return Response.json({ id: userId, email: "me@example.com" });
        if (pathname.endsWith(`/workspaces/${workspaceId}`)) {
            return Response.json({ id: workspaceId, featureSubscriptionType: plan, workspaceSettings: settings });
        }
        if (pathname.endsWith(`/workspaces/${workspaceId}/users`)) return Response.json([{ id: userId, status: "ACTIVE", roles }]);
        if (pathname.endsWith("/custom-fields")) return Response.json(customFields);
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
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        return { isError: result.isError === true, envelope: (result.structuredContent ?? {}) as Record<string, unknown> };
    };
    /** Preview a guarded tool, then confirm it: the confirmed call is the one that sends the write. */
    const confirm = async (name: string, args: Record<string, unknown>) => {
        const preview = await call(name, { ...args, dry_run: true });
        const token = (preview.envelope.data as { confirm_token?: unknown } | undefined)?.confirm_token;
        expect(token, `${name} did not issue a preview`).toEqual(expect.any(String));
        expect(writes).toEqual([]);
        return call(name, { ...args, confirm_token: token });
    };
    return { call, confirm, writes };
}

const INVOICES = `POST /api/v1/workspaces/${workspaceId}/invoices`;

describe.each([
    ["an exact tool", "clockify_api_invoices_create", { body: invoice }],
    // Not guarded before the client carried the policy: its arguments are not the operation's input.
    ["a curated tool", "clockify_invoices_create", { clientId: invoice.clientId, number: "1", currency: "USD", issuedDate: "2026-12-01", dueDate: "2026-12-31" }],
] as const)("MCP write guard on %s", (_kind, tool, args) => {
    it("refuses a write the workspace plan lacks before it is sent, naming the required plan", async () => {
        const { confirm, writes } = await session("FREE", []);
        const refused = await confirm(tool, args);
        expect(refused.isError).toBe(true);
        expect(refused.envelope).toMatchObject({ error: { code: "feature_unavailable" }, recovery: { retryable: false } });
        expect(JSON.stringify(refused.envelope)).toMatch(/Required plan: STANDARD/);
        // A refused write never left the server, so there is nothing to read back.
        expect(JSON.stringify(refused.envelope)).not.toMatch(/may already have been applied/);
        expect(writes).toEqual([]);
    });

    it("refuses a write the measured role table denies before it is sent", async () => {
        const { confirm, writes } = await session("PRO", []);
        const refused = await confirm(tool, args);
        expect(refused.isError).toBe(true);
        expect(refused.envelope).toMatchObject({ error: { code: "role_access_restricted" } });
        expect(JSON.stringify(refused.envelope)).not.toMatch(/may already have been applied/);
        expect(writes).toEqual([]);
    });

    it("sends the write when the plan and the role allow it", async () => {
        const { confirm, writes } = await session("PRO", [{ role: "WORKSPACE_ADMIN" }]);
        const sent = await confirm(tool, args);
        expect(sent.isError).toBe(false);
        expect(writes).toEqual([INVOICES]);
    });
});

it.each([
    ["clockify_tags_create", { name: "x".repeat(101) }, "Tag name cannot be longer than 100."],
    ["clockify_log_work", { description: "x".repeat(3001), start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" }, "3000"],
])("%s refuses a text that is too long for Clockify, and says that it was not sent", async (tool, args, text) => {
    const { call, writes } = await session("PRO", [{ role: "WORKSPACE_ADMIN" }]);
    const { envelope } = await call(tool, args);
    expect(envelope).toMatchObject({ ok: false, error: { code: "invalid_request", message: expect.stringContaining(text) as unknown }, recovery: { retryable: false } });
    expect((envelope.recovery as { hint: string }).hint).toBe("This write was not sent. Correct the value, then repeat it.");
    expect(writes).toEqual([]);
});

describe("MCP write guard on a client of another service", () => {
    it("refuses an exact shared-report write, which goes to the reports host, on facts read from the API host", async () => {
        const { confirm, writes } = await session("FREE", []);
        const body = { name: "Q3", type: "SUMMARY", filter: { dateRangeStart: "2026-07-01T00:00:00Z", dateRangeEnd: "2026-09-30T23:59:59Z", exportType: "JSON_V1" } };
        const refused = await confirm("clockify_api_shared_reports_create", { body });
        expect(refused.envelope).toMatchObject({ error: { code: "feature_unavailable" } });
        expect(JSON.stringify(refused.envelope)).toMatch(/Required plan: BASIC/);
        expect(writes).toEqual([]);
    });
});

describe("MCP write guard on the entry and project tools", () => {
    it.each([
        ["clockify_entries_log", { description: "Work", start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" }, false],
        ["clockify_entries_update", { timeEntryId: entryId, start: "2026-12-01T09:00:00Z" }, true],
        ["clockify_entries_delete", { timeEntryId: entryId }, true],
    ] as const)("%s refuses a member's entry before the lock date before anything is sent", async (tool, args, previewed) => {
        const { call, confirm, writes } = await session("PRO", [], locked);
        const refused = await (previewed ? confirm(tool, args) : call(tool, args));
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

describe.each(["clockify_start_work", "clockify_switch_work", "clockify_timer_start"])("%s in a workspace where Clockify will refuse to stop the timer", (tool) => {
    const ENTRIES = `POST /api/v1/workspaces/${workspaceId}/time-entries`;
    const admin = [{ role: "WORKSPACE_ADMIN" }];

    it("starts a timer without a required field and says which one, what Clockify will refuse and which tool sets it", async () => {
        const { call, writes } = await session("PRO", admin, { forceProjects: true, forceTags: true });
        const started = await call(tool, { description: "Work" });
        expect(started.isError).toBe(false);
        expect(writes).toContain(ENTRIES);
        expect(started.envelope.warnings).toEqual([{ code: "required_field_missing", message: expect.stringMatching(
            /requires projectId \(forceProjects\) and tagIds \(forceTags\).*refuses to stop the timer.*Set project, tag on the entry with clockify_fix_entry\./) as unknown }]);
    });

    it("names a required custom field and the tool that can set one", async () => {
        const field = { id: "f".repeat(24), name: "Ticket", required: true, status: "VISIBLE", entityType: "TIMEENTRY" };
        const { call, writes } = await session("PRO", admin, {}, [field]);
        const started = await call(tool, { description: "Work" });
        expect(writes).toContain(ENTRIES);
        expect(started.envelope.warnings).toEqual([{ code: "required_field_missing", message: expect.stringMatching(
            /custom field "Ticket" \(customFieldId f{24}\).*clockify_api_time_entries_update/) as unknown }]);
        expect(JSON.stringify(started.envelope)).not.toMatch(/clockify_fix_entry/);
    });

    it("starts a member's timer from before the lock date with a warning", async () => {
        const { call, writes } = await session("PRO", [], locked);
        const started = await call(tool, { description: "Work" });
        expect(writes).toContain(ENTRIES);
        expect(started.envelope.warnings).toEqual([{ code: "timer_before_lock_date", message: expect.stringMatching(/403 code 1003/) as unknown }]);
    });

    it.each([[true, false], [false, true]])("says what holds for the start that Clockify took, when an administrator switches the rule from %s to %s during a rate limit", async (before, after) => {
        const settings = { forceProjects: before };
        const { call, writes } = await session("PRO", admin, settings, [], (write) => {
            if (write > 1) return undefined;
            settings.forceProjects = after;
            // The guard reads the settings again after a minute.
            const now = performance.now.bind(performance);
            vi.spyOn(performance, "now").mockImplementation(() => now() + 61_000);
            return Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } });
        });
        const started = await call(tool, { description: "Work" });
        expect(started.isError, JSON.stringify(started.envelope)).toBe(false);
        expect(writes).toEqual([ENTRIES, ENTRIES]);
        expect(started.envelope.warnings).toEqual(after ? [expect.objectContaining({ code: "required_field_missing" })] : undefined);
        expect(JSON.stringify(started.envelope.next ?? []).includes("so that the timer can be stopped")).toBe(after && tool === "clockify_start_work");
    });

    it("warns about nothing when the timer can be stopped", async () => {
        const { call, writes } = await session("PRO", admin, { forceDescription: true });
        const started = await call(tool, { description: "Work" });
        expect(writes).toContain(ENTRIES);
        expect(started.envelope.warnings).toBeUndefined();
    });
});

it("clockify_start_work offers clockify_fix_entry for the fields that it can set", async () => {
    const { call } = await session("PRO", [{ role: "WORKSPACE_ADMIN" }], { forceProjects: true });
    const started = await call("clockify_start_work", { description: "Work" });
    expect(started.envelope.next).toEqual(expect.arrayContaining([
        { tool: "clockify_fix_entry", args: { entry_id: "inv-1" }, reason: "Set project so that the timer can be stopped." },
    ]));
});
