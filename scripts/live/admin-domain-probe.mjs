#!/usr/bin/env node
// Measures the answers of the user, workspace, webhook, scheduling and entity change operations that the older
// recordings left out or stored without their text: out-of-range pages, unknown record types, unknown people,
// webhook inputs and unpublished assignments. Developer workspace only. It invites nobody, changes no person and
// publishes no schedule: a write on a person names an ID that nobody holds, or a body that Clockify refuses.
// Every webhook points to a host that cannot exist, and every record is named zz-tw-admin-… and removed again.
//
// Usage: node scripts/live/admin-domain-probe.mjs --part <reads|webhooks|scheduling|series|changes> --out <file>
import { writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";
import { roleKeys } from "../sealed/live-walk.mjs";
import { createSession, evidenceText, DEVELOPER_WORKSPACE } from "./developer-recording.mjs";
import { redactor } from "./invoice-units-probe.mjs";
import { sorted } from "./write-refusals-probe.mjs";

const UNKNOWN = "0123456789abcdef01234567";
const plainText = /^(?:[A-Z][A-Z0-9_]*|\d{4}-\d\d-\d\d(?:T[\d:.]+Z)?|[a-f0-9]{24}|zz-[\w-]*|https:\/\/example\.invalid\/[\w-]*|PT[\dHMS]+|#[0-9A-Fa-f]{6}|)$/;
/** Keeps IDs, enums, instants, amounts and the probe's own names. Any other text of a success is masked. */
const masked = value => Array.isArray(value) ? value.map(masked) : value && typeof value === "object" ?
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, ["authToken", "email", "profilePicture", "userImage"].includes(key) ||
        (/name$/i.test(key) && !/^zz-/.test(item ?? "zz-")) ? "redacted" : masked(item)])) :
    typeof value === "string" && !plainText.test(value) ? "redacted" : value;

async function main() {
    const { values } = parseArgs({ options: { part: { type: "string" }, out: { type: "string" } } });
    const part = { reads, webhooks, scheduling, series, changes }[values.part];
    if (!part || !values.out) throw new Error("usage: --part <reads|webhooks|scheduling|series|changes> --out <file>");
    const keys = roleKeys();
    const session = createSession({ key: keys.owner, feature: "admin-domain", quiet: true });
    const redact = redactor(DEVELOPER_WORKSPACE), rows = [];
    redact(DEVELOPER_WORKSPACE);
    async function call(name, role, method, tail, body, keep = 3) {
        const actor = session.as(role, keys[role]);
        const send = () => body === undefined && method === "GET" ? actor.get(tail) : actor.send(method, tail, body);
        await wait(250);
        let reply;
        try {
            reply = await send();
        } catch (error) {
            if (!/ 429$/.test(error.message)) throw error;
            await wait(30_000);
            reply = await send();
        }
        const { operationId, path, lastPage } = session.cassette().rows.at(-1);
        const { status, data } = reply, url = new URL("https://x.invalid/workspaces/" + DEVELOPER_WORKSPACE + tail);
        const response = status < 300 ? masked(Array.isArray(data) ? data.slice(0, keep) : data) : data && { code: data.code ?? null, message: data.message ?? null };
        rows.push(redact({ case: name, operationId, method, path, status, role,
            request: { path: url.pathname, ...(url.search && { query: Object.fromEntries(url.searchParams) }), ...(body !== undefined && { body }) },
            response, ...(Array.isArray(data) && { count: data.length }), ...(lastPage !== undefined && { lastPage }) }));
        console.info(name, role, status, status < 300 ? "" : JSON.stringify(response)?.slice(0, 200));
        return reply;
    }
    const workspace = async () => {
        const { status, data } = await session.get("");
        if (status !== 200 || data?.id !== DEVELOPER_WORKSPACE) throw new Error("unexpected_workspace");
        return data;
    };
    const before = await workspace();
    let failure;
    try {
        await part(call);
    } catch (error) {
        failure = error;
    }
    const after = await workspace();
    const settings = sorted(before.workspaceSettings);
    const run = { description: "Answers of the " + values.part + " operations of the admin domain (scripts/live/admin-domain-probe.mjs) " +
        "on developer.clockify.me, each row with the role of its API key. No person was invited or changed and no schedule was published. " +
        "Every record made was removed. In a success, text other than IDs, enums, instants and the probe's own names is masked as redacted, " +
        "and a list keeps its first rows and its count.",
        environment: "developer", recordedAt: new Date().toISOString(), producer: "scripts/live/admin-domain-probe.mjs",
        context: { role: "owner", plan: String(before.featureSubscriptionType).split("_")[0], tokenType: "apiKey",
            workspaceSettings: redact(settings) },
        workspaceSettings: { unchanged: JSON.stringify(settings) === JSON.stringify(sorted(after.workspaceSettings)) }, rows };
    writeFileSync(values.out, evidenceText(run, Object.values(keys)));
    if (failure) throw failure;
}

