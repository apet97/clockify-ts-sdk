import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { stopSignal } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE as ws } from "./developer-recording.mjs";
import { cleanManager, recordManager, roleRequest, rolesOf } from "./project-manager-probe.mjs";

const root = "/workspaces/" + ws, hex = (number) => number.toString(16).padStart(24, "0");
const OWNER = hex(0xa1), ACCOUNT = hex(0xa2), OTHER = hex(0xa3);
const lists = { "/clients": "name", "/projects": "name", "/tags": "name", "/user-groups": "name", "/custom-fields": "name", "/expenses/categories": "name", "/expenses": "notes", "/holidays": "name",
    "/time-off/policies": "name", "/webhooks": "name", "/invoices": "number", "/time-entries": "description", "/scheduling/assignments/recurring": "projectName", "/shared-reports": "name", "/templates": "name" };
const wrapped = { "/expenses/categories": (items) => ({ count: items.length, categories: items }), "/expenses": (items) => ({ expenses: { count: items.length, expenses: items } }), "/invoices": (invoices) => ({ total: invoices.length, invoices }),
    "/webhooks": (webhooks) => ({ workspaceWebhookCount: webhooks.length, webhooks }), "/shared-reports": (reports) => ({ count: reports.length, reports }) };

/** A small workspace in memory. `answer` can take a request over: what it returns or throws goes out in place of the answer. */
function workspace({ roles = [], answer } = {}) {
    const records = Object.fromEntries(Object.keys(lists).map((path) => [path, []])), log = [];
    const person = (id, name, held, status = "ACTIVE") => ({ id, name, email: name.replace(" ", ".") + "@zz.example", status, roles: held, settings: { timeZone: "Etc/UTC" } });
    const people = [person(OWNER, "Real Owner", [{ role: "WORKSPACE_OWN" }]), person(ACCOUNT, "Test Account", roles), person(OTHER, "Real Person", [{ role: "TEAM_MANAGER" }])];
    let next = 0x100;
    const callers = { owner: OWNER, project_manager: ACCOUNT }, account = people[1];
    function reply(role, method, path, { body }) {
        if (path === "/user") return [200, people.find(({ id }) => id === callers[role])];
        const tail = path.slice(root.length);
        if (tail === "") return [200, { id: ws, name: "Real Workspace", featureSubscriptionType: "ENTERPRISE_YEAR", workspaceSettings: { forceProjects: true }, memberships: [], hourlyRate: null, costRate: null }];
        if (tail === "/users/" + ACCOUNT + "/roles") {
            const same = ({ entities }) => entities[0].id === body.entityId;
            if (method === "POST") account.roles.push({ role: body.role, entities: [{ id: body.entityId }] });
            else account.roles = account.roles.filter((held) => !same(held));
            return [method === "POST" ? 201 : 204, null];
        }
        if (tail === "/users") return [200, structuredClone(people)];
        if (tail === "/scheduling/assignments/all") return role === "owner" || account.roles.length ? [200, records["/scheduling/assignments/recurring"]] : [403, { code: 501, message: "Access Denied" }];
        if (tail === "/time-off/requests") return [200, { count: 0, requests: [] }];
        if (/^\/user\/[^/]+\/time-entries$/.test(tail)) return [200, records["/time-entries"].filter(({ userId }) => tail.includes(userId))];
        if (tail === "/time-entries/status/in-progress") return [200, []];
        if (method === "POST" && /\/projects\/[^/]+\/tasks$/.test(tail)) return [201, { id: hex(next++), ...body }];
        const list = Object.keys(lists).find((path) => tail === path || (tail.startsWith(path + "/") && /^[0-9a-f]{24}(?:$|\/status$)/.test(tail.slice(path.length + 1))));
        if (!list) return [200, []];
        const id = tail.slice(list.length + 1).split("/")[0], record = records[list].find((item) => item.id === id);
        if (id && !record) return [400, { code: 501, message: "gone" }];
        if (!id && method === "GET") return [200, (wrapped[list] ?? ((items) => items))(records[list])];
        if (method === "POST") {
            const made = { id: hex(next++), userId: callers[role], ...body, ...(list.endsWith("recurring") && { projectName: records["/projects"][0].name }) };
            records[list].push(made);
            return [201, list.endsWith("recurring") ? [made] : made];
        }
        if (method === "DELETE") records[list] = records[list].filter((item) => item !== record);
        return [method === "DELETE" ? 204 : 200, record];
    }
    let clock = 0;
    async function send(role, method, path, options = {}) {
        const request = { role, method, path: path.replace(root, "") || "/", body: options.body, held: account.roles.length };
        log.push(request);
        const apply = () => reply(role, method, path, options), [status, data] = (await answer?.(request, apply, log)) ?? apply();
        clock += 2;
        return { status, data: structuredClone(data), headers: new Headers(), sentMs: clock - 1, receivedMs: clock };
    }
    return { send, log, account, left: () => Object.values(records).flat() };
}

