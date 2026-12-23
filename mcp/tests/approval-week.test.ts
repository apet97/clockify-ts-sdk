import { afterEach, describe, expect, it, vi } from "vitest";

import { createCalendarMemo } from "../src/calendar.js";
import type { Context } from "../src/client.js";
import { readWorkspaceAccess } from "../src/workspace-diagnostics.js";

import { connectServer, envelope } from "./harness.js";

const id = (n: number) => n.toString(16).padStart(24, "0");
let app: Awaited<ReturnType<typeof connectServer>> | undefined;
afterEach(async () => {
    await app?.close();
    app = undefined;
});

type Action = { tool: string; args?: Record<string, unknown>; reason?: string };

const wednesdays = async () => ({ settings: { timeZone: "Europe/Belgrade", weekStart: "WEDNESDAY" } });

/** A person in Belgrade whose week starts on WEDNESDAY, in a workspace whose week starts on MONDAY. */
async function connect(approvalPeriod = "WEEKLY", readUser: () => Promise<unknown> = wednesdays, expensePeriod?: string) {
    const submitted: unknown[] = [];
    const queried: Array<{ start?: string; end?: string }> = [];
    const workspaceAccess = async () => readWorkspaceAccess({
        workspaceSettings: { approvalSettings: { approvalEnabled: true, approvalPeriod, approvalRoles: ["ADMIN"] },
            ...(expensePeriod && { expenseApprovalSettings: { approvalEnabled: true, approvalPeriod: expensePeriod, approvalRoles: ["ADMIN"] } }), weekStart: "MONDAY" },
    });
    app = await connectServer({
        workspaceId: id(1),
        currentUserId: async () => id(2),
        workspaceAccess,
        calendar: createCalendarMemo(readUser, workspaceAccess),
        client: {
            approvals: Object.fromEntries(["submit", "submitWithType"].map((method) => [method, async (request: unknown) => {
                submitted.push([method, request]);
                return { id: id(3) };
            }])),
            timeEntries: {
                listForUser: (request: { start?: string; end?: string }) => {
                    queried.push(request);
                    return Object.assign(Promise.resolve([]), {
                        withRawResponse: async () => ({ data: [], rawResponse: { headers: new Headers({ "Last-Page": "true" }) } }),
                    });
                },
            },
        } as unknown as Context["client"],
    });
    const call = async (name: string, args: Record<string, unknown>) => envelope(await app!.client.callTool({ name, arguments: args }));
    const preview = async (args: Record<string, unknown>) =>
        ((await call("clockify_approvals_submit", { ...args, dry_run: true })).data as { preview: { body: Record<string, string> } }).preview.body;
    return { call, preview, submitted };
}

