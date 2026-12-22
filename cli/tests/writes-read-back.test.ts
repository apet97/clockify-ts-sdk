import { createClockifyClient } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { registerTasksCommand } from "../src/commands/tasks.js";

// A command that answers ok has changed what it says it changed: each case writes with a command and reads the record from the twin, which
// answers as the recordings of Clockify do.

afterEach(() => vi.restoreAllMocks());

async function world() {
    const twin = createClockifyEmulator({ rateLimit: false });
    const { workspaceId } = twin;
    const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: twin.fetch });
    const run = async (mode: "json" | "table", ...args: string[]) => {
        const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
        const program = new Command().exitOverride().option("--json").option("--output <mode>").option("--select <path>");
        registerTasksCommand(program, { loadConfig: () => ({ apiKey: "k", workspaceId }), buildClient: () => client });
        await program.parseAsync(["node", "clk115", "--output", mode, "tasks", ...args]);
        const lines = { stdout: out.mock.calls.map(([line]) => String(line)).join("\n"), stderr: err.mock.calls.map(([line]) => String(line)).join("\n") };
        vi.restoreAllMocks();
        return lines;
    };
    const project = async (billable: boolean) => (await client.projects.create({ workspaceId, name: `Billable ${String(billable)}`, billable })).id!;
    const task = async (projectId: string) => {
        const group = await client.userGroups.create({ workspaceId, name: "Designers" });
        return (await client.tasks.create({ workspaceId, projectId, body: { name: "Design", assigneeIds: [twin.userId], userGroupIds: [group.id!] } })).id!;
    };
    /** The flag in the record of the task that the command names in its JSON answer. */
    const billable = async (projectId: string, stdout: string) =>
        (await client.tasks.get({ workspaceId, projectId, taskId: (JSON.parse(stdout) as { id: string }).id })).billable;
    return { run, project, task, billable };
}

describe("the billable flag of a task", () => {
    // Without the workspace setting taskBillableEnabled, a task's billable follows its project (omit-defaults.json rows 12 and 17).
    it.each(["create", "update"])("is named in a warning when Clockify does not keep it: tasks %s", async (command) => {
        const { run, project, task, billable } = await world();
        const projectId = await project(false);
        const args = command === "create" ? ["create", projectId, "Design", "--billable"] : ["update", projectId, await task(projectId), "--billable"];

        const { stdout, stderr } = await run("json", ...args);

        expect(await billable(projectId, stdout)).toBe(false);
        expect(JSON.parse(stdout)).toMatchObject({ ok: true, warnings: [expect.stringContaining("billable: false")] });
        expect(stderr).toBe("");
    });

    it("is named on stderr when the output is a table", async () => {
        const { run, project } = await world();
        const { stderr } = await run("table", "create", await project(false), "Design", "--billable");
        expect(stderr).toMatch(/^WARN .*billable: false.*taskBillableEnabled/);
    });

    it("causes no warning when Clockify keeps it", async () => {
        const { run, project, billable } = await world();
        const projectId = await project(true);
        const { stdout } = await run("json", "create", projectId, "Design", "--billable");
        expect(await billable(projectId, stdout)).toBe(true);
        expect(JSON.parse(stdout)).toMatchObject({ warnings: [] });
    });
});