const window = "start=2099-03-01T00:00:00Z&end=2099-03-31T00:00:00Z";
async function reads(call) {
    const { data: self } = await call("users.roles", "owner", "GET", "/users?include-roles=true&page-size=200", undefined, 200);
    const person = self[0].id;
    for (const size of ["0", "-1", "abc"]) await call("users.size", "owner", "GET", "/users?page-size=" + size);
    for (const page of ["0", "-1"]) await call("users.page", "owner", "GET", "/users?page-size=1&page=" + page);
    await call("users.status", "owner", "GET", "/users?status=BOGUS");
    for (const pageSize of [0, -1]) await call("filter.size", "owner", "POST", "/users/info", { pageSize });
    await call("filter.page", "owner", "POST", "/users/info", { page: 0, pageSize: 1 });
    await call("filter.status", "owner", "POST", "/users/info", { status: "BOGUS" });
    for (const role of ["owner", "member"]) await call("managers.unknown", role, "GET", `/users/${UNKNOWN}/managers`);
    for (const size of ["0", "-1"]) await call("managers.size", "owner", "GET", `/users/${person}/managers?page-size=${size}`);
    const changes = "/entities/", at = "&start=2026-12-01T00:00:00Z&end=2026-12-02T00:00:00Z";
    for (const kind of ["created", "updated", "deleted"]) {
        await call("changes.type", "owner", "GET", `${changes}${kind}?type=EXPENSE${at}`);
        await call("changes.no-type", "owner", "GET", `${changes}${kind}?limit=5${at}`);
        await call("changes.limit", "owner", "GET", `${changes}${kind}?type=PROJECTS&limit=0${at}`);
        await call("changes.limit", "owner", "GET", `${changes}${kind}?type=PROJECTS&limit=-1${at}`);
        await call("changes.type", "member", "GET", `${changes}${kind}?type=EXPENSE${at}`);
    }
    await call("changes.no-start", "owner", "GET", `${changes}created?type=PROJECTS&end=2026-12-02T00:00:00Z`);
    await call("changes.no-end", "owner", "GET", `${changes}created?type=PROJECTS&start=2026-12-01T00:00:00Z`);
    await call("changes.page", "owner", "GET", `${changes}created?type=PROJECTS&page=0&limit=1${at}`);
    await call("changes.member-limit", "member", "GET", `${changes}created?type=PROJECTS&limit=0${at}`);
    for (const type of ["CLIENTS", "TAGS", "TASKS", "TIME_ENTRY"]) await call("changes.shape", "owner", "GET",
        `${changes}created?type=${type}&limit=1&start=2026-11-01T00:00:00Z&end=2026-12-20T00:00:00Z`);
    for (const type of ["PROJECTS", "CLIENTS", "TAGS", "TASKS", "TIME_ENTRY"]) for (const kind of ["updated", "deleted"]) {
        await call("changes.shape", "owner", "GET", `${changes}${kind}?type=${type}&limit=1&start=2026-12-19T00:00:00Z&end=2026-12-22T00:00:00Z`);
    }
    for (const role of ["owner", "project_manager", "team_manager", "member"]) {
        await call("schedule.list", role, "GET", "/scheduling/assignments/all?" + window);
        await call("capacity.unknown", role, "GET", `/scheduling/assignments/users/${UNKNOWN}/totals?${window}`);
        await call("on-project.unknown", role, "GET", `/scheduling/assignments/projects/totals/${UNKNOWN}?${window}`);
    }
    for (const [name, query] of [["no-start", "end=2099-03-31T00:00:00Z"], ["no-end", "start=2099-03-01T00:00:00Z"], ["size-0", window + "&page-size=0"],
        ["page-0", window + "&page=0"], ["reversed", "start=2099-03-31T00:00:00Z&end=2099-03-01T00:00:00Z"]]) {
        await call("schedule.list." + name, "owner", "GET", "/scheduling/assignments/all?" + query);
        await call("schedule.totals." + name, "owner", "GET", "/scheduling/assignments/projects/totals?" + query);
        await call("schedule.capacity." + name, "owner", "GET", `/scheduling/assignments/users/${person}/totals?${query}`);
    }
    for (const [name, body] of [["empty", {}], ["no-end", { start: "2099-03-01T00:00:00Z" }],
        ["size-0", { start: "2099-03-01T00:00:00Z", end: "2099-03-31T00:00:00Z", pageSize: 0 }]]) {
        await call("schedule.per-project." + name, "owner", "POST", "/scheduling/assignments/projects/totals", body);
        await call("schedule.users." + name, "owner", "POST", "/scheduling/assignments/user-filter/totals", body);
    }
    // Refused by their body, or on an ID that nobody holds.
    for (const role of ["owner", "member"]) {
        await call("people.role-unknown-user", role, "POST", `/users/${UNKNOWN}/roles`, { role: "PROJECT_MANAGER", entityId: UNKNOWN });
        await call("people.role-invalid", role, "POST", `/users/${UNKNOWN}/roles`, { role: "BOGUS", entityId: UNKNOWN });
        await call("people.remove-role-unknown-user", role, "DELETE", `/users/${UNKNOWN}/roles`, { role: "PROJECT_MANAGER", entityId: UNKNOWN });
        await call("people.status-unknown-user", role, "PUT", `/users/${UNKNOWN}`, { status: "INACTIVE" });
        await call("people.status-invalid", role, "PUT", `/users/${UNKNOWN}`, { status: "BOGUS" });
        await call("people.rate-unknown-user", role, "PUT", `/users/${UNKNOWN}/hourly-rate`, { amount: 0 });
        await call("people.cost-unknown-user", role, "PUT", `/users/${UNKNOWN}/cost-rate`, { amount: 0 });
        await call("people.invite-empty", role, "POST", "/users?send-email=false", {});
        await call("webhooks.addon-unknown", role, "GET", `/addons/${UNKNOWN}/webhooks`);
    }
}

