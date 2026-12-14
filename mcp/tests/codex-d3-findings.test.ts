import { afterEach, describe, expect, it, vi } from "vitest";

import { createCalendarMemo } from "../src/calendar.js";
import { accessReport, accessSummary } from "../src/capability-report.js";
import type { Context } from "../src/client.js";
import { approvalOffer } from "../src/tools/workflows/review.js";
import { createWorkspaceAccessMemo, diagnosticAccess, readWorkspaceAccess } from "../src/workspace-diagnostics.js";

import { connectServer, envelope } from "./harness.js";

const id = (n: number) => n.toString(16).padStart(24, "0");
const workspaceId = id(1);
const userId = id(2);
let close = async () => {};
afterEach(async () => {
    await close();
});

function page<T>(data: T[]) {
    return Object.assign(Promise.resolve(data), {
        withRawResponse: async () => ({ data, rawResponse: { headers: new Headers({ "Last-Page": "true" }) } }),
    });
}

const settings = (extra: Record<string, unknown> = {}) =>
    readWorkspaceAccess({
        workspaceSettings: {
            approvalSettings: { approvalEnabled: true, approvalPeriod: "WEEKLY", approvalRoles: ["TEAM_MANAGER", "ADMIN"] },
            expenseApprovalSettings: { approvalEnabled: true, approvalRoles: ["TEAM_MANAGER", "ADMIN"] },
            ...extra,
        },
    });

