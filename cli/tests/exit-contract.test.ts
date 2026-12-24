import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ClockifyApiError, ClockifyApiTimeoutError } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { leafCommand } from "../src/commands/leaf-command.js";
import type { Services } from "../src/commands/types.js";
import { reportFailure, UsageError } from "../src/failure.js";
import { resolveFlags } from "../src/flags.js";
import { PACKAGE_VERSION } from "../src/generated/version.js";
import { buildProgram, main } from "../src/index.js";
import { dispatchedWrite } from "../src/write-outcome.js";

import { clientRecord, taskRecord } from "./records.js";

/** A publish that provably never left the SDK. Only such a failure is definite (AM-4); a 403 reply is not. */
function notSent(message: string): ClockifyApiTimeoutError {
    const error = new ClockifyApiTimeoutError(message);
    Object.defineProperty(error, Symbol.for("@apet97/clockify115-sdk.notSent"), { value: true });
    return error;
}

let logged: string[];
let errored: string[];
let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let emptyHome: string;

beforeEach(() => {
    logged = [];
    errored = [];
    logSpy = vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
        logged.push(String(msg ?? ""));
    });
    errorSpy = vi.spyOn(console, "error").mockImplementation((msg?: unknown) => {
        errored.push(String(msg ?? ""));
    });
    vi.stubEnv("CLOCKIFY_API_KEY", "");
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", "");
    emptyHome = mkdtempSync(join(tmpdir(), "clk115-exit-home-"));
    vi.stubEnv("CLOCKIFY_HOME", emptyHome);
});

afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    vi.unstubAllEnvs();
    rmSync(emptyHome, { recursive: true, force: true });
});

