import { afterEach, describe, expect, it } from "vitest";

import { accessReport } from "../src/capability-report.js";
import type { Context } from "../src/client.js";
import { approvalOffer } from "../src/tools/workflows/review.js";
import { diagnosticAccess, readWorkspaceAccess, type WorkspaceAccessMemo } from "../src/workspace-diagnostics.js";

import { connectServer, envelope } from "./harness.js";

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

const weekly = (extra: Record<string, unknown> = {}) =>
    readWorkspaceAccess({ workspaceSettings: { approvalSettings: { approvalEnabled: true, approvalPeriod: "WEEKLY", approvalRoles: ["ADMIN"] }, ...extra } });

describe("D4 review findings", () => {
    it("F2: a provider without lastGood keeps the settings of its last diagnostic when a fresh read fails", async () => {
        let fail = false;
        const memo: WorkspaceAccessMemo = async (options) => {
            if (fail && options?.fresh) throw new Error("down");
            return weekly({ forceTags: true });
        };
        expect(await diagnosticAccess(memo)).toMatchObject({ settings: "fresh" });
        fail = true;
        const cached = await diagnosticAccess(memo);
        expect(cached.settings).toBe("cached");
        expect(cached.access?.requiredFields).toContain("tag");
    });

    it("F3: without a calendar hook, the review reads the workspace's week and offers that same period", async () => {
        const queried: Array<{ start?: string; end?: string }> = [];
        const app = await connectServer({
            workspaceId: id(1),
            currentUserId: async () => id(2),
            workspaceAccess: async () => weekly({ weekStart: "SUNDAY" }),
            client: { timeEntries: { listForUser: (request: { start?: string; end?: string }) => (queried.push(request), page([])) } } as unknown as Context["client"],
        });
        close = app.close;
        const review = envelope(await app.client.callTool({ name: "clockify_review_week", arguments: { week_start: "2026-03-11" } }));
        expect(review.meta).toMatchObject({ review: { start: "2026-03-08T00:00:00.000Z", end: "2026-03-15T00:00:00.000Z" } });
        // The list is asked for 14 hours more on each side: Clockify may read the bounds as the user's wall-clock time.
        expect(queried[0]).toMatchObject({ start: "2026-03-07T10:00:00.000Z", end: "2026-03-15T14:00:00.000Z" });
        const offer = (review.next as Array<{ tool: string; args?: Record<string, unknown>; reason?: string }> | undefined)?.find((action) => action.tool === "clockify_approvals_submit");
        expect(offer?.args).toMatchObject({ date: "2026-03-08" });
        expect(offer?.reason).toMatch(/reviewed week's timesheet/);
    });

    it("F4: a review that starts late on the first day is not the submitted week", () => {
        const access = { approvalPeriod: "WEEKLY", weekStart: "SUNDAY" };
        expect(approvalOffer({ start: "2026-03-08T00:00:00.000Z", end: "2026-03-15T00:00:00.000Z" }, access)?.reason).toMatch(/reviewed week's timesheet/);
        const late = approvalOffer({ start: "2026-03-08T23:00:00Z", end: "2026-03-15T00:00:00Z" }, access);
        expect(late?.reason).not.toMatch(/reviewed week's timesheet/);
        expect(late?.reason).toMatch(/period that starts 2026-03-08/);
    });

    it("F5: a switch the settings leave out grants nothing", () => {
        const partial = readWorkspaceAccess({ workspaceSettings: {} });
        const pm = accessReport(["PROJECT_MANAGER"], partial);
        expect(pm.can.join(" | ")).not.toMatch(/tasks/);
        expect(pm.statements.find((statement) => /tasks/.test(statement.text))?.state).toBe("conditional");
        const member = accessReport([], partial);
        expect(member.can.join(" | ")).not.toMatch(/submit your own timesheet/);
        expect(member.statements.find((statement) => /submit your own timesheet/.test(statement.text))?.state).toBe("conditional");
        // Explicit UI switches without a plan and full context are still insufficient.
        const open = accessReport(["PROJECT_MANAGER"], weekly({ onlyAdminsCreateTask: false }));
        expect(open.can).toEqual([]);
        expect(open.statements.filter(statement => ["tasks.create", "approvals.submit"].includes(statement.action)))
            .toMatchObject([{ state: "conditional", evidence: "none" }, { state: "conditional", evidence: "none" }]);
    });
});
