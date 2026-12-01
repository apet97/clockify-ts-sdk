#!/usr/bin/env node
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import tseslint from "typescript-eslint";

import { lintConfigProblems, loadLintConfigs } from "./lib/lint-config.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { disableAllowlist } = JSON.parse(readFileSync(path.join(root, "docs/lint-config-contract.json"), "utf8"));
const problems = lintConfigProblems(await loadLintConfigs(root), disableAllowlist, tseslint.configs.strictTypeChecked);

if (problems.length > 0) {
    console.error(`Lint config check failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    process.exit(1);
}
console.log(`Lint config check passed (3 configs, ${disableAllowlist.length} rules off for a stated reason).`);