/** Runs the script on the workspace, without its lines on the screen. The result has the lines. */
async function run(t, server, options = {}, script = recordManager, folder = mkdtempSync(join(tmpdir(), "zz-manager-"))) {
    const lines = [], out = join(folder, "manager.json");
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    for (const name of ["log", "error"]) t.mock.method(console, name, (line) => lines.push(line));
    let clear, error;
    try { clear = await script({ send: server.send, out, secrets: ["a-secret-key"], pauseMs: 0, locked: () => false, ...options }); } catch (caught) { error = caught; }
    return { clear, error, text: lines.join("\n"), out, folder, journal: existsSync(out + ".made"), read: (name = out) => JSON.parse(readFileSync(name, "utf8")) };
}
const isGrant = ({ method, path }) => method === "POST" && path.endsWith("/roles");
const isTake = ({ method, path }) => method === "DELETE" && path.endsWith("/roles");
const asManager = ({ role, path }) => role === "project_manager" && path !== "/user";

test("the account has the role for its own requests only, and afterwards the workspace is as before", async (t) => {
    const server = workspace(), { log } = server, { clear, error, text, journal, read, out } = await run(t, server);
    assert.equal(error, undefined, error?.stack);
    assert.equal(clear, true, text);
    assert.deepEqual([server.account.roles, server.left(), journal], [[], [], false]);
    const grant = log.findIndex(isGrant), take = log.findIndex(isTake), asked = log.map((request, i) => asManager(request) ? i : -1).filter((i) => i >= 0);
    // The roster comes before the first change, and again between the role and the first request of the account, which reads the plan.
    assert.ok(log.findIndex(({ path }) => path === "/users") < log.findIndex(({ method }) => method !== "GET"));
    assert.deepEqual(log.slice(grant + 1, grant + 3).map(({ role, path }) => [role, path]), [["owner", "/users"], ["project_manager", "/scheduling/assignments/all"]]);
    assert.deepEqual([asked[0], asked.at(-1) < take], [grant + 2, true]);
    assert.ok(log.slice(take).filter(({ path, method }) => path.startsWith("/projects/") && method === "DELETE").length, "the project goes after the role");
    assert.deepEqual(log.filter(({ path }) => path.endsWith("/roles")).map(({ role, path, body }) => [role, path, body.role]), Array(2).fill(["owner", "/users/" + ACCOUNT + "/roles", "PROJECT_MANAGER"]));
    // Its own changes come after all of its reads.
    const firstChange = log.findIndex(({ role, method }) => role === "project_manager" && method === "PUT");
    assert.ok(log.findLastIndex(({ role, method }) => role === "project_manager" && method === "GET") < firstChange);
    t.diagnostic(log.length + " requests");

    const { context, rows } = read(), paging = read(out.replace(".json", "-paging.json"));
    assert.deepEqual([context.roleProof.project_manager.before, context.roleProof.project_manager.during.map(({ role }) => role), context.roleProof.project_manager.plan, context.roleProof.project_manager.after], [[], ["PROJECT_MANAGER"], 200, []]);
    assert.deepEqual(paging.context, context);
    assert.equal(paging.rows.length, 19 * 8);
    assert.ok(paging.rows.every((row) => row.role === "project_manager" && row.case.startsWith("paging.")) && !rows.some((row) => row.case.startsWith("paging.")));
    assert.doesNotMatch(JSON.stringify([context, rows, paging]), /Real |Test Account|zz\.example/);
});

test("the role and the records go also after an error, a stop, a lost answer and a refused plan", async (t) => {
    const cases = {
        "an error": [{ answer: ({ path, role }) => { if (role === "project_manager" && path.startsWith("/time-off/policies/")) throw new Error("broken line"); } }, /broken line/],
        "a role whose answer is lost": [{ answer: (request, apply) => { if (isGrant(request)) { apply(); throw new Error("lost"); } } }, /lost/],
        "a refused role": [{ answer: (request) => isGrant(request) ? [403, { code: 501, message: "Access Denied" }] : undefined }, /did not give the role/],
        "a role that the roster does not show": [{ answer: (request) => isGrant(request) ? [201, null] : undefined }, /incorrect_role_assignment/],
        "a refused plan": [{ answer: ({ role, path }) => role === "project_manager" && path === "/scheduling/assignments/all" ? [403, {}] : undefined }, /does not read the plan/],
        "a record whose answer is lost": [{ answer: ({ role, method, path }, apply) => { if (role === "project_manager" && method === "POST" && path === "/time-entries") { apply(); throw new Error("lost entry"); } } }, /lost entry/],
        "a first removal that fails": [{ answer: (request, apply, log) => { if (isTake(request) && log.filter(isTake).length === 1) throw new Error("no line"); } }, undefined],
    };
    for (const [name, [options, message]] of Object.entries(cases)) {
        const server = workspace(options), { clear, error, text, journal } = await run(t, server);
        if (message) assert.match(error?.message ?? "none", message, name);
        else assert.equal(clear, true, text);
        assert.deepEqual([server.account.roles, server.left(), journal], [[], [], false], name + "\n" + text);
        if (name === "a refused plan") assert.equal(server.log.filter(asManager).length, 1);
    }
    const stop = stopSignal(), signals = ["SIGINT", "SIGTERM", "SIGHUP"];
    t.after(() => signals.forEach((name) => process.removeAllListeners(name)));
    // Ctrl+C while the account asks, and once more while the script takes the role away.
    const server = workspace({ answer: (request) => { if (isTake(request) || (request.role === "project_manager" && request.path === "/holidays")) process.emit("SIGINT"); } });
    const { error } = await run(t, server, { stopped: () => stop.aborted });
    assert.match(error.message, /stopped by a signal/);
    assert.deepEqual([server.account.roles, server.left(), server.log.filter(asManager).at(-1).path], [[], [], "/holidays"]);
});

