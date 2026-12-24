import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const script = fileURLToPath(new URL("../examples/export-json.sh", import.meta.url));
const repo = fileURLToPath(new URL("../..", import.meta.url));
const entry = new URL("../src/index.ts", import.meta.url).href;
const config = new URL("../src/config.ts", import.meta.url).href;

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "export-json-"));
});
afterEach(() => {
    rmSync(dir, { recursive: true });
});

function exportProjects(total: number, failure: "none" | "repeats" | "http" = "none", env: Record<string, string> = {}) {
    writeFileSync(path.join(dir, "cli.mjs"), `
        import { main } from ${JSON.stringify(entry)};
        import { loadConfig } from ${JSON.stringify(config)};
        const total = ${total};
        const list = async () => [];
        process.exitCode = await main(["node", "clk115", ...process.argv.slice(2)], {
            loadConfig,
            buildClient: () => ({
                projects: { list }, clients: { list }, tags: { list },
                fetch: async (_url, _init, { queryParams }) => {
                    const size = Number(queryParams["page-size"]);
                    const page = Number(queryParams.page);
                    if (${failure === "http"} && page === 2) return Response.json({ message: "refused" }, { status: 403 });
                    const from = ${failure === "repeats"} ? 0 : (page - 1) * size;
                    const rows = Array.from({ length: Math.min(size, total - from) }, (_, i) => ({ id: String(from + i) }));
                    return Response.json(rows, { headers: { "Last-Page": String(page * size >= total) } });
                },
            }),
        });
    `);
    writeFileSync(path.join(dir, "clk115"), `#!/bin/sh\nexec "${process.execPath}" --import tsx "${dir}/cli.mjs" "$@"\n`);
    chmodSync(path.join(dir, "clk115"), 0o755);
    const run = spawnSync("bash", [script, dir], {
        encoding: "utf8",
        cwd: repo,
        env: { PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`, CLOCKIFY_API_KEY: "", CLOCKIFY_WORKSPACE_ID: "example", CLOCKIFY_HOME: dir, ...env },
    });
    const file = path.join(dir, "projects.ndjson");
    const lines = (name: string) => readFileSync(name, "utf8").trimEnd().split("\n").length;
    return {
        status: run.status,
        stderr: run.stderr,
        json: ["projects", "clients", "tags"].map((name) => {
            const target = path.join(dir, `${name}.json`);
            return existsSync(target) ? (JSON.parse(readFileSync(target, "utf8")) as unknown[]).length : undefined;
        }),
        exported: existsSync(file) ? lines(file) : undefined,
        partial: existsSync(`${file}.partial`) ? lines(`${file}.partial`) : undefined,
    };
}

describe.skipIf(process.platform === "win32")("examples/export-json.sh", () => {
    it("exports every row past the CLI's default 1,000", () => {
        expect(exportProjects(1001)).toEqual({ status: 0, stderr: "", exported: 1001, partial: undefined, json: [1001, 1001, 1001] });
    });

    it("fails, and publishes no file, when the page limit stops the walk", () => {
        const result = exportProjects(100_001);
        expect(result).toMatchObject({ status: 1, exported: undefined, partial: 100_000 });
        expect(result.stderr).toMatch(/results are incomplete/);
    });

    it("recognizes the stop when color is forced", () => {
        const result = exportProjects(100_001, "none", { FORCE_COLOR: "1" });
        expect(result).toMatchObject({ status: 1, exported: undefined, partial: 100_000 });
    });

    it("does not call a complete export incomplete over an unrelated rc-file warning", () => {
        writeFileSync(path.join(dir, "clockifyrc.json"), JSON.stringify({ regoin: "global" }));
        const result = exportProjects(1001);
        expect(result.stderr).toMatch(/^WARN clk115: ignoring unknown rc-file key "regoin"/);
        expect(result).toMatchObject({ status: 0, exported: 1001, partial: undefined });
    });

    it("fails when the endpoint ignores pagination", () => {
        expect(exportProjects(1001, "repeats")).toMatchObject({ status: 1, exported: undefined, partial: 200 });
    });

    it("shows the CLI's own error when the walk fails, and removes an earlier export", () => {
        writeFileSync(path.join(dir, "projects.ndjson"), "stale\n");
        const result = exportProjects(1001, "http");
        expect(result).toMatchObject({ status: 1, exported: undefined });
        expect(result.stderr).toMatch(/HTTP 403 on page 2/);
    });
}, 60_000);

describe("examples/daily-timesheet.sh", () => {
    const day = (zone: string) => {
        writeFileSync(path.join(dir, "clk115"), '#!/bin/sh\necho "$*"\n');
        chmodSync(path.join(dir, "clk115"), 0o755);
        const timesheet = fileURLToPath(new URL("../examples/daily-timesheet.sh", import.meta.url));
        const run = spawnSync("bash", [timesheet], { encoding: "utf8", env: { PATH: `${dir}${path.delimiter}${process.env.PATH ?? ""}`, TZ: zone } });
        return /--from (\S+) --to \1/.exec(run.stdout)?.[1];
    };

    it("asks for today on the person's clock, not in UTC", () => {
        const [west, east] = [day("Etc/GMT+12"), day("Etc/GMT-14")];
        expect(west).toMatch(/^\d{4}-\d{2}-\d{2}$/);
        // The two clocks are 26 hours apart, so they never show the same day.
        expect(east).not.toBe(west);
    });
});
