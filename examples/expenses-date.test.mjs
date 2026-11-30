import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { main } from "../cli/dist/index.js";

test("the documented expense date passes CLI argument validation", async t => {
    const readme = readFileSync(new URL("./README.md", import.meta.url), "utf8");
    const date = readme.match(/--date "([^"]+)"/)?.[1];
    assert.ok(date, "expected an expense --date example");
    const errors = t.mock.method(console, "error", () => {});
    await main(["node", "clk115", "expenses", "create", "--amount", "1", "--category", "example", "--date", date], {
        loadConfig() { throw new Error("reached configuration"); },
        buildClient() { throw new Error("unexpected client construction"); },
    });
    assert.match(errors.mock.calls.map(call => call.arguments.join(" ")).join("\n"), /reached configuration/);
});
