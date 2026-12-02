import { spawn } from "node:child_process";

import { createTestDelivery } from "@apet97/clockify115-sdk/webhooks";
import { describe, expect, it, vi } from "vitest";

import { CLI_ENTRY, listen, row, servers } from "./entrypoint.helpers.js";

describe("CLI process entrypoint", () => {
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
});
