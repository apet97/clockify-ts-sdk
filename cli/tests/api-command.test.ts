import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerApiCommand } from "../src/commands/api.js";
import type { Services } from "../src/commands/types.js";

interface FetchCall {
    input: string;
    headers: Headers;
    body: string;
}

type PageFixture =
    | unknown[]
    | {
          body: unknown;
          headers?: Record<string, string>;
      };

/** The replies in order, or a list that answers each request by its query. */
function makeClient(
    pages: PageFixture[] | ((query: URLSearchParams) => unknown[]) = [[{ id: "row-1" }]],
    status = 200,
): {
    client: ClockifyClient;
    calls: FetchCall[];
} {
    const calls: FetchCall[] = [];
    let index = 0;
    const client = createClockifyClient({
        apiKey: "k",
        maxRetries: 0,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            const { pathname, search } = new URL(request.url);
            calls.push({
                input: `${pathname.replace(/^\/api\/v1/, "")}${search}`,
                headers: request.headers,
                body: await request.text(),
            });
            const page = typeof pages === "function" ? pages(new URL(request.url).searchParams) : (pages[index] ?? []);
            const body = Array.isArray(page) ? page : page.body;
            const headers = Array.isArray(page) ? {} : (page.headers ?? {});
            index += 1;
            return new Response(JSON.stringify(body), {
                status,
                headers: { "content-type": "application/json", "x-test": "yes", ...headers },
            });
        },
    });
    return { client, calls };
}

function makeProgram(client: ClockifyClient): Command {
    const program = new Command();
    program.exitOverride();
    program.option("--output <mode>").option("--fields <names>", "", (value) => value.split(","));
    const services: Services = {
        loadConfig: () => ({ apiKey: "k", workspaceId: "ws-1" }),
        buildClient: () => client,
    };
    registerApiCommand(program, services);
    return program;
}

function run(client: ClockifyClient, args: string[]): Promise<Command> {
    return makeProgram(client).parseAsync(["node", "clk115", "api", ...args]);
}

let logged: string[] = [];
let logSpy: ReturnType<typeof vi.spyOn>;
let errored: string[] = [];
let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logged = [];
    errored = [];
    logSpy = vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
        logged.push(String(msg ?? ""));
    });
    errorSpy = vi.spyOn(console, "error").mockImplementation((msg?: unknown) => {
        errored.push(String(msg ?? ""));
    });
});

afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
});

