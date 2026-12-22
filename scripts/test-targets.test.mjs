import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const read = file => readFileSync(new URL(file, root), "utf8");
const tracked = spawnSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: fileURLToPath(root), encoding: "utf8" }).stdout.split("\n");

// The commands of the Makefile, of each package.json and of the workflows, each with the folder that it runs in.
const commands = ["package.json", ...tracked.filter(file => /^[^/]+\/package\.json$/.test(file))].flatMap(file =>
    Object.values(JSON.parse(read(file)).scripts ?? {}).map(command => [posix.dirname(file), command]))
    .concat(["Makefile", ...tracked.filter(file => /^\.github\/workflows\/.*\.yml$/.test(file))].flatMap(file => read(file).replace(/\\\n\s*/g, " ").split("\n")
        .map(line => [/\bcd (\w+)/.exec(line)?.[1] ?? ".", line])));

test("a target, an npm script or a workflow runs each test file", () => {
    const patterns = commands.flatMap(([folder, command]) => /\bvitest run(?! .*\btests\/)/.test(command) ? [folder + "/tests/**", folder + "/*"] :
        /--test\b|\bvitest run\b/.test(command) ? [...command.matchAll(/[\w./*-]+\.m?[jt]s\b/g), ...command.matchAll(/\btests\/[\w/-]+/g)].map(([path]) => posix.join(folder, path)) : []);
    const runs = patterns.map(pattern => new RegExp("^" + pattern.replace(/[.+]/g, "\\$&").replace(/\*\*/g, "\0").replace(/\*/g, "[^/]*").replace(/\0/g, ".*") + "$"));
    const files = tracked.filter(file => /\.test\.m?[jt]s$|(^|\/)test-[^/]*\.mjs$/.test(file));
    assert.ok(files.length > 100 && runs.length > 20);
    const forgotten = files.filter(file => !runs.some(run => run.test(file)));
    assert.deepEqual(forgotten, [], "Name these files in the Makefile, in the target of what they test: " + forgotten.join(", "));
});
