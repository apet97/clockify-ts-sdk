import test from "node:test";
import assert from "node:assert/strict";
import { checkTarget, createSession } from "./developer-recording.mjs";
import { checkEvidenceAddition } from "../twin/history.mjs";

test("only routes inside the pinned developer workspace pass", () => {
    const ws = "69bda6b317a0c5babe34b4ff";
    assert.equal(checkTarget(`https://developer.clockify.me/api/v1/workspaces/${ws}/holidays`), "https://developer.clockify.me/api/v1");
    assert.equal(checkTarget(`https://developer.clockify.me/report/v1/workspaces/${ws}/reports/summary`), "https://developer.clockify.me/report/v1");
    for (const url of [`https://developer.clockify.me/api/v1/workspaces/6b1dfdbdb943e372855a918b/holidays`,
        `https://api.clockify.me/api/v1/workspaces/${ws}/holidays`, `https://developer.clockify.me/api/v1/workspaces/${ws}x/tags`]) {
        assert.throws(() => checkTarget(url), /outside_developer_workspace/);
    }
    assert.throws(() => checkTarget(`https://developer.clockify.me/api/v1/workspaces/${ws}`, "6b1dfdbdb943e372855a918b"), /invalid_developer_target/);
});

test("a session sends nothing to a route outside the pinned workspace", async (t) => {
    const fetched = t.mock.method(globalThis, "fetch", async () => Response.json([]));
    const session = createSession({ key: "unused", feature: "developer-walk", quiet: true });
    for (const tail of ["/../6b1dfdbdb943e372855a918b/tags", "/../../user", "x/tags"]) {
        await assert.rejects(session.get(tail), /outside_developer_workspace/, tail);
        await assert.rejects(session.send("POST", tail, {}), /outside_developer_workspace/, tail);
    }
    await assert.rejects(session.report("/../6b1dfdbdb943e372855a918b/reports/summary", {}), /outside_developer_workspace/);
    assert.equal(fetched.mock.callCount(), 0);
    assert.equal(session.cassette().rows.length, 0);
});

test("a developer cassette names its environment and pin", () => {
    const run = createSession({ key: "unused", feature: "developer-holidays", quiet: true }).cassette();
    assert.equal(run.environment, "developer");
    assert.match(run.workspaceIdSha256, /^[0-9a-f]{64}$/);
});

test("added evidence must add rows under a new input", () => {
    const old = { input: "a", total: [10, 10, 5, 5, 0], heldOut: [4, 4, 2, 2, 0], other: [1, 1, 1, 0, 0] };
    const next = { input: "b", addedRows: 6, total: [16, 16, 9, 7, 0], heldOut: [7, 7, 4, 3, 0], other: [1, 1, 1, 0, 0] };
    checkEvidenceAddition(old, next);
    assert.throws(() => checkEvidenceAddition(old, { ...next, input: "a" }), /new input/);
    assert.throws(() => checkEvidenceAddition(old, { ...next, addedRows: 5 }), /only add rows/);
    assert.throws(() => checkEvidenceAddition(old, { ...next, heldOut: [3, 3, 1, 2, 0] }), /removed rows/);
});

test("a role's request carries that role's key and is recorded under that role", async (t) => {
    const ws = "69bda6b317a0c5babe34b4ff";
    const keys = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        const key = init.headers["X-Api-Key"];
        keys.push(key);
        return Response.json(String(url).endsWith(ws)
            ? { id: ws, featureSubscriptionType: "TRIAL", workspaceSettings: { forceProjects: key === "owner-key" } } : []);
    });
    const session = createSession({ key: "owner-key", feature: "developer-roles", quiet: true });
    await session.get("");
    const member = session.as("member", "member-key");
    await member.get("");
    await member.get("/tags");
    const { rows } = session.cassette();
    assert.deepEqual(keys, ["owner-key", "member-key", "member-key"]);
    assert.deepEqual(rows.map(row => row.role), ["owner", "member", "member"]);
    // The owner's workspace read names the settings profile. Another role's read of the workspace does not change it.
    assert.equal(new Set(rows.map(row => row.settings)).size, 1);
    assert.deepEqual(rows.map(row => row.plan), ["TRIAL", "TRIAL", "TRIAL"]);
});

test("an expense goes out as a form, a report goes to the report host, and a payment keeps one ID in its list and its path", async (t) => {
    const ws = "69bda6b317a0c5babe34b4ff", category = "a".repeat(24), invoice = "b".repeat(24), payment = "0ZyXwVuTsRqPoNmLkJiHgFeD";
    const sent = [];
    t.mock.method(globalThis, "fetch", async (url, init) => {
        sent.push({ url: String(url), init });
        return Response.json(String(url).endsWith("/payments") ? [{ id: payment, amount: 5 }] : {});
    });
    const session = createSession({ key: "owner-key", feature: "developer-walk", quiet: true });
    await session.send("POST", "/expenses", { categoryId: category, amount: 250, notes: "zz-sdk-test-notes", changeFields: ["AMOUNT", "NOTES"] });
    await session.send("POST", "/reports/summary", { exportType: "JSON_V1" });
    await session.get("/invoices/" + invoice + "/payments");
    await session.send("DELETE", "/invoices/" + invoice + "/payments/" + payment);
    const [expense, report, , remove] = sent;
    assert.deepEqual([...expense.init.body], [["categoryId", category], ["amount", "250"], ["notes", "zz-sdk-test-notes"],
        ["changeFields", "AMOUNT"], ["changeFields", "NOTES"]]);
    assert.equal(expense.init.headers["Content-Type"], undefined);
    assert.equal(report.url, "https://developer.clockify.me/report/v1/workspaces/" + ws + "/reports/summary");
    assert.ok(remove.url.endsWith("/payments/" + payment));
    const { rows } = session.cassette();
    // The recording shows the form as an object, and the same stand-in ID for the listed and the deleted payment.
    assert.deepEqual(rows[0].request.body, { categoryId: "000000000000000000000002", amount: 250, notes: "zz-sdk-test-notes", changeFields: ["AMOUNT", "NOTES"] });
    assert.ok(rows[3].request.path.endsWith("/payments/" + rows[2].response[0].id));
    assert.ok(!JSON.stringify(rows).includes(payment));
});
