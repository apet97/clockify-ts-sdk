import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerStopCommand } from "../src/commands/stop.js";
import type { Services } from "../src/commands/types.js";

function makeClient(stub: { inProgress?: unknown[] } = {}): {
    client: ClockifyClient;
    calls: { listForUser: unknown[]; updateForUser: Record<string, unknown>[] };
} {
    const calls = { listForUser: [] as unknown[], updateForUser: [] as Record<string, unknown>[] };
    const client = {
        users: { getCurrentUser: async () => ({ id: "user-1" }) },
        timeEntries: {
            listInProgress: async () => {
                throw new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });
            },
            listForUser: async (req: unknown) => {
                calls.listForUser.push(req);
                return stub.inProgress ?? [];
            },
            updateForUser: async (req: Record<string, unknown>) => {
                calls.updateForUser.push(req);
                return { id: "te-1", description: "writing", timeInterval: { duration: "PT1H" }, ...req };
            },
        },
    };
    return { client: client as unknown as ClockifyClient, calls };
}

function makeProgram(client: ClockifyClient): Command {
    const program = new Command();
    program.exitOverride();
    program.option("--json", "Emit JSON.", false);
    const services: Services = {
        loadConfig: () => ({ apiKey: "k", workspaceId: "ws-1" }),
        buildClient: () => client,
    };
    registerStopCommand(program, services);
    return program;
}

const SELF_IN_PROGRESS = { workspaceId: "ws-1", userId: "user-1", "in-progress": true, "page-size": 1 };

const run = (client: ClockifyClient): Promise<Command> => makeProgram(client).parseAsync(["node", "clk115", "stop"]);
const runJson = (client: ClockifyClient): Promise<Command> =>
    makeProgram(client).parseAsync(["node", "clk115", "--json", "stop"]);

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    logSpy.mockRestore();
});

describe("stop command", () => {
    it("reports 'no timer was running' without calling updateForUser when nothing is in progress", async () => {
        const { client, calls } = makeClient({ inProgress: [] });
        await run(client);
        expect(calls.listForUser).toEqual([SELF_IN_PROGRESS]);
        expect(calls.updateForUser).toHaveLength(0);
    });

    it("emits the timer.stop receipt shape even when no timer was running", async () => {
        const { client } = makeClient({ inProgress: [] });
        await runJson(client);
        const payload = JSON.parse(logSpy.mock.calls[0]?.[0] as string);
        expect(payload.ok).toBe(true);
        expect(payload.action).toBe("timer.stop");
        expect(payload.entity).toBe("time_entry");
        expect(payload.message).toBe("no timer was running");
        expect(payload.changed).toEqual({});
    });

    it("stops the user's own running timer via updateForUser (never stopTimer) while listInProgress 403s", async () => {
        const { client, calls } = makeClient({ inProgress: [{ id: "te-1", userId: "user-1" }] });
        await run(client);
        expect(calls.listForUser).toEqual([SELF_IN_PROGRESS]);
        expect(calls.updateForUser).toHaveLength(1);
        expect(calls.updateForUser[0]).toMatchObject({ workspaceId: "ws-1", userId: "user-1" });
        expect(typeof calls.updateForUser[0]!.end).toBe("string");
    });

    it.each([
        ["belongs to another user", { id: "other", userId: "user-2" }],
        ["has already ended", { id: "te-1", userId: "user-1", timeInterval: { end: "2026-06-01T09:00:00Z" } }],
    ])("ignores a returned entry that %s", async (_label, entry) => {
        const { client, calls } = makeClient({ inProgress: [entry] });
        await run(client);
        expect(calls.updateForUser).toHaveLength(0);
    });

    it("emits a timer.stop JSON receipt with changed.updated[0].id", async () => {
        const { client } = makeClient({ inProgress: [{ id: "te-1", userId: "user-1" }] });
        await runJson(client);
        const payload = JSON.parse(logSpy.mock.calls[0]?.[0] as string);
        expect(payload.ok).toBe(true);
        expect(payload.action).toBe("timer.stop");
        expect(payload.ids.entryId).toBe("te-1");
        expect(payload.changed.updated[0].id).toBe("te-1");
    });

    // live-open-entries-and-projects.json row 23: the project was archived after the timer started, and the timer keeps running.
    it("says how to stop a timer whose project was archived after the start", async () => {
        const { client } = makeClient({ inProgress: [{ id: "te-1", userId: "user-1", projectId: "p-1" }] });
        Object.assign(client, { workspaces: { get: async () => ({ workspaceSettings: { forceProjects: true } }) } });
        client.timeEntries.updateForUser = (() => Promise.reject(new ClockifyApiError({ statusCode: 400, body: {
            message: "Time entry couldn't be created. Project is either required field or given project is archived. Please change your input or update your workspace settings.", code: 501,
        } }))) as never;
        await expect(run(client)).rejects.toMatchObject({
            message: expect.stringMatching(/project of entry te-1 is archived.*still runs/),
            recovery: expect.stringMatching(/ stop --id te-1 --project /),
        });
    });

    // live-open-entries-and-projects.json row 29: the update of a member answers 200 without the archived tag that the entry had.
    it("says that the update took an archived tag off the timer", async () => {
        const running = { id: "te-1", userId: "user-1", description: "writing", tagIds: ["t-old"], billable: false, projectId: null, taskId: null, customFieldValues: [], type: "REGULAR", timeInterval: { start: "2026-12-01T09:00:00Z", end: null } };
        const { client } = makeClient({ inProgress: [running] });
        client.timeEntries.update = (async () => ({ ...running, description: "copy", tagIds: [] })) as never;
        await makeProgram(client).parseAsync(["node", "clk115", "--json", "stop", "--description", "copy"]);
        const receipt = JSON.parse(logSpy.mock.calls[0]?.[0] as string) as { warnings: string[] };
        expect(receipt.warnings).toEqual([expect.stringContaining("t-old")]);
        // The tag is gone too when Clockify then refuses the stop.
        const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
        client.timeEntries.updateForUser = (() => Promise.reject(new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } }))) as never;
        await expect(makeProgram(client).parseAsync(["node", "clk115", "--json", "stop", "--description", "copy"])).rejects.toThrow();
        expect(String(errSpy.mock.calls)).toContain("t-old");
        errSpy.mockRestore();
    });
});
