#!/usr/bin/env node
// No file holds text that looks like a secret, and the documents that tell people how to handle secrets still do.
// scripts/contracts/secret-hygiene.json has the patterns, which the cassette and replay fixture checks read too.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const { scanExtensions, ignoredDirectories, ignoredFiles, patterns, requiredDocs } = JSON.parse(read("scripts/contracts/secret-hygiene.json"));
const failures = [];

for (const [name, entries] of Object.entries({ scanExtensions, patterns, requiredDocs })) {
    if (entries.length === 0) failures.push(`scripts/contracts/secret-hygiene.json: ${name} must not be empty`);
}
for (const extension of scanExtensions) {
    if (!/^\.[a-z0-9]+$/i.test(extension)) failures.push(`scripts/contracts/secret-hygiene.json: ${JSON.stringify(extension)} is not a file extension`);
}
const secrets = patterns.map(({ id, regex, message }) => {
    if (!regex) failures.push(`scripts/contracts/secret-hygiene.json: the pattern ${id} is empty`);
    return { id, message, pattern: new RegExp(regex, "g") };
});

function* files(directory = "") {
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
        const file = path.join(directory, entry.name);
        if (entry.isDirectory()) {
            if (!ignoredDirectories.includes(file) && !ignoredDirectories.includes(entry.name)) yield* files(file);
        } else if (entry.isFile() && scanExtensions.includes(path.extname(file)) && !ignoredFiles.includes(file)) {
            yield file;
        }
    }
}

for (const file of files()) {
    const text = read(file);
    for (const { id, message, pattern } of secrets) {
        for (const { index } of text.matchAll(pattern)) {
            failures.push(`${file}:${text.slice(0, index).split("\n").length}: ${message} (${id})`);
        }
    }
}
for (const { path: file, contains } of requiredDocs) {
    if (contains.length === 0) failures.push(`scripts/contracts/secret-hygiene.json: ${file} has no required text`);
    const text = read(file);
    for (const marker of contains) if (!text.includes(marker)) failures.push(`${file} does not contain ${JSON.stringify(marker)}`);
}

if (failures.length > 0) {
    console.error("secret hygiene check failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`secret hygiene passed (${patterns.length} patterns)`);
