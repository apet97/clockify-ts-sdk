import { describe, expect, it } from "vitest";

import type { MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";

import { stdioSessions } from "./stdio-session.js";

// clockify_demo_seed and clockify_demo_cleanup read a demo day as the instants from its UTC midnight to the next,
// whether Clockify reads the bounds of the user's entry list as wall-clock time in the user's zone (measured) or as
// instants. A seed lists 14 hours more on each side and drops the entries that start outside the day.

const open = stdioSessions({ clientName: "demo-seed-days-test" });
const session = (userTimeZone: string, entryListWindow: "instant" | "user_wall_clock") =>
    open("owner", "a", { userTimeZone, entryListWindow });

type MockEntry = { id: string; description: string; timeInterval: { start: string; end: string | null } };
const entriesOf = (mock: MockClockifyServer) => mock.state.entries as unknown as MockEntry[];
const startsOf = (mock: MockClockifyServer, description: string) =>
    entriesOf(mock)
        .filter((entry) => entry.description === description)
        .map((entry) => new Date(Date.parse(entry.timeInterval.start)).toISOString())
        .sort();

const BOTH_DAYS = ["2026-12-10T09:00:00.000Z", "2026-12-11T09:00:00.000Z"];

describe("clockify_demo_seed on two adjacent days with one prefix, in Europe/Berlin", () => {
    it.each([
        ["user_wall_clock", "2026-12-10", "2026-12-11"],
        ["user_wall_clock", "2026-12-11", "2026-12-10"],
        ["instant", "2026-12-10", "2026-12-11"],
        ["instant", "2026-12-11", "2026-12-10"],
    ] as const)("list bounds read as %s: seeding %s and then %s creates the second day's entry", async (mode, first, second) => {
        const { call, mock } = await session("Europe/Berlin", mode);

        for (const date of [first, second]) {
            const seeded = await call("clockify_demo_seed", { prefix: "DEMO-days", date });
            expect(seeded.error, JSON.stringify({ date, error: seeded.error })).toBeUndefined();
            expect(seeded.changed?.created?.filter((ref) => ref.type === "entry")).toHaveLength(1);
        }

        expect(startsOf(mock, "DEMO-days-entry")).toEqual(BOTH_DAYS);
    });
});

describe("the cleanup that a demo seed conflict offers, followed as offered", () => {
    it.each([
        ["Europe/Berlin", "user_wall_clock"],
        ["Europe/Berlin", "instant"],
        ["Pacific/Honolulu", "user_wall_clock"],
    ] as const)("in %s, list bounds read as %s: removes that day's conflicting entry only, and the seed then succeeds", async (zone, mode) => {
        const { call, mock } = await session(zone, mode);
        expect((await call("clockify_demo_seed", { prefix: "DEMO-days", date: "2026-12-10" })).error).toBeUndefined();
        // An entry on the next day with the demo description that the seed did not write: it ends at 09:30, not 09:15.
        const seededEntry = entriesOf(mock).find((entry) => entry.description === "DEMO-days-entry")!;
        mock.state.entries.push({
            ...structuredClone(seededEntry),
            id: "00000000000000000000de01",
            timeInterval: { start: "2026-12-11T09:00:00Z", end: "2026-12-11T09:30:00Z", duration: "PT30M" },
        });

        const refused = await call("clockify_demo_seed", { prefix: "DEMO-days", date: "2026-12-11" });
        expect(refused.error?.code).toBe("conflict");
        expect(refused.recovery?.tool).toBe("clockify_demo_cleanup");
        const preview = await call(refused.recovery!.tool!, refused.recovery!.args);
        expect(preview.error, JSON.stringify(preview.error)).toBeUndefined();
        expect(preview.data?.preview).toMatchObject({ prefix: "DEMO-days", entries: 1 });
        const confirm = preview.next?.find((action) => action.tool === "clockify_demo_cleanup");
        expect(confirm?.args?.confirm_token).toBeTruthy();
        const done = await call(confirm!.tool, confirm!.args);
        expect(done.error, JSON.stringify(done.error)).toBeUndefined();
        expect(done.changed?.deleted?.filter((ref) => ref.type === "entry").map((ref) => ref.id)).toEqual(["00000000000000000000de01"]);

        const reseeded = await call("clockify_demo_seed", { prefix: "DEMO-days", date: "2026-12-11" });

        expect(reseeded.error, JSON.stringify(reseeded.error)).toBeUndefined();
        expect(startsOf(mock, "DEMO-days-entry")).toEqual(BOTH_DAYS);
    });
});
