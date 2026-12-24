import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { loadContext } from "../src/client.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import { rankTools, SEARCH_TOOL_NAME } from "../src/tools/discovery.js";

import selection from "./fixtures/tool-selection-tasks.json" with { type: "json" };
import { envelope } from "./harness.js";

const CASES: ReadonlyArray<readonly [query: string, expected: string, topOnly?: true]> = [
    ["start a timer", "clockify_timer_start", true],
    ["stop the running timer", "clockify_timer_stop", true],
    ["log 2 hours yesterday on project X", "clockify_entries_log", true],
    ["what did I work on today", "clockify_entries_list"],
    ["edit a time entry", "clockify_entries_update", true],
    ["mark entries as invoiced", "clockify_entries_mark_invoiced", true],
    ["who is on vacation next week", "clockify_time_off_requests_list"],
    ["how much time off do I have left", "clockify_time_off_balance_for_user"],
    ["how much time off do I have", "clockify_time_off_balance_for_user", true],
    ["how much time off have I got", "clockify_time_off_balance_for_user", true],
    ["how many hours of PTO are pending", "clockify_time_off_requests_list", true],
    ["how many hours of vacation did Tom take", "clockify_time_off_requests_list", true],
    ["how many hours of vacation do I have", "clockify_time_off_balance_for_user", true],
    ["how much time did we spend on the website project", "clockify_reports_summary", true],
    ["how much did we spend on part-time contractors", "clockify_reports_expense", true],
    ["how much money did we spend this time last year", "clockify_reports_expense", true],
    ["update my profile", "clockify_member_profile_update", true],
    ["send an approval request", "clockify_approvals_submit_with_type", true],
    ["list holidays", "clockify_holidays_list", true],
    ["approve timesheet", "clockify_approvals_update_state", true],
    ["create invoice for client", "clockify_invoices_create"],
    ["record a payment on an invoice", "clockify_invoices_payments_create", true],
    ["export expenses", "clockify_reports_expense", true],
    ["weekly report by project", "clockify_reports_weekly", true],
    ["shared report link", "clockify_shared_reports_create"],
    ["archive a project", "clockify_projects_update"],
    ["archive an expense category", "clockify_expenses_categories_archive", true],
    ["create a new client", "clockify_clients_create", true],
    ["list all tags", "clockify_tags_list", true],
    ["add user to group", "clockify_groups_add_member", true],
    ["invite a new teammate", "clockify_users_invite", true],
    ["deactivate a user", "clockify_users_set_status", true],
    ["set hourly rate for a member", "clockify_users_set_member_rate"],
    ["delete webhook", "clockify_webhooks_delete", true],
    ["show the audit log", "clockify_audit_log_search", true],
    ["who am I", "clockify_status", true],
    ["share a report", "clockify_shared_reports_create", true],
    ["find a project by part of its name", "clockify_projects_list", true],
    ["move several time entries to another project", "clockify_entries_update", true],
    ["set the hourly rate of a project", "clockify_projects_update"],
    ["who is overbooked next week", "clockify_scheduling_capacity"],
    ["move an assignment one week later", "clockify_scheduling_assignments_update", true],
    ["mark an invoice as sent", "clockify_invoices_update_status", true],
    ["add a required PO number field to time entries", "clockify_custom_fields_create", true],
    ["add a user to a project", "clockify_projects_memberships_update", true],
    ["find a user by name", "clockify_users_list", true],
    ["timesheet approval requests of my team", "clockify_approvals_list", true],
    ["how many hours did a team member log last week", "clockify_reports_summary", true],
    ["hours per project last week", "clockify_reports_summary", true],
    ["approve a vacation request", "clockify_time_off_requests_update_status", true],
    ["how much did we spend on travel in November", "clockify_reports_expense", true],
    ["bill a client for tracked time in November", "clockify_invoice_client_work"],
    ["mark an invoice as paid", "clockify_invoices_update_status"],
    ["split a time entry", "clockify_entries_update"],
    ["how much money did we earn this month", "clockify_reports_summary", true],
    ["what did we bill this month", "clockify_reports_summary", true],
    ["what is Dan planned for next week", "clockify_scheduling_assignments_list", true],
    ["is Dan on holiday this week", "clockify_time_off_requests_list", true],
    ["who is off next week", "clockify_time_off_requests_list", true],
    ["make Carla a project manager", "clockify_users_grant_role", true],
    ["make Dan an admin", "clockify_users_grant_role"],
    ["how much did we spend this month", "clockify_reports_expense", true],
];

