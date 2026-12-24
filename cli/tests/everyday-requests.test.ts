import { createClockifyClient } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator, type EmulatorSeed } from "../../testkit/emulator.mjs";
import { registerApprovalsCommand } from "../src/commands/approvals.js";
import { registerExpensesCommand } from "../src/commands/expenses.js";
import { registerInvoicesCommand } from "../src/commands/invoices.js";
import { registerLogCommand } from "../src/commands/log.js";
import { registerProjectsCommand } from "../src/commands/projects.js";
import { registerSchedulingCommand } from "../src/commands/scheduling.js";
import { registerSharedReportsCommand } from "../src/commands/sharedReports.js";
import { registerStartCommand } from "../src/commands/start.js";
import { registerTasksCommand } from "../src/commands/tasks.js";
import { registerTimeOffCommand } from "../src/commands/timeoff.js";
import type { Registrar } from "../src/commands/types.js";
import { reportFailure } from "../src/failure.js";

// Requests as people say them ("share November with this client"), each checked against the record that the twin holds afterwards.

afterEach(() => vi.restoreAllMocks());

function world(register: Registrar, seed: EmulatorSeed = {}) {
    const twin = createClockifyEmulator({ rateLimit: false, seed });
    const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: twin.fetch });
    const requests: { method: string; path: string; body: unknown }[] = [];
    const asked = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: async (input, init) => {
        const request = new Request(input, init), text = await request.clone().text();
        requests.push({ method: request.method, path: new URL(request.url).pathname.split(twin.workspaceId)[1] ?? "", body: text.startsWith("{") ? JSON.parse(text) : text });
        return twin.fetch(request);
    } });
    /** What the commands sent, without their reads. */
    const sent = () => requests.filter(({ method }) => method !== "GET");
    const run = async (...args: string[]) => {
        const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const program = new Command().exitOverride().option("--json").option("--output <mode>").option("--select <path>");
        register(program, { loadConfig: () => ({ apiKey: "k", workspaceId: twin.workspaceId }), buildClient: () => asked });
        await program.parseAsync(["node", "clk115", "--output", "json", ...args]);
        const printed = out.mock.calls.map(([line]) => String(line)).join("\n");
        out.mockClear();
        return JSON.parse(printed) as Record<string, unknown>;
    };
    return { twin, client, run, sent };
}

describe("a shared report for one client", () => {
    it("shows only the projects and people that the filter names", async () => {
        const { twin, run } = world(registerSharedReportsCommand);
        const projects = { ids: [twin.fixtures.projects.joined.id] }, users = { ids: [twin.userId] };
        const filter = { dateRangeStart: "2026-11-01T00:00:00Z", dateRangeEnd: "2026-11-30T23:59:59Z", exportType: "JSON", summaryFilter: { groups: ["PROJECT"] }, projects, users };

        await run("shared-reports", "create", "--name", "For the client", "--type", "SUMMARY", "--public", "--filter", JSON.stringify(filter));

        expect(twin.state.sharedReports).toMatchObject([{ isPublic: true, filter: { projects, users } }]);
    });
});

describe("time on a billable project", () => {
    it.each([
        ["log", registerLogCommand, ["log", "1h", "Copy"], [], true],
        ["log", registerLogCommand, ["log", "1h", "Copy"], ["--no-billable"], false],
        ["start", registerStartCommand, ["start", "Copy"], [], true],
        ["start", registerStartCommand, ["start", "Copy"], ["--no-billable"], false],
    ] as const)("%s sets the flag of the project, unless the caller says otherwise (case %#)", async (_, register, args, flags, billable) => {
        const { twin, client, run } = world(register);
        await client.projects.create({ workspaceId: twin.workspaceId, name: "Website", billable: true });
        await run(...args, "--project", "Website", ...flags);

        expect(twin.state.entries.filter((entry) => entry.description === "Copy").map((entry) => entry.billable)).toEqual([billable]);
    });
});

describe("a name that Clockify does not have", () => {
    it("names the near ones", async () => {
        const { twin, client, run } = world(registerLogCommand);
        for (const name of ["Mobile App", "Website Redesign"]) await client.projects.create({ workspaceId: twin.workspaceId, name });
        const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await run("log", "1h", "Copy", "--project", "website").catch((error: unknown) => reportFailure(error, { mode: "json", color: false }));
        const text = JSON.stringify(printed.mock.calls);
        expect(text).toMatch(/Did you mean .*Website Redesign/);
        expect(text).not.toContain("Mobile App");
    });
});

