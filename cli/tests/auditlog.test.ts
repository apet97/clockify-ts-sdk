import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerAuditLogCommand } from "../src/commands/auditlog.js";
import type { Services } from "../src/commands/types.js";

function makeClient(response: unknown = [{ id: "a-1" }]): {
    client: ClockifyClient;
    calls: unknown[];
} {
    const calls: unknown[] = [];
    const client = {
        auditLogReport: {
            search: async (req: unknown) => {
                calls.push(req);
                return response;
            },
        },
    };
    return { client: client as unknown as ClockifyClient, calls };
}

function makeProgram(client: ClockifyClient): Command {
    const program = new Command();
    program.exitOverride();
    const services: Services = {
        loadConfig: () => ({ apiKey: "k", workspaceId: "ws-1" }),
        buildClient: () => client,
    };
    registerAuditLogCommand(program, services);
    return program;
}

function run(client: ClockifyClient, args: string[]): Promise<Command> {
    return makeProgram(client).parseAsync(["node", "clk115", "audit-log", "search", ...args]);
}

const WINDOW = ["--start", "2026-05-01T00:00:00Z", "--end", "2026-05-07T00:00:00Z"];

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    logSpy.mockRestore();
});

function lastLine(): string {
    return logSpy.mock.calls[logSpy.mock.calls.length - 1]?.[0] as string;
}

