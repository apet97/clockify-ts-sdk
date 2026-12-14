import { afterEach, describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { readWorkspaceAccess } from "../src/workspace-diagnostics.js";

import { connectServer, envelope } from "./harness.js";

// The reviewed week: Monday 2026-12-07 to Sunday 2026-12-13 in the account's zone, approved weekly from Monday.
const WEEK = { first: "2026-12-07", last: "2026-12-13" };
const REVIEWED_WEEK = "Submit the reviewed week's timesheet for approval.";
const id = (n: number) => n.toString(16).padStart(24, "0");
let app: Awaited<ReturnType<typeof connectServer>> | undefined;
afterEach(async () => {
    await app?.close();
    app = undefined;
});

function page<T>(data: T[]) {
    return Object.assign(Promise.resolve(data), {
        withRawResponse: async () => ({ data, rawResponse: { headers: new Headers({ "Last-Page": "true" }) } }),
    });
}

type Action = { tool: string; args?: Record<string, unknown>; reason?: string };
type Page = { args: Record<string, unknown>; start: string; date: string; reason: string; periodStart: string; issues: string[] };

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

const issuesOf = (review: Record<string, unknown>) =>
    ((review.data as { issues?: Array<{ code: string; entry_id?: string }> }).issues ?? []).map((issue) => `${issue.entry_id}:${issue.code}`);

/** Reviews the week, follows each offered continuation, and dry-runs the submission each page offers. */
async function reviewPages(timeZone: string, firstUtc: string, first: Record<string, unknown> = {}, approvalPeriod = "WEEKLY"): Promise<Page[]> {
    const entries = entriesFrom(firstUtc);
    app = await connectServer({
        workspaceId: id(1),
        currentUserId: async () => id(2),
        calendar: async () => ({ timeZone, weekStart: "MONDAY" }),
        workspaceAccess: async () =>
            readWorkspaceAccess({
                workspaceSettings: {
                    approvalSettings: { approvalEnabled: true, approvalPeriod, approvalRoles: ["ADMIN"] },
                    weekStart: "MONDAY",
                },
            }),
        client: { timeEntries: { listForUser: () => page(entries) } } as unknown as Context["client"],
    });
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
            args,
            start: String(args.start ?? args.week_start),
            date: String(offer!.args?.date),
            reason: offer!.reason ?? "",
            periodStart: String(preview?.body?.periodStart),
            issues: issuesOf(review),
        });
        const follow = next.find((action) => action.tool === "clockify_review_week");
        if (!follow) break;
        args = follow.args!;
    }
    return pages;
}

/** The continuation reads every issue once: none lost, none repeated. */
function expectEachIssueOnce(pages: Page[]) {
    const issues = pages.flatMap((offered) => offered.issues);
    expect(issues).toHaveLength(20);
    expect(new Set(issues).size).toBe(20);
}

/** Every page offers the reviewed week: its first day, a dry run of its period, and the reason for the whole week. */
function expectReviewedWeek(pages: Page[]) {
    for (const [n, offered] of pages.entries()) {
        const at = `page ${n} (start ${offered.start})`;
        expect(offered.periodStart.slice(0, 10), at).toBe(WEEK.first);
        expect(offered.date, at).toBe(WEEK.first);
        expect(offered.reason, at).toBe(REVIEWED_WEEK);
    }
    expectEachIssueOnce(pages);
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
    ])("%s with max_rows 0: page 1 and the follow-up from the window start offer the reviewed week", async (timeZone, firstUtc, windowStart) => {
        const pages = await reviewPages(timeZone, firstUtc, { max_rows: 0 });
        expect(pages).toHaveLength(2);
        expect(pages[0]!.issues).toEqual([]);
        expect(pages[1]!.start).toBe(windowStart);
        expect(pages.map((offered) => offered.reason)).toEqual([REVIEWED_WEEK, REVIEWED_WEEK]);
        expectReviewedWeek(pages);
    });
});