describe("people know names, not IDs", () => {
    const ana = { id: "0000000000000000000000c3", name: "Ana Kovac", email: "ana@example.com", status: "ACTIVE", roles: [] };
    const vacation = { id: "0000000000000000000000d4", name: "Vacation", archived: false };
    async function office(register: Registrar, seed: EmulatorSeed = {}) {
        const run = world(register, { users: [ana], ...seed });
        const { client, twin: { workspaceId } } = run;
        const acme = (await client.clients.create({ workspaceId, body: { name: "Acme" } })).id!;
        const website = (await client.projects.create({ workspaceId, name: "Website" })).id!;
        const design = (await client.tasks.create({ workspaceId, projectId: website, body: { name: "Design" } })).id!;
        const travel = (await client.expenseCategories.create({ workspaceId, body: { name: "Travel" } })).id!;
        return { ...run, acme, website, design, travel };
    }

    it("projects create, list and update find the client", async () => {
        const { twin, run, acme, website } = await office(registerProjectsCommand);
        await run("projects", "create", "Shop", "--client", "acme");
        await run("projects", "update", website, "--client", "Acme");
        expect(twin.state.projects.filter(({ name }) => ["Shop", "Website"].includes(String(name))).map(({ clientId }) => clientId)).toEqual([acme, acme]);
        // Sent as an ID, the name matched nothing, and the list said that Acme has no projects.
        expect(await run("projects", "list", "--client", "Acme")).toHaveLength(2);
    });

    it("tasks find their project, and the people to assign", async () => {
        const { twin, run, website, design } = await office(registerTasksCommand);
        await run("tasks", "create", "Website", "Copy", "--assignee", "Ana Kovac", twin.userId);
        await run("tasks", "update", "website", design, "--assignee", "ana@example.com");
        expect(twin.state.tasks.filter(({ projectId }) => projectId === website)).toMatchObject([
            { name: "Design", assigneeIds: [ana.id] }, { name: "Copy", assigneeIds: [ana.id, twin.userId] },
        ]);
        expect(await run("tasks", "list", "Website")).toHaveLength(2);
        expect(await run("tasks", "get", "Website", design)).toMatchObject({ name: "Design" });
        await run("tasks", "delete", "Website", design);
        expect(await run("tasks", "list", "Website")).toHaveLength(1);
    });

    it("expenses create and update find the category, the project, the task and the person", async () => {
        const { twin, run, website, design, travel } = await office(registerExpensesCommand);
        const names = ["--category", "travel", "--project", "Website", "--task", "Design"], day = ["--date", "2026-12-10"];
        const { ids } = await run("expenses", "create", "--amount", "12.50", ...day, ...names, "--user", "Ana Kovac") as { ids: { expenseId: string } };
        await run("expenses", "update", ids.expenseId, "--amount", "15", ...day, ...names, "--user", "Ana Kovac");
        expect(twin.state.expenses.filter(({ id }) => id === ids.expenseId)).toMatchObject([{ categoryId: travel, projectId: website, taskId: design, userId: ana.id }]);
        expect(await run("expenses", "list", "--user", "Ana Kovac")).toMatchObject([{ id: ids.expenseId }]);
    });

    it("expenses create asks for the project of a task that it knows by name", async () => {
        const { run, sent } = await office(registerExpensesCommand);
        await expect(run("expenses", "create", "--amount", "1", "--date", "2026-12-10", "--category", "Travel", "--task", "Design")).rejects.toThrow(/--task .*--project/);
        expect(sent()).toEqual([]);
    });

    it("invoices create finds the client", async () => {
        const { twin, run, acme } = await office(registerInvoicesCommand);
        await run("invoices", "create", "--client", "Acme", "--number", "INV-7", "--currency", "USD", "--issued", "2026-12-01", "--due", "2026-12-15");
        expect(twin.state.invoices).toMatchObject([{ number: "INV-7", clientId: acme }]);
    });

    it("scheduling create finds the person, the project and the task", async () => {
        const { twin, run, website, design } = await office(registerSchedulingCommand);
        await run("scheduling", "create", "--user", "Ana Kovac", "--project", "Website", "--task", "Design",
            "--start", "2026-12-21T00:00:00Z", "--end", "2026-12-22T00:00:00Z", "--hours-per-day", "6");
        expect(twin.state.assignments).toMatchObject([{ userId: ana.id, projectId: website, taskId: design }]);
    });

    it("scheduling create --publish creates and publishes nothing for a deactivated person", async () => {
        const { twin, client, run, website, sent } = await office(registerSchedulingCommand);
        await client.workspaces.updateUserStatus({ workspaceId: twin.workspaceId, userId: ana.id, status: "INACTIVE" });
        const args = ["scheduling", "create", "--user", ana.id, "--project", website, "--start", "2026-12-21T00:00:00Z", "--end", "2026-12-22T00:00:00Z", "--hours-per-day", "6"];
        await expect(run(...args, "--publish")).rejects.toThrow(`No active person has the ID ${ana.id}`);
        expect(sent()).toEqual([]);
        await run(...args);
        expect(twin.state.assignments).toMatchObject([{ userId: ana.id, published: false }]);
    });

    it("time off finds the policy and the people", async () => {
        const { run, sent } = await office(registerTimeOffCommand, { policies: [vacation] });
        // What the twin answers to these bodies depends on more settings of the policy. The request is what counts here.
        await run("timeoff", "submit", "--policy", "Vacation", "--start", "2026-12-21", "--days", "1").catch(() => undefined);
        await run("timeoff", "list", "--user", "Ana Kovac, other@example.com");
        await run("timeoff", "balance-assignment", "create", "--policy", "vacation", "--user", "Ana Kovac", "--balance", "3").catch(() => undefined);
        expect(sent()).toMatchObject([
            { path: `/time-off/policies/${vacation.id}/requests` },
            { path: "/time-off/requests", body: { users: [ana.id, "0000000000000000000000b2"] } },
            { path: "/time-off/balance/assignment", body: { policyId: vacation.id, userIds: [ana.id] } },
        ]);
    });

    it("a name that two people have is refused, with the command that lists them", async () => {
        const { run, sent } = await office(registerApprovalsCommand, { users: [ana, { ...ana, id: "0000000000000000000000c4", email: "ana.2@example.com" }] });
        const wrong = run("approvals", "submit-for-user-with-type", "--user", "Ana Kovac", "--type", "TIMESHEET", "--period-start", "2026-12-07T00:00:00Z");
        await expect(wrong).rejects.toMatchObject({
            message: expect.stringMatching(/multiple users named "Ana Kovac"/) as string,
            candidates: { ids: expect.arrayContaining([ana.id, "0000000000000000000000c4"]) as string[], lookup: "clk115 users list --name 'Ana Kovac' --json" },
        });
        expect(sent()).toEqual([]);
    });
});

