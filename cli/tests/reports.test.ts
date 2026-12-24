import { readFileSync } from "node:fs";

import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerReportsCommand } from "../src/commands/reports.js";
import type { Services } from "../src/commands/types.js";

const ID = "a".repeat(24);

interface Captured {
    summary: Record<string, unknown>[];
    detailed: Record<string, unknown>[];
    weekly: Record<string, unknown>[];
    attendance: Record<string, unknown>[];
    projectLists: Record<string, unknown>[];
    clientLists: Record<string, unknown>[];
}

function makeClient(overrides: { projects?: unknown[]; clients?: unknown[]; report?: unknown } = {}): {
    client: ClockifyClient;
    captured: Captured;
} {
    const captured: Captured = {
        summary: [],
        detailed: [],
        weekly: [],
        attendance: [],
        projectLists: [],
        clientLists: [],
    };
    const client = {
        users: { getCurrentUser: async () => ({ settings: { timeZone: "UTC", weekStart: "MONDAY" } }) },
        projects: {
            list: async (req: Record<string, unknown>) => {
                captured.projectLists.push(req);
                return overrides.projects ?? [];
            },
        },
        clients: {
            list: async (req: Record<string, unknown>) => {
                captured.clientLists.push(req);
                return overrides.clients ?? [];
            },
        },
        reports: {
            summary: async (req: Record<string, unknown>) => {
                captured.summary.push(req);
                return "report" in overrides ? overrides.report : { totals: { duration: 1 } };
            },
            detailed: async (req: Record<string, unknown>) => {
                captured.detailed.push(req);
                return "report" in overrides ? overrides.report : { timeentries: [] };
            },
            weekly: async (req: Record<string, unknown>) => {
                captured.weekly.push(req);
                return "report" in overrides ? overrides.report : { weekly: [] };
            },
            attendance: async (req: Record<string, unknown>) => {
                captured.attendance.push(req);
                return "report" in overrides ? overrides.report : { rows: [] };
            },
        },
    };
    return { client: client as unknown as ClockifyClient, captured };
}

function makeProgram(client: ClockifyClient): Command {
    const program = new Command();
    program.exitOverride();
    program.option("--json", "Emit JSON.", false).option("--output <mode>", "Output mode.").option("--select <path>", "Part to print.");
    const services: Services = {
        loadConfig: () => ({ apiKey: "k", workspaceId: "ws-1" }),
        buildClient: () => client,
    };
    registerReportsCommand(program, services);
    return program;
}

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    logSpy.mockRestore();
});

