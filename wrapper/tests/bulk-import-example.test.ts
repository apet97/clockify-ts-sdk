import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";

const originalArgs = process.argv;
const folder = mkdtempSync(join(tmpdir(), "bulk-import-example-"));

afterEach(() => {
    process.argv = originalArgs;
    process.exitCode = undefined;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(join(folder, "rows.ndjson"), { force: true });
});

interface Row { start: string; end: string; description: string }

/** Runs the example once with each file for a caller in this time zone, and gives what it wrote in each run and the entries that it made. */
async function importFiles(timeZone: string, files: readonly (readonly Row[])[]) {
    const local = createClockifyEmulator({ rateLimit: false });
    local.configure({ timeZone });
    const before = local.state.entries.length;
    const file = join(folder, "rows.ndjson");
    vi.stubEnv("CLOCKIFY_API_KEY", "offline");
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", local.workspaceId);
    vi.stubEnv("CLOCKIFY_BASE_URL", "http://localhost/api/v1");
    vi.stubGlobal("fetch", local.fetch);
    process.argv = [...originalArgs.slice(0, 2), file, "--apply"];
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation((line: string) => { console.log(line); });
    const runs: string[][] = [];
    for (const rows of files) {
        writeFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n"));
        vi.resetModules();
        log.mockClear();
        await import("../examples/bulk-import.js");
        runs.push(log.mock.calls.map(([line]) => String(line).replace(/created \w+/, "created")));
    }
    return { runs, made: local.state.entries.length - before };
}

const importTwice = (timeZone: string, rows: readonly Row[]) => importFiles(timeZone, [rows, rows]);

const once = [["row 0: created"], ["row 0: already there"]];

it.each(["Etc/UTC", "Europe/Belgrade", "America/Los_Angeles", "Asia/Tokyo", "Pacific/Kiritimati", "Etc/GMT+12"])(
    "books a row once when it runs twice for a caller in %s",
    async (timeZone) => {
        const row = { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z", description: "Planning" };
        expect(await importTwice(timeZone, [row])).toEqual({ runs: once, made: 1 });
    },
);

it("books a row with parts of a second once, although Clockify cuts them off", async () => {
    const row = { start: "2026-01-05T09:00:00.500Z", end: "2026-01-05T10:00:00.900Z", description: "Planning" };
    expect(await importTwice("Etc/UTC", [row])).toEqual({ runs: once, made: 1 });
});

it("does not book a row again beside its entry when the end was corrected in the file", async () => {
    const row = { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z", description: "Planning" };
    const corrected = { ...row, end: "2026-01-05T09:45:00Z" };
    const other = { ...row, start: "2026-01-05T11:00:00Z", end: "2026-01-05T12:00:00Z" };
    expect(await importFiles("Etc/UTC", [[row], [corrected, other]])).toEqual({
        runs: [
            ["row 0: created"],
            ["row 0: not sent, already there with the end 2026-01-05T10:00:00Z. Correct that entry in Clockify.", "row 1: created"],
        ],
        made: 2,
    });
    expect(process.exitCode).toBe(1);
});
