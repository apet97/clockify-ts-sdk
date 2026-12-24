import { readFileSync } from "node:fs";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { clockifyDiagnostics } from "@apet97/clockify115-sdk/diagnostics";
import { ClockifyResponseDecodeError } from "@apet97/clockify115-sdk/errors";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildClient, type ClockifyClient } from "../src/client.js";
import type { CliConfig } from "../src/config.js";
import { buildProgram, main } from "../src/index.js";

import { clientRecord } from "./records.js";

const user = "0000000000000000000000a1";
const config = { apiKey: crypto.randomUUID(), workspaceId: crypto.randomUUID() };
const start = "2026-06-01T00:00:00Z";
const end = "2026-06-02T00:00:00Z";
let out: string[];
let err: string[];

beforeEach(() => {
    out = [];
    err = [];
    vi.spyOn(console, "log").mockImplementation((value) => {
        out.push(String(value));
    });
    vi.spyOn(console, "error").mockImplementation((value) => {
        err.push(String(value));
    });
});
afterEach(() => {
    vi.restoreAllMocks();
});

function run(args: string[], client: unknown, settings: CliConfig = config) {
    return main(["node", "clk115", ...args], {
        loadConfig: () => settings,
        buildClient: () => client as ClockifyClient,
    });
}

/**
 * The reads of the write guard in a client from buildClient, before its first write: the current user, the workspace
 * and its users, and custom fields, answered as a PRO workspace whose caller is an admin. Anything else is not a guard
 * read.
 */
function guardRead(input: string | URL | Request): Response | undefined {
    const { pathname } = new URL(input instanceof Request ? input.url : String(input));
    const workspace = `/workspaces/${config.workspaceId}`;
    if (pathname.endsWith("/v1/user")) return Response.json({ id: user, email: "me@example.com" });
    if (pathname.endsWith(workspace)) return Response.json({ id: config.workspaceId, featureSubscriptionType: "PRO", workspaceSettings: {} });
    if (pathname.endsWith(`${workspace}/users`)) return Response.json([{ id: user, status: "ACTIVE", roles: [{ role: "WORKSPACE_ADMIN" }] }]);
    if (pathname.endsWith(`${workspace}/custom-fields`)) return Response.json([]);
    return undefined;
}

const balanceArgs = [
    "timeoff",
    "balance-assignment",
    "create",
    "--policy",
    "0000000000000000000000d1",
    "--user",
    user,
    "--balance",
    "5",
];

it.each(["json", "ndjson"])("CLI-13 follows %s retry advice without duplicating a balance", async (mode) => {
    let balance = 0;
    const client = createClockifyClient({
        apiKey: crypto.randomUUID(),
        fetch: async (request) => {
            if (!(request instanceof Request)) throw new Error("Expected an SDK Request");
            const body = (await request.json()) as { balance: number };
            balance += body.balance;
            throw new TypeError("response lost");
        },
    });
    const args = ["--output", mode, ...balanceArgs];
    expect(await run(args, client)).toBe(1);
    const failure = JSON.parse(err[0]!);
    if (failure.retryable) await run(args, client);
    expect(balance).toBe(5);
    expect(failure).toMatchObject({
        stage: "dispatched_unknown",
        replaySafe: false,
        retryable: false,
        code: "connection_error",
        recovery: expect.stringMatching(/read back/i),
    });
});

it("CLI-13 distinguishes a failed prerequisite read from a dispatched write", async () => {
    const client = createClockifyClient({
        apiKey: crypto.randomUUID(),
        maxRetries: 0,
        fetch: async (req) => {
            expect(req).toBeInstanceOf(Request);
            expect((req as Request).method).toBe("GET");
            return new Response(null, { status: 503 });
        },
    });
    expect(await run(["--json", "start", "--project", "Design"], client)).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({
        stage: "before_dispatch",
        replaySafe: true,
        retryable: true,
        status: 503,
    });
});

it("CLI-14 uses the SDK diagnostic display for private and malformed URLs", async () => {
    const marker = crypto.randomUUID();
    for (const baseUrl of [
        `https://:${marker}@api.clockify.me/v1`,
        `http://localhost/v1?q=${marker}`,
        `http://localhost/v1#${marker}`,
        `invalid ${marker}`,
    ]) {
        await run(["doctor", "--json"], {}, { baseUrl });
        const raw = out.pop()!;
        expect(raw).not.toContain(marker);
        expect(JSON.parse(raw).checks.baseUrl.value).toBe(
            clockifyDiagnostics({ baseUrl }).checks.baseUrl.value,
        );
    }
});

