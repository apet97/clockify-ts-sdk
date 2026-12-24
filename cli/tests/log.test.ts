import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerLogCommand } from "../src/commands/log.js";
import type { Services } from "../src/commands/types.js";

import { twinCli } from "./twin-cli.js";

function makeClient(): { client: ClockifyClient; created: Record<string, unknown>[] } {
    const created: Record<string, unknown>[] = [];
    const client = {
        timeEntries: {
            create: async (body: Record<string, unknown>) => {
                created.push(body);
                return { id: "te-1", ...body };
            },
        },
        projects: { get: () => Promise.resolve({}), list: async () => [{ id: "p-1", name: "p-1" }] },
        tasks: { get: () => Promise.resolve({}), list: async () => [{ id: "tk-1", name: "tk-1" }] },
        tags: { list: async () => [{ id: "t-1", name: "t-1" }] },
    };
    return { client: client as unknown as ClockifyClient, created };
}

function makeProgram(client: ClockifyClient): Command {
    const program = new Command();
    program.exitOverride();
    program.option("--json", "Emit JSON.", false);
    const services: Services = {
        loadConfig: () => ({ apiKey: "k", workspaceId: "ws-1" }),
        buildClient: () => client,
    };
    registerLogCommand(program, services);
    return program;
}

function run(client: ClockifyClient, args: string[]): Promise<Command> {
    return makeProgram(client).parseAsync(["node", "clk115", "log", ...args]);
}

function runJson(client: ClockifyClient, args: string[]): Promise<Command> {
    return makeProgram(client).parseAsync(["node", "clk115", "--json", "log", ...args]);
}

const END = "2026-06-01T10:00:00.000Z";

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    logSpy.mockRestore();
});

describe("log command", () => {
    it.each([["1h30m"], ["90"], ["PT1H30M"]])(
        "derives start = end - duration for %s (90 minutes)",
        async (duration) => {
            const { client, created } = makeClient();
            await run(client, [duration, "wrote tests", "--end", END]);
            const body = (created[0] as { body?: { end?: string; start?: string } } | undefined)?.body;
            expect(body?.end).toBe(END);
            expect(body?.start).toBe("2026-06-01T08:30:00.000Z");
        },
    );

    it("rejects an unparseable duration", async () => {
        const { client } = makeClient();
        await expect(run(client, ["banana", "work", "--end", END])).rejects.toThrow(
            /could not parse duration/,
        );
    });

    it("rejects an invalid --end timestamp", async () => {
        const { client, created } = makeClient();
        await expect(run(client, ["30m", "work", "--end", "not-a-date"])).rejects.toThrow(
            /not a valid time/,
        );
        expect(created).toHaveLength(0);
    });

    it.each(["2026-06-01", "01/02/2026", "2026-02-30T00:00:00Z"])(
        "rejects non-RFC3339 or impossible --end value %j before the write",
        async (end) => {
            const { client, created } = makeClient();
            await expect(run(client, ["30m", "work", "--end", end])).rejects.toThrow(
                /not a valid time/,
            );
            expect(created).toHaveLength(0);
        },
    );

    it("accepts an RFC3339 offset and fractional seconds", async () => {
        const { client, created } = makeClient();
        await run(client, ["30m", "work", "--end", "2026-06-01T12:30:00.123456+02:30"]);
        const body = (created[0] as { body?: { end?: string; start?: string } } | undefined)?.body;
        expect(body?.end).toBe("2026-06-01T10:00:00.123Z");
        expect(body?.start).toBe("2026-06-01T09:30:00.123Z");
    });

    it("errors when --task is given without --project", async () => {
        const { client } = makeClient();
        await expect(run(client, ["30m", "work", "--end", END, "--task", "tk-1"])).rejects.toThrow(
            /--task requires --project/,
        );
    });

    it("passes project, tag, and billable through to the entry body", async () => {
        const { client, created } = makeClient();
        await run(client, [
            "30m",
            "work",
            "--end",
            END,
            "--project",
            "p-1",
            "--tag",
            "t-1",
            "--billable",
        ]);
        expect((created[0] as { body?: unknown }).body).toMatchObject({
            projectId: "p-1",
            tagIds: ["t-1"],
            billable: true,
        });
    });

    it("resolves --task to an id and forwards it in the entry body", async () => {
        const { client, created } = makeClient();
        await run(client, [
            "30m",
            "work",
            "--end",
            END,
            "--project",
            "p-1",
            "--task",
            "tk-1",
        ]);
        expect((created[0] as { body?: unknown }).body).toMatchObject({
            projectId: "p-1",
            taskId: "tk-1",
        });
    });

    it("prints additive receipt fields while keeping top-level id", async () => {
        const { client } = makeClient();
        await runJson(client, ["30m", "work", "--end", END]);
        const payload = JSON.parse(logSpy.mock.calls[0]?.[0] as string);
        expect(payload.id).toBe("te-1");
        expect(payload.ok).toBe(true);
        expect(payload.action).toBe("entries.log");
        expect(payload.ids.entryId).toBe(payload.id);
        expect(payload.changed.created[0].id).toBe(payload.id);
    });
});

