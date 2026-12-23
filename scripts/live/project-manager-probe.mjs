#!/usr/bin/env node
// Records what Clockify answers a project manager, with whole replies like whole-reply-probe.mjs. Nobody in the developer
// workspace has that role, so the run gives it to the test account of CLOCKIFY_PROJECT_MANAGER_API_KEY and takes it away again.
//
//   ~/clockify-platform/.local/live.sh node scripts/live/project-manager-probe.mjs --out <recording.json>
//       Writes the recording, and <recording>-paging.json with the page sizes of the lists. Commit the second one as reads-*-paging.json: a live-* file
//       has whole replies.
//   ~/clockify-platform/.local/live.sh node scripts/live/project-manager-probe.mjs --clean --out <recording.json>
//       Takes back what an interrupted run left: it reads <recording.json>.made, which the run writes before each change.
//
// The order: the roster shows that the account has no role; the owner makes the records; the owner gives the role on the
// project of the run; the roster and a read of the plan with 200 confirm it; the account sends its requests, reads first. At the end,
// also after an error, SIGINT, SIGTERM or SIGHUP, the owner takes the role away first, then the script removes the records, and
// the roster must be as before. The project stays while the role is still there, because the role is taken away by project.
// The only role that the script gives or takes is PROJECT_MANAGER, of this account, on the project of the run (roleRequest).
// `context.roleProof` holds the roles of the account before, during and after the run.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { roleKeys, stopSignal } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE as ws } from "./developer-recording.mjs";
import { verifyActorRole } from "./elevation.mjs";
import { orderedSettings, pageSummary } from "./reads-probe.mjs";
import { personMask } from "./report-surface-probe.mjs";
import { HOURS, LOCK, PAGE, noNotices, nowPlus, oneOf, span } from "./whole-reply-helpers.mjs";
import { policyBody, scope } from "./whole-reply-leave.mjs";
import { bucketOf, clean, leftovers, ratesOf, recordingText, remove, sender, session } from "./whole-reply-probe.mjs";

const ACTOR = "project_manager", ROLE = "PROJECT_MANAGER", PRODUCER = "scripts/live/project-manager-probe.mjs";
/** Longer than the 30 seconds that the sender waits after a 429. A request that ends here is not sent again. */
const ANSWER_MS = 45_000;
const ok = (status) => status >= 200 && status < 300;
const at = (tail) => "/workspaces/" + ws + tail;
const YEARS = { start: "2023-01-01T00:00:00Z", end: "2026-12-31T23:59:59Z" };
const WEEK = { start: "2099-10-05T00:00:00Z", end: "2099-10-09T23:59:59Z" };

/** Throws for a change of a role that the owner of the workspace did not allow. */
export function roleRequest(method, path, body, { account, project }) {
    if (method === "GET" || !/\/roles(?:$|\/|\?)/.test(path)) return;
    const allowed = account && project && ["POST", "DELETE"].includes(method) && path === at("/users/" + account + "/roles") &&
        isDeepStrictEqual(body, { role: ROLE, entityId: project });
    if (!allowed) throw new Error("this run may not change that role: " + method + " " + path);
}

/** The lists whose page sizes were measured with a key that had no role: size is the name of the parameter. */
const lists = ({ account, project, policy }) => [
    ["tags", "/tags"], ["groups", "/user-groups"], ["categories", "/expenses/categories", { envelope: "categories" }], ["tasks", "/projects/" + project + "/tasks"],
    ["entries", "/user/" + account + "/time-entries"], ["clients", "/clients"], ["projects", "/projects"], ["users", "/users"], ["policies", "/time-off/policies"],
    ["expenses", "/expenses", { envelope: "expenses.expenses" }], ["running", "/time-entries/status/in-progress"], ["templates", "/templates"],
    ["balances-of-policy", "/time-off/balance/policy/" + policy], ["balances-of-person", "/time-off/balance/user/" + account],
    ["capacity", "/scheduling/assignments/users/" + account + "/totals", { base: YEARS }], ["shared-reports", "/shared-reports", { size: "pageSize", envelope: "reports" }],
    ["users-info", "/users/info", { post: true }], ["time-off-requests", "/time-off/requests", { post: true, envelope: "requests" }],
    ["capacity-of-people", "/scheduling/assignments/user-filter/totals", { post: true, base: YEARS }],
];
const pages = { bare: {}, first: { page: 1, size: 1 }, second: { page: 2, size: 1 }, largest: { size: 5000 }, above: { size: 5001 }, small: { size: 200 }, "above-small": { size: 201 }, past: { page: 1000, size: 50 } };

