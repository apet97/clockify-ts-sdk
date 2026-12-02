#!/usr/bin/env node
// The SDK examples are catalogued, import the package by its name and hold no secret. The CLI examples are valid
// shell and call commands that exist.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const list = (directory, extension) =>
    fs.readdirSync(path.join(root, directory)).filter((name) => name.endsWith(extension));
const failures = [];
const fail = (message) => failures.push(message);

const FORBIDDEN = [
    // The package was renamed to @apet97/clockify115-sdk.
    /clockify-sdk-ts(?:["']|\/README)/,
    /sk-[A-Za-z0-9_-]{20,}/,
    /xox[baprs]-[A-Za-z0-9-]{20,}/,
    /CLOCKIFY_API_KEY=[A-Za-z0-9_-]{16,}/,
];
function checkText(file, text) {
    for (const pattern of FORBIDDEN) if (pattern.test(text)) fail(`${file} matches ${pattern}`);
}

const catalog = read("wrapper/examples/README.md");
checkText("wrapper/examples/README.md", catalog);
if (!catalog.includes("@apet97/clockify115-sdk")) fail("wrapper/examples/README.md does not name the package");
const examples = list("wrapper/examples", ".ts");
for (const [, name] of catalog.matchAll(/\]\(\.\/([\w-]+\.ts)\)/g)) {
    if (!examples.includes(name)) fail(`wrapper/examples/${name} is missing`);
}
for (const name of examples) {
    const file = `wrapper/examples/${name}`;
    const text = read(file);
    checkText(file, text);
    if (!catalog.includes(`./${name}`)) fail(`wrapper/examples/README.md does not list ${name}`);
    if (!/from\s+["']@apet97\/clockify115-sdk(?:\/[^"']*)?["']/.test(text)) fail(`${file} does not import @apet97/clockify115-sdk`);
    if (/from\s+["'](?:\.\.?\/|\/Users\/)/.test(text)) fail(`${file} imports a local file`);
}
// Clockify replaces a client, so the body that archives it must repeat its current fields.
const adapter = read("wrapper/examples/archive-then-delete-client-adapter.ts");
for (const marker of ["body: clientArchiveReplacementBody(current)", "client.clients.delete"]) {
    if (!adapter.includes(marker)) fail(`archive-then-delete-client-adapter.ts does not contain ${marker}`);
}

const commands = new Set();
for (const { command } of JSON.parse(read("spec/surface/cli-commands.json")).commands) {
    const words = command.match(/^\S+((?: [a-zA-Z][a-zA-Z0-9-]*)+)/)?.[1].trim().split(" ") ?? [];
    for (const depth of words.keys()) commands.add(words.slice(0, depth + 1).join(" "));
}
const scripts = list("cli/examples", ".sh");
for (const name of ["daily-timesheet.sh", "export-json.sh", "list-projects.sh", "log-time.sh", "mock-run.sh", "status.sh"]) {
    if (!scripts.includes(name)) fail(`cli/examples/${name} is missing`);
}
for (const name of scripts) {
    const file = `cli/examples/${name}`;
    try {
        execFileSync("bash", ["-n", path.join(root, file)], { stdio: "pipe" });
    } catch (error) {
        fail(`${file} is not valid shell: ${error.stderr}`);
        continue;
    }
    for (const [, first, second] of read(file).matchAll(/\b(?:clk115|clockify115)\s+([a-zA-Z][a-zA-Z0-9-]*)(?:\s+([a-zA-Z][a-zA-Z0-9-]*))?/g)) {
        if (!commands.has(first) && !commands.has(`${first} ${second}`)) fail(`${file} calls the unknown command ${first} ${second ?? ""}`);
    }
}

if (failures.length > 0) {
    console.error("examples contract check failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`examples contract passed (${examples.length} SDK examples, ${scripts.length} CLI examples)`);
