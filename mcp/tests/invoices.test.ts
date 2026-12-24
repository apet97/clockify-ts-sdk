import { readFileSync } from "node:fs";

import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const connect = connectEach();

function invoicesContext(
    captured: Record<string, unknown>,
    invoiceOverrides: Record<string, unknown> = {},
): Context {
    return {
        workspaceId: "ws-1",
        client: {
            invoices: {
                get: async (req: unknown) => {
                    captured.get = req;
                    return {
                        id: "inv-1",
                        clientId: "0000000000000000000000c1",
                        currency: "USD",
                        number: "INV-001",
                        note: "Original note",
                        subject: "Original subject",
                        billFrom: "ACME Inc.",
                        clientAddress: "Main Street 1",
                        issuedDate: "2026-06-01T00:00:00Z",
                        dueDate: "2026-07-01T00:00:00Z",
                        taxType: "NONE",
                        visibleZeroFields: ["TAX_2"],
                        discount: 1000,
                        tax: 1500,
                        tax2: 0,
                        amount: 99999,
                        status: "SENT",
                        ...invoiceOverrides,
                    };
                },
                update: async (req: unknown) => {
                    captured.update = req;
                    return { id: "inv-1", number: "INV-001" };
                },
                create: async (req: unknown) => {
                    captured.create = req;
                    return { id: "inv-9", number: "INV-009" };
                },
                list: async (req: unknown) => {
                    captured.list = req;
                    return { invoices: [{ id: "inv-1" }, { id: "inv-2" }], total: 2 };
                },
                updateStatus: async (req: unknown) => {
                    captured.updateStatus = req;
                    return { id: "inv-1" };
                },
                filter: async (req: unknown) => {
                    captured.filter = req;
                    return { invoices: [{ id: "i-1" }], total: 1 };
                },
            },
            invoicePayments: {
                list: async (req: unknown) => {
                    captured.payments = req;
                    return [{ id: "pay-1" }];
                },
            },
        } as never,
    };
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("clockify_invoices_update — GET-then-PUT (no silent zeroing / field wipe)", () => {
    it("GETs the current invoice, maps tax/discount to *Percent, and preserves untouched fields", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", note: "New note" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.get).toEqual({ workspaceId: "ws-1", invoiceId: "inv-1" });
        const update = captured.update as Record<string, unknown>;
        expect(update.note).toBe("New note");
        expect(update.subject).toBe("Original subject");
        expect(update.billFrom).toBe("ACME Inc.");
        expect(update.clientAddress).toBe("Main Street 1");
        expect(update.number).toBe("INV-001");
        expect(update.taxType).toBe("NONE");
        expect(update.visibleZeroFields).toEqual(["TAX_2"]);
        expect(update.taxPercent).toBe(15);
        expect(update.discountPercent).toBe(10);
        expect(update.tax2Percent).toBe(0);
        expect(update.amount).toBeUndefined();
        expect(update.status).toBeUndefined();
        expect(update.discount).toBeUndefined();
        expect(update.tax).toBeUndefined();
        expect(update.workspaceId).toBe("ws-1");
        expect(update.invoiceId).toBe("inv-1");
        expect(envelope(res).ok).toBe(true);
    });

    // Clockify rewrites the lines only when a tax starts to be charged (live-open-tax-lines.json rows 19, 30 and 52).
    it.each([[["TAX", "TAX_2"]], [["TAX_2"]], [[]]])("changes a note and leaves the taxes alone while the invoice shows %j", async (visibleZeroFields) => {
        const captured: Record<string, unknown> = {};
        const items = [{ applyTaxes: "TAX1" }, { applyTaxes: "TAX1TAX2" }, { applyTaxes: "NONE" }];
        const client = await connect(invoicesContext(captured, { items, tax2: 300, visibleZeroFields }));
        const res = await callGuarded(client, {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", note: "New note" },
        });
        expect(res.isError).toBeFalsy();
        expect(envelope(res).warnings).toBeUndefined();
        expect(captured.update).toMatchObject({ note: "New note", taxPercent: 15, tax2Percent: 3, visibleZeroFields });
    });

    it("charges a new second tax and says that every item gets it", async () => {
        const captured: Record<string, unknown> = {};
        const items = [{ applyTaxes: "TAX1" }];
        const client = await connect(invoicesContext(captured, { items, visibleZeroFields: ["TAX"] }));
        const res = await callGuarded(client, { name: "clockify_invoices_update", arguments: { invoiceId: "inv-1", tax2Percent: 3 } });
        expect(captured.update).toMatchObject({ taxPercent: 15, tax2Percent: 3, visibleZeroFields: ["TAX", "TAX_2"] });
        expect(envelope(res).warnings).toEqual([{ code: "invoice_items_taxed", message: expect.stringContaining("TAX2") }]);
    });

    it("lets an explicit taxPercent/discountPercent override the carried-forward value", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        await callGuarded(client, {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", taxPercent: 20, discountPercent: 0 },
        });
        const update = captured.update as Record<string, unknown>;
        expect(update.taxPercent).toBe(20);
        expect(update.discountPercent).toBe(0);
    });

    it("warns that every item is taxed when the update saves a tax above 0 on an invoice with items", async () => {
        const captured: Record<string, unknown> = {};
        const items = [{ applyTaxes: "NONE", quantity: 100, unitPrice: 5000 }];
        const client = await connect(invoicesContext(captured, { items, tax: 0 }));
        const res = await callGuarded(client, {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", taxPercent: 10 },
        });
        expect(res.isError).toBeFalsy();
        expect(envelope(res).warnings).toEqual([{ code: "invoice_items_taxed", message: expect.stringContaining("TAX1") }]);
    });

    it("says in the preview that the items would be taxed, and only after the write that they are", async () => {
        const captured: Record<string, unknown> = {};
        const items = [{ applyTaxes: "NONE", quantity: 100, unitPrice: 5000 }];
        const client = await connect(invoicesContext(captured, { items, tax: 0 }));
        const args = { invoiceId: "inv-1", taxPercent: 10 };

        const preview = await client.callTool({ name: "clockify_invoices_update", arguments: { ...args, dry_run: true } });
        expect(preview.isError).toBeFalsy();
        expect(captured.update).toBeUndefined();
        const previewed = (envelope(preview).data as { preview?: { warnings?: unknown } }).preview?.warnings;
        expect(previewed).toEqual([{ code: "invoice_items_taxed", message: expect.stringContaining("would be taxed") }]);
        expect(JSON.stringify(envelope(preview))).not.toContain("now taxed");

        const token = (envelope(preview).data as { confirm_token: string }).confirm_token;
        const executed = await client.callTool({ name: "clockify_invoices_update", arguments: { ...args, confirm_token: token } });
        expect(executed.isError).toBeFalsy();
        expect(captured.update).toBeDefined();
        expect(envelope(executed).warnings).toEqual([{ code: "invoice_items_taxed", message: expect.stringContaining("is now taxed") }]);
        expect(JSON.stringify(envelope(executed))).not.toContain("would be taxed");
    });

    it("gives no tax warning when the saved tax is 0 or the invoice has no items", async () => {
        const items = [{ applyTaxes: "NONE" }];
        const untaxed = await callGuarded(await connect(invoicesContext({}, { items, tax: 0 })), {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", note: "New note" },
        });
        expect(untaxed.isError).toBeFalsy();
        expect(envelope(untaxed).warnings).toBeUndefined();
        const empty = await callGuarded(await connect(invoicesContext({})), {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", taxPercent: 20 },
        });
        expect(empty.isError).toBeFalsy();
        expect(envelope(empty).warnings).toBeUndefined();
    });

    it("rejects a no-op without sending PUT", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", note: "Original note" },
        });
        expect(res.isError).toBe(true);
        expect((envelope(res).error as { code: string }).code).toBe("invalid_request");
        expect(captured.get).toEqual({ workspaceId: "ws-1", invoiceId: "inv-1" });
        expect(captured.update).toBeUndefined();
    });

    it.each(["not-a-date", "01/02/2026", "2026-02-30", "2026-02-30T00:00:00Z"])(
        "rejects invalid patch date %s locally before GET or PUT",
        async (dueDate) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(invoicesContext(captured));
            const res = await callGuarded(client, {
                name: "clockify_invoices_update",
                arguments: { invoiceId: "inv-1", dueDate },
            });
            expect(res.isError).toBe(true);
            expect(captured.get).toBeUndefined();
            expect(captured.update).toBeUndefined();
        },
    );

    it("rejects missing current replacement fields before PUT", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured, { dueDate: undefined }));
        const res = await callGuarded(client, {
            name: "clockify_invoices_update",
            arguments: { invoiceId: "inv-1", note: "New note" },
        });
        expect(res.isError).toBe(true);
        expect(captured.get).toEqual({ workspaceId: "ws-1", invoiceId: "inv-1" });
        expect(captured.update).toBeUndefined();
    });
});