describe("audit-log search command", () => {
    const row = {
        action: "UPDATE_PROJECT", timestamp: "2026-11-02T09:00:00Z", userId: "u-1", userName: "Jane",
        content: '{"name":"Apollo 2"}', previousContent: '{"name":"Apollo"}',
    };

    it.each([
        ["the array of the SDK's type", [row]],
        ["the object of Clockify's document", { response: [row] }],
    ])("says what changed, in %s", async (_, answer) => {
        const { client } = makeClient(answer);
        const program = makeProgram(client).option("--json");
        await program.parseAsync(["node", "clk115", "--json", "audit-log", "search", ...WINDOW, "--actions", "UPDATE_PROJECT"]);
        expect(JSON.parse(lastLine())).toMatchObject([
            { action: "UPDATE_PROJECT", author: "Jane", userId: "u-1", content: row.content, previousContent: row.previousContent },
        ]);
    });

    it("says that a full page can have more rows after it", async () => {
        const warned = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await run(makeClient([row, row]).client, [...WINDOW, "--actions", "UPDATE_PROJECT", "--limit", "2"]);
        expect(warned.mock.calls).toEqual([["WARN Page 1 is full (2 rows). Read on with --page 2."]]);
        warned.mockRestore();
    });

    it("rejects a missing required --actions flag", async () => {
        const { client } = makeClient();
        await expect(run(client, [...WINDOW])).rejects.toThrow(/required option.*actions/i);
    });

    it("rejects an actions list that is empty after trimming", async () => {
        const { client } = makeClient();
        await expect(run(client, [...WINDOW, "--actions", " , , "])).rejects.toThrow(
            /at least one action/,
        );
    });

    it("splits the actions list on commas and trims whitespace", async () => {
        const { client, calls } = makeClient();
        await run(client, [...WINDOW, "--actions", "CREATE_PROJECT, UPDATE_PROJECT ,DELETE_PROJECT"]);
        expect((calls[0] as { actions: string[] }).actions).toEqual([
            "CREATE_PROJECT",
            "UPDATE_PROJECT",
            "DELETE_PROJECT",
        ]);
    });

    it("promotes bare YYYY-MM-DD window bounds to the two RFC3339 edges", async () => {
        const { client, calls } = makeClient();
        await run(client, [
            "--start",
            "2026-05-01",
            "--end",
            "2026-05-07",
            "--actions",
            "CREATE_PROJECT",
        ]);
        expect(calls[0]).toMatchObject({
            start: "2026-05-01T00:00:00Z",
            end: "2026-05-07T23:59:59Z",
        });
    });

    it("rejects an unparseable --start before any wire call", async () => {
        const { client, calls } = makeClient();
        await expect(
            run(client, [
                "--start",
                "not-a-date",
                "--end",
                "2026-05-07T00:00:00Z",
                "--actions",
                "CREATE_PROJECT",
            ]),
        ).rejects.toThrow(/is not a valid date/);
        expect(calls.length).toBe(0);
    });

    it("defaults authors mode to CONTAINS and toggles to DOES_NOT_CONTAIN", async () => {
        const includeClient = makeClient();
        await run(includeClient.client, [...WINDOW, "--actions", "CREATE_PROJECT", "--authors", "u-1,SYSTEM"]);
        expect((includeClient.calls[0] as { authors: Record<string, unknown> }).authors).toEqual({
            authorIds: ["u-1", "SYSTEM"],
            contains: "CONTAINS",
        });

        const excludeClient = makeClient();
        await run(excludeClient.client, [
            ...WINDOW,
            "--actions",
            "CREATE_PROJECT",
            "--authors",
            "u-1",
            "--authors-mode",
            "DOES_NOT_CONTAIN",
        ]);
        expect((excludeClient.calls[0] as { authors: Record<string, unknown> }).authors.contains).toBe(
            "DOES_NOT_CONTAIN",
        );
    });

    it("rejects an unknown --authors-mode before any wire call", async () => {
        const invalid = makeClient();
        await expect(
            run(invalid.client, [
                ...WINDOW,
                "--actions",
                "CREATE_PROJECT",
                "--authors",
                "u-1",
                "--authors-mode",
                "DOESNT_CONTAIN",
            ]),
        ).rejects.toThrow(/--authors-mode must be/);
        expect(invalid.calls).toHaveLength(0);
    });

    it("clamps an above-range page size down to 50", async () => {
        const high = makeClient();
        await run(high.client, [...WINDOW, "--actions", "CREATE_PROJECT", "--limit", "500"]);
        expect((high.calls[0] as Record<string, unknown>)["page-size"]).toBe(50);
    });

    it("rejects an unknown action before any wire call", async () => {
        const invalid = makeClient();
        await expect(run(invalid.client, [...WINDOW, "--actions", "NOT_A_REAL_ACTION"])).rejects.toThrow(
            /unknown audit action/i,
        );
        expect(invalid.calls).toHaveLength(0);
    });

    it("rejects a zero/negative --limit before any wire call", async () => {
        const low = makeClient();
        await expect(
            run(low.client, [...WINDOW, "--actions", "CREATE_PROJECT", "--limit", "0"]),
        ).rejects.toMatchObject({ code: "commander.invalidArgument" });
        expect(low.calls).toHaveLength(0);
    });

    it("accepts lowercase action names and sends the canonical uppercase form", async () => {
        const { client, calls } = makeClient();
        await run(client, [...WINDOW, "--actions", "create_project,update_project"]);
        expect((calls[0] as { actions: string[] }).actions).toEqual([
            "CREATE_PROJECT",
            "UPDATE_PROJECT",
        ]);
    });

    it("renders rows from both a bare array and an { entries } response shape", async () => {
        const array = makeClient([{ id: "a-1", action: "CREATE_PROJECT" }]);
        await run(array.client, [...WINDOW, "--actions", "CREATE_PROJECT"]);
        expect(lastLine()).toContain("a-1");

        const enveloped = makeClient({ entries: [{ id: "a-2", action: "UPDATE_PROJECT" }] });
        await run(enveloped.client, [...WINDOW, "--actions", "UPDATE_PROJECT"]);
        const out = lastLine();
        expect(out).toContain("a-2");
        expect(out).toContain("UPDATE_PROJECT");
        expect(out).not.toContain("(no rows)");
    });
});

it("shows the audit user name, email or ID supplied on the wire", async () => {
    const id = crypto.randomUUID();
    const { client } = makeClient([{ userName: "Ada", userEmail: "hidden" },
        { userEmail: "ada@example.invalid" }, { userId: id }]);
    await run(client, [...WINDOW, "--actions", "CREATE_PROJECT"]);
    for (const value of ["Ada", "ada@example.invalid", id]) expect(lastLine()).toContain(value);
});
