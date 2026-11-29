import { ClockifyApiError } from "clockify-sdk-ts-115";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerStopCommand } from "../src/commands/stop.js";
import type { Services } from "../src/commands/types.js";

/**
 * `clk115 stop` looks up the caller's running timer through the self-scoped
 * timeEntries.listForUser (`in-progress=true`, `page-size=1`), then stops it through
 * the bound bare route timeEntries.updateForUser ({ end }). The dead /stop suffix
 * route (stopTimer) is gone; "no timer was running" comes from an empty
 * in-progress list, so a real running timer is never silently left ticking.
 *
 * The workspace-wide listInProgress double throws the live 403 code 501 a
 * non-admin gets when onlyAdminsSeeAllTimeEntries=true, so every test also proves
 * `stop` never depends on it.
 */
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
        expect(calls.updateForUser).toHaveLength(0); // no write when no timer is running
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
});
