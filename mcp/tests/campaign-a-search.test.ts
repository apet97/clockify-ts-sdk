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
