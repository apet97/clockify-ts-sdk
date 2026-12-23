import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { OUTCOMES, RATES } from "../emulator-behavior.generated.mjs";

const call = (e, url, method = "GET", body) => e.fetch("/workspaces/" + e.workspaceId + url, {
    method, ...(body && { body: JSON.stringify(body) }),
});
const fault = response => response.headers.get("X-Clockify-Emulator-Fault");

test("the quota for each plan and token type comes from the generated behaviour tables", async () => {
    const e = createClockifyEmulator({ plan: "FREE" });
    assert.deepEqual(e.rateLimit, { limit: RATES.apiKey.FREE.limit, windowMs: RATES.apiKey.FREE.windowMs });
    e.configure({ plan: "ENTERPRISE" });
    assert.deepEqual(e.rateLimit, { limit: 50, windowMs: 1000 });
    assert.equal(e.environment().plan, "ENTERPRISE");
    assert.equal(e.workspace.featureSubscriptionType, "ENTERPRISE");
    e.configure({ plan: "PRO" });
    for (let i = 0; i < RATES.apiKey.PRO.limit; i++) assert.equal((await call(e, "/tags")).status, 200);
    const refused = await call(e, "/tags");
    assert.equal(refused.status, 429);
    assert.deepEqual(await refused.json(), {
        message: RATES.messages.apiKey.text, code: 429, rateLimitCode: null,
        customMessage: "You have reached limit of 20 requests per second allowed on Pro plan.",
    });
    await e.advance(RATES.apiKey.PRO.windowMs);
    assert.equal((await call(e, "/tags")).status, 200);
    // An explicit quota is a test's own choice and survives a plan switch.
    const fixed = createClockifyEmulator({ rateLimit: { limit: 2, windowMs: 10 } });
    fixed.configure({ plan: "FREE" });
    assert.deepEqual(fixed.rateLimit, { limit: 2, windowMs: 10 });
});

test("a plan switch gates features with the recorded refusal, and abstain mode answers 501", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    e.configure({ plan: "FREE", planGates: "abstain" });
    const abstain = await call(e, "/shared-reports");
    assert.equal(abstain.status, 501);
    assert.match((await abstain.json()).message, /BASIC plan\. With planGates abstain/);
    e.configure({ planGates: "refuse" });
    const gated = await call(e, "/shared-reports");
    assert.equal(gated.status, 400);
    assert.equal(gated.headers.get("X-Clockify-Emulator"), "observed");
    assert.equal(gated.headers.get("X-Clockify-Emulator-Plan"), "BASIC");
    // spec/evidence/plan-free-20261222.json, sharedReports.list
    assert.deepEqual(await gated.json(), { code: 402, message: "You don't have access to shared reports. To access shared reports upgrade to Basic plan" });
    e.configure({ plan: "TRIAL" });
    assert.equal((await call(e, "/shared-reports")).headers.get("X-Clockify-Emulator-Plan"), null);
});

test("an invalid patch is rejected whole and changes nothing", () => {
    const e = createClockifyEmulator();
    const before = e.environment();
    for (const patch of [
        { plan: "GOLD" }, { currencies: [] }, { currencies: [{ code: "USD" }] },
        { currencies: [{ code: "USD", isDefault: true }, { code: "USD", isDefault: false }] },
        { currencies: [{ code: "usd", isDefault: true }] }, { timeZone: "Mars/Olympus" },
        { lag: { invoices: 10 } }, { lag: { tags: -1 } }, { lag: { tags: 1.5 } }, { token: "stale" },
        { plan: "PRO", timeZone: "Nowhere/Here" }, { role: "member" }, null, [],
    ]) assert.throws(() => e.configure(patch), TypeError);
    assert.deepEqual(e.environment(), before);
});

