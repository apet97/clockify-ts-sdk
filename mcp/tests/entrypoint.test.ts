import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

const MCP_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const HTTP_ENTRY = path.resolve(import.meta.dirname, "../src/http-main.ts");

function runNode(args: string[]): Promise<{ code: number | null; stderr: string; stdout: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, args, {
            cwd: path.resolve(import.meta.dirname, "../.."),
            env: {
                ...process.env,
                CLOCKIFY_API_KEY: "",
                CLOCKIFY_WORKSPACE_ID: "",
            },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
            stdout += chunk;
        });
        child.stderr.on("data", (chunk: string) => {
            stderr += chunk;
        });
        child.once("error", reject);
        child.once("close", (code) => resolve({ code, stderr, stdout }));
    });
}

describe("MCP process entrypoint", () => {
    it("has no side effects when a consumer named index.js imports the package root", async () => {
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-mcp-import-"));
        const consumer = path.join(directory, "index.js");
        writeFileSync(path.join(directory, "package.json"), '{"type":"module"}\n');
        writeFileSync(
            consumer,
            [
                `await import(${JSON.stringify(pathToFileURL(MCP_ENTRY).href)});`,
                "await new Promise((resolve) => setTimeout(resolve, 50));",
                "process.stdin.destroy();",
                'process.stdout.write("consumer-ok\\n", () => process.exit(0));',
            ].join("\n"),
        );

        try {
            const { code, stdout, stderr } = await runNode(["--import", "tsx", consumer]);

            expect(code, stderr).toBe(0);
            expect(stdout).toBe("consumer-ok\n");
            expect(stderr).toBe("");
        } finally {
            rmSync(directory, { recursive: true, force: true });
        }
    });

    it("keeps the HTTP service up when the reader of its log ends", async () => {
        const probe = createServer().listen(0, "127.0.0.1");
        await once(probe, "listening");
        const { port } = probe.address() as AddressInfo;
        probe.close();
        const child = spawn(process.execPath, ["--import", "tsx", HTTP_ENTRY], {
            cwd: path.resolve(import.meta.dirname, "../.."),
            env: { PATH: process.env.PATH, CLOCKIFY_MCP_PORT: String(port) },
            stdio: ["ignore", "ignore", "pipe"],
        });
        try {
            let log = "";
            for await (const chunk of child.stderr.setEncoding("utf8").iterator({ destroyOnReturn: false })) {
                log += String(chunk);
                if (log.includes('"phase":"ready"') || log.includes('"phase":"fatal"')) break;
            }
            expect(log).toContain('"phase":"ready"');
            child.stderr.destroy();
            for (let call = 0; call < 5; call++) {
                const answer = await fetch(`http://127.0.0.1:${port}/mcp`, { method: "POST", body: "{}" });
                expect(answer.status).toBe(401);
                await answer.body?.cancel();
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            expect(child.exitCode).toBeNull();
        } finally {
            child.kill("SIGKILL");
        }
    });
});
