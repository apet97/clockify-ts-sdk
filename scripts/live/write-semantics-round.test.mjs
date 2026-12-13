import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { PROBE_CASES, ProbeStop } from "./role-access-probe.mjs";
import * as wsr from "./write-semantics-round.mjs";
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
    const listed = { amount: "number", status: ["SENT"], name: ["SENT"], id: ["SENT"], rate: { amount: "number" }, flags: ["TAX"] };
    assert.deepEqual(factsOf({ amount: 1852, status: "SENT", name: "Acme Client", id: ID, rate: { amount: 100, currency: "USD" }, flags: ["TAX"], other: "ACME" }, listed), { amount: 1852, status: "SENT", rate: { amount: 100 }, flags: ["TAX"] });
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

// What the round sends and keeps, past the measuring: the pin, the limits, the facts, the invoices, the approval
// history and the cleanup. New helpers are read through the module so that a missing one fails its own test.
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const OTHER = "6a0c1a2b3c4d5e6f7a8b9c0d";
const quiet = async () => {};

// Runs a live script in a child whose fetch only counts: nothing leaves the machine whatever the script does.
const countingFetch =
    "data:text/javascript," +
    encodeURIComponent('import fs from "node:fs"; globalThis.fetch = async () => { fs.appendFileSync(process.env.FETCH_LOG, "x"); throw new Error("blocked by the test"); };');
function runOffline(script, args, workspaceId) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-guard-"));
    const log = path.join(dir, "fetch.log");
    const state = path.join(dir, "state.json");
    fs.writeFileSync(state, JSON.stringify({ openProject: ID, users: {} }));
    const env = {
        FETCH_LOG: log,
        CLOCKIFY_ROLES_WORKSPACE_ID: workspaceId,
        CLOCKIFY_ROLE_PROBE_ACK: "1",
        CLOCKIFY_OWNER_API_KEY: "fixture-owner",
        CLOCKIFY_MEMBER_API_KEY: "fixture-member",
        CLOCKIFY_MANAGER_API_KEY: "fixture-manager",
        CLOCKIFY_TEAM_MANAGER_API_KEY: "fixture-team-manager",
    };
    try {
        const child = spawnSync(process.execPath, ["--import", countingFetch, path.join(root, script), ...args({ dir, state })], { env, encoding: "utf8", timeout: 60000 });
        return { status: child.status, stderr: child.stderr, requests: fs.existsSync(log) ? fs.readFileSync(log, "utf8").length : 0 };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test("the role and sandbox pins agree and the historical role matrix keeps its own workspace", () => {
    const pin = JSON.parse(read("spec/evidence/role-test-workspace-fingerprint.json"));
    const sandbox = JSON.parse(read("spec/evidence/live-sandbox-fingerprint.json"));
    assert.deepEqual(Object.keys(pin).sort(), Object.keys(sandbox).sort());
    assert.equal(pin.algorithm, "sha256");
    assert.match(pin.workspaceIdSha256, /^[0-9a-f]{64}$/);
    assert.equal(pin.workspaceIdSha256, sandbox.workspaceIdSha256);
    // The workspace-only elevation probes share the new sandbox. The older role probes
    // measured a different workspace, so attributing their results to this pin would be wrong.
    const historical = JSON.parse(read("spec/evidence/role-access-matrix.json")).workspace;
    assert.match(historical, /^sha256:[0-9a-f]{64}$/);
    assert.notEqual(historical, "sha256:" + pin.workspaceIdSha256);
});

test("a workspace other than the pinned one, or a limit out of range, stops both scripts before their first request", () => {
    const round = (extra = []) => ({ dir, state }) => ["--state", state, "--out", dir, "--ledger", path.join(dir, "ledger.jsonl"), ...extra];
    for (const [script, args, workspaceId, reason] of [
        ["scripts/live/write-semantics-round.mjs", round(), "0".repeat(24), "not_the_pinned_role_test_workspace"],
        ["scripts/live/write-semantics-round.mjs", round(), OTHER, "not_the_pinned_role_test_workspace"],
        ["scripts/live/role-access-probe.mjs", ({ state }) => ["run", "--state", state, "--role", "owner"], OTHER, "not_the_pinned_role_test_workspace"],
        ["scripts/live/write-semantics-round.mjs", round(["--budget", "151"]), OTHER, "invalid_limits"],
        ["scripts/live/write-semantics-round.mjs", round(["--budget", "typo"]), OTHER, "invalid_limits"],
        ["scripts/live/write-semantics-round.mjs", round(["--reserve", "29"]), OTHER, "invalid_limits"],
    ]) {
        const result = runOffline(script, args, workspaceId);
        assert.equal(result.requests, 0, script + " " + reason + ": " + result.stderr);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, new RegExp(reason));
    }
});

