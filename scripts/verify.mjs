import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import { commandsForPhase } from "./lib/verify-plan.mjs";

const phase = process.argv[2];
if (phase !== "fast" && phase !== "full") {
    console.error("usage: node scripts/verify.mjs <fast|full>");
    process.exit(2);
}

function run(command, args, env = {}) {
    const result = spawnSync(command, args, {
        stdio: "inherit",
        env: {
            ...process.env,
            CLOCKIFY_API_KEY: "",
            CLOCKIFY_ADDON_TOKEN: "",
            CLOCKIFY_WORKSPACE_ID: "",
            CLOCKIFY_LIVE_WORKSPACE_CONFIRM: "",
            CLOCKIFY_LIVE_PREFIX: "",
            CLOCKIFY_RUN_LIVE_E2E: "",
            ...env,
        },
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
}

function trackedState() {
    const result = spawnSync("git", ["diff", "--binary", "HEAD"], { encoding: "utf8" });
    if (result.status !== 0) process.exit(result.status ?? 1);
    return createHash("sha256").update(result.stdout).digest("hex");
}

const before = trackedState();

for (const { command, args, env } of commandsForPhase(phase)) run(command, args, env);

if (trackedState() !== before) {
    console.error(`verify ${phase} mutated tracked files`);
    process.exit(1);
}
console.log(`verify ${phase}: OK`);
