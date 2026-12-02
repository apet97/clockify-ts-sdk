import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerStatusCommand } from "../src/commands/status.js";
import type { Services } from "../src/commands/types.js";
import type { CliConfig } from "../src/config.js";
import { main } from "../src/index.js";

function makeProgram(client: ClockifyClient, config: CliConfig): Command {
    const program = new Command();
    program.exitOverride();
    program.option("--json", "Emit JSON.", false);
    const services: Services = {
        loadConfig: () => config,
        buildClient: () => client,
    };
    registerStatusCommand(program, services);
    return program;
}

let logSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    logSpy.mockRestore();
});

const listInProgress = async (): Promise<never> => {
    throw new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });
};

function lastJson(): Record<string, unknown> {
    return JSON.parse(logSpy.mock.calls[logSpy.mock.calls.length - 1]?.[0] as string);
}

describe("status command", () => {
    it("refuses an unknown column before it asks for anything", async () => {
        const err: string[] = [];
        vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
        const buildClient = vi.fn();
        const code = await main(["node", "clk115", "status", "--fields", "nme"], { loadConfig: () => ({ apiKey: "k" }), buildClient });
        vi.mocked(console.error).mockRestore();
        expect({ code, built: buildClient.mock.calls }).toEqual({ code: 2, built: [] });
        expect(err.join("\n")).toContain("Unknown --fields nme. Provide any of: workspaceId, userId, email,");
    });

    it("without a workspace, lists reachable workspaces and hints how to choose one", async () => {
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1", email: "me@x.io" }) },
            workspaces: {
                list: async () => [
                    { id: "ws-A", name: "Acme" },
                    { id: "ws-B", name: "Beta" },
                ],
            },
            timeEntries: {
                listForUser: async () => {
                    throw new Error("must not be called without workspace");
                },
            },
        };
        await makeProgram(client as unknown as ClockifyClient, { apiKey: "k" }).parseAsync([
            "node",
            "clk115",
            "--json",
            "status",
        ]);
        const out = lastJson();
        expect(out.workspaceId).toBe("(not set)");
        expect(out.availableWorkspaces).toEqual([
            { id: "ws-A", name: "Acme" },
            { id: "ws-B", name: "Beta" },
        ]);
        expect(String(out.hint)).toMatch(/CLOCKIFY_WORKSPACE_ID/);
    });

    it("shows the caller's own running entry from a timeEntries envelope", async () => {
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1", email: "me@x.io", name: "Me" }) },
            workspaces: { list: async () => [] },
            timeEntries: {
                listInProgress,
                listForUser: async () => ({
                    timeEntries: [
                        { userId: "u-other", description: "theirs" },
                        {
                            id: "te-1",
                            userId: "u-1",
                            description: "mine",
                            projectId: "p-1",
                            timeInterval: {
                                start: "2026-06-18T09:00:00Z",
                                duration: "PT1H30M",
                            },
                        },
                    ],
                }),
            },
        };
        await makeProgram(client as unknown as ClockifyClient, {
            apiKey: "k",
            workspaceId: "ws-1",
        }).parseAsync(["node", "clk115", "--json", "status"]);
        const running = lastJson().runningEntry as Record<string, unknown>;
        expect(running.description).toBe("mine");
        expect(running.projectId).toBe("p-1");
        expect(running.elapsed).toBe("1h30m");
    });

    it.each([
        ["belongs to another user", { id: "te-x", userId: "u-other", description: "theirs" }],
        ["has already ended", { id: "te-x", userId: "u-1", timeInterval: { end: "2026-06-18T10:00:00Z" } }],
    ])("reports no timer when the returned entry %s", async (_label, entry) => {
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1", email: "me@x.io", name: "Me" }) },
            workspaces: { list: async () => [] },
            timeEntries: { listInProgress, listForUser: async () => [entry] },
        };
        await makeProgram(client as unknown as ClockifyClient, {
            apiKey: "k",
            workspaceId: "ws-1",
        }).parseAsync(["node", "clk115", "--json", "status"]);
        expect(lastJson().runningEntry).toBe("(no timer running)");
    });

    it("normalizes a data envelope and computes elapsed from start when duration is absent", async () => {
        const startIso = "2026-06-18T10:00:00Z";
        const nowMs = Date.parse(startIso) + 90 * 60 * 1000;
        const nowSpy = vi.spyOn(Date, "now").mockReturnValue(nowMs);
        try {
            const client = {
                users: { getCurrentUser: async () => ({ id: "u-1" }) },
                workspaces: { list: async () => [] },
                timeEntries: {
                    listInProgress,
                listForUser: async () => ({
                        data: [
                            {
                                id: "te-2",
                                userId: "u-1",
                                description: "open",
                                timeInterval: { start: startIso },
                            },
                        ],
                    }),
                },
            };
            await makeProgram(client as unknown as ClockifyClient, {
                apiKey: "k",
                workspaceId: "ws-1",
            }).parseAsync(["node", "clk115", "--json", "status"]);
            const running = lastJson().runningEntry as Record<string, unknown>;
            expect(running.id).toBe("te-2");
            expect(running.elapsed).toBe("1h30m");
            expect(lastJson().email).toBe("");
        } finally {
            nowSpy.mockRestore();
        }
    });

    it("falls back to 0s for a running entry with no duration and no parseable start", async () => {
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1" }) },
            workspaces: { list: async () => [] },
            timeEntries: {
                listInProgress,
                listForUser: async () => ({
                    data: [
                        {
                            id: "te-3",
                            userId: "u-1",
                            description: "open",
                            timeInterval: {},
                        },
                    ],
                }),
            },
        };
        await makeProgram(client as unknown as ClockifyClient, {
            apiKey: "k",
            workspaceId: "ws-1",
        }).parseAsync(["node", "clk115", "--json", "status"]);
        const running = lastJson().runningEntry as Record<string, unknown>;
        expect(running.id).toBe("te-3");
        expect(running.elapsed).toBe("0s");
    });
});

describe("status command for a non-admin (onlyAdminsSeeAllTimeEntries=true)", () => {
    it("reads the caller's timer through the self-scoped lookup while the workspace-wide list 403s", async () => {
        const requests: unknown[] = [];
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-1", email: "me@x.io", name: "Me" }) },
            timeEntries: {
                listInProgress,
                listForUser: async (req: unknown) => {
                    requests.push(req);
                    return [{ id: "te-9", userId: "u-1", description: "deep work", timeInterval: { start: "2026-06-01T08:00:00Z", duration: "PT1H" } }];
                },
            },
        };
        await makeProgram(client as unknown as ClockifyClient, {
            apiKey: "k",
            workspaceId: "ws-1",
        }).parseAsync(["node", "clk115", "--json", "status"]);
        const running = lastJson().runningEntry as Record<string, unknown>;
        expect(running.id).toBe("te-9");
        expect(requests).toEqual([{ workspaceId: "ws-1", userId: "u-1", "in-progress": true, "page-size": 1 }]);
    });
});
