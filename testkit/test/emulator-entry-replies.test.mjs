import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { entryReply, zonedWallClock } from "../entry-shapes.mjs";

// Shapes recorded in the developer workspace on 2026-12-19
// (spec/evidence/drift/time-entry-approval-fields-2026-12-19.json).
const request = (e, url, method = "GET", body) => e.fetch("/workspaces/" + e.workspaceId + url, {
    method, ...(body && { body: JSON.stringify(body) }),
});
async function sample(e, path, method, body) {
    const response = await request(e, path, method, body);
    assert.ok(response.ok, await response.clone().text());
    return response.json();
}
const approval = body => [body.approvalStatus, body.detailedApprovalStatus, body.currentApprovalLevel];

test("time entry replies carry the approval fields and zoned wall-clock times", async () => {
    const e = createClockifyEmulator({ rateLimit: false, timeZone: "Europe/Belgrade" });
    const times = { start: "2026-12-19T12:19:00Z", end: "2026-12-19T12:49:00Z" };
    const created = await sample(e, "/time-entries", "POST", { description: "replies", ...times });
    assert.deepEqual(approval(created), [null, null, null]);
    assert.equal(created.timeInterval.timeZone, "Europe/Belgrade");
    assert.equal(created.timeInterval.zonedStart, "2026-12-19T13:19:00");
    assert.equal(created.timeInterval.zonedEnd, "2026-12-19T13:49:00");
    const read = await sample(e, "/time-entries/" + created.id);
    assert.deepEqual(approval(read), [null, null, null]);
    assert.equal(read.timeInterval.zonedStart, "2026-12-19T13:19:00");
    const [listed] = await sample(e, "/user/" + created.userId + "/time-entries");
    assert.deepEqual(approval(listed), [null, null, null]);
    const updated = await sample(e, "/time-entries/" + created.id, "PUT", { description: "replies 2", ...times });
    assert.deepEqual(approval(updated), ["UNSUBMITTED", "UNSUBMITTED", null]);
    // The update reply does not change what a later read reports, and state keeps no reply-only field.
    assert.deepEqual(approval(await sample(e, "/time-entries/" + created.id)), [null, null, null]);
    const stored = e.state.entries.find(row => row.id === created.id);
    assert.equal("approvalStatus" in stored || "zonedStart" in stored.timeInterval, false);
});

test("a stored approval status is kept and a zone-less or invalid interval gets no zoned times", () => {
    assert.equal(zonedWallClock("not a time", "UTC"), null);
    const reply = entryReply({ id: "e", approvalStatus: "APPROVED", currentApprovalLevel: 2,
        timeInterval: { start: "2026-12-19T12:19:00Z", end: null, duration: null } });
    assert.deepEqual(approval(reply), ["APPROVED", null, 2]);
    assert.equal("zonedStart" in reply.timeInterval, false);
    const running = entryReply({ timeInterval: { start: "2026-12-19T12:19:00Z", end: null, timeZone: "UTC" } });
    assert.deepEqual([running.timeInterval.zonedStart, running.timeInterval.zonedEnd], ["2026-12-19T12:19:00", null]);
});
