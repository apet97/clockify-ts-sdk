import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { collectClassifiedLeaves } from "../src/commands/leaf-command.js";
import { buildProgram, main } from "../src/index.js";

let out: string[];

beforeEach(() => {
    out = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => void out.push(String(line)));
});

afterEach(() => {
    vi.restoreAllMocks();
});

interface Manifest {
    exitCodes: Record<string, string>;
    globalOptions: Array<{ name: string; choices?: string[] }>;
    commands: Array<{
        command: string;
        risk: string;
        description: string;
        arguments: Array<{ name: string; required: boolean; choices?: string[]; default?: unknown }>;
        options: Array<{ name: string; flags: string; required: boolean; value: string; default?: unknown; choices?: string[] }>;
    }>;
}

async function manifest(): Promise<Manifest> {
    expect(await main(["node", "clk115", "commands", "--json"])).toBe(0);
    return JSON.parse(out.join("\n")) as Manifest;
}

describe("the command manifest", () => {
    it.each([
        [["--json"], "version"],
        [[], "command, risk, description."],
    ])("refuses an unknown column: %j", async (mode, names) => {
        const told = vi.spyOn(console, "error").mockImplementation(() => undefined);
        expect(await main(["node", "clk115", "commands", "--fields", "nme", ...mode])).toBe(2);
        expect(out).toEqual([]);
        expect(told.mock.calls.flat().join("\n")).toMatch(new RegExp(`Unknown --fields nme\\. Provide any of: .*${names}`));
    });

    it("is the command tree", async () => {
        const { commands } = await manifest();
        const leaves = collectClassifiedLeaves(buildProgram());
        expect(commands.map(({ command, risk }) => [command, risk])).toEqual(
            leaves.map(({ path, risk }) => [path.join(" "), risk]),
        );
        for (const [position, { command }] of leaves.entries()) {
            const shown = commands[position]!;
            expect(shown.options.map(({ flags }) => flags)).toEqual(command.options.map(({ flags }) => flags));
            expect(shown.arguments.map(({ name }) => name)).toEqual(command.registeredArguments.map((argument) => argument.name()));
            expect(shown.description).not.toBe("");
        }
    });

    it("names required options, value shapes, defaults and choices", async () => {
        const { commands } = await manifest();
        const command = (name: string) => commands.find((entry) => entry.command === name)!;
        const option = (name: string, flag: string) => command(name).options.find((entry) => entry.name === flag)!;
        expect(option("approvals submit-with-type", "--type")).toMatchObject({ required: true, value: "required" });
        expect(option("batch", "--on-error")).toMatchObject({ choices: ["stop", "continue"], default: "stop", required: false });
        expect(option("batch", "--dry-run")).toMatchObject({ value: "none" });
        expect(command("completion").arguments[0]).toMatchObject({ name: "shell", required: false, default: "zsh" });
    });

    it("states the exit codes and the global options", async () => {
        const { exitCodes, globalOptions } = await manifest();
        expect(Object.keys(exitCodes)).toEqual(["0", "1", "2", "129", "130", "143"]);
        expect(globalOptions.map(({ name }) => name)).toEqual(expect.arrayContaining(["--workspace", "--json", "--output", "--fields"]));
    });

    it("prints a table for people", async () => {
        expect(await main(["node", "clk115", "commands"])).toBe(0);
        expect(out.join("\n")).toContain("operations call");
    });
});
