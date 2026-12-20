#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));

function readJson(relativePath) {
    return JSON.parse(fs.readFileSync(path.join(root, relativePath), "utf8"));
}

function escapeCell(value) {
    return String(value).replaceAll("|", "\\|");
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function replaceSection(readme, heading, nextHeading, generated) {
    const pattern = new RegExp(`(${escapeRegExp(heading)}\\n)([\\s\\S]*?)(\\n${escapeRegExp(nextHeading)})`);
    if (!pattern.test(readme)) throw new Error(`could not find section ${heading}`);
    return readme.replace(pattern, `$1\n${generated}\n$3`);
}

function table(name, header, rows) {
    return [`<!-- BEGIN generated:${name} -->`, ...header, ...rows, `<!-- END generated:${name} -->`].join("\n");
}

function cliCommandsTable() {
    const { commands } = readJson("spec/surface/cli-commands.json");
    return table("cli-commands", ["| Command | What it does |", "|---|---|"],
        commands.map((row) => `| \`${escapeCell(row.command)}\` | ${escapeCell(row.description)} |`));
}

function mcpWorkflowTable() {
    const { workflowTools } = readJson("spec/surface/mcp-tools.json");
    return table("mcp-workflow-tools", ["| Tool | Purpose |", "|---|---|"],
        workflowTools.map((row) => `| \`${escapeCell(row.tool)}\` | ${escapeCell(row.purpose)} |`));
}

function mcpDomainTable() {
    const { domainGroups } = readJson("spec/surface/mcp-tools.json");
    return table("mcp-domain-tools", ["| Resource group | Count | Tools |", "|---|---:|---|"],
        domainGroups.map((row) => `| \`${escapeCell(row.resourceGroup)}\` | ${row.count} | ${escapeCell(row.tools)} |`));
}

/** Each README with the sections to regenerate: the heading, the heading that ends it, and the table. */
const updates = [
    ["cli/README.md", [["## Commands", "## Examples", cliCommandsTable]]],
    ["mcp/README.md", [
        ["## Workflow Tools", "## Workflow Examples", mcpWorkflowTable],
        ["## Domain Tools", "## Result Envelope", mcpDomainTable],
    ]],
];

const stale = [];
for (const [file, sections] of updates) {
    const absolute = path.join(root, file);
    const current = fs.readFileSync(absolute, "utf8");
    const next = sections.reduce((text, [heading, nextHeading, build]) =>
        replaceSection(text, heading, nextHeading, build()), current);
    if (args.has("--write")) fs.writeFileSync(absolute, next);
    else if (current !== next) stale.push(file);
}

if (args.has("--write")) {
    console.log("updated generated README tables");
    process.exit(0);
}

if (args.has("--check")) {
    if (stale.length > 0) {
        console.error(`README table drift: ${stale.join(", ")}. Run make readme-tables.`);
        process.exit(1);
    }
    console.log("README tables are current");
    process.exit(0);
}

console.log("Pass --write or --check.");
