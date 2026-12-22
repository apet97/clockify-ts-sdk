import { createClockifyClient } from "@apet97/clockify115-sdk";
import { expect, it, vi } from "vitest";

import { collectClassifiedLeaves } from "../src/commands/leaf-command.js";
import { buildProgram, main } from "../src/index.js";

function exampleArgs(example: string): string[] {
    const command = example.replace(/\s+>>?\s+\S+$/, "");
    return [...command.matchAll(/'([^']*)'|"([^"]*)"|([^\s]+)/g)].map(
        (match) => match[1] ?? match[2] ?? match[3]!,
    );
}

const readsThisMachine = new Set(["auth status", "auth list", "batch"]);

it.each(["api", "batch", "operations call"])("says in the help of %s what an update without a field does", (name) => {
    const { command } = collectClassifiedLeaves(buildProgram()).find(({ path }) => path.join(" ") === name)!;
    let help = "";
    command.configureOutput({ writeOut: (line) => { help += line; } });
    command.outputHelp();
    expect(help).toContain("a finished time entry\nwithout `end` becomes a running timer, and a task without `assigneeIds` loses its assignees");
});

it("parses and validates every example printed in leaf help without HTTP", async () => {
    const fetch = vi.fn(async () => Response.json({ message: "Offline example" }, { status: 403 }));
    const config = { apiKey: crypto.randomUUID(), workspaceId: crypto.randomUUID() };
    const services = {
        loadConfig: () => config,
        buildClient: () => createClockifyClient({ apiKey: config.apiKey, fetch, maxRetries: 0 }),
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
        const program = buildProgram(services);
        for (const { command, path, risk } of collectClassifiedLeaves(program)) {
            let help = "";
            command.configureOutput({ writeOut: (line) => { help += line; } });
            command.outputHelp();
            const examples = [...help.replace(/\\\r?\n/g, " ").matchAll(/^\s*\$ clk115 (.+)$/gm)];
            expect(examples.length, path.join(" ")).toBeGreaterThan(0);
            for (const [, example] of examples) {
                const args = exampleArgs(example!);
                expect(args.slice(0, path.length)).toEqual(path);
                const readsFile = args.some((arg) => arg.startsWith("@") || arg === "--file");
                if (risk === "local" || readsFile || readsThisMachine.has(path.join(" "))) {
                    command.action(() => undefined).exitOverride();
                    await expect(program.parseAsync(["node", "clk115", ...args]), example!).resolves.toBe(program);
                    continue;
                }
                fetch.mockClear();
                err.mockClear();
                const code = await main(["node", "clk115", ...args], services);
                expect.soft(code === 0 || (code === 1 && fetch.mock.calls.length > 0),
                    `${example}: ${err.mock.calls.flat().join(" ")}`).toBe(true);
            }
        }
    } finally {
        log.mockRestore();
        err.mockRestore();
    }
});