test("the round keeps its ceiling of 150 requests and its reserve of 30 under any override, and refuses a value that is not a whole number", () => {
    const options = (args) => wsr.roundOptions(args);
    assert.deepEqual(options([]), { budget: 150, reserve: 30, minIntervalMs: 1200, allowApprovalHistory: false });
    assert.deepEqual(options(["--budget", "100", "--reserve", "40", "--interval", "2000"]), { budget: 100, reserve: 40, minIntervalMs: 2000, allowApprovalHistory: false });
    for (const args of [
        ["--budget", "151"],
        ["--budget", "typo"],
        ["--budget", "1e2"],
        ["--budget", "100.5"],
        ["--budget"],
        ["--budget", "--reserve", "30"],
        ["--reserve", "29"],
        ["--reserve", "-5"],
        ["--reserve", "150"],
        ["--budget", "40", "--reserve", "40"],
        ["--interval", "1199"],
        ["--interval", "NaN"],
        ["--interval", ""],
    ]) {
        assert.throws(() => options(args), (error) => error instanceof ProbeStop && error.reason === "invalid_limits", args.join(" "));
    }
});

test("the facts of a response keep the listed fields only, and of a word field only the listed words", () => {
    const body = {
        clientName: "ACME",
        clientAddress: "BELGRADE",
        note: "PRIVATE",
        subject: "ZZ",
        number: "1001",
        id: "1".repeat(24),
        companyId: null,
        currency: "GBP",
        status: "SENT",
        taxType: "ACME",
        amount: 1852,
        paid: null,
        containsImportedTimes: false,
        visibleZeroFields: ["TAX", "ACME"],
        items: [{ order: 1, quantity: 150, unitPrice: 123456, amount: 185184, applyTaxes: "TAX1", description: "PRIVATE ITEM", itemType: "SERVICE", id: "2".repeat(24) }],
    };
    assert.deepEqual(wsr.invoiceFacts(body), {
        status: "SENT",
        amount: 1852,
        paid: null,
        containsImportedTimes: false,
        items: [{ order: 1, quantity: 150, unitPrice: 123456, amount: 185184, applyTaxes: "TAX1" }],
    });
    assert.deepEqual(wsr.invoiceFacts({ code: 501, message: "PRIVATE", status: "ACME" }), { code: 501, items: [] });
    assert.deepEqual(factsOf({ clientName: "ACME", clientAddress: "BELGRADE", note: "PRIVATE", id: "1".repeat(24), amount: "12" }, { amount: "number", id: ["SENT"] }), {});
    assert.throws(() => factsOf({ status: "SENT" }), /fields/);
    assert.throws(() => factsOf({ status: "SENT" }, ["status"]), /fields/);
});

// A fake invoice list for the owner: someone else may add an invoice while the round runs, and the round stops at the
// step named stopAt (a 409 is outside every allowed set). With deleteAnswers, a DELETE gets that status and removes
// nothing, as for an invoice Clockify still lists after its delete.
function invoiceWorld({ stopAt, others = [], replaceOriginal = false, deleteAnswers }) {
    const original = "a".repeat(24);
    const invoices = [original, ...others];
    const deleted = [];
    let made = 0;
    const make = () => {
        const id = "c" + String(++made).padStart(23, "0");
        invoices.push(id);
        return id;
    };
    const call = async (method, route, options) => {
        const last = route.split("/").at(-1);
        if (route.endsWith("/" + stopAt) && method !== "GET" && method !== "DELETE") return { status: 409, body: null };
        if (method === "GET" && last === "invoices") return { status: 200, body: { invoices: invoices.map((id) => ({ id })) } };
        if (method === "POST" && last === "invoices") return { status: 201, body: { id: make(), items: [] } };
        if (method === "DELETE" && /^[0-9a-f]{24}$/.test(last)) {
            deleted.push(last);
            if (deleteAnswers !== undefined) return { status: deleteAnswers, body: null };
            const index = invoices.indexOf(last);
            if (index !== -1) invoices.splice(index, 1);
            return { status: index === -1 ? 404 : 200, body: null };
        }
        if (last === "items" && options.as !== "owner") return { status: 403, body: { code: 501 } };
        if (last === "duplicate") {
            const id = make();
            invoices.push("e".repeat(24));
            if (replaceOriginal) invoices.splice(invoices.indexOf(original), 1, "f".repeat(24));
            return { status: 201, body: { id } };
        }
        return { status: 200, body: { items: [{ order: 1 }] } };
    };
    const r = createRound({ call, plan: "TRIAL" });
    const ctx = { r, call, sleep: quiet, client: { id: ID }, currency: "GBP", run: "t", itemType: "Service", settingsSendable: false, original: { invoices: 1, invoiceList: [{ id: original }] } };
    return { invoices, deleted, r, ctx, original };
}

