import { spawn } from "node:child_process";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

import { createClockifyClient } from "clockify-sdk-ts-115";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "clockify-sdk-ts-115/webhook-events";
import { createTestDelivery } from "clockify-sdk-ts-115/webhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "../src/commands/types.js";
import { main } from "../src/index.js";

const SECRET = "0123456789abcdef0123456789abcdef";
const ENTRY = { id: "t1", name: "focus", workspaceId: "w", archived: false };
const { headers: signed, body: entryBody } = createTestDelivery({ event: "NEW_TAG", payload: ENTRY, token: SECRET });

interface Received {
    headers: IncomingHttpHeaders;
    body: string;
}

let out: string[];
let err: string[];
let progress: string;
let webhook: Record<string, unknown>;
let pages: unknown[][];
let queries: string[];
let received: Received[];
let handler: Server;
let handlerUrl: string;
let handlerStatus: number;

beforeEach(async () => {
    out = [];
    err = [];
    progress = "";
    webhook = { id: "hook", authToken: SECRET, webhookEvent: "NEW_TAG" };
    pages = [];
    queries = [];
    received = [];
    handlerStatus = 204;
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void out.push(String(line)));
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
        progress += String(chunk);
        return true;
    });
    handler = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk) => (body += String(chunk)));
        request.on("end", () => {
            received.push({ headers: request.headers, body });
            response.writeHead(handlerStatus, { location: "/elsewhere" }).end("ignored");
        });
    });
    await new Promise<void>((resolve) => {
        handler.listen(0, "127.0.0.1", resolve);
    });
    handlerUrl = `http://127.0.0.1:${(handler.address() as AddressInfo).port}/hooks`;
});

afterEach(async () => {
    vi.restoreAllMocks();
    handler.closeAllConnections();
    await new Promise((resolve) => handler.close(resolve));
});

const services: Services = {
    loadConfig: () => ({ workspaceId: "w" }),
    buildClient: () =>
        createClockifyClient({
            apiKey: "k",
            maxRetries: 0,
            fetch: async (input) => {
                const url = new URL(input instanceof Request ? input.url : input);
                if (!url.pathname.endsWith("/statuses")) return Response.json(webhook);
                queries.push(url.search);
                return Response.json(pages[Number(url.searchParams.get("page")) - 1] ?? []);
            },
        }),
};