it.each([{ region: "eu", subdomain: "not.a.label" }, { baseUrl: "http://localhost/v1?mode=test" }])(
    "CLI-15 doctor and client both reject %j",
    async (route) => {
        const settings = { ...config, ...route };
        await expect(buildClient(settings)).rejects.toThrow();
        await run(["doctor", "--json"], {}, settings);
        expect(JSON.parse(out[0]!).readiness).toBe("configuration_incomplete");
    },
);

it.each(["json", "ndjson"])(
    "CLI-16 preserves successful status and cancels an unrenderable %s response",
    async (mode) => {
        const cancel = vi.fn();
        const fetch = vi.fn(
            async () =>
                new Response(new ReadableStream({ cancel }), {
                    status: 201,
                    headers: { "content-type": "application/octet-stream" },
                }),
        );
        expect(await run(["api", "POST", "/example", "--output", mode], { fetch })).toBe(1);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(cancel).toHaveBeenCalledTimes(1);
        expect(JSON.parse(err[0]!)).toMatchObject({
            status: 201,
            stage: "applied_render_failed",
            retryable: false,
            replaySafe: false,
            recovery: expect.stringMatching(/read back/i),
        });
    },
);

it("CLI-17 discloses the requested publication window in help and receipt", async () => {
    const publish = vi.fn();
    await run(
        [
            "scheduling",
            "create",
            "--user",
            user,
            "--project",
            "0000000000000000000000b1",
            "--start",
            start,
            "--end",
            end,
            "--hours-per-day",
            "1",
            "--publish",
            "--json",
        ],
        {
            scheduling: {
                createRecurring: async () => [{ id: "created" }],
                publish,
            },
            users: { list: async () => [{ id: user }] },
        },
    );
    expect(publish).toHaveBeenCalledWith(
        expect.objectContaining({ body: { start, end, userFilter: { contains: "CONTAINS", ids: [user] } } }),
    );
    expect(JSON.parse(out[0]!)).toMatchObject({
        publishScope: { userId: user, start, end },
        warnings: [expect.stringMatching(/other drafts/i)],
        changed: { created: [{ type: "scheduling_assignment", id: "created" }] },
    });
    const command = buildProgram()
        .commands.find((c) => c.name() === "scheduling")!
        .commands.find((c) => c.name() === "create")!;
    expect(command.helpInformation()).toMatch(/other drafts/i);
});

// money-expenses.json row 19: amount 3 in a category with a unit price is 3 units, and the total is 219 cents.
it.each(["create", "update"])("expenses %s says that the amount counts units in a category with a unit price", (name) => {
    const command = buildProgram()
        .commands.find((c) => c.name() === "expenses")!
        .commands.find((c) => c.name() === name)!;
    expect(command.helpInformation().replace(/\s+/g, " ")).toContain(
        "In a category with a unit price, amount is the number of units and Clockify computes the total.",
    );
});

it("CLI-18 separates a missing monetary total from the numeric legacy amount", async () => {
    const client = {
        expenses: {
            list: async () => ({
                expenses: {
                    expenses: [
                        { quantity: 4, category: { priceInCents: 250 } },
                        { quantity: 4, total: 1000 },
                        { total: 0 },
                    ],
                },
            }),
        },
    };
    await run(["expenses", "list", "--json"], client);
    expect(JSON.parse(out[0]!)).toMatchObject([
        { amount: 4, totalMinor: null, amountSource: "unavailable" },
        { amount: 1000, totalMinor: 1000, amountSource: "total" },
        { amount: 0, totalMinor: 0, amountSource: "total" },
    ]);
    await run(["expenses", "list"], client);
    expect(out[1]).toContain("—");
    expect(out[1]).not.toMatch(/\b4\b/);
});

function projectPages(pageData: (page: number) => { id: string; name: string }[], lastPage: number) {
    return vi.fn(({ page }: { page: number }) => {
        const rows = pageData(page);
        // A page before the last one is full. The lookup asks for 200 rows.
        const data = page === lastPage ? rows : [
            ...rows, ...Array.from({ length: 200 - rows.length }, (_, i) => ({ id: `filler-${page}-${i}`, name: "Other" })),
        ];
        return Object.assign(Promise.resolve(data), {
            withRawResponse: async () => ({
                data,
                rawResponse: { headers: new Headers({ "Last-Page": String(page === lastPage) }) },
            }),
        });
    });
}

it.each([0, 1])(
    "CLI-19 refuses to infer absence or uniqueness from %i matches at the cap",
    async (matches) => {
        const list = projectPages(
            (page) => [{ id: String(page), name: page === matches || page === 1001 ? "Design" : "Other" }],
            1001,
        );
        const create = vi.fn();
        expect(
            await run(["--json", "start", "--project", "Design"], {
                projects: { list },
                timeEntries: { create },
            }),
        ).toBe(1);
        expect(JSON.parse(err[0]!)).toMatchObject({
            lookupState: "capped",
            error: expect.stringMatching(/24-character id/i),
        });
        expect(list).toHaveBeenCalledTimes(1000);
        expect(create).not.toHaveBeenCalled();
    },
);

