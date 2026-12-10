import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PROBE_CASES, ProbeStop } from "./role-access-probe.mjs";
import { compareStates, createRound, factsOf, ROUND_CASES, scrubber, settingsSendable, stateHash } from "./write-semantics-round.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const ID = "5f0c1a2b3c4d5e6f7a8b9c0d";

test("every round case has its own name, apart from the probe's, and calls a route of the corrected spec", () => {
    const operations = JSON.parse(fs.readFileSync(path.join(root, "spec/surface/openapi-operations.json"), "utf8")).operations;
    const known = new Set(operations.map((operation) => operation.method + " " + operation.path));
    const ids = ROUND_CASES.map((roundCase) => roundCase.id);
    assert.equal(new Set(ids).size, ids.length);
    const probeIds = new Set(PROBE_CASES.map((probeCase) => probeCase.id));
    for (const roundCase of ROUND_CASES) {
        assert.equal(probeIds.has(roundCase.id), false, roundCase.id);
        assert.equal(known.has(roundCase.method + " " + roundCase.route), true, roundCase.id);
    }
});

test("a message keeps no id, e-mail address or known name, and facts keep no free text", () => {
    const names = ["Jane Roe"];
    const scrub = scrubber(names);
    names.push("Acme Client");
    assert.equal(scrub("Entry " + ID + " of Jane Roe (jane@example.com) for Acme Client is locked"), "Entry {id} of {name} ({email}) for {name} is locked");
    assert.deepEqual(factsOf({ amount: 1852, status: "SENT", name: "Acme Client", id: ID, rate: { amount: 100, currency: "USD" }, flags: ["TAX"] }), { amount: 1852, status: "SENT", rate: { amount: 100 }, flags: ["TAX"] });
});

test("invoice settings go back only when the read holds the keys of the request alone", () => {
    assert.equal(settingsSendable({ labels: { amount: "Amount" }, defaults: { notes: "", subject: "" }, exportFields: { rtl: false } }).sendable, true);
    assert.deepEqual(settingsSendable({ labels: {}, id: ID, defaults: { notes: "", companyName: "x" } }), { sendable: false, extra: ["id", "defaults.companyName"] });
});

test("a status outside the allowed ones stops the measuring, and the cleanup undoes what was made above the mark", async () => {
    const answers = [{ status: 201, body: { id: ID } }, { status: 200, body: { code: 0, message: "edited" } }];
    const sent = [];
    const call = async (method, route, options) => (sent.push([method, route.replace(ID, "{id}"), options.as, options.label]), answers.shift() ?? { status: 204, body: null });
    const round = createRound({ call, plan: "TRIAL" });
    round.undo.push({ name: "fixture", run: async () => ({ ok: true }) });
    const mark = round.undo.length;
    const created = await round.measure("make", { as: "member", method: "POST", route: "/workspaces/{workspaceId}/time-entries", allow: [201], guess: { status: 201 } });
    round.undo.push({ name: "entry", run: async () => ({ ok: (await call("DELETE", "/workspaces/{workspaceId}/time-entries/" + created.body.id, { as: "owner", label: "cleanup" })).status === 204 }) });
    await assert.rejects(
        round.measure("edit", { as: "member", method: "PUT", route: "/workspaces/{workspaceId}/time-entries/" + ID, allow: [400, 403], guess: { status: 400 }, caseId: "entry.update_in_approved_week" }),
        (error) => error instanceof ProbeStop && error.reason === "contradiction",
    );
    assert.deepEqual(await round.cleanup(mark), [{ name: "entry", ok: true }]);
    assert.deepEqual(round.undo.map((entry) => entry.name), ["fixture"]);
    assert.deepEqual(round.steps.map((step) => [step.step, step.role, step.route, step.status, step.verdict]), [
        ["make", "member", "/workspaces/{workspaceId}/time-entries", 201, "as_guessed"],
        ["edit", "member", "/workspaces/{workspaceId}/time-entries/{id}", 200, "contradiction"],
    ]);
    assert.deepEqual(round.recorders.get("member").rows.map((row) => [row.case, row.status]), [["entry.update_in_approved_week", 200]]);
    assert.equal(sent.at(-1)[0], "DELETE");
});

test("a stop inside the cleanup keeps the action for the next pass", async () => {
    const round = createRound({ call: async () => ({ status: 200, body: {} }), plan: "TRIAL" });
    let tries = 0;
    round.undo.push({ name: "invoices", run: async () => {
        tries += 1;
        if (tries === 1) throw new ProbeStop("rate_limited");
        return { ok: true };
    } });
    await assert.rejects(round.cleanup(), (error) => error.reason === "rate_limited");
    assert.equal(round.undo.length, 1);
    assert.deepEqual(await round.cleanup(), [{ name: "invoices", ok: true }]);
    assert.equal(round.undo.length, 0);
});

test("the end state compares sets as sets: Clockify returns the working days in a different order on each read", () => {
    const state = (days, extra = {}) => ({ workspace: { workspaceSettings: { workingDays: days, approvalSettings: { approvalRoles: ["TEAM_MANAGER", "ADMIN"] }, ...extra } }, hourlyRate: { amount: 0 } });
    const settingsHash = (value) => stateHash({ workspaceSettings: value.workspace.workspaceSettings, hourlyRate: value.hourlyRate });
    const before = state(["MONDAY", "TUESDAY", "WEDNESDAY"]);
    const reordered = state(["WEDNESDAY", "MONDAY", "TUESDAY"]);
    const changed = state(["MONDAY", "TUESDAY"]);
    const states = [before, reordered, changed].map((value) => ({ ...value, settingsHash: settingsHash(value) }));
    assert.equal(compareStates(states[0], states[1]).checks.settings, true);
    assert.deepEqual(compareStates(states[0], states[1]).settingsKeysChanged, []);
    assert.equal(compareStates(states[0], states[2]).checks.settings, false);
    assert.deepEqual(compareStates(states[0], states[2]).settingsKeysChanged, ["workingDays"]);
});
