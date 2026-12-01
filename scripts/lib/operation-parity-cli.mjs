import { spawnSync } from "node:child_process";

const INTROSPECTION_SOURCE = [
    'import { Command } from "commander";',
    "const originalAction = Command.prototype.action;",
    "const handlers = new Map();",
    "Command.prototype.action = function (fn) {",
    "    handlers.set(this, fn);",
    "    return originalAction.call(this, fn);",
    "};",
    'const { buildProgram } = await import("./cli/src/index.ts");',
    'const { collectClassifiedLeaves } = await import("./cli/src/commands/leaf-command.ts");',
    "const leaves = collectClassifiedLeaves(buildProgram());",
    "const rows = leaves.map(({ command, path }) => {",
    "    const fn = handlers.get(command);",
    "    const source = fn ? fn.toString() : \"\";",
    "    const calls = [...new Set([...source.matchAll(/\\bclient\\.\\w+\\.\\w+/g)].map((m) => m[0]))];",
    '    return { path: path.join(" "), calls };',
    "});",
    "console.log(JSON.stringify(rows));",
].join("\n");

export function scanCliLeafCallSites({ root, spawnImpl = spawnSync } = {}) {
    const result = spawnImpl(
        process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", INTROSPECTION_SOURCE],
        { cwd: root, encoding: "utf8" },
    );
    if (result.status !== 0) {
        throw new Error(
            `scanCliLeafCallSites: introspection failed: ${(result.stderr ?? "").trim() || `exited ${result.status}`}`,
        );
    }
    return JSON.parse(result.stdout);
}

export function cliLeafByClientPath(rows) {
    const byClientPath = new Map();
    for (const row of rows) {
        for (const call of row.calls) {
            if (!byClientPath.has(call)) byClientPath.set(call, row.path);
        }
    }
    return byClientPath;
}