async function webhooks(call) {
    const made = [];
    const hook = (name, extra = {}) => ({ name: "zz-tw-admin-" + name, url: "https://example.invalid/zz-tw-admin", webhookEvent: "NEW_TAG",
        triggerSourceType: "WORKSPACE_ID", triggerSource: [DEVELOPER_WORKSPACE], ...extra });
    const create = async (name, body) => {
        const reply = await call(name, "owner", "POST", "/webhooks", body);
        if (reply.data?.id && reply.status < 300) made.push(reply.data.id);
        return reply;
    };
    try {
        const first = (await create("create", hook("a"))).data;
        const at = "/webhooks/" + first.id;
        await create("create.empty-source", hook("b", { triggerSource: [] }));
        await create("create.other-source", hook("c", { webhookEvent: "NEW_TASK", triggerSourceType: "PROJECT_ID", triggerSource: [UNKNOWN] }));
        await create("create.name-1", { ...hook("d"), name: "z" });
        await create("create.name-31", { ...hook("d"), name: "zz-tw-admin-" + "x".repeat(19) });
        await create("create.name-blank", { ...hook("d"), name: " " });
        await create("create.name-null", { ...hook("d"), name: null });
        await create("create.http-url", hook("e", { url: "http://example.invalid/zz-tw-admin" }));
        await create("create.bad-url", hook("f", { url: "zz-not-a-url" }));
        await create("create.bad-event", hook("g", { webhookEvent: "BOGUS" }));
        await create("create.bad-type", hook("h", { triggerSourceType: "BOGUS" }));
        await create("create.duplicate", hook("a"));
        await call("list", "owner", "GET", "/webhooks?type=USER_CREATED");
        await call("update.same", "owner", "PUT", at, hook("a"));
        await call("update.other-event", "owner", "PUT", at, hook("a2", { webhookEvent: "NEW_CLIENT" }));
        await call("update.taken-name", "owner", "PUT", at, hook("b"));
        await call("update.unknown", "owner", "PUT", "/webhooks/" + UNKNOWN, hook("z"));
        await call("update.unknown", "member", "PUT", "/webhooks/" + UNKNOWN, hook("z"));
        await call("token", "owner", "PATCH", at + "/token");
        for (const [name, tail] of [["size-0", "?size=0"], ["size-negative", "?size=-1"], ["page-negative", "?page=-1"], ["page-1", "?page=1"], ["none", ""]]) {
            await call("logs." + name, "owner", "POST", at + "/logs" + tail, {});
            await call("statuses." + name, "owner", "GET", at + "/statuses" + tail);
        }
        await call("logs.unknown", "owner", "POST", `/webhooks/${UNKNOWN}/logs`, {});
        await call("statuses.unknown", "owner", "GET", `/webhooks/${UNKNOWN}/statuses`);
        await call("logs.status-invalid", "owner", "POST", at + "/logs", { status: "BOGUS" });
        await call("logs.reversed", "owner", "POST", at + "/logs", { from: "2026-12-20T00:00:00Z", to: "2026-12-01T00:00:00Z" });
    } finally {
        for (const id of made) await call("cleanup", "owner", "DELETE", "/webhooks/" + id);
        for (const id of made) await call("gone", "owner", "GET", "/webhooks/" + id);
    }
}

