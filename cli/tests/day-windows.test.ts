import { createClockifyClient } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import type { ClockifyClient } from "../src/client.js";
import { registerAuditLogCommand } from "../src/commands/auditlog.js";
import { registerTimeOffCommand } from "../src/commands/timeoff.js";

afterEach(() => vi.restoreAllMocks());

/** Runs a command and gives its stdout and stderr. */
async function run(client: ClockifyClient, workspaceId: string, ...args: string[]) {
    const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const program = new Command().exitOverride().option("--json").option("--output <mode>").option("--select <path>");
    const services = { loadConfig: () => ({ apiKey: "k", workspaceId }), buildClient: () => client };
    registerTimeOffCommand(program, services);
    registerAuditLogCommand(program, services);
    await program.parseAsync(["node", "clk115", "--output", "json", ...args]);
    return { stdout: String(out.mock.calls.at(-1)?.[0]), stderr: err.mock.calls.map(([line]) => String(line)).join("\n") };
}

// A day off lasts from midnight to midnight in the time zone of the person (live-time-off.json rows 7 to 30).
describe("timeoff list with a calendar date", () => {
    it.each(["America/Los_Angeles", "Europe/Belgrade", "Pacific/Auckland", "UTC"])("finds the days off of that date and no neighbour: %s", async (timeZone) => {
        const twin = createClockifyEmulator({ timeZone, now: "2026-12-01T12:00:00Z", rateLimit: false });
        const { workspaceId, userId } = twin;
        (twin.state as unknown as { timeOffRequests: unknown[] }).timeOffRequests.length = 0;
        const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: twin.fetch });
        const { id } = await client.timeOffPolicies.create({
            workspaceId, name: "Days", timeUnit: "DAYS", allowNegativeBalance: true, approve: { requiresApproval: true }, users: { ids: [userId], contains: "CONTAINS", status: "ALL" },
        });
        for (const day of ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17"]) {
            await client.timeOff.submit({ workspaceId, policyId: id!, body: { note: day, timeOffPeriod: { period: { start: day, days: 1 } } } });
        }

        const { stdout, stderr } = await run(client, workspaceId, "timeoff", "list", "--start", "2026-12-15", "--end", "2026-12-16");

        expect((JSON.parse(stdout) as { note: string }[]).map(({ note }) => note).sort()).toEqual(["2026-12-15", "2026-12-16"]);
        expect(stderr).toBe("");
    });
});

describe("audit-log search with a calendar date", () => {
    const search = async (getCurrentUser: () => Promise<unknown>, start: string, end: string) => {
        const asked: { start: string; end: string }[] = [];
        const users = { getCurrentUser: vi.fn(getCurrentUser) };
        const client = { users, auditLogReport: { search: async (request: { start: string; end: string }) => (asked.push(request), []) } };
        const { stderr } = await run(client as unknown as ClockifyClient, "ws-1", "audit-log", "search", "--actions", "CREATE_TAG", "--start", start, "--end", end);
        return { bounds: [asked[0]?.start, asked[0]?.end], stderr, reads: users.getCurrentUser.mock.calls.length };
    };
    const zone = (timeZone: unknown) => async () => ({ settings: { timeZone } });

    it.each([
        ["America/Los_Angeles", "2026-12-15T08:00:00Z", "2026-12-17T07:59:59Z"],
        ["Pacific/Auckland", "2026-12-14T11:00:00Z", "2026-12-16T10:59:59Z"],
        ["UTC", "2026-12-15T00:00:00Z", "2026-12-16T23:59:59Z"],
    ])("asks for whole days in the caller's time zone: %s", async (timeZone, from, to) => {
        expect(await search(zone(timeZone), "2026-12-15", "2026-12-16")).toEqual({ bounds: [from, to], stderr: "", reads: 1 });
    });

    it("keeps an instant beside a date, and reads no time zone for two instants", async () => {
        expect((await search(zone("America/Los_Angeles"), "2026-12-15T10:00:00Z", "2026-12-16")).bounds).toEqual(["2026-12-15T10:00:00Z", "2026-12-17T07:59:59Z"]);
        expect(await search(zone("America/Los_Angeles"), "2026-12-15T10:00:00Z", "2026-12-16T10:00:00Z"))
            .toEqual({ bounds: ["2026-12-15T10:00:00Z", "2026-12-16T10:00:00Z"], stderr: "", reads: 0 });
    });

    it.each([
        ["the account cannot be read", async () => { throw new Error("no answer"); }],
        ["the account has no time zone", zone(null)],
        ["the time zone does not exist", zone("Mars/Base")],
    ])("takes days in UTC and says so when %s", async (_case, getCurrentUser) => {
        const { bounds, stderr } = await search(getCurrentUser, "2026-12-15", "2026-12-16");
        expect(bounds).toEqual(["2026-12-15T00:00:00Z", "2026-12-16T23:59:59Z"]);
        expect(stderr).toContain("Your Clockify time zone could not be read. The dates are days in UTC.");
    });
});