it("reports an incomplete project lookup in JSON when the only match belongs to a different workspace", async () => {
    const create = vi.fn();
    const list = vi.fn(async () => [{ id: "other", name: "Design", workspaceId: "wrong-workspace" }]);
    expect(await run(["--json", "start", "--project", "Design"], {
        projects: { list }, timeEntries: { create },
    })).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({
        lookupState: "incomplete",
        code: "invalid_request",
        recovery: expect.stringMatching(/24-character id/i),
    });
    expect(create).not.toHaveBeenCalled();
});

it("CLI-20 rejects conflicting output flags before consulting configuration", async () => {
    const loadConfig = vi.fn(() => ({}));
    expect(
        await main(["node", "clk115", "status", "--output", "table", "--compact"], {
            loadConfig,
            buildClient,
        }),
    ).toBe(2);
    expect(loadConfig).not.toHaveBeenCalled();
});

it.each([1, 2])(
    "CLI-22 stops on the second distinct active exact match on page %i",
    async (conclusivePage) => {
        const list = projectPages(
            (page) =>
                page === 1
                    ? [
                          { id: "one", name: "Design" },
                          { id: conclusivePage === 1 ? "two" : "one", name: "Design" },
                      ]
                    : [{ id: String(page), name: "design" }],
            10,
        );
        await run(["--json", "start", "--project", "Design"], { projects: { list } });
        expect(list).toHaveBeenCalledTimes(conclusivePage);
        expect(JSON.parse(err[0]!)).toMatchObject({
            lookupState: "ambiguous",
            error: expect.stringMatching(/multiple projects/),
        });
    },
);

it("CLI-23 reports the skipped timer lookup when current-user ID is missing", async () => {
    const listForUser = vi.fn();
    expect(
        await run(["--json", "status"], {
            users: { getCurrentUser: async () => ({}) },
            timeEntries: { listForUser },
        }),
    ).toBe(0);
    expect(listForUser).not.toHaveBeenCalled();
    expect(JSON.parse(out[0]!)).toMatchObject({
        timerState: "unavailable",
        runningEntry: expect.stringMatching(/user id/i),
    });
});

it("CLI-16 rejects a binary-only Accept header with JSON before sending the write", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 201 }));
    expect(await run(["--json", "api", "POST", "/example", "-H", "Accept: application/pdf"], { fetch })).toBe(
        2,
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(err[0]!)).toMatchObject({ stage: "before_dispatch", replaySafe: true });
});

it("CLI-13 reports a raw DELETE answered with another 429 as dispatched and unknown, never safe to replay (AM-4)", async () => {
    for (const [status, body, stage, retryable] of [
        [429, null, "dispatched_unknown", false],
        [429, { message: "Rate exceeded" }, "dispatched_unknown", false],
        [503, null, "dispatched_unknown", false],
    ] as const) {
        const fetch = vi.fn(async () => body === null ? new Response(null, { status }) : Response.json(body, { status }));
        expect(await run(["--json", "api", "DELETE", "/example"], { fetch })).toBe(1);
        expect(fetch).toHaveBeenCalledOnce();
        expect(JSON.parse(err.pop()!)).toMatchObject({
            status,
            stage,
            replaySafe: false,
            retryable,
        });
    }
});

const ownRefusal = (message: string) => () =>
    Response.json({ code: 429, message }, { status: 429, headers: { "Retry-After": "0" } });

it.each(["Too many requests!", "Too many requests"])(
    "CLI-13 sends a raw DELETE Clockify refused for its own rate limit (%s) again, and refused every time it is rejected",
    async (message) => {
        const fetch = vi.fn(async () => ownRefusal(message)());
        expect(await run(["--json", "api", "DELETE", "/example"], { fetch })).toBe(1);
        expect(fetch).toHaveBeenCalledTimes(11);
        expect(JSON.parse(err.pop()!)).toMatchObject({ status: 429, stage: "dispatched_rejected", replaySafe: true });
    },
);