const seen = "/scheduling/assignments/all?start=2099-06-01T00:00:00Z&end=2099-08-01T00:00:00Z&page-size=200";
const at = id => "/scheduling/assignments/recurring/" + id;
/** Runs `steps` with a new project and the assignment fields of the owner on it. It removes the project and its assignments. */
async function onProject(call, steps) {
    let project;
    const { data: users } = await call("roster", "owner", "GET", "/users?include-roles=true&page-size=200", undefined, 200);
    const owner = users.find(user => user.roles?.some(row => row.role === "OWNER" || row.role === "WORKSPACE_OWN"))?.id ?? users[0].id;
    const create = (name, body) => call(name, "owner", "POST", "/scheduling/assignments/recurring", body);
    try {
        project = (await call("project", "owner", "POST", "/projects", { name: "zz-tw-admin-" + Date.now(), isPublic: true, billable: true })).data.id;
        await steps({ create, body: { userId: owner, projectId: project, start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z", hoursPerDay: 2 } });
    } finally {
        const { data: left } = await call("left", "owner", "GET", seen, undefined, 50);
        for (const row of left.filter(item => item.projectId === project)) {
            await call("cleanup", "owner", "DELETE", "/scheduling/assignments/recurring/" + row.id + "?seriesUpdateOption=THIS_ONE");
        }
        const { data: rest } = await call("gone", "owner", "GET", seen, undefined, 50);
        if (rest.some(item => item.projectId === project)) console.error("An assignment remains on the probe's project.");
        if (project) {
            const { data: current } = await call("project.read", "owner", "GET", "/projects/" + project);
            await call("project.archive", "owner", "PUT", "/projects/" + project, { name: current.name, archived: true });
            await call("project.delete", "owner", "DELETE", "/projects/" + project);
            await call("project.gone", "owner", "GET", "/projects/" + project);
        }
    }
}

async function scheduling(call) {
    await onProject(call, async ({ create, body }) => {
        const { userId: owner, projectId: project } = body;
        const task = (await call("task", "owner", "POST", `/projects/${project}/tasks`, { name: "zz-tw-admin-task" })).data.id;
        const one = (await create("create.least", body)).data[0].id;
        await create("create.full", { ...body, start: "2099-06-20T00:00:00Z", end: "2099-06-23T00:00:00Z", taskId: task, note: "zz-note",
            startTime: "10:00", includeNonWorkingDays: true, billable: false, recurringAssignment: { repeat: false, weeks: 1 } });
        await create("create.weekend", { ...body, start: "2099-06-26T00:00:00Z", end: "2099-06-29T00:00:00Z", hoursPerDay: 1 });
        const series = (await create("create.series", { ...body, start: "2099-07-06T00:00:00Z", end: "2099-07-07T00:00:00Z",
            recurringAssignment: { repeat: true, weeks: 3 } })).data;
        for (const [name, extra] of [["unknown-user", { userId: UNKNOWN }], ["unknown-project", { projectId: UNKNOWN }], ["unknown-task", { taskId: UNKNOWN }],
            ["reversed", { start: body.end, end: body.start }], ["hours-negative", { hoursPerDay: -1 }], ["hours-25", { hoursPerDay: 25 }]]) {
            await create("create." + name, { ...body, ...extra });
        }
        for (const field of Object.keys(body)) await create("create.no-" + field, Object.fromEntries(Object.entries(body).filter(([key]) => key !== field)));
        await call("list", "owner", "GET", seen, undefined, 20);
        await call("on-project", "owner", "GET", `/scheduling/assignments/projects/totals/${project}?start=2099-06-14T00:00:00Z&end=2099-07-01T00:00:00Z`);
        await call("on-project", "owner", "GET", `/scheduling/assignments/projects/totals/${project}?start=2098-06-14T00:00:00Z&end=2098-06-24T00:00:00Z`);
        await call("per-project", "owner", "POST", "/scheduling/assignments/projects/totals", { start: "2099-06-14T00:00:00Z", end: "2099-07-01T00:00:00Z" });
        await call("project-totals", "owner", "GET", "/scheduling/assignments/projects/totals?start=2099-06-14T00:00:00Z&end=2099-07-01T00:00:00Z");
        await call("capacity", "owner", "GET", `/scheduling/assignments/users/${owner}/totals?start=2099-06-12T00:00:00Z&end=2099-07-01T00:00:00Z`);
        await call("capacity", "member", "GET", `/scheduling/assignments/users/${owner}/totals?start=2099-06-12T00:00:00Z&end=2099-07-01T00:00:00Z`);
        const span = { start: "2099-06-15T00:00:00Z", end: "2099-06-18T00:00:00Z" };
        await call("update.least", "owner", "PATCH", at(one), span);
        await call("update.one", "owner", "PATCH", at(series[1].id), { start: "2099-07-13T00:00:00Z", end: "2099-07-14T00:00:00Z", hoursPerDay: 4, seriesUpdateOption: "THIS_ONE" });
        await call("list", "owner", "GET", seen, undefined, 20);
        await call("update.following", "owner", "PATCH", at(series[1].id), { start: "2099-07-13T00:00:00Z", end: "2099-07-14T00:00:00Z", hoursPerDay: 5, seriesUpdateOption: "THIS_AND_FOLLOWING" });
        await call("list", "owner", "GET", seen, undefined, 20);
        await call("update.unknown", "owner", "PATCH", at(UNKNOWN), { ...span, hoursPerDay: 1 });
        await call("copy.unknown", "owner", "POST", `/scheduling/assignments/${UNKNOWN}/copy`, { userId: owner });
        await call("series.unknown", "owner", "PUT", "/scheduling/assignments/series/" + UNKNOWN, { repeat: true, weeks: 1 });
        await call("series.longer", "owner", "PUT", "/scheduling/assignments/series/" + one, { repeat: true, weeks: 2 });
        for (const [name, extra] of [["shorter", { repeat: true, weeks: 1 }], ["no-repeat", { weeks: 3 }], ["no-weeks", { repeat: true }], ["empty", {}],
            ["frequency", { frequency: "WEEKLY", interval: 1, recurringEndType: "AFTER_OCCURRENCES", occurrences: 2 }], ["repeat-false", { repeat: false, weeks: 1 }]]) {
            await call("series." + name, "owner", "PUT", "/scheduling/assignments/series/" + one, extra);
        }
        await call("copy", "owner", "POST", `/scheduling/assignments/${one}/copy`, { userId: owner, seriesUpdateOption: "ALL" });
        await call("list", "owner", "GET", seen, undefined, 20);
        await call("delete.following", "owner", "DELETE", at(series[1].id) + "?seriesUpdateOption=THIS_AND_FOLLOWING");
        await call("delete.least", "owner", "DELETE", at(one));
        await call("list", "owner", "GET", seen, undefined, 20);
    });
}

/** What a change of one assignment does to the others of its series. Each series ends with the removal of its rows one by one. */
async function series(call) {
    await onProject(call, async ({ create, body }) => {
        const week = { ...body, end: body.start, recurringAssignment: { repeat: true, weeks: 3 } };
        const remove = async (name, rows, option = "THIS_ONE") => {
            for (const { id } of rows) await call(name, "owner", "DELETE", at(id) + "?seriesUpdateOption=" + option);
        };
        const plain = (await create("remove.create", week)).data;
        await remove("remove", plain);
        const middle = (await create("one.create", week)).data;
        await call("one.update", "owner", "PATCH", at(middle[1].id), { start: "2099-06-22T00:00:00Z", end: "2099-06-22T00:00:00Z", hoursPerDay: 4, seriesUpdateOption: "THIS_ONE" });
        await remove("one.remove", [middle[2], middle[0], middle[1]]);
        const following = (await create("following.create", week)).data;
        await call("following.update", "owner", "PATCH", at(following[1].id), { start: "2099-06-23T00:00:00Z", end: "2099-06-23T00:00:00Z", hoursPerDay: 4,
            seriesUpdateOption: "THIS_AND_FOLLOWING" });
        await call("following.list", "owner", "GET", seen, undefined, 20);
        await remove("following.remove", [following[2], following[1], following[0]]);
        const cut = (await create("cut.create", week)).data;
        await remove("cut.following", [cut[1]], "THIS_AND_FOLLOWING");
        await remove("cut.remove", [cut[0]]);
    });
}

/** One tag through its life, with the three change lists of the last hour after each step. */
async function changes(call) {
    const start = new Date(Date.now() - 3_600_000).toISOString().slice(0, 19) + "Z";
    const lists = async step => {
        const query = `?type=TAGS&limit=200&start=${start}&end=${new Date(Date.now() + 60_000).toISOString().slice(0, 19)}Z`;
        for (const kind of ["created", "updated", "deleted"]) await call(step, "owner", "GET", `/entities/${kind}${query}`, undefined, 200);
    };
    const name = "zz-tw-admin-" + Date.now();
    const { data: { id } } = await call("create", "owner", "POST", "/tags", { name });
    try {
        await lists("after-create");
        await call("update", "owner", "PUT", "/tags/" + id, { name: name + "-b" });
        await lists("after-update");
        await wait(90_000);
        await lists("after-update-90s");
    } finally {
        await call("delete", "owner", "DELETE", "/tags/" + id);
    }
    await lists("after-delete");
    await wait(90_000);
    await lists("after-delete-90s");
    await call("gone", "owner", "GET", "/tags/" + id);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
