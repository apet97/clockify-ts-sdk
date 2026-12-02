#!/usr/bin/env node
// Every variable of scripts/contracts/env-contract.json is named in the files that the contract gives as evidence, a variable that
// can send credentials elsewhere has its warnings there, and the CLI knows exactly the rc file keys of the contract.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import ts from "typescript";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const { rcFile, variables, requiredSafetyMarkers } = JSON.parse(read("scripts/contracts/env-contract.json"));
const failures = [];

const isTextList = (value) =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string" && item.trim() !== "") &&
    new Set(value).size === value.length;
if (variables.length === 0) failures.push("variables must not be empty");
if (!isTextList(requiredSafetyMarkers)) failures.push("requiredSafetyMarkers must be a list of different texts");
const names = variables.map(({ name }) => name);
for (const name of names.filter((name, index) => names.indexOf(name) !== index)) failures.push(`${name} is listed twice`);

for (const { name, secret, surfaces, requiredFor, evidence, mustMentionSafety } of variables) {
    if (
        typeof name !== "string" ||
        name.trim() === "" ||
        typeof secret !== "boolean" ||
        ![surfaces, requiredFor, evidence].every(isTextList) ||
        ![undefined, true, false].includes(mustMentionSafety)
    ) {
        failures.push(`${name}: a variable needs a name, secret, and lists of different surfaces, requiredFor and evidence`);
        continue;
    }
    const texts = evidence.map(read);
    for (const [index, file] of evidence.entries()) {
        if (!texts[index].includes(name)) failures.push(`${name}: ${file} does not mention it`);
    }
    const text = texts.join("\n").toLowerCase();
    for (const marker of mustMentionSafety ? requiredSafetyMarkers : []) {
        if (!text.includes(marker.toLowerCase())) failures.push(`${name}: no evidence contains ${JSON.stringify(marker)}`);
    }
}

const source = ts.createSourceFile("config.ts", read("cli/src/config.ts"), ts.ScriptTarget.Latest, true);
const declared = source.statements
    .filter((statement) => ts.isVariableStatement(statement) && statement.declarationList.flags & ts.NodeFlags.Const)
    .flatMap(({ declarationList }) => declarationList.declarations)
    .filter((declaration) => declaration.name.getText() === "KNOWN_RC_FILE_KEYS")
    .map(({ initializer }) =>
        ts.isAsExpression(initializer) && initializer.type.getText() === "const"
            ? initializer.expression.elements.map((element) => (ts.isStringLiteral(element) ? element.text : null))
            : null,
    );
if (!isTextList(rcFile.knownKeys)) failures.push("rcFile.knownKeys must be a list of different keys");
if (declared.length !== 1 || JSON.stringify(declared[0]) !== JSON.stringify(rcFile.knownKeys)) {
    failures.push(`cli/src/config.ts: KNOWN_RC_FILE_KEYS must be the const string tuple ${JSON.stringify(rcFile.knownKeys)}`);
}

if (failures.length > 0) {
    console.error("environment contract check failed");
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
}
console.log(`environment contract passed (${variables.length} variables, ${rcFile.knownKeys.length} rc-file keys)`);
