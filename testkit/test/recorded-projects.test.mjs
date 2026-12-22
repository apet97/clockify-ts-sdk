// The twin against sessions with projects that scripts/live/whole-reply-probe.mjs recorded with one API key for each role.
import assert from "node:assert/strict";
import { test } from "node:test";

import { comparable, differences, same } from "./recorded-session.mjs";

// The order of the members that one request adds is none of its own: live-people-filters row 3 and live-change-order row 57 differ.
const sorted = (value) => JSON.parse(JSON.stringify(value), (key, item) =>
    key === "memberships" && Array.isArray(item) ? item.toSorted((a, b) => a.userId < b.userId ? -1 : 1) : item);
/** Whether a refusal has the recorded code and text, and a success every recorded field and value. */
function right(row, reply) {
    if (!same(row, reply) || row.status >= 400) return same(row, reply);
    const [expected, actual] = [row.response, reply.body].map(sorted);
    assert.deepEqual(comparable(actual, expected), comparable(expected, expected), row.role + " " + row.case);
    return true;
}

test("an estimate write stores the active estimate, and the other one keeps its values and, beside an active one, its reset", async () => {
    for (const session of ["live-project-writes", "live-project-details"]) {
        assert.deepEqual(await differences(session, (row) => /^estimate\./.test(row.case), right), [], session);
    }
});