it("CLI-13 sends a write again after Clockify's own 429 and reports it applied: api, tags create, operations call", async () => {
    let sends = 0;
    const fetch = vi.fn(async () => (++sends === 1 ? ownRefusal("Too many requests!")() : Response.json({ id: "t1" }, { status: 201 })));
    expect(await run(["--json", "api", "POST", "/example"], { fetch })).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const args of [["tags", "create", "focus"], ["operations", "call", "tags.create", "--body", '{"name":"focus"}']]) {
        let calls = 0;
        const client = createClockifyClient({
            apiKey: crypto.randomUUID(),
            retryPolicy: false,
            fetch: async () => (++calls === 1 ? ownRefusal("Too many requests")() : Response.json({ id: "t1", name: "focus" }, { status: 201 })),
        });
        expect(await run(["--json", ...args], client)).toBe(0);
        expect(calls).toBe(2);
    }
});

it("CLI-13 records the actual transport boundary, including a locally refused SDK path", async () => {
    const services = { loadConfig: () => config, buildClient };
    const writes = vi.fn(async () => Promise.reject(new TypeError("response lost")));
    const fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => guardRead(input) ?? writes());
    expect(await main(["node", "clk115", "--json", "tags", "delete", ".."], services)).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(err.pop()!)).toMatchObject({ stage: "before_dispatch", replaySafe: true });
    expect(await main(["node", "clk115", "--json", ...balanceArgs], services)).toBe(1);
    expect(writes).toHaveBeenCalledOnce();
    expect(JSON.parse(err.pop()!)).toMatchObject({ stage: "dispatched_unknown", replaySafe: false });
});

it("CLI-13 carries the known create into the receipt when scheduling publish fails", async () => {
    // The create, the refused publish, and a read-back that is refused too. Every request has an answer here: a spy
    // with only once-answers passes the next request to the real fetch.
    const answers = [Response.json([{ id: "created" }], { status: 201 }), new Response(null, { status: 403 })];
    const sent = vi.fn(async (_input: string | URL | Request, _init?: RequestInit) => answers.shift() ?? new Response(null, { status: 401 }));
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => guardRead(input) ?? sent(input, init));
    expect(
        await main(
            [
                "node",
                "clk115",
                "--json",
                "scheduling",
                "create",
                "--user",
                user,
                "--project",
                "0000000000000000000000b1",
                "--start",
                start,
                "--end",
                end,
                "--hours-per-day",
                "1",
                "--publish",
            ],
            {
                loadConfig: () => config,
                buildClient,
            },
        ),
    ).toBe(1);
    // AM-4: the 403 does not prove that nothing was published, so the CLI reads the window back. It never resends.
    expect(sent.mock.calls.map(([, init]) => init?.method ?? "GET")).toEqual(["POST", "PUT", "GET"]);
    expect(JSON.parse(out[0]!)).toMatchObject({
        stage: "partially_applied",
        status: 403,
        replaySafe: false,
        retryable: false,
        recovery: expect.stringMatching(/read back/i),
    });
});

it("CLI-16 retains raw headers and read-back advice on an ambiguous HTTP error", async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 503, headers: { "x-test": "yes" } }));
    expect(await run(["--json", "api", "POST", "/example", "--include-headers"], { fetch })).toBe(1);
    expect(JSON.parse(out[0]!)).toMatchObject({
        status: 503,
        data: null,
        headers: { "x-test": "yes" },
        stage: "dispatched_unknown",
        replaySafe: false,
        retryable: false,
        recovery: expect.stringMatching(/read back/i),
    });
    expect(err).toEqual([]);
});

it("CLI-19 classifies a completed name search independently of the search text", async () => {
    expect(
        await run(["--json", "start", "--project", "Network"], {
            projects: { list: async () => [] },
        }),
    ).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({
        lookupState: "not_found",
        code: "not_found",
        retryable: false,
    });
    err.length = 0;
    const ref = "Does not exist";
    expect(
        await run(["--json", "start", "--project", ref], {
            projects: {
                list: async () => [
                    { id: "one", name: ref },
                    { id: "two", name: ref },
                ],
            },
        }),
    ).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({
        lookupState: "ambiguous",
        code: "invalid_request",
        recovery: expect.stringMatching(/24-character id/i),
    });
});

it("does not say that a write succeeded when something else than Clockify answered it with an empty 200", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => guardRead(input) ?? new Response(null, { status: 200 }));
    expect(await main(["node", "clk115", "--json", "tags", "create", "Remote"], { loadConfig: () => config, buildClient })).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({
        error: "The write was answered with status 200, but without a record.",
        stage: "dispatched_unknown",
        status: 200,
        replaySafe: false,
        retryable: false,
        recovery: "Read back the affected records before repeating the command. The write may already have applied.",
    });
});

it("CLI-16 retains an injected SDK decode failure's successful HTTP status", async () => {
    const client = {
        balanceAssignment: {
            createBalanceAssignment: async () => {
                throw new ClockifyResponseDecodeError({ statusCode: 201 });
            },
        },
    };
    expect(await run(["--json", ...balanceArgs], client)).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({
        stage: "dispatched_unknown",
        status: 201,
        replaySafe: false,
        retryable: false,
    });
});

