// Every report of a recorded session, sent to the twin again after the same writes, gives the whole recorded reply.
import assert from "node:assert/strict";
import test from "node:test";

import { comparable, recordedSession } from "./recorded-session.mjs";

/**
 * The sessions, each with the cases that a twin cannot repeat or that another test covers. The twin does not submit the week of a person outside
 * UTC yet (owners-rejected), and it writes no entry for a holiday (today.entries). Of the last three sessions only the reports count here. A row
 * about a record that the workspace had before is left out too.
 */
const sessions = { "live-break-reports": undefined, "live-submissions": undefined, "live-approval-columns": /^owners-rejected/,
    "live-empty-report-filters": undefined, "live-report-ranges": undefined, "live-attendance-days": /^(managers|today\.entries)/, "live-manager-attendance": /^managers/,
    "live-attendance-more": /^(managers|today\.entries|saturday)/, "live-resubmitted-expenses": /^managers/,
    "live-time-off-entries": /^(?!first\.report)/, "live-approval-details": /^(?!report\.)/, "live-pending-changes": /^(?!pending\.report)/ };

for (const [name, left] of Object.entries(sessions)) {
    test(name, async (t) => {
        const { rows, send, twin } = recordedSession(name);
        try {
            for (const row of rows) {
                const { status, body } = await send(row), report = /\/reports\//.test(row.request.path);
                if (left?.test(row.case) || row.existing) continue;
                await t.test(row.case + " as " + row.role, () => {
                    assert.equal(status, row.status, JSON.stringify(body)?.slice(0, 300));
                    if (report && status === 200) assert.deepEqual(comparable(body, row.response), comparable(row.response, row.response));
                });
            }
        } finally {
            await twin.close();
        }
    });
}