/** Each list with each page size. The rows keep the count and the first ID. They come back in the order of the list, whatever answers first. */
async function pageSizes({ call }, ids) {
    const requests = lists(ids).flatMap(([label, tail, { post = false, base = {}, envelope, size: named = post ? "pageSize" : "page-size" } = {}]) =>
        Object.entries(pages).map(([step, { page, size }]) => {
            const value = (number) => post ? number : String(number);
            const input = { ...base, ...(page && { page: value(page) }), ...(size && { [named]: value(size) }) };
            return () => call(ACTOR, "paging." + label + "." + step, post ? "POST" : "GET", tail, { ...(post ? { body: input } : Object.keys(input).length && { query: input }), all: true, keep: (data) => pageSummary(data, envelope) });
        }));
    // The reads do not depend on each other. The sender starts them at most every 12 ms.
    const answers = [];
    while (requests.length) answers.push(...await Promise.all(requests.splice(0, 8).map((ask) => ask())));
    return answers.map(({ row }) => row);
}

/** The records of the owner. The account gets the role on the project. */
async function fixtures({ call, make, name, users, quiet }) {
    const account = users[ACTOR], person = { ...oneOf(account), statuses: undefined };
    const planned = await quiet("owner", "GET", "/scheduling/assignments/all", { query: { ...PAGE, ...WEEK } });
    if (!ok(planned.status) || planned.data.length) throw new Error("the week of the plan is not empty");
    const client = await make("client", "owner", "client", { name: name("client") }), group = await make("group", "owner", "group", { name: name("group") });
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true, clientId: client.id }), inProject = "/projects/" + project.id;
    const joined = await call("owner", "project.join", "POST", inProject + "/memberships", { body: { userIds: [account], remove: false } });
    if (!ok(joined.status)) throw new Error("the account did not join the project: " + joined.status);
    const task = (label, more) => make("task", "owner", "task." + label, { name: name(label), ...more }, { tail: inProject + "/tasks" });
    const tasks = { plain: await task("plain"), assigned: await task("assigned", { assigneeIds: [account] }), grouped: await task("grouped", { userGroupIds: [group.id] }) };
    await make("field", "owner", "field", { name: name("field"), type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    const category = await make("category", "owner", "category", { name: name("category") });
    const policy = await make("policy", "owner", "policy.own", policyBody({ name, users: {} }, "own", scope(account)));
    const foreign = await make("policy", "owner", "policy.other", policyBody({ name, users: {} }, "other", scope(users.owner)));
    await make("holiday", "owner", "holiday", { name: name("holiday"), datePeriod: { startDate: "2027-09-08", endDate: "2027-09-08" }, occursAnnually: false, users: person, userGroups: oneOf() });
    return { client, group, project, tasks, category, policy, foreign };
}

/** What the account asks while it has the role. */
async function questions(run, { client, group, project, tasks, category, policy, foreign }) {
    const { call, make, name, users } = run, account = users[ACTOR], inProject = "/projects/" + project.id;
    const get = (label, tail, query, all = false) => call(ACTOR, label, "GET", tail, { query, all });
    const capacity = { ...WEEK, page: 1, pageSize: 50 }, assignments = "/scheduling/assignments";
    const plan = async (state) => {
        await get("plan." + state + ".list", assignments + "/all", { ...PAGE, ...WEEK });
        await call(ACTOR, "plan." + state + ".people", "POST", assignments + "/user-filter/totals", { body: capacity, all: true });
        await get("plan." + state + ".own", assignments + "/users/" + account + "/totals", WEEK);
        await get("plan." + state + ".project", assignments + "/projects/totals/" + project.id, WEEK);
        await get("plan." + state + ".projects", assignments + "/projects/totals", { ...PAGE, ...WEEK });
    };
    await get("holidays", "/holidays");
    await get("holidays.period", "/holidays/in-period", { "assigned-to": account, start: "2027-09-01T00:00:00Z", end: "2027-09-30T23:59:59Z" });
    await get("policies", "/time-off/policies", PAGE);
    await get("policy.own", "/time-off/policies/" + policy.id);
    await get("policy.other", "/time-off/policies/" + foreign.id);
    await get("balances.of-policy", "/time-off/balance/policy/" + policy.id, PAGE);
    await get("balances.of-person", "/time-off/balance/user/" + account, PAGE);
    await get("tasks", inProject + "/tasks", PAGE);
    for (const [label, { id }] of Object.entries(tasks)) await get("task." + label, inProject + "/tasks/" + id);
    await get("workspace", "", undefined, true);
    await get("project", inProject);
    await get("projects", "/projects", { ...PAGE, name: name("") });
    await get("clients", "/clients", { ...PAGE, name: name("") });
    await get("client", "/clients/" + client.id);
    await get("users", "/users", PAGE, true);
    await call(ACTOR, "users.info", "POST", "/users/info", { body: { page: 1, pageSize: 200 }, all: true });
    await get("fields", "/custom-fields");
    await get("fields.of-project", inProject + "/custom-fields");
    await get("categories", "/expenses/categories", { ...PAGE, name: name("") });
    await get("templates", "/templates", PAGE);
    await get("changes.created", "/entities/created", { type: "PROJECTS", ...YEARS });
    await plan("empty");
    for (const [label, userId] of [["account", account], ["owner", users.owner]]) {
        await make("assignment", "owner", "assignment." + label, { userId, projectId: project.id, start: WEEK.start, end: "2099-10-06T23:59:59Z", hoursPerDay: 2, includeNonWorkingDays: false, published: false });
    }
    await plan("draft");
    await call("owner", "plan.publish", "PUT", assignments + "/publish", { body: { ...WEEK, notifyUsers: false, userFilter: { ...oneOf(account, users.owner), status: "ACTIVE" } } });
    await plan("published");

    const work = { projectId: project.id, taskId: tasks.assigned.id, billable: true };
    const entry = await make("entry", ACTOR, "entry.create", { ...span("2025-04-05T09:00:00Z", HOURS), description: name("entry"), ...work });
    await get("entry", "/time-entries/" + entry.id);
    await call(ACTOR, "entries.batch", "POST", "/time-entries/batch", { body: { timeEntryIds: [entry.id] } });
    await make("entry", ACTOR, "timer.create", { start: nowPlus(0), description: name("timer"), ...work });
    await get("entries.running", "/time-entries/status/in-progress", PAGE);
    await get("entries.of-person", "/user/" + account + "/time-entries", { ...PAGE, description: name("") });
    const expense = await make("expense", ACTOR, "expense.create", { amount: 10, categoryId: category.id, date: "2030-01-10T00:00:00Z", projectId: project.id, billable: false, userId: account });
    await get("expense", "/expenses/" + expense.id);
    await get("expenses", "/expenses", PAGE);
    const paging = await pageSizes(run, { account, project: project.id, policy: policy.id });

    // The account's own changes. The owner reads the task after each.
    const target = inProject + "/tasks/" + tasks.plain.id;
    for (const [label, change] of Object.entries({ name: {}, "assignee-self": { assigneeIds: [account] }, "assignee-owner": { assigneeIds: [users.owner] }, "assignees-two": { assigneeIds: [account, users.owner] },
        "assignees-none": { assigneeIds: [] }, estimate: { estimate: "PT1H" }, "estimate-and-assignee": { estimate: "PT2H", assigneeIds: [account] }, budget: { budgetEstimate: 5000 }, group: { userGroupIds: [group.id] } })) {
        await call(ACTOR, "change." + label, "PUT", target, { body: { name: tasks.plain.name, ...change } });
        await call("owner", "change." + label + ".read", "GET", target);
    }
    const own = await call(ACTOR, "change.create", "POST", inProject + "/tasks", { body: { name: name("own"), assigneeIds: [account], estimate: "PT1H" } });
    if (ok(own.status)) run.claim("task", own.data.id, name("own"));
    return paging;
}

/** What the roster says of each person, in one order: Clockify gives the roles, the people and the entities of a role in any order. */
export const rolesOf = (roster) => orderedSettings(roster.map(({ id, status, roles }) => ({ id, status, roles })));

/** The owner's view of the workspace, and what takes the changes of a run back. */
function keeper(ask) {
    const roster = async () => {
        const { status, data } = await ask("owner", "GET", at("/users"), { query: { ...PAGE, "include-roles": "true" } });
        if (!ok(status) || !Array.isArray(data) || data.some(({ roles }) => !Array.isArray(roles))) throw new Error("the roster answered " + status);
        return data;
    };
    /** Takes the role away until the roster shows it gone, three times at most. An answer that got lost says nothing, so only the roster counts. */
    async function takeRole({ userId, projectId }, pauseMs) {
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                await ask("owner", "DELETE", at("/users/" + userId + "/roles"), { body: { role: ROLE, entityId: projectId } });
            } catch (error) { console.error("take the role away, attempt " + attempt + ": " + error.message); }
            try {
                const account = (await roster()).find(({ id }) => id === userId);
                if (account && !account.roles.length) return true;
            } catch (error) { console.error("read the roster, attempt " + attempt + ": " + error.message); }
            await wait(pauseMs);
        }
        return false;
    }
    /** Removes the records, the newest first, and then those with the name of this run whose ID never came back. The result is every zz- record that is left. */
    async function removeRecords(records, isOwn, keep) {
        const drop = async (list) => {
            for (const record of list.filter(({ id }) => id !== keep)) {
                try { await remove(ask, [record]); } catch (error) { console.error("remove the " + record.kind + " " + record.id + ": " + error.message); }
            }
        };
        await drop(records.toReversed());
        const found = await leftovers(ask);
        if (!found.some(isOwn)) return found;
        await drop(found.filter(isOwn));
        return leftovers(ask);
    }
    return { roster, takeRole, removeRecords };
}

