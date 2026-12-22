// Query parameters that are sent without a value, such as `?name=`: the two tables of emulator-query.mjs against their recording, each value that does
// not count as left out, and what the other roles get.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";

import { matchRoute } from "../emulator-admission.mjs";
import { leftOut, others, withArchived } from "../emulator-query.mjs";
import { createClockifyEmulator } from "../emulator.mjs";

const recording = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));
const { rows } = recording("live-empty-filters");
const routeOf = row => matchRoute({ method: row.method, path: row.request.path });
/** The request without the parameter, by the name of its list. */
const without = new Map(rows.filter(row => row.case.endsWith(".plain")).map(row => [row.case.slice(0, -".plain".length), row]));
const plainOf = row => without.get(row.case.split(".")[0]);
/** Clockify keeps some words in a set, whose order means nothing: the working days and the approval roles of rows 216 and 220. */
const settled = value => Array.isArray(value) ? value.every(item => typeof item === "string") ? value.toSorted() : value.map(settled) :
    value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, settled(item)])) : value;

test("the tables of the empty query values are the ones of the recording", () => {
    const found = { leftOut: {}, others: {} };
    for (const [index, row] of rows.entries()) {
        const [name] = Object.entries(row.request.query ?? {}).find(([, value]) => value === "") ?? [];
        if (name === undefined) continue;
        const { action } = routeOf(row), plain = plainOf(row);
        // The plain request has a value for some parameters, such as page-size=200. No row leaves those out, so the status decides.
        const same = row.status === 200 && (Object.hasOwn(plain.request.query ?? {}, name) ||
            isDeepStrictEqual(settled([row.response, row.dropped]), settled([plain.response, plain.dropped])));
        if (same) (found.leftOut[action] ??= []).push(name);
        else (found.others[action] ??= {})[name] = index;
    }
    const sorted = table => Object.fromEntries(Object.entries(table).map(([action, names]) => [action, names.toSorted()]));
    assert.deepEqual(sorted(leftOut), sorted(found.leftOut));
    assert.deepEqual(others, found.others);
});

const roles = ["owner", "admin", "project_manager", "team_manager", "member"];

test("the roles beside the owner that are recorded with archived= are the ones of the recordings", () => {
    const names = ["admin", "member", "project-manager", "team-manager"].flatMap(role => ["repeats-roles-" + role, "repeats-" + role + "-projects"]);
    const found = {};
    for (const name of [...names, "repeats-admin-finance", "repeats-project-manager-finance", "repeats-team-manager-finance"]) {
        const { rows, context } = recording(name);
        for (const row of rows.filter(({ request, status }) => request?.query?.archived === "" && status === 200)) (found[routeOf(row).action] ??= new Set()).add(row.role ?? context.role);
    }
    assert.deepEqual(Object.fromEntries(Object.entries(found).map(([action, set]) => [action, [...set].toSorted()])), withArchived);
});