describe("clockify_invoices_create — exact stored create request", () => {
    it("rejects an impossible calendar date before issuing a token or POST", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_create",
            arguments: {
                clientId: "0000000000000000000000c1",
                number: "INV-010",
                currency: "USD",
                issuedDate: "2026-02-30",
                dueDate: "2026-03-30",
                dry_run: true,
            },
        });

        expect(res.isError).toBe(true);
        expect(captured.create).toBeUndefined();
    });

    it("accepts a valid RFC3339 offset with fractional seconds", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_create",
            arguments: {
                clientId: "0000000000000000000000c1",
                number: "INV-010",
                currency: "USD",
                issuedDate: "2026-02-28T09:15:30.123+01:00",
                dueDate: "2026-03-30T09:15:30Z",
                dry_run: true,
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.create).toBeUndefined();
    });

    it("rejects note/subject during preview and directs the caller to guarded update", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const args = {
            clientId: "0000000000000000000000c1",
            number: "INV-009",
            currency: "USD",
            issuedDate: "2026-06-01",
            dueDate: "2026-07-01",
            note: "Real note",
            subject: "Real subject",
        };
        const dryRun = await client.callTool({
            name: "clockify_invoices_create",
            arguments: { ...args, dry_run: true },
        });
        expect(dryRun.isError).toBe(true);
        expect(JSON.stringify(envelope(dryRun))).toMatch(
            /create the draft first.*clockify_invoices_update/i,
        );
        expect(captured.create).toBeUndefined();
        expect(captured.get).toBeUndefined();
        expect(captured.update).toBeUndefined();
        expect((envelope(dryRun).error as { code: string }).code).toBe("invalid_request");
    });

    it("executes only the exact stored create request after token confirmation", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const args = {
            clientId: "0000000000000000000000c1",
            number: "INV-010",
            currency: "USD",
            issuedDate: "2026-06-01",
            dueDate: "2026-07-01",
        };
        const dryRun = await client.callTool({
            name: "clockify_invoices_create",
            arguments: { ...args, dry_run: true },
        });
        const token = (envelope(dryRun).data as { confirm_token: string }).confirm_token;
        expect(captured.create).toBeUndefined();
        const result = await client.callTool({
            name: "clockify_invoices_create",
            arguments: { ...args, confirm_token: token },
        });
        expect(result.isError).toBeFalsy();
        expect(captured.create).toEqual({
            workspaceId: "ws-1",
            body: {
                clientId: "0000000000000000000000c1",
                number: "INV-010",
                currency: "USD",
                issuedDate: "2026-06-01T00:00:00Z",
                dueDate: "2026-07-01T00:00:00Z",
            },
        });
        expect(captured.update).toBeUndefined();
        expect(captured.get).toBeUndefined();
    });

    it("rejects an unknown timeViewMode before create", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_invoices_create",
            arguments: {
                clientId: "0000000000000000000000c1",
                number: "INV-010",
                currency: "USD",
                issuedDate: "2026-06-01",
                dueDate: "2026-07-01",
                timeViewMode: "NOPE",
            },
        });
        expect(res.isError).toBe(true);
        expect(captured.create).toBeUndefined();
    });
});

