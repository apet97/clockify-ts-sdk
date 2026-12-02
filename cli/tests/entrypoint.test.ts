import { spawn } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { createTestDelivery } from "@apet97/clockify115-sdk/webhooks";
import { afterEach, describe, expect, it, vi } from "vitest";

const CLI_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const temporaryDirectories: string[] = [];
const servers: Server[] = [];

function runNode(
    args: string[],
    env: NodeJS.ProcessEnv,
    command = process.execPath,
): Promise<{ code: number | null; stderr: string; stdout: string }> {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            cwd: path.resolve(import.meta.dirname, "../.."),
            env,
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

afterEach(async () => {
    await Promise.all(
        servers.splice(0).map(
            (server) =>
                new Promise<void>((resolve, reject) => {
                    server.close((error) => (error ? reject(error) : resolve()));
                }),
        ),
    );
    for (const directory of temporaryDirectories.splice(0)) {
        rmSync(directory, { recursive: true, force: true });
    }
});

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

    it.skipIf(process.platform === "win32")("fails, and says so once, when the output file cannot grow", async () => {
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-cli-full-"));
        temporaryDirectories.push(directory);
        const command = [process.execPath, "--import", "tsx", CLI_ENTRY, "--output", "ndjson", "operations", "list", "--all"];
        const script = 'ulimit -f 4; exec "$@" > "$0"';
        const { code, stderr } = await runNode(["-c", script, path.join(directory, "full.ndjson"), ...command], process.env, "/bin/bash");
        expect(code).toBe(1);
        expect(stderr).toMatch(/^fatal: the output could not be written: EFBIG[^\n]*\n$/);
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

    const listen = async (answer: RequestListener): Promise<number> => {
        const server = createServer(answer);
        servers.push(server);
        return await new Promise((resolve) => {
            server.listen(0, "127.0.0.1", () => {
                resolve((server.address() as AddressInfo).port);
            });
        });
    };
    const tags = (name: string): RequestListener => (_request, response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ id: "t", name }));
    };
    const account = (port: number) => ({
        ...process.env,
        CLOCKIFY_API_KEY: "test-key",
        CLOCKIFY_WORKSPACE_ID: "w",
        CLOCKIFY_BASE_URL: `http://127.0.0.1:${port}/api/v1`,
    });
    const row = '{"operation":"tags.create","body":{"name":"focus"}}\n';

    it.skipIf(process.platform === "win32").each(["json", "ndjson"])("fails when the output file takes only a part of its one line: %s", async (mode) => {
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-cli-full-"));
        temporaryDirectories.push(directory);
        const command = [process.execPath, "--import", "tsx", CLI_ENTRY, "--output", mode, "--compact", "operations", "show", "invoices.update"];
        const script = 'ulimit -f 1; exec "$@" > "$0"';
        const { code, stderr } = await runNode(["-c", script, path.join(directory, "full"), ...command], process.env, "/bin/bash");
        expect(stderr).toMatch(/^fatal: the output could not be written: EFBIG[^\n]*\n$/);
        expect(code).toBe(1);
    });

    it.skipIf(process.platform === "win32")("names the last row of a batch, whose line fits the output file only in part", async () => {
        const port = await listen(tags("x".repeat(10_000)));
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-cli-full-"));
        temporaryDirectories.push(directory);
        const rows = path.join(directory, "rows.ndjson");
        writeFileSync(rows, row);
        const command = [process.execPath, "--import", "tsx", CLI_ENTRY, "batch", `@${rows}`];
        const { code, stderr } = await runNode(["-c", 'ulimit -f 4; exec "$@" > "$0"', path.join(directory, "full"), ...command], account(port), "/bin/bash");
        expect(code).toBe(1);
        expect(stderr).toContain('{"index":0,"operation":"tags.create","outcome":"ok"');
    });

    it.skipIf(process.platform === "win32")("ends a batch on the second interrupt although nobody reads its output, and names every row", async () => {
        let requests = 0;
        const answer = tags("x".repeat(300_000));
        const port = await listen((request, response) => {
            requests += 1;
            answer(request, response);
        });
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-cli-unread-"));
        temporaryDirectories.push(directory);
        const rows = path.join(directory, "rows.ndjson");
        writeFileSync(rows, row.repeat(30));
        const child = spawn(process.execPath, ["--import", "tsx", CLI_ENTRY, "batch", `@${rows}`], { env: account(port) });
        try {
            let stderr = "";
            child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
            const ended = new Promise((resolve) => child.once("exit", resolve));
            let seen = -1;
            await vi.waitFor(
                () => {
                    const before = seen;
                    seen = requests;
                    expect(requests > 0 && requests === before).toBe(true);
                },
                { timeout: 20_000, interval: 500 },
            );
            expect(requests).toBeLessThan(30);
            child.kill("SIGINT");
            await vi.waitFor(() => {
                expect(stderr).toContain("Interrupt again");
            }, 5000);
            child.stderr.pause();
            child.kill("SIGINT");
            await new Promise((resolve) => setTimeout(resolve, 1500));
            child.stderr.resume();
            expect(await ended).toBe(130);
            const reported = stderr.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { index: number; outcome: string });
            expect(reported.map(({ index }) => index)).toEqual(Array.from({ length: 30 }, (_, index) => index));
            expect(reported.filter(({ outcome }) => outcome === "ok")).toHaveLength(requests);
        } finally {
            child.kill("SIGKILL");
            child.stdout.destroy();
        }
    }, 40_000);

    it("reads a batch from a pipe that is slow and holds less than the batch", async () => {
        const child = spawn(process.execPath, ["--import", "tsx", CLI_ENTRY, "--fields", "index", "batch", "--dry-run", "--max-requests", "5000"], {
            env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "w" },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
        child.stdin.on("error", () => undefined);
        const ended = new Promise((resolve) => child.once("close", resolve));
        await new Promise((resolve) => setTimeout(resolve, 1500));
        for (let part = 0; part < 3; part += 1) {
            child.stdin.write(row.repeat(1000));
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        child.stdin.end();
        expect(await ended).toBe(0);
        expect(stderr).toBe("");
        expect(stdout.split("\n").filter(Boolean).at(-1)).toBe('{"index":2999}');
    });

    it("goes on when nobody reads what it says on stderr", async () => {
        const port = await listen(() => undefined);
        await new Promise((resolve) => servers.pop()!.close(resolve));
        const child = spawn(process.execPath, ["--import", "tsx", CLI_ENTRY, "webhooks", "listen", "--secret-stdin", "--port", String(port), "--max", "1"], {
            env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "" },
        });
        try {
            let stdout = "";
            child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
            child.stderr.destroy();
            const ended = new Promise((resolve) => child.once("exit", resolve));
            child.stdin.end("made-up-secret");
            const { headers, body } = createTestDelivery({ event: "NEW_TAG", payload: { id: "t" }, token: "made-up-secret" });
            const deliver = async () => (await fetch(`http://127.0.0.1:${port}`, { method: "POST", headers, body })).status;
            expect(await vi.waitFor(deliver, { timeout: 15_000, interval: 100 })).toBe(200);
            expect(await ended).toBe(0);
            expect(stdout).toContain('"event":"NEW_TAG"');
        } finally {
            child.kill("SIGKILL");
        }
    }, 30_000);

    it.skipIf(process.platform === "win32")("names every row of a batch whose output file cannot grow", async () => {
        const port = await listen(tags("x".repeat(400)));
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-cli-full-"));
        temporaryDirectories.push(directory);
        const rows = path.join(directory, "rows.ndjson");
        writeFileSync(rows, row.repeat(40));
        const command = [process.execPath, "--import", "tsx", CLI_ENTRY, "batch", `@${rows}`, "--concurrency", "8"];
        const { code, stderr } = await runNode(
            ["-c", 'ulimit -f 4; exec "$@" > "$0"', path.join(directory, "full.ndjson"), ...command],
            account(port),
            "/bin/bash",
        );
        expect(code).toBe(1);
        const lines = stderr.split("\n");
        expect(lines.filter((line) => line.startsWith("fatal:"))).toHaveLength(1);
        const reported = lines.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { index: number });
        expect(reported.map(({ index }) => index).sort((a, b) => a - b)).toEqual(Array.from({ length: 40 }, (_, index) => index));
    });
});
