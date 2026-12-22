import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ClockifyApiError, createClockifyClient } from "@apet97/clockify115-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "../src/commands/types.js";
import { main } from "../src/index.js";

const waits: number[] = [];
let holdWaits = false;

vi.mock("node:timers/promises", async (original) => ({
    ...(await original()),
    setTimeout: (ms: number, _value: unknown, { signal }: { signal: AbortSignal }) => {
        if (signal.aborted) return Promise.reject(signal.reason as Error);
        waits.push(ms);
        if (!holdWaits) return Promise.resolve();
        return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => {
                reject(signal.reason as Error);
            });
        });
    },
}));

let dir: string;
let sent: string[];
let answer: (name: string, signal: AbortSignal, url: string) => Response | Promise<Response>;
let out: string[];
let err: string[];
let full: number;

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "clk115-"));
    sent = [];
    out = [];
    err = [];
    waits.length = 0;
    holdWaits = false;
    full = Infinity;
    answer = (name) => Response.json({ id: `id-${name}`, name });
    vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: (err?: Error) => void) => {
        const fits = out.length < full;
        if (fits) out.push(line.replace(/\n$/, ""));
        setImmediate(() => {
            done(fits ? undefined : new Error("write EPIPE"));
        });
        return fits;
    }) as typeof process.stdout.write);
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
});

afterEach(() => {
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
});

const services: Services = {
    loadConfig: () => ({ workspaceId: "w" }),
    buildClient: () =>
        createClockifyClient({
            apiKey: "k",
            fetch: async (input, init) => {
                const request = new Request(input, init);
                const text = await request.text();
                const name = text === "" ? "read" : (JSON.parse(text) as { name: string }).name;
                sent.push(name);
                return answer(name, request.signal, request.url);
            },
        }),
};

const tag = (name: string, id?: string) => ({ operation: "tags.create", body: { name }, ...(id && { id }) });

