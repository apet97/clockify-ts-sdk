import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CONFIGS = { wrapper: "wrapper/eslint.config.js", cli: "cli/eslint.config.mjs", mcp: "mcp/eslint.config.mjs" };

export function loadLintConfigs(root) {
    return Promise.all(
        Object.entries(CONFIGS).map(async ([name, file]) => {
            const { default: blocks } = await import(pathToFileURL(path.join(root, file)).href);
            return { name, blocks, source: readFileSync(path.join(root, file), "utf8") };
        }),
    );
}

const LEVELS = { off: 0, warn: 1, error: 2 };
const levelOf = ([level]) => LEVELS[level] ?? level;
const scopeOf = (files) => (files ? [...files].sort().join(",") : "global");

// One reason covers everything that the tests turn off, so the allowlist names only what hand-written sources lose.
const isTestBlock = ({ files }) => files !== undefined && files.every((glob) => glob.startsWith("tests/"));

function spreads(blocks, preset) {
    const start = blocks.indexOf(preset[0]);
    return start >= 0 && preset.every((block, index) => blocks[start + index] === block);
}

// The comments above every line that sets the rule. The first lines of a config block and other rules that are off
// may stand between them.
export function rationales(source, rule) {
    const lines = source.split("\n");
    return lines.flatMap((line, index) => {
        if (!line.trimStart().startsWith(`"${rule}":`)) return [];
        const comment = [];
        for (let above = index - 1; above >= 0; above -= 1) {
            if (/^\s*\/\//.test(lines[above])) comment.unshift(lines[above]);
            else if (!/^\s*(\{|files: \[.*\],|rules: \{|"\S+": "off",)?$/.test(lines[above])) break;
        }
        return [comment.join("\n")];
    });
}

// Every package spreads strictTypeChecked, sets no rule to "warn", and turns a rule off outside its tests only as the
// allowlist says, under a comment that gives the reason.
export function lintConfigProblems(configs, allowlist, preset) {
    const problems = [];
    const unused = new Set(allowlist.flatMap(({ packages, rule }) => packages.map((name) => `${name}: ${rule}`)));
    for (const { name, blocks, source } of configs) {
        if (!spreads(blocks, preset)) problems.push(`${name}: does not spread tseslint.configs.strictTypeChecked`);
        const own = blocks.filter(({ rules }) => rules).filter((block) => !preset.includes(block));
        const settings = own.flatMap((block) =>
            Object.entries(block.rules).map(([rule, setting]) => ({ block, rule, level: levelOf([setting].flat()) })),
        );
        const isEnforced = ({ block, rule, level }) =>
            rule === "@typescript-eslint/consistent-type-imports" && level === 2 && !isTestBlock(block);
        if (!settings.some(isEnforced)) problems.push(`${name}: consistent-type-imports must be an error`);
        for (const { block, rule, level } of settings) {
            if (level === 1) problems.push(`${name}: ${rule} is a warning, make it an error or turn it off`);
            if (level !== 0 || isTestBlock(block)) continue;
            const scope = scopeOf(block.files);
            const entry = allowlist.find(
                (allowed) => allowed.rule === rule && allowed.packages.includes(name) && scopeOf(allowed.files) === scope,
            );
            if (!entry) problems.push(`${name}: ${rule} (${scope}) is off and not in the allowlist`);
            else if (!rationales(source, rule).some((comment) => comment.includes(entry.rationale))) {
                problems.push(`${name}: no comment above ${rule} mentions "${entry.rationale}"`);
            }
            unused.delete(`${name}: ${rule}`);
        }
    }
    return [...problems, ...[...unused].map((entry) => `${entry} is in the allowlist and not off`)];
}
