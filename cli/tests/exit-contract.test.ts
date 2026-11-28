import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import type { Services } from "../src/commands/types.js";
import { PACKAGE_VERSION } from "../src/generated/version.js";
import { buildProgram, main, resolveFlags } from "../src/index.js";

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
    // Keep a developer's real ~/.clockifyrc.json out of these assertions.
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

    it("returns 2 and a JSON envelope for a SUBCOMMAND usage error", async () => {
        // exitOverride() must reach subcommands, not just the root: `tags list
        // --limit 0` is rejected by the subcommand's parseIntArg parser. Before the
        // recursive override the child still had _exitCallback=null and called
        // process.exit(1), bypassing both the exit-2 contract and this JSON envelope.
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
        // No CLOCKIFY_API_KEY is set, so reaching credential resolution would
        // print "API key not set" with exit 1. Each case names the message it
        // must produce, so a commander parse error cannot stand in for it.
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
                    throw new Error("publication rejected");
                },
            },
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
                "user-1",
                "--project",
                "project-1",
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
        // `--output` carries a commander parse-arg validator, so a bad value is
        // a PARSE-time usage error (exit 2, matching docs/cli-contract.json's
        // usageError) rather than the action-site resolveMode throw that used to
        // land in main()'s runtime branch and exit 1. main()'s catch still
        // re-resolves the flags to format it, and resolveFlagsSafe keeps that
        // from throwing a second time.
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
        // Defence-in-depth path: parse-time validation cannot see a value that
        // never went through argv.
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
