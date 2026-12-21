#!/usr/bin/env node
// Writes wrapper/helper-operations.json: for each exported SDK helper that takes a scoped resource, the Clockify
// operations it calls. A tool that checks which operations a project uses (create-clockify-addon's verify) reads it,
// because a call made inside a helper is not in the project's own code.
//
// The parameter type is the declaration: `timeEntries: Pick<Workspace["timeEntries"], "listForUser">` says the helper
// calls timeEntries.listForUser and nothing else of that resource.
// Usage: node scripts/generate-helper-operations.mjs --write | --check
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = new URL("../", import.meta.url);
const target = new URL("wrapper/helper-operations.json", root);

/**
 * Operations whose `start` and `end` Clockify reads as wall-clock time in the caller's time zone
 * (spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json), each with the helpers that read such a window
 * correctly. A caller should not send a time window to these operations directly.
 */
const WALL_CLOCK_WINDOWS = { "timeEntries.listForUser": ["entriesInPeriod", "entriesStartingIn"] };

const RESOURCE = /^Pick<\s*Workspace\["(\w+)"\],\s*((?:"\w+"(?:\s*\|\s*)?)+)\s*>$/;

export function helperOperations(sources) {
    const helpers = {};
    for (const [file, text] of sources) {
        const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
        for (const node of source.statements) {
            if (!ts.isFunctionDeclaration(node) || !node.name ||
                !node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
            const uses = node.parameters.flatMap((parameter) => {
                const match = parameter.type && RESOURCE.exec(parameter.type.getText(source).replace(/\s+/g, " "));
                return match ? [...match[2].matchAll(/"(\w+)"/g)].map(([, method]) => `${match[1]}.${method}`) : [];
            });
            if (!uses.length) continue;
            if (helpers[node.name.text]) throw new Error(`two exported helpers are named ${node.name.text}`);
            helpers[node.name.text] = { uses: [...new Set(uses)].sort() };
        }
    }
    const wallClockWindows = {};
    for (const [operation, names] of Object.entries(WALL_CLOCK_WINDOWS)) {
        for (const name of names) {
            if (!helpers[name]?.uses.includes(operation)) throw new Error(`${name} is not a helper that calls ${operation}`);
        }
        wallClockWindows[operation] = { helpers: names };
    }
    return {
        package: "@apet97/clockify115-sdk",
        helpers: Object.fromEntries(Object.entries(helpers).sort(([a], [b]) => a.localeCompare(b))),
        wallClockWindows,
    };
}

function wrapperSources() {
    const dir = new URL("wrapper/", root);
    return readdirSync(dir).filter((name) => /^[\w-]+\.ts$/.test(name) && !/\.(?:test|config|d)\.ts$/.test(name)).sort()
        .map((name) => [name, readFileSync(new URL(name, dir), "utf8")]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const text = JSON.stringify(helperOperations(wrapperSources()), null, 2) + "\n";
    if (process.argv.includes("--write")) {
        writeFileSync(target, text);
        console.log("wrote wrapper/helper-operations.json");
    } else if (readFileSync(target, "utf8") !== text) {
        console.error("wrapper/helper-operations.json is stale. Run `make helper-operations`.");
        process.exit(1);
    } else console.log("wrapper/helper-operations.json is current");
}
