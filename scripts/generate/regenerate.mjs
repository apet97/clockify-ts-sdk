#!/usr/bin/env node
// Writes every committed file that follows from the recordings and the behaviour model again, until a pass changes nothing.
//   npm run regenerate
// Run it after `npm run evidence:register` and after an edit of spec/model/. It writes the model, then builds the SDK, because the
// twin reads the built SDK: with an old build, the generators would find that nothing changes. It asks Clockify nothing and commits
// nothing. A generator that needs a decision stops the run and says which: a reason for a new difference, for example, or
// `--accept` for the counts of a new recording.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDirectInvocation } from "../lib/script-files.mjs";

const root = new URL("../../", import.meta.url);
const PASSES = 4;

/**
 * In this order, because each step reads what the steps before it wrote. The build refuses a model that names an older registry of
 * recordings, so the model comes first; the steps before the build read no build. The list of operations comes before their parity,
 * which stops at an operation that is not in the list. The last step counts the documents.
 */
export const STEPS = [
    "npm run --silent model:refusals",
    "npm run --silent model:roles",
    "npm run --silent model:generate",
    "node scripts/spec/spec-corrections.mjs --write",
    "node scripts/generate-capabilities.mjs",
    "node scripts/generate-testkit-fixtures.mjs",
    "make -s sdk-wrapper-build openapi-operations operation-parity mcp-tool-schemas helper-operations readme-tables error-docs troubleshooting",
    "node scripts/emulator-agreement.mjs --write",
    "node scripts/twin/coverage.mjs --write",
    "node scripts/twin/live-agreement.mjs --write",
    "make -s llms",
];

/** The files in which two states of the checkout differ. A state maps each changed or new file to the hash of its content. */
const changed = (before, after) => [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file)).sort();

/** Runs all steps again and again until a pass changes no file. Returns the files that differ from the start. */
export function regenerate({ steps = STEPS, run = runStep, state = checkoutState, print = console.log } = {}) {
    const start = state();
    for (let pass = 1, before = start; pass <= PASSES; pass++) {
        for (const step of steps) {
            print("pass " + pass + ": " + step);
            if (!run(step, pass)) throw new Error("Stopped at `" + step + "`. Do what it says, then run `npm run regenerate` again.");
        }
        const after = state(), files = changed(before, after);
        if (!files.length) return changed(start, after);
        print("pass " + pass + " changed " + files.length + " files");
        if (pass === PASSES) throw new Error("No stable result after " + PASSES + " passes. These files still change: " + files.join(", "));
        before = after;
    }
}

/**
 * No key and no workspace of the caller reaches a generator. The first pass always builds, whoever made the build that is there. A
 * later pass builds again only when a pass before it changed what the build reads (scripts/cached-build.mjs).
 */
export const stepEnvironment = (pass, env = process.env) => ({
    ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith("CLOCKIFY_") && !name.startsWith("VERIFY_"))),
    ...(pass > 1 && { VERIFY_BUILD_CACHE: "1" }),
});

function runStep(step, pass) {
    const [command, ...args] = step.split(" ");
    return spawnSync(command, args, { cwd: fileURLToPath(root), env: stepEnvironment(pass), stdio: "inherit" }).status === 0;
}

function checkoutState() {
    const git = spawnSync("git", ["ls-files", "-z", "--modified", "--others", "--exclude-standard"], { cwd: fileURLToPath(root), encoding: "utf8", maxBuffer: 1 << 28 });
    if (git.status !== 0) throw new Error("git ls-files: " + git.stderr);
    return new Map([...new Set(git.stdout.split("\0").filter(Boolean))].map(file => [file,
        existsSync(new URL(file, root)) ? createHash("sha256").update(readFileSync(new URL(file, root))).digest("hex") : "deleted"]));
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    try {
        const files = regenerate();
        console.log(files.length ? files.length + " files written:\n  " + files.join("\n  ") : "No change: every file that these steps write fits its sources.");
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
