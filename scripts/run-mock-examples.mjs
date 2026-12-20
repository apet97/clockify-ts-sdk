#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createMockClockifyServer } from "./mock-clockify-server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrapperDistIndex = path.join(root, "wrapper", "dist", "esm", "index.js");

let wrapperBuild;
function ensureWrapperBuilt() {
    wrapperBuild ??= (async () => {
        if (existsSync(wrapperDistIndex)) return;
        const result = spawnSync("npm", ["run", "build", "-w", "@apet97/clockify115-sdk"], {
            cwd: root,
            encoding: "utf8",
            stdio: "inherit",
        });
        if (result.status !== 0) throw new Error("npm run build -w @apet97/clockify115-sdk failed");
    })();
    return wrapperBuild;
}

const CHILD_TIMEOUT_MS = 20_000;

// Every example must exit 0; expectExitCode overrides that.
export const ALLOWLIST = [
    {
        id: "handle-rate-limit",
        file: "wrapper/examples/handle-rate-limit.ts",
        expectedStdoutIncludes: ["Client constructed with retry-on-429 policy."],
    },
    {
        id: "quickstart",
        file: "wrapper/examples/quickstart.ts",
        expectedStdoutIncludes: [
            "Quickstart: local diagnostics computed",
            "Quickstart: health check passed.",
        ],
    },
    {
        id: "first-health-check",
        file: "wrapper/examples/first-health-check.ts",
        expectedStdoutIncludes: ["can reach workspace", "project(s) visible", "health latency"],
    },
    {
        id: "list-all-projects",
        file: "wrapper/examples/list-all-projects.ts",
        expectedStdoutIncludes: ["Total: 1 projects."],
    },
    {
        id: "invoice-client",
        file: "wrapper/examples/invoice-client.ts",
        expectedStdoutIncludes: ["taxPercent: 20", "discountPercent: 10"],
    },
    {
        id: "webhook-express",
        file: "wrapper/examples/webhook-express.ts",
        expectedStdoutIncludes: ["new entry: 65f7c3a4b8e8a31234567891", "signed: 200", "unsigned: 401"],
    },
    {
        id: "operation-catalog",
        file: "wrapper/examples/operation-catalog.ts",
        expectedStdoutIncludes: ["projects.list [read] GET", "body.name is missing", "callOperation: 1 project(s)"],
    },
    {
        id: "safe-update",
        file: "wrapper/examples/safe-update.ts",
        expectedStdoutIncludes: ["changed note on Website"],
    },
    {
        id: "bulk-import",
        file: "wrapper/examples/bulk-import.ts",
        args: ["wrapper/examples/bulk-import.ndjson", "--apply"],
        expectedStdoutIncludes: ["row 0: created", "row 1: created", "row 2: already there"],
    },
    {
        id: "nightly-export",
        file: "wrapper/examples/nightly-export.ts",
        expectedStderrIncludes: ["entries of "],
    },
];

function runOne(entry, env) {
    const filePath = path.join(root, entry.file);
    return new Promise((resolve) => {
        const child = spawn(process.execPath, ["--import", "tsx", filePath, ...(entry.args ?? [])], {
            cwd: root,
            env: { ...process.env, ...env },
        });
        let stdout = "";
        let stderr = "";
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
        }, CHILD_TIMEOUT_MS);
        child.stdout.on("data", (chunk) => {
            stdout += chunk;
        });
        child.stderr.on("data", (chunk) => {
            stderr += chunk;
        });
        child.on("close", (status) => {
            clearTimeout(timer);
            const failures = [];
            if (timedOut) {
                failures.push(`timed out after ${CHILD_TIMEOUT_MS}ms and was killed`);
            } else if (status !== (entry.expectExitCode ?? 0)) {
                failures.push(`exit code ${status} !== expected ${entry.expectExitCode ?? 0}`);
            }
            for (const [name, text, needles] of [
                ["stdout", stdout, entry.expectedStdoutIncludes ?? []],
                ["stderr", stderr, entry.expectedStderrIncludes ?? []],
            ]) {
                for (const needle of needles) {
                    if (!text.includes(needle)) failures.push(`${name} does not include ${JSON.stringify(needle)}`);
                }
            }
            resolve({ id: entry.id, ok: failures.length === 0, failures, stdout, stderr });
        });
    });
}

export async function runMockExamples() {
    await ensureWrapperBuilt();
    const mock = createMockClockifyServer();
    const baseUrl = await mock.listen();
    try {
        const env = {
            CLOCKIFY_API_KEY: "mock-safe-demo-key",
            CLOCKIFY_BASE_URL: baseUrl,
            CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
            CLOCKIFY_PROJECT_ID: mock.state.projects[0].id,
        };
        const results = await Promise.all(ALLOWLIST.map((entry) => runOne(entry, env)));
        return { ok: results.every((r) => r.ok), results };
    } finally {
        await mock.close();
    }
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const { ok, results } = await runMockExamples();
    for (const r of results) {
        if (r.ok) {
            console.log(`ok: ${r.id}`);
        } else {
            console.error(`FAIL: ${r.id}`);
            for (const f of r.failures) console.error(`  - ${f}`);
            if (r.stderr) console.error(`  stderr: ${r.stderr.trim()}`);
        }
    }
    console.log(`${results.filter((r) => r.ok).length}/${results.length} mock-safe examples passed.`);
    process.exit(ok ? 0 : 1);
}
