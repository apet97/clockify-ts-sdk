import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const LINT_CONFIGS = [
    { package: "wrapper", path: "wrapper/eslint.config.js" },
    { package: "cli", path: "cli/eslint.config.mjs" },
    { package: "mcp", path: "mcp/eslint.config.mjs" },
];

export async function loadFlatConfig(root, relativePath, importImpl = (specifier) => import(specifier)) {
    const absolute = path.join(root, relativePath);
    const mod = await importImpl(pathToFileURL(absolute).href);
    return mod.default;
}

function severityIsOff(value) {
    if (value === "off" || value === 0) return true;
    return Array.isArray(value) && (value[0] === "off" || value[0] === 0);
}

function severityIsWarn(value) {
    if (value === "warn" || value === 1) return true;
    return Array.isArray(value) && (value[0] === "warn" || value[0] === 1);
}

export function isTestScopeBlock(block) {
    return Array.isArray(block.files) && block.files.some((glob) => glob.includes("tests/**"));
}

export function collectRuleStates(configArray, skipBlocks = new Set()) {
    const states = [];
    for (const block of configArray) {
        if (block == null || typeof block !== "object" || block.rules == null) continue;
        if (skipBlocks.has(block)) continue;
        const scopeFiles = Array.isArray(block.files) ? [...block.files].sort() : null;
        const testScope = isTestScopeBlock(block);
        for (const [rule, value] of Object.entries(block.rules)) {
            states.push({ rule, value, scopeFiles, testScope, off: severityIsOff(value), warn: severityIsWarn(value) });
        }
    }
    return states;
}

export function findContiguousRange(configArray, needle) {
    if (!Array.isArray(configArray) || !Array.isArray(needle) || needle.length === 0) return null;
    outer: for (let start = 0; start + needle.length <= configArray.length; start += 1) {
        for (let i = 0; i < needle.length; i += 1) {
            if (configArray[start + i] !== needle[i]) continue outer;
        }
        return new Set(configArray.slice(start, start + needle.length));
    }
    return null;
}

export function containsContiguousReferences(configArray, needle) {
    return findContiguousRange(configArray, needle) !== null;
}

const BLOCK_BOILERPLATE = /^\s*(\{|\}|\},?|files:\s*\[.*\],?|rules:\s*\{)\s*$/;

export function findOffRuleLines(sourceText, ruleName) {
    const lines = sourceText.split("\n");
    const escaped = ruleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(`^\\s*["']${escaped}["']\\s*:`);
    const hits = [];
    for (let i = 0; i < lines.length; i += 1) {
        if (!pattern.test(lines[i])) continue;
        let start = i - 1;
        const commentLines = [];
        while (start >= 0) {
            const line = lines[start];
            if (/^\s*\/\//.test(line)) {
                commentLines.unshift(line);
            } else if (!/^\s*$/.test(line) && !BLOCK_BOILERPLATE.test(line)) {
                break;
            }
            start -= 1;
        }
        hits.push({ line: i + 1, rationaleText: commentLines.join("\n") });
    }
    return hits;
}

export async function readSource(root, relativePath, readImpl = readFile) {
    return readImpl(path.join(root, relativePath), "utf8");
}
