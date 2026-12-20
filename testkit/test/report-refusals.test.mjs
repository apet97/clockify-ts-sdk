import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

// Every refusal the twin answers for a report is one row of the measured recording.
const recording = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reports.json", import.meta.url), "utf8"));
const row = (name) => recording.rows.find((r) => r.case === name);

const verbs = { generateSummaryReport: "summary", generateDetailedReport: "detailed", generateWeeklyReport: "weekly",
    generateAttendanceReport: "attendance" };

async function replay(name) {
    const recorded = row(name);
    const local = createClockifyEmulator({ role: recorded.role, rateLimit: false });
    const response = await local.fetch(`/workspaces/${local.workspaceId}/reports/${verbs[recorded.operationId]}`, {
        method: "POST", body: JSON.stringify(recorded.request.body),
    });
    return { recorded, response, body: await response.json() };
}

for (const name of ["detailed.page-size-1001", "detailed.page-size-5000", "detailed.no-detailed-filter", "summary.bound-offset",
    "weekly.project-earned", "attendance.page-size-202", "attendance.page-size-1001", "summary.role-member", "summary.role-team_manager",
    "summary.role-project_manager", "detailed.role-member", "detailed.role.member.page-size-1001", "detailed.role.admin.no-detailed-filter",
    "attendance.role.team_manager.page-size-202", "weekly.role.project_manager.project-earned", "summary.role.admin.bound-offset"]) {
    test(`the twin refuses ${name} as recorded`, async () => {
        const { recorded, response, body } = await replay(name);
        assert.equal(response.status, recorded.status);
        assert.equal(response.headers.get("X-Clockify-Emulator"), "observed");
        assert.deepEqual(body, recorded.response);
    });
}

test("a page size at the measured limit and an administrator's amounts are not refused", async () => {
    for (const name of ["detailed.page-size-1000", "attendance.page-size-201", "summary.role-admin"]) {
        const { response } = await replay(name);
        assert.notEqual(response.status, 400, name);
        assert.notEqual(response.status, 403, name);
    }
});
