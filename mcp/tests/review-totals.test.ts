import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { afterEach, expect, it, vi } from "vitest";

import { summarizeEntries } from "../src/tools/workflows/resolve.js";

const entry = (id: string, start: string, end: string | undefined, type = "REGULAR") =>
    ({ id, description: id, projectId: "p", type, timeInterval: { start, ...(end !== undefined && { end }) } }) as ClockifyApi.TimeEntry;

afterEach(() => {
    vi.useRealTimers();
});

it("says how much of the reviewed time is breaks, which Clockify's reports count as time too", () => {
    // The two hours of work and the two breaks of live-break-reports.json rows 1 to 3.
    const { totals } = summarizeEntries([
        entry("work", "2018-06-05T08:00:00Z", "2018-06-05T10:00:00Z"),
        entry("break-1", "2018-06-05T10:00:00Z", "2018-06-05T10:30:00Z", "BREAK"),
        entry("break-2", "2018-06-06T10:00:00Z", "2018-06-06T10:15:00Z", "BREAK"),
    ], {});
    expect(totals).toEqual({ entries: 3, seconds: 9900, hours: 2.75, breakSecondsIncluded: 2700, runningEntries: 0 });
});

it("says how much of it is a timer that still runs, and names neither part when there is none", () => {
    vi.useFakeTimers({ now: new Date("2018-06-05T10:20:00Z") });
    const work = entry("work", "2018-06-05T08:00:00Z", "2018-06-05T10:00:00Z");
    expect(summarizeEntries([work, entry("timer", "2018-06-05T10:00:00Z", undefined)], {}).totals)
        .toEqual({ entries: 2, seconds: 8400, hours: 2.33, runningSecondsIncluded: 1200, runningEntries: 1 });
    expect(summarizeEntries([work], {}).totals).toEqual({ entries: 1, seconds: 7200, hours: 2, runningEntries: 0 });
});
