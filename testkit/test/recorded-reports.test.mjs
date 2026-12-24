// Every report of a recorded session, every shared report and every plain list of a person's time entries, sent to the twin again after the same
// writes, gives the whole recorded reply.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compact } from "../../scripts/live/report-measure-probe.mjs";
import { comparable, recordedSession } from "./recorded-session.mjs";

/** The sessions. A row about a record that the workspace had before is left out, and so are the lists of shared reports with those of an earlier session. */
const sessions = ["live-break-reports", "live-submissions", "live-approval-columns", "live-empty-report-filters", "live-report-ranges", "live-attendance-days",
    "live-manager-attendance", "live-attendance-more", "live-resubmitted-expenses", "live-automatic-days", "live-rare-days", "live-automatic-now",
    "live-settings-entries", "live-settings-entry-reports", "live-settings-overtime", "live-settings-overtime-groups", "live-attendance-groups",
    "live-shared-reports", "live-group-shared-report", "live-inactive-field-link", "live-user-field-values", "live-settings-billable-expense",
    "live-time-off-entries", "live-approval-details", "live-pending-changes", "live-group-without-client", "live-attendance-by-billable", "live-small-gaps",
    "live-open-attendance-filters", "live-open-expense-days", "live-open-expense-presets"];
/** The workspace has older entries, and Clockify shows them on page 0 in place of those of this session. */
const without = { "live-settings-entries": /^wrong\.page-zero/,
    // Nothing in the session shows the field of its entries.
    "live-open-attendance-filters": /^detailed\.customFields/,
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

/**
 * The first recording of reports is older than the probe of whole replies. Its probe kept the part of each reply that `compact` takes, and no names, so
 * the order of people is not compared. Nor is the last digit of a sum of fractions, which depends on an order that no recording shows. The people, the
 * rates and the settings are those of the later sessions in the same workspace.
 */
test("reports", async (t) => {
    const recording = (name) => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8")), oldest = recording("reports");
    const callers = Object.fromEntries(oldest.rows.filter((row) => /^seed\.e\d$/.test(row.case)).map((row) => [row.role, row.response.userId]));
    // The report of the team manager has the row of one more person (row 109), and that of the owner has two others (row 71).
    const people = (index) => oldest.rows[index].response.entities.map((row) => row.userId).filter((id) => !Object.values(callers).includes(id)), managed = people(109);
    const managers = people(71).map((userId) => ({ userId, managers: managed.includes(userId) ? [callers.team_manager] : [] }));
    const { context } = recording("live-shared-reports"), { rows, send, twin } = recordedSession("reports", { context: { ...context, callers, managers, timeZones: { ...context.timeZones, project_manager: "Etc/UTC" } } });
    const byId = (list) => list?.toSorted((a, b) => (a._id ?? a.userId) < (b._id ?? b.userId) ? -1 : 1);
    const digits = (key, value) => typeof value === "number" ? Number(value.toPrecision(14)) : value;
    const kept = ({ groupOne, timeentries, entities, ...part }, { summaryFilter, weeklyFilter, detailedFilter } = {}) => JSON.parse(JSON.stringify({ ...comparable(part), entities: byId(entities),
        // This recording has no reportName, and those of 22 December with whole replies have it.
        keys: part.keys?.filter((key) => key !== "reportName"),
        groupOne: (summaryFilter?.groups[0] ?? weeklyFilter?.group) === "USER" ? byId(groupOne) : groupOne, timeentries: detailedFilter?.sortColumn === "USER" ? byId(timeentries) : timeentries }, digits));
    try {
        for (const row of rows) {
            const { body: sent } = row.request;
            // The recording names only a part of this form. The probe sent these fields too (scripts/live/report-measure-probe.mjs).
            if (row.case === "seed.expense") Object.assign(sent, { categoryId: rows.find((other) => other.case === "seed.expense-category").response.id, projectId: oldest.rows[90].request.body.projects.ids[0], userId: callers.owner });
            const { status, body } = await send(row);
            if (/^cleanup/.test(row.case)) continue;
            await t.test(row.case, () => {
                assert.equal(status, row.status, JSON.stringify(body)?.slice(0, 300));
                if (status >= 400) assert.deepEqual([body.code, body.message], [row.response.code, row.response.message]);
                // The workspace had a shared report of its own.
                else if (row.case !== "shared.list" && row.response) assert.deepEqual(kept(compact(row.operationId, body), sent), kept(row.response, sent));
            });
        }
    } finally {
        await twin.close();
    }
});
