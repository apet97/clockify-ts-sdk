import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { declarationDigests, firstMissingFragment, formatPins, generatedRequestMatches, missingCoverageNames, parsePins, pinIssues } from "./sync.mjs";

test("anchors match distinct ordered source fragments verbatim", () => {
    const source = 'if (message === "Too many requests!") {\n    retry();\n}';
    assert.equal(firstMissingFragment(source, ['"Too many requests!"', "retry();"]), undefined);
    assert.equal(firstMissingFragment(source, ["retry();", "if ("]), "if (");
    assert.equal(firstMissingFragment(source, ["retry();", "retry();"]), "retry();");
    assert.equal(firstMissingFragment(source, ["Too  many requests!"]), "Too  many requests!");
});

test("coverage must name current source symbols and model definitions", () => {
    const source = "async function* iterPages() {\n    oldRead();\n}\nclass Client {\n    async load() {}\n}";
    const model = "Read(n) == n > 0\nNext == Read(1) \\/ OldRead";
    assert.deepEqual(missingCoverageNames(source, "iterPages, load", model, "Read, Next"), []);
    assert.deepEqual(missingCoverageNames(source, "oldRead", model, "OldRead"),
        ["source symbol oldRead", "TLA+ operator OldRead"]);
});

test("reviewed sources are pinned by declaration content, so a move passes and an edit needs review", () => {
    const files = { "src/a.ts": 'import { x } from "./x.js";\nexport function covered() {\n    return 1;\n}\nconst LIMIT = 2;\n' };
    const read = (file) => files[file];
    const pins = formatPins(["src/a.ts"], read);
    assert.doesNotMatch(pins, /import/, "imports are not pinned");
    assert.deepEqual(pinIssues(pins, ["src/a.ts"], read), []);
    // Moved, reindented, new imports or blank lines: still the reviewed content.
    files["src/a.ts"] = 'import { x, y } from "./x.js";\n\nconst LIMIT = 2;\n\nexport function covered() { return 1; }\n';
    assert.deepEqual(pinIssues(pins, ["src/a.ts"], read), []);
    const issue = (text, pattern) => {
        files["src/a.ts"] = text;
        assert.ok(pinIssues(pins, ["src/a.ts"], read, new Map([["src/a.ts", ["formal/A.tla"]]])).some((i) =>
            pattern.test(i) && i.includes("formal/A.tla") && i.includes("--pin")), String(pattern));
    };
    issue("export function covered() { return 2; }\nconst LIMIT = 2;\n", /src\/a\.ts#covered changed/);
    issue("export function covered() { return 1; }\nconst LIMIT = 2;\nfunction extra() {}\n", /src\/a\.ts#extra is new/);
    issue("export function covered() { return 1; }\n", /src\/a\.ts#LIMIT was removed/);
    delete files["src/a.ts"];
    assert.match(pinIssues(pins, ["src/a.ts"], read)[0], /covered source src\/a\.ts is missing/);
    assert.match(pinIssues(pins, [], read)[0], /no longer covered/);
});

test("a union merge of two re-pinned branches accepts either reviewed digest of a declaration", () => {
    const one = formatPins(["a.ts"], () => "function f() { return 1; }\n");
    const two = formatPins(["a.ts"], () => "function f() { return 2; }\n");
    const merged = one + two.split("\n").filter((l) => !l.startsWith("#")).join("\n");
    assert.equal(parsePins(merged).get("a.ts#f").size, 2);
    assert.deepEqual(pinIssues(merged, ["a.ts"], () => "function f() { return 2; }\n"), []);
    assert.equal(pinIssues(merged, ["a.ts"], () => "function f() { return 3; }\n").length, 1);
});

test("SQL statements are pinned by table name", () => {
    const sql = "-- schema\nCREATE TABLE t (\n  id text\n);\nCREATE INDEX t_id ON t (id);\n";
    assert.deepEqual([...declarationDigests("m.sql", sql).keys()], ["t", "t_id"]);
});

test("the pin file is merged with git's union driver", () => {
    const attributes = readFileSync(new URL("../.gitattributes", import.meta.url), "utf8");
    assert.match(attributes, /^formal\/reviewed-source\.pins merge=union$/m);
});

test("generated request code between anchors must match the tracked emitter", () => {
    const read = name => readFileSync(new URL(name, import.meta.url), "utf8");
    const source = read("../wrapper/src/core/request.ts");
    const emitter = read("../scripts/sdk-codegen/emitter.mjs");
    assert.equal(generatedRequestMatches(source, emitter), true);
    for (const changed of [
        source.slice(source.indexOf("import ")),
        source.replace("new URL(String(value))", "new URL(String(value).toLowerCase())"),
        source.replace("bytes > limit", "bytes >= limit"),
        source.trimEnd(),
        source + "\n",
    ]) {
        assert.equal(generatedRequestMatches(changed, emitter), false);
    }
    assert.equal(generatedRequestMatches(source, emitter.replace('"core/request.ts"', '"other.ts"')), false);
    assert.equal(generatedRequestMatches(source, emitter.replace("return String.raw", "return ")), false);
});