const FILTER_CASES = [
    ["approved time entries for one user on one task shorter than 2 hours", "clockify_reports_detailed", 1],
    ["unapproved billable entries for a client last month", "clockify_reports_detailed", 1],
    ["time entries without a project", "clockify_reports_detailed", 2],
    ["entries longer than 8 hours this week", "clockify_reports_detailed", 1],
    ["uninvoiced billable hours by project", "clockify_reports_summary", 1],
    ["hours per user per day for a week", "clockify_reports_weekly", 2],
    ["expenses for a project by category", "clockify_reports_expense", 2],
    ["approve the timesheet of a user", "clockify_approvals_update_state", 1],
    ["pending approval requests", "clockify_approvals_list", 1],
] as const;

/** Requests about other people. The workflow tools and clockify_entries_list read only the time of the key's owner. */
const TEAM_CASES = [
    ["everyone's time entries", "clockify_reports_detailed", 3],
    ["what did the team work on this week", "clockify_reports_detailed", 3],
    ["what did my team work on yesterday", "clockify_reports_detailed", 3],
    ["review the team's timesheets", "clockify_reports_detailed", 3],
    ["who is tracking time right now", "clockify_api_time_entries_list_in_progress", 1],
    ["is anyone tracking time now", "clockify_api_time_entries_list_in_progress", 1],
    ["who is working right now", "clockify_api_time_entries_list_in_progress", 1],
    ["running timers of all users", "clockify_api_time_entries_list_in_progress", 1],
    ["get all in progress time entries", "clockify_api_time_entries_list_in_progress", 2],
    ["list the running timers", "clockify_api_time_entries_list_in_progress", 2],
    ["cancel the running timers", "clockify_timer_stop", 1],
    ["delete the running time entries", "clockify_entries_delete", 1],
    ["stop the running timers of all users", "clockify_timer_stop", 1],
    ["is my timer running", "clockify_status", 3],
    ["who is off next week", "clockify_time_off_requests_list", 8],
    ["publish the team's schedule", "clockify_scheduling_publish", 1],
    ["submit the team's timesheet for approval", "clockify_approvals_submit", 3],
] as const;

