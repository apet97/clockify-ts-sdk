import { describe, expect, it, vi } from "vitest";

import { PACKAGE_VERSION } from "../src/generated/version.js";
import { buildProgram, main } from "../src/index.js";

describe("buildProgram", () => {
    it("advertises the renamed CLI contract", () => {
        const program = buildProgram();
        const commandNames = program.commands.map((command) => command.name()).sort();

        expect(program.name()).toBe("clockify115");
        expect(program.description()).toContain("@apet97/clockify115-cli");
        expect(program.description()).toContain("@apet97/clockify115-sdk");
        expect(program.version()).toBe(PACKAGE_VERSION);
        expect(commandNames).toEqual([
            "api",
            "apply",
            "approvals",
            "audit-log",
            "auth",
            "batch",
            "can",
            "clients",
            "commands",
            "completion",
            "doctor",
            "entries",
            "expenses",
            "help",
            "invoices",
            "log",
            "operations",
            "plan",
            "projects",
            "reports",
            "scheduling",
            "shared-reports",
            "skill",
            "start",
            "status",
            "stop",
            "tags",
            "tasks",
            "timeoff",
            "users",
            "webhooks",
        ]);
        expect(commandNames).toHaveLength(31);
    });
});

describe("clk115 help", () => {
    const printed = async (...args: string[]) => {
        const out: string[] = [];
        const write = vi.spyOn(process.stdout, "write").mockImplementation((text) => out.push(String(text)) > 0);
        const error = vi.spyOn(console, "error").mockImplementation((line: unknown) => void out.push(String(line)));
        const code = await main(["node", "clk115", ...args]);
        write.mockRestore();
        error.mockRestore();
        return { code, text: out.join("") };
    };

    it.each([["projects delete"], ["auth login"], ["projects"], [""]])("%s prints what --help prints there", async (command) => {
        const words = command.split(" ").filter(Boolean);
        const help = await printed("help", ...words);
        expect(help).toEqual(await printed(...words, "--help"));
        expect(help.text).toContain(`Usage: clockify115${command && ` ${command}`} `);
    });

    it.each([["nope"], ["projects nope"], ["projects delete nope"]])("%s is a usage error that names the unknown word", async (command) => {
        const { code, text } = await printed("help", ...command.split(" "));
        expect(code).toBe(2);
        expect(text).toContain("unknown command 'nope'");
    });

    it("after the name of a group names an unknown word too", async () => {
        expect(await printed("projects", "help", "nope")).toEqual(await printed("help", "projects", "nope"));
        expect(await printed("projects", "help", "list")).toEqual(await printed("projects", "list", "--help"));
    });

    it("of completion does not append the script to ~/.zshrc", async () => {
        const { text } = await printed("help", "completion");
        expect(text).toContain("completion zsh > ~/.zfunc/_clk115");
        expect(text).not.toContain(">>");
    });
});
