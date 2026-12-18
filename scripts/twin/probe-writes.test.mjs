import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { rules, exclusions, probeKinds } from "./probe-writes.mjs";

function check(name, text) {
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
    const lines = new Set([...(exclusions[name] ?? []), ...rules.filter(rule => rule.file === name).flatMap(r => r.lines)]);
    function inspect(n) {
        if (ts.isBinaryExpression(n) && ts.isAssignmentOperator(n.operatorToken.kind)) {
            const lhs = n.left.getText(source);
            const alias = ["elevation-templates", "elevation-calendar"].includes(name) && lhs.startsWith("projected[");
            if (alias || /(?:\.|\[["'])(?:response\b|request(?:\.|["']\]\[["'])body\b)/.test(lhs)) {
                const line = source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
                assert.ok(lines.delete(line), "Unregistered probe write " + name + ":" + line);
            }
        }
        ts.forEachChild(n, inspect);
    }
    inspect(source);
    assert.deepEqual([...lines], [], "Stale assignment in " + name);
}

test("probe rewrites are accounted for and a new response assignment breaks the inventory", () => {
    const dir = new URL("../live/", import.meta.url);
    const files = readdirSync(dir).filter(n => n.endsWith(".mjs") && !n.includes("test")).map(n => n.slice(0,-4));
    for (const name of new Set([...Object.keys(exclusions),...rules.map(r=>r.file)])) assert.ok(files.includes(name),name);
    for (const name of files) check(name, readFileSync(new URL(name+".mjs", dir), "utf8"));
    for (const lhs of ["last().response","a.response[0].nested", "last().request.body"]) {
        assert.throws(() => check("scratch", "\n"+lhs+" = {};"), /Unregistered probe write scratch:2/);
    }
});

test("a probe exception requires the right file, operation and request", () => {
    const run = "capabilities/sweep-targets-invoicing";
    const input = {operationId:"filterInvoices",request:{body:{clients:{ids:["test"]},pageSize:50}}};
    assert.deepEqual(probeKinds(run,input),new Set(["request","withhold"]));
    assert.equal(probeKinds("capabilities-spot-check/sweep-targets-invoicing",input).size,0);
    assert.equal(probeKinds(run,{...input,operationId:"getWorkspaceInfo"}).size,0);
    assert.equal(probeKinds(run,{...input,request:{body:{pageSize:50}}}).size,0);
});
