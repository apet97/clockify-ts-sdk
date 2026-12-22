import { afterEach, expect, it, vi } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

it.each(["Etc/UTC", "Asia/Tokyo", "America/Los_Angeles"])("prints the entries of the last seven days for a caller in %s", async (timeZone) => {
    const local = createClockifyEmulator({ rateLimit: false });
    local.configure({ timeZone });
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-03-20T12:00:00Z") });
    const hour = 3_600_000;
    for (const [hours, description] of [[2, "two hours ago"], [7 * 24 - 2, "just inside"], [7 * 24 + 3, "just outside"]] as const) {
        const start = Date.now() - hours * hour;
        const answer = await local.fetch(`/workspaces/${local.workspaceId}/time-entries`, { method: "POST", body: JSON.stringify({
            start: new Date(start).toISOString(), end: new Date(start + hour).toISOString(), description,
        }) });
        expect(answer.status).toBe(201);
    }
    vi.stubEnv("CLOCKIFY_API_KEY", "offline");
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", local.workspaceId);
    vi.stubGlobal("fetch", local.fetch);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.resetModules();
    await import("../examples/generate-report.js");
    const printed = log.mock.calls.map(([line]) => String(line).split(" | ")[1]).filter(Boolean);
    expect(printed.toSorted()).toEqual(["just inside", "two hours ago"]);
});
