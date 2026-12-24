import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const USER = "aaaaaaaaaaaaaaaaaaaaaaaa";
const POLICY = "cccccccccccccccccccccccc";
const PROJECT = "dddddddddddddddddddddddd";

const connect = connectEach();

type Calls = Record<string, unknown[]>;

interface PaymentLedger {
    existing?: readonly string[];
    adds?: readonly string[];
    endlessFullPages?: boolean;
    failAfterCreateRead?: boolean;
}

function context(calls: Calls, ledger: PaymentLedger = {}): Context {
    const record =
        (key: string, result?: unknown) =>
        async (request: unknown) => {
            (calls[key] ??= []).push(request);
            return result;
        };
    const payments = [...(ledger.existing ?? [])];
    let paidOn: string | undefined;
    return {
        workspaceId: "ws-1",
        client: {
            invoices: { get: async () => ({ id: "inv-1", items: [{ order: 1 }, { order: 2 }] }) },
            invoiceItems: {
                create: record("itemAdd", { id: "inv-1" }),
                delete: record("itemDelete"),
            },
            invoicePayments: {
                list: async (request: unknown) => {
                    (calls.payList ??= []).push(request);
                    if (ledger.failAfterCreateRead && (calls.payCreate?.length ?? 0) > 0) {
                        throw new Error("follow-up payments read failed");
                    }
                    const { page, "page-size": pageSize } = request as {
                        page: number;
                        "page-size": number;
                    };
                    if (ledger.endlessFullPages) {
                        return Array.from({ length: pageSize }, (_, index) => ({
                            id: `page-${page}-payment-${index}`,
                        }));
                    }
                    return payments.slice((page - 1) * pageSize, page * pageSize).map((id) => ({ id, amount: 5000, date: paidOn }));
                },
                create: async (request: unknown) => {
                    (calls.payCreate ??= []).push(request);
                    paidOn = (request as { body: { paymentDate: string } }).body.paymentDate;
                    payments.push(...(ledger.adds ?? ["pay-new"]));
                    return { id: "inv-1", balance: 0 };
                },
                delete: record("payDelete"),
            },
            projects: {
                list: record("projectList", [{ id: PROJECT, name: "Template A" }]),
                updateTemplate: record("templateMark", { id: PROJECT, isTemplate: true }),
                updateEstimate: record("estimate", { id: PROJECT }),
                get: async () => ({ id: PROJECT, name: "Template A" }),
            },
            workspaces: { get: record("workspaceGet", { id: "ws-1", name: "Sandbox" }) },
            timeOffPolicies: { list: async () => [{ id: POLICY, name: "PTO" }] },
            timeOff: { submitForUser: record("timeOffForUser", { id: "to-1" }) },
            users: {
                list: async () => [{ id: USER, name: "Alice", email: "alice@example.com" }],
                getCurrentUser: async () => ({ id: USER }),
            },
        } as never,
    };
}

