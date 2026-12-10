import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("invoice replay rejects a wire amount that is not quantity × unitPrice / 100", async t => {
    const read = fs.readFileSync.bind(fs);
    t.mock.method(fs, "readFileSync", (file, ...args) => {
        const data = read(file, ...args);
        if (!String(file).endsWith("/invoice-item.unitprice.json")) return data;
        const fixture = JSON.parse(data);
        fixture.wire.quantity = 1;
        fixture.wire.amount = fixture.wire.unitPrice;
        return JSON.stringify(fixture);
    });
    const error = t.mock.method(console, "error", () => {});
    t.mock.method(process, "exit", status => { throw new Error("checker exit " + status); });
    await assert.rejects(import("./check-replay-fixtures.mjs"), /checker exit 1/);
    assert.match(error.mock.calls.map(call => call.arguments[0]).join("\n"), /invoice-item.*wire amount/);
});