it.each([
    ["a lost response", () => { throw new TypeError("response lost"); }, "dispatched_unknown", false],
    ["a 400 reply, which proves nothing about the write (AM-4)", () => Response.json({ code: 501, message: "No" }, { status: 400 }), "dispatched_unknown", false],
    ["an undecodable success", () => new Response("{", { status: 201, headers: { "content-length": "1", "content-type": "application/json" } }), undefined, undefined],
] as const)("the built-in transport reports %s of a write", async (_name, answer, stage, replaySafe) => {
    const sent = vi.fn(async () => answer());
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => guardRead(input) ?? sent());
    const code = await main(["node", "clk115", "--json", ...balanceArgs], { loadConfig: () => config, buildClient });
    expect(sent).toHaveBeenCalledTimes(1);
    if (stage === undefined) return expect(code).toBe(0);
    expect(code).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({ stage, replaySafe });
});

it("the built-in transport counts an earlier applied write", async () => {
    const methods: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const guarded = guardRead(input);
        if (guarded) return guarded;
        const { method } = input as Request;
        methods.push(method);
        if (method === "GET") return Response.json(clientRecord({ id: "1", name: "Example" }));
        if (method === "PUT") return Response.json({ id: "1", name: "Example", archived: true });
        throw new TypeError("response lost");
    });
    expect(await main(["node", "clk115", "--json", "clients", "delete", "000000000000000000000001"], { loadConfig: () => config, buildClient })).toBe(1);
    expect(methods).toEqual(["GET", "PUT", "DELETE"]);
    expect(JSON.parse(err[0]!)).toMatchObject({ stage: "partially_applied", replaySafe: false, retryable: false });
});

it("does not call a delete safe to repeat when the archive before it was answered without a record", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const guarded = guardRead(input);
        if (guarded) return guarded;
        const { method } = input as Request;
        if (method === "GET") return Response.json(clientRecord({ id: "1", name: "Example" }));
        if (method === "PUT") return new Response(null, { status: 200 });
        return Response.json({ message: "Too many requests!" }, { status: 429, headers: { "Retry-After": "0" } });
    });
    expect(await main(["node", "clk115", "--json", "clients", "delete", "000000000000000000000001"], { loadConfig: () => config, buildClient })).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({ status: 429, stage: "partially_applied", replaySafe: false, retryable: false });
});

it("the built-in transport does not count a prerequisite read as the write", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ code: 1, message: "No" }, { status: 404 }));
    expect(await main(["node", "clk115", "--json", "clients", "delete", "000000000000000000000001"], { loadConfig: () => config, buildClient })).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({ stage: "before_dispatch", replaySafe: true });
});

describe("CLI-24 scheduling create", () => {
    const args = ["--json", "scheduling", "create", "--user", user, "--project", "0000000000000000000000b1",
        "--start", start, "--end", end, "--hours-per-day", "1"];

    describe.each([["--publish"], []])("%s", (...flags: string[]) => {
        it.each([
            ["an empty list", []],
            ["no body", undefined, "dispatched_unknown"],
            ["an object instead of a list", { id: "assignment" }],
            ["a null row", [null]],
            ["a row without an id", [{}]],
            ["a blank id", [{ id: " " }]],
            ["a numeric id", [{ id: 7 }]],
        ])("reports an unconfirmed create and publishes nothing for %s", async (_label, rows, stage = "applied_render_failed") => {
            const publish = vi.fn();

            const exit = await run([...args, ...flags], { scheduling: { createRecurring: async () => rows, publish }, users: { list: async () => [{ id: user }] } });

            expect(publish).not.toHaveBeenCalled();
            expect(exit).toBe(1);
            expect(out).toEqual([]);
            expect(JSON.parse(err[0]!)).toMatchObject({
                ok: false,
                error: expect.stringContaining(`clk115 scheduling list --from ${start} --to ${end} --json`),
                stage,
                replaySafe: false,
                retryable: false,
                recovery: expect.stringMatching(/read back/i),
            });
        });
    });

    it("publishes once and records the row when the create identified one", async () => {
        const publish = vi.fn(async () => undefined);

        expect(await run([...args, "--publish"], { scheduling: { createRecurring: async () => [{ id: "assignment" }], publish }, users: { list: async () => [{ id: user }] } })).toBe(0);

        expect(publish).toHaveBeenCalledTimes(1);
        expect(JSON.parse(out[0]!).changed.created).toEqual([{ type: "scheduling_assignment", id: "assignment" }]);
    });
});

