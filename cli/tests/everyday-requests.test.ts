import { createClockifyClient } from "@apet97/clockify115-sdk";
import { Command } from "commander";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { registerSharedReportsCommand } from "../src/commands/sharedReports.js";
import type { Registrar } from "../src/commands/types.js";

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
        return JSON.parse(out.mock.calls.map(([line]) => String(line)).join("\n")) as Record<string, unknown>;
    };
    return { twin, run };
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
