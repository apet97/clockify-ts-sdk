// Every report of a recorded session, every shared report and every plain list of a person's time entries, sent to the twin again after the same
// writes, gives the whole recorded reply.
import assert from "node:assert/strict";
import test from "node:test";

import { comparable, recordedSession } from "./recorded-session.mjs";

/**
 * The sessions, each with the cases that a twin cannot repeat or that another test covers. The twin does not submit the week of a person outside
 * UTC yet (owners-rejected). Of the last three sessions only the reports and the entries of days off count here. A row about a record that the workspace had before is left out too, and so
 * are the lists of shared reports with those of an earlier session.
 */
const sessions = { "live-break-reports": undefined, "live-submissions": undefined, "live-approval-columns": /^owners-rejected/,
    "live-empty-report-filters": undefined, "live-report-ranges": undefined, "live-attendance-days": /^managers/, "live-manager-attendance": /^managers/,
    "live-attendance-more": /^(managers|saturday)/, "live-resubmitted-expenses": /^managers/, "live-automatic-days": /^managers/, "live-rare-days": /^managers/, "live-automatic-now": /^managers/,
    // Without a filter, the attendance of administrators has more people than the session names.
    "live-settings-entries": /^(?!report\.)|^report\.attendance\.no-filter as (admin|owner)$/,
    "live-settings-entry-reports": /^(?!report\.)/,
    // The recorder masked the names of the weeks in the other reports.
    "live-settings-overtime": /^(?!report\.attendance\.part-of-a-week)/,
    "live-shared-reports": /^managers|^list\.(read|page|filter-shared).* as (admin|member)$/, "live-group-shared-report": /^managers/,
    "live-time-off-entries": /^(?!first\.report|holiday\.(past|yesterday|today|future)|(fourth|fifth|future)\.entries)/, "live-approval-details": /^(?!report\.)/, "live-pending-changes": /^(?!pending\.report)/ };

/**
 * Expenses of one date come with the newest ID first. The two of live-settings-entries (rows 17 and 18) were created within one second, and the order of
 * two such IDs is random.
 */
const ordered = (name, body) => name === "live-settings-entries" && body.expenses ? { ...body, expenses: body.expenses.toSorted((a, b) => a._id < b._id ? -1 : 1) } : body;

for (const [name, left] of Object.entries(sessions)) {
    test(name, async (t) => {
        const { rows, send, twin } = recordedSession(name);
        try {
            for (const row of rows) {
                const { status, body } = await send(row), list = row.method === "GET" && /\/time-entries$/.test(row.request.path) && !row.request.query?.hydrated;
                const title = row.case + " as " + row.role;
                if (left?.test(title) || row.existing) continue;
                await t.test(title, () => {
                    assert.equal(status, row.status, JSON.stringify(body)?.slice(0, 300));
                    if (status === 200 && (list || /\/reports\/|\/shared-reports/.test(row.request.path))) assert.deepEqual(comparable(ordered(name, body), row.response), comparable(ordered(name, row.response), row.response));
                });
            }
        } finally {
            await twin.close();
        }
    });
}
