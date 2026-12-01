import { Command, InvalidArgumentError } from "commander";
import { describe, expect, it } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerExpensesCommand } from "../src/commands/expenses.js";
import { parseFloatArg, parseIntArg, parseSignedFloatArg } from "../src/commands/helpers.js";
import { registerSchedulingCommand } from "../src/commands/scheduling.js";
import { registerTimeOffCommand } from "../src/commands/timeoff.js";
import type { Registrar, Services } from "../src/commands/types.js";

function makeProgram(register: Registrar): { program: Command; built: boolean[] } {
    const built: boolean[] = [];
    const program = new Command();
    program.exitOverride();
    program.option("--json", "Emit JSON.", false);
    const services: Services = {
        loadConfig: () => ({ apiKey: "k", workspaceId: "ws-1" }),
        buildClient: () => {
            built.push(true);
            return Promise.resolve({} as ClockifyClient);
        },
    };
    register(program, services);
    return { program, built };
}

const EXPENSES_BASE = [
    "expenses", "update", "exp-1",
    "--category", "c", "--date", "2026-01-01", "--user", "u",
];
const SCHEDULING_BASE = [
    "scheduling", "create",
    "--user", "u", "--project", "p", "--start", "2026-01-01T00:00:00Z", "--end", "2026-01-02T00:00:00Z",
];
const TIMEOFF_BASE = ["timeoff", "submit", "--policy", "p", "--start", "2026-01-01"];

describe("numeric write flags reject bad input at parse time, before any wire call", () => {
    it.each([
        ["expenses --amount abc", registerExpensesCommand, [...EXPENSES_BASE, "--amount", "abc"], /positive number/],
        ["expenses --amount 0", registerExpensesCommand, [...EXPENSES_BASE, "--amount", "0"], /positive number/],
        ["scheduling --hours-per-day abc", registerSchedulingCommand, [...SCHEDULING_BASE, "--hours-per-day", "abc"], /positive number/],
        ["scheduling --hours-per-day -3", registerSchedulingCommand, [...SCHEDULING_BASE, "--hours-per-day", "-3"], /positive number/],
        ["timeoff --days abc", registerTimeOffCommand, [...TIMEOFF_BASE, "--days", "abc"], /positive integer/],
        ["timeoff --days 0", registerTimeOffCommand, [...TIMEOFF_BASE, "--days", "0"], /positive integer/],
    ])("rejects %s with a clean usage error and never builds a client", async (_label, register, argv, messageRe) => {
        const { program, built } = makeProgram(register);
        await expect(program.parseAsync(["node", "clk115", ...argv])).rejects.toMatchObject({
            code: "commander.invalidArgument",
            message: expect.stringMatching(messageRe),
        });
        expect(built).toHaveLength(0);
    });
});

describe("parseIntArg/parseFloatArg/parseSignedFloatArg reject trailing garbage", () => {
    it.each([
        ["parseIntArg", parseIntArg, "1abc"],
        ["parseIntArg", parseIntArg, "10abc"],
        ["parseFloatArg", parseFloatArg, "1.5abc"],
        ["parseSignedFloatArg", parseSignedFloatArg, "-4abc"],
    ] as const)("%s(%j) throws instead of truncating to the leading numeric run", (_label, fn, value) => {
        expect(() => fn(value)).toThrow(InvalidArgumentError);
    });

    it.each([
        ["parseIntArg", parseIntArg, "", ""],
        ["parseIntArg", parseIntArg, "  ", "whitespace-only"],
        ["parseFloatArg", parseFloatArg, "", ""],
        ["parseSignedFloatArg", parseSignedFloatArg, "", "empty string must not silently parse as 0"],
        ["parseSignedFloatArg", parseSignedFloatArg, "0x10", "hex literal"],
        ["parseIntArg", parseIntArg, "0o17", "octal literal"],
        ["parseFloatArg", parseFloatArg, "0b101", "binary literal"],
    ] as const)("%s(%j) rejects %s", (_label, fn, value, _reason) => {
        expect(() => fn(value)).toThrow(InvalidArgumentError);
    });

    it("still accepts the decimal forms Number.parseFloat accepted before the fix", () => {
        expect(parseFloatArg(".5")).toBe(0.5);
        expect(parseFloatArg("1e3")).toBe(1000);
        expect(parseIntArg(" 1 ")).toBe(1);
        expect(parseSignedFloatArg("-4")).toBe(-4);
        expect(parseSignedFloatArg("0")).toBe(0);
    });
});
