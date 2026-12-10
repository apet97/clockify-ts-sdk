import { afterEach, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { readWorkspaceAccess } from "../src/role-access.js";

import { connectServer, envelope } from "./harness.js";

// The reviewed week: Monday 2026-12-07 to Sunday 2026-12-13 in the account's zone, approved weekly from Monday.
const WEEK = { first: "2026-12-07", last: "2026-12-13" };
const id = (n: number) => n.toString(16).padStart(24, "0");
let close = async () => {};
afterEach(async () => {
    await close();
});

function page<T>(data: T[]) {
    return Object.assign(Promise.resolve(data), {
        withRawResponse: async () => ({ data, rawResponse: { headers: new Headers({ "Last-Page": "true" }) } }),
    });
}

type Action = { tool: string; args?: Record<string, unknown>; reason?: string };
type Page = { start: string; date: string; reason: string; periodStart: string; issues: string[] };

/** Ten half-hour entries 30 minutes apart from the first start, each without a description or a project: 20 issues. */
const entriesFrom = (firstUtc: string) =>
    Array.from({ length: 10 }, (_, n) => {
        const start = Date.parse(firstUtc) + n * 1_800_000;
        return {
            id: id(0x100 + n),
            description: "",
            projectId: null,
            timeInterval: { start: new Date(start).toISOString(), end: new Date(start + 1_800_000).toISOString() },
        };
    });

/** Reviews the week, follows each offered continuation, and dry-runs the submission each page offers. */
async function reviewPages(timeZone: string, firstUtc: string, first: Record<string, unknown> = {}): Promise<Page[]> {
    const entries = entriesFrom(firstUtc);
    const app = await connectServer({
        workspaceId: id(1),
        currentUserId: async () => id(2),
        calendar: async () => ({ timeZone, weekStart: "MONDAY" }),
        workspaceAccess: async () =>
            readWorkspaceAccess({
                workspaceSettings: {
                    approvalSettings: { approvalEnabled: true, approvalPeriod: "WEEKLY", approvalRoles: ["ADMIN"] },
                    weekStart: "MONDAY",
                },
            }),
        client: { timeEntries: { listForUser: () => page(entries) } } as unknown as Context["client"],
    });
    close = app.close;
    const pages: Page[] = [];
    let args: Record<string, unknown> = { week_start: WEEK.first, ...first };
    for (let call = 0; call < 5; call++) {
        const review = envelope(await app.client.callTool({ name: "clockify_review_week", arguments: args }));
        const next = (review.next ?? []) as Action[];
        const offer = next.find((action) => action.tool === "clockify_approvals_submit");
        expect(offer, `page ${call} offers a submission`).toBeDefined();
        const dryRun = envelope(await app.client.callTool({ name: offer!.tool, arguments: offer!.args ?? {} }));
        const preview = (dryRun.data as { preview?: { body?: { periodStart?: string } } } | undefined)?.preview;
        pages.push({
            start: String(args.start ?? args.week_start),
            date: String(offer!.args?.date),
            reason: offer!.reason ?? "",
            periodStart: String(preview?.body?.periodStart),
            issues: ((review.data as { issues?: Array<{ code: string; entry_id?: string }> }).issues ?? []).map((issue) => `${issue.entry_id}:${issue.code}`),
        });
        const follow = next.find((action) => action.tool === "clockify_review_week");
        if (!follow) break;
        args = follow.args!;
    }
    return pages;
}

/** Every page offers the reviewed week: a date in it, a dry run of its period, and a reason that names its days. */
function expectReviewedWeek(pages: Page[]) {
    for (const [n, offered] of pages.entries()) {
        const at = `page ${n} (start ${offered.start})`;
        expect(offered.periodStart.slice(0, 10), at).toBe(WEEK.first);
        expect(offered.date >= WEEK.first && offered.date <= WEEK.last, `${at}: date ${offered.date}`).toBe(true);
        const days = /period that starts (\S+), not only the reviewed days \((\S+) to (\S+)\)\.$/.exec(offered.reason);
        if (days) {
            expect(days[1], at).toBe(WEEK.first);
            for (const day of days.slice(2)) expect(day >= WEEK.first && day <= WEEK.last, `${at}: reviewed day ${day}`).toBe(true);
        } else {
            expect(offered.reason, at).toBe("Submit the reviewed week's timesheet for approval.");
        }
    }
    // The continuation still reads every issue once: none lost, none repeated.
    const issues = pages.flatMap((offered) => offered.issues);
    expect(issues).toHaveLength(20);
    expect(new Set(issues).size).toBe(20);
}

describe("the submission a follow-up page of a weekly review offers", () => {
    it("Asia/Tokyo: a follow-up from the first local morning (the previous day in UTC) offers the reviewed week", async () => {
        // Monday 2026-12-07 00:01 JST is 2026-12-06T15:01Z.
        const pages = await reviewPages("Asia/Tokyo", "2026-12-06T15:01:00Z");
        expect(pages).toHaveLength(2);
        expect(pages[1]!.start).toMatch(/^2026-12-06T\d{2}:\d{2}:\d{2}(\.\d+)?Z#/);
        expectReviewedWeek(pages);
    });

    it("America/Los_Angeles: a follow-up from the last local evening (the next day in UTC) offers the reviewed week", async () => {
        // Sunday 2026-12-13 16:01 PST is 2026-12-14T00:01Z.
        const pages = await reviewPages("America/Los_Angeles", "2026-12-14T00:01:00Z");
        expect(pages).toHaveLength(2);
        expect(pages[1]!.start).toMatch(/^2026-12-14T\d{2}:\d{2}:\d{2}(\.\d+)?Z#/);
        expectReviewedWeek(pages);
    });

    it.each([
        ["Asia/Tokyo", "2026-12-06T15:01:00Z", "2026-12-06T15:00:00.000Z"],
        ["America/Los_Angeles", "2026-12-14T00:01:00Z", "2026-12-07T08:00:00.000Z"],
    ])("%s with max_rows 0: the follow-up from the window start offers the reviewed week", async (timeZone, firstUtc, windowStart) => {
        const pages = await reviewPages(timeZone, firstUtc, { max_rows: 0 });
        expect(pages).toHaveLength(2);
        expect(pages[0]!.issues).toEqual([]);
        expect(pages[1]!.start).toBe(windowStart);
        expectReviewedWeek(pages);
    });
});
