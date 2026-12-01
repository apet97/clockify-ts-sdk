import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { createClockifyClient } from "../create-client.js";
import { invoiceUpdateBodyFromExisting } from "../invoice-body.js";
import {
    CLOCKIFY_AMOUNT_UNITS,
    expenseAmountToWire,
    invoiceItemUnitPriceToWire,
    toMinor,
} from "../money.js";
import type { ClockifyApi } from "../requests.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

type Equals<A, B> =
    (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

const LEDGER_COVERAGE: Record<string, readonly string[]> = {
    "invoices.update.replace-and-tax-discount-zeroing": [
        "wrapper/tests/invoice-body.test.ts",
        "wrapper/tests/wire-shape.test.ts",
        "wrapper/tests/wire-shape-http.test.ts",
    ],
    "invoices.create.note-subject-dropped": [
        "mcp/tests/invoices.test.ts",
        "wrapper/tests/wire-shape-http.test.ts",
    ],
    "money.amount-units.expenses-major-invoices-minor": [
        "wrapper/tests/money.test.ts",
        "wrapper/tests/wire-shape.test.ts",
    ],
    "invoices.items-unit-price-scale": [
        "wrapper/tests/wire-shape.test.ts",
        "spec/evidence/fixtures/invoice-item.unitprice.json",
        "mcp/tests/backlog-tools.test.ts",
    ],
    "holidays.update.replace-and-scope-filter": [
        "mcp/tests/holidays.test.ts",
        "mcp/tests/wire-shape.test.ts",
    ],
    "time-off.policies.update.replace-and-scope-filter": [
        "mcp/tests/time-off-policies.test.ts",
        "mcp/tests/wire-shape.test.ts",
    ],
    "time-off.policies.scope.status-active-not-all": [
        "mcp/tests/time-off-policies.test.ts",
        "mcp/tests/holidays.test.ts",
    ],
    "rates.put-minor-units-no-get": ["mcp/tests/rates.test.ts"],
    "scheduling.project-totals.get-vs-post": ["mcp/tests/scheduling-totals.test.ts"],
    "scheduling.list-per-project.start-end-required-camel-pagesize": [
        "mcp/tests/scheduling-totals.test.ts",
    ],
    "time-off.requests.update-status.wrong-method-and-field": ["mcp/tests/sweep-fixes.test.ts"],
    "tags.update.replace-resets-archived": [
        "cli/tests/crud.test.ts",
        "mcp/tests/tags.test.ts",
    ],
    "time-off.requests.delete.policy-scoped-only-pending": ["mcp/tests/timeoff-delete.test.ts"],
    "time-off.change-status.union-and-note": ["mcp/tests/sweep-fixes.test.ts"],
    "time-off.submit.period-shape-is-policy-type-dependent": [
        "mcp/tests/time-off-half-day.test.ts",
        "cli/tests/timeoff.test.ts",
    ],
    "deletes.archive-first": ["mcp/tests/sweep-fixes.test.ts"],
    "user-groups.get.returns-void": ["mcp/tests/groups-get.test.ts"],
    "time-off.requests.get.dead-route": ["mcp/tests/time-off-get.test.ts"],
    "single-gets.404-405-read-from-list": [
        "mcp/tests/groups-get.test.ts",
        "mcp/tests/time-off-get.test.ts",
    ],
    "deletes.archive-first.projects-tasks": ["mcp/tests/archive-then-delete.test.ts"],
    "deletes.archive-first.clients-blocked": ["mcp/tests/archive-then-delete.test.ts"],
    "project.update.omitted-field-semantics-unconfirmed": [
        "cli/tests/read-commands-projects-tasks.test.ts",
        "cli/tests/mutation-leaves.test.ts",
        "mcp/tests/server.test.ts",
        "mcp/tests/archive-then-delete.test.ts",
        "mcp/tests/demo-cleanup-replacement.test.ts",
    ],
    "invoices.payments.post-returns-invoice": [
        "wrapper/tests/wire-shape.test.ts",
        "mcp/tests/backlog-tools.test.ts",
    ],
    "expenses.list.start-end-ignored-client-filtered": [
        "wrapper/tests/expense-list.test.ts",
        "cli/tests/read-commands-expenses.test.ts",
        "mcp/tests/expenses.test.ts",
    ],
    "relay-live-audit.schema-fixes-2026-11-15": [
        "wrapper/tests/wire-shape.test.ts",
        "wrapper/tests/error-code-wiring.test.ts",
    ],
    "time-view-mode.query-param.enforced-live-2026-11-28": [
        "cli/tests/reports.test.ts",
        "cli/tests/entries.test.ts",
        "cli/tests/read-commands-users-tags-shared-reports.test.ts",
        "mcp/tests/reports.test.ts",
        "mcp/tests/entries.test.ts",
    ],
};

function portedFindings(): Array<{ slug: string; compensated: boolean }> {
    const text = fs.readFileSync(path.join(repoRoot, "spec/evidence/discrepancies.md"), "utf8");
    const sectionStart = text.indexOf("Live-verified money & wire-shape findings ported");
    expect(sectionStart, "ported wire-shape ledger section must exist").toBeGreaterThan(-1);
    const section = text.slice(sectionStart);
    const findings: Array<{ slug: string; compensated: boolean }> = [];
    const headerRe = /^### `([^`]+)`\s*[—-]\s*(.*)$/gm;
    let match: RegExpExecArray | null;
    while ((match = headerRe.exec(section)) !== null) {
        const rawSlug = match[1];
        const status = match[2] ?? "";
        if (!rawSlug) continue;
        for (const slug of rawSlug.split("+").map((s) => s.replace(/`/g, "").trim())) {
            if (slug) findings.push({ slug, compensated: /COMPENSATED/.test(status) });
        }
    }
    return findings;
}

describe("wire-shape ledger (wrapper helpers)", () => {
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

    it("invoice item unitPrice is the third scale (minor×100), not plain minor", () => {
        expect(invoiceItemUnitPriceToWire(100000)).toBe(10000000);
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

    it("ledger coverage: every COMPENSATED finding maps to a test file that exists", () => {
        const findings = portedFindings();
        expect(findings.length).toBeGreaterThan(0);

        for (const { slug, compensated } of findings) {
            if (!compensated) continue;
            const covers = LEDGER_COVERAGE[slug];
            expect(
                covers,
                `COMPENSATED finding \`${slug}\` has no test coverage in LEDGER_COVERAGE`,
            ).toBeTruthy();
            for (const rel of covers ?? []) {
                expect(
                    fs.existsSync(path.join(repoRoot, rel)),
                    `coverage file ${rel} for \`${slug}\` is missing`,
                ).toBe(true);
            }
        }

        const compensatedSlugs = new Set(findings.filter((f) => f.compensated).map((f) => f.slug));
        for (const slug of Object.keys(LEDGER_COVERAGE)) {
            expect(
                compensatedSlugs.has(slug),
                `LEDGER_COVERAGE has \`${slug}\` but the ledger no longer marks it COMPENSATED`,
            ).toBe(true);
        }
    });
});
