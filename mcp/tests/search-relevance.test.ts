import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { SEARCH_TOOL_NAME } from "../src/tools/discovery.js";

let teardown: () => Promise<void> = async () => {};

afterEach(async () => {
    await teardown();
});

async function connect(): Promise<Client> {
    const ctx = { workspaceId: "ws-1", client: {} as never } as Context;
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_DISCOVERY: "1" } });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "test-harness", version: "0.0.0" });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

interface SearchEnvelope {
    data: {
        loaded: Array<{ tool: string; description: string }>;
        remainingHidden: number;
    };
    next?: Array<{ tool: string; reason: string }>;
}

function envelope(res: unknown): SearchEnvelope {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as SearchEnvelope;
}

async function searchTools(client: Client, query: string): Promise<SearchEnvelope> {
    return envelope(
        await client.callTool({
            name: SEARCH_TOOL_NAME,
            arguments: { query },
        }),
    );
}

describe("natural-language search relevance corpus", () => {
    it.each<readonly [string, readonly string[]]>([
        [
            "show my unpaid client work",
            ["clockify_invoices_list", "clockify_reports_detailed", "clockify_reports_summary"],
        ],
        [
            "unbilled hours for a customer",
            ["clockify_invoices_list", "clockify_reports_detailed", "clockify_reports_summary"],
        ],
        ["who is out on PTO or vacation next week", ["clockify_time_off_requests_list"]],
        ["pause or stop my running stopwatch", ["clockify_timer_stop"]],
        [
            "change someone's hourly rate or cost rate",
            [
                "clockify_users_set_member_rate",
                "clockify_projects_set_member_rate",
                "clockify_tasks_set_rate",
            ],
        ],
        [
            "export a timesheet or expense breakdown",
            ["clockify_reports_detailed", "clockify_reports_expense", "clockify_reports_summary"],
        ],
        [
            "team workload and capacity assignments",
            ["clockify_scheduling_capacity", "clockify_scheduling_assignments_list"],
        ],
        [
            "lock or approve submitted timesheets",
            ["clockify_approvals_update_state", "clockify_approvals_list"],
        ],
        ["deactivate or remove a teammate from the workspace", ["clockify_users_set_status"]],
        [
            "listen for new timeentry events on a callback URL",
            ["clockify_webhooks_create", "clockify_webhooks_events"],
        ],
    ])("returns expected tools in top 8 for %j", async (query, expectedTools) => {
        const client = await connect();
        const result = await searchTools(client, query);
        const names = result.data.loaded.map((item) => item.tool);

        for (const expected of expectedTools) {
            expect(names).toContain(expected);
        }
    });
});

describe("exact queries stay sharp", () => {
    it.each<readonly [string, string]>([
        ["clockify_projects_list", "clockify_projects_list"],
        ["invoice payment", "clockify_invoices_payments_create"],
        ["weekly report", "clockify_reports_weekly"],
        ["pause or stop my running stopwatch", "clockify_timer_stop"],
        ["invite a new employee", "clockify_users_invite"],
        ["workspace settings", "clockify_workspace_settings"],
    ])("ranks %s first for %j", async (query, expectedFirst) => {
        const client = await connect();
        const result = await searchTools(client, query);

        expect(result.data.loaded[0]?.tool).toBe(expectedFirst);
    });
});

describe("search edge cases and invariants", () => {
    it("preserves existing list projects behavior", async () => {
        const client = await connect();
        const result = await searchTools(client, "list projects");

        expect(result.data.loaded.map((item) => item.tool)).toContain("clockify_projects_list");
    });

    it("finds project update for archive a project", async () => {
        const client = await connect();
        const result = await searchTools(client, "archive a project");

        expect(result.data.loaded.map((item) => item.tool)).toContain("clockify_projects_update");
    });

    it("finds balances list for sick leave balance", async () => {
        const client = await connect();
        const result = await searchTools(client, "sick leave balance");

        expect(result.data.loaded.map((item) => item.tool)).toContain(
            "clockify_time_off_balances_list",
        );
    });

    it("handles stopwords-only query safely", async () => {
        const client = await connect();
        const result = await searchTools(client, "show my");

        expect(result.data.loaded).toEqual([]);
        expect(result.next?.[0]?.tool).toBe("clockify_tools_guide");
    });

    it("returns deterministic results across repeated queries", async () => {
        const client = await connect();
        const first = await searchTools(client, "unbilled hours for a customer");
        const second = await searchTools(client, "unbilled hours for a customer");

        expect(second.data).toEqual(first.data);
    });

    it("ranks direct matches above synonym matches for customer invoices", async () => {
        const client = await connect();
        const result = await searchTools(client, "customer invoices");
        const names = result.data.loaded.map((item) => item.tool);
        const invoiceIndex = names.indexOf("clockify_invoices_list");

        expect(invoiceIndex).toBeGreaterThanOrEqual(0);
        for (let i = 0; i < names.length; i += 1) {
            if (names[i]!.startsWith("clockify_clients_")) {
                expect(invoiceIndex).toBeLessThan(i);
            }
        }
    });
});
