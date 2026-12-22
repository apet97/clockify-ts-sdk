import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { recordedSession } from "./recorded-session.mjs";

// The three sentences that said nothing about the request. No refusal may use them again.
const generic = [
    "No modeled response body or state transition for this request.",
    "The request or seed lacks a verified target or falls outside a recorded control.",
    "No measured response for this request.",
];
// The reasons of last resort, for a part of the twin that gives up without a reason of its own.
const lastResort = [/^No recorded case matches this request: /, /^A recording admits this request \(/];
const absent = "64b7f0c0000000000000dead";
const json = (body, method = "POST") => ({ method, body: typeof body === "string" ? body : JSON.stringify(body),
    headers: { "Content-Type": "application/json" } });
const entry = { start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" };

/**
 * What every refusal promises: the 501 body, the headers and the request log name the same operation, parameter, reason
 * and closest answer, and the message repeats them for a caller that prints only the message.
 */
async function refusal(local, response, label) {
    assert.equal(response.status, 501, label);
    assert.equal(response.headers.get("X-Clockify-Emulator"), "unknown", label);
    const body = await response.json();
    const { code, message, ...structured } = body;
    assert.equal(code, "emulator_unknown", label);
    assert.ok(Object.hasOwn(body, "operation") && (body.operation === null || /^[A-Za-z]+\.[A-Za-z0-9]+$/.test(body.operation)), label);
    assert.equal(response.headers.get("X-Clockify-Emulator-Operation"), body.operation, label);
    assert.ok(typeof body.reason === "string" && body.reason.trim().endsWith("."), label + ": " + body.reason);
    assert.ok(Object.hasOwn(body, "parameter") && (body.parameter === null ||
        /^(?:(?:query|body|path|header|settings|scope|seed)(?:\..+)?|role|plan)$/.test(body.parameter)), label + ": " + body.parameter);
    for (const sentence of generic) assert.ok(!message.includes(sentence), label + ": " + message);
    assert.ok(message.includes(body.reason), label);
    if (body.operation) assert.ok(message.startsWith(body.operation), label + ": " + message);
    if (body.parameter) assert.ok(message.includes(body.parameter), label + ": " + message);
    if (Object.hasOwn(body, "closest")) {
        assert.ok(Array.isArray(body.closest) && body.closest.length > 0, label);
        for (const item of body.closest) assert.ok(typeof item === "string" && message.includes(item), label + ": " + item);
    }
    const logged = local.requests.at(-1);
    assert.equal(logged.kind, "unknown", label);
    assert.equal(logged.status, 501, label);
    assert.equal(logged.action, body.operation ?? "unknown", label);
    assert.deepEqual(logged.refusal, structured, label);
    return body;
}

test("a refusal from each part of the twin names its operation and the parameter that decided it", async (t) => {
    const local = createClockifyEmulator({ rateLimit: false });
    t.after(() => local.close());
    const ws = "/workspaces/" + local.workspaceId;
    const member = local.asRole("member");
    const manager = createClockifyEmulator({ rateLimit: false, role: "team_manager" });
    t.after(() => manager.close());
    manager.configure({ settings: { timeTrackingMode: "STOPWATCH_ONLY" } });
    const own = ws + "/user/" + local.userId + "/time-entries";
    // The default users are members of the workspace. A seeded user without a membership leaves a status filter unanswered.
    const roster = createClockifyEmulator({ rateLimit: false,
        seed: { users: [{ id: "guest", name: "Guest", email: "guest@dept.example", status: "ACTIVE", roles: [] }] } });
    t.after(() => roster.close());
    const report = { dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-02T00:00:00Z", timeZone: "UTC",
        detailedFilter: { page: 1, pageSize: 50 } };
    const cases = [
        // The router: no operation, another workspace, a body it cannot read, input no recording shows.
        ["router", local, ws + "/nonexistent", undefined, null, null, /No operation of the Clockify API matches GET/],
        ["router", local, "/workspaces/" + absent + "/projects", undefined, "projects.list", "path.workspaceId", /another workspace/],
        ["router", local, ws + "/tags", json("{not json"), "tags.create", "body", /could not be decoded as JSON/],
        ["router", local, ws + "/tags", { method: "POST", body: "x", headers: { "Content-Type": "multipart/form-data; boundary=x" } },
            "tags.create", "header.Content-Type", /multipart/],
        ["router", local, ws + "/tags", json({ name: "x".repeat(1_100_000) }), "tags.create", "body", /larger than 1048576 bytes/],
        // The admission of the request: a list parameter, a value, a target, a body field.
        ["admission", local, own + "?consider-duration-format=true", undefined, "timeEntries.listForUser",
            "query.consider-duration-format", /does not answer this list with the query parameter consider-duration-format/],
        ["admission", local, ws + "/projects?archived=maybe", undefined, "projects.list", "query.archived", /archived=maybe/],
        ["admission", member, own + "?project=" + absent, undefined, "timeEntries.listForUser", "query.project", /seed holds no single record in projects/],
        ["admission", local, ws + "/time-entries", json({ ...entry, zzExtra: 1 }), "timeEntries.create", "body.zzExtra", /body key zzExtra/],
        ["admission", local, ws + "/projects", json({ name: "zz-refusal", memberships: [{ userId: local.userId }] }),
            "projects.create", "body.memberships", /a membership of the caller/],
        // The capability model: the role has recordings, none with this workspace setting.
        ["capabilities", manager, "/workspaces/" + manager.workspaceId + "/time-entries", json({ ...entry, description: "x", projectId: manager.fixtures.projects.public.id }),
            "timeEntries.create", "settings.timeTrackingMode", /settings prevent a match.*timeTrackingMode/],
        // The stored records: the seed cannot answer the filter; a read of one record takes no query.
        ["records", roster, ws + "/users?status=ACTIVE", undefined, "users.list", "query.status", /`status`.*seed.*memberships.*WORKSPACE/s],
        ["records", local, ws + "/projects/" + local.fixtures.projects.public.id + "/tasks/" + local.fixtures.tasks.public.id + "?hydrated=true", undefined, "tasks.get",
            "query.hydrated", /without query parameters/],
        // The recorded controls of one family: a sort column and a body that no recording has.
        ["controls", local, ws + "/expenses/categories?sort-column=UNIT", undefined, "expenseCategories.list", "query.sort-column", /only without a sort, and in the order of the names/],
        ["controls", local, ws + "/expenses/categories", json({ name: "zz-refusal", hasUnitPrice: true }), "expenseCategories.create",
            "body.unit", /without a unit price/],
        ["controls", local, ws + "/webhooks", json({ name: null, url: "https://example.invalid/h", webhookEvent: "NEW_TAG",
            triggerSourceType: "WORKSPACE_ID", triggerSource: [] }), "webhooks.create", "body.name", /text of 2 to 30 characters/],
        // The reports.
        ["reports", local, ws + "/reports/detailed", json({ ...report, exportType: "CSV" }), "reports.detailed", "body.exportType", /exportType JSON/],
        ["reports", local, ws + "/reports/detailed", json({ ...report, userLocale: "en" }), "reports.detailed",
            "body.userLocale", /report field userLocale/],
    ];
    const sources = new Set();
    for (const [source, caller, path, init, operation, parameter, reason] of cases) {
        const label = source + " " + (init?.method ?? "GET") + " " + path;
        const body = await refusal(caller === member ? local : caller, await caller.fetch(path, init), label);
        assert.equal(body.operation, operation, label);
        assert.equal(body.parameter, parameter, label + ": " + body.message);
        assert.match(body.reason, reason, label);
        for (const pattern of lastResort) assert.doesNotMatch(body.reason, pattern, label);
        sources.add(source);
    }
    assert.deepEqual([...sources], ["router", "admission", "capabilities", "records", "controls", "reports"]);

    // What the twin answers instead, where its own tables say so: the parameters that the list accepts.
    const { closest } = await refusal(local, await local.fetch(own + "?consider-duration-format=x"), "closest");
    assert.ok(closest.includes("query.start") && closest.includes("query.page-size") && !closest.includes("query.consider-duration-format"));
    for (const parameter of closest) {
        const name = parameter.slice("query.".length);
        const value = { page: "1", "page-size": "5", start: entry.start, end: entry.end, hydrated: "false", "in-progress": "true",
            "project-required": "true", "task-required": "true", timeViewMode: "TIME_SENSITIVE_VIEW" }[name] ?? "x";
        const response = await local.fetch(own + "?" + name + "=" + encodeURIComponent(value));
        if (response.status === 501) assert.doesNotMatch((await response.json()).reason, /does not answer this list with the query parameter/, parameter);
    }
});

test("an update does not get a refusal that only the create is known to have", async (t) => {
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-holidays.json", import.meta.url), "utf8"));
    const local = createClockifyEmulator({ rateLimit: false, plan: "ENTERPRISE", now: "2026-12-21T12:00:00Z" });
    t.after(() => local.close());
    const ws = "/workspaces/" + local.workspaceId, period = rows[91].request.body.datePeriod;
    const body = { name: "Closed", everyoneIncludingNew: true, occursAnnually: false, datePeriod: { ...period, endDate: period.startDate } };
    const send = async (path, value, method) => {
        const response = await local.fetch(ws + path, json(value, method));
        return { response, reply: response.status === 501 ? undefined : await response.clone().json() };
    };
    const { reply: { id: holiday } } = await send("/holidays", body);
    const reversed = { ...body, name: "Reversed", datePeriod: period };
    const created = await send("/holidays", reversed);
    assert.deepEqual([created.response.status, created.reply], [rows[27].status, rows[27].response]);
    const updated = await send("/holidays/" + holiday, reversed, "PUT");
    assert.deepEqual([updated.response.status, updated.reply.datePeriod], [rows[91].status, rows[91].response.datePeriod]);
    const [listed] = await (await local.fetch(ws + "/holidays")).json();
    assert.deepEqual(listed.datePeriod, rows[100].response.find(row => row.id === rows[91].response.id).datePeriod);
    const yearly = await send("/holidays/" + holiday, { ...reversed, occursAnnually: true }, "PUT");
    assert.equal((await refusal(local, yearly.response, "yearly")).parameter, "body.datePeriod");
});

test("nine kinds of records take and refuse names with < and > as recorded, before the role is checked", async (t) => {
    const { rows, twin, send } = recordedSession("live-renamed-tags");
    t.after(() => twin.close());
    for (const [i, row] of rows.entries()) {
        const { status, body } = await send(row);
        if (row.method === "GET") continue;
        const refused = row.status >= 400;
        assert.deepEqual([status, refused ? body : body.name], [row.status, refused ? row.response : row.response.name], `row ${i} ${row.case} ${row.role}`);
    }
});

test("the refusals that return before the operation is decided are in the request log", async (t) => {
    const local = createClockifyEmulator({ rateLimit: false });
    t.after(() => local.close());
    const ws = "/workspaces/" + local.workspaceId;
    const before = local.requests.length;
    // A caller whose role the roster no longer shows.
    const member = local.asRole("member");
    local.state.users.find(user => user.id === member.userId).roles = [{ role: "WORKSPACE_ADMIN" }];
    const stale = await refusal(local, await member.fetch(ws + "/tags"), "changed role");
    assert.deepEqual([stale.operation, stale.parameter], ["tags.list", "role"]);
    assert.match(stale.reason, /Bind the caller again/);
    assert.equal(local.requests.at(-1).userId, member.userId);
    // The HTTP listener: a body past the limit, and a request that makes the twin throw.
    const base = await local.listen();
    const large = await refusal(local, await fetch(base + ws + "/tags", json({ name: "x".repeat(1_100_000) })), "large body over HTTP");
    assert.deepEqual([large.operation, large.parameter], ["tags.create", "body"]);
    local.state.users = null;
    const thrown = await refusal(local, await fetch(base + ws + "/tags"), "internal error over HTTP");
    assert.equal(thrown.operation, "tags.list");
    assert.match(thrown.reason, /The twin raised an error.*not an answer of Clockify/);
    assert.equal(local.requests.length, before + 3);
    assert.deepEqual(local.requests.slice(before).map(row => [row.method, row.action, row.kind, row.status]),
        [["GET", "tags.list", "unknown", 501], ["POST", "tags.create", "unknown", 501], ["GET", "tags.list", "unknown", 501]]);
});

test("no refusal that the operation catalog can provoke lacks its operation or uses a sentence that explains nothing", async (t) => {
    const { operations } = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8"));
    const reasons = new Map(), asked = new Set();
    // The path parameters name a record of the seed where it holds one, and then a record that it does not hold.
    const tables = { projectId: "projects", taskId: "tasks", timeEntryId: "entries", tagId: "tags", clientId: "clients", userId: "users" };
    for (const [role, decisions] of [["owner", "recorded"], ["member", "recorded"], ["team_manager", "recorded"], ["project_manager", "model"]]) {
        const local = createClockifyEmulator({ rateLimit: false, role });
        t.after(() => local.close());
        local.configure({ decisions });
        for (const { method, path } of operations) {
            const inWorkspace = path.replace("{workspaceId}", local.workspaceId);
            const known = inWorkspace.replace(/\{([A-Za-z]+)\}/g, (_, name) => local.state[tables[name]]?.[0]?.id ?? absent);
            const bodies = method === "GET" ? [undefined] : [{}, { name: "zz-refusal", zzExtra: 1 }];
            for (const target of new Set([known, inWorkspace.replace(/\{[A-Za-z]+\}/g, absent)])) {
                for (const query of ["", "?zz-unaccepted=1"]) {
                    for (const body of bodies) {
                        const label = role + " " + method + " " + target + query + " " + JSON.stringify(body);
                        const response = await local.fetch(target + query, body === undefined ? { method } : json(body, method));
                        if (response.status !== 501) continue;
                        const { operation, reason } = await refusal(local, response, label);
                        reasons.set(operation + ": " + reason, label);
                    }
                }
            }
        }
        for (const { action } of local.requests) asked.add(action);
    }
    // The sweep is a real one: it asks every operation of the catalog and meets many different reasons.
    assert.equal(asked.size, operations.length);
    assert.ok(new Set([...reasons.keys()].map(key => key.split(": ")[0])).size > 60, "operations refused: " + reasons.size);
    assert.ok(new Set([...reasons.keys()].map(key => key.slice(key.indexOf(": ") + 2))).size > 30);
    const unexplained = [...reasons].filter(([key]) => lastResort.some(pattern => pattern.test(key.slice(key.indexOf(": ") + 2))));
    assert.deepEqual(unexplained.map(([key, label]) => label + " => " + key), []);

    const folder = new URL("../", import.meta.url);
    for (const file of readdirSync(folder).filter(name => name.endsWith(".mjs"))) {
        const source = readFileSync(new URL(file, folder), "utf8");
        for (const sentence of generic) assert.ok(!source.includes(sentence), file + " still holds: " + sentence);
    }
});