describe("a week that runs on into the next approval period", () => {
    it.each([
        // Monday 2026-11-30 to Sunday 2026-12-06 in Tokyo. December starts at 2026-11-30T15:00Z, after the sixth entry.
        ["Asia/Tokyo", "MONTHLY", "2026-11-30", "2026-12-06", "2026-11-30T12:01:00Z", "2026-11-01", "2026-12-01"],
        // Monday 2026-12-14 to Sunday 2026-12-20 in Los Angeles. The second half of December starts at 2026-12-16T08:00Z.
        ["America/Los_Angeles", "SEMI_MONTHLY", "2026-12-14", "2026-12-20", "2026-12-16T05:01:00Z", "2026-12-01", "2026-12-16"],
    ])("%s, %s: every page offers page 1's submission", async (timeZone, period, first, last, firstUtc, offered, later) => {
        const pages = await reviewPages(timeZone, firstUtc, { week_start: first }, period);
        expect(pages).toHaveLength(2);
        const report = JSON.stringify(pages, null, 1);
        expect(pages.map((p) => p.periodStart), report).toEqual(pages.map(() => pages[0]!.periodStart));
        expect(pages[0]!.periodStart.slice(0, 10)).toBe(offered);
        const name = period.toLowerCase().replace("_", "-");
        for (const [n, p] of pages.entries()) {
            expect({ date: p.date, reason: p.reason }, `page ${n} (start ${p.start})`).toEqual({
                date: first,
                reason: `Submit the timesheet for approval. The approval period is ${name}: the submission covers the period that starts ${offered}; the reviewed days (${first} to ${last}) run on into the period that starts ${later}.`,
            });
        }
        expectEachIssueOnce(pages);
    });

    it("a follow-up start without the reviewed range's start still reads on; a malformed one is refused", async () => {
        const pages = await reviewPages("Asia/Tokyo", "2026-11-30T12:01:00Z", { week_start: "2026-11-30" }, "MONTHLY");
        const [resume] = String(pages[1]!.args.start).split("~");
        const older = envelope(await app!.client.callTool({ name: "clockify_review_week", arguments: { ...pages[1]!.args, start: resume } }));
        expect(issuesOf(older)).toEqual(pages[1]!.issues);
        const malformed = await app!.client.callTool({ name: "clockify_review_week", arguments: { ...pages[1]!.args, start: `${resume}~soon` } });
        expect(malformed.isError).toBe(true);
        expect(JSON.stringify(malformed.content)).toMatch(/invalid start/);
    });
});

describe("a carried review start the server did not write", () => {
    it("is refused after the instant the page reads from, in any form but the server's, and on a day review", async () => {
        // Tokyo, max_rows 15: page 1 stops inside the eighth entry (2026-12-06T18:31Z); the review started at 15:00Z.
        const pages = await reviewPages("Asia/Tokyo", "2026-12-06T15:01:00Z");
        const [resume, carried] = String(pages[1]!.args.start).split("~");
        expect(carried).toBe("2026-12-06T15:00:00.000Z");
        const resumeAt = Date.parse(resume!.split("#")[0]!);
        const call = (name: string, start: string) => app!.client.callTool({ name, arguments: { ...pages[1]!.args, start } });
        const refused = [
            ["clockify_review_week", `${resume}~${new Date(resumeAt + 1).toISOString()}`],
            ["clockify_review_week", `${resume}~2027-06-01T00:00:00.000Z`],
            ["clockify_review_week", `${resume}~1`],
            ["clockify_review_week", `${resume}~2026-12-06T15:00:00Z`],
            ["clockify_review_day", `${resume}~${carried}`],
        ] as const;
        for (const [name, start] of refused) {
            const result = await call(name, start);
            expect.soft({ isError: result.isError, error: (envelope(result) as { error?: unknown }).error }, `${name} ${start}`).toMatchObject({
                isError: true,
                error: { code: "invalid_request", message: `invalid start ${JSON.stringify(start)}; use the start the review offered` },
            });
        }
        // A carried start at the resume instant itself is one the server can write: it is read on as offered.
        const atResume = envelope(await call("clockify_review_week", `${resume}~${new Date(resumeAt).toISOString()}`));
        expect(issuesOf(atResume)).toEqual(pages[1]!.issues);
    });

    it("a cut-off review of a range given with an offset carries its start as the instant the server accepts", async () => {
        const pages = await reviewPages("Asia/Tokyo", "2026-12-06T15:01:00Z", { start: "2026-12-07T00:00:00+09:00", end: "2026-12-14T00:00:00+09:00" });
        expect(pages).toHaveLength(2);
        expect(String(pages[1]!.args.start)).toMatch(/~2026-12-06T15:00:00\.000Z$/);
        expectReviewedWeek(pages);
    });
});