describe("CLI exit and JSON error contract", () => {
    it("returns 2 for commander usage errors", async () => {
        const code = await main(["node", "clk115", "--json", "--definitely-not-a-real-flag"]);

        expect(code).toBe(2);
        const payload = JSON.parse(errored[errored.length - 1] ?? "{}") as {
            ok?: boolean;
            code?: string;
            error?: string;
            retryable?: boolean;
        };
        expect(payload).toMatchObject({ ok: false, code: "invalid_request", retryable: false });
        expect(payload.error).toMatch(/unknown option/i);
    });

    it.each([
        ["read", false, 2],
        ["write", false, 2],
        ["read", true, 2],
        ["write", true, 1],
    ] as const)("a usage error of a %s command whose request was sent (%s) exits %i", async (risk, sent, code) => {
        const command = leafCommand(new Command(), "some", risk);
        if (sent) await dispatchedWrite(command, () => Promise.resolve({}));
        expect(await reportFailure(new UsageError("too late"), { mode: "json", color: false }, command)).toBe(code);
        expect(JSON.parse(errored.at(-1)!)).toMatchObject({ error: "too late", ...(code === 1 && { stage: "applied_render_failed", replaySafe: false }) });
    });

    it("returns 2 and a JSON envelope for a SUBCOMMAND usage error", async () => {
        const code = await main(["node", "clk115", "--json", "tags", "list", "--limit", "0"]);

        expect(code).toBe(2);
        const payload = JSON.parse(errored[errored.length - 1] ?? "{}") as {
            ok?: boolean;
            code?: string;
            error?: string;
        };
        expect(payload).toMatchObject({ ok: false, code: "invalid_request" });
        expect(payload.error).toMatch(/positive integer/i);
    });

    it("redacts an inline value from an unknown-option error so a mistyped secret never prints", async () => {
        const code = await main(["node", "clk115", "--json", "status", "--api-key=sk_live_SECRET"]);

        expect(code).toBe(2);
        expect(errored.join("\n")).not.toContain("sk_live_SECRET");
        const payload = JSON.parse(errored[errored.length - 1] ?? "{}") as { error?: string };
        expect(payload.error).toBe("unknown option '--api-key=<redacted>'");
    });

    it("returns 2 for locally rejected input before credentials are even checked", async () => {
        const cases: Array<[string[], RegExp]> = [
            [["api", "FETCH", "/x"], /Unsupported method/],
            [["api", "GET", "//evil.example/x"], /single \//],
            [["api", "POST", "/x", "--body", "{not json"], /not valid JSON/],
            [["api", "GET", "/x", "-H", "X-Api-Key=other"], /sets credentials itself/],
            [["log", "nonsense", "work"], /could not parse duration/],
            [["projects", "update", "p1"], /needs a change/],
            [["clients", "update", "c1"], /needs a change/],
            [["tasks", "update", "p1", "t1"], /needs a change/],
            [["tasks", "update", "p1", "t1", "--status", "bogus"], /unknown task status/],
            [["start", "--task", "t1"], /--task requires --project/],
            [["entries", "list", "--from", "2026-13-40"], /not a valid calendar date/],
            [["expenses", "create", "--amount", "5", "--category", "c", "--date", "junk"], /--date/],
            [["timeoff", "list", "--status", "maybe"], /Unknown time-off status/],
            [["timeoff", "balance-assignment", "create", "--policy", "p", "--user", ",", "--balance", "1"], /at least one user ID/],
            [["audit-log", "search", "--start", "2026-06-01", "--end", "2026-06-02", "--actions", "NOPE"], /Unknown audit action/],
            [["webhooks", "list", "--type", "nope"], /Unknown webhook type/],
            [["webhooks", "create", "--name", "n", "--url", "u", "--event", "NOT_AN_EVENT"], /webhooks\.create|Unknown webhook event/],
            [["scheduling", "list", "--from", "x", "--to", "y"], /--from/],
        ];
        for (const [argv, message] of cases) {
            errored = [];
            const code = await main(["node", "clk115", "--json", ...argv]);
            const payload = JSON.parse(errored[errored.length - 1] ?? "{}") as {
                code?: string;
                error?: string;
            };
            const label = argv.join(" ");
            expect(code, label).toBe(2);
            expect(payload.code, label).toBe("invalid_request");
            expect(payload.error, label).toMatch(message);
            expect(payload.error, label).not.toMatch(/API key not set|required option/);
        }
    });

    it("returns 1 for runtime configuration errors", async () => {
        const code = await main(["node", "clk115", "--json", "status"]);

        expect(code).toBe(1);
        const payload = JSON.parse(errored[errored.length - 1] ?? "{}") as {
            ok?: boolean;
            code?: string;
            recovery?: string;
        };
        expect(payload.ok).toBe(false);
        expect(payload.code).toBe("auth_or_permission");
        expect(payload.recovery).toMatch(/token|workspace|permissions/i);
    });

    it("returns 1 for a raw HTTP error already printed with --include-headers", async () => {
        const client = {
            fetch: async () =>
                new Response(JSON.stringify({ message: "missing" }), {
                    status: 404,
                    headers: { "content-type": "application/json", "x-test": "yes" },
                }),
        } as unknown as ClockifyClient;
        const services: Services = {
            loadConfig: () => ({ apiKey: "test", workspaceId: "workspace-1" }),
            buildClient: () => client,
        };

        const code = await main(
            ["node", "clk115", "--json", "api", "GET", "/missing", "--include-headers"],
            services,
        );

        expect(code).toBe(1);
        expect(logged).toHaveLength(1);
        expect(JSON.parse(logged[0] ?? "{}")).toMatchObject({
            status: 404,
            data: { message: "missing" },
        });
        expect(errored).toEqual([]);
    });

    it("returns 1 without duplicate stderr after reporting a partial scheduling publish", async () => {
        const client = {
            scheduling: {
                createRecurring: async () => [{ id: "assignment-1" }],
                publish: async () => {
                    throw notSent("publication rejected");
                },
            },
            users: { list: async () => [{ id: "0000000000000000000000a1" }] },
        } as unknown as ClockifyClient;
        const services: Services = {
            loadConfig: () => ({ apiKey: "test", workspaceId: "workspace-1" }),
            buildClient: () => client,
        };

        const code = await main(
            [
                "node",
                "clk115",
                "--json",
                "scheduling",
                "create",
                "--user",
                "0000000000000000000000a1",
                "--project",
                "0000000000000000000000b1",
                "--start",
                "2026-06-01T00:00:00Z",
                "--end",
                "2026-06-05T00:00:00Z",
                "--hours-per-day",
                "6",
                "--publish",
            ],
            services,
        );

        expect(code).toBe(1);
        expect(logged).toHaveLength(1);
        expect(JSON.parse(logged[0] ?? "{}")).toMatchObject({
            id: "assignment-1",
            published: false,
            warningCode: "publish_failed",
        });
        expect(errored).toEqual([]);
    });

    it("returns 2 for an invalid --output, like every other bad flag value", async () => {
        vi.stubEnv("CLOCKIFY_API_KEY", "fake-key-for-output-test");
        const code = await main([
            "node",
            "clk115",
            "--output",
            "totally-bogus",
            "status",
        ]);
        expect(code).toBe(2);
        expect(errored.join("\n")).toMatch(/totally-bogus|table, json, or ndjson/i);
    });

    it("resolveFlags still rejects an invalid output mode set programmatically", () => {
        const program = buildProgram();
        program.setOptionValue("output", "xml");
        expect(() => resolveFlags(program)).toThrow(/Unsupported output mode/);
    });

    it("lets --select and --compact imply JSON instead of being dropped by the table renderer", async () => {
        const code = await main(["node", "clk115", "--select", "checks.node.status", "doctor"]);
        expect(code).toBe(0);
        expect(JSON.parse(logged.join("\n"))).toBe("supported");

        const withOptions = (values: Record<string, unknown>) => {
            const program = buildProgram();
            for (const [key, value] of Object.entries(values)) program.setOptionValue(key, value);
            return program;
        };
        expect(resolveFlags(withOptions({ compact: true })).mode).toBe("json");
        expect(resolveFlags(withOptions({ select: "x", output: "ndjson" })).mode).toBe("ndjson");
        expect(resolveFlags(withOptions({})).mode).toBe("table");
        expect(() => resolveFlags(withOptions({ output: "table", select: "x" }))).toThrow(
            /--output json or ndjson/,
        );
    });

    it("returns 2 when --select is paired with an explicit --output table", async () => {
        const code = await main(["node", "clk115", "--output", "table", "--select", "x", "doctor"]);
        expect(code).toBe(2);
        expect(logged).toEqual([]);
    });

    it("returns 0 for version output", async () => {
        const writeSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
        try {
            const code = await main(["node", "clk115", "--version"]);
            expect(code).toBe(0);
            const written = writeSpy.mock.calls.map((args) => String(args[0])).join("");
            expect(written).toContain(PACKAGE_VERSION);
        } finally {
            writeSpy.mockRestore();
        }
    });
});

function offline(client: object): Services {
    return {
        loadConfig: () => ({ apiKey: crypto.randomUUID(), workspaceId: crypto.randomUUID() }),
        buildClient: () => client as ClockifyClient,
    };
}

it("preserves a concurrent rename and reports the completed DONE stage", async () => {
    const task = taskRecord({ name: "Original" });
    const id = crypto.randomUUID();
    const project = "0000000000000000000000b1";
    const code = await main(["node", "clk115", "--json", "tasks", "delete", project, id], offline({
        tasks: {
            get: async () => ({ ...task }),
            update: async ({ body }: { body: object }) => Object.assign(task, body),
            delete: async () => {
                task.name = "Concurrent edit";
                throw new Error("DELETE refused");
            },
        },
    }));
    expect(task).toMatchObject({ name: "Concurrent edit", status: "DONE" });
    expect(code).toBe(1);
    expect(JSON.parse(errored.join(""))).toMatchObject({
        completedStage: "marked_done", error: expect.stringContaining("DELETE refused"),
        next: expect.stringMatching(new RegExp(`^clk115 --workspace \\S+ --region global tasks get ${project} ${id} --json$`)),
    });
});

it.each([true, false, undefined])("reads back an ambiguous publish (%s)", async (published) => {
    const id = crypto.randomUUID();
    const read = vi.fn(async () => [{ id: "other", published: true }, { id, published }]);
    const code = await main(["node", "clk115", "--json", "scheduling", "create",
        "--user", "0000000000000000000000a1", "--project", "0000000000000000000000b1",
        "--start", "2026-06-01T00:00:00Z", "--end", "2026-06-05T00:00:00Z",
        "--hours-per-day", "4", "--publish"], offline({ scheduling: {
            createRecurring: async () => [{ id }],
            publish: async () => { throw new DOMException("response lost", "TimeoutError"); },
            list: read,
        }, users: { list: async () => [{ id: "0000000000000000000000a1" }] } }));
    expect(read).toHaveBeenCalledOnce();
    expect(code).toBe(published === true ? 0 : 1);
    const receipt = JSON.parse(logged.join(""));
    expect(receipt.published).toBe(published ?? "unknown");
    if (published === undefined) expect(receipt.next[0].command).toMatch(/ api GET .* -q sort-column=ID --all$/);
});

it.each(["clients", "projects"])("reports a completed archive for %s in both output modes", async (resource) => {
    const id = crypto.randomUUID();
    const updates = vi.fn();
    const failure = new ClockifyApiError({ statusCode: 403, body: { code: 501 } });
    const services = offline({ [resource]: {
        get: async () => clientRecord({ name: "Original", public: false, billable: true }),
        update: updates, delete: async () => { throw failure; },
    } });
    for (const mode of ["json", "table"]) {
        errored = [];
        expect(await main(["node", "clk115", "--output", mode, resource, "delete", id], services)).toBe(1);
        expect(errored.join(" ")).toContain("archived");
        if (mode === "json") expect(JSON.parse(errored.join(""))).toMatchObject({
            completedStage: "archived", status: 403, serverCode: 501,
            next: expect.stringMatching(new RegExp(`^clk115 --workspace \\S+ --region global ${resource} get ${id} --json$`)),
        });
    }
    expect(updates).toHaveBeenCalledTimes(2);
});

it("writes exact binary bytes only to a pipe without structured output", async () => {
    const bytes = Uint8Array.of(0, 255, 254, 10);
    const fetch = vi.fn(async () => new Response(bytes, { headers: { "content-type": "application/pdf" } }));
    const services = offline({ fetch });
    const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    try {
        Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: false });
        const args = ["node", "clk115", "api", "GET", "/export"];
        expect(await main(args, services)).toBe(0);
        expect(write).toHaveBeenCalledWith(Buffer.from(bytes));
        for (const flags of [["--json"], ["--output", "ndjson"], ["--include-headers"]]) {
            expect(await main([...args, ...flags], services)).toBe(1);
        }
        Object.defineProperty(process.stdout, "isTTY", { configurable: true, value: true });
        expect(await main(args, services)).toBe(1);
        expect(errored.join(" ")).toMatch(/redirect|pipe/i);
        expect(fetch).toHaveBeenCalledTimes(5);
        expect(write).toHaveBeenCalledTimes(1);
    } finally {
        if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
        else Reflect.deleteProperty(process.stdout, "isTTY");
        write.mockRestore();
    }
});