describe("clockify_invoices_list — typed multi-status + sort", () => {
    it("pins only the workspace when no filters are given", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({ name: "clockify_invoices_list", arguments: {} });
        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({ workspaceId: "ws-1", page: 1, "page-size": 50 });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { count: number; total: number }).count).toBe(2);
        expect((json.meta as { count: number; total: number }).total).toBe(2);
    });

    it("forwards page / pageSize as the hyphenated SDK keys and echoes them in meta", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_list",
            arguments: { page: 3, pageSize: 25 },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({ workspaceId: "ws-1", page: 3, "page-size": 25 });
        const meta = envelope(res).meta as { page: number; pageSize: number };
        expect(meta.page).toBe(3);
        expect(meta.pageSize).toBe(25);
    });

    it("threads multiple statuses through the typed `statuses` array", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_list",
            arguments: { statuses: ["SENT", "PAID"] },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({
            workspaceId: "ws-1",
            page: 1,
            "page-size": 50,
            statuses: ["SENT", "PAID"],
        });
    });

    it("forwards sort-column / sort-order with the hyphenated SDK keys", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_list",
            arguments: { sortColumn: "ISSUE_DATE", sortOrder: "DESCENDING" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({
            workspaceId: "ws-1",
            page: 1,
            "page-size": 50,
            "sort-column": "ISSUE_DATE",
            "sort-order": "DESCENDING",
        });
    });

    it("merges a single `status` with `statuses[]` and dedupes", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_list",
            arguments: { status: "SENT", statuses: ["SENT", "VOID"] },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({
            workspaceId: "ws-1",
            page: 1,
            "page-size": 50,
            statuses: ["SENT", "VOID"],
        });
    });

    it("rejects an out-of-enum status at the schema boundary before any read", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_list",
            arguments: { statuses: ["NOT_A_STATUS"] },
        });
        expect(res.isError).toBe(true);
        expect(captured.list).toBeUndefined();
    });
});