describe.each(["projects", "clients"])("CLI-25 %s delete", (resource) => {
    async function failedDelete(archived: boolean, mode: string, putStatus = 204) {
        const methods: string[] = [];
        vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
            const guarded = guardRead(input);
            if (guarded) return guarded;
            const { method } = input as Request;
            methods.push(method);
            if (method === "GET") return Response.json(clientRecord({ id: "example", name: "Example", archived, billable: false, public: false }));
            return new Response(null, { status: method === "PUT" ? putStatus : 403 });
        });
        const exit = await main(["node", "clk115", "--output", mode, resource, "delete", "example"], { loadConfig: () => config, buildClient });
        return { exit, methods };
    }

    it.each([
        [false, ["GET", "PUT", "DELETE"], "archived_by_call", "partially_applied", "Completed: archived by this call."],
        [true, ["GET", "DELETE"], "already_archived", "dispatched_unknown", "Completed: archived before this call."],
    ] as const)("says who archived it (archived before: %s)", async (archived, methods, archiveAction, stage, line) => {
        expect(await failedDelete(archived, "json")).toEqual({ exit: 1, methods });
        expect(JSON.parse(err.pop()!)).toMatchObject({ completedStage: "archived", archiveAction, stage });

        await failedDelete(archived, "table");
        expect(err.join("\n")).toContain(line);
    });

    it("claims no archive when the archive request itself failed", async () => {
        expect(await failedDelete(false, "json", 403)).toEqual({ exit: 1, methods: ["GET", "PUT"] });

        const failure = JSON.parse(err.pop()!);
        expect(failure).not.toHaveProperty("archiveAction");
        expect(failure).not.toHaveProperty("completedStage");
    });
});

describe("CLI-26 status timer lookup", () => {
    const status = async (timeEntries: unknown, currentUser: unknown = { id: user }) => {
        expect(await run(["--json", "status"], {
            users: { getCurrentUser: async () => currentUser },
            timeEntries: { listForUser: async () => timeEntries },
        })).toBe(0);
        return JSON.parse(out.pop()!);
    };

    it.each([
        ["text that was not JSON", "["],
        ["no body", undefined],
        ["null", null],
        ["an empty object", {}],
        ["a data envelope", { data: [] }],
        ["a timeEntries envelope", { timeEntries: [] }],
    ])("cannot confirm an idle timer from %s", async (_label, response) => {
        expect(await status(response)).toMatchObject({
            timerState: "unavailable",
            timerStateReason: "response_unrecognized",
            runningEntry: expect.stringMatching(/unrecognized response/),
        });
    });

    it("reports idle for an empty list", async () => {
        const report = await status([]);
        expect(report).toMatchObject({ timerState: "idle", runningEntry: "(no timer running)" });
        expect(report).not.toHaveProperty("timerStateReason");
    });

    it("gives the missing user ID its own reason", async () => {
        expect(await status([], {})).toMatchObject({ timerState: "unavailable", timerStateReason: "user_id_missing" });
    });

    it("gives the missing workspace its own reason", async () => {
        const client = { users: { getCurrentUser: async () => ({ id: user }) }, workspaces: { list: async () => [] } };
        await main(["node", "clk115", "--json", "status"], {
            loadConfig: () => ({ apiKey: config.apiKey }),
            buildClient: () => client as unknown as ClockifyClient,
        });
        expect(JSON.parse(out.pop()!)).toMatchObject({ timerState: "unavailable", timerStateReason: "workspace_not_set" });
    });
});

