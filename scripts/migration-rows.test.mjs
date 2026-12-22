// docs/migration-1.0.md has a row for each breaking change since the version that
// a reader can have. A row names its changelog entry in a comment with the first
// words of the entry.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// The package, its heading on the page, and the newest version that is on npm
// (the testkit is not on npm: its newest GitHub release).
const PACKAGES = [
    ["wrapper", "SDK", "0.14.0"],
    ["cli", "CLI", "0.2.0"],
    ["mcp", "MCP server", "0.2.0"],
    ["testkit", "Testkit", "0.4.0"],
];
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const page = read("docs/migration-1.0.md");

/** Top-level entries after `published` that are under "Breaking changes" or say "Migration:". */
function entries(changelog, published) {
    const found = [];
    let section = "";
    let entry;
    for (const line of changelog.split("\n")) {
        if (line.startsWith(`## [${published}]`)) break;
        if (line.startsWith("#")) {
            section = line;
            entry = undefined;
        } else if (line.startsWith("- ")) {
            entry = { text: line.slice(2), section };
            found.push(entry);
        } else if (entry && line.startsWith("  ")) {
            entry.text += `\n${line}`;
        }
    }
    return found.filter((e) => e.section === "### Breaking changes" || e.text.includes("Migration:")).map((e) => e.text);
}

for (const [directory, heading, published] of PACKAGES) {
    test(`the ${heading} table and its changelog name the same changes`, () => {
        const changes = entries(read(`${directory}/CHANGELOG.md`), published);
        const table = page.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";
        const marks = [...new Set([...table.matchAll(/<!-- (.*?) -->/g)].map((m) => m[1]))];
        assert.ok(changes.length > 0, "the changelog has entries");
        const missing = changes.filter((text) => !marks.some((mark) => text.startsWith(mark)));
        assert.deepEqual(missing.map((text) => text.slice(0, 100)), [], "changelog entries without a row");
        const unclear = marks.filter((mark) => changes.filter((text) => text.startsWith(mark)).length !== 1);
        assert.deepEqual(unclear, [], "row comments that do not name exactly one entry");
    });
}
