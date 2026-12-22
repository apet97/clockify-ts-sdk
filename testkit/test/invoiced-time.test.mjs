// Sends the requests of a recorded session to the twin again and expects the recorded answers.
import assert from "node:assert/strict";
import test from "node:test";

import { recordedSession } from "./recorded-session.mjs";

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
            // Only a report tells whether an entry is invoiced.
            if (row.request.path.includes("/time-entries")) assert.doesNotMatch(JSON.stringify(body), /"invoic/, at);
        }
    } finally {
        await twin.close();
    }
});