describe("the approval week of a person whose week starts on another day than the workspace's", () => {
    it("submits the person's week that holds the date", async () => {
        const { preview } = await connect();
        // Wednesday to Tuesday. From the workspace's Monday, Clockify would take the week from 2026-03-11 on.
        for (const date of ["2026-03-04", "2026-03-08", "2026-03-09", "2026-03-10"]) {
            expect(await preview({ date }), date).toEqual({ period: "WEEKLY", periodStart: "2026-03-04T00:00:00Z" });
        }
        expect(await preview({ date: "2026-03-11" })).toEqual({ period: "WEEKLY", periodStart: "2026-03-11T00:00:00Z" });
    });

    it("sends a periodStart that the caller gives as it is", async () => {
        const { preview } = await connect();
        expect(await preview({ period: "WEEKLY", periodStart: "2026-03-09T00:00:00Z" })).toEqual({ period: "WEEKLY", periodStart: "2026-03-09T00:00:00Z" });
    });

    it("reviews the person's week and offers exactly that week", async () => {
        const { call, preview } = await connect();
        const review = await call("clockify_review_week", { week_start: "2026-03-10" });
        expect(review.meta).toMatchObject({ review: { start: "2026-03-03T23:00:00.000Z", end: "2026-03-10T23:00:00.000Z" } });
        const offer = (review.next as Action[]).find(({ tool }) => tool === "clockify_approvals_submit")!;
        expect(offer.reason).toBe("Submit the reviewed week's timesheet for approval.");
        expect(await preview(offer.args!)).toEqual({ period: "WEEKLY", periodStart: "2026-03-04T00:00:00Z" });
    });

    it("names the longer period that a submission covers", async () => {
        const { call, preview } = await connect("SEMI_MONTHLY");
        const review = await call("clockify_review_week", { week_start: "2026-03-14" });
        const offer = (review.next as Action[]).find(({ tool }) => tool === "clockify_approvals_submit")!;
        expect(offer.reason).toBe("Submit the timesheet for approval. The approval period is semi-monthly: the submission covers the period that " +
            "starts 2026-03-01; the reviewed days (2026-03-11 to 2026-03-17) run on into the period that starts 2026-03-16.");
        expect(await preview(offer.args!)).toEqual({ period: "SEMI_MONTHLY", periodStart: "2026-03-01T00:00:00Z" });
    });

    // live-approval-months.json and live-approval-half-months.json: row 41 refuses the request without a type, and row 44 takes the one for the time.
    it.each([
        ["MONTHLY", "WEEKLY", "2026-03-01"],
        ["SEMI_MONTHLY", "WEEKLY", "2026-03-16"],
    ])("submits the time alone when time is approved %s and expenses %s", async (period, expenses, first) => {
        const body = { period, periodStart: `${first}T00:00:00Z` };
        for (const args of [{ date: "2026-03-20" }, body]) {
            const { call, submitted } = await connect(period, wednesdays, expenses);
            const { data } = await call("clockify_approvals_submit", { ...args, dry_run: true });
            const { preview, confirm_token } = data as { preview: unknown; confirm_token: string };
            expect(preview).toEqual({ workspaceId: id(1), approvalRequestId: "TIMESHEET", body });
            expect(await call("clockify_approvals_submit", { ...args, confirm_token })).toMatchObject({ ok: true, meta: { type: "TIMESHEET" } });
            expect(submitted).toEqual([["submitWithType", { workspaceId: id(1), approvalRequestId: "TIMESHEET", body }]]);
            await app!.close();
        }
    });

    // live-approval-months-both.json row 15.
    it("submits time and expenses together when both have one period", async () => {
        const { call, submitted } = await connect("MONTHLY", wednesdays, "MONTHLY");
        const { data } = await call("clockify_approvals_submit", { date: "2026-03-20", dry_run: true });
        await call("clockify_approvals_submit", { date: "2026-03-20", confirm_token: (data as { confirm_token: string }).confirm_token });
        expect(submitted).toEqual([["submit", { workspaceId: id(1), body: { period: "MONTHLY", periodStart: "2026-03-01T00:00:00Z" } }]]);
    });

    it("does not guess the week when the account's settings cannot be read", async () => {
        const readUser = vi.fn(wednesdays).mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
        const { call, preview } = await connect("WEEKLY", readUser);
        const answer = await call("clockify_approvals_submit", { date: "2026-03-09", dry_run: true });
        expect(answer).toMatchObject({
            ok: false,
            error: { code: "invalid_request", message: "periodStart is required: the account's own week start and time zone could not be read (GET /user)." },
            recovery: { retryable: true, hint: expect.stringContaining("periodStart") },
        });
        expect(answer.data).toBeFalsy();
        expect(await preview({ period: "WEEKLY", periodStart: "2026-03-04T00:00:00Z" })).toEqual({ period: "WEEKLY", periodStart: "2026-03-04T00:00:00Z" });
        // A month does not depend on the account, but "today" does.
        expect(await preview({ period: "MONTHLY", date: "2026-03-09" })).toEqual({ period: "MONTHLY", periodStart: "2026-03-01T00:00:00Z" });
        expect(await preview({ date: "2026-03-09" })).toEqual({ period: "WEEKLY", periodStart: "2026-03-04T00:00:00Z" });
    });

    it("does not guess today when the account's settings cannot be read", async () => {
        const { call } = await connect("MONTHLY", async () => { throw new Error("down"); });
        expect(await call("clockify_approvals_submit", { dry_run: true })).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    });

    it("refuses a day that is not in the calendar", async () => {
        const { call } = await connect();
        const answer = await call("clockify_approvals_submit", { date: "2026-02-30", dry_run: true });
        expect(answer.ok).toBe(false);
        expect(JSON.stringify(answer)).toMatch(/not a real calendar date/);
    });
});