describe("CLI-28 raw HTTP failure whose body cannot be read", () => {
    const interrupted = (status: number, contentType = "application/json") => async () => new Response(
        new ReadableStream({ start: (controller) => controller.error(new Error("interrupted")) }),
        { status, headers: { "content-type": contentType, "x-request-id": "fixture" } },
    );

    it.each([[403, "auth_or_permission"], [404, "not_found"], [429, "rate_limited"]])("keeps the %i and its classification", async (status, code) => {
        expect(await run(["--json", "api", "GET", "/sample"], { fetch: interrupted(status) })).toBe(1);
        expect(JSON.parse(err[0]!)).toMatchObject({ status, code, error: expect.stringContaining(`HTTP ${status}`) });
    });

    it("keeps the page that failed under --all", async () => {
        const full = Array.from({ length: 50 }, (_, id) => ({ id }));
        const replies = [async () => Response.json(full), interrupted(403)];
        expect(await run(["--json", "api", "GET", "/sample", "--all", "--page-size", "50"], { fetch: () => replies.shift()!() })).toBe(1);
        expect(JSON.parse(err[0]!)).toMatchObject({ status: 403, error: expect.stringMatching(/on page 2/) });
        expect(out).toEqual([]);
    });

    it("prints the status and headers, and says the body was unreadable rather than empty", async () => {
        expect(await run(["--json", "api", "GET", "/sample", "--include-headers"], { fetch: interrupted(403) })).toBe(1);
        expect(JSON.parse(out[0]!)).toMatchObject({ status: 403, headers: { "x-request-id": "fixture" }, data: null, bodyError: "interrupted" });

        await run(["--json", "api", "GET", "/sample", "--include-headers"], { fetch: async () => new Response(null, { status: 403 }) });
        expect(JSON.parse(out[1]!)).not.toHaveProperty("bodyError");
    });

    it.each([400, 403, 429])("does not infer refusal from an interrupted HTTP %i", async (status) => {
        expect(await run(["--json", "api", "POST", "/sample", "--body", "{}"], { fetch: interrupted(status) })).toBe(1);
        expect(JSON.parse(err[0]!)).toMatchObject({ status, stage: "dispatched_unknown", retryable: false, replaySafe: false });
    });

    it.each([
        [65_536, "dispatched_rejected", true, 11],
        [65_537, "dispatched_unknown", false, 1],
    ] as const)("uses at most 64 KiB of evidence for a %i byte 429", async (bytes, stage, replaySafe, sends) => {
        const body = JSON.stringify({ message: "Too many requests!" }).padEnd(bytes);
        const fetch = vi.fn(async () => new Response(body, { status: 429, headers: { "Retry-After": "0" } }));
        expect(await run(["--json", "api", "POST", "/sample", "--include-headers"], { fetch })).toBe(1);
        expect(JSON.parse(out[0]!)).toMatchObject({ status: 429, stage, replaySafe });
        expect(fetch).toHaveBeenCalledTimes(sends);
    });

    it("cancels a raw success after 32 MiB", async () => {
        const cancel = vi.fn();
        const fetch = async () => new Response(new ReadableStream({
            start(stream) { stream.enqueue(new Uint8Array(32 * 1024 * 1024 + 1)); },
            cancel,
        }));
        expect(await run(["--json", "api", "GET", "/sample"], { fetch })).toBe(1);
        expect(cancel).toHaveBeenCalledOnce();
        expect(JSON.parse(err[0]!).error).toContain("33554432");
    });

    it("still fails on a success whose body cannot be read", async () => {
        expect(await run(["--json", "api", "GET", "/sample"], { fetch: interrupted(200) })).toBe(1);
        expect(JSON.parse(err[0]!).error).toContain("interrupted");
        expect(out).toEqual([]);
    });
});

describe.each([["create"], ["update", "example"]])("CLI-29 expenses %s", (...operation) => {
    const expense = async (amount: string) => {
        const send = vi.fn(async (_request: { amount: number }) => ({ id: "example" }));
        const fetchUser = vi.fn(async () => ({ id: user }));
        const exit = await run(["--json", "expenses", ...operation, "--amount", amount, "--category", "0000000000000000000000ca",
            "--user", user, "--date", "2026-01-01"], { expenses: { create: send, update: send, get: async () => ({ id: "example", userId: user }) }, users: { getCurrentUser: fetchUser } });
        return { exit, sent: send.mock.calls.map(([request]) => request.amount) };
    };

    it.each(["9007199254740992", "9007199254740993", "1e300"])("refuses %s before any request", async (amount) => {
        expect(await expense(amount)).toEqual({ exit: 2, sent: [] });
        expect(JSON.parse(err[0]!)).toMatchObject({ code: "invalid_request", stage: "before_dispatch", replaySafe: true });
    });

    it.each([["9007199254740991", 9007199254740991], ["42.50", 42.5], ["0.01", 0.01]])("sends %s unchanged", async (amount, wire) => {
        expect(await expense(amount)).toEqual({ exit: 0, sent: [wire] });
    });
});

it("CLI-30 distinguishes a missing invoice amount from a measured zero in JSON and table output", async () => {
    const client = { invoices: { list: async () => ({ invoices: [{}, { amount: null }, { amount: 0 }, { amount: 123 }] }) } };
    expect(await run(["--json", "invoices", "list"], client)).toBe(0);
    expect(JSON.parse(out.pop()!)).toMatchObject([
        { amount: 0, totalMinor: null, amountSource: "unavailable" },
        { amount: 0, totalMinor: null, amountSource: "unavailable" },
        { amount: 0, totalMinor: 0, amountSource: "total" },
        { amount: 123, totalMinor: 123, amountSource: "total" },
    ]);
    expect(await run(["--output", "table", "invoices", "list"], client)).toBe(0);
    const table = out.pop()!;
    expect(table.match(/—/g)).toHaveLength(2);
    expect(table).toContain(" 1.23 ");
    expect(table).toContain(" 0.00 ");
    expect(table).not.toContain("amountSource");
});