function envelope(result: unknown): Record<string, unknown> {
    const text = (result as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("invoice line items", () => {
    async function addItem(calls: Calls, quantity: number, unitPrice: number) {
        const client = await connect(context(calls));
        return callGuarded(client, {
            name: "clockify_invoices_items_add",
            arguments: { invoiceId: "inv-1", description: "Consulting", itemType: "Service", quantity, unitPrice },
        });
    }

    it("sends 3 × 50.00 as quantity 300 and unit price 5000, so the line prints 3.00 × 50.00", async () => {
        const calls: Calls = {};
        const res = await addItem(calls, 3, 5000);
        expect(res.isError).toBeFalsy();
        expect(calls.itemAdd?.[0]).toEqual({
            workspaceId: "ws-1",
            invoiceId: "inv-1",
            body: { applyTaxes: "NONE", description: "Consulting", itemType: "Service", quantity: 300, unitPrice: 5000 },
        });
    });

    it("sends 1.5 hours as quantity 150", async () => {
        const calls: Calls = {};
        const res = await addItem(calls, 1.5, 123456);
        expect(res.isError).toBeFalsy();
        expect(calls.itemAdd?.[0]).toMatchObject({ body: { quantity: 150, unitPrice: 123456 } });
    });

    it("refuses a quantity that rounds to 0.00 before sending it, since Clockify keeps hundredths", async () => {
        const calls: Calls = {};
        const res = await addItem(calls, 0.004, 5000);
        expect(res.isError).toBe(true);
        expect(envelope(res)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        expect(JSON.stringify(envelope(res))).toContain("0.005");
        expect(calls.itemAdd).toBeUndefined();
    });

    it.each([
        [0.01, 1],
        [0.005, 1],
        [0.015, 2],
    ])("sends the smallest billable quantities: %s as %s hundredth(s)", async (quantity, wire) => {
        const calls: Calls = {};
        const res = await addItem(calls, quantity, 5000);
        expect(res.isError).toBeFalsy();
        expect(calls.itemAdd?.[0]).toMatchObject({ body: { quantity: wire, unitPrice: 5000 } });
    });

    it("reports the line as Clockify stores it on the receipt, with the unit of the quantity", async () => {
        const res = await addItem({}, 3, 5000);
        expect(envelope(res).meta).toMatchObject({
            item: { description: "Consulting", quantity: 300, unitPrice: 5000 }, quantityUnit: "hundredths (150 = 1.5)",
        });
    });

    it("defaults applyTaxes to NONE and says the item has no id", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await callGuarded(client, {
            name: "clockify_invoices_items_add",
            arguments: {
                invoiceId: "inv-1",
                description: "Consulting",
                itemType: "NEW DEFAULT",
                quantity: 2,
                unitPrice: 15000,
            },
        });
        expect(res.isError).toBeFalsy();
        expect(calls.itemAdd?.[0]).toMatchObject({ body: { applyTaxes: "NONE" } });
        const body = envelope(res);
        expect(body.entity).toBe("invoice_item");
        expect(body.changed).toBeUndefined();
        expect(body.warnings).toEqual([
            {
                code: "invoice_item_id_unavailable",
                message: expect.stringContaining("order"),
            },
        ]);
    });

    it("refuses a quantity whose wire value would leave the exact-integer envelope", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await client.callTool({
            name: "clockify_invoices_items_add",
            arguments: {
                invoiceId: "inv-1",
                description: "Too big",
                itemType: "NEW DEFAULT",
                quantity: Number.MAX_SAFE_INTEGER,
                unitPrice: 1,
                dry_run: true,
            },
        });
        expect(res.isError).toBe(true);
        expect(calls.itemAdd).toBeUndefined();
    });

    it("deletes by order and does not mutate on a dry run", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        await client.callTool({
            name: "clockify_invoices_items_delete",
            arguments: { invoiceId: "inv-1", order: 2, dry_run: true },
        });
        expect(calls.itemDelete).toBeUndefined();

        await callGuarded(client, {
            name: "clockify_invoices_items_delete",
            arguments: { invoiceId: "inv-1", order: 2 },
        });
        expect(calls.itemDelete?.[0]).toEqual({
            workspaceId: "ws-1",
            invoiceId: "inv-1",
            order: 2,
        });
    });
});

