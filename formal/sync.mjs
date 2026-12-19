import { createHash } from "node:crypto";
import ts from "typescript";

// Reviewed source is pinned by content, never by commit: one sha256 per top-level declaration of
// each covered file, over its whitespace-normalised text. An edit inside a declaration, a new
// declaration or a removed one needs review against the model; a declaration that only moves,
// and any edit to an uncovered file, does not. A merge composes: each branch re-pins the
// declarations it changed, and git's union driver (.gitattributes) keeps both sides' lines when
// they touch neighbouring entries. Imports are not pinned: an import only matters through the
// code that uses it, which is pinned.
const digest = (text) => createHash("sha256").update(text.replace(/\s+/g, " ").trim()).digest("hex");

function sqlDeclarations(text) {
    const out = [];
    for (const statement of text.split(/;[ \t]*(?:\r?\n|$)/)) {
        const body = statement.replace(/^\s*--.*$/gm, "").trim();
        if (!body) continue;
        const name = /^CREATE\s+(?:TABLE|INDEX|UNIQUE\s+INDEX|FUNCTION|TRIGGER|VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w.]+)/i.exec(body)?.[1];
        out.push([name ?? "statement@" + digest(body).slice(0, 8), body]);
    }
    return out;
}

function scriptDeclarations(file, text) {
    const kind = /\.(?:mjs|js)$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, kind);
    const out = [];
    for (const node of source.statements) {
        if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) continue;
        const body = node.getText(source);
        let name;
        if (ts.isVariableStatement(node)) name = node.declarationList.declarations.map((d) => d.name.getText(source)).join(",");
        else if (node.name && ts.isIdentifier(node.name)) name = node.name.text;
        out.push([(name ?? ts.SyntaxKind[node.kind] + "@" + digest(body).slice(0, 8)).replace(/\s+/g, ""), body]);
    }
    return out;
}

/** Map each top-level declaration of one covered source to the digest of its text. Overloads share one entry. */
export function declarationDigests(file, text) {
    const parts = new Map();
    for (const [name, body] of file.endsWith(".sql") ? sqlDeclarations(text) : scriptDeclarations(file, text)) {
        parts.set(name, [...(parts.get(name) ?? []), body]);
    }
    return new Map([...parts].map(([name, bodies]) => [name, digest(bodies.join("\n"))]));
}

/** Read a pin file: `<sha256> <file>#<declaration>` per line. A key may hold several reviewed digests after a union merge. */
export function parsePins(text) {
    const pins = new Map();
    for (const line of text.split(/\r?\n/)) {
        const match = /^([0-9a-f]{64}) (\S+)$/.exec(line);
        if (!match) continue;
        pins.set(match[2], new Set([...(pins.get(match[2]) ?? []), match[1]]));
    }
    return pins;
}

export const PIN_HEADER = "# Reviewed covered source for formal/verify.mjs: `<sha256> <file>#<top-level declaration>`.\n" +
    "# Review a changed declaration against its model, then run `node formal/verify.mjs --pin`. Never edit by hand.\n";

/** Pin every declaration of the covered sources as they are now. `read(file)` returns the text or undefined. */
export function formatPins(files, read) {
    const lines = [];
    for (const file of files) {
        const text = read(file);
        if (text === undefined) continue;
        for (const [name, hash] of declarationDigests(file, text)) lines.push(`${hash} ${file}#${name}`);
    }
    return PIN_HEADER + lines.sort((x, y) => x.slice(65).localeCompare(y.slice(65)) || x.localeCompare(y)).join("\n") + "\n";
}

/** Compare the covered sources with their reviewed pins; `models` maps a file to the model files that cover it. */
export function pinIssues(pinText, files, read, models = new Map()) {
    const pins = parsePins(pinText);
    const issues = [];
    const review = (file, what) => `${what} — review it against ${(models.get(file) ?? ["its model"]).join(", ")}, then run node formal/verify.mjs --pin`;
    const covered = new Set(files);
    for (const file of files) {
        const text = read(file);
        if (text === undefined) {
            issues.push(review(file, `covered source ${file} is missing`));
            continue;
        }
        const now = declarationDigests(file, text);
        for (const [name, hash] of now) {
            const key = `${file}#${name}`;
            if (!pins.has(key)) issues.push(review(file, `${key} is new since its review`));
            else if (!pins.get(key).has(hash)) issues.push(review(file, `${key} changed since its review`));
        }
        for (const key of pins.keys()) {
            if (key.startsWith(file + "#") && !now.has(key.slice(file.length + 1))) issues.push(review(file, `${key} was removed since its review`));
        }
    }
    for (const key of pins.keys()) {
        const file = key.slice(0, key.lastIndexOf("#"));
        if (!covered.has(file)) issues.push(`${key} is pinned but ${file} is no longer covered — run node formal/verify.mjs --pin`);
    }
    return issues;
}

export function generatedRequestMatches(generated, emitter) {
    const write = 'await write(outDir, "core/request.ts", requestRuntimeSourceWithTimeoutAndRetry());';
    const start = "function requestRuntimeSourceWithTimeoutAndRetry() {\n    return String.raw`";
    const at = emitter.indexOf(start);
    if (!emitter.includes(write) || at < 0 || emitter.indexOf(start, at + 1) !== -1) return false;
    const body = at + start.length;
    const end = emitter.indexOf("`", body);
    return end > body && emitter.startsWith("`;\n}", end) &&
        !generated.includes("${") && generated === emitter.slice(body, end);
}

export function firstMissingFragment(source, fragments) {
    let from = 0;
    for (const fragment of fragments) {
        const at = source.indexOf(fragment, from);
        if (at === -1) return fragment;
        from = at + fragment.length;
    }
}

export function missingCoverageNames(source, functions, model, operators) {
    const declarations = new Set(Array.from(model.matchAll(/^(\w+)(?:\([^\n)]*\))?\s*==/gm), match => match[1]));
    const definitions = /^[ \t]*(?:export )?(?:async )?(?:function\*?|const|class|CREATE TABLE)\s+(\w+)\b/gm;
    const methods = /^[ \t]+(?:(?:private|public|async|static)\s+)*(\w+)(?:<[^>\n]+>)?\s*\([^;{}]*\)\s*[:{]/gm;
    const symbols = new Set([...source.matchAll(definitions), ...source.matchAll(methods)].map(match => match[1]));
    return [
        ...functions.split(", ").filter(name => !symbols.has(name)).map(name => "source symbol " + name),
        ...operators.split(", ").filter(name => !declarations.has(name)).map(name => "TLA+ operator " + name),
    ];
}
