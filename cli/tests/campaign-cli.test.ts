import { createClockifyClient } from "clockify-sdk-ts-115";
import { clockifyDiagnostics } from "clockify-sdk-ts-115/diagnostics";
import { ClockifyResponseDecodeError } from "clockify-sdk-ts-115/errors";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { buildClient, type ClockifyClient } from "../src/client.js";
import type { CliConfig } from "../src/config.js";
import { buildProgram, main } from "../src/index.js";

const user = crypto.randomUUID();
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

const balanceArgs = [
    "timeoff",
    "balance-assignment",
    "create",
    "--policy",
    "example",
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
            "example",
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
        const data = pageData(page);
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

it("CLI-13 keeps a definitive write rejection distinct from an ambiguous write", async () => {
    for (const [status, stage, retryable] of [
        [429, "dispatched_rejected", true],
        [503, "dispatched_unknown", false],
    ] as const) {
        const fetch = vi.fn(async () => new Response(null, { status }));
        expect(await run(["--json", "api", "DELETE", "/example"], { fetch })).toBe(1);
        expect(fetch).toHaveBeenCalledOnce();
        expect(JSON.parse(err.pop()!)).toMatchObject({
            status,
            stage,
            replaySafe: status === 429,
            retryable,
        });
    }
});

it("CLI-13 records the actual transport boundary, including a locally refused SDK path", async () => {
    const services = { loadConfig: () => config, buildClient };
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("response lost"));
    expect(await main(["node", "clk115", "--json", "tags", "delete", ".."], services)).toBe(1);
    expect(fetch).not.toHaveBeenCalled();
    expect(JSON.parse(err.pop()!)).toMatchObject({ stage: "before_dispatch", replaySafe: true });
    expect(await main(["node", "clk115", "--json", ...balanceArgs], services)).toBe(1);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(err.pop()!)).toMatchObject({ stage: "dispatched_unknown", replaySafe: false });
});

it("CLI-13 carries the known create into the receipt when scheduling publish fails", async () => {
    const fetch = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json([{ id: "created" }], { status: 201 }))
        .mockResolvedValueOnce(new Response(null, { status: 403 }));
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
                "example",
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
    expect(fetch).toHaveBeenCalledTimes(2);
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
        stage: "applied_render_failed",
        status: 201,
        replaySafe: false,
        retryable: false,
    });
});

// The tests above inject a client. This is the path users run: buildClient's own
// transport, with only the network replaced.
it.each([
    ["a lost response", () => { throw new TypeError("response lost"); }, "dispatched_unknown", false],
    ["a refusal", () => Response.json({ code: 501, message: "No" }, { status: 400 }), "dispatched_rejected", true],
    ["an undecodable success", () => new Response("{", { status: 201, headers: { "content-length": "1", "content-type": "application/json" } }), undefined, undefined],
] as const)("the built-in transport reports %s of a write", async (_name, answer, stage, replaySafe) => {
    const sent = vi.spyOn(globalThis, "fetch").mockImplementation(async () => answer());
    const code = await main(["node", "clk115", "--json", ...balanceArgs], { loadConfig: () => config, buildClient });
    expect(sent).toHaveBeenCalledTimes(1);
    if (stage === undefined) return expect(code).toBe(0);
    expect(code).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({ stage, replaySafe });
});

it("the built-in transport counts an earlier applied write", async () => {
    const methods: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        const { method } = input as Request;
        methods.push(method);
        if (method === "GET") return Response.json({ id: "1", name: "Example", archived: false });
        if (method === "PUT") return Response.json({ id: "1", name: "Example", archived: true });
        throw new TypeError("response lost");
    });
    expect(await main(["node", "clk115", "--json", "clients", "delete", "000000000000000000000001"], { loadConfig: () => config, buildClient })).toBe(1);
    expect(methods).toEqual(["GET", "PUT", "DELETE"]);
    expect(JSON.parse(err[0]!)).toMatchObject({ stage: "partially_applied", replaySafe: false, retryable: false });
});

it("the built-in transport does not count a prerequisite read as the write", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ code: 1, message: "No" }, { status: 404 }));
    expect(await main(["node", "clk115", "--json", "clients", "delete", "000000000000000000000001"], { loadConfig: () => config, buildClient })).toBe(1);
    expect(JSON.parse(err[0]!)).toMatchObject({ stage: "before_dispatch", replaySafe: true });
});