describe("reports command", () => {
    it("summary uses the default range, splits groups, and POSTs a summary filter", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--groups", "project,task"]);
        expect(captured.summary).toHaveLength(1);
        const req = captured.summary[0]!;
        expect(req.workspaceId).toBe("ws-1");
        expect(typeof req.dateRangeStart).toBe("string");
        expect(typeof req.dateRangeEnd).toBe("string");
        expect(JSON.stringify(req.summaryFilter)).toContain("PROJECT");
        expect(JSON.stringify(req.summaryFilter)).toContain("TASK");
    });

    it("summary resolves a project name to an id filter", async () => {
        const { client, captured } = makeClient({ projects: [{ id: "p-9", name: "Website" }] });
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--project", "Website"]);
        expect(captured.projectLists).toHaveLength(1);
        expect(captured.summary[0]!.projects).toMatchObject({
            ids: ["p-9"],
            contains: "CONTAINS",
        });
    });

    it("summary passes a 24-hex project id through without a list lookup", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--project", ID]);
        expect(captured.projectLists).toHaveLength(0);
        expect(captured.summary[0]!.projects).toMatchObject({
            ids: [ID],
            contains: "CONTAINS",
        });
    });

    it("summary resolves a client name to an id filter", async () => {
        const { client, captured } = makeClient({ clients: [{ id: "c-9", name: "Acme" }] });
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--client", "Acme"]);
        expect(captured.clientLists).toHaveLength(1);
        expect(captured.summary[0]!.clients).toMatchObject({
            ids: ["c-9"],
            contains: "CONTAINS",
        });
    });

    it("summary passes a 24-hex client id through without a list lookup", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--client", ID]);
        expect(captured.clientLists).toHaveLength(0);
        expect(captured.summary[0]!.clients).toMatchObject({
            ids: [ID],
            contains: "CONTAINS",
        });
    });

    it("accepts the live TAG summary group", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--groups", "TAG"]);
        expect(captured.summary[0]!.summaryFilter).toMatchObject({ groups: ["TAG"] });
    });

    it("rejects an unknown summary group before the SDK call", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--groups", "PROJECT,NOT_REAL"]),
        ).rejects.toThrow(/unknown summary group/i);
        expect(captured.summary).toHaveLength(0);
    });

    it("rejects an unknown period before any SDK call", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--period", "fortnight"]),
        ).rejects.toThrow(/Unknown --period/);
        expect(captured.summary).toHaveLength(0);
    });

    it("rejects an invalid --from date", async () => {
        const { client } = makeClient();
        await expect(
            makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--from", "not-a-date"]),
        ).rejects.toThrow(/--from .* is not a valid date/);
    });

    it("--from/--to override the period and reach the wire as the report range", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync([
            "node", "clk115", "reports", "summary", "--from", "2026-06-03", "--to", "2026-06-17",
        ]);
        expect(captured.summary[0]).toMatchObject({
            dateRangeStart: "2026-06-03T00:00:00.000Z",
            dateRangeEnd: "2026-06-17T23:59:59.999Z",
        });
    });

    it("rejects an invalid --to date", async () => {
        const { client } = makeClient();
        await expect(
            makeProgram(client).parseAsync(["node", "clk115", "reports", "summary", "--to", "not-a-date"]),
        ).rejects.toThrow(/--to .* is not a valid date/);
    });

    it("detailed clamps page size into the detailed filter", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "detailed", "--page-size", "99999"]);
        expect(captured.detailed).toHaveLength(1);
        expect(JSON.stringify(captured.detailed[0]!.detailedFilter)).toContain("1000");
    });

    it("weekly defaults to the valid last-week window and upper-cases report group options", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync([
            "node", "clk115", "reports", "weekly", "--group", "project", "--subgroup", "time",
        ]);
        expect(captured.weekly).toHaveLength(1);
        const start = new Date(String(captured.weekly[0]!.dateRangeStart));
        const end = new Date(String(captured.weekly[0]!.dateRangeEnd));
        expect(end.getUTCDay()).toBe(0);
        expect(start.getUTCDay()).toBe(1);
        expect(end.getTime() - start.getTime()).toBe(7 * 86_400_000 - 1);
        expect(JSON.stringify(captured.weekly[0]!.weeklyFilter)).toContain("PROJECT");
    });

    it("accepts an explicit seven-calendar-day weekly window", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync([
            "node", "clk115", "reports", "weekly", "--from", "2026-07-01", "--to", "2026-07-07",
        ]);
        expect(captured.weekly).toHaveLength(1);
        expect(captured.weekly[0]).toMatchObject({
            dateRangeStart: "2026-07-01T00:00:00.000Z",
            dateRangeEnd: "2026-07-07T23:59:59.999Z",
        });
    });

    it("accepts a date-only exclusive seven-day weekly boundary", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync([
            "node", "clk115", "reports", "weekly", "--from", "2026-07-27", "--to", "2026-08-03",
        ]);

        expect(captured.weekly).toHaveLength(1);
        expect(captured.weekly[0]).toMatchObject({
            dateRangeStart: "2026-07-27T00:00:00.000Z",
            dateRangeEnd: "2026-08-02T23:59:59.999Z",
        });
    });

    it("accepts the live exclusive seven-day weekly boundary", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync([
            "node", "clk115", "reports", "weekly", "--from", "2026-07-27T00:00:00.000Z", "--to",
            "2026-08-03T00:00:00.000Z",
        ]);

        expect(captured.weekly).toHaveLength(1);
        expect(captured.weekly[0]).toMatchObject({
            dateRangeStart: "2026-07-27T00:00:00.000Z",
            dateRangeEnd: "2026-08-02T23:59:59.999Z",
        });
    });

    it("rejects numeric-offset weekly bounds before the reports host call", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync([
                "node", "clk115", "reports", "weekly", "--from", "2026-03-23T00:00:00+01:00", "--to",
                "2026-03-30T00:00:00+02:00",
            ]),
        ).rejects.toThrow(/full-seconds weekly timestamp/u);
        expect(captured.weekly).toHaveLength(0);
    });

    it("accepts supported lowercase-T and zone-less weekly timestamps", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync([
            "node", "clk115", "reports", "weekly", "--from", " 2026-07-27t00:00:00 ", "--to", " 2026-08-03T00:00:00Z ",
        ]);

        expect(captured.weekly[0]).toMatchObject({
            dateRangeStart: "2026-07-27t00:00:00",
            dateRangeEnd: "2026-08-02T23:59:59.999Z",
        });
    });

    it.each([
        ["2026-07-27 00:00:00Z", "2026-08-03 00:00:00Z"],
        ["2026-07-27T00:00:00z", "2026-08-03T00:00:00z"],
        ["2026-07-27T00:00", "2026-08-03T00:00"],
        [
            "2026-07-27T00:00:00.1234567890Z",
            "2026-08-03T00:00:00.1234567890Z",
        ],
    ])("rejects a weekly timestamp form the reports host does not accept (%s)", async (from, to) => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync(["node", "clk115", "reports", "weekly", "--from", from, "--to", to]),
        ).rejects.toThrow(/full-seconds weekly timestamp/u);
        expect(captured.weekly).toHaveLength(0);
    });

    it.each([
        ["--from", ""],
        ["--to", "   "],
    ])("rejects an explicitly empty weekly %s before resolving the range", async (option, value) => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync(["node", "clk115", "reports", "weekly", option, value]),
        ).rejects.toThrow(new RegExp(`${option} must not be empty`, "u"));
        expect(captured.weekly).toHaveLength(0);
    });

    it("accepts a second-precision inclusive weekly window", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync([
            "node", "clk115", "reports", "weekly", "--from", "2026-03-23T00:00:00Z", "--to", "2026-03-29T23:59:59Z",
        ]);

        expect(captured.weekly).toHaveLength(1);
        expect(captured.weekly[0]).toMatchObject({
            dateRangeStart: "2026-03-23T00:00:00Z",
            dateRangeEnd: "2026-03-29T23:59:59Z",
        });
    });

    it("rejects an inclusive weekly window before the final second of the final day", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync([
                "node", "clk115", "reports", "weekly", "--from", "2026-03-23T00:00:00Z", "--to", "2026-03-29T23:59:58Z",
            ]),
        ).rejects.toThrow(/exact seven-day interval/u);
        expect(captured.weekly).toHaveLength(0);
    });

    it("rejects a weekly window that spans eight displayed dates", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync([
                "node", "clk115", "reports", "weekly", "--from", "2026-08-03T23:59:59Z", "--to", "2026-08-11T00:00:00Z",
            ]),
        ).rejects.toThrow(/exact seven-day interval/u);
        expect(captured.weekly).toHaveLength(0);
    });

    it("rejects a non-midnight weekly window", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync([
                "node", "clk115", "reports", "weekly", "--from", "2026-08-03T01:00:00Z", "--to", "2026-08-10T00:00:00Z",
            ]),
        ).rejects.toThrow(/exact seven-day interval/u);
        expect(captured.weekly).toHaveLength(0);
    });

    it("rejects a non-seven-day weekly window before the SDK call", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync([
                "node", "clk115", "reports", "weekly", "--from", "2026-07-01", "--to", "2026-07-31",
            ]),
        ).rejects.toThrow(/exact seven-day interval/i);
        expect(captured.weekly).toHaveLength(0);
    });

    it("rejects timestamps that merely touch seven UTC calendar dates", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync([
                "node", "clk115", "reports", "weekly", "--from", "2026-07-01T23:00:00.000Z", "--to",
                "2026-07-07T00:00:00.000Z",
            ]),
        ).rejects.toThrow(/exact seven-day interval/i);
        expect(captured.weekly).toHaveLength(0);
    });

    it("rejects unknown weekly grouping before the SDK call", async () => {
        const { client, captured } = makeClient();
        await expect(
            makeProgram(client).parseAsync(["node", "clk115", "reports", "weekly", "--group", "CLIENT"]),
        ).rejects.toThrow(/Unknown --group for the weekly report/i);
        expect(captured.weekly).toHaveLength(0);
    });

    it("attendance sends workspaceId, range, and the page in the required attendanceFilter", async () => {
        const { client, captured } = makeClient();
        await makeProgram(client).parseAsync(["node", "clk115", "reports", "attendance"]);
        expect(captured.attendance).toHaveLength(1);
        expect(captured.attendance[0]).toMatchObject({ workspaceId: "ws-1" });
        expect(captured.attendance[0]!.dateRangeStart).toBeTypeOf("string");
        expect(captured.attendance[0]!.dateRangeEnd).toBeTypeOf("string");
        expect(captured.attendance[0]!.attendanceFilter).toEqual({ page: 1, pageSize: 50 });
    });
});

