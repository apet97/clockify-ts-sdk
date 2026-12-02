import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { account, CLI_ENTRY, listen, row, runNode, tags, temporaryDirectories } from "./entrypoint.helpers.js";

describe("CLI process entrypoint", () => {
    it.skipIf(process.platform === "win32")("fails, and says so once, when the output file cannot grow", async () => {
        const directory = mkdtempSync(path.join(tmpdir(), "clockify-cli-full-"));
        temporaryDirectories.push(directory);
        const command = [process.execPath, "--import", "tsx", CLI_ENTRY, "--output", "ndjson", "operations", "list", "--all"];
        const script = 'ulimit -f 4; exec "$@" > "$0"';
        const { code, stderr } = await runNode(["-c", script, path.join(directory, "full.ndjson"), ...command], process.env, "/bin/bash");
        expect(code).toBe(1);
        expect(stderr).toMatch(/^fatal: the output could not be written: EFBIG[^\n]*\n$/);
    });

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
