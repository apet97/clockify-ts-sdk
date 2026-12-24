import { spawn } from "node:child_process";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import { connect, type AddressInfo, type Socket } from "node:net";
import path from "node:path";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { createTestDelivery } from "@apet97/clockify115-sdk/webhooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "../src/commands/types.js";
import { main } from "../src/index.js";
import { readStdin } from "../src/stdin.js";

vi.mock("../src/stdin.js", () => ({ readStdin: vi.fn() }));

const SECRET = "made-up-signing-secret-".repeat(2);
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
let webhookReads: number;
let received: Received[];
let handler: Server;
let handlerUrl: string;
let handlerStatus: number;
let reached: () => unknown;
let listed: () => unknown;
let dropped: number;
let full: number;

beforeEach(async () => {
    out = [];
    err = [];
    progress = "";
    webhook = { id: "hook", authToken: SECRET, webhookEvent: "NEW_TAG" };
    pages = [];
    queries = [];
    webhookReads = 0;
    received = [];
    handlerStatus = 204;
    reached = () => undefined;
    listed = () => undefined;
    dropped = 0;
    full = Infinity;
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void out.push(String(line)));
    vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: (err?: Error) => void) => {
        const fits = out.length < full;
        if (fits) out.push(line.replace(/\n$/, ""));
        setImmediate(() => {
            done(fits ? undefined : new Error("write EPIPE"));
        });
        return fits;
    }) as typeof process.stdout.write);
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
        progress += String(chunk);
        return true;
    });
    handler = createServer((request, response) => {
        let body = "";
        response.on("close", () => {
            if (!response.writableEnded) dropped += 1;
        });
        request.on("data", (chunk) => (body += String(chunk)));
        request.on("end", () => {
            received.push({ headers: request.headers, body });
            void Promise.resolve(reached()).then(() => {
                response.writeHead(handlerStatus, { location: "/elsewhere" }).end("ignored");
            });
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
                if (!url.pathname.endsWith("/statuses")) {
                    webhookReads++;
                    return Response.json(webhook);
                }
                queries.push(url.search);
                listed();
                const page = Math.max(1, Number(url.searchParams.get("page"))); // Page 0 answers the first page too.
                const rows = pages[page - 1];
                if (rows === undefined) return Response.json({ message: "no such page" }, { status: 500 });
                return Response.json(rows, { headers: { "Last-Page": String(page === pages.length) } });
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

    it("refuses an unknown column", async () => {
        const { code, out: text, err: told } = await run("webhooks", "events", "--fields", "nme");
        expect({ code, text }).toEqual({ code: 2, text: "" });
        expect(told).toContain("Unknown --fields nme. Provide any of: event.");
    });
});

describe("webhooks listen", () => {
    async function listening(...options: string[]) {
        progress = "";
        const exit = main(["node", "clk115", "webhooks", "listen", "--port", "0", "--webhook", "hook", ...options], services);
        const url = await vi.waitFor(() => {
            const found = /Listening on (\S+)/.exec(progress)?.[1];
            expect(found).toBeDefined();
            return found!;
        });
        const post = async (headers: Record<string, string>, body: string, method = "POST") =>
            (await fetch(url, { method, headers, ...(method === "POST" && { body }) })).status;
        const open = async (text: string) => {
            const socket = connect(Number(new URL(url).port), "127.0.0.1");
            sockets.push(socket);
            socket.on("error", () => undefined).resume();
            await new Promise<void>((resolve) => socket.on("connect", resolve));
            if (text !== "") await new Promise<void>((resolve) => socket.write(text, () => { resolve(); }));
            return socket;
        };
        return { exit, post, open };
    }

    const sockets: Socket[] = [];
    afterEach(() => {
        for (const socket of sockets.splice(0)) socket.destroy();
    });

    const head = (length: number) =>
        `POST / HTTP/1.1\r\nHost: x\r\n${Object.entries(signed).map(([name, value]) => `${name}: ${value}\r\n`).join("")}Content-Length: ${length}\r\n\r\n`;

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

    it("forwards the bytes it received", async () => {
        const odd = '{ "id" : "t1", "big": 12345678901234567890, "big": 1e3, "text": "\\u0041\u00e9" }';
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        expect(await post(signed, odd)).toBe(200);
        expect(await exit).toBe(0);
        expect(received.map(({ body }) => body)).toEqual([odd]);
    });

    it("keeps refusing a delivery that is too large, without reading all of it", async () => {
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        expect(await post(signed, JSON.stringify("x".repeat(1024 * 1024)))).toBe(413);
        expect(await post(signed, entryBody)).toBe(200);
        expect(await exit).toBe(0);
        expect(received).toHaveLength(1);
    });

    it("does not follow a redirect with the signing secret", async () => {
        handlerStatus = 307;
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        expect(await post(signed, entryBody)).toBe(500);
        expect(await exit).toBe(0);
        expect(received).toHaveLength(1);
    });

    it("answers 500 when the handler cannot be reached, and does not count the delivery", async () => {
        const { exit, post } = await listening("--max", "1", "--forward", "http://127.0.0.1:1/");
        expect(await post(signed, entryBody)).toBe(500);
        expect(err.join("\n")).toMatch(/Could not reach http:\/\/127\.0\.0\.1:1\/: \S/);
        process.emit("SIGINT", "SIGINT");
        expect(await exit).toBe(130);
        expect(out).toEqual([]);
    });

    it("names the reason when the one error has no message of its own", async () => {
        vi.spyOn(globalThis, "fetch").mockRejectedValue(
            new TypeError("fetch failed", { cause: Object.assign(new AggregateError([]), { code: "ECONNREFUSED" }) }),
        );
        vi.mocked(readStdin).mockResolvedValueOnce(SECRET);
        const { code, err: text } = await run("webhooks", "trigger", "NEW_TAG", "--secret-stdin", "--data", "{}", "--url", "http://localhost:1/");
        expect(code).toBe(1);
        expect(text).toContain("Could not reach http://localhost:1/: ECONNREFUSED");
    });

    describe.each([
        ["sent nothing", ""],
        ["sent part of its headers", "POST / HTTP/1.1\r\nHost: x\r\n"],
        ["sent part of its body", `${head(entryBody.length)}${entryBody.slice(0, 5)}`],
        ["keeps its connection after an answer", `${head(entryBody.length)}${entryBody}`],
    ])("with a sender that %s", (_label, text) => {
        it.each([
            ["SIGINT" as const],
            ["SIGTERM" as const],
            ["SIGHUP" as const],
        ])("ends on %s", async (signal) => {
            const { exit, open } = await listening();
            const socket = await open(text);
            const closed = new Promise((resolve) => socket.on("close", resolve));
            await vi.waitFor(() => {
                expect(out).toHaveLength(text.endsWith(entryBody) ? 1 : 0);
            });
            process.emit(signal, signal);
            expect(await exit).toBe(0);
            await closed;
        });

        it("ends after --max", async () => {
            const { exit, open, post } = await listening("--max", text.endsWith(entryBody) ? "2" : "1");
            await open(text);
            await vi.waitFor(() => {
                expect(out).toHaveLength(text.endsWith(entryBody) ? 1 : 0);
            });
            expect(await post(signed, entryBody)).toBe(200);
            expect(await exit).toBe(0);
        });
    });

    it("waits for the delivery in progress although its sender is gone", async () => {
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        reached = () => held;
        const { exit, open } = await listening("--max", "1", "--forward", handlerUrl);
        const socket = await open(`${head(entryBody.length)}${entryBody}`);
        await vi.waitFor(() => {
            expect(received).toHaveLength(1);
        });
        socket.resetAndDestroy();
        process.emit("SIGINT", "SIGINT");
        let ended = 0;
        void exit.then(() => (ended += 1));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(ended).toBe(0);
        release();
        expect(await exit).toBe(0);
        expect(out).toHaveLength(1);
    });

    it("ends although it was interrupted before it listened", async () => {
        const on = process.on.bind(process) as (event: string, listener: () => void) => NodeJS.Process;
        vi.spyOn(process, "on").mockImplementation(((event: string, listener: () => void) => {
            on(event, listener);
            if (event === "SIGHUP") process.emit("SIGINT", "SIGINT");
            return process;
        }) as typeof process.on);
        expect((await run("webhooks", "listen", "--webhook", "hook", "--port", "0")).code).toBe(0);
        expect(progress).toContain("Listening on");
    });

    it("fails, and frees the port, when a request cannot be handled", async () => {
        const { exit, post } = await listening("--port", "0");
        vi.spyOn(console, "error").mockImplementationOnce(() => {
            throw new Error("no console");
        });
        await expect(post(signed, "", "GET")).resolves.toBe(405);
        expect(await exit).toBe(1);
        await expect(post(signed, entryBody)).rejects.toThrow();
    });

    it("fails with 1 when it is interrupted once and a delivery cannot be printed", async () => {
        full = 0;
        reached = () => process.emit("SIGINT", "SIGINT");
        const { exit, post } = await listening("--forward", handlerUrl);
        expect(await post(signed, entryBody)).toBe(500);
        expect(await exit).toBe(1);
    });

    it("ends on the second interrupt although nobody reads what it printed", async () => {
        const { exit, post } = await listening();
        vi.spyOn(process.stdout, "write").mockReturnValue(false);
        const answered = post(signed, entryBody).catch(() => "cut off");
        await vi.waitFor(() => {
            expect(vi.spyOn(process.stdout, "write")).toHaveBeenCalledTimes(1);
        });
        process.emit("SIGTERM", "SIGTERM");
        process.emit("SIGTERM", "SIGTERM");
        expect(await answered).toBe("cut off");
        expect(await exit).toBe(143);
        expect(err.join("\n")).toContain("The delivery could not be printed: nothing reads the output");
    });

    it("never prints more than --max, and answers 500 to what it did not print", async () => {
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        reached = () => held;
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        const first = post(signed, entryBody);
        await vi.waitFor(() => {
            expect(received).toHaveLength(1);
        });
        expect(await post(signed, entryBody)).toBe(500);
        release();
        expect([await first, await exit]).toEqual([200, 0]);
        expect([out.length, received.length]).toEqual([1, 1]);
        expect(err.join("\n")).toContain("--max 1 was reached.");
    });

    it("gives the place of a delivery that failed to the next one", async () => {
        let attempts = 0;
        reached = () => {
            attempts += 1;
            if (attempts === 1) handler.closeAllConnections();
        };
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        expect(await post(signed, entryBody)).toBe(500);
        expect(await post(signed, entryBody)).toBe(200);
        expect(await exit).toBe(0);
        expect(out).toHaveLength(1);
    });

    it("prints the chosen fields, or the selected part, of each delivery", async () => {
        const { exit, post } = await listening("--max", "1", "--fields", "event,payload.id");
        await post(signed, entryBody);
        await exit;
        const selected = await listening("--max", "1", "--select", "payload.name");
        await selected.post(signed, entryBody);
        await selected.exit;
        expect(out).toEqual(['{"event":"NEW_TAG","payload.id":"t1"}', '"focus"']);
    });

    it("stops and fails when a delivery cannot be printed, and Clockify is told to send it again", async () => {
        full = 1;
        const { exit, post } = await listening();
        expect(await post(signed, entryBody)).toBe(200);
        expect(await post(signed, entryBody)).toBe(500);
        expect(await exit).toBe(1);
        expect(err.join("\n")).toContain("The delivery could not be printed: write EPIPE");
    });

    it.each([
        ["SIGINT" as const, 130],
        ["SIGTERM" as const, 143],
        ["SIGHUP" as const, 129],
    ])("stops on %s, which is a failure only before --max deliveries", async (signal, code) => {
        const count = () => process.listenerCount(signal);
        const before = count();
        const endless = await listening();
        process.emit(signal, signal);
        expect(await endless.exit).toBe(0);
        const waiting = await listening("--max", "2");
        expect(await waiting.post(signed, entryBody)).toBe(200);
        process.emit(signal, signal);
        expect(await waiting.exit).toBe(code);
        expect(count()).toBe(before);
    });

    it("finishes the delivery in progress when it is interrupted once", async () => {
        reached = () => void process.emit("SIGINT", "SIGINT");
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        expect(await post(signed, entryBody)).toBe(200);
        expect(await exit).toBe(0);
        expect(out).toHaveLength(1);
    });

    it("ends with the answer to the delivery in progress although its sender keeps the connection", async () => {
        let release: () => void = () => undefined;
        const held = new Promise<void>((resolve) => (release = resolve));
        reached = () => held;
        const { exit, open } = await listening("--forward", handlerUrl);
        const socket = await open(`${head(entryBody.length)}${entryBody}`);
        let answer = "";
        socket.on("data", (chunk) => (answer += String(chunk)));
        await vi.waitFor(() => {
            expect(received).toHaveLength(1);
        });
        process.emit("SIGINT", "SIGINT");
        release();
        const started = Date.now();
        expect(await exit).toBe(0);
        expect(Date.now() - started).toBeLessThan(2_000);
        await vi.waitFor(() => {
            expect(answer).toContain("HTTP/1.1 200 OK");
        });
    });

    it("gives up the delivery in progress when it is interrupted twice", async () => {
        reached = () => {
            process.emit("SIGINT", "SIGINT");
            process.emit("SIGINT", "SIGINT");
            return new Promise(() => undefined);
        };
        const { exit, post } = await listening("--max", "1", "--forward", handlerUrl);
        await expect(post(signed, entryBody)).rejects.toThrow();
        expect(await exit).toBe(130);
        expect(out).toEqual([]);
        await vi.waitFor(() => {
            expect(dropped).toBe(1);
        });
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
        ["csv", ["--webhook", "hook", "--output", "csv"], "--output csv does not apply"],
        ["a column that does not exist", ["--webhook", "hook", "--fields", "event,pay"], "Unknown --fields pay. Provide any of: event, payload, forwarded."],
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

    it.each([
        ["nothing", "\n", "read nothing"],
        ["two lines", "made-up\nsecret", "one line of printable ASCII"],
        ["a control character", "made-up\u0000secret", "one line of printable ASCII"],
        ["text a header cannot carry", "s\u00e9cret", "one line of printable ASCII"],
    ])("refuses a secret that is %s, without repeating it", async (_label, secret, message) => {
        vi.mocked(readStdin).mockResolvedValueOnce(secret);
        const { code, err: text } = await run("webhooks", "listen", "--secret-stdin");
        expect(code).toBe(2);
        expect(text).toContain(message);
        expect(text).not.toMatch(/made-up|s\u00e9cret/);
    });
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

    it("warns about an unknown part of the answer after the delivery was sent", async () => {
        const { code, err: text } = await run("--json", "--fields", "status,url.host", "webhooks", "trigger", "NEW_TAG", "--webhook", "hook", "--data", "{}", "--url", handlerUrl);
        expect({ code, received: received.length }).toEqual({ code: 0, received: 1 });
        expect(text).toContain("Unknown --fields url.host.");
    });

    it.each([
        ["listen", []],
        ["trigger", ["NEW_TAG", "--data", "{}"]],
    ])("%s does not print a secret that no header can carry", async (command, args) => {
        webhook = { id: "hook", authToken: "SIGNING-SECRET\n-AAAA" };
        const { code, out: text, err: told } = await run("--json", "webhooks", command, ...args, "--webhook", "hook");
        expect({ code, text, received }).toEqual({ code: 1, text: "", received: [] });
        expect(told).toContain("The signing secret of webhook hook does not fit into a header.");
        expect(told).not.toContain("AAAA");
    });

    it.each([
        ["an unknown event", ["NEW_THING", "--data", "{}"], "Run `clk115 webhooks events`"],
        ["no payload", ["NEW_TAG"], "--data"],
        ["a payload that is not JSON", ["NEW_TAG", "--data", "{"], "--data is not valid JSON"],
        ["a payload that is a list", ["NEW_TAG", "--data", "[]"], "must be a JSON object"],
        ["a remote URL", ["NEW_TAG", "--data", "{}", "--url", "https://example.com/"], "on localhost"],
        ["two readers of stdin", ["NEW_TAG", "--data", "-", "--secret-stdin"], "both read stdin"],
        ["a column that does not exist", ["NEW_TAG", "--data", "{}", "--webhook", "hook", "--fields", "code"], "Provide any of: ok, event, url, status."],
    ])("refuses %s", async (_label, args, message) => {
        const { code, err: text } = await run("webhooks", "trigger", ...args);
        expect({ code, received: received.length }).toEqual({ code: 2, received: 0 });
        expect(text).toContain(message);
    });
});

describe("webhooks recover", () => {
    const failed = (id: string, requestBody: string | undefined = entryBody) => ({ id, status: "FAILED", statusCode: 500, retryCount: 3, requestBody });

    it("lists what Clockify could not deliver, with the recorded payload", async () => {
        pages = [[failed("d1"), failed("d2", "not json"), { id: "d3", status: "FAILED" }]];
        const { code, out: text } = await run("--json", "webhooks", "recover", "hook");
        expect(code).toBe(0);
        expect(JSON.parse(text)).toEqual([
            { id: "d1", event: "NEW_TAG", status: "FAILED", statusCode: 500, retryCount: 3, payload: ENTRY },
            { id: "d2", event: "NEW_TAG", status: "FAILED", statusCode: 500, retryCount: 3, payload: "not json" },
            { id: "d3", event: "NEW_TAG", status: "FAILED", payload: null },
        ]);
        expect(queries).toEqual(["?page=1&size=50&statuses=FAILED"]);
    });

    // The recorded state of a webhook after many failures: webhook-redelivery.json rows[0].
    it("says that Clockify has stopped the webhook, and why", async () => {
        pages = [[failed("d1")]];
        expect((await run("--json", "webhooks", "recover", "hook")).err).toBe("");
        webhook = { ...webhook, enabled: true, deliveryEnabled: false, planEnabled: true, disabledReasons: ["DELIVERY_FAILURES"] };
        const { code, err: warned } = await run("--json", "webhooks", "recover", "hook");
        expect(code).toBe(0);
        expect(warned).toContain("Clockify sends nothing to this webhook now (DELIVERY_FAILURES).");
    });

    it.each([[], ["--forward"]])("reads the webhook once (%s)", async (...forward) => {
        pages = [[failed("d1")]];
        const { code } = await run("--json", "webhooks", "recover", "hook", ...forward.flatMap((flag) => [flag, handlerUrl]));
        expect({ code, webhookReads }).toEqual({ code: 0, webhookReads: 1 });
    });

    it("reads every page", async () => {
        pages = [[failed("d1")], [failed("d2")], [failed("d3")]];
        const { out: text } = await run("--json", "webhooks", "recover", "hook", "--fields", "id");
        expect(JSON.parse(text)).toEqual([{ id: "d1" }, { id: "d2" }, { id: "d3" }]);
        expect(queries).toHaveLength(3);
    });

    it.each([
        [2, true],
        [3, false],
        [4, false],
    ])("says when --limit %i leaves deliveries out: %s", async (limit, more) => {
        pages = [[failed("d1"), failed("d2"), failed("d3")]];
        const { code, out: text, err: warned } = await run("--json", "webhooks", "recover", "hook", "--limit", String(limit));
        expect({ code, rows: (JSON.parse(text) as unknown[]).length }).toEqual({ code: 0, rows: Math.min(limit, 3) });
        expect(warned.includes(`--limit ${limit} was reached; there are more deliveries.`)).toBe(more);
    });

    it("refuses a column that does not exist before it reads or forwards anything", async () => {
        pages = [[failed("d1")]];
        const { code, err: text } = await run("--fields", "ident", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect({ code, queries, received }).toEqual({ code: 2, queries: [], received: [] });
        expect(text).toContain("Provide any of: id, event, status, statusCode, retryCount, respondedAt, payload, forwarded.");
    });

    it("prints a column that no delivery has as empty", async () => {
        pages = [[{ id: "d1", status: "FAILED" }]];
        const { code, out: text, err: warned } = await run("--json", "--fields", "id,statusCode,forwarded", "webhooks", "recover", "hook");
        expect({ code, rows: JSON.parse(text) as unknown, warned }).toEqual({ code: 0, rows: [{ id: "d1", statusCode: null, forwarded: null }], warned: "" });
    });

    it("prints the payload in a table only when it is asked for", async () => {
        pages = [[failed("d1")]];
        expect((await run("webhooks", "recover", "hook")).out).not.toContain("focus");
        expect(await run("--fields", "id,payload", "webhooks", "recover", "hook")).toMatchObject({ code: 0, out: expect.stringContaining("focus") as unknown });
    });

    it("prints what it forwarded although a chosen part is unknown", async () => {
        pages = [[failed("d1")]];
        const { code, out: text, err: warned } = await run("--json", "--fields", "id,payload.nme", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect({ code, rows: JSON.parse(text) as unknown }).toEqual({ code: 0, rows: [{ id: "d1", "payload.nme": null }] });
        expect(warned).toContain("Unknown --fields payload.nme.");
    });

    it("prints what it forwarded before the log could not be read, and fails", async () => {
        pages = [[failed("d1")], undefined as unknown as unknown[], []];
        const { code, out: text, err: told } = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect(code).toBe(1);
        expect(JSON.parse(text)).toMatchObject([{ id: "d1", forwarded: 204 }]);
        expect(told).toContain('"status":500');
        out.length = 0;
        pages = [];
        expect(await run("--json", "webhooks", "recover", "hook")).toMatchObject({ code: 1, out: "" });
    });

    it.each([
        ["SIGINT" as const, 130],
        ["SIGTERM" as const, 143],
        ["SIGHUP" as const, 129],
    ])("finishes the delivery in progress on %s, sends no more and prints it", async (signal, code) => {
        const before = process.listenerCount(signal);
        pages = [[failed("d1"), failed("d2")]];
        reached = () => void process.emit(signal, signal);
        const result = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect({ code: result.code, received: received.length }).toEqual({ code, received: 1 });
        expect(JSON.parse(result.out)).toMatchObject([{ id: "d1", forwarded: 204 }]);
        expect(result.err).toContain("Finishing the delivery in progress.");
        expect(process.listenerCount(signal)).toBe(before);
    });

    it.each([[204, 0], [500, 1]])("ends as without the interrupt when it came during the last delivery, answered with %i", async (status, expected) => {
        pages = [[failed("d1"), failed("d2")]];
        handlerStatus = status;
        reached = () => received.length === 2 && process.emit("SIGINT", "SIGINT");
        const { code, out: text } = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect({ code, received: received.length }).toEqual({ code: expected, received: 2 });
        expect(JSON.parse(text)).toMatchObject([{ forwarded: status }, { forwarded: status }]);
    });

    it("ends at --limit as without the interrupt that came during the last delivery", async () => {
        pages = [[failed("d1"), failed("d2"), failed("d3")]];
        reached = () => received.length === 2 && process.emit("SIGINT", "SIGINT");
        const { code, err: told } = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl, "--limit", "2");
        expect({ code, received: received.length }).toEqual({ code: 0, received: 2 });
        expect(told).toContain("--limit 2 was reached; there are more deliveries.");
    });

    it("reports a log that cannot be read although it was interrupted once", async () => {
        pages = [[failed("d1")], undefined as unknown as unknown[], []];
        reached = () => process.emit("SIGINT", "SIGINT");
        const { code, out: text, err: told } = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect(code).toBe(1);
        expect(JSON.parse(text)).toMatchObject([{ id: "d1", forwarded: 204 }]);
        expect(told).toContain('"status":500');
    });

    it.each([1, 2])("gives up delivery %i of 2 on a second interrupt, and says so", async (last) => {
        pages = [[failed("d1"), failed("d2")]];
        reached = () => {
            if (received.length < last) return undefined;
            process.emit("SIGINT", "SIGINT");
            process.emit("SIGINT", "SIGINT");
            return new Promise(() => undefined);
        };
        const { code, out: text } = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect({ code, received: received.length }).toEqual({ code: 130, received: last });
        expect((JSON.parse(text) as Array<{ forwarded: unknown }>).map(({ forwarded }) => forwarded)).toEqual([
            ...Array.from({ length: last - 1 }, () => 204),
            expect.stringContaining("Could not reach"),
        ]);
    });

    it("prints nothing when it is interrupted before the first delivery", async () => {
        pages = [[failed("d1")]];
        listed = () => process.emit("SIGINT", "SIGINT");
        const { code } = await run("--json", "webhooks", "recover", "hook", "--forward", handlerUrl);
        expect({ code, out, received }).toEqual({ code: 130, out: [], received: [] });
    });

    it("exits with the signal's code when the interrupt ends the listing itself", async () => {
        const slow: Services = {
            ...services,
            buildClient: () =>
                createClockifyClient({
                    apiKey: "k",
                    fetch: (input, init) => {
                        const { signal } = new Request(input, init);
                        process.emit("SIGTERM", "SIGTERM");
                        process.emit("SIGTERM", "SIGTERM");
                        return new Promise((_resolve, reject) => {
                            if (signal.aborted) reject(signal.reason as Error);
                            signal.addEventListener("abort", () => {
                                reject(signal.reason as Error);
                            });
                        });
                    },
                }),
        };
        expect(await main(["node", "clk115", "--json", "webhooks", "recover", "hook"], slow)).toBe(143);
        expect(out).toEqual([]);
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
