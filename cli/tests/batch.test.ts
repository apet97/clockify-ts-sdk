import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createClockifyClient } from "clockify-sdk-ts-115";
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
let answer: (name: string) => Response | Promise<Response>;
let out: string[];
let err: string[];

beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "clk115-"));
    sent = [];
    out = [];
    err = [];
    waits.length = 0;
    holdWaits = false;
    answer = (name) => Response.json({ id: `id-${name}`, name });
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void out.push(String(line)));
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
            maxRetries: 0,
            fetch: async (input, init) => {
                const text = await new Request(input, init).text();
                const name = text === "" ? "read" : (JSON.parse(text) as { name: string }).name;
                sent.push(name);
                return answer(name);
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
        expect(outcomes()).toEqual([[0, "ok"], [1, "rejected"], [2, "skipped"], [3, "skipped"]]);
        expect(text).toContain("1 ok, 1 rejected, 2 skipped");
    });

    it("is passed over with --on-error continue", async () => {
        answer = failing(400);
        const { code } = await batch([tag("bad"), tag("b")], "--on-error", "continue");
        expect(code).toBe(1);
        expect(outcomes()).toEqual([[0, "rejected"], [1, "ok"]]);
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
    });
});

describe("a rate limit", () => {
    const limited = (retryAfter?: string) =>
        new Response(null, { status: 429, headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter } });
    const refusing = (name: string, times: number, retryAfter?: string) => {
        let left = times;
        answer = (sentName) =>
            sentName === name && left-- > 0 ? limited(retryAfter) : Response.json({ id: sentName });
    };

    it("is waited out, and the row is sent again", async () => {
        refusing("a", 3, "2");
        const { code } = await batch([tag("a"), tag("b")]);
        expect({ code, sent, waits }).toEqual({ code: 0, sent: ["a", "a", "a", "a", "b"], waits: [2000, 2000, 2000] });
        expect(outcomes()).toEqual([[0, "ok"], [1, "ok"]]);
    });

    it("without a Retry-After backs off from a second", async () => {
        refusing("a", 3);
        expect((await batch([tag("a")])).code).toBe(0);
        expect(waits).toEqual([1000, 2000, 4000]);
    });

    it.each(["stop", "continue"])("that outlasts three waits stops the batch with --on-error %s", async (action) => {
        refusing("a", 9, "1.5");
        const { code } = await batch([tag("a"), tag("b")], "--on-error", action);
        expect({ code, sent }).toEqual({ code: 1, sent: ["a", "a", "a", "a"] });
        expect(results()).toMatchObject([
            { index: 0, outcome: "rejected", code: "rate_limited_retry_after", retryAfterSeconds: 2 },
            { index: 1, outcome: "skipped" },
        ]);
    });

    it("longer than a minute is not waited out", async () => {
        refusing("a", 1, "61");
        await batch([tag("a"), tag("b")], "--on-error", "continue");
        expect({ sent, waits }).toEqual({ sent: ["a"], waits: [] });
        expect(results()).toMatchObject([{ outcome: "rejected", retryAfterSeconds: 61 }, { outcome: "skipped" }]);
    });

    it("of a minute is waited out, and counts for one row only", async () => {
        refusing("a", 1, "60");
        answer = ((first) => (name) => (name === "b" && waits.length === 1 ? limited("60") : first(name)))(answer);
        expect((await batch([tag("a"), tag("b")])).code).toBe(0);
        expect({ sent, waits }).toEqual({ sent: ["a", "a", "b", "b"], waits: [60_000, 60_000] });
    });

    it("of a read is a failure", async () => {
        answer = () => limited("61");
        await batch([{ operation: "tags.list" }]);
        expect(results()).toMatchObject([{ outcome: "failed", code: "rate_limited_retry_after" }]);
    });

    it("does not hold up a batch that stopped", async () => {
        holdWaits = true;
        answer = async (name) => {
            if (name === "a") return limited("1");
            await vi.waitFor(() => {
                expect(waits).toEqual([1000]);
            });
            return Response.json({}, { status: 500 });
        };
        await batch([tag("a"), tag("b"), tag("c")], "--concurrency", "2", "--on-error", "continue");
        expect(sent).toEqual(["a", "b"]);
        expect(outcomes().sort()).toEqual([[0, "rejected"], [1, "unknown"], [2, "skipped"]]);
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
    const closedPipe = () => process.stdout.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
    const interrupting = (interrupt: () => unknown) => {
        answer = async (name) => {
            if (name === "a") interrupt();
            await Promise.resolve();
            return Response.json({ id: name });
        };
    };
    const listeners = () => [
        process.listenerCount("SIGINT"), process.listenerCount("SIGTERM"), process.stdout.listenerCount("error"),
    ];

    it.each([
        ["SIGINT", () => process.emit("SIGINT", "SIGINT"), 130],
        ["SIGTERM", () => process.emit("SIGTERM", "SIGTERM"), 143],
        ["a closed stdout", closedPipe, 1],
    ])("lets the requests in flight finish and reports every row: %s", async (_name, interrupt, expected) => {
        const before = listeners();
        interrupting(interrupt);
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
            return new Response(null, { status: 429, headers: { "Retry-After": "60" } });
        };
        const { code } = await batch([tag("a"), tag("b")], "--on-error", "continue");
        expect({ code, sent }).toEqual({ code: 130, sent: ["a"] });
        expect(outcomes()).toEqual([[0, "rejected"], [1, "skipped"]]);
    });

    it("whose rows had all been answered is a success", async () => {
        interrupting(() => process.emit("SIGINT", "SIGINT"));
        expect((await batch([tag("a")])).code).toBe(0);
    });

    it("leaves a second interrupt to the default handler", async () => {
        const before = process.listenerCount("SIGINT");
        let during: number | undefined;
        interrupting(() => {
            process.emit("SIGINT", "SIGINT");
            during = process.listenerCount("SIGINT");
        });
        await batch([tag("a"), tag("b")]);
        expect(during).toBe(before);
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
                url: "https://api.clockify.me/api/v1/workspaces/w/tags",
                body: { name: "a" },
                dryRun: true,
            },
        ]);
    });

    it("still refuses invalid rows", async () => {
        expect((await batch([{}], "--dry-run")).code).toBe(2);
    });
});
