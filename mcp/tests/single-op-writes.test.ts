import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const connect = connectEach();

function captureContext(captured: Record<string, unknown>): Context {
    return {
        workspaceId: "ws-1",
        client: {
            timeEntries: {
                markInvoiced: async (req: unknown) => {
                    captured.markInvoiced = req;
                    return undefined;
                },
            },
            approvals: {
                resubmit: async (req: unknown) => {
                    captured.resubmit = req;
                    return { id: "approval-1" };
                },
            },
            invoices: { get: async () => ({ id: "inv-1", items: [] }) },
            invoiceItems: {
                import: async (req: unknown) => {
                    captured.import = req;
                    return { id: "inv-1" };
                },
            },
        } as never,
    };
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("single-operation write tools", () => {
    it("clockify_entries_mark_invoiced defaults invoiced to true and passes the ids through", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(captureContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_entries_mark_invoiced",
            arguments: { timeEntryIds: ["te-1", "te-2"] },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.markInvoiced).toEqual({
            workspaceId: "ws-1",
            timeEntryIds: ["te-1", "te-2"],
            invoiced: true,
        });
        expect((envelope(res).meta as { count?: number }).count).toBe(2);
    });

    it("clockify_approvals_resubmit forwards period, periodStart and the type of the request", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(captureContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_resubmit",
            arguments: { period: "MONTHLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.resubmit).toEqual({
            workspaceId: "ws-1",
            body: { period: "MONTHLY", periodStart: "2026-06-01T00:00:00Z", type: "TIMESHEET" },
        });
    });

    it("clockify_invoices_import_time applies defaults and pins the invoice + workspace", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(captureContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_invoices_import_time",
            arguments: {
                invoiceId: "inv-1",
                from: "2026-05-01T00:00:00Z",
                to: "2026-05-31T00:00:00Z",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.import).toEqual({
            workspaceId: "ws-1",
            invoiceId: "inv-1",
            body: {
                from: "2026-05-01T00:00:00Z",
                to: "2026-05-31T00:00:00Z",
                importExpenses: false,
                timeEntryGroupType: "GROUPED",
                timeEntryPrimaryGroupBy: "PROJECT",
                projectFilter: { contains: "CONTAINS", ids: [], status: "ALL" },
            },
        });
        const json = envelope(res);
        expect((json.changed as { updated: Array<{ type: string; id: string }> }).updated).toEqual([
            { type: "invoice", id: "inv-1" },
        ]);
    });
});