async function run(rows: ReadonlyArray<object | string>, ...args: string[]) {
    const source = path.join(dir, "rows.ndjson");
    writeFileSync(source, rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n"));
    const code = await main(["node", "clk115", ...args, "batch", `@${source}`], services);
    return { code, err: err.join("\n") };
}

const results = () => out.map((line) => JSON.parse(line) as { index: number; outcome: string });
const outcomes = () => results().map(({ index, outcome }) => [index, outcome]);

async function batch(rows: ReadonlyArray<object | string>, ...options: string[]) {
    const source = path.join(dir, "rows.ndjson");
    writeFileSync(source, rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n"));
    const code = await main(["node", "clk115", "batch", `@${source}`, ...options], services);
    return { code, err: err.join("\n") };
}

describe("a valid batch", () => {
    it("sends every row once, in order, and answers one line each", async () => {
        const { code } = await batch([tag("a", "row-a"), "", { operation: "tags.list", query: { page: 1 } }, tag("b")]);
        expect(code).toBe(0);
        expect(sent).toEqual(["a", "read", "b"]);
        expect(results()).toEqual([
            { index: 0, id: "row-a", operation: "tags.create", outcome: "ok", data: { id: "id-a", name: "a" } },
            { index: 1, operation: "tags.list", outcome: "ok", data: { id: "id-read", name: "read" } },
            { index: 2, operation: "tags.create", outcome: "ok", data: { id: "id-b", name: "b" } },
        ]);
    });

    it("reports an answer without a body as null", async () => {
        answer = () => new Response(null, { status: 204 });
        await batch([{ operation: "webhooks.delete", path: { webhookId: "h" } }]);
        expect(results()).toEqual([{ index: 0, operation: "webhooks.delete", outcome: "ok", data: null }]);
    });

    it("prints one document with --json", async () => {
        const { code } = await run([tag("a"), tag("b")], "--json");
        expect(code).toBe(0);
        expect(JSON.parse(out.join("\n"))).toHaveLength(2);
    });

    it("prints a table of results with --output csv", async () => {
        await run([tag("a")], "--output", "csv", "--fields", "index,outcome,data.id");
        expect(out).toEqual(["index,outcome,data.id", "0,ok,id-a"]);
    });

    it.each([["table"], ["ndjson"], ["json"], ["csv"]])("warns once about a field that no answer has, and still succeeds: %s", async (mode) => {
        const { code } = await run([tag("a")], "--output", mode, "--fields", "index,data.nme");
        expect(code).toBe(0);
        expect(sent).toEqual(["a"]);
        expect(err).toEqual(["WARN Unknown --fields data.nme. Provide any of: index, id, operation, outcome, data, error, code, retryAfterSeconds, recovery."]);
        expect(out.join("\n")).toMatch(/0/);
    });

    it("does not warn about a column that no row has", async () => {
        const { code, err: text } = await run([tag("a")], "--fields", "index,id,error,recovery");
        expect({ code, out, text }).toEqual({ code: 0, out: ['{"index":0,"id":null,"error":null,"recovery":null}'], text: "" });
    });

    it("warns once about a selected path that no row has", async () => {
        const { code, err: text } = await run([tag("a"), tag("b")], "--output", "ndjson", "--select", "data.nme");
        expect({ code, out, text }).toEqual({
            code: 0,
            out: ["null", "null"],
            text: "WARN Unknown --select data.nme. Provide any of: index, id, operation, outcome, data, error, code, retryAfterSeconds, recovery.",
        });
    });

    it.each(["application/json", "text/plain", "text/json", "application/octet-stream"])("never prints the signing token of a webhook: %s", async (type) => {
        const body = JSON.stringify({ id: "h", authToken: "the-token", nested: [{ authToken: "the-token" }] });
        answer = () => new Response(body, { headers: { "content-type": type } });
        await batch([{ operation: "webhooks.get", path: { webhookId: "h" } }]);
        expect(results()).toEqual([{ index: 0, operation: "webhooks.get", outcome: "ok", data: { id: "h", nested: [{}] } }]);
    });

    it("decodes an answer that is JSON where a file was possible", async () => {
        answer = () => Response.json({ id: "r" });
        await batch([{ operation: "sharedReports.view", path: { sharedReportId: "r" } }]);
        expect(results()).toMatchObject([{ outcome: "ok", data: { id: "r" } }]);
    });

    it("fails a row whose answer turns out to be a file", async () => {
        answer = () => new Response(new Uint8Array([0xff, 0xd8]), { headers: { "content-type": "application/pdf" } });
        const { code } = await batch([{ operation: "sharedReports.view", path: { sharedReportId: "r" } }]);
        expect(code).toBe(1);
        expect(results()).toEqual([
            { index: 0, operation: "sharedReports.view", outcome: "failed", error: expect.stringContaining("--output-file") as unknown, code: "error" },
        ]);
    });

    it("keeps at most --concurrency requests in flight", async () => {
        let flying = 0;
        let most = 0;
        answer = async (name) => {
            most = Math.max(most, (flying += 1));
            await new Promise((resolve) => setTimeout(resolve, 5));
            flying -= 1;
            return Response.json({ id: name });
        };
        const { code } = await batch(["a", "b", "c", "d", "e", "f"].map((name) => tag(name)), "--concurrency", "3");
        expect(code).toBe(0);
        expect(most).toBe(3);
        expect(outcomes().map(([index]) => index).sort()).toEqual([0, 1, 2, 3, 4, 5]);
    });
});

describe("an invalid batch", () => {
    it.each([
        ["a row that is not JSON", "{", "line 2: "],
        ["a row that is not an object", "[]", "line 2: not a JSON object"],
        ["a row without an operation", {}, "line 2: operation is missing"],
        ["an unknown operation", { operation: "tags.add" }, 'line 2: Unknown operation "tags.add"'],
        ["an unknown key", { operation: "tags.list", params: {} }, "line 2: unknown key params"],
        ["an id that is not text", { operation: "tags.list", id: 1 }, "line 2: id is not a string"],
        ["input that breaks the schema", { operation: "tags.create", body: {} }, "line 2: body.name is missing"],
        ["a missing path parameter", { operation: "tags.delete" }, "line 2: path.tagId is missing"],
        ["an answer that is a file", { operation: "expenses.downloadReceipt", path: { expenseId: "e", fileId: "f" } }, "line 2: The response is a file"],
    ])("with %s sends nothing", async (_label, row, message) => {
        const { code, err: text } = await batch([tag("a"), row, tag("b")]);
        expect(code).toBe(2);
        expect(text).toContain(message);
        expect(text).toContain("Nothing was sent");
        expect(sent).toEqual([]);
    });

    it("lists every problem, up to 20", async () => {
        const { err: text } = await batch(Array.from({ length: 22 }, () => ({})));
        expect(text.match(/operation is missing/g)).toHaveLength(20);
        expect(text).toContain("(and 2 more)");
    });

    it.each([
        ["no rows", [], [], "has no rows"],
        ["more rows than --max-requests", [tag("a"), tag("b")], ["--max-requests", "1"], "pass --max-requests 2"],
        ["too much concurrency", [tag("a")], ["--concurrency", "9"], "at most 8"],
    ])("is refused with %s", async (_label, rows, options, message) => {
        const { code, err: text } = await batch(rows, ...options);
        expect({ code, sent }).toEqual({ code: 2, sent: [] });
        expect(text).toContain(message);
    });

    it.each([
        [[], "outcom", "index, id, operation, outcome, data, error, code, retryAfterSeconds, recovery"],
        [["--dry-run"], "outcome", "index, id, operation, effect, method, path, query, body, dryRun"],
    ])("is refused when --fields names no column: %j", async (options, field, columns) => {
        const source = path.join(dir, "rows.ndjson");
        writeFileSync(source, JSON.stringify(tag("a")));
        const code = await main(["node", "clk115", "--fields", `index,${field}`, "batch", `@${source}`, ...options], services);
        expect({ code, sent, out }).toEqual({ code: 2, sent: [], out: [] });
        expect(err.join("\n")).toContain(`Unknown --fields ${field}. Provide any of: ${columns}.`);
    });

    it.each([[[]], [[""]], [[" "]], [["3".repeat(24), ""]]])("is refused before any request when a required ID list is %j", async (ids) => {
        const row = { operation: "timeEntries.deleteMany", path: { userId: "2".repeat(24) }, query: { "time-entry-ids": ids } };
        const { code } = await batch([tag("a"), row]);
        expect({ code, sent }).toEqual({ code: 2, sent: [] });
        expect(err.join("\n")).toContain("query.time-entry-ids needs at least one value, and none may be blank");
    });

    it("is refused when the source is neither a file nor stdin", async () => {
        expect(await main(["node", "clk115", "batch", "rows.ndjson"], services)).toBe(2);
        expect(err.join("\n")).toContain("as @file or - for stdin");
    });
});

describe("a failing row", () => {
    const failing = (status: number) => (name: string) =>
        name === "bad" ? Response.json({ message: "no" }, { status }) : Response.json({ id: name });

    it("stops the batch and names the rows that were not sent", async () => {
        answer = failing(400);
        const { code, err: text } = await batch([tag("a"), tag("bad"), tag("b"), tag("c")]);
        expect(code).toBe(1);
        expect(sent).toEqual(["a", "bad"]);
        expect(outcomes()).toEqual([[0, "ok"], [1, "unknown"], [2, "skipped"], [3, "skipped"]]);
        expect(text).toContain("1 ok, 1 unknown, 2 skipped");
    });

    it("stops later writes after a 400 reply even with --on-error continue: the reply proves nothing (AM-4)", async () => {
        answer = failing(400);
        const { code } = await batch([tag("bad"), tag("b")], "--on-error", "continue");
        expect(code).toBe(1);
        expect(sent).toEqual(["bad"]);
        expect(outcomes()).toEqual([[0, "unknown"], [1, "skipped"]]);
    });

    it("passes over a failed read with --on-error continue", async () => {
        answer = (name) => name === "read" ? Response.json({ message: "no" }, { status: 400 }) : Response.json({ id: name });
        const { code } = await batch([{ operation: "tags.list" }, tag("b")], "--on-error", "continue");
        expect(code).toBe(1);
        expect(outcomes()).toEqual([[0, "failed"], [1, "ok"]]);
    });

    it.each([500, 503])("with an unknown outcome (%s) stops the batch in both modes and is not retried", async (status) => {
        answer = failing(status);
        const { code } = await batch([tag("bad"), tag("b")], "--on-error", "continue");
        expect(code).toBe(1);
        expect(sent).toEqual(["bad"]);
        expect(results()[0]).toMatchObject({ outcome: "unknown", recovery: expect.stringContaining("Read the record back") as unknown });
        expect(outcomes()[1]).toEqual([1, "skipped"]);
    });

    it("that lost its connection has an unknown outcome", async () => {
        answer = () => Promise.reject(new TypeError("socket hang up"));
        await batch([tag("bad"), tag("b")]);
        expect(outcomes()).toEqual([[0, "unknown"], [1, "skipped"]]);
    });

    it("that only reads is a failure, never an unknown outcome", async () => {
        answer = () => Response.json({ message: "no" }, { status: 500 });
        await batch([{ operation: "tags.list" }, tag("b")]);
        expect(outcomes()).toEqual([[0, "failed"], [1, "skipped"]]);
        expect(sent).toEqual(["read"]);
    });

    it("that replaces or deletes a record is not sent again either", async () => {
        answer = () => Response.json({ message: "no" }, { status: 503 });
        await batch([{ operation: "tags.delete", path: { tagId: "t" } }]);
        expect({ sent, outcomes: outcomes() }).toEqual({ sent: ["read"], outcomes: [[0, "unknown"]] });
    });
});

const limited = (retryAfter?: string) =>
    Response.json({ code: 429, message: "Too many requests!" }, {
        status: 429, headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter },
    });

describe("a rate limit", () => {
    it.each([
        ["a create with no ID", () => Response.json({}, { status: 201 })],
        ["a create with a blank ID", () => Response.json({ id: "  " }, { status: 201 })],
        ["a 201 stream reporting a false 429", () => new Response(new ReadableStream({
            start(stream) {
                stream.error(new ClockifyApiError({ statusCode: 429, body: { message: "Too many requests!" } }));
            },
        }), { status: 201 })],
        ["a bodyless 429", () => new Response(null, { status: 429 })],
        ["a proxy 429", () => Response.json({ message: "Rate exceeded" }, { status: 429 })],
    ])("stops a tags.create batch after %s without a second send (AM-4)", async (_, refusal) => {
        answer = refusal;
        const { code } = await batch([tag("bad"), tag("b")], "--on-error", "continue");
        expect({ code, sent, waits }).toEqual({ code: 1, sent: ["bad"], waits: [] });
        expect(outcomes()).toEqual([[0, "unknown"], [1, "skipped"]]);
    });

    const clockifyLimits = [
        ["API keys", () => limited("0")],
        ["add-ons", () => Response.json({ message: "Too many requests" }, { status: 429, headers: { "Retry-After": "0" } })],
    ] as const;

    it.each(clockifyLimits)("sends a tags.create again after Clockify's own 429 for %s, which applied nothing", async (_, refusal) => {
        let refusals = 1;
        answer = (name) => refusals-- > 0 ? refusal() : Response.json({ id: name });
        const { code } = await batch([tag("bad"), tag("b")]);
        expect({ code, sent }).toEqual({ code: 0, sent: ["bad", "bad", "b"] });
        expect(outcomes()).toEqual([[0, "ok"], [1, "ok"]]);
    });

    it.each(clockifyLimits)("rejects a tags.create Clockify refused for %s on every send, and stops the batch", async (_, refusal) => {
        answer = refusal;
        const { code } = await batch([tag("bad"), tag("b")], "--on-error", "continue");
        expect({ code, sent: sent.length, waits }).toEqual({ code: 1, sent: 11, waits: [] });
        expect(outcomes()).toEqual([[0, "rejected"], [1, "skipped"]]);
        expect(results()[0]).toMatchObject({ code: "rate_limited_retry_after", retryAfterSeconds: 0 });
    });

    const start = "2026-12-01T12:00:00Z", end = "2026-12-01T13:00:00Z", path = { userId: "u" };

    it.each([
        ["timeEntries.create", { body: { start } }, "running timer"],
        ["timeEntries.createForUser", { path, body: { start } }, "running timer"],
        ["timeEntries.updateForUser", { path, body: { end } }, "running timer"],
        ["invoiceItems.delete", { path: { invoiceId: "i", order: 2 } }, "invoice line"],
    ])("rejects %s at the first refusal, because it does not name the record that it changes, and goes on", async (operation, input, record) => {
        answer = () => sent.length === 1 ? limited("0") : Response.json({ id: "b" });
        const { code } = await batch([{ operation, ...input }, tag("b")], "--on-error", "continue");
        expect({ code, sent: sent.length, waits }).toEqual({ code: 1, sent: 2, waits: [] });
        expect(outcomes()).toEqual([[0, "rejected"], [1, "ok"]]);
        expect(results()[0]).toMatchObject({ recovery: expect.stringContaining(`Nothing was applied. The ${record} can be another one now, so read it again`) as string });
    });

    describe("and the deletes of lines of one invoice", () => {
        const deleteLine = (invoiceId: string, order: number) => ({ operation: "invoiceItems.delete", path: { invoiceId, order } });
        const refusedConnection = Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" });
        const notApplied = {
            outcome: "rejected",
            code: "conflict",
            error: "An earlier delete of a line of this invoice was not applied or has an unknown outcome, so this line number can name another line.",
            recovery: "Read the invoice, then delete the line by the number that it has now.",
        };
        let lines: Record<string, string[]>;

        /** Answers the first request with `first`, and does what each other request asks. */
        const invoices = (first?: () => Response | Promise<Response>) => {
            lines = { i: ["A", "B", "C", "D"], j: ["A", "B", "C", "D"] };
            answer = async (name, _signal, url) => {
                const isFirst = sent.length === 1;
                if (isFirst) await new Promise(setImmediate);
                if (isFirst && first) return first();
                const [, invoice, order] = /invoices\/(\w+)\/items\/(\d+)$/.exec(url) ?? [];
                if (invoice) lines[invoice]!.splice(Number(order) - 1, 1);
                return Response.json({ id: name });
            };
        };

        it.each([
            ["that Clockify refuses", () => limited("0"), "1"],
            ["that Clockify refuses", () => limited("0"), "2"],
            ["whose connection is refused", () => Promise.reject(new TypeError("fetch failed", { cause: refusedConnection })), "1"],
        ])("sends none after one %s, and goes on with the other rows (%#)", async (_, first, concurrency) => {
            invoices(first);
            const rows = [deleteLine("i", 2), deleteLine("i", 3), deleteLine("j", 2), deleteLine("i", 1), deleteLine("j", 3), tag("b")];
            const { code } = await batch(rows, "--on-error", "continue", "--concurrency", concurrency);
            expect(code).toBe(1);
            expect(lines).toEqual({ i: ["A", "B", "C", "D"], j: ["A", "C"] });
            expect(outcomes().sort()).toEqual([[0, "rejected"], [1, "rejected"], [2, "ok"], [3, "rejected"], [4, "ok"], [5, "ok"]]);
            for (const index of [1, 3]) expect(results().find((row) => row.index === index)).toMatchObject(notApplied);
        });

        it.each(["stop", "continue"])("says why it sends none after one with an unknown result (--on-error %s)", async (action) => {
            invoices(() => Response.json({ message: "no" }, { status: 500 }));
            await batch([deleteLine("i", 2), deleteLine("i", 3), deleteLine("j", 2)], "--on-error", action);
            expect(lines).toEqual({ i: ["A", "B", "C", "D"], j: ["A", "B", "C", "D"] });
            expect(outcomes()).toEqual([[0, "unknown"], [1, "rejected"], [2, "skipped"]]);
            expect(results()[1]).toMatchObject(notApplied);
        });

        it("sends them one by one in the order of the rows, also with --concurrency 2", async () => {
            invoices();
            const { code } = await batch([deleteLine("i", 2), deleteLine("i", 3)], "--concurrency", "2");
            expect({ code, lines: lines.i }).toEqual({ code: 0, lines: ["A", "C"] });
        });
    });

    it("lets another write wait and send itself again when it rejects a timer start at the first refusal", async () => {
        answer = (name) => name === "a" && sent.filter((other) => other === "a").length > 1 ? Response.json({ id: "a" }) : limited(name === "a" ? "0.3" : "0");
        await batch([tag("a"), { operation: "timeEntries.create", body: { start } }], "--on-error", "continue", "--concurrency", "2");
        expect(outcomes().sort()).toEqual([[0, "ok"], [1, "rejected"]]);
        expect(sent).toHaveLength(3);
    });

    it("sends a time entry with an end again: it is no timer", async () => {
        answer = () => sent.length === 1 ? limited("0") : Response.json({ id: "entry" });
        const { code } = await batch([{ operation: "timeEntries.create", body: { start, end } }]);
        expect({ code, sent: sent.length }).toEqual({ code: 0, sent: 2 });
    });

    it("can retry a read after a bodyless 429", async () => {
        answer = () => sent.length === 1 ? new Response(null, { status: 429 }) : Response.json([]);
        const { code } = await batch([{ operation: "tags.list" }]);
        expect({ code, sent, waits }).toEqual({ code: 0, sent: ["read", "read"], waits: [1000] });
    });

    // Only a read waits out a rate limit. Its row is sent as "read".
    const list = { operation: "tags.list" };
    const refusing = (times: number, retryAfter?: string) => {
        let left = times;
        answer = (sentName) =>
            sentName === "read" && left-- > 0 ? limited(retryAfter) : sentName === "read" ? Response.json([]) : Response.json({ id: sentName });
    };

    it("of a read is waited out, and the row is sent again", async () => {
        refusing(3, "2");
        const { code } = await batch([list, tag("b")]);
        expect({ code, sent, waits }).toEqual({ code: 0, sent: ["read", "read", "read", "read", "b"], waits: [2000, 2000, 2000] });
        expect(outcomes()).toEqual([[0, "ok"], [1, "ok"]]);
    });

    it("without a Retry-After backs off from a second", async () => {
        refusing(3);
        expect((await batch([list])).code).toBe(0);
        expect(waits).toEqual([1000, 2000, 4000]);
    });

    it.each(["stop", "continue"])("that outlasts three waits stops the batch with --on-error %s", async (action) => {
        refusing(9, "1.5");
        const { code } = await batch([list, tag("b")], "--on-error", action);
        expect({ code, sent }).toEqual({ code: 1, sent: ["read", "read", "read", "read"] });
        expect(results()).toMatchObject([
            { index: 0, outcome: "failed", code: "rate_limited_retry_after", retryAfterSeconds: 2 },
            { index: 1, outcome: "skipped" },
        ]);
    });

    it.each([["60", [60_000], 2], ["61", [], 1]] as const)("of %s s is waited out only up to a minute", async (seconds, expected, sends) => {
        refusing(1, seconds);
        await batch([list, tag("b")], "--on-error", "continue");
        expect({ sent: sent.filter((name) => name === "read").length, waits }).toEqual({ sent: sends, waits: expected });
    });

    it("longer than a minute is not waited out", async () => {
        refusing(1, "61");
        await batch([list, tag("b")], "--on-error", "continue");
        expect({ sent, waits }).toEqual({ sent: ["read"], waits: [] });
        expect(results()).toMatchObject([{ outcome: "failed", retryAfterSeconds: 61 }, { outcome: "skipped" }]);
    });

    it("of a minute is waited out, and counts for one row only", async () => {
        answer = () => [1, 3].includes(sent.length) ? limited("60") : Response.json([]);
        expect((await batch([list, list])).code).toBe(0);
        expect({ sent, waits }).toEqual({ sent: ["read", "read", "read", "read"], waits: [60_000, 60_000] });
    });

    it("of a read is a failure", async () => {
        answer = () => limited("61");
        await batch([{ operation: "tags.list" }]);
        expect(results()).toMatchObject([{ outcome: "failed", code: "rate_limited_retry_after" }]);
    });

    it("does not hold up a batch that stopped", async () => {
        holdWaits = true;
        answer = async (name) => {
            if (name === "read") return limited("1");
            await vi.waitFor(() => {
                expect(waits).toEqual([1000]);
            });
            return Response.json({}, { status: 500 });
        };
        const { code } = await batch([list, tag("b"), tag("c")], "--concurrency", "2", "--on-error", "continue");
        expect({ code, sent }).toEqual({ code: 1, sent: ["read", "b"] });
        expect(outcomes().sort()).toEqual([[0, "failed"], [1, "unknown"], [2, "skipped"]]);
    });

    it("answered after the batch stopped is not waited out", async () => {
        answer = async (name) => {
            if (name === "b") return Response.json({}, { status: 500 });
            await vi.waitFor(() => {
                expect(outcomes()).toContainEqual([1, "unknown"]);
            });
            return limited("1");
        };
        await batch([tag("a"), tag("b")], "--concurrency", "2");
        expect({ sent, waits }).toEqual({ sent: ["a", "b"], waits: [] });
    });
});

describe("an interrupted batch", () => {
    const interrupting = (interrupt: () => unknown) => {
        answer = async (name) => {
            if (name === "a") interrupt();
            await Promise.resolve();
            return Response.json({ id: name });
        };
    };
    const listeners = () => (["SIGINT", "SIGTERM", "SIGHUP"] as const).map((signal) => process.listenerCount(signal));

    it.each([
        ["SIGINT" as const, 130],
        ["SIGTERM" as const, 143],
        ["SIGHUP" as const, 129],
    ])("lets the requests in flight finish and reports every row: %s", async (signal, expected) => {
        const before = listeners();
        interrupting(() => process.emit(signal, signal));
        const { code, err: text } = await batch([tag("a"), tag("b"), tag("c")], "--on-error", "continue");
        expect({ code, sent }).toEqual({ code: expected, sent: ["a"] });
        expect(outcomes()).toEqual([[0, "ok"], [1, "skipped"], [2, "skipped"]]);
        expect(text).toContain("1 ok, 2 skipped");
        expect(listeners()).toEqual(before);
    });

    it("says that it waits", async () => {
        interrupting(() => process.emit("SIGINT", "SIGINT"));
        expect((await batch([tag("a"), tag("b")])).err).toContain("Waiting for the requests in flight.");
    });

    it("prints the document with --json", async () => {
        interrupting(() => process.emit("SIGINT", "SIGINT"));
        const { code } = await run([tag("a"), tag("b")], "--json");
        expect(code).toBe(130);
        expect(JSON.parse(out.join("\n"))).toMatchObject([{ outcome: "ok" }, { outcome: "skipped" }]);
    });

    it("ends a wait for a rate limit without sending the row again", async () => {
        holdWaits = true;
        answer = () => {
            setTimeout(() => process.emit("SIGINT", "SIGINT"), 5);
            return limited("60");
        };
        const { code } = await batch([{ operation: "tags.list" }, tag("b")], "--on-error", "continue");
        expect({ code, sent }).toEqual({ code: 130, sent: ["read"] });
        expect(outcomes()).toEqual([[0, "failed"], [1, "skipped"]]);
    });

    it.each([["SIGINT" as const, 130], ["SIGTERM" as const, 143]])("has the code of %s when it ends the wait of the last row", async (signal, expected) => {
        holdWaits = true;
        answer = () => {
            setTimeout(() => process.emit(signal, signal), 5);
            return limited("60");
        };
        expect((await batch([{ operation: "tags.list" }])).code).toBe(expected);
        expect(outcomes()).toEqual([[0, "failed"]]);
    });

    it("whose last row is refused anyway fails as without the interrupt", async () => {
        answer = () => {
            process.emit("SIGINT", "SIGINT");
            return Response.json({ message: "no" }, { status: 400 });
        };
        expect((await batch([tag("a")])).code).toBe(1);
        expect(outcomes()).toEqual([[0, "unknown"]]);
    });

    it.each([
        ["skipped the other rows", (name: string) => Response.json({}, { status: name === "a" ? 400 : 200 }), []],
        ["ended the wait of another row", async (name: string) => {
            if (name === "read") return limited("60");
            await vi.waitFor(() => {
                expect(waits).toEqual([60_000]);
            });
            return Response.json({}, { status: 500 });
        }, ["--concurrency", "2"]],
    ])("fails as without the interrupt when a failure had already %s", async (label, respond, options) => {
        holdWaits = true;
        answer = respond;
        vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: () => void) => {
            if (out.push(line) === 1) process.emit("SIGINT", "SIGINT");
            setImmediate(done);
            return true;
        }) as typeof process.stdout.write);
        const first = label === "ended the wait of another row" ? { operation: "tags.list" } : tag("a");
        const { code } = await batch([first, tag("b"), tag("c")], ...options);
        expect({ code, lines: out.length }).toEqual({ code: 1, lines: 3 });
    });

    it.each([
        ["ndjson", ["SIGINT", "SIGINT"] as const, 130, [[0, "ok"], [1, "skipped"]]],
        ["ndjson", ["SIGTERM", "SIGINT"] as const, 143, [[0, "ok"], [1, "skipped"]]],
        ["json", ["SIGINT", "SIGINT"] as const, 130, [[0, "ok"], [1, "ok"]]],
    ])("ends on the second interrupt although nobody reads its output: %s, %s", async (mode, signals, expected, reported) => {
        const write = vi.spyOn(process.stdout, "write").mockReturnValue(false);
        const ended = run([tag("a"), tag("b")], "--output", mode);
        await vi.waitFor(() => {
            expect(write).toHaveBeenCalledTimes(1);
        });
        for (const signal of signals) process.emit(signal, signal);
        const { code, err: text } = await ended;
        expect(code).toBe(expected);
        expect(text).toContain("The output could not be written. Every result:");
        const rows = err.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { index: number; outcome: string });
        expect(rows.map(({ index, outcome }) => [index, outcome])).toEqual(reported);
        expect(write).toHaveBeenCalledTimes(1);
    });

    it("waits for a reader that is only slow when it is interrupted once", async () => {
        const write = vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: () => void) => {
            out.push(line.trim());
            setTimeout(done, 1100);
            return false;
        }) as typeof process.stdout.write);
        const ended = batch([tag("a"), tag("b")]);
        await vi.waitFor(() => {
            expect(write).toHaveBeenCalledTimes(1);
        });
        process.emit("SIGINT", "SIGINT");
        expect(await ended).toMatchObject({ code: 130, err: expect.not.stringContaining("could not be written") as unknown });
        expect(outcomes()).toEqual([[0, "ok"], [1, "skipped"]]);
    });

    it("whose rows had all been answered is a success", async () => {
        interrupting(() => process.emit("SIGINT", "SIGINT"));
        expect((await batch([tag("a")])).code).toBe(0);
    });

    const hanging = (interrupt: () => void) => {
        answer = (_name, signal) =>
            new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => {
                    reject(signal.reason as Error);
                });
                interrupt();
            });
    };

    it.each([
        ["SIGINT" as const, "SIGINT" as const, 130],
        ["SIGINT" as const, "SIGTERM" as const, 130],
        ["SIGHUP" as const, "SIGINT" as const, 129],
    ])("gives up the requests in flight on a second interrupt: %s, then %s", async (first, second, expected) => {
        const before = listeners();
        let afterwards: number[] = [];
        hanging(() => {
            if (sent.length < 2) return;
            process.emit(first, first);
            process.emit(second, second);
            afterwards = listeners();
        });
        const rows = [{ operation: "tags.list" }, tag("a"), tag("b")];
        const { code, err: text } = await batch(rows, "--concurrency", "2", "--on-error", "continue");
        expect({ code, sent }).toEqual({ code: expected, sent: ["read", "a"] });
        expect(results().sort((a, b) => a.index - b.index)).toMatchObject([
            { outcome: "failed" },
            { outcome: "unknown", recovery: expect.stringContaining("Read the record back") as unknown },
            { outcome: "skipped" },
        ]);
        expect(text).toContain("1 unknown, 1 failed, 1 skipped");
        expect([afterwards, listeners()]).toEqual([before, before]);
    });

    it("does not take a closing terminal for a second interrupt", async () => {
        interrupting(() => {
            process.emit("SIGINT", "SIGINT");
            process.emit("SIGHUP", "SIGHUP");
        });
        expect((await batch([tag("a"), tag("b")])).code).toBe(130);
        expect(outcomes()).toEqual([[0, "ok"], [1, "skipped"]]);
    });

    it("still prints to a reader that is only slow after the second interrupt", async () => {
        vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: () => void) => {
            out.push(line.trim());
            setTimeout(done, 200);
            return false;
        }) as typeof process.stdout.write);
        hanging(() => {
            process.emit("SIGINT", "SIGINT");
            process.emit("SIGINT", "SIGINT");
        });
        expect(await batch([tag("a"), tag("b")])).toMatchObject({ code: 130, err: expect.not.stringContaining("could not be written") as unknown });
        expect(outcomes()).toEqual([[0, "unknown"], [1, "skipped"]]);
    });

    it("has the interrupt's exit code even when the request given up was the last row", async () => {
        hanging(() => {
            process.emit("SIGINT", "SIGINT");
            process.emit("SIGINT", "SIGINT");
        });
        expect((await batch([tag("a")])).code).toBe(130);
        expect(outcomes()).toEqual([[0, "unknown"]]);
    });
});

