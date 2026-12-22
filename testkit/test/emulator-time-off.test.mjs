import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { emulateAddon } from "../addon.mjs";
import { createClockifyEmulator } from "../emulator.mjs";

// Time off, balances and holidays: the twin holds the workspace of a live recording and gets its requests. Whole replies are compared.

/**
 * The rows of a recording with the callers of the twin in place of the recorded ones, and a twin whose people have the recorded names.
 * `same` sends the request of each named row as its caller, and expects the recorded status, reply and Last-Page header. With `addon`
 * the requests of the owner have the installation token of an add-on.
 */
function session(file, { addon = false } = {}) {
    const run = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + file + ".json", import.meta.url), "utf8"));
    const { callers, timeZones, workspaceSettings: settings, plan } = run.context;
    const options = { workspaceId: "000000000000000000000001", plan, settings, now: run.recordedAt, rateLimit: false };
    const local = addon ? emulateAddon({ ...options, manifest: { key: "example.time-off", scopes: ["TIME_OFF_READ", "TIME_OFF_WRITE"] },
        developer: true, handler: () => new Response() }) : createClockifyEmulator(options);
    const senders = Object.fromEntries(Object.keys(callers).map(role => [role, role === "owner" ? local : local.asRole(role)]));
    let text = JSON.stringify(run.rows);
    for (const [role, id] of Object.entries(callers)) text = text.replaceAll(id, senders[role].userId);
    const rows = JSON.parse(text), users = Object.fromEntries(Object.entries(senders).map(([role, { userId }]) => [role, userId]));
    for (const [role, id] of Object.entries(users)) {
        const person = local.state.users.find(user => user.id === id), shown = rows.flatMap(({ response }) => response?.requests ?? response?.balances ?? response ?? [])
            .find(item => item?.userId === id && item.userName);
        person.settings = { ...person.settings, timeZone: timeZones[role] };
        if (shown) Object.assign(person, { name: shown.userName, email: shown.userEmail ?? person.email });
    }
    const lead = local.state.users.find(user => user.id === users.team_manager);
    // This team manager manages nobody of the recording (live-roles.json row 8 names the two people).
    lead.roles = [{ role: "TEAM_MANAGER", entities: [] }];
    senders.team_manager = local.asUser(lead.id, { settings: local.settings });
    async function send({ role, method, request: { path, query, body } }) {
        const headers = addon && role === "owner" ? { "X-Addon-Token": local.authToken } : undefined;
        const reply = await senders[role].fetch(path + (query ? "?" + new URLSearchParams(query) : ""),
            { method, ...(headers && { headers }), ...(body && { body: JSON.stringify(body) }) });
        const content = await reply.text();
        return { status: reply.status, body: content ? JSON.parse(content) : undefined, lastPage: reply.headers.get("Last-Page") };
    }
    async function same(...indexes) {
        for (const index of indexes) {
            const row = rows[index], reply = await send(row), at = [file, index, row.role, row.case].join(" ");
            // The twin makes the ID of a new record. The record gets the recorded ID here, which the later rows use.
            if (row.method === "POST" && row.status < 300 && row.response?.id && reply.body?.id) {
                const record = [local.state.holidays, local.state.policies].flat().find(item => item.id === reply.body.id);
                if (record) reply.body.id = record.id = row.response.id;
            }
            assert.deepEqual([reply.status, reply.lastPage], [row.status, row.headers?.["last-page"] ?? null], at + " " + JSON.stringify(reply.body));
            // The recorder kept no text of one refusal.
            if (row.response?.message === "text") reply.body.message = "text";
            assert.deepEqual(reply.body, row.response, at);
        }
    }
    return { local, state: local.state, rows, users, same, send };
}
const made = (rows, operationId) => rows.filter(row => row.operationId === operationId && row.status < 300).map(({ response }) => response);
const between = (first, last) => Array.from({ length: last - first + 1 }, (_, index) => first + index);