it.each([[], ["--all"]])("classifies raw API body codes with paging flags %j", async (...flags) => {
    const code = await main(["node", "clk115", "--json", "api", "GET", "/denied", ...flags], offline({
        fetch: async () => Response.json({ code: 4030, message: "Manual time tracking disabled" }, { status: 403 }),
    }));
    expect(code).toBe(1);
    expect(JSON.parse(errored.join(""))).toMatchObject({
        code: "manual_time_tracking_disabled", status: 403, serverCode: 4030,
    });
});

it.each(["json", "ndjson"])("encodes the completion script as a single string in %s mode", async mode => {
    const args = ["node", "clk115", "completion", "bash"];
    expect(await main(args)).toBe(0);
    const [script] = logged;
    expect(script).toContain("_clk115_completion");
    logged = [];
    expect(await main([...args, "--output", mode])).toBe(0);
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0]!)).toBe(script);
    expect(errored).toEqual([]);
});

function expensePages(...pages: Array<Array<{ id: string; date?: string }>>): Services {
    return offline({ expenses: {
        list: async ({ page }: { page: number }) => ({ expenses: { expenses: pages[page - 1] ?? [] } }),
    } });
}

function printedExpenseCursor(): string[] {
    const flags = errored.join("\n").match(/--page \d+ --offset \d+ --max-pages \d+$/m);
    expect(flags, "expected continuation flags on stderr").not.toBeNull();
    return flags![0].split(" ");
}

