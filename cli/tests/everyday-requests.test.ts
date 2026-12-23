import { createClockifyClient } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { registerLogCommand } from "../src/commands/log.js";
import { registerSharedReportsCommand } from "../src/commands/sharedReports.js";
import { registerStartCommand } from "../src/commands/start.js";
import type { Registrar } from "../src/commands/types.js";
import { reportFailure } from "../src/failure.js";

// Requests as people say them ("share November with this client"), each checked against the record that the twin holds afterwards.

afterEach(() => vi.restoreAllMocks());

function world(register: Registrar) {
    const twin = createClockifyEmulator({ rateLimit: false });
    const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: twin.fetch });
    const run = async (...args: string[]) => {
        const out = vi.spyOn(console, "log").mockImplementation(() => undefined);
        const program = new Command().exitOverride().option("--json").option("--output <mode>").option("--select <path>");
        register(program, { loadConfig: () => ({ apiKey: "k", workspaceId: twin.workspaceId }), buildClient: () => client });
        await program.parseAsync(["node", "clk115", "--output", "json", ...args]);
        const printed = out.mock.calls.map(([line]) => String(line)).join("\n");
        out.mockClear();
        return JSON.parse(printed) as Record<string, unknown>;
    };
    return { twin, client, run };
}

describe("a shared report for one client", () => {
    it("shows only the projects and people that the filter names", async () => {
        const { twin, run } = world(registerSharedReportsCommand);
        const projects = { ids: [twin.fixtures.projects.joined.id] }, users = { ids: [twin.userId] };
        const filter = { dateRangeStart: "2026-11-01T00:00:00Z", dateRangeEnd: "2026-11-30T23:59:59Z", exportType: "JSON", summaryFilter: { groups: ["PROJECT"] }, projects, users };

        await run("shared-reports", "create", "--name", "For the client", "--type", "SUMMARY", "--public", "--filter", JSON.stringify(filter));

        expect(twin.state.sharedReports).toMatchObject([{ isPublic: true, filter: { projects, users } }]);
    });
});

describe("time on a billable project", () => {
    it.each([
        ["log", registerLogCommand, ["log", "1h", "Copy"], [], true],
        ["log", registerLogCommand, ["log", "1h", "Copy"], ["--no-billable"], false],
        ["start", registerStartCommand, ["start", "Copy"], [], true],
        ["start", registerStartCommand, ["start", "Copy"], ["--no-billable"], false],
    ] as const)("%s sets the flag of the project, unless the caller says otherwise (case %#)", async (_, register, args, flags, billable) => {
        const { twin, client, run } = world(register);
        await client.projects.create({ workspaceId: twin.workspaceId, name: "Website", billable: true });
        await run(...args, "--project", "Website", ...flags);

        expect(twin.state.entries.filter((entry) => entry.description === "Copy").map((entry) => entry.billable)).toEqual([billable]);
    });
});

describe("a name that Clockify does not have", () => {
    it("names the near ones", async () => {
        const { twin, client, run } = world(registerLogCommand);
        for (const name of ["Mobile App", "Website Redesign"]) await client.projects.create({ workspaceId: twin.workspaceId, name });
        const printed = vi.spyOn(console, "error").mockImplementation(() => undefined);
        await run("log", "1h", "Copy", "--project", "website").catch((error: unknown) => reportFailure(error, { mode: "json", color: false }));
        const text = JSON.stringify(printed.mock.calls);
        expect(text).toMatch(/Did you mean .*Website Redesign/);
        expect(text).not.toContain("Mobile App");
    });
});
