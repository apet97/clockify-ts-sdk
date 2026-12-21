import { describe, expect, it } from "vitest";

import type { MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";

import { stdioSessions } from "./stdio-session.js";

const open = stdioSessions({ clientName: "demo-seed-days-test" });
// The mock reads the list's start and end on the caller's wall clock, as Clockify was measured to on 2026-12-21.
const session = (userTimeZone: string) => open("owner", "a", { userTimeZone });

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
        ["2026-12-10", "2026-12-11"],
        ["2026-12-11", "2026-12-10"],
    ] as const)("seeding %s and then %s creates the second day's entry", async (first, second) => {
        const { call, mock } = await session("Europe/Berlin");

        for (const date of [first, second]) {
            const seeded = await call("clockify_demo_seed", { prefix: "DEMO-days", date });
            expect(seeded.error, JSON.stringify({ date, error: seeded.error })).toBeUndefined();
            expect(seeded.changed?.created?.filter((ref) => ref.type === "entry")).toHaveLength(1);
        }

        expect(startsOf(mock, "DEMO-days-entry")).toEqual(BOTH_DAYS);
    });
});

describe("the cleanup that a demo seed conflict offers, followed as offered", () => {
    it.each(["Europe/Berlin", "Pacific/Honolulu"] as const)("in %s: removes that day's conflicting entry only, and the seed then succeeds", async (zone) => {
        const { call, mock } = await session(zone);
        expect((await call("clockify_demo_seed", { prefix: "DEMO-days", date: "2026-12-10" })).error).toBeUndefined();
        const seededEntry = entriesOf(mock).find((entry) => entry.description === "DEMO-days-entry")!;
        mock.state.entries.push({
            ...structuredClone(seededEntry),
            id: "00000000000000000000de01",
            timeInterval: { start: "2026-12-11T09:00:00Z", end: "2026-12-11T09:30:00Z", duration: "PT30M" },
        });

        const refused = await call("clockify_demo_seed", { prefix: "DEMO-days", date: "2026-12-11" });
        expect(refused.error?.code, "the next day holds an entry with the demo description that the seed did not write: it ends at 09:30, not 09:15").toBe("conflict");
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