it("keeps the default expense JSON array past 25 matches and resumes from stderr", async () => {
    const rows = Array.from({ length: 26 }, (_, index) => ({ id: String(index) }));
    const services = expensePages(rows);
    const args = ["node", "clk115", "expenses", "list", "--json"];
    expect(await main(args, services)).toBe(0);
    const first = JSON.parse(logged.join(""));
    expect(Array.isArray(first)).toBe(true);
    expect(first).toHaveLength(25);
    expect(errored).toHaveLength(1);
    expect(errored[0]).toMatch(/--limit.*--page 1 --offset 25 --max-pages 100/);
    const flags = printedExpenseCursor();
    logged = [];
    errored = [];
    expect(await main([...args, ...flags], services)).toBe(0);
    expect([...first, ...JSON.parse(logged.join(""))].map(row => row.id)).toEqual(rows.map(row => row.id));
    expect(errored).toEqual([]);
});

it.each([
    ["the limit", [[{ id: "a" }, { id: "b" }]], ["--limit", "1"], /--limit of 1 expenses/],
    ["the page cap", [[{ id: "a" }], [{ id: "b" }]], ["--page-size", "1", "--max-pages", "1"], /--max-pages cap/],
])("--require-complete prints the rows and exits 1 at %s", async (_name, pages, flags, message) => {
    const services = expensePages(...pages);
    const args = ["node", "clk115", "expenses", "list", "--json", "--require-complete"];
    expect(await main([...args, ...flags], services)).toBe(1);
    expect(JSON.parse(logged.join(""))).toMatchObject([{ id: "a" }]);
    expect(JSON.parse(errored.join(""))).toMatchObject({ ok: false, error: expect.stringMatching(message) as string });
    logged = [];
    errored = [];
    expect(await main([...args, ...flags, "--with-meta"], services)).toBe(1);
    expect(JSON.parse(logged.join(""))).toMatchObject({ items: [{ id: "a" }], meta: { hasMore: true } });
});

