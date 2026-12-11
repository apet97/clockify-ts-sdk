import { describe, expect, it } from "vitest";

import type { createClockifyClient } from "../create-client.js";
import { invoiceUpdateBodyFromExisting } from "../invoice-body.js";
import {
    CLOCKIFY_AMOUNT_UNITS,
    expenseAmountToWire,
    invoiceItemToWire,
    toMinor,
} from "../money.js";
import type { ClockifyApi } from "../requests.js";

type Equals<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

describe("wire shape (wrapper helpers)", () => {
    it("invoice update: replaces the doc but preserves omitted editable fields", () => {
        const existing = {
            clientId: "c1",
            currency: "USD",
            number: "INV-1",
            issuedDate: "2026-06-01T00:00:00Z",
            discount: 0,
            tax: 0,
            tax2: 0,
            note: "Net 30 terms",
            subject: "Website work",
            amount: 999,
            balance: 999,
            status: "UNSENT",
        };
        const body = invoiceUpdateBodyFromExisting(existing, { dueDate: "2026-07-01" });
        expect(body.note).toBe("Net 30 terms");
        expect(body.subject).toBe("Website work");
        expect(body.dueDate).toBe("2026-07-01");
        expect(body).not.toHaveProperty("amount");
        expect(body).not.toHaveProperty("balance");
        expect(body).not.toHaveProperty("status");
    });

    it("invoice update: maps GET tax/discount (×100 ints) to PUT *Percent (÷100), never verbatim", () => {
        const existing = {
            currency: "USD",
            number: "INV-1",
            issuedDate: "2026-06-01T00:00:00Z",
            dueDate: "2026-07-01T00:00:00Z",
            tax: 1000,
            discount: 500,
            tax2: 0,
        };
        const body = invoiceUpdateBodyFromExisting(existing);
        expect(body.taxPercent).toBe(10);
        expect(body.discountPercent).toBe(5);
        expect(body.tax2Percent).toBe(0);
        expect(body).not.toHaveProperty("tax");
        expect(body).not.toHaveProperty("discount");
        expect(invoiceUpdateBodyFromExisting(existing, { taxPercent: 20 }).taxPercent).toBe(20);
    });

    it("money units distinguish expense writes from read totals and the legacy read alias", () => {
        expect(CLOCKIFY_AMOUNT_UNITS.expenseAmount).toBe("major");
        expect(CLOCKIFY_AMOUNT_UNITS.expenseTotal).toBe("minor");
        expect(CLOCKIFY_AMOUNT_UNITS.invoice).toBe("minor");
        expect(CLOCKIFY_AMOUNT_UNITS.invoicePayment).toBe("minor");
        expect(CLOCKIFY_AMOUNT_UNITS.rate).toBe("minor");
        expect(expenseAmountToWire(100)).toBe(100);
        expect(toMinor(100, CLOCKIFY_AMOUNT_UNITS.expenseTotal)).toBe(100);
        expect(toMinor(10000, CLOCKIFY_AMOUNT_UNITS.invoice)).toBe(10000);
        expect(toMinor(19.99, "major")).toBe(1999);
    });

    it("invoice item: quantity is ×100 on the wire and unitPrice is plain minor units (measured 2026-12-10)", () => {
        expect(invoiceItemToWire({ quantity: 1, unitPrice: 100000 })).toEqual({ quantity: 100, unitPrice: 100000 });
    });

    it("invoice payment create returns the invoice doc (not the payment); list returns payments", () => {
        type Client = ReturnType<typeof createClockifyClient>;
        type InvoiceDoc = Awaited<ReturnType<Client["invoices"]["get"]>>;
        type PaymentCreate = Awaited<ReturnType<Client["invoicePayments"]["create"]>>;
        type PaymentListItem = Awaited<ReturnType<Client["invoicePayments"]["list"]>>[number];
        const createReturnsInvoice: Equals<PaymentCreate, InvoiceDoc> = true;
        const listItemIsNotInvoice: Equals<PaymentListItem, InvoiceDoc> = false;
        expect(createReturnsInvoice).toBe(true);
        expect(listItemIsNotInvoice).toBe(false);
    });

    it("relay live-audit overlay: live-optional request fields are optional in the generated types", () => {
        type Flat<T> = Exclude<T, { body: unknown }>;
        type Optional<T, K extends keyof T> = Partial<Pick<T, K>> extends Pick<T, K> ? true : false;
        const optional: true[] = [
            true satisfies Optional<Flat<ClockifyApi.CreateTimeEntryRequest>, "start">,
            true satisfies Optional<Flat<ClockifyApi.CreateForUserTimeEntriesRequest>, "start">,
            true satisfies Optional<ClockifyApi.UpdateHolidayRequest, "occursAnnually">,
            true satisfies Optional<ClockifyApi.UpdateWorkspaceBillableRateRequest, "currency">,
            true satisfies Optional<ClockifyApi.UpdateBalanceAssignmentV1Request, "balanceChange">,
            true satisfies Optional<ClockifyApi.UpdateBalanceRequest, "value">,
            true satisfies Optional<ClockifyApi.ExpenseUpdateRequest, "changeFields">,
            true satisfies Optional<ClockifyApi.LabelsCustomizationRequest, "totalAmountDue">,
            true satisfies Optional<ClockifyApi.UpdateInvoiceRequest, "discountPercent" | "taxPercent" | "tax2Percent">,
        ];
        const timeViewMode: Equals<
            NonNullable<Flat<ClockifyApi.SummaryReportsRequest>["timeViewMode"]>,
            ClockifyApi.TimeViewMode
        > = true;
        const listMode: Equals<
            NonNullable<ClockifyApi.ListForUserTimeEntriesRequest["timeViewMode"]>,
            ClockifyApi.TimeViewMode
        > = true;
        const costRate: Equals<NonNullable<ClockifyApi.Project["costRate"]>, ClockifyApi.CostRateDtoV1> = true;
        expect(optional).toHaveLength(9);
        expect([timeViewMode, listMode, costRate]).toEqual([true, true, true]);
    });
});
