import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import {
    collectClassifiedLeaves,
    declareMutation,
    isMutationCommand,
    leafCommand,
    type CliCommandRisk,
} from "../src/commands/leaf-command.js";
import type { Services } from "../src/commands/types.js";
import { buildProgram, main } from "../src/index.js";

const expectedCounts: Record<CliCommandRisk, number> = {
    read: 39,
    local: 8,
    write: 25,
    destructive: 13,
};

describe("CLI command risk registry", () => {
    it("classifies every one of the 85 leaves exactly once", () => {
        const program = buildProgram();
        const leaves = collectClassifiedLeaves(program);
        const counts = { read: 0, local: 0, write: 0, destructive: 0 } satisfies Record<
            CliCommandRisk,
            number
        >;

        for (const leaf of leaves) counts[leaf.risk] += 1;

        expect(leaves).toHaveLength(85);
        expect(counts).toEqual(expectedCounts);
        expect(new Set(leaves.map(({ path }) => path.join(" "))).size).toBe(85);
    });

    it("pins the previously missed and raw-command classifications", () => {
        const byPath = new Map(
            collectClassifiedLeaves(buildProgram()).map(({ path, risk }) => [
                path.join(" "),
                risk,
            ]),
        );

        expect(byPath.get("stop")).toBe("write");
        expect(byPath.get("expenses create")).toBe("write");
        expect(byPath.get("api")).toBe("destructive");
        expect(byPath.get("operations call")).toBe("destructive");
        expect(byPath.get("batch")).toBe("destructive");
        expect(byPath.get("can")).toBe("read");
        expect(byPath.get("plan")).toBe("read");
        expect(byPath.get("apply")).toBe("destructive");
        expect(byPath.get("auth exec")).toBe("local");
    });

    it("rejects duplicate classifications under one parent", () => {
        const program = new Command();
        leafCommand(program, "show", "read");

        expect(() => leafCommand(program, "show", "read")).toThrow(/already classified/i);
    });

    it("rejects empty leaf syntax before Commander can register a command", () => {
        const program = new Command();

        expect(() => leafCommand(program, "   ", "read")).toThrow(
            "Leaf command syntax must include a command name",
        );
        expect(program.commands).toEqual([]);
    });

    it("normalizes leading whitespace when registering a leaf name", () => {
        const program = new Command();
        leafCommand(program, "  show <id>", "read");

        expect(collectClassifiedLeaves(program)).toMatchObject([
            { path: ["show"], risk: "read" },
        ]);
    });

    it("rejects turning a classified leaf into a grouping node", () => {
        const program = new Command();
        const classified = leafCommand(program, "group", "read");

        expect(() => leafCommand(classified, "child", "read")).toThrow(/grouping node/i);
    });

    it("fails closed when a terminal command bypasses leafCommand", () => {
        const program = new Command();
        program.command("unclassified");

        expect(() => collectClassifiedLeaves(program)).toThrow(/unclassified/i);
    });

    it("fails closed at both sides of the root-leaf/tree boundary", () => {
        const program = new Command();
        const classified = leafCommand(program, "group", "read");
        classified.command("child");

        expect(() => collectClassifiedLeaves(program)).toThrow(
            "Classified command group is a grouping node",
        );

        const unclassifiedTree = new Command();
        unclassifiedTree.command("group").command("child");
        expect(() => collectClassifiedLeaves(unclassifiedTree)).toThrow(
            "Unclassified CLI leaf: group child",
        );
    });

    it("names every segment of a nested classified grouping node", () => {
        const program = new Command();
        leafCommand(program.command("group"), "leaf", "read").command("child");

        expect(() => collectClassifiedLeaves(program)).toThrow(
            "Classified command group leaf is a grouping node",
        );
    });

    it("refuses a parent whose factory hands back an already classified command", () => {
        const shared = leafCommand(new Command(), "shared", "read");
        class ReusingParent extends Command {
            override createCommand(): Command {
                return shared;
            }
        }

        expect(() => leafCommand(new ReusingParent(), "fresh", "write")).toThrow(
            "Command fresh is already classified",
        );
    });
});

describe("isMutationCommand", () => {
    function apiCommand(...args: string[]): Command {
        const command = new Command("api");
        command.args = args;
        return command;
    }

    it.each(["POST", "PUT", "PATCH", "DELETE", "post", "put", "patch", "delete"])(
        "treats a raw api %s as a mutation",
        (method) => {
            expect(isMutationCommand(apiCommand(method, "/path"))).toBe(true);
        },
    );

    it.each(["GET", "get", "HEAD", ""])("treats a raw api %j as a read", (method) => {
        expect(isMutationCommand(apiCommand(method, "/path"))).toBe(false);
    });

    it("treats a raw api call with no method as a read", () => {
        expect(isMutationCommand(apiCommand())).toBe(false);
    });

    it("follows the registered risk of any other command, whatever its arguments", () => {
        for (const [risk, mutation] of [["read", false], ["write", true], ["destructive", true]] as const) {
            const command = leafCommand(new Command(), "leaf", risk);
            expect(isMutationCommand(command)).toBe(mutation);
            command.args = ["POST"];
            expect(isMutationCommand(command)).toBe(mutation);
        }
    });

    it("does not let a registered risk override a raw api method", () => {
        const command = leafCommand(new Command(), "api", "destructive");
        command.args = ["GET"];
        expect(isMutationCommand(command)).toBe(false);
    });

    it("treats an unregistered command as a read", () => {
        expect(isMutationCommand(new Command("unregistered"))).toBe(false);
    });

    it("follows a declared mutation over the registered risk and a raw api method", () => {
        const read = leafCommand(new Command(), "leaf", "read");
        declareMutation(read, true);
        expect(isMutationCommand(read)).toBe(true);
        const write = leafCommand(new Command(), "leaf", "write");
        declareMutation(write, false);
        expect(isMutationCommand(write)).toBe(false);
        const api = new Command("api");
        api.args = ["POST", "/path"];
        declareMutation(api, false);
        expect(isMutationCommand(api)).toBe(false);
    });
});

describe("injectable CLI program services", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("passes injected services through buildProgram and main", async () => {
        const calls: string[] = [];
        const client = {
            users: {
                getCurrentUser: async () => {
                    calls.push("users.getCurrentUser");
                    return { id: "user-1", email: "user@example.test" };
                },
            },
            timeEntries: {
                listForUser: async ({ workspaceId, userId }: { workspaceId: string; userId: string }) => {
                    calls.push(`timeEntries.listForUser:${workspaceId}:${userId}`);
                    return [];
                },
            },
        } as unknown as ClockifyClient;
        const services: Services = {
            loadConfig: () => ({ apiKey: "test", workspaceId: "workspace-1" }),
            buildClient: () => client,
        };
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

        const program = buildProgram(services);
        expect(program.commands.map((command) => command.name())).toContain("status");

        const code = await main(["node", "clockify115", "--json", "status"], services);

        expect(code).toBe(0);
        expect(calls).toEqual([
            "users.getCurrentUser",
            "timeEntries.listForUser:workspace-1:user-1",
        ]);
        expect(JSON.parse(String(log.mock.calls.at(-1)?.[0]))).toMatchObject({
            workspaceId: "workspace-1",
            userId: "user-1",
        });
    });
});
