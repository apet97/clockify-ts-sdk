import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { rules, exclusions, probeKinds } from "./probe-writes.mjs";

const standardRecorders = new Set(["elevation", "developer-recording"]);

function check(name, text) {
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
    const lines = new Set([...(exclusions[name] ?? []), ...rules.filter(rule => rule.file === name).flatMap(r => r.lines)]);
    let aliases = new Set();
    const field = n => ts.isPropertyAccessExpression(n) ? n.name.text :
        ts.isElementAccessExpression(n) ? n.argumentExpression.text : undefined;
    function stored(n) {
        if (ts.isIdentifier(n)) return aliases.has(n.text);
        if (ts.isConditionalExpression(n)) return stored(n.whenTrue) || stored(n.whenFalse);
        if (ts.isParenthesizedExpression(n)) return stored(n.expression);
        if (!ts.isPropertyAccessExpression(n) && !ts.isElementAccessExpression(n)) return false;
        if (field(n) === "response" || (field(n) === "body" && field(n.expression) === "request")) return true;
        // The two helpers receive an already-projected object as a function argument.
        if (ts.isIdentifier(n.expression) && n.expression.text === "projected" &&
            ["elevation-templates","elevation-calendar"].includes(name)) return true;
        return stored(n.expression);
    }
    function writes(n) {
        if (ts.isBinaryExpression(n) && ts.isAssignmentOperator(n.operatorToken.kind)) {
            return stored(n.left) || field(n.left) === "request";
        }
        if (ts.isDeleteExpression(n)) return stored(n.expression);
        if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) &&
            [ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(n.operator)) return stored(n.operand);
        if (!ts.isCallExpression(n)) return false;
        const method = n.expression;
        if (method.getText(source) === "Object.assign") {
            return n.arguments[0] && (stored(n.arguments[0]) || n.arguments.slice(1).some(arg =>
                ts.isObjectLiteralExpression(arg) && arg.properties.some(p => ["response","request"].includes(p.name?.text))));
        }
        return ["push","pop","sort","reverse","shift","unshift","fill","splice","copyWithin"].includes(field(method))
            && stored(method.expression);
    }
    function inspect(n) {
        const outer = aliases;
        if (ts.isBlock(n) || ts.isFunctionLike(n)) aliases = new Set(outer);
        if ((ts.isVariableDeclaration(n) || ts.isParameter(n)) && ts.isIdentifier(n.name)) {
            if (n.initializer && stored(n.initializer)) aliases.add(n.name.text);
            else aliases.delete(n.name.text);
        }
        if (ts.isVariableDeclaration(n) && ts.isObjectBindingPattern(n.name)) {
            for (const item of n.name.elements) if ((item.propertyName ?? item.name).text === "response") aliases.add(item.name.text);
        }
        if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(n.left) &&
            stored(n.right)) aliases.add(n.left.text);
        if (writes(n) && !(ts.isBinaryExpression(n) && ts.isIdentifier(n.left))) {
            const line = source.getLineAndCharacterOfPosition(n.getStart(source)).line + 1;
            assert.ok(lines.delete(line), "Unregistered probe write " + name + ":" + line);
            if (exclusions[name]?.includes(line) && !standardRecorders.has(name)) {
                const value=n.right?.getText(source);
                assert.ok(["null","[]","empty ? [] : null","ctx.project(rows)","ctx.project(list)",
                    "tried.ok ? null : tried.row.response"].includes(value), "Check exclusion " + name + ":" + line);
            }
        }
        ts.forEachChild(n, inspect);
        aliases = outer;
    }
    inspect(source);
    assert.deepEqual([...lines], [], "Stale assignment in " + name);
}

test("probe rewrites are accounted for and a new response assignment breaks the inventory", () => {
    const dir = new URL("../live/", import.meta.url);
    const files = readdirSync(dir).filter(n => n.endsWith(".mjs") && !n.endsWith(".test.mjs")).map(n => n.slice(0,-4));
    assert.ok(files.includes("elevation-testkit") && files.includes("live-evidence-attestation"));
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

test("a probe may rewrite a body through an alias, a bracket or a method", () => {
    for (const statement of ['r.request["body"] = 5', 'r["request"].body = 3', 'row.request = {}',
        'Object.assign(row, {response})', 'last().response.push(x)', 'const p=r.response; p.x = 2',
        'let p; p=r.response; p.x=1','const {response} = row; response.a=1','r.response.n++',
        'const p=c?r.response:x; p.x=1']) {
        assert.throws(() => check("scratch", statement), /Unregistered probe write scratch:1/);
    }
});

test("no withheld request or missing query selects a special mode", () => {
    for (const request of [undefined,null,{}, {query:null}]) {
        const row={operationId:"getWorkspaceExpenses",request};
        assert.equal(probeKinds("capabilities/sweep-targets-expenses", row).size,0);
    }
});