describe("report output", () => {
    const rows = [{ _id: "a", duration: 1 }, { _id: "b", duration: 2 }];
    const printed = () => logSpy.mock.calls.map((call: unknown[]) => String(call[0]));
    const report = async (command: string, data: unknown, ...options: string[]) => {
        const { client } = makeClient({ report: data });
        await makeProgram(client).parseAsync(["node", "clk115", "reports", command, ...options]);
        return printed();
    };

    const money = (...amounts: [string, number][]) => [{ type: "EARNED", value: 1, amountByCurrency: amounts.map(([currency, amount]) => ({ currency, amount })) }];
    const website = { _id: "p1", name: "Website", nameLowerCase: "website", color: "#03A9F4", duration: 5400, amounts: money(["USD", 15050]) };
    const app = { _id: "p2", name: "App", nameLowerCase: "app", color: "#8BC34A", duration: 3600, amounts: money(["USD", 10000], ["EUR", 7500]) };
    const totals = [{ totalTime: 9000, amounts: money(["USD", 25050], ["EUR", 7500]) }];

    describe("for people", () => {
        const days = [{ date: "2026-12-14", duration: 5400 }, { date: "2026-12-15", duration: 0 }];
        const entry = {
            _id: "e1", description: "Copy", userName: "Ann", projectName: "Website", clientName: "Acme", taskName: null, tagIds: ["t1"], tags: [{ _id: "t1", name: "remote" }],
            timeInterval: { start: "2026-12-14T08:00:00Z", end: "2026-12-14T09:30:00Z", duration: 5400, timeZone: "UTC" }, billable: true, amount: 15050, currency: "USD", userCustomFields: [],
        };

        it.each([
            ["summary", [], { totals, groupOne: [website, app] }, ["client,project,hours,amount USD,amount EUR", ",Website,1.5,150.50,", ",App,1,100.00,75.00"]],
            ["summary", ["--groups", "CLIENT,PROJECT"], { totals, groupOne: [{ _id: "c1", name: "Acme", duration: 9000, amounts: [], children: [website, app] }] },
                ["client,project,hours,amount USD,amount EUR", "Acme,Website,1.5,150.50,", "Acme,App,1,100.00,75.00"]],
            ["summary", ["--groups", "USER,PROJECT"], { totals, groupOne: [{ _id: "u1", name: "Ann", duration: 7200, amounts: [], children: [
                { _id: "p1", name: "Support", clientName: "Acme", duration: 3600 }, { _id: "p2", name: "Support", clientName: "Globex", duration: 3600 }] }] },
                ["user,client,project,hours", "Ann,Acme,Support,1", "Ann,Globex,Support,1"]],
            ["summary", ["--groups", "TAG"], { totals, groupOne: [{ _id: "", name: null, duration: 1800, amounts: [] }] }, ["tag,hours", "(none),0.5"]],
            ["weekly", [], { totals, groupOne: [{ ...website, name: "Ann", days, children: [website] }] }, ["user,2026-12-14,2026-12-15,hours,amount USD", "Ann,1.5,0,1.5,150.50"]],
            ["detailed", [], { totals, timeentries: [entry] }, ["id,start,end,hours,description,user,client,project,task,tags,billable,amount USD",
                "e1,2026-12-14T08:00:00Z,2026-12-14T09:30:00Z,1.5,Copy,Ann,Acme,Website,,remote,true,150.50"]],
        ] as [string, string[], unknown, string[]][])("%s %j prints hours and money, one row each, as csv", async (command, options, data, lines) => {
            expect(await report(command, data, "--output", "csv", ...options)).toEqual(lines);
        });

        // Rows 125 and 128: the days of a group leave out the time that has no amount, and the days of its children have it.
        it.each([[125, "USER"], [128, "PROJECT"]])("weekly row %i: the hours of the days add up to the hours of the week", async (row, group) => {
            const recording = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/report-surface-summary-weekly.json", import.meta.url), "utf8")) as { rows: { response: unknown }[] };
            const [head = "", ...lines]: string[] = await report("weekly", recording.rows[row]!.response, "--output", "csv", "--group", group);
            const names = head.split(","), days = names.flatMap((name, index) => (/^\d{4}-/.test(name) ? [index] : []));
            expect(days).toHaveLength(7);
            expect(lines).toHaveLength(5);
            for (const line of lines) {
                const cells = line.split(",");
                expect(days.reduce((sum, index) => sum + Number(cells[index]), 0)).toBeCloseTo(Number(cells[names.indexOf("hours")]), 2);
            }
            if (group === "PROJECT") expect(names.slice(0, 2)).toEqual(["client", "project"]);
        });

        it("prints hours that add up to the total also for short entries", async () => {
            const call = (id: string) => ({ ...entry, _id: id, timeInterval: { ...entry.timeInterval, duration: 1200 } });
            const data = { totals: [{ totalTime: 36_000 }], timeentries: Array.from({ length: 30 }, (_, index) => call(String(index))) };
            const [head = "", ...lines]: string[] = await report("detailed", data, "--output", "csv");
            const column = head.split(",").indexOf("hours");
            const sum = lines.reduce((hours, line) => hours + Number(line.split(",")[column]), 0);
            expect(sum.toFixed(2)).toBe("10.00");

            logSpy.mockClear();
            expect((await report("detailed", data)).join("\n")).toContain("Total: 10 hours");
        });

        it.each([["summary", { totals, groupOne: [website, app] }], ["attendance", { totals: [], entities: rows }]])("%s prints rows, not JSON, as a table", async (command, data) => {
            const text = (await report(command, data)).join("\n");
            expect(text).not.toMatch(/[{}[\]]/);
            expect(text.split("\n").length).toBeGreaterThan(4);
            if (command === "summary") expect(text).toContain("Total: 2.5 hours, amount USD 250.50, amount EUR 75.00");
        });

        it("keeps Clockify's answer as json", async () => {
            const data = { totals, groupOne: [website] };
            expect(JSON.parse((await report("summary", data, "--output", "json")).join("\n"))).toEqual(data);
        });
    });

    it.each([
        ["attendance", { totals: [], groupOne: rows }],
        ["attendance", { totals: [], entities: rows }],
        ["attendance", { totals: [], groupOne: [], entities: rows }],
    ])("%s prints its rows, not the report around them, as csv: %j", async (command, data) => {
        expect(await report(command, data, "--output", "csv")).toEqual(["_id,duration", "a,1", "b,2"]);
    });

    it.each([
        ["summary", ["--groups", "PROJECT,TASK"], ["client,project,task,hours"]],
        ["detailed", [], ["id,start,end,hours,description,user,client,project,task,tags,billable"]],
        ["weekly", [], ["user,hours"]],
        ["weekly", ["--group", "PROJECT"], ["client,project,hours"]],
        ["attendance", [], []],
    ])("%s %j without time prints the header alone as csv", async (command, options, lines) => {
        for (const data of [{ totals: [{ totalTime: 0 }] }, { totals: [null], timeentries: [], groupOne: [] }, null, undefined]) {
            logSpy.mockClear();
            expect(await report(command, data, "--output", "csv", ...options)).toEqual(lines);
        }
    });

    describe.each(["summary", "detailed", "weekly", "attendance"])("%s", (command) => {
        it.each([[null, "null"], [undefined, "null"], ["no report", '"no report"']])("prints the answer %j as it is", async (data, text) => {
            expect(await report(command, data, "--output", "json")).toEqual([text]);
            logSpy.mockClear();
            expect((await report(command, data)).join("\n")).toContain(data === "no report" ? "no report" : "value");
            logSpy.mockClear();
            if (data === "no report") expect(await report(command, data, "--output", "csv")).toEqual(["value", "no report"]);
        });

        it.each([[{ message: "maintenance" }, ["message", "maintenance"]], [[{ id: "a" }], ["id", "a"]]])(
            "prints %j, which is no report, as it is in csv",
            async (data, lines) => {
                expect(await report(command, data, "--output", "csv")).toEqual(lines);
            },
        );
    });

    it.each([[{ totals: [], timeEntries: rows }], [{ totals: [], timeentries: [], timeEntries: rows }], [{ timeentries: rows }]])("detailed finds its entries in %j", async (data) => {
        expect((await report("detailed", data, "--output", "csv")).slice(1).map((line: string) => line.split(",")[0])).toEqual(["a", "b"]);
    });

    it.each(["json", "ndjson"])("stays one report as %s, whose rows can be selected", async (mode) => {
        const data = { totals: [], timeentries: rows };
        expect(JSON.parse((await report("detailed", data, "--output", mode)).join("\n"))).toEqual(data);
        logSpy.mockClear();
        const lines = await report("detailed", data, "--output", mode, "--select", "timeentries");
        expect(mode === "ndjson" ? lines.map((line: string) => JSON.parse(line) as unknown) : JSON.parse(lines.join("\n"))).toEqual(rows);
    });

    it.each([
        [["--page-size", "2"], "Page 1 is full (2 entries). Read on with --page 2."],
        [["--page-size", "2", "--page", "3"], "Page 3 is full (2 entries). Read on with --page 4."],
        [["--page-size", "3"], undefined],
        [[], undefined],
    ])("detailed says when the page may not be the last: %j", async (options, warning) => {
        const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await report("detailed", { timeentries: rows }, "--output", "csv", ...options);
        expect(error.mock.calls.map(([line]) => String(line))).toEqual(warning === undefined ? [] : [`WARN ${warning}`]);
        error.mockRestore();
    });
});

