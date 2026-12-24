import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { STEPS, regenerate, stepEnvironment } from "./regenerate.mjs";

/** A checkout of files with one version each. A step is a function that changes them. */
function checkout(steps) {
    const files = new Map([["source", 1], ["table", 1], ["document", 1]]), ran = [];
    return { files, ran, regenerate: () => regenerate({ steps: Object.keys(steps), print: () => {}, state: () => new Map(files),
        run: name => { ran.push(name); return steps[name](files) !== false; } }) };
}
const follows = (from, to) => files => { files.set(to, files.get(from)); };

test("a pass that changes nothing ends the run, and the files that changed since its start are named", () => {
    const fits = checkout({ table: follows("source", "table"), document: follows("table", "document") });
    assert.deepEqual(fits.regenerate(), []);
    assert.deepEqual(fits.ran, ["table", "document"]);
    // The document is written before the table that it reads, so only the second pass has it right, and the third shows that.
    const late = checkout({ document: follows("table", "document"), table: follows("source", "table") });
    late.files.set("source", 2);
    assert.deepEqual(late.regenerate(), ["document", "table"]);
    assert.equal(late.files.get("document"), 2);
    assert.equal(late.ran.length, 6);
});

test("generators that never agree stop after some passes with the files that still change", () => {
    const { regenerate: run } = checkout({ count: files => { files.set("table", files.get("table") + 1); } });
    assert.throws(run, /No stable result after \d+ passes\. These files still change: table$/);
});

test("a step that fails stops the run, and the message names it and the way on", () => {
    const { regenerate: run, ran } = checkout({ table: () => false, document: () => true });
    assert.throws(run, /Stopped at `table`\. .*npm run regenerate/);
    assert.deepEqual(ran, ["table"]);
});

test("each pass builds the SDK after the model, which the build checks, and before the steps that read the build", () => {
    const build = STEPS.findIndex(step => step.startsWith("make -s sdk-wrapper-build"));
    assert.deepEqual(STEPS.slice(0, 3).map(step => step.split(" ").at(-1)), ["model:refusals", "model:roles", "model:generate"]);
    const reads = STEPS.findIndex(step => /emulator|twin/.test(step));
    assert.ok(build > 2 && build < reads, "build " + build + ", first reader " + reads);
});

test("a step writes each file that a gate of contract-gates compares with its sources", () => {
    const makefile = readFileSync(new URL("../../Makefile", import.meta.url), "utf8").replace(/\\\n/g, " "), gates = /^contract-gates:(.*)$/m.exec(makefile)[1].split(/\s+/);
    const written = STEPS.filter(step => step.startsWith("make ")).flatMap(step => step.split(" ").slice(2));
    const compared = gates.filter(gate => gate.endsWith("-drift")).map(gate => gate.slice(0, -"-drift".length)).filter(name => new RegExp("^" + name + ":", "m").test(makefile));
    assert.ok(compared.includes("operation-parity") && compared.includes("readme-tables"), compared.join(", "));
    assert.deepEqual(compared.filter(name => !written.includes(name)), []);
});

test("the first pass always builds, so an old build cannot answer that nothing changed", () => {
    const passes = [];
    regenerate({ steps: ["build"], print: () => {}, state: () => new Map([["table", Math.min(passes.length, 1)]]), run: (_step, pass) => passes.push(pass) });
    assert.deepEqual(passes, [1, 2]);
    // The cache of the build is for the passes that follow: it does not know a build that somebody made by hand.
    const caller = { PATH: "/bin", CLOCKIFY_API_KEY: "secret", VERIFY_BUILD_CACHE: "1", VERIFY_CODEGEN_DONE: "1" };
    assert.deepEqual(stepEnvironment(1, caller), { PATH: "/bin" });
    assert.deepEqual(stepEnvironment(2, caller), { PATH: "/bin", VERIFY_BUILD_CACHE: "1" });
});

test("each step calls a script or a target that exists", () => {
    const { scripts } = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")), makefile = readFileSync(new URL("../../Makefile", import.meta.url), "utf8");
    for (const step of STEPS) {
        const [command, , ...rest] = step.split(" ");
        if (command === "npm") assert.ok(scripts[rest.at(-1)], step);
        else if (command === "make") for (const target of rest) assert.match(makefile, new RegExp("^" + target + ":", "m"));
        else assert.ok(readFileSync(new URL("../../" + step.split(" ")[1], import.meta.url)));
    }
});
