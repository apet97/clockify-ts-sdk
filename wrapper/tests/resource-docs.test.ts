import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

const wrapper = fileURLToPath(new URL("..", import.meta.url));
let out: string;

beforeAll(() => {
    out = mkdtempSync(join(tmpdir(), "resource-docs-"));
    execFileSync(process.execPath, ["--import", "tsx", "scripts/gen-resource-docs.ts", "--out", out], { cwd: wrapper });
}, 60_000);
afterAll(() => rmSync(out, { recursive: true, force: true }));

function section(resource: string, heading: string): string {
    const [, after] = readFileSync(join(out, `${resource}.md`), "utf8").split(`\n${heading}\n`);
    if (after === undefined) throw new Error(`${resource}.md has no ${heading}`);
    return after.split(/\n#{2,3} /)[0]!;
}

describe("the resource pages", () => {
    it.each([
        ["projects", "updateMemberships", "a member left out loses the project"],
        ["projects", "updateMemberships", "`projectMembershipsBody` from `@apet97/clockify115-sdk/updates`"],
        ["timeEntries", "startTimer", "no timer"],
        ["timeEntries", "update", "`timeEntryUpdate` from `@apet97/clockify115-sdk/updates`"],
        ["sharedReports", "update", "`type` and `filter` cannot change"],
    ])("%s.%s: the page has the warning of the method", (resource, method, warning) => {
        expect(section(resource, `## \`${method}\``)).toContain(warning);
    });

    it("describe the fields of the types that a request names", () => {
        expect(section("timeEntries", "### `BulkEditTimeEntryRequest`")).toContain("Clockify removes the tags of an entry");
        expect(section("projects", "### `RateRequest`")).toContain("5000 = 50.00");
    });
});
