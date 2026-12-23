import { expect, it } from "vitest";

import { session } from "./twin-session.js";

const booked = async (world = {}) => {
    const { client, workspaceId, call } = await session(world);
    for (const day of ["01", "02", "03", "04", "05"]) {
        await client.timeEntries.create({ workspaceId, start: `2026-12-${day}T09:00:00Z`, end: `2026-12-${day}T17:00:00Z`, description: "work" });
    }
    return async (name: string, args: Record<string, unknown>) => {
        const review = await call(name, args);
        return { ...review, hours: (review.data.totals as { hours: number } | undefined)?.hours };
    };
};

it.each([
    ["clockify_review_week", { start: "2026-12-01", end: "2026-12-05" }, 40],
    ["clockify_review_day", { start: "2026-12-03", end: "2026-12-03" }, 8],
    ["clockify_review_week", { start: "2026-12-01T00:00:00Z", end: "2026-12-05T00:00:00Z" }, 32],
    ["clockify_review_week", { start: "2026-12-04", end: "2026-12-05T00:00:00Z" }, 8],
])("%s of %o counts the last day it names", async (name, args, hours) => {
    const review = await booked();
    expect((await review(name, args)).hours).toBe(hours);
});

it("ends a plain last day at midnight in the account's time zone", async () => {
    const review = await booked({ timeZone: "Asia/Tokyo" });
    // 09:00 to 17:00 UTC on the 3rd starts at 18:00 in Tokyo on the same day.
    expect((await review("clockify_review_day", { start: "2026-12-03", end: "2026-12-03" })).hours).toBe(8);
});

it.each([
    { start: "2026-12-05", end: "2026-12-01" },
    { start: "2026-12-05T00:00:00Z", end: "2026-12-05T00:00:00Z" },
])("refuses the empty range %o instead of reporting no hours", async (args) => {
    const review = await booked();
    const answer = await review("clockify_review_week", args);
    expect(answer.isError).toBe(true);
    expect(answer.text).toContain("is not after start");
});
