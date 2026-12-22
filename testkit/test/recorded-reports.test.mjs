// Every report of a recorded session, every shared report and every plain list of a person's time entries, sent to the twin again after the same
// writes, gives the whole recorded reply.
import assert from "node:assert/strict";
import test from "node:test";

import { comparable, recordedSession } from "./recorded-session.mjs";

/** The sessions. A row about a record that the workspace had before is left out, and so are the lists of shared reports with those of an earlier session. */
const sessions = ["live-break-reports", "live-submissions", "live-approval-columns", "live-empty-report-filters", "live-report-ranges", "live-attendance-days",
    "live-manager-attendance", "live-attendance-more", "live-resubmitted-expenses", "live-automatic-days", "live-rare-days", "live-automatic-now",
    "live-settings-entries", "live-settings-entry-reports", "live-settings-overtime", "live-settings-overtime-groups", "live-attendance-groups",
    "live-shared-reports", "live-group-shared-report", "live-inactive-field-link", "live-user-field-values", "live-settings-billable-expense",
    "live-time-off-entries", "live-approval-details", "live-pending-changes", "live-group-without-client", "live-attendance-by-billable", "live-small-gaps"];
/** The workspace has older entries, and Clockify shows them on page 0 in place of those of this session. */
const without = { "live-settings-entries": /^wrong\.page-zero/,
    // Only the link of this session is a report. Its other rows are about tasks, names and categories.
    "live-small-gaps": /^(?!(project|entry\.\w|link|exportType\.\w+) as )/ };

/** Expenses of one date come with the newest ID first. These sessions created some within one second, and the order of two such IDs is random. */
const sameSecond = ["live-settings-entries", "live-settings-billable-expense"];
const ordered = (name, body) => sameSecond.includes(name) && body.expenses ? { ...body, expenses: body.expenses.toSorted((a, b) => a._id < b._id ? -1 : 1) } : body;

for (const name of sessions) {
    test(name, async (t) => {
        const { rows, send, twin } = recordedSession(name);
        try {
            for (const row of rows) {
                const { status, body } = await send(row), list = row.method === "GET" && /\/time-entries$/.test(row.request.path) && !row.request.query?.hydrated;
                const title = row.case + " as " + row.role;
                if (without[name]?.test(title) || row.existing) continue;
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