describe("what waits for my approval", () => {
    const request = (id: string, type: string, state: string) => ({
        id, type, owner: { userId: "0000000000000000000000b2", userName: "Other User", timeZone: "UTC", startOfWeek: "MONDAY" },
        dateRange: { start: "2026-12-07T00:00:00Z", end: "2026-12-13T23:59:59Z" },
        status: { state, updatedBy: "0000000000000000000000b2", updatedByUserName: "Other User", updatedAt: "2026-12-14T00:00:00Z", note: "" },
    });
    const approvals = [
        request("0000000000000000000000e1", "TIMESHEET", "PENDING"), request("0000000000000000000000e2", "EXPENSE", "PENDING"),
        request("0000000000000000000000e3", "TIMESHEET", "APPROVED"),
    ];

    it("lists the pending requests with their person and period, expense requests too", async () => {
        const { run } = world(registerApprovalsCommand, { approvals });
        const row = { user: "Other User", start: "2026-12-07T00:00:00Z", end: "2026-12-13T23:59:59Z", status: "PENDING" };
        expect(await run("approvals", "list")).toEqual(expect.arrayContaining([{ id: approvals[0]!.id, type: "TIMESHEET", ...row }, { id: approvals[1]!.id, type: "EXPENSE", ...row }]));
        expect(await run("approvals", "list", "--status", "approved")).toMatchObject([{ id: approvals[2]!.id }]);
        const warned = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await run("approvals", "list", "--limit", "1");
        expect(warned.mock.calls.join("\n")).toContain("Read on with --page 2 --status PENDING");
        await expect(run("approvals", "list", "--status", "REJECTED")).rejects.toThrow(/--status must be one of: PENDING, APPROVED, WITHDRAWN_APPROVAL/);
    });
});
