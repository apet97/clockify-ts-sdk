import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const folder = fs.mkdtempSync(join(tmpdir(), "twin-model-"));
after(() => fs.rmSync(folder, { recursive: true, force: true }));

// Every file that this process reads and every module that it runs from here on. Node 22 does not read a module with readFileSync.
const opened = new Set();
const open = (file) => opened.add(String(file).startsWith("file:") ? fileURLToPath(new URL(file)) : String(file).split("?")[0]);
const { readFileSync } = fs;
fs.readFileSync = (file, ...rest) => {
    open(file);
    return readFileSync(file, ...rest);
};
syncBuiltinESMExports();
const session = new Session();
session.connect();
session.on("Debugger.scriptParsed", ({ params }) => open(params.url));
session.post("Debugger.enable");
const { loadEmulatorModel } = await import("../emulator-model.mjs");

const kept = pathToFileURL(join(folder, "cache", "model.json"));
const derived = loadEmulatorModel(kept).data;
session.disconnect();
// The settings of Node and tsx (package.json, and the tsconfig.json of the current folder) say how the code is loaded and hold nothing of the model.
const ours = [...opened].filter((file) => file.startsWith(root) && file !== fileURLToPath(import.meta.url)).map((file) => relative(root, file))
    .filter((file) => !/(^|\/)(node_modules\/|package\.json$|tsconfig(\.base)?\.json$)/.test(file));
const stored = () => JSON.parse(readFileSync(kept, "utf8"));
const store = (value) => fs.writeFileSync(kept, JSON.stringify(value));

test("the kept model names each file that it comes from", () => {
    const { files } = stored();
    for (const file of ["testkit/emulator-timing.mjs", "wrapper/internal/capability-data.ts", "scripts/live/elevation-finance.mjs", "spec/evidence/live-probe-ledger.json"]) {
        assert.ok(ours.includes(file), "this test no longer sees that Node reads " + file);
    }
    assert.deepEqual(ours.filter((file) => !Object.hasOwn(files, file)), []);
});

test("an unchanged model is taken as it was kept, and a changed or missing file derives it again", () => {
    const { files, data } = stored();
    assert.deepEqual(data, derived);
    store({ files, data: { ...data, routes: [] } });
    assert.deepEqual(loadEmulatorModel(kept).data.routes, []);
    for (const file of ["testkit/emulator-timing.mjs", "spec/evidence/gone.json"]) {
        store({ files: { ...files, [file]: "0".repeat(64) }, data: { ...data, routes: [] } });
        assert.deepEqual(loadEmulatorModel(kept).data, derived);
        assert.deepEqual(stored(), { files, data });
    }
});

test("a process that started before its code was edited keeps no model", () => {
    const late = pathToFileURL(join(folder, "late.json"));
    // A start in 1970 is before the last edit of every module.
    Object.defineProperty(performance, "timeOrigin", { value: 0, configurable: true });
    try {
        assert.deepEqual(loadEmulatorModel(late).data, derived);
    } finally {
        delete performance.timeOrigin;
    }
    assert.equal(fs.existsSync(late), false);
});
