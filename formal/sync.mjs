import { execFileSync } from "node:child_process";

import { GENERATED_BANNER } from "../scripts/sdk-codegen/constants.mjs";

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

// The ignored request runtime is emitted as a single String.raw literal.
export function generatedRequestMatches(generated, emitter) {
    const body = generated.slice(GENERATED_BANNER.length);
    return generated.startsWith(GENERATED_BANNER) &&
        emitter.includes("return `${GENERATED_BANNER}${String.raw`" + body + "`}`;");
}