test("currency and time zone switches reach rates, reports and new entries", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const usdId = e.workspace.currencies.find(row => row.code === "USD").id;
    e.configure({ currencies: [{ code: "USD" }, { code: "EUR", isDefault: true }], timeZone: "America/Los_Angeles" });
    assert.deepEqual(e.environment().currencies.map(({ code, isDefault }) => [code, isDefault]), [["USD", false], ["EUR", true]]);
    assert.equal(e.workspace.currencies[0].id, usdId, "an existing currency keeps its ID");
    const entry = await call(e, "/time-entries", "POST", {
        start: "2026-12-01T12:34:00Z", end: "2026-12-01T12:35:00Z", description: "Zone check",
    });
    assert.equal(entry.status, 201);
    assert.equal((await entry.json()).timeInterval.timeZone, "America/Los_Angeles");
    assert.equal(e.environment().timeZone, "America/Los_Angeles");
    const report = await call(e, "/reports/detailed", "POST", {
        dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z", timeZone: "UTC",
        amountShown: "HIDE_AMOUNT", detailedFilter: { page: 1, pageSize: 50 },
    });
    assert.equal(report.status, 200);
    assert.equal((await report.json()).totals[0].numOfCurrencies, 2);
});

test("a single non-USD default currency prices a report in that currency, and a stored USD rate is not relabelled", async () => {
    const project = "a".repeat(24);
    const entry = rate => ({
        id: "b".repeat(24), description: "Paid", projectId: project, taskId: null, tagIds: null, billable: true,
        type: "REGULAR", isLocked: false, hourlyRate: { amount: 7200, currency: rate }, costRate: { amount: 0, currency: rate },
        timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", duration: "PT1H", timeZone: "UTC" },
    });
    const body = { dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z", timeZone: "UTC",
        amountShown: "EARNED", summaryFilter: { groups: ["PROJECT"] } };
    const make = rate => createClockifyEmulator({ rateLimit: false, seed: {
        projects: [{ id: project, name: "Billing", public: true, clientId: null }], entries: [entry(rate)] } });
    const euro = make("EUR");
    euro.configure({ currencies: [{ code: "EUR", isDefault: true }] });
    const priced = await call(euro, "/reports/summary", "POST", body);
    assert.equal(priced.status, 200, await priced.clone().text());
    const { totals: [total], groupOne: [group] } = await priced.json();
    assert.deepEqual(total.amounts[0].amountByCurrency, [{ currency: "EUR", amount: 7200 }]);
    assert.equal(group.currency, "EUR");
    const stale = make("USD");
    stale.configure({ currencies: [{ code: "EUR", isDefault: true }] });
    const refused = await call(stale, "/reports/summary", "POST", body);
    assert.equal(refused.status, 501);
    assert.match((await refused.json()).message, /hourlyRate in one workspace currency \(EUR\)/);
});

test("read lag can be switched on and off for a live emulator", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    e.configure({ lag: { tags: 500 } });
    const tag = await (await call(e, "/tags", "POST", { name: "Lagging" })).json();
    assert.equal((await call(e, "/tags/" + tag.id)).status, 400);
    await e.advance(500);
    assert.equal((await call(e, "/tags/" + tag.id)).status, 200);
    e.configure({ lag: { tags: 0 } });
    const next = await (await call(e, "/tags", "POST", { name: "Immediate" })).json();
    assert.equal((await call(e, "/tags/" + next.id)).status, 200);
});

test("an expired token refuses before admission, quota or any write, by switch or by fault", async () => {
    const e = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 1000 } });
    const tags = e.state.tags.length;
    e.configure({ token: "expired" });
    for (let i = 0; i < 3; i++) {
        const refused = await call(e, "/tags", "POST", { name: "Never" });
        assert.equal(refused.status, 401);
        assert.equal(fault(refused), "expired-token");
        assert.deepEqual(await refused.json(), { code: 401, message: "Invalid or expired API key." });
    }
    assert.equal(e.state.tags.length, tags);
    e.configure({ token: "valid" });
    e.inject({ kind: "expired-token", operation: "tags.list", remaining: 1 });
    assert.equal((await call(e, "/tags")).status, 401);
    assert.equal((await call(e, "/tags")).status, 200, "the quota was not charged by the refusals");
});