it("prints 607.86 for an invoice and an expense in a table and in CSV, and 60786 in JSON and NDJSON", async () => {
    // 60786 is the amount of the invoice in money-items.json row 34.
    const client = {
        invoices: { list: async () => ({ invoices: [{ id: "i", currency: "USD", amount: 60786 }] }) },
        expenses: { list: async () => ({ expenses: { expenses: [{ id: "e", date: "2026-01-02", total: 60786 }] } }) },
    };
    for (const what of ["invoices", "expenses"]) {
        for (const [mode, amount] of [["table", " 607.86 "], ["json", ":60786,"], ["ndjson", ":60786,"], ["csv", ",607.86,"]] as const) {
            expect(await run(["--output", mode, what, "list"], client)).toBe(0);
            const text = out.splice(0).join("\n").replaceAll('": ', '":');
            expect(text, `${what} ${mode}`).toContain(amount);
            expect(text.includes("607.86"), `${what} ${mode}`).toBe(mode === "table" || mode === "csv");
            if (mode === "csv") expect(text).toContain(",60786,total");
        }
    }
});

it("leaves the amount of an invoice and an expense without a total empty in CSV", async () => {
    const client = {
        invoices: { list: async () => ({ invoices: [{ id: "i", currency: "USD" }] }) },
        expenses: { list: async () => ({ expenses: { expenses: [{ id: "e", date: "2026-01-02", quantity: 3 }] } }) },
    };
    for (const what of ["invoices", "expenses"]) {
        expect(await run(["--output", "csv", what, "list", "--fields", "id,amount,totalMinor,amountSource"], client)).toBe(0);
        expect(out.splice(0).join("\n").split("\n")[1]).toBe(`${what[0]},,,unavailable`);
    }
});

describe("CLI-31 README: a binary response with structured output", () => {
    const section = () => {
        const [, after = ""] = readFileSync(new URL("../README.md", import.meta.url), "utf8").split("\n### Binary responses\n");
        return after.split(/\n#{2,3} /)[0]!.replace(/\s+/g, " ");
    };
    const binary = () => vi.fn(async () => new Response("%PDF", { headers: { "content-type": "application/pdf" } }));

    it("states the exit code of an Accept header that asks for one before any request", async () => {
        const fetch = binary();
        const exit = await run(["--json", "api", "GET", "/sample", "-H", "Accept: application/pdf"], { fetch });
        expect(fetch).not.toHaveBeenCalled();
        expect(section()).toContain(`before any request is sent (exit ${exit})`);
    });

    it("states the exit code of one that arrives unasked", async () => {
        const fetch = binary();
        const exit = await run(["--json", "api", "GET", "/sample"], { fetch });
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(section()).toContain(`after the request was sent (exit ${exit})`);
    });
});

it("expenses list reports a repeated page as a failure of the walk, not a cancellation", async () => {
    const rows = Array.from({ length: 50 }, (_, i) => ({ id: `expense-${i}`, date: "2026-01-02" }));
    const client = { expenses: { list: () => Promise.resolve({ expenses: { expenses: rows, count: 400 } }) } };
    expect(await run(["expenses", "list", "--start", "2026-06-01", "--end", "2026-06-30", "--json"], client)).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({ ok: false, code: "error", error: expect.stringMatching(/identical non-empty page 1 and 2, 50 items/) });
    expect(out).toEqual([]);
});

it("doctor does not blame a valid base URL for a routing conflict", async () => {
    const settings = { ...config, region: "eu", baseUrl: "https://api.clockify.me/api/v1" };
    await run(["doctor", "--json"], {}, settings);
    expect(JSON.parse(out[0]!)).toMatchObject({ ok: false, checks: { region: { ok: false }, baseUrl: { ok: true } } });
    out = [];
    await run(["doctor", "--json"], {}, { ...settings, baseUrl: "https://example.com" });
    expect(JSON.parse(out[0]!)).toMatchObject({ ok: false, checks: { region: { ok: false }, baseUrl: { ok: false } } });
});

it.each([
    ["2026-06-30", "2026-07-01T00:00:00Z"],
    ["9999-12-30", "9999-12-31T00:00:00Z"],
    ["9999-12-31", "9999-12-31T23:59:59Z"],
])("entries list --to %s sends the four-digit-year bound %s", async (to, sent) => {
    const listForUser = vi.fn().mockResolvedValue([]);
    await run(["entries", "list", "--to", to, "--json"], { users: { getCurrentUser: () => Promise.resolve({ id: user }) }, timeEntries: { listForUser } });
    expect(listForUser).toHaveBeenCalledWith(expect.objectContaining({ end: sent }));
});