describe("api command", () => {
    it("rejects methods outside the allowed set", async () => {
        const { client } = makeClient();
        await expect(run(client, ["FOO", "/x"])).rejects.toThrow(/Unsupported method/);
    });

    it("rejects paths that do not start with /", async () => {
        const { client } = makeClient();
        await expect(run(client, ["GET", "x"])).rejects.toThrow(/must start with/);
    });

    it("attaches the HTTP status to a non-2xx error so the status classifier wins", async () => {
        const { client } = makeClient([[{ message: "workspace not accessible" }]], 404);
        await expect(run(client, ["GET", "/x"])).rejects.toMatchObject({ statusCode: 404 });
    });

    it("replaces {workspaceId} from config", async () => {
        const { client, calls } = makeClient();
        await run(client, ["GET", "/workspaces/{workspaceId}/tags"]);
        expect(calls[0]?.input).toBe("/workspaces/ws-1/tags");
    });

    it("folds repeated --query into the path", async () => {
        const { client, calls } = makeClient();
        await run(client, ["GET", "/x", "--query", "page=1", "--query", "page-size=20"]);
        expect(calls[0]?.input).toBe("/x?page=1&page-size=20");
    });

    it("preserves repeated values for one query key", async () => {
        const { client, calls } = makeClient();
        await run(client, [
            "GET",
            "/x",
            "--query",
            "clients=client-a",
            "--query",
            "clients=client-b",
        ]);
        expect(calls[0]?.input).toBe("/x?clients=client-a&clients=client-b");
    });

    it("keeps request headers last-value-wins", async () => {
        const { client, calls } = makeClient();
        await run(client, [
            "GET",
            "/x",
            "--header",
            "X-Test=first",
            "--header",
            "X-Test=second",
        ]);

        expect(new Headers(calls[0]?.headers).get("X-Test")).toBe("second");
    });

    it("merges a query already on the path with --query instead of emitting a double-?", async () => {
        const { client, calls } = makeClient();
        await run(client, ["GET", "/reports?foo=bar", "--query", "page=1"]);
        expect(calls[0]?.input).toBe("/reports?foo=bar&page=1");
    });

    it("passes repeated --header to the request", async () => {
        const { client, calls } = makeClient();
        await run(client, ["GET", "/x", "-H", "X-A=1", "-H", "X-B=2"]);
        const headers = new Headers(calls[0]?.headers);
        expect([headers.get("X-A"), headers.get("X-B")]).toEqual(["1", "2"]);
    });

    it("rejects malformed key=value pairs", async () => {
        const { client } = makeClient();
        await expect(run(client, ["GET", "/x", "-q", "novalue"])).rejects.toThrow(/key=value/);
    });

    it("sends an inline --body and defaults Content-Type", async () => {
        const { client, calls } = makeClient();
        await run(client, ["POST", "/x", "--body", '{"name":"t"}']);
        expect(calls[0]?.body).toBe('{"name":"t"}');
        expect(new Headers(calls[0]?.headers).get("Content-Type")).toBe("application/json");
    });

    it("reads --body from a @file", async () => {
        const path = join(tmpdir(), "clk115-api-body.json");
        writeFileSync(path, '{"from":"file"}');
        const { client, calls } = makeClient();
        await run(client, ["POST", "/x", "--body", `@${path}`]);
        expect(calls[0]?.body).toBe('{"from":"file"}');
    });

    it("names the flag when a @file body cannot be read", async () => {
        const missing = join(tmpdir(), "clk115-api-missing.json");
        const { client } = makeClient();
        await expect(run(client, ["POST", "/x", "--body", `@${missing}`])).rejects.toThrow(
            /--body .*could not be read/,
        );
    });

    it("walks --all pagination and stops on a short page", async () => {
        const { client, calls } = makeClient([
            [{ id: "a" }, { id: "b" }],
            [{ id: "c" }],
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2"]);
        expect(calls).toHaveLength(2);
        expect(calls[0]?.input).toBe("/x?page=1&page-size=2");
        expect(JSON.parse(logged[0] ?? "")).toEqual([{ id: "a" }, { id: "b" }, { id: "c" }]);
    });

    it("stops --all on Last-Page:true even when the final page is full", async () => {
        const { client, calls } = makeClient([
            { body: [{ id: "a" }, { id: "b" }], headers: { "Last-Page": "true" } },
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2"]);
        expect(calls).toHaveLength(1);
        expect(JSON.parse(logged[0] ?? "")).toEqual([{ id: "a" }, { id: "b" }]);
    });

    it("continues --all on Last-Page:false even when the page is short", async () => {
        const { client, calls } = makeClient([
            { body: [{ id: "a" }], headers: { "Last-Page": "false" } },
            { body: [{ id: "b" }], headers: { "Last-Page": "true" } },
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2"]);
        expect(calls).toHaveLength(2);
        expect(JSON.parse(logged[0] ?? "")).toEqual([{ id: "a" }, { id: "b" }]);
        expect(errored.join("\n")).toContain("rows may be missing");
    });

    it("stops --all on an empty page even when Last-Page is false", async () => {
        const { client, calls } = makeClient([
            { body: [], headers: { "Last-Page": "false" } },
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2"]);
        expect(calls).toHaveLength(1);
        expect(JSON.parse(logged[0] ?? "")).toEqual([]);
        expect(errored.join("\n")).toContain("rows may be missing");
    });

    it("lets --all own page and page-size while preserving unrelated query values", async () => {
        const { client, calls } = makeClient([[{ id: "a" }]]);
        await run(client, [
            "GET",
            "/x?page=99&page-size=999&keep=yes",
            "--all",
            "--page-size",
            "2",
            "--query",
            "page=77",
            "--query",
            "page-size=88",
        ]);
        expect(calls[0]?.input).toBe("/x?keep=yes&page=1&page-size=2");
    });

    it.each([
        ["/workspaces/ws/entities/created", "limit", 1],
        ["/workspaces/ws/entities/updated", "limit", 1],
        ["/workspaces/ws/entities/deleted", "limit", 1],
        ["/workspaces/ws/webhooks/64c777ddd3fcab07cfbb210c/statuses", "size", 1],
        ["/workspaces/ws/webhooks/64c777ddd3fcab07cfbb210c/logs", "page-size", 1],
        ["/workspaces/ws/shared-reports", "pageSize", 1],
        ["/workspaces/ws/time-off/policies", "page-size", 1],
        ["/workspaces/ws/tags/", "page-size", 1],
        ["/workspaces/ws/entities", "page-size", 1],
        ["/workspaces/ws/entities/updated/more", "page-size", 1],
    ])("pages %s by %s from page %i", async (path, size, first) => {
        const { client, calls } = makeClient([[{ id: "a" }, { id: "b" }], [{ id: "c" }, { id: "d" }], [{ id: "e" }]]);
        await run(client, ["GET", `${path}?page=9&${size}=9&type=TAGS`, "--all", "--page-size", "2", "-q", "page=7", "-q", `${size}=7`]);
        expect(calls.map(({ input }) => input)).toEqual(
            [0, 1, 2].map((step) => `${path}?type=TAGS&page=${first + step}&${size}=2`),
        );
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(5);
    });

    // Measured: the first page is page 1, and page 0 answers it too (live-entity-changes.json rows 19 to 23, live-webhooks.json
    // rows 58 and 59).
    it.each([
        ["entity change", "/workspaces/ws/entities/created", "limit"],
        ["delivery", "/workspaces/ws/webhooks/64c777ddd3fcab07cfbb210c/statuses", "size"],
    ])("reads each %s once, although page 0 and page 1 are the same page", async (_name, path, sizeName) => {
        const changes = [{ id: "a" }, { id: "b" }, { id: "c" }];
        const { client } = makeClient((query) => {
            const size = Number(query.get(sizeName));
            const page = Math.max(1, Number(query.get("page")));
            return changes.slice((page - 1) * size, page * size);
        });
        await run(client, ["GET", path, "--all", "--page-size", "1"]);
        expect(JSON.parse(logged[0] ?? "")).toEqual(changes);
        expect(errored).toEqual([]);
    });

    it("counts the pages it read against --max-pages, wherever they start", async () => {
        const pages = [[{ id: "a" }, { id: "b" }], [{ id: "c" }, { id: "d" }], [{ id: "e" }, { id: "f" }]];
        const { client, calls } = makeClient(pages);
        await run(client, ["GET", "/workspaces/ws/entities/created", "--all", "--page-size", "2", "--max-pages", "2"]);
        expect(calls).toHaveLength(2);
        expect(errored.join(" ")).toMatch(/--max-pages limit \(2\)/);
    });

    it("keeps a query value that is not the list's own page size", async () => {
        const { client, calls } = makeClient([[{ id: "a" }]]);
        await run(client, ["GET", "/workspaces/ws/tags", "--all", "--page-size", "2", "-q", "limit=3"]);
        expect(calls[0]?.input).toBe("/workspaces/ws/tags?limit=3&page=1&page-size=2");
    });

    it("does not take the server's own page limit for the last page", async () => {
        const rows = (count: number, name: string) => Array.from({ length: count }, (_, index) => ({ id: `${name}${index}` }));
        const { client, calls } = makeClient([rows(200, "a"), rows(200, "b"), rows(199, "c")]);
        await run(client, ["GET", "/workspaces/ws/tags", "--all", "--page-size", "500"]);
        expect(calls).toHaveLength(3);
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(599);
        expect(errored).toEqual([]);
    });

    it("stops at --max-pages when every page is full", async () => {
        const { client, calls } = makeClient([
            [{ id: "a" }, { id: "b" }],
            [{ id: "c" }, { id: "d" }],
            [{ id: "e" }, { id: "f" }],
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2", "--max-pages", "2"]);
        expect(calls).toHaveLength(2);
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(4);
    });

    it("warns on stderr when --all is cut off by --max-pages", async () => {
        const { client } = makeClient([
            [{ id: "a" }, { id: "b" }],
            [{ id: "c" }, { id: "d" }],
            [{ id: "e" }, { id: "f" }],
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2", "--max-pages", "2"]);
        expect(errored).toHaveLength(1);
        expect(errored[0]).toMatch(/WARN .*--max-pages limit \(2\).*incomplete/);
        expect(logged).toHaveLength(1);
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(4);
    });

    it("fails after the rows with --require-complete when --all is cut off", async () => {
        const { client } = makeClient([[{ id: "a" }, { id: "b" }], [{ id: "c" }, { id: "d" }]]);
        const args = ["GET", "/x", "--all", "--page-size", "2", "--max-pages", "1", "--require-complete"];
        await expect(run(client, args)).rejects.toThrow(/--max-pages limit \(1\).*incomplete/);
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(2);
        expect(errored).toEqual([]);
    });

    it("fails with --require-complete when the endpoint ignores pagination", async () => {
        const page = [{ id: "a" }, { id: "b" }];
        const { client } = makeClient([page, page]);
        const args = ["GET", "/x", "--all", "--page-size", "2", "--require-complete"];
        await expect(run(client, args)).rejects.toThrow(/ignores pagination/);
        expect(JSON.parse(logged[0] ?? "")).toEqual(page);
    });

    it("succeeds with --require-complete when the walk reaches the end", async () => {
        const { client } = makeClient([[{ id: "a" }, { id: "b" }], [{ id: "c" }]]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2", "--require-complete"]);
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(3);
        expect(errored).toEqual([]);
    });

    it("emits nothing on stderr when the --all walk completes on a short page", async () => {
        const { client } = makeClient([
            [{ id: "a" }, { id: "b" }],
            [{ id: "c" }],
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2", "--max-pages", "5"]);
        expect(errored).toEqual([]);
    });

    it("emits nothing on stderr when the last page lands exactly on --max-pages", async () => {
        const { client } = makeClient([
            [{ id: "a" }, { id: "b" }],
            { body: [{ id: "c" }, { id: "d" }], headers: { "Last-Page": "true" } },
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2", "--max-pages", "2"]);
        expect(errored).toEqual([]);
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(4);
    });

    it("throws on a non-2xx response so scripts see a non-zero exit", async () => {
        const { client } = makeClient([[{ message: "Not found." }]], 404);
        await expect(run(client, ["GET", "/missing"])).rejects.toThrow(/HTTP 404/);
    });

    it("returns the raw status-bearing payload on non-2xx with --include-headers", async () => {
        const { client } = makeClient([[{ message: "Not found." }]], 404);
        await expect(run(client, ["GET", "/missing", "--include-headers"])).rejects.toThrow(
            /after reporting the error response/,
        );
        const payload = JSON.parse(logged[0] ?? "");
        expect(payload.status).toBe(404);
        expect(payload.data).toEqual([{ message: "Not found." }]);
    });

    it("rejects --all for non-GET methods", async () => {
        const { client } = makeClient();
        await expect(run(client, ["POST", "/x", "--all"])).rejects.toThrow(/only supported for GET/);
    });

    it("rejects --include-headers combined with --all", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "/x", "--all", "--include-headers"])).rejects.toThrow(
            /not supported with --all/,
        );
        expect(calls.length).toBe(0);
    });

    it("rejects a non-positive --page-size", async () => {
        const { client } = makeClient();
        await expect(run(client, ["GET", "/x", "--all", "--page-size", "0"])).rejects.toThrow(
            /positive integer/,
        );
    });

    it("rejects a non-positive --page-size even without --all", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "/x", "--page-size", "0"])).rejects.toMatchObject({
            code: "commander.invalidArgument",
        });
        expect(calls.length).toBe(0);
    });

    it("rejects a scheme-relative path that would name another host", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "//evil.example/x"])).rejects.toThrow(/single \//);
        expect(calls).toHaveLength(0);
    });

    it("refuses credential headers instead of letting the SDK silently drop them", async () => {
        const { client, calls } = makeClient();
        for (const header of ["X-Api-Key=other", "x-addon-token: other"]) {
            await expect(run(client, ["GET", "/x", "-H", header])).rejects.toThrow(
                /CLOCKIFY_API_KEY/,
            );
        }
        expect(calls).toHaveLength(0);
    });

    it("rejects header names and values that could split the header block", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "/x", "-H", "X-A=1\r\nX-Injected: 1"])).rejects.toThrow(
            /CR, LF, or NUL/,
        );
        await expect(run(client, ["GET", "/x", "-H", "Bad Name=1"])).rejects.toThrow(
            /not a valid HTTP header name/,
        );
        expect(calls).toHaveLength(0);
    });

    it("accepts curl-style 'Key: value' headers and keeps = inside the value", async () => {
        const { client, calls } = makeClient();
        await run(client, ["GET", "/x", "-H", "Prefer: return=minimal", "-H", "X-B=c=d"]);
        const headers = new Headers(calls[0]?.headers);
        expect(headers.get("Prefer")).toBe("return=minimal");
        expect(headers.get("X-B")).toBe("c=d");
    });

    it("validates a default-JSON body locally and passes an explicitly typed body through", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["POST", "/x", "--body", "{oops"])).rejects.toThrow(
            /not valid JSON/,
        );
        expect(calls).toHaveLength(0);
        await run(client, ["POST", "/x", "-H", "Content-Type: text/plain", "--body", "{oops"]);
        expect(calls[0]?.body).toBe("{oops");
    });

    it("rejects a body on GET, including with --all, instead of dropping it", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "/x", "--body", "{}"])).rejects.toThrow(/GET/);
        await expect(run(client, ["GET", "/x", "--all", "--body", "{}"])).rejects.toThrow(/GET/);
        expect(calls).toHaveLength(0);
    });

    it("rejects the paging flags without --all instead of ignoring them", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "/x", "--page-size", "10"])).rejects.toThrow(
            /--page-size only applies with --all/,
        );
        await expect(run(client, ["GET", "/x", "--max-pages", "3"])).rejects.toThrow(
            /--max-pages only applies with --all/,
        );
        await expect(run(client, ["GET", "/x", "--require-complete"])).rejects.toThrow(
            /--require-complete only applies with --all/,
        );
        expect(calls).toHaveLength(0);
    });

    it("validates argv before resolving credentials", async () => {
        const program = new Command();
        program.exitOverride();
        let built = 0;
        registerApiCommand(program, {
            loadConfig: () => ({}),
            buildClient: () => {
                built += 1;
                throw new Error("Clockify API key not set.");
            },
        });
        await expect(
            program.parseAsync(["node", "clk115", "api", "TRACE", "/x"]),
        ).rejects.toMatchObject({ name: "UsageError" });
        expect(built).toBe(0);
    });

    it("wraps status and headers with --include-headers", async () => {
        const { client } = makeClient();
        await run(client, ["GET", "/x", "--include-headers"]);
        const payload = JSON.parse(logged[0] ?? "");
        expect(payload.status).toBe(200);
        expect(payload.headers["x-test"]).toBe("yes");
        expect(payload.data).toEqual([{ id: "row-1" }]);
    });
});