test("a server error can hit reads as well as writes, and does not commit", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    e.inject({ kind: "server-error", operation: "tags.list", status: 502, remaining: 1 });
    const read = await call(e, "/tags");
    assert.equal(read.status, 502);
    assert.equal(fault(read), "server-error");
    assert.equal((await call(e, "/tags")).status, 200);
    const before = e.state.tags.length;
    e.inject({ kind: "server-error", remaining: 1 });
    assert.equal((await call(e, "/tags", "POST", { name: "Refused" })).status, 500);
    assert.equal(e.state.tags.length, before);
    assert.throws(() => e.inject({ kind: "server-error", status: 404, remaining: 1 }), RangeError);
});

test("a timeout after a committed write keeps the record and rejects the caller with TimeoutError", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const before = e.state.tags.length;
    e.inject({ kind: "timeout-after-write", operation: "tags.create", remaining: 1 });
    await assert.rejects(call(e, "/tags", "POST", { name: "Committed" }), error => error.name === "TimeoutError");
    assert.equal(e.state.tags.length, before + 1);
    assert.equal(e.state.tags.at(-1).name, "Committed");
    // A read-back finds the committed record. Reads never consume a write fault.
    const listed = await (await call(e, "/tags?name=Committed")).json();
    assert.equal(listed.length, 1);
    assert.equal((await call(e, "/tags", "POST", { name: "Next" })).status, 201);
});

test("a committed timeout over the loopback server leaves the client waiting until its own deadline", async t => {
    const e = createClockifyEmulator({ rateLimit: false });
    const base = await e.listen();
    t.after(() => e.close());
    e.inject({ kind: "timeout-after-write", remaining: 1 });
    await assert.rejects(fetch(base + "/workspaces/" + e.workspaceId + "/tags", {
        method: "POST", body: JSON.stringify({ name: "Over the wire" }), headers: { "Content-Type": "application/json" },
        // Long enough for the request to reach the loopback server on a loaded machine; the reply never comes.
        signal: AbortSignal.timeout(1500),
    }), error => error.name === "TimeoutError");
    assert.equal(e.state.tags.at(-1).name, "Over the wire");
});

test("a partial page is short, claims more pages, and the next page does not repeat the dropped rows", async () => {
    const e = createClockifyEmulator({ rateLimit: false, seed: { tags: [
        { name: "B", archived: false }, { name: "C", archived: false }, { name: "D", archived: false },
    ] } });
    const read = async page => {
        const response = await call(e, "/tags?page-size=2&page=" + page);
        assert.equal(response.status, 200);
        return { last: response.headers.get("Last-Page"), fault: fault(response), names: (await response.json()).map(row => row.name) };
    };
    const full = [await read(1), await read(2)];
    e.inject({ kind: "partial-page", operation: "tags.list", page: 1, rows: 1, remaining: 1 });
    const partial = await read(1);
    assert.deepEqual(partial, { last: "false", fault: "partial-page", names: full[0].names.slice(0, 1) });
    assert.deepEqual(await read(2), full[1]);
    assert.ok(full[0].names.length === 2 && full.flatMap(row => row.names).length > 2);
});

test("asRole binds a roster member that holds the requested role", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const member = e.asRole("member");
    assert.equal(member.role, "member");
    assert.notEqual(member.userId, e.userId);
    assert.equal(e.asRole("member").userId, member.userId, "the same member is reused");
    const owner = e.asRole("owner");
    assert.equal(owner.userId, e.userId);
    assert.throws(() => e.asRole("guest"), TypeError);
    const response = await member.fetch("/workspaces/" + e.workspaceId + "/tags");
    assert.ok([200, 403, 501].includes(response.status));
});