describe("an output that cannot be written", () => {
    const reported = () =>
        err.filter((line) => line.startsWith("{")).map((line) => JSON.parse(line) as { index: number; outcome: string; data?: unknown });

    it.each([0, 1])("after %i lines stops the batch, and every result goes to stderr", async (lines) => {
        full = lines;
        const { code, err: text } = await batch([tag("a"), tag("b"), tag("c")], "--on-error", "continue");
        expect({ code, sent, printed: out.length }).toEqual({ code: 1, sent: ["a", "b"].slice(0, lines + 1), printed: lines });
        expect(text).toContain("The output could not be written. Every result:");
        expect(reported().map(({ index, outcome }) => [index, outcome])).toEqual(
            [[0, "ok"], [1, "ok"], [2, "ok"]].map(([index, ok]) => [index, Number(index) <= lines ? ok : "skipped"]),
        );
        expect(reported()[0]).toMatchObject({ data: { id: "id-a" } });
    });

    it.each(["json", "csv"])("after the last row is a failure that still names every result: %s", async (mode) => {
        full = 0;
        const { code } = await run([tag("a"), tag("b")], "--output", mode);
        expect({ code, sent }).toEqual({ code: 1, sent: ["a", "b"] });
        expect(reported().map(({ outcome }) => outcome)).toEqual(["ok", "ok"]);
    });

    it("waits for one line before it starts the next row", async () => {
        const order: string[] = [];
        vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done: () => void) => {
            setTimeout(() => {
                order.push(`printed ${(JSON.parse(line) as { index: number }).index}`);
                done();
            }, 5);
            return true;
        }) as typeof process.stdout.write);
        answer = (name) => {
            order.push(`sent ${name}`);
            return Response.json({ id: name });
        };
        await batch([tag("a"), tag("b")]);
        expect(order).toEqual(["sent a", "printed 0", "sent b", "printed 1"]);
    });
});