test("the invoice cleanup removes the invoices the round made, by the ids their answers gave, and no other", async () => {
    // Stopped before its first invoice, with an invoice of someone else's in the list: nothing is deleted.
    const early = invoiceWorld({ stopAt: "invoices", others: ["d".repeat(24)] });
    await assert.rejects(wsr.invoiceChain(early.ctx), (error) => error.reason === "contradiction");
    const [none] = await early.r.cleanup();
    assert.deepEqual(early.deleted, []);
    assert.deepEqual(early.invoices, [early.original, "d".repeat(24)]);
    assert.equal(none.ok, true);
    assert.equal(none.otherNew, 1);

    // Stopped after the duplicate, while someone else added an invoice: the round's two go, the other stays.
    const late = invoiceWorld({ stopAt: "payments" });
    await assert.rejects(wsr.invoiceChain(late.ctx), (error) => error.reason === "contradiction");
    const made = [...late.r.created.invoices];
    assert.equal(made.length, 2);
    const [cleaned] = await late.r.cleanup();
    assert.deepEqual(late.deleted, made);
    assert.deepEqual(late.invoices, [late.original, "e".repeat(24)]);
    assert.equal(cleaned.ok, true);
    assert.equal(cleaned.otherNew, 1);
    assert.deepEqual(late.r.created.invoices, made);

    // The original replaced by another invoice, the count unchanged: the cleanup and the end state both say so.
    const replaced = invoiceWorld({ stopAt: "payments", replaceOriginal: true });
    await assert.rejects(wsr.invoiceChain(replaced.ctx), (error) => error.reason === "contradiction");
    const [missing] = await replaced.r.cleanup();
    assert.equal(missing.ok, false);
    assert.equal(missing.originalsMissing, 1);
    const before = { invoices: 1, invoiceList: [{ id: replaced.original }], workspace: { workspaceSettings: {} } };
    const after = { ...before, invoiceList: [{ id: "f".repeat(24) }] };
    assert.equal(compareStates(before, after).equal, false);
    assert.equal(compareStates(before, after).checks.invoiceIds, false);
    assert.equal(compareStates(before, { ...before }).checks.invoiceIds, true);
});

test("the invoice cleanup fails and keeps its undo when a DELETE answers 404 or 200 but the list still holds the round's invoice", async () => {
    for (const status of [404, 200]) {
        const world = invoiceWorld({ stopAt: "payments", deleteAnswers: status });
        await assert.rejects(wsr.invoiceChain(world.ctx), (error) => error.reason === "contradiction");
        const made = [...world.r.created.invoices];
        const [left] = await world.r.cleanup();
        assert.deepEqual(world.deleted, made);
        assert.deepEqual([left.ok, left.roundLeft, left.originalsMissing], [false, 2, 0], "DELETE " + status);
        assert.deepEqual(world.r.undo.map((entry) => entry.name), ["invoices"], "DELETE " + status);
    }
});

test("the approved-week step sends nothing unless the run allows the approval request it leaves for good", async () => {
    const sent = [];
    const answers = [{ status: 201, body: { id: ID } }, { status: 201, body: { id: ID } }, { status: 201, body: { id: OTHER } }];
    const call = async (method, route, options) => (sent.push([method, options.label]), answers.shift() ?? { status: 409, body: null });
    const r = createRound({ call, plan: "TRIAL" });
    const ctx = { r, call, sleep: quiet, users: { member: { id: ID } }, project: ID, settings: { weekStart: "SUNDAY", approvalPeriod: "WEEKLY" } };
    assert.deepEqual(await wsr.approvedWeek(ctx), { skipped: "permanent_approval_history_not_allowed" });
    assert.deepEqual([sent.length, r.undo.length, r.residue.length], [0, 0, 0]);
    assert.equal(wsr.roundOptions(["--allow-permanent-approval-history"]).allowApprovalHistory, true);
    await assert.rejects(wsr.approvedWeek({ ...ctx, allowApprovalHistory: true }), (error) => error.reason === "contradiction");
    assert.deepEqual(sent.map(([method]) => method), ["POST", "POST", "POST", "PATCH"]);
    assert.equal(r.residue.length, 1);
    assert.match(r.residue[0], /approval request/);
});