test("model decisions answer a context the recordings do not cover, from state and the model's observed outcomes", async () => {
    // No recording has a caller with two roles who deletes a webhook that is not there. Each role alone is refused.
    const role = "team_manager+project_manager", stranger = "/webhooks/" + "c".repeat(24);
    const strict = createClockifyEmulator({ rateLimit: false, role });
    const modeled = createClockifyEmulator({ rateLimit: false, role, decisions: "model" });
    assert.equal((await call(strict, stranger, "DELETE")).status, 501);
    const answered = await call(modeled, stranger, "DELETE");
    assert.equal(answered.status, 403);
    assert.equal(answered.headers.get("X-Clockify-Emulator"), "synthetic");
    assert.equal((await answered.json()).code, 501);
    assert.throws(() => modeled.configure({ decisions: "guess" }), TypeError);
    assert.equal(modeled.environment().decisions, "model");
    modeled.configure({ decisions: "recorded" });
    assert.equal((await call(modeled, stranger, "DELETE")).status, 501);
});

test("a refused report of the developer workspace does not refuse every report of the Enterprise plan", async () => {
    // The recorded refusal is of one day. Clockify takes exactly seven.
    const e = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, decisions: "model" });
    const response = await call(e, "/reports/weekly", "POST", {
        dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z", weeklyFilter: { group: "USER", subgroup: "TIME" } });
    assert.equal(response.status, 200, await response.clone().text());
    assert.deepEqual(OUTCOMES["reports.weekly"].filter(([, plan]) => plan === "ENTERPRISE"), []);
});

test("model decisions refuse a weekly report of another length than a week, as recorded", async () => {
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-report-ranges.json", import.meta.url), "utf8"));
    const row = (name) => rows.find((r) => r.case === name).response, weekly = rows.filter((r) => r.path.endsWith("/reports/weekly"));
    assert.deepEqual(weekly.map((r) => r.status), [200, 200, 400, 400, 200, 400, 400]);
    // The answer to the entry create names no rate. The reports show 12 dollars for its hour.
    const seed = { projects: [row("project")], entries: [{ ...row("entry"), hourlyRate: { amount: 1200, currency: "USD" }, costRate: null }] };
    for (const decisions of ["model", "recorded"]) {
        const e = createClockifyEmulator({ plan: "ENTERPRISE", rateLimit: false, decisions, seed });
        for (const { case: name, request, status, response } of weekly) {
            const answer = await call(e, "/reports/weekly", "POST", request.body), body = await answer.json();
            assert.equal(answer.status, status, decisions + " " + name + " " + JSON.stringify(body));
            if (status === 400) assert.deepEqual([body.code, body.message], [response.code, response.message], name);
            else assert.deepEqual(body.totalsByDay, response.totalsByDay, name);
        }
        // No recording shows a report of one day. It is shorter than the six days that Clockify refuses.
        const day = await call(e, "/reports/weekly", "POST", { ...weekly[0].request.body, dateRangeEnd: "2018-06-11T23:59:59.999Z" });
        assert.deepEqual([day.status, (await day.json()).code], [400, 501], decisions);
    }
});

test("a two-currency report prices each currency separately and adds the scalar total without conversion", async () => {
    const usdProject = "a".repeat(24), eurProject = "d".repeat(24);
    const entry = (id, projectId, currency, hour) => ({
        id: id.repeat(24), description: "Work", projectId, taskId: null, tagIds: null, billable: true, type: "REGULAR", isLocked: false,
        hourlyRate: { amount: currency === "USD" ? 10_000 : 7_500, currency }, costRate: { amount: 0, currency },
        timeInterval: { start: `2026-12-01T${hour}:00:00Z`, end: `2026-12-01T${hour}:30:00Z`, duration: "PT30M", timeZone: "UTC" },
    });
    const e = createClockifyEmulator({ rateLimit: false, seed: {
        projects: [{ id: usdProject, name: "Dollar", public: true, clientId: null }, { id: eurProject, name: "Euro", public: true, clientId: null }],
        entries: [entry("1", usdProject, "USD", "10"), entry("2", eurProject, "EUR", "11"), entry("3", eurProject, "EUR", "12")] } });
    e.configure({ currencies: [{ code: "USD", isDefault: true }, { code: "EUR" }] });
    const response = await call(e, "/reports/summary", "POST", {
        dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z", timeZone: "UTC",
        amountShown: "EARNED", summaryFilter: { groups: ["PROJECT"] } });
    assert.equal(response.status, 200, await response.clone().text());
    const { totals: [total], groupOne } = await response.json();
    assert.deepEqual(total.amounts[0].amountByCurrency, [{ currency: "USD", amount: 5000 }, { currency: "EUR", amount: 7500 }]);
    assert.equal(total.totalAmount, 12_500);
    assert.equal(total.numOfCurrencies, 2);
    assert.deepEqual(groupOne.map(group => [group.name, group.currency]), [["Euro", "EUR"], ["Dollar", "USD"]]);
    e.configure({ currencies: [{ code: "USD", isDefault: true }] });
    assert.equal((await call(e, "/reports/summary", "POST", {
        dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z", timeZone: "UTC",
        amountShown: "EARNED", summaryFilter: { groups: ["PROJECT"] } })).status, 501, "a rate outside the workspace currencies abstains");
});