describe("D3 review findings", () => {
    it("F1: the review's week and the submission's period use the same week start", async () => {
        const entries = [{ id: id(3), description: "work", projectId: id(4), timeInterval: { start: "2026-03-10T09:00:00Z", end: "2026-03-10T10:00:00Z" } }];
        const queried: Array<{ start?: string; end?: string }> = [];
        const submitted: Array<{ body: { period: string; periodStart: string } }> = [];
        const app = await connectServer({
            workspaceId,
            currentUserId: async () => userId,
            workspaceAccess: async () => settings(),
            calendar: async () => ({ timeZone: "UTC", weekStart: "SUNDAY" }),
            client: {
                timeEntries: { listForUser: (request: { start?: string; end?: string }) => (queried.push(request), page(entries)) },
                approvals: { submit: async (request: { body: { period: string; periodStart: string } }) => (submitted.push(request), { id: id(9) }) },
            } as unknown as Context["client"],
        });
        close = app.close;
        type Action = { tool: string; args?: Record<string, unknown> };
        const review = envelope(await app.client.callTool({ name: "clockify_review_week", arguments: { week_start: "2026-03-11" } }));
        const offer = (review.next as Action[] | undefined)?.find((action) => action.tool === "clockify_approvals_submit");
        expect(offer?.args).toMatchObject({ date: "2026-03-08" });
        // The preview the review offers, then the confirmation the preview returns.
        const preview = envelope(await app.client.callTool({ name: offer!.tool, arguments: offer!.args ?? {} }));
        const confirm = (preview.next as Action[] | undefined)?.find((action) => action.args !== undefined && "confirm_token" in action.args);
        const done = envelope(await app.client.callTool({ name: confirm!.tool, arguments: confirm!.args ?? {} }));
        expect(done.ok).toBe(true);
        expect(submitted).toHaveLength(1);
        expect((review.meta as { review: { start: string } }).review.start).toBe("2026-03-08T00:00:00.000Z");
        // The list is asked for 14 hours more on each side: Clockify may read the bounds as the user's wall-clock time.
        expect(queried[0]?.start).toBe("2026-03-07T10:00:00.000Z");
        expect(queried[0]?.end).toBe("2026-03-15T14:00:00.000Z");
        expect(submitted[0]?.body.period).toBe("WEEKLY");
        expect(submitted[0]?.body.periodStart.slice(0, 10)).toBe("2026-03-08");
    });

    it("F3: a range shorter than the period is not called the reviewed week", () => {
        const offer = approvalOffer({ start: "2026-03-09T00:00:00.000Z", end: "2026-03-10T00:00:00.000Z" }, { approvalPeriod: "WEEKLY", weekStart: "MONDAY" });
        expect(offer?.reason).not.toMatch(/reviewed week's timesheet/);
        expect(offer?.reason).toMatch(/2026-03-09/);
    });

    it("F4: the calendar follows the workspace's week start after a failed read and after a change", async () => {
        let answer: () => Promise<{ weekStart: string }> = async () => {
            throw new Error("down");
        };
        const calendar = createCalendarMemo(async () => ({ settings: { weekStart: "MONDAY" } }), () => answer() as never);
        expect((await calendar()).weekStart).toBe("MONDAY");
        answer = async () => ({ weekStart: "SUNDAY" });
        expect((await calendar()).weekStart).toBe("SUNDAY");
        answer = async () => ({ weekStart: "SATURDAY" });
        expect((await calendar()).weekStart).toBe("SATURDAY");
    });

    it("F5: an approval feature that is off is not offered", () => {
        const member = accessReport([], settings({ approvalSettings: { approvalEnabled: false } }));
        expect(member.can.join(" | ")).not.toMatch(/submit your own timesheet/);
        const tm = accessReport(["TEAM_MANAGER"], settings({ expenseApprovalSettings: { approvalEnabled: false, approvalRoles: ["TEAM_MANAGER", "ADMIN"] } }));
        expect(tm.can.join(" | ")).not.toMatch(/expenses of the users you manage/);
    });

    it("F6: a project manager's expense approval scope is not taken from the timesheet case", () => {
        const pm = accessReport(["PROJECT_MANAGER"], settings({ expenseApprovalSettings: { approvalEnabled: true, approvalRoles: ["PROJECT_MANAGER", "ADMIN"] } }));
        expect(pm.can.join(" | ")).not.toMatch(/expenses that hold time/);
        const expense = pm.statements.find((statement) => /expenses/.test(statement.text) && /approve/.test(statement.text));
        expect(expense?.state).toBe("unknown");
    });

    it("F7: task changes depend on Create tasks on projects", () => {
        const pm = accessReport(["PROJECT_MANAGER"], settings({ onlyAdminsCreateTask: true }));
        expect(pm.can.join(" | ")).not.toMatch(/task/);
        expect(pm.statements.find(statement => statement.action === "projects.updateEstimate")).toMatchObject({ state: "unknown", evidence: "none" });
        expect(pm.statements.find((statement) => /tasks/.test(statement.text))?.state).toBe("conditional");
    });

    it("F8: Their own only keeps the scope of both manager roles", () => {
        const both = accessReport(["TEAM_MANAGER", "PROJECT_MANAGER"], settings({ onlyAdminsSeeAllTimeEntries: true }));
        const effect = both.limits.find((limit) => limit.setting.includes("Whose time"))?.effect ?? "";
        expect(effect).toMatch(/users you manage/);
        expect(effect).toMatch(/projects you manage/);
    });

    it("F9: the summary keeps a conditional switch conditional", () => {
        const pm = accessReport(["PROJECT_MANAGER"], settings({ adminOnlyPages: ["PROJECT"] }));
        expect(accessSummary(pm)).not.toMatch(/Switches that limit this role: "Access projects information"/);
        expect(accessSummary(pm)).toMatch(/may limit/);
    });

    it("F10: each claim names a case or section that covers it", () => {
        const member = accessReport([], settings());
        const sourceOf = (pattern: RegExp) => member.statements.find((statement) => pattern.test(statement.text))?.source;
        expect(sourceOf(/delete your own/)).toBe("matrix:entry.delete_own");
        expect(sourceOf(/record your own expenses/)).toBe("matrix:expense.create_own");
        expect(sourceOf(/request time off/)).toMatch(/^docs:/);
        expect(sourceOf(/log time/)).toBe("matrix:entry.create_on_public_project");
    });

    it("F11: a missing expense approval setting is conditional for a manager", () => {
        const tm = accessReport(["TEAM_MANAGER"], readWorkspaceAccess({ workspaceSettings: {} }));
        expect(tm.statements.find((statement) => /expenses/.test(statement.text) && /approve/.test(statement.text))?.state).toBe("conditional");
    });

    it("F12: a diagnostic whose read fails on a cold session reads once and claims no cached value", async () => {
        const read = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({ workspaceSettings: {} });
        const result = await diagnosticAccess(createWorkspaceAccessMemo(read));
        expect(read).toHaveBeenCalledTimes(1);
        expect(result.settings).toBeUndefined();
        expect(result.access).toBeUndefined();
    });

    it("F13: an older read that ends late does not replace a newer one", async () => {
        let finishOld: (value: unknown) => void = () => {};
        const answers = [
            new Promise((resolve) => (finishOld = resolve)),
            Promise.resolve({ workspaceSettings: { forceProjects: true } }),
            Promise.reject(new Error("down")),
        ];
        answers[2]?.catch(() => {});
        let call = 0;
        const memo = createWorkspaceAccessMemo(() => answers[call++] as Promise<unknown>);
        const older = memo({ fresh: true });
        await memo({ fresh: true });
        finishOld({ workspaceSettings: { forceProjects: false } });
        await older;
        const result = await diagnosticAccess(memo);
        expect(result).toMatchObject({ settings: "cached", access: { requiredFields: ["project"] } });
    });

    it("F14: a review whose returned entries were cut is limited", async () => {
        const entry = (n: number) => ({ id: id(10 + n), description: "work", projectId: id(4), timeInterval: { start: `2026-03-10T0${n}:00:00Z`, end: `2026-03-10T0${n}:30:00Z` } });
        const app = await connectServer({
            workspaceId,
            currentUserId: async () => userId,
            client: { timeEntries: { listForUser: () => page([entry(1), entry(2)]) } } as unknown as Context["client"],
        });
        close = app.close;
        const review = envelope(await app.client.callTool({ name: "clockify_review_day", arguments: { date: "2026-03-10", include_entries: true, max_rows: 1 } }));
        expect((review.meta as { review: { scan: string; limited?: true } }).review).toMatchObject({ scan: "complete", limited: true });
    });
});