/** Sends a request without a wait for the settings lock. It ends after `answerMs`, and refuses a change of a role that `allowed` does not name. */
const asker = (send, allowed, answerMs) => (role, method, path, options = {}) => {
    roleRequest(method, path, options.body, allowed);
    return send(role, method, path, { ...options, holdsLock: true, signal: AbortSignal.timeout(answerMs) });
};

const stuck = ({ userId, projectId }, out) => "THE ROLE IS STILL THERE: the account " + userId + " may have " + ROLE + " on the project " + projectId +
    ". The project stays until the role is gone. Run this again now: node " + PRODUCER + " --clean --out " + out;

/**
 * One run. `send` is a sender of whole-reply-probe.mjs, and `stopped` says whether somebody asked the run to stop. It resolves to whether
 * everything is as before, and throws the failure of a request after the clean-up. A run that fails before its first change changes nothing.
 */
export async function recordManager({ send, out, secrets, stopped = () => false, locked = () => existsSync(LOCK), pauseMs = 1_000, answerMs = ANSWER_MS }) {
    const allowed = { account: undefined, project: undefined }, journal = out + ".made";
    if (existsSync(journal)) throw new Error(journal + " is there: an earlier run did not take everything back. Run --clean first");
    if (locked()) throw new Error("somebody changes a setting of the workspace (" + LOCK + "): nothing was changed");
    /** A request that no stop holds up: the clean-up uses it. */
    const ask = asker(send, allowed, answerMs);
    const go = async (...request) => {
        if (stopped()) throw new Error("stopped by a signal");
        return ask(...request);
    };
    const { roster, takeRole, removeRecords } = keeper(ask);
    const workspace = async () => {
        const { data } = await ask("owner", "GET", at(""));
        if (data?.id !== ws) throw new Error("the owner's key does not open the developer workspace");
        return data;
    };
    const before = await workspace(), people = await roster(), users = {};
    for (const [role, held] of [["owner", "owner"], [ACTOR, "member"]]) {
        const { data } = await ask(role, "GET", "/user");
        try { verifyActorRole(people, data?.id, held); } catch { throw new Error(role === ACTOR ? "the test account has a role already or is not in the roster: nothing was changed" : "the owner's key is not the owner's"); }
        users[role] = data.id;
    }
    noNotices(people);
    const running = (await ask("owner", "GET", at("/time-entries/status/in-progress"), { query: PAGE })).data;
    if (running.some(({ userId }) => userId === users[ACTOR])) throw new Error("the test account has a running timer: nothing was changed");

    allowed.account = users[ACTOR];
    const zones = Object.fromEntries(Object.entries(users).map(([role, user]) => [role, people.find(({ id }) => id === user).settings?.timeZone]));
    const run = session({ send: go, users, zones, stamp: Date.now().toString(36), journal, roster: people }), proof = { before: [] };
    let failure, grant, paging = [];
    try {
        const records = await fixtures(run);
        grant = { userId: users[ACTOR], projectId: records.project.id };
        allowed.project = grant.projectId;
        appendFileSync(journal, JSON.stringify({ kind: "role", ...grant }) + "\n"); // before the request, because its answer can get lost
        const given = await run.call("owner", "role.give", "POST", "/users/" + grant.userId + "/roles", { body: { role: ROLE, entityId: grant.projectId } });
        if (!ok(given.status)) throw new Error("Clockify did not give the role: " + given.status);
        const seen = await run.call("owner", "role.roster", "GET", "/users", { query: { ...PAGE, "include-roles": "true" }, all: true, keep: (list) => list.filter(({ id }) => id === grant.userId) });
        verifyActorRole(seen.data, grant.userId, ACTOR);
        proof.during = seen.data.find(({ id }) => id === grant.userId).roles;
        const plan = await run.call(ACTOR, "role.plan", "GET", "/scheduling/assignments/all", { query: { ...PAGE, ...WEEK } });
        if (plan.status !== 200) throw new Error("the account does not read the plan: " + plan.status);
        proof.plan = plan.status;
        paging = await questions(run, records);
    } catch (error) {
        failure = error;
    }
    const roleGone = !grant || await takeRole(grant, pauseMs);
    if (!roleGone) console.error(stuck(grant, out));
    let left, after, people2;
    try {
        const own = new Set(run.made.map(({ id }) => id)), mine = run.name("");
        left = await removeRecords(run.made, ({ id, name }) => own.has(id) || Boolean(name?.startsWith(mine)), roleGone ? undefined : grant.projectId);
        [after, people2] = [await workspace(), await roster()];
    } catch (error) { console.error("THE CLEAN-UP IS NOT CONFIRMED: " + error.message + ". Run --clean --out " + out); }
    proof.after = people2?.find(({ id }) => id === users[ACTOR])?.roles;
    const sameRoles = Boolean(people2) && isDeepStrictEqual(rolesOf(people), rolesOf(people2)), sameSettings = Boolean(after) && isDeepStrictEqual(orderedSettings(before.workspaceSettings), orderedSettings(after.workspaceSettings));
    const clear = roleGone && left?.length === 0 && sameRoles && sameSettings;
    console.log([run.rows.length + " rows", run.made.length + " records made", !left ? "RECORDS NOT READ BACK" : left.length ? "LEFT: " + left.map(({ kind, id }) => kind + " " + id).join(", ") : "none left",
        sameRoles ? "roster as before" : "ROSTER NOT AS BEFORE", sameSettings ? "settings unchanged" : "SETTINGS NOT CONFIRMED"].join(", "));
    if (roleGone && left?.length === 0) rmSync(journal, { force: true });
    write(run, { out, secrets, before, people, users, zones, proof, paging });
    if (failure) throw failure;
    return clear;
}