/** A twin with one record for each path of the recording, and a request that takes the path and the query of a recorded row. */
async function prepared(changed = {}) {
    const options = { rateLimit: false, decisions: "model", now: "2026-12-22T12:00:00Z" };
    const e = createClockifyEmulator({ ...options, settings: { ...createClockifyEmulator(options).settings, ...changed } });
    const make = async (path, body) => {
        const response = await e.fetch("/workspaces/" + e.workspaceId + path, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
        assert.equal(response.ok, true, path + " " + response.status);
        return response.json();
    };
    const client = await make("/clients", { name: "zz-client" }), project = await make("/projects", { name: "zz-project", clientId: client.id, isPublic: true, billable: true });
    const task = await make("/projects/" + project.id + "/tasks", { name: "zz-task" }), tag = await make("/tags", { name: "zz-tag" });
    const entry = await make("/time-entries", { start: "2019-02-05T08:00:00Z", end: "2019-02-05T09:00:00Z", description: "zz-entry", projectId: project.id, taskId: task.id, tagIds: [tag.id] });
    const invoice = await make("/invoices", { number: "zz-invoice", clientId: client.id, currency: "USD", issuedDate: "2019-02-05T00:00:00Z", dueDate: "2019-02-06T00:00:00Z" });
    const policy = await make("/time-off/policies", { name: "zz-policy", timeUnit: "DAYS", users: { ids: [e.userId], contains: "CONTAINS", status: "ALL" }, approve: { requiresApproval: false } });
    const link = await make("/shared-reports", { name: "zz-link", type: "SUMMARY", isPublic: true,
        filter: { dateRangeStart: "2019-02-05T00:00:00Z", dateRangeEnd: "2019-02-05T23:59:59.999Z", summaryFilter: { groups: ["PROJECT"] } } });
    const records = { workspaceId: e.workspaceId, userId: e.userId, projectId: project.id, invoiceId: invoice.id, policyId: policy.id, sharedReportId: link.id, timeEntryId: entry.id };
    const callers = Object.fromEntries(roles.map(role => [role, role === "owner" ? e : e.asRole(role)]));
    const send = async (role, row, query) => {
        const path = routeOf(row).path.replace(/\{(\w+)\}/g, (_, name) => records[name]);
        const sent = Object.entries(query).map(([name, value]) => [name, name === "assigned-to" && value ? e.userId : value]);
        const response = await callers[role].fetch(path + "?" + new URLSearchParams(sent));
        const text = await response.text();
        return { reply: [response.status, text && JSON.parse(text)], label: response.headers.get("X-Clockify-Emulator-Evidence") };
    };
    return { e, send };
}

test("a parameter without a value that counts as left out changes no reply, and only the owner's reply is recorded", async () => {
    const { send } = await prepared();
    for (const row of without.values()) {
        const { action } = routeOf(row);
        for (const role of roles) {
            for (const name of leftOut[action] ?? []) {
                const { [name]: _, ...query } = row.request.query ?? {}, at = [role, action, name].join(" ");
                const plain = await send(role, row, query), empty = await send(role, row, { ...query, [name]: "" });
                assert.deepEqual(empty.reply, plain.reply, at);
                if (role === "owner") assert.equal(plain.reply[0], 200, at + " " + JSON.stringify(plain.reply[1]));
                const inferred = plain.reply[0] === 200 && role !== "owner" && !(name === "archived" && withArchived[action]?.includes(role));
                assert.equal(empty.label, inferred ? "inferred" : plain.label, at);
            }
        }
    }
});

test("the other parameters without a value get their recorded answer", async () => {
    const { send } = await prepared();
    const entries = without.get("entries");
    assert.equal((await send("owner", entries, entries.request.query)).reply[1].length, 1);
    for (const [action, names] of Object.entries(others)) {
        for (const [name, index] of Object.entries(names)) {
            const row = rows[index];
            for (const role of roles) {
                const { reply, label } = await send(role, row, row.request.query), at = [role, action, name].join(" ");
                if (name === "exportType") {
                    // recorded-reports.test.mjs compares a whole reply of this form. The entry here has no amount, and no recorded day is like that.
                    assert.deepEqual([reply[0], Object.keys(reply[1]).toSorted(), label], [row.status, Object.keys(row.response).toSorted(), "inferred"], at);
                    assert.deepEqual(reply[1].chart.map(({ _id, totalTime }) => [_id, totalTime]), row.response.chart.map(({ _id, totalTime }) => [_id, totalTime]), at);
                } else if (reply[0] === 403 && !["owner", "admin"].includes(role)) {
                    // The refusal of the role comes first, and it is the one of the request without the parameter.
                    const { [name]: _, ...query } = row.request.query;
                    assert.deepEqual({ reply, label }, await send(role, row, { ...query, ...(["start", "end"].includes(name) && { [name]: "2019-02-05T00:00:00Z" }) }), at);
                } else {
                    assert.deepEqual([reply, label], [[row.status, row.response], role === "owner" ? null : "inferred"], at);
                }
            }
        }
    }
});

test("a flag without a value is refused for each role, but after the refusal of the role itself", async () => {
    const { e, send } = await prepared({ onlyAdminsSeeAllTimeEntries: true }), ofTasks = rows[79], ofEntries = rows[101];
    for (const role of roles) {
        const { reply, label } = await send(role, ofTasks, ofTasks.request.query);
        assert.deepEqual([reply, label], [[ofTasks.status, ofTasks.response], role === "owner" ? null : "inferred"], role);
    }
    Object.assign(e.state.projects.find(({ name }) => name === "zz-project"), { public: false, memberships: [] });
    for (const row of [ofTasks, ofEntries]) {
        const plain = await send("member", row, plainOf(row).request.query);
        assert.equal(plain.reply[0], 403, row.case);
        assert.deepEqual(await send("member", row, row.request.query), plain);
    }
});