describe("reports --time-view-mode", () => {
    const cases = [
        ["summary", "summary"],
        ["detailed", "detailed"],
        ["weekly", "weekly"],
        ["attendance", "attendance"],
    ] as const;

    for (const [command, key] of cases) {
        it(`${command} forwards a case-insensitive --time-view-mode as the timeViewMode query value`, async () => {
            const { client, captured } = makeClient();
            await makeProgram(client).parseAsync([
                "node", "clk115", "reports", command, "--time-view-mode", "aggregated_time_view",
            ]);
            expect(captured[key][0]!.timeViewMode).toBe("AGGREGATED_TIME_VIEW");
        });

        it(`${command} omits timeViewMode when the flag is absent`, async () => {
            const { client, captured } = makeClient();
            await makeProgram(client).parseAsync(["node", "clk115", "reports", command]);
            expect(captured[key][0]).not.toHaveProperty("timeViewMode");
        });

        it(`${command} rejects a value outside the wire enum before the SDK call`, async () => {
            const { client, captured } = makeClient();
            await expect(
                makeProgram(client).parseAsync(["node", "clk115", "reports", command, "--time-view-mode", "ORIGINAL"]),
            ).rejects.toThrow(/Unknown --time-view-mode "ORIGINAL"\. Provide one of: TIME_SENSITIVE_VIEW, AGGREGATED_TIME_VIEW\./);
            expect(captured[key]).toHaveLength(0);
        });
    }
});
