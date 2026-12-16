import { execFileSync } from "node:child_process";

export function syncIssues(root, syncCommit, skill, files) {
    const pins = [...skill.matchAll(/^Sync commit: `([0-9a-f]{7,40})`$/gm)];
    if (pins.length !== 1 || pins[0][1] !== syncCommit) {
        return [`skill must pin exactly one sync commit matching ${syncCommit}`];
    }
    const git = (...args) => execFileSync("git", args, {
        cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
    try {
        const changed = git("diff", "--name-only", syncCommit, "--", ...files);
        const staged = git("diff", "--cached", "--name-only", syncCommit, "--", ...files);
        const untracked = git("ls-files", "--others", "--exclude-standard", "--", ...files);
        return [...new Set([
            ...changed.split("\n"),
            ...staged.split("\n"),
            ...untracked.split("\n"),
        ].filter(Boolean))].map(file => `review source against ${syncCommit}: ${file}`);
    } catch (error) {
        return [`cannot compare covered source with ${syncCommit}: ${error.message}`];
    }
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
