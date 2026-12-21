// The trap registry gate: every trap is backed by the model and enforced beyond documentation.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkTraps, modelClaims, readRegistry } from "./traps.mjs";

const root = new URL("../../", import.meta.url);
const files = { exists: path => existsSync(new URL(path, root)), read: path => readFileSync(new URL(path, root), "utf8") };
const claims = modelClaims();
const registry = () => structuredClone(readRegistry());
const check = traps => checkTraps(traps, claims, files);
const trap = (traps, id) => traps.traps.find(item => item.id === id);

test("the registry holds the six traps, and each passes the gate", () => {
    const traps = registry();
    assert.deepEqual(traps.traps.map(item => item.id), ["caller-zone-window", "required-entry-fields", "put-resets-omitted-field",
        "free-plan-private-project", "write-repeat", "plan-and-role-answers"]);
    const { failures, accepted, lines } = check(traps);
    assert.deepEqual(failures, []);
    assert.deepEqual(accepted, []);
    assert.equal(lines.length, 6);
    // The caller-zone trap is enforced in this repository by the SDK and the twin, and cited in the add-on kit.
    assert.match(lines[0], /^caller-zone-window: .*sdk-runtime 3.*twin 1.*; 2 claims; 2 places in addon-ts-sdk not resolved here$/);
});

test("a trap that only documentation covers fails", () => {
    const traps = registry();
    trap(traps, "free-plan-private-project").enforcement = [{ layer: "docs", where: { path: "docs/api-behavior.md", symbol: "## Updates that replace the record" } }];
    assert.deepEqual(check(traps).failures, ["free-plan-private-project: nothing enforces this trap beyond docs; add an enforcement or a dated accepted reason"]);
    // Generated handler code that uses the helper guides as well; it is not a check.
    trap(traps, "free-plan-private-project").enforcement.push({ layer: "creator-stub", where: { repository: "addon-ts-sdk", path: "create-clockify-addon/src/compile.mjs", symbol: "replacedBy" } });
    assert.equal(check(traps).failures.length, 1);
});

test("a docs-only trap with a dated accepted reason passes, and the gate reports the reason", () => {
    const traps = registry();
    const item = trap(traps, "free-plan-private-project");
    item.enforcement = item.enforcement.filter(({ layer }) => layer === "docs");
    item.accepted = { date: "2026-12-21", reason: "The refusal is owner-stated and not measured." };
    const { failures, accepted } = check(traps);
    assert.deepEqual(failures, []);
    assert.deepEqual(accepted, ["free-plan-private-project: docs only, accepted 2026-12-21: The refusal is owner-stated and not measured."]);
});

test("an accepted reason on a trap that is enforced is stale and fails", () => {
    const traps = registry();
    trap(traps, "write-repeat").accepted = { date: "2026-12-21", reason: "No guard yet." };
    assert.deepEqual(check(traps).failures, ["write-repeat: has an accepted reason and an enforcement beyond docs; remove the reason"]);
});

test("a dead path fails, and so does a symbol the file no longer holds", () => {
    const traps = registry();
    trap(traps, "caller-zone-window").enforcement[0].where.path = "wrapper/date-windows.ts";
    trap(traps, "write-repeat").enforcement[1].where.symbol = "runWriteOnce";
    // A longer or shorter identifier is another symbol: entryListBounds does not make entryList present.
    trap(traps, "caller-zone-window").enforcement[1].where.symbol = "entryStarts";
    assert.deepEqual(check(traps).failures, [
        "caller-zone-window: no file wrapper/date-windows.ts (sdk-runtime entryListBounds)",
        "caller-zone-window: wrapper/dates.ts does not contain entryStarts (sdk-runtime)",
        "write-repeat: wrapper/write-outcome.ts does not contain runWriteOnce (sdk-runtime)",
    ]);
});

test("a place in addon-ts-sdk is not resolved here", () => {
    const traps = registry();
    const place = trap(traps, "caller-zone-window").enforcement.find(({ where }) => where.repository);
    place.where.path = "create-clockify-addon/src/gone.mjs";
    assert.deepEqual(check(traps).failures, []);
});

test("a claim that the model does not hold fails, and so does an unknown claim, missing evidence and a trap with no backing", () => {
    const traps = registry();
    trap(traps, "caller-zone-window").claims[0] = "getWorkspacesWorkspaceIdUserUserIdTimeEntries.filter.begin";
    trap(traps, "required-entry-fields").claims = ["text.required-project"];
    trap(traps, "write-repeat").evidence = ["spec/evidence/recordings/repeats-gone.json"];
    Object.assign(trap(traps, "free-plan-private-project"), { claims: [], evidence: [] });
    assert.equal(claims.get("text.required-project"), "unknown");
    assert.deepEqual(check(traps).failures, [
        "caller-zone-window: the model has no claim getWorkspacesWorkspaceIdUserUserIdTimeEntries.filter.begin",
        "required-entry-fields: claim text.required-project is unknown, so it backs nothing",
        "free-plan-private-project: no claim and no evidence backs this trap",
        "write-repeat: no evidence file spec/evidence/recordings/repeats-gone.json",
    ]);
});

test("the registry must fit its schema, with one entry for each trap id", () => {
    const traps = registry();
    traps.traps[0].enforcement[0].layer = "comment";
    assert.throws(() => check(traps), /Invalid trap registry.*layer/s);
    const twice = registry();
    twice.traps.push(structuredClone(twice.traps[0]));
    assert.deepEqual(check(twice).failures, ["caller-zone-window: listed twice"]);
});

test("the command passes on the registry and exits with 1 on a planted docs-only trap and a planted dead path", () => {
    const script = fileURLToPath(new URL("./traps.mjs", import.meta.url));
    const gate = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });
    const passed = gate();
    assert.equal(passed.status, 0, passed.stderr);
    assert.match(passed.stdout, /6 traps: every cited claim, file and symbol resolves; 6 enforced beyond docs, 0 accepted as docs only/);

    const traps = registry();
    trap(traps, "free-plan-private-project").enforcement = [{ layer: "docs", where: { path: "docs/api-behavior.md", symbol: "## Updates that replace the record" } }];
    trap(traps, "caller-zone-window").enforcement[0].where.path = "wrapper/date-windows.ts";
    const folder = mkdtempSync(join(tmpdir(), "traps-"));
    try {
        const file = join(folder, "traps.json");
        writeFileSync(file, JSON.stringify(traps));
        const failed = gate(file);
        assert.equal(failed.status, 1);
        assert.match(failed.stderr, /free-plan-private-project: nothing enforces this trap beyond docs/);
        assert.match(failed.stderr, /caller-zone-window: no file wrapper\/date-windows\.ts/);
    } finally {
        rmSync(folder, { recursive: true, force: true });
    }
});