describe("invoice payments", () => {
    async function recordPayment(calls: Calls, ledger: PaymentLedger = {}) {
        const client = await connect(context(calls, ledger));
        const res = await callGuarded(client, {
            name: "clockify_invoices_payments_create",
            arguments: { invoiceId: "inv-1", amount: 5000 },
        });
        return envelope(res);
    }

    it("sends the date that Clockify needs and omits a note that was not given", async () => {
        const calls: Calls = {};
        await recordPayment(calls);
        expect(calls.payCreate?.[0]).toEqual({
            workspaceId: "ws-1",
            invoiceId: "inv-1",
            body: { amount: 5000, paymentDate: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/) },
        });
    });

    it("reports the recovered payment id, not the invoice id", async () => {
        const calls: Calls = {};
        const body = await recordPayment(calls, { existing: ["pay-old"], adds: ["pay-new"] });
        expect(body.data).toMatchObject({ paymentId: "pay-new" });
        expect(body.changed).toEqual({ created: [{ type: "invoice_payment", id: "pay-new" }] });
        expect(calls.payList).toHaveLength(2);
    });

    it("recovers a payment that lands beyond the first page", async () => {
        const calls: Calls = {};
        const existing = Array.from({ length: 200 }, (_, i) => `pay-${i}`);
        const body = await recordPayment(calls, { existing, adds: ["pay-new"] });
        expect(body.data).toMatchObject({ paymentId: "pay-new" });
        expect(body.warnings).toBeUndefined();
    });

    it("warns instead of guessing when the diff names no new payment", async () => {
        const body = await recordPayment({}, { existing: ["pay-old"], adds: [] });
        expect(body.data).toMatchObject({ paymentId: null });
        expect(body.changed).toBeUndefined();
        expect(body.warnings).toEqual([
            { code: "payment_id_unrecovered", message: expect.stringContaining("could not be recovered") },
        ]);
    });

    it("warns instead of guessing when a concurrent write makes the diff ambiguous", async () => {
        const body = await recordPayment({}, { adds: ["pay-new", "pay-concurrent"] });
        expect(body.data).toMatchObject({ paymentId: null });
        expect(body.changed).toBeUndefined();
        expect((body.warnings as unknown[])?.[0]).toMatchObject({ code: "payment_id_unrecovered" });
    });

    it("keeps a completed payment successful when the follow-up id read fails", async () => {
        const calls: Calls = {};
        const body = await recordPayment(calls, { failAfterCreateRead: true });

        expect(body).toMatchObject({
            ok: true,
            data: { invoice: { id: "inv-1" }, paymentId: null },
            warnings: [
                {
                    code: "payment_id_unrecovered",
                    message: expect.stringContaining("follow-up payments read failed"),
                },
            ],
        });
        expect(body.changed).toBeUndefined();
        expect(calls.payCreate).toHaveLength(1);
        expect(calls.payList).toHaveLength(2);
    });

    it("fails before POST when the before-snapshot exhausts its page cap", async () => {
        const calls: Calls = {};
        const body = await recordPayment(calls, { endlessFullPages: true });

        expect(body).toMatchObject({ ok: false, error: { code: "error" } });
        expect(calls.payList).toHaveLength(25);
        expect(calls.payCreate).toBeUndefined();
    });

    it("passes the payment id through on delete", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        await callGuarded(client, {
            name: "clockify_invoices_payments_delete",
            arguments: { invoiceId: "inv-1", paymentId: "pay-9" },
        });
        expect(calls.payDelete?.[0]).toEqual({
            workspaceId: "ws-1",
            invoiceId: "inv-1",
            paymentId: "pay-9",
        });
    });
});