test("an undo that reports ok false stays, stops the measuring, is retried by the final cleanup, and fails the restoration when it still fails", async () => {
    const r = createRound({ call: async () => ({ status: 200, body: {} }), plan: "TRIAL" });
    r.undo.push({ name: "fixture", run: async () => ({ ok: true }) });
    let stuckRuns = 0;
    const steps = [
        ["first", async (ctx) => (ctx.r.undo.push({ name: "stuck", run: async () => ({ ok: (stuckRuns += 1) > 99 }) }), {})],
        ["second", async () => assert.fail("measured after a failed cleanup")],
    ];
    const results = {};
    await assert.rejects(wsr.measureSteps(r, steps, { r }, results), (error) => error instanceof ProbeStop && error.reason === "cleanup_failed");
    assert.deepEqual(results.first.cleanup, [{ name: "stuck", ok: false }]);
    assert.deepEqual(r.undo.map((entry) => entry.name), ["fixture", "stuck"]);
    const waits = [];
    const failed = await wsr.finalCleanup(r, { sleep: async (ms) => void waits.push(ms) });
    assert.equal(stuckRuns, 4);
    assert.deepEqual(waits, [30000, 30000]);
    assert.deepEqual(failed.undoLeft, ["stuck"]);
    assert.equal(failed.restoration, "failed");

    stuckRuns = 99;
    const retried = await wsr.finalCleanup(r, { sleep: quiet });
    assert.deepEqual([retried.undoLeft, retried.restoration], [[], "complete"]);
});

test("merging the round into the matrix keeps the day of every group it did not send and names its own group with its day", () => {
    const groups = ["identity", "projects"];
    const row = (role, id) => ({ case: id, method: "PUT", route: "/workspaces/{workspaceId}/invoices/{invoiceId}", role, profile: "a", plan: "TRIAL", status: 200, code: null });
    const matrix = {
        schemaVersion: 1,
        workspace: "sha256:" + "0".repeat(64),
        plan: "TRIAL",
        runs: ["owner", "member"].map((role) => ({ role, profile: "a", groups, measuredOn: "2026-12-09" })),
        rows: [],
    };
    const recorders = new Map(["owner", "member"].map((role) => [role, { rows: [row(role, "invoice.update")] }]));
    const merged = wsr.mergeRound(matrix, recorders, { workspace: matrix.workspace, measuredOn: "2026-12-10" });
    for (const role of ["owner", "member"]) {
        assert.deepEqual(
            merged.runs.filter((run) => run.role === role).map((run) => [run.groups.join(","), run.measuredOn]),
            [["identity,projects", "2026-12-09"], ["write_semantics", "2026-12-10"]],
        );
    }
    assert.equal(merged.rows.length, 2);
    const again = wsr.mergeRound(merged, recorders, { workspace: matrix.workspace, measuredOn: "2026-12-11" });
    assert.deepEqual(again.runs.filter((run) => run.role === "owner").map((run) => run.measuredOn), ["2026-12-09", "2026-12-11"]);
});

test("every row of the committed matrix belongs to a group that a run record of its role and profile names once", () => {
    const matrix = JSON.parse(read("spec/evidence/role-access-matrix.json"));
    const groupOf = new Map([...PROBE_CASES, ...ROUND_CASES].map((probeCase) => [probeCase.id, probeCase.group]));
    const unnamed = new Set();
    for (const row of matrix.rows) {
        const group = groupOf.get(row.case);
        if (!matrix.runs.some((run) => run.role === row.role && run.profile === row.profile && run.groups.includes(group))) unnamed.add(row.role + "/" + row.profile + "/" + group);
    }
    assert.deepEqual([...unnamed], []);
    const seen = new Set();
    for (const run of matrix.runs) {
        for (const group of run.groups) {
            const key = run.role + "/" + run.profile + "/" + group;
            assert.equal(seen.has(key), false, key + " has two days");
            seen.add(key);
        }
    }
});