test("a role that stays is named in a clear line, its project stays, and --clean takes both away", async (t) => {
    let refuse = true;
    const server = workspace({ answer: (request) => refuse && isTake(request) ? [500, { message: "no" }] : undefined }), first = await run(t, server);
    assert.equal(first.clear, false);
    assert.match(first.text, new RegExp("THE ROLE IS STILL THERE: the account " + ACCOUNT + ".*--clean --out "));
    assert.match(first.text, /ROSTER NOT AS BEFORE/);
    assert.equal(server.log.filter(isTake).length, 3);
    const [project, ...others] = server.left();
    assert.deepEqual([project.id, others, first.journal], [server.account.roles[0].entities[0].id, [], true]);
    // Another run must not start over it.
    const again = await run(t, server, {}, recordManager, first.folder);
    assert.match(again.error.message, /Run --clean first/);
    refuse = false;
    const cleaned = await run(t, server, {}, cleanManager, first.folder);
    assert.equal(cleaned.clear, true, cleaned.text);
    assert.deepEqual([server.account.roles, server.left(), cleaned.journal], [[], [], false]);
});

test("nothing changes when the account has a role, somebody changes a setting or a person gets notices", async (t) => {
    for (const [options, more, message] of [[{ roles: [{ role: "TEAM_MANAGER", entities: [] }] }, {}, /has a role already/], [{}, { locked: () => true }, /somebody changes a setting/]]) {
        const server = workspace(options), { error } = await run(t, server, more);
        assert.match(error.message, message);
        assert.deepEqual(server.log.filter(({ method }) => method !== "GET"), []);
    }
});

test("the only role that a run may change is PROJECT_MANAGER of the account on the project of the run", () => {
    const project = hex(1), allowed = { account: ACCOUNT, project }, path = root + "/users/" + ACCOUNT + "/roles", body = { role: "PROJECT_MANAGER", entityId: project };
    for (const method of ["POST", "DELETE"]) roleRequest(method, path, body, allowed);
    for (const [where, what] of [[path.replace(ACCOUNT, OTHER), body], [path, { ...body, role: "WORKSPACE_ADMIN" }], [path, { ...body, entityId: hex(2) }], [path, { ...body, sourceType: "USER_GROUP" }]]) {
        assert.throws(() => roleRequest("POST", where, what, allowed), /may not change that role/);
    }
    assert.throws(() => roleRequest("POST", path, body, { account: ACCOUNT }), /may not change that role/);
});

test("the order of the roster, of the roles and of their entities is no change, and a missing entity is one", () => {
    const [first, second] = [{ id: hex(1), name: "zz-a" }, { id: hex(2), name: "zz-b" }], admin = { role: "WORKSPACE_ADMIN", entities: [] };
    const roster = (entities, reverse) => {
        const people = [{ id: OWNER, status: "ACTIVE", roles: [] }, { id: OTHER, status: "ACTIVE", roles: [{ role: "TEAM_MANAGER", entities }, admin] }];
        return rolesOf(reverse ? people.toReversed().map((person) => ({ ...person, roles: person.roles.toReversed() })) : people);
    };
    assert.deepEqual(roster([second, first], true), roster([first, second]));
    assert.notDeepEqual(roster([first]), roster([first, second]));
    assert.notDeepEqual(roster([first, { ...second, id: hex(3) }]), roster([first, second]));
});

test("a run ends well when the roster comes back in another order, and not when somebody lost an entity", async (t) => {
    const entities = [{ id: hex(1) }, { id: hex(2) }];
    for (const [later, clear] of [[entities.toReversed(), true], [[entities[0]], false]]) {
        const server = workspace({ answer: ({ path }, apply, log) => {
            if (path !== "/users") return undefined;
            const [status, people] = apply();
            people.find(({ id }) => id === OTHER).roles[0].entities = log.some(isTake) ? later : entities;
            return [status, people];
        } }), result = await run(t, server);
        assert.equal(result.clear, clear, result.text);
        assert.match(result.text, clear ? /roster as before/ : /ROSTER NOT AS BEFORE/);
    }
});