/** The recorded time-off policies, and the requests that the recording had made before the row. */
function withRequests(before, options) {
    const run = session("live-time-off", options), { state, rows } = run;
    state.policies.splice(0, Infinity, ...made(rows, "createTimeOffPolicy"));
    state.timeOffRequests.splice(0, Infinity, ...rows.slice(0, before).filter(row => row.response?.timeOffPeriod).map(({ response }) => structuredClone(response)));
    return run;
}

test("the list of time-off requests has Clockify's order, balances, filters, pages and refusals for each role", async () => {
    const { local, same } = withRequests(69);
    // Row 74: a team manager who asks for a person that it does not manage. Row 91: only an end, so an older request joins.
    await same(...between(69, 94));
    for (const decisions of ["model", "recorded"]) {
        local.configure({ decisions });
        await same(69, 75, 79);
        assert.match(local.requests.at(-1).source, /^spec\/evidence\/recordings\/live-time-off\.json#\/rows\/\d+$/);
    }
    // The installation token acts as the workspace owner.
    await withRequests(69, { addon: true }).same(69, 70, 78, 79, 82, 89);
});

/** Checks that the twin has no answer for each of these requests of the owner, and names the parameter that decides. */
async function unanswered({ local, send }, cases) {
    for (const [parameter, method, path, more] of cases) {
        const { status, body } = await send({ role: "owner", method, request: { path: "/workspaces/" + local.workspaceId + path, ...more } });
        assert.deepEqual([status, body.parameter], [501, parameter], path + JSON.stringify(more));
    }
}

test("a policy and the list of policies show each role what Clockify shows it", async () => {
    for (const options of [{}, { addon: true }]) {
        const { state, rows, same } = session("live-policy-readers", options);
        state.policies.splice(0, Infinity, ...made(rows, "createTimeOffPolicy"));
        // The policies hold everyone, one member and the owner. The last read of each role names a policy that does not exist.
        await same(...between(3, 22));
    }
});

test("the list of policies has Clockify's filters, pages and refusals", async () => {
    for (const options of [{}, { addon: true }]) {
        const run = session("live-policies", options), { state, rows, same } = run, path = "/time-off/policies";
        state.policies.splice(0, Infinity, ...made(rows.slice(0, 2), "createTimeOffPolicy"));
        // The pages of rows 26 and 27 held policies that the workspace had before.
        await same(...between(2, 25), ...between(28, 32));
        await unanswered(run, [["query.page", "GET", path + "?page=-1"], ["query.page", "GET", path + "?page=1&page=2"], ["query.name", "GET", path + "?name="],
            ["query.page-size", "GET", path + "?page-size=0"], ["query.sort-column", "GET", path + "?sort-column=NAME"], ["query", "GET", path + "?status=ZZ&page=zz"]]);
        // No recorded workspace with an archived policy was asked for a list without a status.
        state.policies[0].archived = true;
        await unanswered(run, [["query.status", "GET", path]]);
        const names = async status => (await run.send({ role: "member", method: "GET", request: { path: "/workspaces/" + run.local.workspaceId + path, query: { status } } })).body.length;
        assert.deepEqual([await names("ALL"), await names("ARCHIVED"), await names("ACTIVE")], [2, 1, 1]);
    }
});

test("a holiday needs default entities in its part for automatic time entries, also when the part is off", async () => {
    for (const options of [{}, { addon: true }]) {
        const run = session("live-holiday-parts", options), { rows, same } = run;
        await same(...between(0, 10));
        // A new holiday of a caller who may not make one: Clockify checks the role or the part first. The reply says true or false, and
        // no recording sends that back.
        const { path, body } = rows[1].request, unknown = async (role, part) => {
            const { status, body: { parameter } } = await run.send({ role, method: "POST", request: { path, body: { ...body, automaticTimeEntryCreation: part } } });
            return [status, parameter];
        };
        assert.deepEqual(await unknown("member", { enabled: false }), [501, "body.automaticTimeEntryCreation.defaultEntities"]);
        assert.deepEqual(await unknown("owner", false), [501, "body.automaticTimeEntryCreation"]);
    }
});