it("--require-complete succeeds when every page was read", async () => {
    const args = ["node", "clk115", "expenses", "list", "--json", "--require-complete"];
    expect(await main(args, expensePages([{ id: "a" }]))).toBe(0);
    expect(errored).toEqual([]);
});

it("warns when the page cap leaves matches unexamined and resumes on the next page", async () => {
    const services = expensePages([{ id: "old", date: "2026-05-01" }], [{ id: "match", date: "2026-06-01" }]);
    const args = ["node", "clk115", "expenses", "list", "--json", "--start", "2026-06-01", "--page-size", "1"];
    expect(await main([...args, "--max-pages", "1"], services)).toBe(0);
    expect(JSON.parse(logged.join(""))).toEqual([]);
    expect(errored).toContainEqual(expect.stringMatching(/--max-pages.*matches may be missing/i));
    const flags = printedExpenseCursor();
    expect(flags.join(" ")).toBe("--page 2 --offset 0 --max-pages 1");
    logged = [];
    expect(await main([...args, ...flags], services)).toBe(0);
    expect(JSON.parse(logged.join(""))).toMatchObject([{ id: "match" }]);
});

it("separates expense validation from request failures", async () => {
    const list = vi.fn(async () => { throw new RangeError("transport failed"); });
    const services = offline({ expenses: { list } });
    for (const [flag, value] of [["--start", "never"], ["--limit", "10001"], ["--max-pages", "1001"]] as const) {
        errored = [];
        expect(await main(["node", "clk115", "--json", "expenses", "list", flag, value], services)).toBe(2);
        expect(JSON.parse(errored.join(""))).toMatchObject({ code: "invalid_request" });
    }
    expect(list).not.toHaveBeenCalled();
    errored = [];
    expect(await main(["node", "clk115", "--json", "expenses", "list"], services)).toBe(1);
    expect(JSON.parse(errored.join(""))).toMatchObject({ error: "transport failed" });
    expect(list).toHaveBeenCalledOnce();
});

it.each(["json", "ndjson"])("opts into stable expense metadata in %s for either scan outcome", async mode => {
    const services = expensePages([{ id: "a" }, { id: "b" }, { id: "c" }]);
    for (const limit of [2, 3]) {
        logged = [];
        const args = ["node", "clk115", "expenses", "list", "--with-meta", "--output", mode, "--limit", String(limit)];
        expect(await main(args, services)).toBe(0);
        const items = ["a", "b", "c"].slice(0, limit).map(id => ({ id }));
        const meta = limit === 2
            ? { hasMore: true, nextPage: 1, nextOffset: 2, nextMaxPages: 100 }
            : { hasMore: false };
        if (mode === "json") {
            expect(JSON.parse(logged.join("\n"))).toMatchObject({ items, meta });
        } else {
            expect(logged.join("\n").split("\n").map(line => JSON.parse(line))).toMatchObject([...items, { meta }]);
        }
    }
});