function write(run, { out, secrets, before, people, users, zones, proof, paging }) {
    const places = paging.map((row) => run.rows.indexOf(row)), { redact, recordedAt, rows } = run.finish({ mask: personMask(people), workspaceName: before.name });
    const settings = clean(redact(before.workspaceSettings), new Set());
    const context = { plan: String(before.featureSubscriptionType).split("_")[0], tokenType: "apiKey", workspaceSettings: settings, callers: redact(users), roleProof: { [ACTOR]: clean(redact(proof), new Set()) }, timeZones: zones,
        idBuckets: Object.fromEntries(people.map(({ id }) => [redact(id), bucketOf(id)])), rates: { workspace: ratesOf(before), ...Object.fromEntries(Object.entries(users).map(([role, user]) => [role, ratesOf(before.memberships.find(({ userId }) => userId === user) ?? {})])) } };
    const head = (what) => ({ description: what + " Recorded by " + PRODUCER + ". The run gave the test account the role project manager on its own project and took it away at the end: context.roleProof has the roles of the account in the roster before, during and after. " +
        "IDs, people and foreign text are replaced, and a list leaves out the records that the run did not make (dropped, foreignFields). Every record was removed.", environment: "developer", recordedAt, producer: PRODUCER, context });
    writeFileSync(out, recordingText(head("What Clockify answers a project manager: whole replies to the reads, and the manager's own changes of a task."), rows.filter((_, i) => !places.includes(i)), secrets));
    if (places.length) writeFileSync(out.replace(/\.json$/, "-paging.json"), recordingText(head("The page sizes of the lists for a project manager: each row keeps the count of the rows and the first ID."), places.map((i) => rows[i]), secrets));
}