describe("project templates and estimates", () => {
    it("filters the project list to templates", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await client.callTool({
            name: "clockify_projects_templates_list",
            arguments: {},
        });
        expect(res.isError).toBeFalsy();
        expect(calls.projectList?.[0]).toMatchObject({ "is-template": true, page: 1 });
        expect((envelope(res).meta as { count: number }).count).toBe(1);
    });

    it("marks a project as a template by resolved id", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        await callGuarded(client, {
            name: "clockify_projects_templates_mark",
            arguments: { projectId: PROJECT, isTemplate: true },
        });
        expect(calls.templateMark?.[0]).toEqual({
            workspaceId: "ws-1",
            projectId: PROJECT,
            body: { isTemplate: true },
        });
    });

    it("sends only the estimate that was given", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        await callGuarded(client, {
            name: "clockify_projects_estimates_update",
            arguments: { projectId: PROJECT, timeEstimate: "PT40H", active: true },
        });
        expect(calls.estimate?.[0]).toEqual({
            workspaceId: "ws-1",
            projectId: PROJECT,
            body: { timeEstimate: { estimate: "PT40H", type: "MANUAL", active: true } },
        });
    });

    it("carries the stored estimates and settings a partial PATCH would turn off or clear", async () => {
        const calls: Calls = {};
        const ctx = context(calls);
        (ctx.client as unknown as { projects: { get: () => Promise<unknown> } }).projects.get = async () => ({
            id: PROJECT,
            timeEstimate: { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false },
            budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, resetOption: null, includeExpenses: true },
        });
        const client = await connect(ctx);
        await callGuarded(client, {
            name: "clockify_projects_estimates_update",
            arguments: { projectId: PROJECT, timeEstimate: "PT40H" },
        });
        expect(calls.estimate?.[0]).toEqual({
            workspaceId: "ws-1",
            projectId: PROJECT,
            body: {
                timeEstimate: { estimate: "PT40H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false },
                budgetEstimate: { estimate: 100000, type: "MANUAL", active: false, includeExpenses: true },
            },
        });
    });

    it("rejects an estimate update with neither estimate", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await client.callTool({
            name: "clockify_projects_estimates_update",
            arguments: { projectId: PROJECT, dry_run: true },
        });
        expect(res.isError).toBe(true);
        expect(calls.estimate).toBeUndefined();
    });
});

describe("clockify_workspace_settings", () => {
    it("reads the pinned workspace and takes no arguments", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await client.callTool({ name: "clockify_workspace_settings", arguments: {} });
        expect(res.isError).toBeFalsy();
        expect(calls.workspaceGet?.[0]).toEqual({ workspaceId: "ws-1" });
    });
});

describe("clockify_time_off_requests_create_for_user", () => {
    it("resolves the user and sends a DAYS-unit period", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        await callGuarded(client, {
            name: "clockify_time_off_requests_create_for_user",
            arguments: { policyId: "PTO", userId: "Alice", start: "2099-06-01", days: 2, note: "Family visit" },
        });
        expect(calls.timeOffForUser?.[0]).toEqual({
            workspaceId: "ws-1",
            policyId: POLICY,
            userId: USER,
            body: {
                note: "Family visit",
                timeOffPeriod: {
                    isHalfDay: false,
                    period: { start: "2099-06-01", days: 2 },
                },
            },
        });
    });

    it("requires either end or days", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await client.callTool({
            name: "clockify_time_off_requests_create_for_user",
            arguments: { policyId: "PTO", userId: "Alice", start: "2099-06-01", note: "Family visit", dry_run: true },
        });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(res.structuredContent ?? res.content)).not.toContain("note");
        expect(calls.timeOffForUser).toBeUndefined();
    });

    it("refuses end and days together, as the tools for one's own request do", async () => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await callGuarded(client, {
            name: "clockify_time_off_requests_create_for_user",
            arguments: { policyId: "PTO", userId: "Alice", start: "2099-06-01", end: "2099-06-05", days: 2, note: "Family visit" },
        });
        expect(res.isError).toBe(true);
        expect(calls.timeOffForUser).toBeUndefined();
    });

    it.each([
        ["DAYS start", { start: "2026-02-30", days: 1 }],
        [
            "HOURS end",
            { start: "2026-02-28T09:00:00Z", end: "2026-02-30T17:00:00Z" },
        ],
    ])("rejects an impossible %s prefix before issuing a token", async (_case, period) => {
        const calls: Calls = {};
        const client = await connect(context(calls));
        const res = await callGuarded(client, {
            name: "clockify_time_off_requests_create_for_user",
            arguments: { policyId: "PTO", userId: "Alice", note: "Family visit", ...period },
        });

        expect(res.isError).toBe(true);
        expect(calls.timeOffForUser).toBeUndefined();
    });
});
