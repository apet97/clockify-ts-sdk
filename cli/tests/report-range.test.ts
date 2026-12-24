import { createClockifyClient } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { registerReportsCommand } from "../src/commands/reports.js";

// Clockify reads the bounds of a report as the time on a clock in `timeZone`, or in the caller's own zone without one, whatever a Z says
// (reports-shape-20261213035458398, cases utc, la-wall and la-instant). The twin answers in the same way.

interface World {
    /** The instant at which the command runs. */
    readonly now: string;
    readonly zone: string;
    readonly weekStart?: string;
    /** Entries of 15 minutes: a name and the instant of the start. */
    readonly entries?: Readonly<Record<string, string>>;
    readonly userStatus?: number;
    /** What Clockify gives as the time zone of the account instead of `zone`. */
    readonly statedZone?: string | null;
}

afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
});

async function run({ now, zone, weekStart, entries = {}, userStatus, statedZone }: World, ...args: string[]) {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.useFakeTimers({ now: new Date(now), toFake: ["Date"] });
    const twin = createClockifyEmulator({ timeZone: zone, now, rateLimit: false });
    const state = twin.state as unknown as { users: { settings: Record<string, unknown> }[]; entries: unknown[] };
    state.entries.length = 0;
    if (weekStart) state.users[0]!.settings = { ...state.users[0]!.settings, weekStart };
    const asked: Record<string, unknown>[] = [];
    const client = createClockifyClient({
        apiKey: "offline",
        retryPolicy: false,
        fetch: async (input, init) => {
            const sent = new Request(input, init);
            const { pathname } = new URL(sent.url);
            if (userStatus && pathname.endsWith("/user")) return Response.json({ message: "no answer" }, { status: userStatus });
            if (statedZone !== undefined && pathname.endsWith("/user")) {
                const user = await (await twin.fetch(sent)).json() as { settings: Record<string, unknown> };
                return Response.json({ ...user, settings: { ...user.settings, timeZone: statedZone } });
            }
            if (!pathname.includes("/reports/")) return twin.fetch(sent);
            const body = await sent.text();
            asked.push(JSON.parse(body) as Record<string, unknown>);
            return twin.fetch(sent.url, { method: "POST", headers: sent.headers, body });
        },
    });
    for (const [description, start] of Object.entries(entries)) {
        const end = new Date(Date.parse(start) + 900_000).toISOString();
        await client.timeEntries.create({ workspaceId: twin.workspaceId, body: { start, end, description } });
    }
    const program = new Command().exitOverride().option("--json").option("--output <mode>").option("--select <path>");
    registerReportsCommand(program, { loadConfig: () => ({ apiKey: "k", workspaceId: twin.workspaceId }), buildClient: () => client });
    await program.parseAsync(["node", "clk115", "--output", "json", "reports", ...args]);
    const report = JSON.parse(String(out.mock.calls.at(-1)?.[0])) as { totals: { totalTime?: number }[]; timeentries?: { description: string }[] };
    const { dateRangeStart, dateRangeEnd, timeZone } = asked.at(-1) ?? {};
    return {
        names: (report.timeentries ?? []).map((entry) => entry.description).sort(),
        seconds: report.totals[0]?.totalTime,
        asked: { dateRangeStart, dateRangeEnd, timeZone },
        stderr: err.mock.calls.map(([line]) => String(line)).join("\n"),
    };
}

describe("the days of a report are the caller's days", () => {
    // 20:00 on 15 December in Los Angeles. In UTC it is the 16th.
    const evening: World = {
        now: "2026-12-16T04:00:00Z",
        zone: "America/Los_Angeles",
        entries: {
            "14th 23:30": "2026-12-15T07:30:00Z",
            "15th 09:00": "2026-12-15T17:00:00Z",
            "15th 19:00": "2026-12-16T03:00:00Z",
            "16th 08:00": "2026-12-16T16:00:00Z",
        },
    };

    it.each([
        ["today", ["--period", "today"], ["15th 09:00", "15th 19:00"]],
        ["yesterday", ["--period", "yesterday"], ["14th 23:30"]],
        ["relative days", ["--from", "yesterday", "--to", "today"], ["14th 23:30", "15th 09:00", "15th 19:00"]],
        ["a date", ["--from", "2026-12-16", "--to", "2026-12-16"], ["16th 08:00"]],
        ["a time without a zone", ["--from", "2026-12-15T18:00:00", "--to", "2026-12-15T20:00:00"], ["15th 19:00"]],
    ])("in the evening in Los Angeles: %s", async (_case, args, names) => {
        const { names: found, asked } = await run(evening, "detailed", ...args);

        expect(found).toEqual(names);
        expect(asked.timeZone).toBe("America/Los_Angeles");
    });

    it.each([
        ["Z", ["--from", "2026-12-15T17:00:00Z", "--to", "2026-12-15T18:00:00Z"]],
        ["an offset", ["--from", "2026-12-15T09:00:00-08:00", "--to", "2026-12-15T19:00:00+01:00"]],
    ])("takes a time with %s as that instant", async (_case, args) => {
        expect((await run(evening, "detailed", ...args)).names).toEqual(["15th 09:00"]);
    });

    it("in the morning in Tokyo, the default period is the month that has begun there", async () => {
        // 08:00 on 1 December in Tokyo. In UTC it is still 30 November.
        const { seconds, asked } = await run({
            now: "2026-11-30T23:00:00Z",
            zone: "Asia/Tokyo",
            entries: { "30 November 23:30": "2026-11-30T14:30:00Z", "1 December 07:00": "2026-11-30T22:00:00Z" },
        }, "summary");

        expect(seconds).toBe(900);
        expect(asked).toEqual({ dateRangeStart: "2026-12-01T00:00:00.000Z", dateRangeEnd: "2026-12-01T08:00:00.000Z", timeZone: "Asia/Tokyo" });
    });

    // Los Angeles leaves daylight saving on 1 November at 02:00: midnight is 07:00Z before it and 08:00Z after it.
    it.each([
        ["this_month", ["1 November 00:30", "2 November 19:30"]],
        ["last_7_days", ["26 October 20:30", "31 October 23:30", "1 November 00:30", "2 November 19:30"]],
    ])("a period over a clock change keeps the caller's days on both sides: %s", async (period, names) => {
        const { names: found } = await run({
            now: "2026-11-03T04:00:00Z",
            zone: "America/Los_Angeles",
            entries: {
                "26 October 19:30": "2026-10-27T02:30:00Z",
                "26 October 20:30": "2026-10-27T03:30:00Z",
                "31 October 23:30": "2026-11-01T06:30:00Z",
                "1 November 00:30": "2026-11-01T07:30:00Z",
                "2 November 19:30": "2026-11-03T03:30:00Z",
            },
        }, "detailed", "--period", period);

        expect(found).toEqual([...names].sort());
    });

    it("counts a week from the day that the caller's week starts on, as the reviews of the MCP server do", async () => {
        const sunday = { ...evening, weekStart: "SUNDAY" };
        const day = (from: string, to: string) => ({ dateRangeStart: from, dateRangeEnd: to, timeZone: "America/Los_Angeles" });

        expect((await run(sunday, "detailed", "--period", "this_week")).asked).toEqual(day("2026-12-13T00:00:00.000Z", "2026-12-15T20:00:00.000Z"));
        expect((await run(sunday, "detailed", "--from", "last week", "--to", "last week")).asked).toEqual(day("2026-12-06T00:00:00.000Z", "2026-12-12T23:59:59.999Z"));
        expect((await run(sunday, "weekly")).asked).toEqual(day("2026-12-06T00:00:00.000Z", "2026-12-12T23:59:59.999Z"));
        expect((await run(evening, "weekly")).asked).toEqual(day("2026-12-07T00:00:00.000Z", "2026-12-13T23:59:59.999Z"));
    });
});