test("change lists answer an untracked type only for a window that ends before the journal begins", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const since = new Date(e.now?.() ?? Date.now());
    const window = (start, end) => "?type=INVOICES&start=" + start.toISOString().replace(/\.\d+Z$/, "Z") +
        "&end=" + end.toISOString().replace(/\.\d+Z$/, "Z") + "&limit=1";
    const before = await call(e, "/entities/created" + window(new Date(since - 86_400_000), new Date(since - 3_600_000)));
    assert.equal(before.status, 200);
    assert.deepEqual(await before.json(), []);
    const after = await call(e, "/entities/created" + window(new Date(since - 3_600_000), new Date(+since + 86_400_000)));
    assert.equal(after.status, 501);
    const unknown = await call(e, "/entities/created" + window(new Date(since - 86_400_000), new Date(since - 3_600_000)).replace("INVOICES", "WIDGETS"));
    assert.notEqual(unknown.status, 200);
});

test("the list of created records does not deny a seeded record of a type that the twin does not follow", async () => {
    // The ID says 2023-07-19.
    const invoice = { id: "64b7f0c00000000000000002", number: "INV-1", currency: "USD", amount: 0, status: "UNSENT" }, tag = { id: "64b7f0c00000000000000001", name: "July" };
    const e = createClockifyEmulator({ rateLimit: false, seed: { invoices: [invoice], tags: [tag] } });
    const created = async (types, month) => {
        const reply = await call(e, `/entities/created?${types}&start=2023-0${month}-01T00:00:00Z&end=2023-0${month + 1}-01T00:00:00Z`), body = await reply.json();
        return reply.status === 200 ? body.map(({ id }) => id) : [reply.status, body.parameter];
    };
    assert.deepEqual(await created("type=TAGS", 7), [tag.id]);
    assert.deepEqual(await created("type=INVOICES", 7), [501, "query.type"]);
    assert.deepEqual(await created("type=TAGS&type=INVOICES", 7), [501, "query.type"]);
    assert.deepEqual(await created("type=TAGS&type=USER", 7), [tag.id]);
    assert.deepEqual(await created("type=INVOICES", 6), []);
});

test("an administrator's rate writes update the workspace or one member and reply with the workspace", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const member = { userId: e.userId, hourlyRate: null, costRate: null, membershipStatus: "ACTIVE" };
    e.workspace.memberships.push(member);
    const billable = await call(e, "/hourly-rate", "PUT", { amount: 1234, currency: e.workspace.hourlyRate.currency });
    assert.equal(billable.status, 200);
    const workspace = await billable.json();
    assert.equal(workspace.hourlyRate.amount, 1234);
    assert.deepEqual(workspace.currencies, []);
    const cost = await call(e, "/users/" + member.userId + "/cost-rate", "PUT", { amount: 500 });
    assert.equal(cost.status, 200);
    const updated = (await cost.json()).memberships.find(row => row.userId === member.userId);
    assert.deepEqual(updated.costRate, { amount: 500, currency: workspace.hourlyRate.currency });
    assert.equal((await call(e, "/users/" + "f".repeat(24) + "/cost-rate", "PUT", { amount: 500 })).status, 400);
});

