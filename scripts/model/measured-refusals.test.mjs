import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { EMPTY_BODY_REFUSALS } from "../../testkit/emulator-write-refusals.mjs";
import { measuredRefusal } from "../../testkit/emulator-measured-refusals.generated.mjs";
import { partition } from "../emulator-agreement-recordings.mjs";
import { MEASURED_FOLDERS, citableCassettes, measuredAnswers, refusalIndex, refusalKey } from "./measured-refusals.mjs";

const root = new URL("../../", import.meta.url);
const catalog = JSON.parse(readFileSync(new URL("spec/surface/operation-parity.json", root), "utf8"));
const path = "/workspaces/{workspaceId}/tags";

test("the index keeps the first row of each refusal and no success or unknown route", () => {
    const row = (status, code, route = path, method = "POST") => ({ method, path: route, status, response: code === undefined ? null : { code } });
    const index = refusalIndex([
        ["a.json", { rows: [row(201), row(400, 501), row(400, 501), row(400, 400)] }],
        ["b.json", { context: {} }],
        ["c.json", { rows: [row(400, 501), row(403), row(404, 404, "/not-a-route")] }],
    ]);
    assert.deepEqual(index, { files: ["a.json", "c.json"],
        rows: { "tags.create 400 400": [0, 3], "tags.create 400 501": [0, 1], "tags.create 403 ": [1, 1] } });
    assert.equal(refusalKey("tags.create", 403, undefined), "tags.create 403 ");
});

test("a rule cites the training runs first, then the interrupted ones, and never a held-out recording", () => {
    const ledger = JSON.parse(readFileSync(new URL("spec/evidence/live-probe-ledger.json", root), "utf8"));
    const parts = new Map(ledger.elevation.runs.map(run => [run.cassette, partition(run)]));
    assert.ok([...parts.values()].includes("heldOut"));
    const cited = citableCassettes(ledger).map(file => parts.get(file));
    assert.deepEqual([...new Set(cited)], ["training", "interrupted"]);
    assert.equal(cited.indexOf("interrupted"), cited.lastIndexOf("training") + 1);
});

/** The operation and status of the recording row that a citation names. */
function cited(source) {
    const [file, reference] = source.split("#");
    assert.ok(MEASURED_FOLDERS.some(folder => file.startsWith(folder)), source);
    return measuredAnswers(JSON.parse(readFileSync(new URL(file, root), "utf8")))[Number(/^\/rows\/(\d+)$/.exec(reference)[1])];
}

test("every generated citation names a row that shows the refusal", () => {
    for (const [action, answer] of Object.entries(EMPTY_BODY_REFUSALS)) {
        const source = measuredRefusal(action, answer.status, answer.code);
        assert.ok(source, action + " has no recorded empty-body refusal row");
        assert.deepEqual(cited(source), { action, status: answer.status, code: answer.code });
    }
    assert.equal(measuredRefusal("tags.create", 200, undefined), undefined);
});

test("the twin's own measured refusals cite a recording row with the same operation and status", async () => {
    const twin = createClockifyEmulator({ rateLimit: false });
    const base = "/workspaces/" + twin.workspaceId;
    const sent = [];
    const send = async (action, method, route, body) => {
        const response = await twin.fetch(base + route, { method, ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
        const logged = twin.requests.at(-1);
        if (response.headers.get("X-Clockify-Emulator") !== "observed" || response.status < 400) return;
        assert.equal(logged.action, action);
        assert.ok(logged.source, `${action} answered ${response.status} as observed without a source`);
        assert.deepEqual({ ...cited(logged.source), code: undefined }, { action, status: response.status, code: undefined });
        sent.push(action);
    };
    // A read of a record that does not exist, and each write that needs no record, with an empty body.
    await send("timeEntries.get", "GET", "/time-entries/" + "a".repeat(24));
    for (const { sdk, method, path: route } of catalog.operations) {
        const action = sdk.replace(/^client\./, "");
        const local = route.replace("/workspaces/{workspaceId}", "");
        if (EMPTY_BODY_REFUSALS[action] && !local.includes("{") && route.startsWith("/workspaces/{workspaceId}")) await send(action, method, local, {});
    }
    assert.ok(sent.includes("timeEntries.get"));
    assert.ok(sent.length > 5, "empty-body refusals were checked: " + sent.join(", "));
});