describe("a weekly report outside UTC", () => {
    const losAngeles: World = { now: "2026-12-16T04:00:00Z", zone: "America/Los_Angeles" };

    it("takes the instants of midnight in the caller's zone", async () => {
        const { asked } = await run(losAngeles, "weekly", "--from", "2026-12-07T08:00:00Z", "--to", "2026-12-14T08:00:00.000Z");

        expect(asked).toEqual({ dateRangeStart: "2026-12-07T00:00:00Z", dateRangeEnd: "2026-12-13T23:59:59.999Z", timeZone: "America/Los_Angeles" });
    });

    // Clockify counts an entry at the end of the range (live-attendance-more.json, rows 59 to 61).
    it.each([
        ["2026-12-07", "2026-12-14"],
        ["2026-12-07", "2026-12-13"],
        ["2026-12-07T00:00:00", "2026-12-14T00:00:00"],
        ["2026-12-07T08:00:00Z", "2026-12-14T08:00:00Z"],
    ])("leaves an entry at the midnight after the week to the next week: %s to %s", async (from, to) => {
        const entries = { "the last quarter of the week": "2026-12-14T07:45:00Z", "the first of the next week": "2026-12-14T08:00:00Z" };

        expect((await run({ ...losAngeles, entries }, "weekly", "--from", from, "--to", to)).seconds).toBe(900);
    });

    it("refuses midnight in UTC, which is no midnight there, and names the zone", async () => {
        await expect(run(losAngeles, "weekly", "--from", "2026-12-07T00:00:00Z", "--to", "2026-12-14T00:00:00Z"))
            .rejects.toThrow(/exact seven-day interval in America\/Los_Angeles/);
    });
});

describe("an attendance report", () => {
    // Clockify answers 400 to a range that does not begin and end with a day.
    it.each([
        ["this_month", "2026-12-01", "2026-12-15"],
        ["last_7_days", "2026-12-09", "2026-12-15"],
        ["last_week", "2026-12-07", "2026-12-13"],
    ])("covers whole days: %s", async (period, from, through) => {
        const { asked } = await run({ now: "2026-12-16T04:00:00Z", zone: "America/Los_Angeles" }, "attendance", "--period", period);

        expect(asked).toEqual({ dateRangeStart: `${from}T00:00:00.000Z`, dateRangeEnd: `${through}T23:59:59.999Z`, timeZone: "America/Los_Angeles" });
    });
});

describe("a time zone that cannot be read", () => {
    it("runs the report in UTC, sends that zone and says so on stderr", async () => {
        const { asked, stderr } = await run({ now: "2026-12-16T04:00:00Z", zone: "America/Los_Angeles", userStatus: 500 }, "detailed", "--period", "today");

        expect(asked).toEqual({ dateRangeStart: "2026-12-16T00:00:00.000Z", dateRangeEnd: "2026-12-16T23:59:59.999Z", timeZone: "UTC" });
        expect(stderr).toMatch(/WARN .*time zone.*UTC/);
    });

    it.each([["missing", null], ["empty", ""], ["unknown", "Mars/Olympus"]])("does the same when the account's time zone is %s", async (_form, statedZone) => {
        const { asked, stderr } = await run({ now: "2026-12-16T04:00:00Z", zone: "America/Los_Angeles", statedZone }, "detailed", "--period", "today");
        expect(asked).toMatchObject({ timeZone: "UTC", dateRangeStart: expect.stringMatching(/^2026-12-16T00:00:00/) });
        expect(stderr).toMatch(/WARN .*time zone.*UTC/);
    });
});
