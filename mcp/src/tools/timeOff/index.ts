import type { McpServer } from "@modelcontextprotocol/server";

import type { Context } from "../../client.js";

import { registerTimeOffBalanceAssignmentsTools } from "./balance-assignments.js";
import { registerTimeOffBalancesTools } from "./balances.js";
import { registerTimeOffPoliciesTools } from "./policies.js";
import { registerTimeOffRequestsTools } from "./requests.js";

export function registerTimeOffTools(server: McpServer, ctx: Context): void {
    registerTimeOffRequestsTools(server, ctx);
    registerTimeOffPoliciesTools(server, ctx);
    registerTimeOffBalancesTools(server, ctx);
    registerTimeOffBalanceAssignmentsTools(server, ctx);
}
