#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

for (const [packageName, file] of [["cli", "src/failure.ts"], ["mcp", "src/client.ts"], ["wrapper", "money.ts"]]) {
    test(`${packageName} lint finds an import cycle between TypeScript sources`, () => {
        const lint = spawnSync(
            process.execPath,
            [path.join(root, "node_modules/eslint/bin/eslint.js"), "--stdin", "--stdin-filename", file, "--format", "json"],
            // The input replaces the file on disk, so the parser must not reuse a program built from the disk.
            {
                cwd: path.join(root, packageName),
                input: 'import "./index.js";\n',
                encoding: "utf8",
                env: { ...process.env, TSESTREE_SINGLE_RUN: "false" },
            },
        );
        const [{ messages }] = JSON.parse(lint.stdout);
        assert.deepEqual(messages.filter(({ ruleId }) => ruleId === "import-x/no-cycle").map(({ line }) => line), [1]);
    });
}

