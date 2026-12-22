// Sends the requests of a recorded session to the twin again and expects the recorded answers.
import assert from "node:assert/strict";
import test from "node:test";

import { recordedSession, sameAnswers } from "./recorded-session.mjs";

/** What a report says about invoiced work: its rows with their invoice, or the time of a summary, and the totals of the list. */
const invoicing = body => ({ totals: [body.totals].flat().map(total => total && [total.entriesCount ?? total.expensesCount, total.totalTime ?? total.totalAmount]),
    rows: (body.timeentries ?? body.expenses ?? body.groupOne).map(({ _id, invoicingInfo, duration }) => [_id, invoicingInfo ?? duration]) });

test("reports show marked time, and the time and expenses of an invoice, until the mark or the invoice is gone", async () => {
    const { rows, send, twin } = recordedSession("live-invoiced");
    try {
        for (const [index, row] of rows.entries()) {
            const { status, body } = await send(row), at = index + " " + row.case;
            assert.equal(status, row.status, at + " " + JSON.stringify(body)?.slice(0, 300));
            if (status === 200 && row.request.path.includes("/reports/")) assert.deepEqual(invoicing(body), invoicing(row.response), at);
            // Only a report tells whether an entry is invoiced. A hydrated entry has a person with the setting invoiceReminders.
            if (row.request.path.includes("/time-entries")) assert.doesNotMatch(JSON.stringify(body), /"invoic(?!eReminders")/, at);
        }
    } finally {
        await twin.close();
    }
});

/**
 * What a reply shows of an invoice: its lines, its amounts, its status and whether it holds imported records. In these recordings the later
 * entry of a line comes first. Clockify keeps no such order (money-imports.json rows 72 and 75), but gives it most often.
 */
const invoiceOf = ({ items, amount, subtotal, paid, balance, status, containsImportedTimes, containsImportedExpenses } = {}) => items &&
    { items, amount, subtotal, paid, balance, status, containsImportedTimes, containsImportedExpenses };
const invoiceReply = (body, { request }) => request.path.includes("/invoices/") ? invoiceOf(body ?? undefined) : undefined;

test("an invoice keeps its lines and its amount when its imported entry and expense change and are deleted", () => sameAnswers("live-invoiced-records", invoiceReply));
test("an invoice holds imported expenses until the last one is deleted, and imported time also after that", () => sameAnswers("live-imported-expenses", invoiceReply));
test("no write to an entry changes the invoice that holds it, and an entry that is not invoiced any more is imported again", () =>
    sameAnswers("live-invoice-entry-writes", invoiceReply));
test("one of two entries leaves its invoice, which keeps the line and the other entry, and the next import takes it again", () =>
    sameAnswers("live-invoiced-cases", (body, row) => row.request.path.includes("/reports/") ? invoicing(body) : invoiceReply(body, row), /^(?!pair\.)/));
test("a read counts the lines anew after the delete of one, and a void invoice lets go of its time", () =>
    // Clockify names either missing field of an empty line.
    sameAnswers("live-invoice-parts", invoiceReply, /^line\.empty/));

// The cases "pair" take one of two entries off an invoice, and the report of an entry that is marked twice is part of report-rules.test.mjs.
test("a void invoice lets go of its expenses too, and no import takes time that is marked as invoiced", () =>
    sameAnswers("live-invoiced-cases", invoiceReply, /^(?:pair\.|issued\.|marked\.report-once-more$)/));

/**
 * The date of an expense, the dates of an invoice or of its payments, and the lines of the invoice. The entries of a line have no constant order, and
 * payments of one date stand by an ID that the recorder replaced, so both are compared as sets.
 */
const datesAndLines = (body, { request }) => request.path.includes("/expenses") ? { date: body.date } : !/\/invoices(\/|$)/.test(request.path) ? undefined : Array.isArray(body) ?
    { dates: body.map(({ date }) => date), payments: body.map(({ date, note, amount }) => [date, note, amount].join(" ")).sort() } :
    { issuedDate: body.issuedDate, dueDate: body.dueDate, ...invoiceOf({ ...body, items: body.items?.map((line) => ({ ...line, timeEntryIds: line.timeEntryIds?.toSorted() })) }) };

// The other cases of the two sessions send the same forms to entries, holidays, assignments, projects and reports.
for (const name of ["live-time-forms", "live-more-time-forms"]) {
    test("an expense, an invoice and a payment keep the parts of a second of their dates, and an import leaves them out (" + name + ")", () =>
        sameAnswers(name, datesAndLines, /^(?!expense|invoice|payment|import)/));
}
