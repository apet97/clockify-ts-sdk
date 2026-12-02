import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import { CLI_ENTRY, runNode, servers, temporaryDirectories } from "./entrypoint.helpers.js";

describe("CLI process entrypoint", () => {
    it("has no side effects when a consumer named index.js imports the package root", async () => {
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-cli-import-"));
        temporaryDirectories.push(directory);
        const consumer = path.join(directory, "index.js");
        writeFileSync(path.join(directory, "package.json"), '{"type":"module"}\n');
        writeFileSync(
            consumer,
            [
                `await import(${JSON.stringify(pathToFileURL(CLI_ENTRY).href)});`,
                "await new Promise((resolve) => setTimeout(resolve, 50));",
                'process.stdout.write("consumer-ok\\n");',
            ].join("\n"),
        );

        const { code, stdout, stderr } = await runNode(["--import", "tsx", consumer], {
            ...process.env,
            CLOCKIFY_API_KEY: "",
            CLOCKIFY_WORKSPACE_ID: "",
        });

        expect(code, stderr).toBe(0);
        expect(stdout).toBe("consumer-ok\n");
        expect(stderr).toBe("");
    });

    it("lets a large JSON response drain completely before the process exits", async () => {
        const rows = Array.from({ length: 20_000 }, (_, index) => ({
            id: index,
            value: "x".repeat(128),
        }));
        const server = createServer((_request, response) => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(rows));
        });
        servers.push(server);
        const port = await new Promise<number>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (address === null || typeof address === "string") {
                    reject(new Error("Mock server did not bind a TCP port."));
                    return;
                }
                resolve(address.port);
            });
        });

        const { code, stdout, stderr } = await runNode(
            [
                "--import",
                "tsx",
                CLI_ENTRY,
                "--json",
                "--compact",
                "--base-url",
                `http://127.0.0.1:${port}/api/v1`,
                "api",
                "GET",
                "/large",
            ],
            {
                ...process.env,
                CLOCKIFY_API_KEY: "test-key",
                CLOCKIFY_WORKSPACE_ID: "test-workspace",
            },
        );

        expect(code).toBe(0);
        expect(stdout.length).toBeGreaterThan(2 * 1024 * 1024);
        const parsed = JSON.parse(stdout) as Array<{ id: number; value: string }>;
        expect(parsed).toHaveLength(rows.length);
        expect(parsed.at(-1)).toEqual(rows.at(-1));
        expect(stderr).toBe("");
    });

    it("exits cleanly when the reader closes the pipe early (clk115 … | head -1)", async () => {
        const rows = Array.from({ length: 20_000 }, (_, index) => ({
            id: index,
            value: "x".repeat(128),
        }));
        const server = createServer((_request, response) => {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify(rows));
        });
        servers.push(server);
        const port = await new Promise<number>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
                const address = server.address();
                if (address === null || typeof address === "string") {
                    reject(new Error("Mock server did not bind a TCP port."));
                    return;
                }
                resolve(address.port);
            });
        });

        const child = spawn(
            process.execPath,
            [
                "--import",
                "tsx",
                CLI_ENTRY,
                "--output",
                "ndjson",
                "--base-url",
                `http://127.0.0.1:${port}/api/v1`,
                "api",
                "GET",
                "/large",
            ],
            {
                cwd: path.resolve(import.meta.dirname, "../.."),
                env: { ...process.env, CLOCKIFY_API_KEY: "test-key", CLOCKIFY_WORKSPACE_ID: "" },
            },
        );
        let stderr = "";
        let firstChunk = "";
        child.stderr.setEncoding("utf8");
        child.stderr.on("data", (chunk: string) => {
            stderr += chunk;
        });
        child.stdout.setEncoding("utf8");
        child.stdout.once("data", (chunk: string) => {
            firstChunk = chunk;
            child.stdout.destroy();
        });
        const code = await new Promise<number | null>((resolve, reject) => {
            child.once("error", reject);
            child.once("close", resolve);
        });

        expect(firstChunk.startsWith('{"id":0,')).toBe(true);
        expect(stderr).toBe("");
        expect(code).toBe(0);
    });

    it("fails when the output breaks while the command still runs, although the command succeeds", async () => {
        const server = createServer((_request, response) => {
            setTimeout(() => {
                response.writeHead(200, { "content-type": "application/json" });
                response.end("[]");
            }, 200);
        });
        servers.push(server);
        const port = await new Promise<number>((resolve) => {
            server.listen(0, "127.0.0.1", () => {
                resolve((server.address() as AddressInfo).port);
            });
        });
        const breakOutput = `globalThis.fetch = ((fetch) => (...args) => {
            setTimeout(() => process.stdout.emit("error", new Error("broken")), 0);
            return fetch(...args);
        })(globalThis.fetch);`;
        const { code, stderr } = await runNode(
            ["--import", "tsx", "--import", `data:text/javascript,${encodeURIComponent(breakOutput)}`, CLI_ENTRY, "api", "GET", "/workspaces"],
            { ...process.env, CLOCKIFY_API_KEY: "test-key", CLOCKIFY_WORKSPACE_ID: "", CLOCKIFY_BASE_URL: `http://127.0.0.1:${port}/api/v1` },
        );
        expect(stderr).toBe("fatal: the output could not be written: broken\n");
        expect(code).toBe(1);
    });
});