async function run(...args: string[]) {
    const code = await main(["node", "clk115", ...args], services);
    return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("webhooks events", () => {
    it("lists every event name", async () => {
        const { out: text } = await run("--json", "webhooks", "events");
        expect(JSON.parse(text)).toEqual(CLOCKIFY_WEBHOOK_EVENT_NAMES.map((event) => ({ event })));
    });
});

describe("webhooks listen", () => {
    async function listening(...options: string[]) {
        const exit = main(["node", "clk115", "webhooks", "listen", "--port", "0", "--webhook", "hook", ...options], services);
        const url = await vi.waitFor(() => {
            const found = /Listening on (\S+)/.exec(progress)?.[1];
            expect(found).toBeDefined();
            return found!;
        });
        const post = async (headers: Record<string, string>, body: string, method = "POST") =>
            (await fetch(url, { method, headers, ...(method === "POST" && { body }) })).status;
        return { exit, post };
    }

    it("prints a verified delivery as one line and stops after --max", async () => {
        const { exit, post } = await listening("--max", "2");
        expect(await post(signed, entryBody)).toBe(200);
        expect(await post({ ...signed, "Clockify-Webhook-Event-Type": "BRAND_NEW" }, '{"id":"x"}')).toBe(200);
        expect(await exit).toBe(0);
        expect(out.map((line) => JSON.parse(line) as unknown)).toEqual([
            { event: "NEW_TAG", payload: ENTRY },
            { event: "BRAND_NEW", payload: { id: "x" } },
        ]);
    });

    it("refuses and reports what it cannot verify, without counting it", async () => {
        const { exit, post } = await listening("--max", "1");
        expect(await post({ ...signed, "Clockify-Signature": "wrong" }, entryBody)).toBe(401);
        expect(await post(signed, "{")).toBe(400);
        expect(await post(signed, "", "GET")).toBe(405);
        expect(out).toEqual([]);
        expect(await post(signed, entryBody)).toBe(200);
        expect(await exit).toBe(0);
        expect(err.join("\n")).toMatch(/Answered 401 to POST[\s\S]*Answered 400 to POST[\s\S]*Answered 405 to GET/);
        expect([...out, ...err, progress].join("\n")).not.toContain(SECRET);
    });

    it("forwards the delivery signed, and answers as the handler does", async () => {
        const { exit, post } = await listening("--max", "2", "--forward", handlerUrl);
        expect(await post(signed, entryBody)).toBe(200);
        handlerStatus = 503;
        expect(await post(signed, entryBody)).toBe(500);
        expect(await exit).toBe(0);
        expect(received.map(({ headers, body }) => [headers["clockify-signature"], headers["clockify-webhook-event-type"], JSON.parse(body)])).toEqual([
            [SECRET, "NEW_TAG", ENTRY],
            [SECRET, "NEW_TAG", ENTRY],
        ]);
        expect(out.map((line) => (JSON.parse(line) as { forwarded: number }).forwarded)).toEqual([204, 503]);
        expect(err.join("\n")).toContain("answered 503");
    });

    it("does not follow a redirect with the signing secret", async () => {
        handlerStatus = 307;
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        expect(await post(signed, entryBody)).toBe(500);
        expect(await exit).toBe(0);
        expect(received).toHaveLength(1);
    });

    it("answers 500 when the handler cannot be reached", async () => {
        const { exit, post } = await listening("--max", "1", "--forward", "http://127.0.0.1:1/");
        expect(await post(signed, entryBody)).toBe(500);
        expect(await exit).toBe(0);
        expect(err.join("\n")).toContain("Could not reach http://127.0.0.1:1/");
    });

    it("stops on SIGTERM", async () => {
        const { exit } = await listening();
        process.emit("SIGTERM");
        expect(await exit).toBe(0);
        expect(process.listenerCount("SIGTERM")).toBe(0);
    });

    it("fails on a port that is taken", async () => {
        const { port } = handler.address() as AddressInfo;
        const { code, err: text } = await run("webhooks", "listen", "--webhook", "hook", "--port", String(port));
        expect(code).toBe(1);
        expect(text).toContain(`Could not listen on 127.0.0.1:${port}`);
    });

    it("fails when Clockify returns no secret", async () => {
        webhook = { id: "hook" };
        const { code, err: text } = await run("webhooks", "listen", "--webhook", "hook");
        expect(code).toBe(1);
        expect(text).toContain("did not return the signing secret of webhook hook");
    });

    it.each([
        ["neither secret", [], "exactly one of --webhook"],
        ["both secrets", ["--webhook", "hook", "--secret-stdin"], "exactly one of --webhook"],
        ["a remote handler", ["--webhook", "hook", "--forward", "http://example.com/"], "on localhost, 127.0.0.1 or [::1]"],
        ["a handler that only looks local", ["--webhook", "hook", "--forward", "http://localhost.example.com/"], "on localhost"],
        ["credentials in the handler URL", ["--webhook", "hook", "--forward", "http://a:b@localhost/"], "on localhost"],
        ["text that is no URL", ["--webhook", "hook", "--forward", "localhost"], "on localhost"],
        ["a port that does not exist", ["--webhook", "hook", "--port", "65536"], "at most 65535"],
        ["a port that is no number", ["--webhook", "hook", "--port", "x"], "positive integer"],
    ])("refuses %s", async (_label, options, message) => {
        const { code, err: text } = await run("webhooks", "listen", ...options);
        expect(code).toBe(2);
        expect(text).toContain(message);
    });

    it("works without credentials when the secret comes on stdin, and trigger reaches it", async () => {
        const repository = path.resolve(import.meta.dirname, "../..");
        const cli = (...args: string[]) =>
            spawn(process.execPath, ["--import", "tsx", path.join(repository, "cli/src/index.ts"), ...args], {
                cwd: repository,
                env: { ...process.env, CLOCKIFY_API_KEY: "", CLOCKIFY_HOME: path.join(repository, "cli/tests") },
            });
        const text = (stream: NodeJS.ReadableStream) => {
            let all = "";
            stream.on("data", (chunk) => (all += String(chunk)));
            return () => all;
        };
        const listener = cli("webhooks", "listen", "--secret-stdin", "--port", "0", "--max", "1");
        const printed = text(listener.stdout);
        const said = text(listener.stderr);
        listener.stdin.end(`${SECRET}\n`);
        const stopped = new Promise((resolve) => listener.on("close", resolve));
        const url = await vi.waitFor(() => /Listening on (\S+)/.exec(said())![1]!, { timeout: 15_000, interval: 25 });
        const trigger = cli("--json", "webhooks", "trigger", "new_tag", "--secret-stdin", "--data", entryBody, "--url", url);
        const answer = text(trigger.stdout);
        trigger.stdin.end(SECRET);
        expect(await new Promise((resolve) => trigger.on("close", resolve))).toBe(0);
        expect(await stopped).toBe(0);
        expect(JSON.parse(answer())).toEqual({ ok: true, event: "NEW_TAG", url: `${url}/`, status: 200 });
        expect(JSON.parse(printed())).toEqual({ event: "NEW_TAG", payload: ENTRY });
    }, 30_000);
});

describe("webhooks trigger", () => {
    it("sends a signed delivery to the local handler", async () => {
        const { code, out: text } = await run("--json", "webhooks", "trigger", "new_tag", "--webhook", "hook", "--data", entryBody, "--url", handlerUrl);
        expect(code).toBe(0);
        expect(JSON.parse(text)).toEqual({ ok: true, event: "NEW_TAG", url: handlerUrl, status: 204 });
        expect(received).toMatchObject([{ headers: { "clockify-signature": SECRET, "clockify-webhook-event-type": "NEW_TAG" }, body: entryBody }]);
    });

    it("fails when the handler refuses the delivery", async () => {
        handlerStatus = 401;
        const { code, out: text } = await run("--json", "webhooks", "trigger", "NEW_TAG", "--webhook", "hook", "--data", "{}", "--url", handlerUrl);
        expect(code).toBe(1);
        expect(JSON.parse(text)).toMatchObject({ ok: false, status: 401 });
    });

    it.each([
        ["an unknown event", ["NEW_THING", "--data", "{}"], "Run `clk115 webhooks events`"],
        ["no payload", ["NEW_TAG"], "--data"],
        ["a payload that is not JSON", ["NEW_TAG", "--data", "{"], "--data is not valid JSON"],
        ["a payload that is a list", ["NEW_TAG", "--data", "[]"], "must be a JSON object"],
        ["a remote URL", ["NEW_TAG", "--data", "{}", "--url", "https://example.com/"], "on localhost"],
        ["two readers of stdin", ["NEW_TAG", "--data", "-", "--secret-stdin"], "both read stdin"],
    ])("refuses %s", async (_label, args, message) => {
        const { code, err: text } = await run("webhooks", "trigger", ...args);
        expect({ code, received: received.length }).toEqual({ code: 2, received: 0 });
        expect(text).toContain(message);
    });
});

describe("webhooks recover", () => {
    const failed = (id: string, requestBody: string | undefined = entryBody) => ({ id, status: "FAILED", statusCode: 500, retryCount: 3, requestBody });

    it("lists what Clockify could not deliver, with the recorded payload", async () => {
        pages = [[failed("d1"), failed("d2", "not json"), failed("d3", undefined)]];
        pages[0]![2] = { id: "d3", status: "FAILED" };
        const { code, out: text } = await run("--json", "webhooks", "recover", "hook");
        expect(code).toBe(0);
        expect(JSON.parse(text)).toEqual([
            { id: "d1", event: "NEW_TAG", status: "FAILED", statusCode: 500, retryCount: 3, payload: ENTRY },
            { id: "d2", event: "NEW_TAG", status: "FAILED", statusCode: 500, retryCount: 3, payload: "not json" },
            { id: "d3", event: "NEW_TAG", status: "FAILED", payload: null },
        ]);
        expect(queries).toEqual(["?page=1&size=50&statuses=FAILED"]);
    });

    it("stops at --limit, filters by --status and keeps bodies out of the table", async () => {
        pages = [[failed("d1"), failed("d2")]];
        const { out: text } = await run("webhooks", "recover", "hook", "--limit", "1", "--status", "RETRYING");
        expect(text).toContain("d1");
        expect(text).not.toContain("d2");
        expect(text).not.toContain("payload");
        expect(queries[0]).toContain("statuses=RETRYING");
    });

    it("forwards the recorded body byte for byte, signed, and reports each answer", async () => {
        const odd = '{ "id" : "t1", "big": 12345678901234567890 }';
        pages = [[failed("d1", odd), { id: "d2", status: "FAILED" }]];
        const { code, out: text, err: warned } = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect(code).toBe(1);
        expect((JSON.parse(text) as Array<{ forwarded: unknown }>).map(({ forwarded }) => forwarded)).toEqual([204, "no recorded body"]);
        expect(received).toMatchObject([{ headers: { "clockify-signature": SECRET, "clockify-webhook-event-type": "NEW_TAG" }, body: odd }]);
        expect(warned).toContain("1 of 2 deliveries were not accepted.");
    });

    it("goes on when the handler refuses or cannot be reached", async () => {
        pages = [[failed("d1"), failed("d2")]];
        handlerStatus = 500;
        expect((await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl)).code).toBe(1);
        expect(received).toHaveLength(2);
        out.length = 0;
        const { out: text } = await run("--json", "webhooks", "recover", "hook", "--forward", "http://127.0.0.1:1/");
        expect(JSON.parse(text)).toMatchObject([{ forwarded: expect.stringContaining("Could not reach") as unknown }, { id: "d2" }]);
    });
});