test("an add-on webhook list for an add-on with no registrations is empty and counts none", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const listed = await call(e, "/addons/" + "0".repeat(24) + "/webhooks");
    assert.equal(listed.status, 200);
    assert.deepEqual(await listed.json(), { workspaceWebhookCount: 0, webhooks: [] });
    assert.notEqual((await call(e, "/addons/not-an-id/webhooks")).status, 200);
});

test("model decisions save a complete manual entry and refuse one missing a forced field", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const manual = { start: "2026-11-17T10:00:00Z", end: "2026-11-17T10:01:00Z", description: "Manual" };
    assert.equal((await call(e, "/time-entries", "POST", manual)).status, 201);
    e.configure({ settings: { ...e.settings, forceProjects: true } });
    assert.equal((await call(e, "/time-entries", "POST", manual)).status, 400);
});

test("with only admins seeing all entries, a member's report omits other users' entries", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const created = await call(e, "/time-entries", "POST",
        { start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z", description: "Owner work" });
    assert.equal(created.status, 201);
    const member = e.state.users.find(user => user.id !== e.userId && !(user.roles ?? []).length);
    const body = { amountShown: "HIDE_AMOUNT", dateRangeStart: "2026-11-08T00:00:00Z", dateRangeEnd: "2026-11-14T23:59:59.999Z",
        exportType: "JSON", timeZone: "UTC", summaryFilter: { groups: ["PROJECT"] },
        users: { ids: [e.userId], contains: "CONTAINS", status: "ALL" } };
    const read = async settings => {
        const actor = e.asUser(member.id, { settings });
        const reply = await actor.fetch("/workspaces/" + e.workspaceId + "/reports/summary", { method: "POST", body: JSON.stringify(body) });
        return reply.status === 200 ? (await reply.json()).totals.length : reply.status;
    };
    assert.equal(await read({ ...e.settings, onlyAdminsSeeAllTimeEntries: false }), 1);
    assert.equal(await read({ ...e.settings, onlyAdminsSeeAllTimeEntries: true }), 0);
});

test("recorded decisions answer project and entry updates that change fields", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const project = await (await call(e, "/projects", "POST", { name: "Changing", isPublic: true })).json();
    const client = e.state.clients.find(row => row.archived === false);
    const body = { name: project.name, isPublic: true, archived: false, billable: false, clientId: client.id,
        color: "#FF0000", note: "Changed" };
    const updated = await call(e, "/projects/" + project.id, "PUT", body);
    assert.equal(updated.status, 200);
    const shown = await updated.json();
    assert.deepEqual([shown.billable, shown.clientId, shown.color, shown.note], [false, client.id, "#FF0000", "Changed"]);
    // Measured since m-limits (input-limits*.json): an invalid color is refused.
    assert.deepEqual(await (await call(e, "/projects/" + project.id, "PUT", { ...body, color: "red" })).json(), { code: 501, message: "Color not valid" });
    const field = await (await call(e, "/custom-fields", "POST",
        { name: "Ticket", type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", required: false })).json();
    const entry = await (await call(e, "/time-entries", "POST",
        { start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z", description: "Work" })).json();
    const edit = await call(e, "/time-entries/" + entry.id, "PUT", { start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z",
        description: "Work", billable: true, customFields: [{ customFieldId: field.id, value: "T-1" }] });
    assert.equal(edit.status, 200);
    const saved = await edit.json();
    assert.equal(saved.billable, true);
    const values = [{ customFieldId: field.id, timeEntryId: entry.id, value: "T-1", name: "Ticket", type: "TXT" }];
    assert.deepEqual(saved.customFieldValues, values);
    // Clockify ignores a value for a field the workspace does not have (entry-rules-2026-12-22.json, field.update.unknown-field).
    const ghost = await call(e, "/time-entries/" + entry.id, "PUT", { start: "2026-11-12T10:00:00Z", end: "2026-11-12T10:01:00Z",
        description: "Work", customFields: [{ customFieldId: "f".repeat(24), value: "T-2" }] });
    assert.equal(ghost.status, 200);
    assert.deepEqual((await ghost.json()).customFieldValues, values);
});

test("entries on a private project read back for their owner and refuse non-members", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const ws = "/workspaces/" + e.workspaceId;
    const send = (actor, path, method = "GET", body) =>
        actor.fetch(ws + path, { method, ...(body && { body: JSON.stringify(body) }) });
    const project = await (await call(e, "/projects", "POST", { name: "Private work", isPublic: false })).json();
    const member = e.state.users.find(user => user.id !== e.userId && !(user.roles ?? []).length);
    const outsider = { ...structuredClone(member), id: "0000000000000000000000b3", email: "outsider@example.test", name: "Outsider" };
    // A copy of a default user also copies its workspace membership, which names the user.
    outsider.memberships[0].userId = outsider.id;
    e.state.users.push(outsider);
    e.state.projects.find(row => row.id === project.id).memberships
        .push({ userId: member.id, membershipStatus: "ACTIVE", hourlyRate: null, costRate: null });
    const entry = (start) => ({ start, end: start.replace(":00:00Z", ":01:00Z"), description: "Private", projectId: project.id });
    const actor = e.asUser(member.id, { settings: e.settings });
    const created = await send(actor, "/time-entries", "POST", entry("2026-11-12T11:00:00Z"));
    assert.equal(created.status, 201);
    const own = await created.json();
    assert.equal((await send(actor, "/time-entries/" + own.id)).status, 200);
    assert.equal((await send(e, "/time-entries/" + own.id)).status, 200);
    const refused = await send(e.asUser(outsider.id, { settings: e.settings }), "/time-entries", "POST", entry("2026-11-12T12:00:00Z"));
    assert.equal(refused.status, 400);
});

test("model decisions create a project with rates and group a summary by date", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const created = await call(e, "/projects", "POST", { name: "Rated", isPublic: true, billable: true,
        hourlyRate: { amount: 7200, since: "2026-01-01T00:00:00Z" }, costRate: { amount: 4800 } });
    assert.equal(created.status, 201);
    const project = await created.json();
    assert.deepEqual([project.hourlyRate, project.costRate], [{ amount: 7200, currency: "USD" }, { amount: 4800, currency: "USD" }]);
    // Measured since m-limits (input-limits*.json): a negative rate is refused.
    assert.deepEqual(await (await call(e, "/projects", "POST", { name: "Bad rate", hourlyRate: { amount: -1 } })).json(),
        { code: 501, message: "Amount has to be a positive value." });
    for (const start of ["2026-12-01T10:00:00Z", "2026-12-03T10:00:00Z", "2026-12-03T12:00:00Z"]) {
        const entry = await call(e, "/time-entries", "POST",
            { start, end: start.replace(":00:00Z", ":30:00Z"), billable: true, description: "Rated work", projectId: project.id });
        assert.equal(entry.status, 201);
    }
    const summary = await call(e, "/reports/summary", "POST", { amountShown: "EARNED", timeZone: "UTC",
        dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z",
        projects: { ids: [project.id], contains: "CONTAINS" }, users: { ids: [e.userId], contains: "CONTAINS" },
        summaryFilter: { groups: ["DATE"] } });
    assert.equal(summary.status, 200);
    const { groupOne } = await summary.json();
    assert.deepEqual(groupOne.map(group => [group._id, group.duration, group.amount]), [["2026-12-03", 3600, 7200], ["2026-12-01", 1800, 3600]]);
});

test("with Kiosk on, a caller stops its own timer whatever fields the workspace forces", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model",
        settings: { kioskEnabled: true, forceProjects: true, forceTasks: true, forceTags: true, forceDescription: true } });
    e.state.entries.push({ id: "e900000000000000000000aa", userId: e.userId, workspaceId: e.workspaceId, description: "",
        billable: false, type: "REGULAR", projectId: null, taskId: null, tagIds: [], customFieldValues: [],
        timeInterval: { start: "2026-12-14T09:00:00Z", end: null, duration: null, timeZone: "UTC" } });
    const stop = await call(e, "/user/" + e.userId + "/time-entries", "PATCH", { end: "2026-12-14T09:01:00.000Z" });
    assert.equal(stop.status, 200);
    const stopped = await stop.json();
    assert.equal(stopped.isLocked, false);
    assert.equal(stopped.timeInterval.duration, "PT1M");
});

test("a member creates nothing the workspace reserves for admins", async () => {
    const e = createClockifyEmulator({ rateLimit: false, decisions: "model" });
    const member = e.state.users.find(user => user.id !== e.userId && !(user.roles ?? []).length);
    const settings = { ...e.settings, onlyAdminsCreateProject: true, onlyAdminsCreateTag: true, onlyAdminsCreateTask: true };
    const actor = e.asUser(member.id, { settings });
    const send = (path, body) => actor.fetch("/workspaces/" + e.workspaceId + path, { method: "POST", body: JSON.stringify(body) });
    for (const path of ["/projects", "/clients", "/tags"]) assert.equal((await send(path, { name: "Reserved" })).status, 403);
    assert.equal((await send("/projects/" + e.state.projects[0].id + "/tasks", { name: "Reserved" })).status, 403);
});

const startTimer = (e, more = {}, path = "/time-entries", fetch = e.fetch) => fetch("/workspaces/" + e.workspaceId + path, {
    method: "POST", body: JSON.stringify({ start: new Date(e.now()).toISOString().replace(/\.\d+Z$/, "Z"), description: "Timer", ...more }) });

test("the start of a timer stops the caller's running one at the time of the request", async () => {
    // spec/evidence/webhook-log/entries.json: the second start names 01:28:56, and the first timer ended at 01:28:59.
    for (const options of [{}, { decisions: "model" }]) {
        const e = createClockifyEmulator({ now: "2026-12-22T01:28:53Z", ...options });
        const first = await (await startTimer(e)).json();
        await e.advance(6_000);
        const reply = await startTimer(e, { start: "2026-12-22T01:28:56Z" });
        assert.equal(reply.status, 201);
        const second = await reply.json();
        const { start, end, duration } = e.state.entries.find(({ id }) => id === first.id).timeInterval;
        assert.deepEqual([start, end, duration], [first.timeInterval.start, "2026-12-22T01:28:59Z", "PT6S"]);
        assert.deepEqual(e.state.entries.filter(({ timeInterval }) => !timeInterval.end).map(({ id }) => id), [second.id]);
    }
});

test("a start that no recording covers leaves the running timer as it is", async () => {
    for (const options of [{}, { decisions: "model" }]) {
        for (const [settings, path, clock] of [
            [{ timeTrackingMode: "STOPWATCH_ONLY" }, "/time-entries"], [{}, "/user/{self}/time-entries"], [{}, "/time-entries", "2026-12-22T02:00:00Z"],
        ]) {
            const e = createClockifyEmulator({ now: "2026-12-22T01:28:53Z", ...options });
            const { id } = await (await startTimer(e, clock && { start: clock })).json();
            Object.assign(e.workspace.workspaceSettings, settings);
            const reply = await startTimer(e, {}, path.replace("{self}", e.userId));
            assert.equal(reply.status, 501);
            assert.deepEqual(e.state.entries.filter(({ timeInterval }) => !timeInterval.end).map(row => row.id), [id]);
        }
    }
});

test("a caller sees a later change of the workspace, with its own settings", async () => {
    const e = createClockifyEmulator({ decisions: "model" });
    const member = e.asRole("member", { settings: { ...e.settings, forceDescription: true, onlyAdminsSeeBillableRates: false } });
    e.workspace.memberships = [{ userId: member.userId, membershipStatus: "ACTIVE", hourlyRate: { amount: 50 }, costRate: null }];
    const seen = await (await member.fetch("/workspaces/" + e.workspaceId)).json();
    assert.deepEqual([seen.memberships[0].hourlyRate, seen.workspaceSettings.forceDescription], [{ amount: 50 }, true]);
    assert.equal(e.workspace.workspaceSettings.forceDescription, false);
});

