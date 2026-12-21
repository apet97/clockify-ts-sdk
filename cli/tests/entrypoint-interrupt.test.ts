import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { account, CLI_ENTRY, listen, row, tags, temporaryDirectories } from "./entrypoint.helpers.js";

describe("CLI process entrypoint", () => {
    it.skipIf(process.platform === "win32")("ends a batch on the second interrupt although nobody reads its output, and names every row", async () => {
        let requests = 0;
        const answer = tags("x".repeat(300_000));
        const port = await listen((request, response) => {
            // The write guard reads the workspace and the user before the first write. Only the writes are rows.
            if (request.method === "POST") requests += 1;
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
});