describe("log --end without a zone", () => {
    const belgrade = () => {
        const { twin, client, cli } = twinCli({ timeZone: "Europe/Belgrade" });
        const create = vi.spyOn(client.timeEntries, "create"), readUser = vi.spyOn(client.users, "getCurrentUser");
        const stored = async (...end: string[]) => {
            const { code, out, err } = await cli("log", "1h", "Meeting", "--end", ...end, "--json");
            expect(err).toBe("");
            expect(code).toBe(0);
            const { id } = JSON.parse(out) as { id: string };
            return (await client.timeEntries.get({ workspaceId: twin.workspaceId, timeEntryId: id })).timeInterval;
        };
        return { client, cli, create, readUser, stored };
    };

    afterEach(() => vi.useRealTimers());

    it.each([
        ["2026-12-01T17:00", "2026-12-01T16:00:00Z"],
        ["2026-12-01 17:00:30", "2026-12-01T16:00:30Z"],
        ["2026-06-01T17:00", "2026-06-01T15:00:00Z"],
    ])("reads %s on the clock of the profile", async (end, instant) => {
        expect((await belgrade().stored(end)).end).toBe(instant);
    });

    it("reads a time without a date as today, and asks for the date when it is still to come", async () => {
        vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T17:30:00Z") });
        const { cli, create, stored } = belgrade();
        expect((await stored("17:00")).end).toBe("2026-12-01T16:00:00Z");
        create.mockClear();

        const { code, err } = await cli("log", "1h", "Meeting", "--end", "23:30", "--json");
        expect(code).toBe(2);
        expect((JSON.parse(err) as { error: string }).error).toContain("Give the date too, such as 2026-11-30T23:30");
        expect(create).not.toHaveBeenCalled();
    });

    it.each([
        ["the clock skips", "2026-03-29T02:30", /does not exist/],
        ["the clock shows twice", "2026-10-25T02:30", /twice/],
    ])("refuses a time that %s, before the write", async (_, end, why) => {
        const { cli, create } = belgrade();
        const { code, err } = await cli("log", "1h", "Meeting", "--end", end);
        expect(code).toBe(2);
        expect(err).toMatch(why);
        expect(create).not.toHaveBeenCalled();
    });

    it("refuses a local time when the profile cannot be read or has no zone, and reads no zone for an instant", async () => {
        const { cli, create, readUser } = belgrade();
        readUser.mockRejectedValueOnce(new Error("no answer"));
        expect(await cli("log", "1h", "Meeting", "--end", "2026-12-01T17:00")).toMatchObject({ code: 1, err: expect.stringContaining("no answer") as string });
        readUser.mockResolvedValueOnce({ id: "me", settings: {} } as never);
        const { code, err } = await cli("log", "1h", "Meeting", "--end", "2026-12-01T17:00");
        expect(code).toBe(2);
        expect(err).toContain("Give it with Z or an offset");
        expect(create).not.toHaveBeenCalled();

        readUser.mockClear();
        expect((await cli("log", "1h", "Meeting", "--end", "2026-12-01T17:00:00+01:00")).code).toBe(0);
        expect(readUser).not.toHaveBeenCalled();
    });
});
