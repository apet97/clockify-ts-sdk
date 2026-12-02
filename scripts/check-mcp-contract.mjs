#!/usr/bin/env node
// The generated tool files agree on the counts, the two lean executors are advertised with target confirmation,
// and the source, the server test and the README name every resource and prompt.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { reportGateFailure, reportGateSuccess } from "./lib/gate-failure-footer.mjs";

const LEAN_EXECUTORS = ["clockify_tools_read", "clockify_tools_write"];
const RESOURCES = [
    "clockify://guide/axioms",
    "clockify://guide/workflows",
    "clockify://guide/safety",
    "clockify://guide/agent-mode",
    "clockify://guide/which-tool",
    "clockify://mcp/doctor",
    "ui://clockify115/reports-dashboard",
];
const PROMPTS = ["clockify-workflow-plan", "clockify-getting-started"];

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const failures = [];
let checksExecuted = 0;
function check(ok, message) {
    checksExecuted += 1;
    if (!ok) failures.push(message);
}

const { summary = {}, workflowTools = [], domainGroups = [] } = JSON.parse(read("docs/mcp-tools.json"));
const { summary: expected = {}, tools = [] } = JSON.parse(read("docs/mcp-tool-manifest.json"));
for (const field of ["totalTools", "workflowTools", "domainTools"]) {
    check(Number.isInteger(expected[field]), `docs/mcp-tool-manifest.json has no summary.${field}`);
    check(summary[field] === expected[field], `expected ${expected[field]} ${field}, got ${summary[field]}`);
}
check(workflowTools.length === expected.workflowTools, `workflowTools has ${workflowTools.length} entries`);
const domainTools = domainGroups.reduce((sum, group) => sum + Number(group.count), 0);
check(domainTools === expected.domainTools, `domainGroups counts sum to ${domainTools}`);
for (const name of LEAN_EXECUTORS) {
    const tool = tools.find((entry) => entry.name === name);
    check(
        tool?.group === "workflow" && !tool.discoveryOnly && tool.confirmation === "target",
        `${name} must be advertised with target confirmation on the lean surface`,
    );
}

const serverTest = read("mcp/tests/server.test.ts");
const readme = read("mcp/README.md");
const resources = read("mcp/src/resources.ts") + read("mcp/src/apps/report-app/constants.ts");
const prompts = read("mcp/src/prompts.ts");
for (const [source, names] of [[resources, RESOURCES], [prompts, PROMPTS]]) {
    for (const name of names) {
        check(source.includes(name), `the source does not define ${name}`);
        check(serverTest.includes(name), `mcp/tests/server.test.ts does not test ${name}`);
        check(readme.includes(name), `mcp/README.md does not name ${name}`);
    }
}
check(read("mcp/src/output-schema.ts").includes("MCP_RESULT_OUTPUT_SCHEMA"), "MCP_RESULT_OUTPUT_SCHEMA is missing");
check(serverTest.includes("outputSchema"), "mcp/tests/server.test.ts does not test the advertised outputSchema");
check(readme.includes("output schema"), "mcp/README.md does not describe the output schema");

if (failures.length > 0) reportGateFailure({ label: "MCP contract check", failures, makeTarget: "mcp-contract" });
reportGateSuccess({
    checksExecuted,
    makeTarget: "mcp-contract",
    extra: `${summary.totalTools} tools, ${RESOURCES.length} resources, ${PROMPTS.length} prompts`,
});