describe("a dry run", () => {
    it("prints each request and needs no client", async () => {
        const buildClient = vi.fn<Services["buildClient"]>();
        const source = path.join(dir, "rows.ndjson");
        writeFileSync(source, JSON.stringify(tag("a", "row-a")));
        const code = await main(["node", "clk115", "batch", `@${source}`, "--dry-run"], { ...services, buildClient });
        expect(code).toBe(0);
        expect(buildClient).not.toHaveBeenCalled();
        expect(results()).toEqual([
            {
                index: 0,
                id: "row-a",
                operation: "tags.create",
                effect: "business_write",
                method: "POST",
                path: "/workspaces/w/tags",
                body: { name: "a" },
                dryRun: true,
            },
        ]);
    });

    it("prints one document with --json and one sheet with --output csv", async () => {
        const source = path.join(dir, "rows.ndjson");
        writeFileSync(source, [tag("a"), tag("b")].map((row) => JSON.stringify(row)).join("\n"));
        const dryRun = (...options: string[]) => main(["node", "clk115", ...options, "--fields", "index,path", "batch", `@${source}`, "--dry-run"], services);
        expect(await dryRun("--json")).toBe(0);
        expect(JSON.parse(out.join("\n"))).toEqual([0, 1].map((index) => ({ index, path: "/workspaces/w/tags" })));
        out.length = 0;
        expect(await dryRun("--output", "csv")).toBe(0);
        expect(out.join("\n").split("\n")).toEqual(["index,path", "0,/workspaces/w/tags", "1,/workspaces/w/tags"]);
        expect(sent).toEqual([]);
    });

    it("warns about an unknown part of a request, in every form", async () => {
        const source = path.join(dir, "rows.ndjson");
        writeFileSync(source, JSON.stringify(tag("a")));
        for (const mode of ["table", "ndjson", "json", "csv"]) {
            err.length = 0;
            expect(await main(["node", "clk115", "--output", mode, "--fields", "index,id,body.nme", "batch", `@${source}`, "--dry-run"], services)).toBe(0);
            expect(err).toEqual(["WARN Unknown --fields body.nme. Provide any of: index, id, operation, effect, method, path, query, body, dryRun."]);
        }
    });

    it("still refuses invalid rows", async () => {
        expect((await batch([{}], "--dry-run")).code).toBe(2);
    });
});
