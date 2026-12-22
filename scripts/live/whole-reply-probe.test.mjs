import assert from "node:assert/strict";
import test from "node:test";

import { DEVELOPER_WORKSPACE } from "./developer-recording.mjs";
import { clockOf } from "./whole-reply-leave.mjs";
import { addressOf, bucketOf, checkChange, clean, formOf, ownFields, ownRecords, PREFIX, recordingText, routeOf } from "./whole-reply-probe.mjs";

const ws = "/workspaces/" + DEVELOPER_WORKSPACE, id = "0123456789abcdef01234567", other = "76543210fedcba9876543210";
const isOwn = (item) => JSON.stringify(item).includes(PREFIX) || JSON.stringify(item).includes(id);

test("a request finds its operation, and a literal segment comes before a parameter", () => {
    assert.equal(routeOf("GET", ws + "/holidays/in-period").path, "/workspaces/{workspaceId}/holidays/in-period");
    assert.equal(routeOf("GET", ws + "/time-entries/status/in-progress").path, "/workspaces/{workspaceId}/time-entries/status/in-progress");
    assert.equal(routeOf("GET", ws + "/nothing/here"), undefined);
});

test("a request goes to the developer workspace only", () => {
    assert.equal(addressOf("GET", ws + "/tags", { page: 2 }), "https://developer.clockify.me/api/v1" + ws + "/tags?page=2");
    assert.equal(addressOf("POST", ws + "/reports/detailed"), "https://developer.clockify.me/report/v1" + ws + "/reports/detailed");
    assert.equal(addressOf("GET", "/user"), "https://developer.clockify.me/api/v1/user");
    for (const path of ["/workspaces/" + other + "/tags", "/workspaces", ws + "/../" + other + "/tags"]) assert.throws(() => addressOf("POST", path));
});

test("no approval request is approved, or left as a withdrawn approval", () => {
    const send = (state, request = id) => checkChange(routeOf("PATCH", ws + "/approval-requests/" + request), ws + "/approval-requests/" + request, { state });
    for (const state of ["APPROVED", "WITHDRAWN_APPROVAL"]) assert.throws(() => send(state, other), /for good/);
    for (const state of ["REJECTED", "WITHDRAWN_SUBMISSION"]) send(state, other);
    send("APPROVED"); // the ID that never existed
});

test("a list keeps only the records of the run, and an entry only its own custom fields", () => {
    const mine = { id: other, name: PREFIX + "tag" }, foreign = { id: "a".repeat(24), name: "real" };
    assert.deepEqual(ownRecords([foreign, mine], isOwn), { kept: [mine], dropped: 1 });
    assert.deepEqual(ownRecords({ total: 2, items: [foreign, mine] }, isOwn), { kept: { total: 2, items: [mine] }, dropped: 1 });
    assert.deepEqual(ownRecords(foreign, isOwn), { kept: foreign, dropped: 0 });
    const field = { customFieldId: "b".repeat(24), value: "real" };
    assert.deepEqual(ownFields({ id: other, customFieldValues: [field, { customFieldId: id }] }, isOwn), { kept: { id: other, customFieldValues: [{ customFieldId: id }] }, foreignFields: 1 });
});

test("text that nobody sent is replaced", () => {
    const reply = { name: "Real name", description: "sent text", status: "ACTIVE", start: "2026-12-22T08:00:00Z", message: "Access Denied", authToken: "zz-x", _id: { timestamp: 1_700_000_000, date: 1_700_000_000_000 } };
    assert.deepEqual(clean(reply, new Set(["sent text"])), { name: "redacted", description: "sent text", status: "ACTIVE", start: "2026-12-22T08:00:00Z", message: "Access Denied", authToken: "redacted", _id: { timestamp: 1, date: 1000 } });
});

test("words of Clockify itself stay readable", () => {
    const reply = { sortingField: "1-name", approvalSubmissionDate: "22/12/2026", approvalSubmissionTime: "05:32:26", items: [{ itemType: "Service" }, { itemType: "Our own type" }] };
    assert.deepEqual(clean(reply, new Set()), { ...reply, items: [{ itemType: "Service" }, { itemType: "redacted" }] });
    assert.equal(clean({ sortingField: "1-Real Person" }, new Set()).sortingField, "redacted");
    // An opened shared report spells the zone in small letters. The context of each recording names the zones of the four people.
    assert.deepEqual(clean({ filters: { timezone: "Etc/UTC" } }, new Set()), { filters: { timezone: "Etc/UTC" } });
});

test("a recording holds one row on a line and refuses a secret", () => {
    const text = recordingText({ description: "zz" }, [{ case: "one" }, { case: "two" }], ["secret-key"]);
    assert.deepEqual(JSON.parse(text).rows.map((row) => row.case), ["one", "two"]);
    assert.equal(text.split("\n").filter((line) => line.startsWith("  {")).length, 2);
    assert.throws(() => recordingText({ description: "zz" }, [{ case: "secret-key" }], ["secret-key"]));
});

test("an expense goes out as a form, and its receipt as a file with its name and type", async () => {
    const form = formOf({ amount: 10, billable: false, taskId: undefined, file: { name: "zz.png", type: "image/png", base64: "iVBORw==" } });
    assert.deepEqual([form.get("amount"), form.get("billable")], ["10", "false"]);
    // The recording leaves an undefined field out, so the request must not send the word.
    assert.deepEqual([...form.keys()], ["amount", "billable", "file"]);
    const file = form.get("file");
    assert.deepEqual([file.name, file.type, [...new Uint8Array(await file.arrayBuffer())]], ["zz.png", "image/png", [0x89, 0x50, 0x4e, 0x47]]);
});

test("the columns of an approval keep their form and the hours after the decision, not their times", () => {
    const at = "2026-10-12T22:30:15Z", hours = (approvalDate, approvalTime) => clockOf({ approvalDate, approvalTime }, at).hoursAfterTheDecision;
    assert.deepEqual([hours("13/10/2026", "00:30:15"), hours("10/12/2026", "10:30:15 PM"), hours("10/13/2026", "12:30:15 AM"), hours(null, null)], [2, 0, 2, null]);
    const { approvalDate, approvalTime } = clockOf({ approvalDate: "13/10/2026", approvalTime: "12:30:15 AM" }, at);
    assert.deepEqual([approvalDate, approvalTime], ["00/00/0000", "00:00:00 AM"]);
});

test("a bucket is the one of a Java HashSet with 16 places", () => {
    // In Java "hello".hashCode() is 99162322, and a HashSet mixes in the upper half: (h ^ h >>> 16) & 15.
    assert.equal(bucketOf("hello"), (99162322 ^ 99162322 >>> 16) & 15);
    assert.equal(bucketOf("a"), 97 & 15);
});