it("stops before appending an exact repeated page", async () => {
    const rows = [{ name: "Alpha" }, { name: "Beta" }];
    const { client, calls } = makeClient([rows, rows, rows]);
    await run(client, ["GET", "/custom-fields", "--all", "--page-size", "2", "--max-pages", "3"]);
    expect(JSON.parse(logged.join(""))).toEqual(rows);
    expect(calls).toHaveLength(2);
    expect(errored.join(" ")).toMatch(/ignores pagination/);
    expect(errored.join(" ")).not.toContain("--max-pages");
});

it.each(["table", "json", "ndjson", "csv"])("warns about an unknown field and prints it empty: %s", async (mode) => {
    const call = (client: ClockifyClient, ...args: string[]) =>
        makeProgram(client).parseAsync(["node", "clk115", "--output", mode, "--fields", "id,nme", "api", ...args]);
    for (const args of [["POST", "/x", "--body", "{}"], ["GET", "/x"]]) {
        errored.length = 0;
        logged.length = 0;
        await call(makeClient([{ body: { id: "t" } }]).client, ...args);
        expect(errored).toEqual(["WARN Unknown --fields nme. Provide any of: id."]);
        expect(logged.join("\n")).toContain("nme");
    }
});

it.each([["GET", []], ["POST", ["--body", "{}"]]])("reports the refusal of a %s, not the unknown field of its answer", async (method, options) => {
    const { client } = makeClient([{ body: { message: "no" } }], 404);
    const call = makeProgram(client).parseAsync(["node", "clk115", "--output", "json", "--fields", "id", "api", method, "/x", "--include-headers", ...options]);
    await expect(call).rejects.toMatchObject({ name: "AlreadyReportedError", exitCode: 1 });
    expect(errored.join("\n")).toContain("Unknown --fields id. Provide any of: status, headers, data");
    expect(JSON.parse(logged.join(""))).toEqual({ id: null });
});