it("applies --fields to the rows, not to the metadata around them, and warns about an unknown one", async () => {
    const services = expensePages([{ id: "a", date: "2026-06-01" }]);
    const args = ["node", "clk115", "--json", "expenses", "list", "--with-meta"];
    expect(await main([...args, "--fields", "id,date"], services)).toBe(0);
    expect(JSON.parse(logged.join("\n"))).toEqual({ items: [{ id: "a", date: "2026-06-01" }], meta: expect.objectContaining({ hasMore: false }) as unknown });
    logged = [];
    expect(await main([...args, "--fields", "id,meta"], services)).toBe(0);
    expect(errored.join("\n")).toContain("Unknown --fields meta. Provide any of: id, date, category,");
    expect(JSON.parse(logged.join("\n"))).toMatchObject({ items: [{ id: "a", meta: null }], meta: { hasMore: false } });
});

it("prints expenses without metadata as a sheet", async () => {
    const args = ["node", "clk115", "expenses", "list", "--output", "csv", "--fields", "id,date"];
    expect(await main(args, expensePages([{ id: "a", date: "2026-06-01" }]))).toBe(0);
    expect(logged).toEqual(["id,date", "a,2026-06-01"]);
});

it("refuses metadata in a sheet before it reads anything", async () => {
    const list = vi.fn();
    const args = ["node", "clk115", "expenses", "list", "--with-meta", "--output", "csv"];
    expect(await main(args, offline({ expenses: { list } }))).toBe(2);
    expect(errored.join("\n")).toContain("--with-meta needs --output json or ndjson.");
    expect(list).not.toHaveBeenCalled();
});

it("prints only the metadata line when a capped NDJSON scan has zero matching expenses", async () => {
    const services = expensePages([{ id: "old", date: "2026-05-01" }]);
    const args = ["node", "clk115", "expenses", "list", "--output", "ndjson", "--start", "2026-06-01",
        "--page-size", "1", "--max-pages", "1", "--select", "id"];
    expect(await main(args, services)).toBe(0);
    expect(logged).toEqual([]);
    expect(await main([...args, "--with-meta"], services)).toBe(0);
    expect(logged).toHaveLength(1);
    expect(JSON.parse(logged[0]!)).toMatchObject({ meta: { hasMore: true, nextPage: 2, nextMaxPages: 1 } });
});

it("prints the reduced page budget near the SDK ceiling and identifies the final supported page", async () => {
    const services = offline({ expenses: { list: async () => ({ expenses: { expenses: [{ id: "row" }] } }) } });
    const args = ["node", "clk115", "expenses", "list", "--json", "--page-size", "1", "--limit", "1"];
    expect(await main([...args, "--page", "999999", "--max-pages", "2"], services)).toBe(0);
    const cursor = printedExpenseCursor();
    expect(cursor.join(" ")).toBe("--page 1000000 --offset 0 --max-pages 1");
    errored = [];
    expect(await main([...args, ...cursor], services)).toBe(0);
    expect(errored).toEqual([expect.stringMatching(/last supported page/i)]);
    expect(errored[0]).not.toContain("--page ");
});

it("prints plain NDJSON rows and resumes at the matching-row offset after filtering", async () => {
    const services = expensePages([
        { id: "old", date: "2026-05-01" }, { id: "a", date: "2026-06-01" },
        { id: "b", date: "2026-06-02" }, { id: "c", date: "2026-06-03" },
    ]);
    const args = ["node", "clk115", "expenses", "list", "--output", "ndjson", "--start", "2026-06-01", "--limit", "2"];
    expect(await main(args, services)).toBe(0);
    const lines = () => logged.join("\n").split("\n").map(line => JSON.parse(line));
    expect(lines()).toMatchObject([{ id: "a" }, { id: "b" }]);
    const flags = printedExpenseCursor();
    expect(flags.join(" ")).toBe("--page 1 --offset 2 --max-pages 100");
    logged = [];
    errored = [];
    expect(await main([...args, ...flags], services)).toBe(0);
    expect(lines()).toMatchObject([{ id: "c" }]);
    expect(errored).toEqual([expect.stringMatching(/applied client-side/i)]);
});

it.each([1, 2])("prints the expense table with a limit of %i", async limit => {
    const services = expensePages([{ id: "first" }, { id: "second" }]);
    expect(await main(["node", "clk115", "expenses", "list", "--limit", String(limit)], services)).toBe(0);
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatch(/│ id .*│ date/);
    expect(logged[0]).toContain("first");
    expect(logged[0]?.includes("second")).toBe(limit === 2);
    expect(errored).toEqual(limit === 2 ? [] : [expect.stringMatching(/--limit.*--page 1 --offset 1 --max-pages 100/)]);
});
