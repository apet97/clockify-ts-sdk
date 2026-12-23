import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { evidenceFiles } from "./recordings.mjs";
import { LEDGER, PINS, registered } from "./register.mjs";

const root = new URL("../../", import.meta.url);
const read = file => readFileSync(new URL(file, root));
const json = file => JSON.parse(read(file));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const folder = "spec/evidence/recordings/";
const committed = { ledger: json(LEDGER), pins: json(PINS), files: evidenceFiles(), read };
const texts = result => Object.fromEntries(result.texts.map(([file, text]) => [file, JSON.parse(text)]));
const entryOf = (ledger, file) => ledger.additional.find(({ cassette }) => cassette === file);

test("the committed ledger and pins are what the registrar writes, so nobody counts files or rows by hand", () => {
    const { texts: [[, ledger], [, pins]], ...changes } = registered(committed);
    assert.deepEqual(changes, { added: [], renewed: [], gone: [] });
    assert.equal(ledger, read(LEDGER).toString());
    assert.equal(pins, read(PINS).toString());
});

test("a recording without an entry gets the entry and the pin that the ledger has for it today", () => {
    // One file of each recorder that is in use, and the two files of a token.
    const names = ["live-settings-billable", "probe-entry-list", "lag-core", "omissions-holiday-owner", "repeats-core", "reads-paging", "reads-role-member-paging", "effects-w-e1", "addon-scopes", "addon-token",
        "addon-installation-token"].map(name => folder + name + ".json").concat("spec/evidence/samples/write-refusals-repeat-people.json");
    const without = { ...committed.ledger, additional: committed.ledger.additional.filter(({ cassette }) => !names.includes(cassette)) };
    const pins = Object.fromEntries(Object.entries(committed.pins).filter(([file]) => !names.includes(file)));
    assert.equal(without.additional.length, committed.ledger.additional.length - names.length);
    const result = registered({ ...committed, ledger: without, pins }), { [LEDGER]: ledger, [PINS]: pinned } = texts(result);
    assert.equal(result.added.length, names.length);
    for (const file of names) assert.deepEqual(entryOf(ledger, file), entryOf(committed.ledger, file));
    assert.deepEqual({ ...pinned, [LEDGER]: "" }, { ...committed.pins, [LEDGER]: "" });
    assert.equal(pinned[LEDGER], sha(result.texts[0][1]));
});

test("a recording that was made again keeps its place, feature and pool, and one that is gone leaves both files", () => {
    const again = folder + "reads-nulls.json", gone = folder + "live-tag-null.json", kept = entryOf(committed.ledger, again);
    const data = json(again), bytes = Buffer.from(JSON.stringify({ ...data, rows: data.rows.slice(1) }));
    const result = registered({ ...committed, files: [...committed.files].filter(file => file !== gone), read: file => file === gone ? undefined : file === again ? bytes : read(file) });
    const { [LEDGER]: ledger, [PINS]: pins } = texts(result);
    assert.deepEqual(entryOf(ledger, again), { ...kept, sha256: sha(bytes), calls: kept.calls - 1 });
    assert.equal(ledger.additional.findIndex(({ cassette }) => cassette === again), committed.ledger.additional.indexOf(kept));
    assert.equal(pins[again], sha(bytes));
    assert.equal(entryOf(ledger, gone), undefined);
    assert.equal(Object.hasOwn(pins, gone), false);
    assert.deepEqual([result.added.length, result.renewed.length, result.gone.length], [0, 1, 1]);
});

test("a file that the registrar cannot judge stops it, and the message says what to do", () => {
    const add = (file, content) => () => registered({ ...committed, files: [...committed.files, file], read: name => name === file ? Buffer.from(content) : read(name) });
    const { rows: [row], ...context } = json(folder + "live-tag-null.json");
    const unknown = JSON.stringify({ ...context, rows: [{ ...row, path: "/no-such-route", request: { path: "/no-such-route" } }] });
    assert.throws(add(folder + "new.json", unknown), /recordings\/new\.json: Invalid recorded route\..*nothing is registered/);
    assert.throws(add(folder + "new.json", "{"), /recordings\/new\.json: .*nothing is registered/);
    assert.throws(add("spec/evidence/cassettes/elevation/new.json", "{}"), /elevation\/new\.json .*elevation-evidence\.mjs --register <pool>/);
    assert.throws(add("spec/evidence/fixtures/new.json", "{}"), /fixtures\/new\.json .*by hand/);
});
