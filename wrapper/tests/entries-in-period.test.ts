import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";

/** A UTC week, Monday to Monday. */
const week = { start: "2026-11-02T00:00:00Z", end: "2026-11-09T00:00:00Z" };
/** Hours from the start of the week at which each user has a one-hour entry. Half-open: 0 is in, 168 is out. */
const OFFSETS = [-13, -6, -0.5, 0, 5.5, 80, 154, 167.5, 168, 174, 181];
const inside = OFFSETS.filter((hours) => hours >= 0 && hours < 168);

function world(callerZone: string) {
    const local = createClockifyEmulator({ rateLimit: false });
    const state = local.state as unknown as {
        users: { id: string; settings: Record<string, unknown> }[];
        entries: (Record<string, unknown> & { timeInterval: Record<string, unknown> })[];
    };
    const [caller, other] = state.users.map((user) => user.id);
    state.users[0]!.settings = { ...state.users[0]!.settings, timeZone: callerZone };
    // The listed user's zone has no effect on the list, so it is set to one that would hide a wrong rule.
    state.users[1]!.settings = { ...state.users[1]!.settings, timeZone: "Asia/Kolkata" };
    const template = state.entries[0]!;
    state.entries.length = 0;
    for (const userId of [caller!, other!]) {
        for (const hours of OFFSETS) {
            const start = new Date(Date.parse(week.start) + hours * 3_600_000);
            const end = new Date(start.getTime() + 3_600_000);
            state.entries.push({
                ...structuredClone(template), id: `${userId === caller ? "own" : "other"}:${hours}`, userId,
                timeInterval: { ...template.timeInterval, start: start.toISOString(), end: end.toISOString(), duration: "PT1H" },
            });
        }
    }
    const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false });
    return { ws: client.workspace(local.workspaceId), caller: caller!, other: other! };
}

const expected = (prefix: string) => inside.map((hours) => `${prefix}:${hours}`).sort();

describe("entries.inPeriod", () => {
    // UTC+12:45 or +13:45, +5:30, -8 and -5 with the end of daylight saving on 2026-11-01, +1, and UTC.
    for (const zone of ["Pacific/Chatham", "Asia/Kolkata", "America/Los_Angeles", "America/New_York", "Europe/Belgrade", "UTC"]) {
        it(`yields exactly the entries of both users that start in the week when the caller is in ${zone}`, async () => {
            const { ws, caller, other } = world(zone);
            const found: string[] = [];
            for await (const entry of ws.entries.inPeriod({ users: [caller, other, caller], period: week }, { pageSize: 4 })) {
                found.push(String(entry.id));
            }
            expect(found.filter((id) => id.startsWith("own")).sort()).toEqual(expected("own"));
            expect(found.filter((id) => id.startsWith("other")).sort()).toEqual(expected("other"));
        });
    }

    it("differs from the raw list with the same bounds when the caller is outside UTC", async () => {
        const { ws, other } = world("America/New_York");
        const raw = await ws.timeEntries.listForUser({ userId: other, start: week.start, end: week.end, "page-size": 200 });
        expect(raw.map((entry) => String(entry.id)).sort()).not.toEqual(expected("other"));
    });
});