/** Takes back what the journal of an interrupted run names. */
export async function cleanManager({ send, out, pauseMs = 1_000, answerMs = ANSWER_MS }) {
    const journal = out + ".made";
    if (!existsSync(journal)) throw new Error("there is no " + journal + ": no run left anything");
    const lines = readFileSync(journal, "utf8").trim().split("\n").map((line) => JSON.parse(line)), role = lines.find(({ kind }) => kind === "role"), records = lines.filter(({ kind }) => kind !== "role");
    const { takeRole, removeRecords } = keeper(asker(send, { account: role?.userId, project: role?.projectId }, answerMs));
    const roleGone = !role || await takeRole(role, pauseMs);
    if (!roleGone) console.error(stuck(role, out));
    const own = new Set(records.map(({ id }) => id)), left = await removeRecords(records, ({ id }) => own.has(id), roleGone ? undefined : role.projectId);
    console.log((roleGone ? "the role is gone" : "THE ROLE IS STILL THERE") + ", " + (left.length ? "LEFT: " + left.map(({ kind, id }) => kind + " " + id).join(", ") : "none left"));
    if (roleGone && !left.length) rmSync(journal);
    return roleGone && !left.length;
}

async function main() {
    const { values: { out, clean: cleaning } } = parseArgs({ options: { out: { type: "string" }, clean: { type: "boolean" } } });
    if (!out?.endsWith(".json")) throw new Error("usage: --out <recording.json> [--clean]");
    const keys = roleKeys(), stop = stopSignal();
    if (!keys.owner || !keys[ACTOR]) throw new Error("the key of the owner or of the project manager is missing");
    const send = sender(keys);
    const clear = cleaning ? await cleanManager({ send, out }) : await recordManager({ send, out, secrets: Object.values(keys), stopped: () => stop.aborted });
    process.exitCode = clear ? 0 : 1;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