describe("clockify_tools_search accuracy", () => {
    let client: Client;
    let close = async () => {};

    beforeAll(async () => {
        const server = buildServer(loadContext({}), {
            discoveryEnv: { CLOCKIFY_MCP_TOOLS: "lean" },
        });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        await server.connect(serverTransport);
        client = new Client({ name: "search-accuracy", version: "0.0.0" });
        await client.connect(clientTransport);
        close = async () => {
            await client.close();
            await server.close();
        };
    });
    afterAll(async () => close());

    it.each(selection.filter((row) => row.cohort === "opposing"))("ranks the requested direction first: $task", async ({task, expected}) => {
        const result = await client.callTool({name: SEARCH_TOOL_NAME, arguments: {query: task}});
        expect(result.structuredContent).toMatchObject({data: {matches: expect.any(Array)}});
        expect(result.structuredContent).toHaveProperty("data.matches.0.tool", expected[0]);
    });

    it.each(FILTER_CASES)("%s -> %s (top %i)", async (query, expected, maxRank) => {
        const result = await client.callTool({ name: SEARCH_TOOL_NAME, arguments: { query } });
        const { matches } = envelope(result).data as {
            matches: Array<{ tool: string; inputSchema?: object }>;
        };
        const names = matches.map(({ tool }) => tool);
        expect(names).toHaveLength(3);
        expect(names.slice(0, maxRank), names.join(", ")).toContain(expected);
        expect(matches[0]?.inputSchema).toBeDefined();
        expect(matches.find(({ tool }) => tool === expected)?.inputSchema).toBeDefined();
        const schemaBytes = matches.reduce((sum, { inputSchema }) =>
            sum + (inputSchema ? Buffer.byteLength(JSON.stringify(inputSchema)) : 0), 0);
        expect(schemaBytes).toBeLessThanOrEqual(10_000);
    });

    it.each(TEAM_CASES)("%s -> %s (top %i)", async (query, expected, maxRank) => {
        const result = await client.callTool({ name: SEARCH_TOOL_NAME, arguments: { query, limit: 8 } });
        const names = (envelope(result).data as { matches: Array<{ tool: string }> }).matches.map(({ tool }) => tool);
        expect(names.slice(0, maxRank), names.join(", ")).toContain(expected);
    });

    it("says whose time the review tools and the reports read", async () => {
        const { tools } = await client.listTools();
        for (const name of ["clockify_review_day", "clockify_review_week"]) {
            expect(tools.find((tool) => tool.name === name)?.description, name).toMatch(/\byour own\b.*report/);
        }
        for (const kind of ["summary", "detailed", "weekly"]) {
            const result = await client.callTool({ name: SEARCH_TOOL_NAME, arguments: { query: `clockify_reports_${kind}` } });
            expect(result.structuredContent, kind).toHaveProperty("data.matches.0.description", expect.stringMatching(/everyone (that )?you may see/i));
        }
    });

    it("describes the audit threshold and both directions in the discovery schema", async () => {
        const result = await client.callTool({
            name: SEARCH_TOOL_NAME, arguments: { query: "clockify_reports_detailed" },
        });
        const path = "data.matches.0.inputSchema.properties.detailedFilter.properties.auditFilter.properties";
        expect(result.structuredContent).toHaveProperty(path + ".duration.description", expect.stringMatching(/seconds/i));
        expect(result.structuredContent).toHaveProperty(path + ".durationShorter.description",
            expect.stringMatching(/true.*strictly shorter.*false.*at least.*omit/i));
    });

    it("finds an invoice list from its enum and sort column alone", async () => {
        const result = await client.callTool({
            name: SEARCH_TOOL_NAME, arguments: { query: "partially paid sort by due on" },
        });
        expect(result.structuredContent).toHaveProperty("data.matches.0.tool", "clockify_invoices_list");
    });

    it("explains what the TIME subgroup returns", async () => {
        const result = await client.callTool({
            name: SEARCH_TOOL_NAME, arguments: { query: "clockify_reports_weekly" },
        });
        expect(result.structuredContent).toHaveProperty(
            "data.matches.0.inputSchema.properties.weeklyFilter.properties.subgroup.description",
            expect.stringMatching(/daily/i),
        );
    });

    it("names the next five tools, so that every task finds its tool in one search", async () => {
        const search = async (args: object) => {
            const data = envelope(await client.callTool({ name: SEARCH_TOOL_NAME, arguments: { ...args } })).data;
            const { matches, more } = data as { matches: { tool: string }[]; more?: string[] };
            return { matches: matches.map(({ tool }) => tool), more };
        };
        const missed: string[] = [];
        for (const { task, expected } of selection) {
            const { matches, more = [] } = await search({ query: task });
            expect(matches.length, task).toBeLessThanOrEqual(3);
            expect(more.length, task).toBeLessThanOrEqual(5);
            expect(new Set([...matches, ...more]).size, task).toBe(matches.length + more.length);
            if (![...matches, ...more].some((name) => expected.includes(name))) missed.push(task);
        }
        expect(missed).toEqual([]);
        expect((await search({ query: "Retire a time off policy" })).more).toContain("clockify_time_off_policies_archive");
        // A caller who names a tool or a number gets what it asked for.
        for (const args of [{ query: "Retire a time off policy", limit: 3 }, { query: "clockify_projects_list" }, { query: "clockify_api_projects_list" }]) {
            expect(await search(args), JSON.stringify(args)).not.toHaveProperty("more", expect.anything());
        }
    });

    it("prefers a read when equally relevant tools match a non-mutation query", async () => {
        const server = buildServer(loadContext({}));
        try {
            const tools = registeredToolsFor(server);
            const handle = tools.get("clockify_entries_list")!;
            const targets = new Map([
                ["clockify_entries_delete", handle], ["clockify_entries_list", handle],
            ]);
            expect(rankTools(targets, "worked")[0]).toBe("clockify_entries_list");
            expect(rankTools(targets, "reject worked")[0]).toBe("clockify_entries_delete");
        } finally {
            await server.close();
        }
    });

    it.each(CASES)("%s -> %s", async (query, expected, topOnly) => {
        const result = await client.callTool({
            name: SEARCH_TOOL_NAME,
            arguments: { query, limit: 3 },
        });
        const data = envelope(result).data as { matches: Array<{ tool: string }> };
        const names = data.matches.map((match) => match.tool);
        if (topOnly) expect(names[0], names.join(", ")).toBe(expected);
        else expect(names, names.join(", ")).toContain(expected);
    });
});
