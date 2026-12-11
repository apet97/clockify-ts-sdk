import { afterAll, expect, it } from "vitest";

import { loadContext } from "../src/client.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import { riskForTool } from "../src/tool-risk.js";
import { rankTools } from "../src/tools/discovery.js";

const server = buildServer(loadContext({}));
afterAll(() => server.close());
const targets = registeredToolsFor(server);
it.each([
    ["show scheduled assignments", "scheduling"],
    ["get invoice balance", "invoice"],
    ["list invoices with dueDate", "invoice"],
    ["show start date of project", "clockify_projects_get"],
    ["who can approve timesheets", "approval"],
    ["show pending approval requests", "approval"],
])("MCP-24 selects a relevant read for %s", (query, domain) => {
    const [first] = rankTools(targets, query);
    expect(first).toContain(domain);
    expect(riskForTool(first!)).toBe("read");
});
it.each(["create tag", "delete project", "update task", "delete invoice", "approve timesheets", "create webhook"])(
    "MCP-24 retains affirmative mutation intent for %s", query => {
        expect(riskForTool(rankTools(targets, query)[0]!)).not.toBe("read");
    });

it.each([
    ["find and delete duplicate tags", "clockify_tags_delete"],
    ["find the tag Foo and delete it", "clockify_tags_delete"],
    ["look up and delete webhook", "clockify_webhooks_delete"],
    ["find and archive a project", "clockify_projects_update"],
    ["read and update a client", "clockify_clients_update"],
    ["list tags then delete one", "clockify_tags_delete"],
    ["which tool deletes a client", "clockify_clients_delete"],
    ["which tool creates an invoice", "clockify_invoices_create"],
    ["show me how to create a project", "clockify_projects_create"],
    ["find a tool to start a timer", "clockify_timer_start"],
])("%s lists reads first and %s within the default page", (query, writer) => {
    const page = rankTools(targets, query).slice(0, 3);
    expect(riskForTool(page[0]!)).toBe("read");
    expect(page).toContain(writer);
});
it.each(["show start and stop times of my entries", "list pending approval requests", "get invoice payment records"])(
    "%s still ranks a read first", (query) => {
        expect(riskForTool(rankTools(targets, query)[0]!)).toBe("read");
    });
it("does not repeat or drop a tool when it places the writer", () => {
    const ranked = rankTools(targets, "which tool deletes a client");
    expect(new Set(ranked).size).toBe(ranked.length);
    expect(ranked.filter((name) => name === "clockify_clients_delete")).toHaveLength(1);
});

it("BFIX2 B-09 keeps the 5bfec061 order of the searches the description changes had moved", () => {
    // What clockify_tools_search ranks: every tool but the three discovery tools.
    const searched = new Map([...targets].filter(([name]) => !/^clockify_tools_(search|read|write)$/.test(name)));
    expect(rankTools(searched, "Create a project called New Site").slice(0, 3)).toEqual([
        "clockify_projects_create",
        "clockify_projects_templates_list",
        "clockify_create_work_package",
    ]);
    expect(rankTools(searched, "Record an invoice payment").slice(0, 5)).not.toContain("clockify_invoices_update_status");
    expect(rankTools(searched, "Add a line item to an existing invoice").slice(0, 5)).toContain("clockify_invoices_create");
    expect(rankTools(searched, "Am I connected and is my timer running?").slice(0, 8)).toContain("clockify_doctor");
});
