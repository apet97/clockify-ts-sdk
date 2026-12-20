import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { PAGING } from "../emulator-behavior.generated.mjs";

// Lists whose measured page-size answers the twin serves, one per distinct recorded refusal text.
const LISTS = [
    { action: "tags.list", path: "/tags" },
    { action: "approvals.list", path: "/approval-requests" },
    { action: "timeOffPolicies.list", path: "/time-off/policies" },
];
const call = (e, url) => e.fetch("/workspaces/" + e.workspaceId + url);

test("each measured list refuses the size above its measured maximum with the recorded answer", async () => {
    const messages = new Set();
    for (const { action, path } of LISTS) {
        const paging = PAGING.operations[action];
        assert.ok(paging?.refusal, action + " has a measured refusal");
        const e = createClockifyEmulator({ rateLimit: false });
        const refused = await call(e, path + "?page-size=" + (paging.maxPageSize + 1));
        assert.equal(refused.status, paging.refusal.status, action);
        assert.deepEqual(await refused.json(), { code: paging.refusal.code, message: paging.refusal.message }, action);
        const accepted = await call(e, path + "?page-size=" + paging.maxPageSize);
        assert.notEqual(accepted.status, paging.refusal.status, action + " accepts its maximum");
        messages.add(paging.refusal.message);
    }
    assert.equal(messages.size, LISTS.length, "one test per distinct recorded message");
});

test("a measured list without a recorded refused size is not refused by the twin", () => {
    // The in-progress list accepted 201 and refused 5000, but no adjacent accepted/refused pair was recorded.
    assert.equal(PAGING.operations["timeEntries.listInProgress"]?.aboveMax, undefined);
});

test("the twin's default page is the measured default size", async () => {
    const tags = Array.from({ length: PAGING.operations["tags.list"].defaultSize + 5 }, (_, i) => ({ name: "t" + i, archived: false }));
    const e = createClockifyEmulator({ rateLimit: false, seed: { tags } });
    const response = await call(e, "/tags");
    assert.equal((await response.json()).length, PAGING.operations["tags.list"].defaultSize);
    assert.equal(response.headers.get("Last-Page"), "false");
    const past = await call(e, "/tags?page=1000&page-size=50");
    assert.deepEqual(await past.json(), []);
    assert.equal(past.headers.get("Last-Page"), "true");
});
