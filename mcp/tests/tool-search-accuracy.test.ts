/**
 * Natural-language accuracy of `clockify_tools_search`: each realistic task
 * must surface the tool that performs it within the top three matches.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { SEARCH_TOOL_NAME } from "../src/tools/discovery.js";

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
];

describe("clockify_tools_search accuracy", () => {
    let client: Client;
    let close = async () => {};

    beforeAll(async () => {
        const server = buildServer({ workspaceId: "ws-search", client: {} } as unknown as Context, {
            discoveryEnv: { CLOCKIFY_MCP_DISCOVERY: "1" },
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