describe("clockify_invoices_update_status — sends the invoiceStatus wire field", () => {
    it("renames status -> invoiceStatus in the body (live: status alone 400s)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_invoices_update_status",
            arguments: { invoiceId: "inv-1", status: "PAID" },
        });
        expect(res.isError).toBeFalsy();
        const sent = captured.updateStatus as {
            workspaceId: string;
            invoiceId: string;
            body: Record<string, unknown>;
        };
        expect(sent.workspaceId).toBe("ws-1");
        expect(sent.invoiceId).toBe("inv-1");
        expect(sent.body).toEqual({ invoiceStatus: "PAID" });
        expect("status" in sent.body).toBe(false);
    });

    it("answers a refused PAID with the add-a-payment recovery and keeps the error class", async () => {
        const context = invoicesContext({});
        (context.client as unknown as { invoices: Record<string, unknown> }).invoices.updateStatus = async () => {
            throw new ClockifyApiError({
                statusCode: 400,
                body: {
                    message:
                        "Not explicitly possible to change to this status. Add payments to invoice to change its status to paid or partially paid.",
                    code: 501,
                },
            });
        };
        const res = await callGuarded(await connect(context), {
            name: "clockify_invoices_update_status",
            arguments: { invoiceId: "inv-1", status: "PAID" },
        });
        expect(res.isError).toBe(true);
        const body = envelope(res);
        expect(body.error).toMatchObject({ code: "invalid_request" });
        // AM-4: the 400 does not prove the status did not change, so the hint asks for a read-back first and names no write tool.
        expect(body.recovery).toMatchObject({
            retryable: false,
            hint: expect.stringMatching(/^The write may already have been applied\..*payment of the balance/s),
        });
        expect(body.recovery).not.toHaveProperty("tool");
    });
});

describe("clockify_invoices_info — filter mapping and envelope normalization", () => {
    it("forwards every populated filter (camelCase pageSize) and reports count/total", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_info",
            arguments: {
                statuses: ["SENT"],
                invoiceNumber: "INV",
                strictSearch: false,
                sortColumn: "AMOUNT",
                sortOrder: "ASCENDING",
                page: 2,
                pageSize: 10,
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.filter).toEqual({
            workspaceId: "ws-1",
            page: 2,
            pageSize: 10,
            statuses: ["SENT"],
            invoiceNumber: "INV",
            strictSearch: false,
            sortColumn: "AMOUNT",
            sortOrder: "ASCENDING",
        });
        const json = envelope(res);
        expect(json.data).toEqual([{ id: "i-1" }]);
        expect(json.meta).toMatchObject({ count: 1, total: 1 });
    });

    it("normalizes a bare-array filter response (no envelope) into data + counts", async () => {
        const captured: Record<string, unknown> = {};
        const ctx = invoicesContext(captured);
        (ctx.client.invoices as { filter: unknown }).filter = async (req: unknown) => {
            captured.filter = req;
            return [{ id: "i-1" }];
        };
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_invoices_info", arguments: {} });
        expect(res.isError).toBeFalsy();
        const json = envelope(res);
        expect(json.data).toEqual([{ id: "i-1" }]);
        expect(json.meta).toMatchObject({ count: 1, total: 1 });
    });
});

