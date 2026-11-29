import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerApiCommand } from "../src/commands/api.js";
import type { Services } from "../src/commands/types.js";

interface FetchCall {
    input: string;
    init?: RequestInit;
}

type PageFixture =
    | unknown[]
    | {
          body: unknown[];
          headers?: Record<string, string>;
      };

function makeClient(
    pages: PageFixture[] = [[{ id: "row-1" }]],
    status = 200,
): {
    client: ClockifyClient;
    calls: FetchCall[];
} {
    const calls: FetchCall[] = [];
    let index = 0;
    const client = {
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
            calls.push({ input: String(input), ...(init !== undefined ? { init } : {}) });
            const page = pages[index] ?? [];
            const body = Array.isArray(page) ? page : page.body;
            const headers = Array.isArray(page) ? {} : (page.headers ?? {});
            index += 1;
            return new Response(JSON.stringify(body), {
                status,
                headers: { "content-type": "application/json", "x-test": "yes", ...headers },
            });
        },
    };
    return { client: client as unknown as ClockifyClient, calls };
}

function makeProgram(client: ClockifyClient): Command {
    const program = new Command();
    program.exitOverride();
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

        expect(new Headers(calls[0]!.init?.headers).get("X-Test")).toBe("second");
    });

    it("merges a query already on the path with --query instead of emitting a double-?", async () => {
        const { client, calls } = makeClient();
        await run(client, ["GET", "/reports?foo=bar", "--query", "page=1"]);
        expect(calls[0]?.input).toBe("/reports?foo=bar&page=1");
    });

    it("passes repeated --header to the request", async () => {
        const { client, calls } = makeClient();
        await run(client, ["GET", "/x", "-H", "X-A=1", "-H", "X-B=2"]);
        expect(calls[0]?.init?.headers).toMatchObject({ "X-A": "1", "X-B": "2" });
    });

    it("rejects malformed key=value pairs", async () => {
        const { client } = makeClient();
        await expect(run(client, ["GET", "/x", "-q", "novalue"])).rejects.toThrow(/key=value/);
    });

    it("sends an inline --body and defaults Content-Type", async () => {
        const { client, calls } = makeClient();
        await run(client, ["POST", "/x", "--body", '{"name":"t"}']);
        expect(calls[0]?.init?.body).toBe('{"name":"t"}');
        expect(calls[0]?.init?.headers).toMatchObject({ "Content-Type": "application/json" });
    });

    it("reads --body from a @file", async () => {
        const path = join(tmpdir(), "clk115-api-body.json");
        writeFileSync(path, '{"from":"file"}');
        const { client, calls } = makeClient();
        await run(client, ["POST", "/x", "--body", `@${path}`]);
        expect(calls[0]?.init?.body).toBe('{"from":"file"}');
    });

    it("names the flag when a @file body cannot be read", async () => {
        // A bare ENOENT matches no error-code token, so the receipt used to
        // carry the catch-all `error` code with a maintainer-facing recovery.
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
    });

    it("stops --all on an empty page even when Last-Page is false", async () => {
        const { client, calls } = makeClient([
            { body: [], headers: { "Last-Page": "false" } },
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2"]);
        expect(calls).toHaveLength(1);
        expect(JSON.parse(logged[0] ?? "")).toEqual([]);
        expect(errored).toEqual([]);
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

    // A truncated --all walk used to be indistinguishable from a complete one:
    // stdout carried a short collection with nothing marking it as cut off, so
    // a script consuming it silently processed partial data.
    it("warns on stderr when --all is cut off by --max-pages", async () => {
        const { client } = makeClient([
            [{ id: "a" }, { id: "b" }],
            [{ id: "c" }, { id: "d" }],
            [{ id: "e" }, { id: "f" }],
        ]);
        await run(client, ["GET", "/x", "--all", "--page-size", "2", "--max-pages", "2"]);
        expect(errored).toHaveLength(1);
        expect(errored[0]).toMatch(/WARN .*--max-pages limit \(2\).*incomplete/);
        // stdout must stay byte-identical so `| jq` keeps working.
        expect(logged).toHaveLength(1);
        expect(JSON.parse(logged[0] ?? "")).toHaveLength(4);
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
        // The walk ended because the server said so, not because the cap hit --
        // warning here would cry wolf on every exactly-sized collection.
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
        const headers = new Headers(calls[0]!.init?.headers);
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
        expect(calls[0]?.init?.body).toBe("{oops");
    });

    it("rejects a body on GET, including with --all, instead of dropping it", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "/x", "--body", "{}"])).rejects.toThrow(/GET/);
        await expect(run(client, ["GET", "/x", "--all", "--body", "{}"])).rejects.toThrow(/GET/);
        expect(calls).toHaveLength(0);
    });

    it("rejects --page-size and --max-pages without --all instead of ignoring them", async () => {
        const { client, calls } = makeClient();
        await expect(run(client, ["GET", "/x", "--page-size", "10"])).rejects.toThrow(
            /--page-size only applies with --all/,
        );
        await expect(run(client, ["GET", "/x", "--max-pages", "3"])).rejects.toThrow(
            /--max-pages only applies with --all/,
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