describe("clockify_invoices_items_list — line-item projection", () => {
    it("projects invoice.items from the GET and counts them", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured, { items: [{ id: "li-1" }] }));
        const res = await client.callTool({
            name: "clockify_invoices_items_list",
            arguments: { invoiceId: "inv-1" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.get).toEqual({ workspaceId: "ws-1", invoiceId: "inv-1" });
        const json = envelope(res);
        expect(json.data).toEqual([{ id: "li-1" }]);
        expect((json.meta as { count?: number }).count).toBe(1);
    });
});

describe("clockify_invoices_payments_list — hyphenated page-size passthrough", () => {
    it("forwards page and the hyphenated page-size key to invoicePayments.list", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_payments_list",
            arguments: { invoiceId: "inv-1", page: 2, pageSize: 5 },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.payments).toEqual({
            workspaceId: "ws-1",
            invoiceId: "inv-1",
            page: 2,
            "page-size": 5,
        });
        const json = envelope(res);
        expect(json.data).toEqual([{ id: "pay-1" }]);
        expect((json.meta as { count?: number }).count).toBe(1);
    });
});

describe("clockify_invoices_get", () => {
    it("clockify_invoices_get forwards the id and echoes it in meta", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(invoicesContext(captured));
        const res = await client.callTool({
            name: "clockify_invoices_get",
            arguments: { invoiceId: "inv-1" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.get).toEqual({ workspaceId: "ws-1", invoiceId: "inv-1" });
        expect((envelope(res).meta as { invoiceId?: string }).invoiceId).toBe("inv-1");
    });
});

describe("what the numbers of an invoice mean", () => {
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/money-items.json", import.meta.url), "utf8")) as {
        rows: Array<{ case: string; response: Record<string, unknown> }>;
    };
    const recorded = (name: string) => rows.find((row) => row.case === name)!.response;
    const units = { amountUnit: "minor", percentUnit: expect.stringContaining("1000 = 10 %") };
    const get = async (invoice: Record<string, unknown>) =>
        envelope(await (await connect(invoicesContext({}, invoice))).callTool({ name: "clockify_invoices_get", arguments: { invoiceId: "inv-1" } }));

    it("names the unit of the amounts and of the percents in each answer that has them", async () => {
        const client = await connect(invoicesContext({}, recorded("tax.discount.read")));
        const call = async (name: string, args: Record<string, unknown>) => envelope(await client.callTool({ name, arguments: args })).meta;
        const withLines = { ...units, quantityUnit: expect.stringContaining("150 = 1.5") };
        expect(await call("clockify_invoices_get", { invoiceId: "inv-1" })).toMatchObject(withLines);
        expect(await call("clockify_invoices_list", {})).toMatchObject(units);
        expect(await call("clockify_invoices_items_list", { invoiceId: "inv-1" }))
            .toMatchObject({ amountUnit: "minor", quantityUnit: expect.stringContaining("150 = 1.5") });
        expect(await call("clockify_invoices_payments_list", { invoiceId: "inv-1" })).toMatchObject({ amountUnit: "minor" });
        const updated = await callGuarded(client, { name: "clockify_invoices_update", arguments: { invoiceId: "inv-1", note: "New" } });
        expect(envelope(updated).meta).toMatchObject(withLines);
    });

    it("warns when an invoice names a tax that its amount does not include", async () => {
        // 577.47 after the discount, with 10 % and 3 % tax: Clockify answered amount 57747 and no tax amount.
        const answer = await get(recorded("tax.simple-discount.read"));
        expect(answer.data).toMatchObject({ amount: 57747, tax: 1000, tax2: 300, taxAmount: 0, tax2Amount: 0 });
        expect(answer.warnings).toEqual([
            { code: "tax_not_charged", message: expect.stringContaining("tax 10 %") },
            { code: "tax_not_charged", message: expect.stringContaining("tax2 3 %") },
        ]);
    });

    it("does not warn for an invoice without a tax, one that charges it, or one that is discounted to nothing", async () => {
        expect((await get(recorded("tax.discount.read"))).warnings).toBeUndefined();
        expect((await get(recorded("tax.discount-100.read"))).warnings).toBeUndefined();
        expect((await get({ ...recorded("tax.simple.read"), taxAmount: 6079, tax2Amount: 1824 })).warnings).toBeUndefined();
    });
});
