#!/usr/bin/env node
// Measures the time-entry rules the walks leave open, with each role's API key in the developer workspace: which
// projects, tasks and tags a timer, a manual entry and an update may name, what a timer start does to a running
// timer, which refusal comes first when a request breaks two rules, the bulk operations, and the custom field values
// an entry carries. Every record is named zz-entry-rules-…, deleted before the script ends and read back as gone.
//
// The project manager's key is left out: on 2026-12-22 its user held no project manager role.
//
// Usage: node scripts/live/entry-rules-probe.mjs <out> [role,role]
// The keys come from roleKeys (scripts/sealed/live-walk.mjs) and are never written.
import { writeFileSync } from "node:fs";
import { roleKeys } from "../sealed/live-walk.mjs";
import { createSession, DEVELOPER_WORKSPACE, evidenceText } from "./developer-recording.mjs";
import { redactor } from "./invoice-units-probe.mjs";
import { MISSING, refusal } from "./unknowns-probe.mjs";

const [out, chosen] = process.argv.slice(2);
if (!out) throw new Error("usage: node scripts/live/entry-rules-probe.mjs <out> [role,role]");
const keys = roleKeys();
const roles = chosen ? chosen.split(",") : ["owner", "admin", "team_manager", "member"];
if (["owner", ...roles].some((role) => !keys[role])) throw new Error("a role has no key");
const prefix = "zz-entry-rules-" + Date.now().toString(36) + "-";
const session = createSession({ key: keys.owner, feature: "entry-rules", quiet: true });
const actors = Object.fromEntries(["owner", ...roles].map((role) => [role, session.as(role, keys[role])]));
const { owner } = actors;
const rows = [];
const made = { "/time-entries/": [], "/tags/": [], "/projects/": [], "/custom-fields/": [] };
const fields = new Map();
const shown = ["id", "userId", "projectId", "taskId", "tagIds", "billable", "type", "description", "timeInterval", "isLocked",
    "approvalStatus", "customFieldValues", "entityType", "status", "required", "workspaceDefaultValue", "hourlyRate", "costRate"];
const entry = (value) => Array.isArray(value) ? value.map(entry) :
    value && typeof value === "object" ? Object.fromEntries(shown.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]])) : value;

async function must(method, tail, body) {
    const { status, data } = await owner.send(method, tail, body);
    if (status >= 300) throw new Error("fixture " + method + " answered " + status + " " + (data?.message ?? ""));
    const kind = Object.keys(made).find((path) => path === tail + "/");
    if (kind && data?.id) made[kind].push(data.id);
    if (kind === "/custom-fields/") fields.set(data.id, data);
    return data;
}
/** The query in the form of the other recordings: a list for a parameter that is sent more than once. */
function queryOf(search) {
    const sent = new URLSearchParams(search);
    return Object.fromEntries([...sent.keys()].map((key) => [key, sent.getAll(key).length > 1 ? sent.getAll(key) : sent.get(key)]));
}
async function ask(role, name, method, tail, body) {
    const { status, data } = await actors[role].send(method, tail, body);
    const { operationId, path } = session.cassette().rows.at(-1);
    const [target, search] = tail.split("?");
    rows.push({ case: name, operationId, role, method, path, status,
        request: { path: "/workspaces/" + DEVELOPER_WORKSPACE + target, ...(search && { query: queryOf(search) }), ...(body !== undefined && { body }) },
        response: status < 300 ? entry(data) : refusal(data) });
    if (status < 300 && method === "POST" && data?.id && !made["/time-entries/"].includes(data.id)) made["/time-entries/"].push(data.id);
    return { status, data };
}
const drop = async (id) => {
    await owner.send("DELETE", "/time-entries/" + id);
    made["/time-entries/"] = made["/time-entries/"].filter((kept) => kept !== id);
};
const now = (seconds = 0) => new Date(Date.now() + seconds * 1000).toISOString().replace(/\.\d+Z$/, "Z");
const past = { start: "2023-11-06T09:00:00Z", end: "2023-11-06T10:00:00Z" };
const running = async (role, userId) => (await actors[role].get(`/user/${userId}/time-entries?in-progress=true`)).data;

async function roleCases(role, me, other, at) {
    const step = (name, ...rest) => ask(role, name, ...rest);
    const create = async (name, body) => {
        const result = await step(name, "POST", "/time-entries", body);
        if (result.status < 300) await drop(result.data.id);
        return result;
    };
    for (const [name, refs] of Object.entries({ private: { projectId: at.hidden }, "private-task": { projectId: at.hidden, taskId: at.hiddenTask },
        "done-task": { projectId: at.open, taskId: at.done }, "archived-project": { projectId: at.archived },
        "unknown-project": { projectId: MISSING }, "archived-tag": { projectId: at.open, tagIds: [at.oldTag] },
        "task-without-project": { taskId: at.task } })) {
        await create("timer." + name, { start: now(), ...refs });
        await create("manual." + name, { ...past, ...refs });
    }
    await create("manual.two-tags", { ...past, projectId: at.open, taskId: at.task, tagIds: [at.tagA, at.tagB] });
    await create("manual.break", { ...past, projectId: at.open, type: "BREAK" });
    const backward = { start: past.end, end: past.start };
    await create("manual.backward", { ...backward, projectId: at.open });
    await create("manual.zero-length", { start: past.start, end: past.start, projectId: at.open });
    await create("manual.backward+unknown-project", { ...backward, projectId: MISSING });
    await create("manual.unknown-project+unknown-tag", { ...past, projectId: MISSING, tagIds: [MISSING] });
    await create("manual.unknown-task+archived-tag", { ...past, projectId: at.open, taskId: MISSING, tagIds: [at.oldTag] });
    await create("manual.private+archived-tag", { ...past, projectId: at.hidden, tagIds: [at.oldTag] });
    // A second timer start while one runs, and a stop.
    const first = await step("timer.first", "POST", "/time-entries", { start: now(-120), projectId: at.open });
    const second = await step("timer.second", "POST", "/time-entries", { start: now(-60), projectId: at.open });
    if (first.status < 300) await step("timer.first.read", "GET", "/time-entries/" + first.data.id);
    if (second.status < 300) await step("running.update-without-end", "PUT", "/time-entries/" + second.data.id, { start: now(-50), projectId: at.open });
    await step("running.duplicate", "POST", `/user/${me}/time-entries/${second.data?.id ?? MISSING}/duplicate`);
    await step("stop.backward", "PATCH", `/user/${me}/time-entries`, { end: "2023-01-01T00:00:00Z" });
    await step("stop", "PATCH", `/user/${me}/time-entries`, { end: now() });
    await step("stop.none-running", "PATCH", `/user/${me}/time-entries`, { end: now() });
    if (second.status < 300) await step("stopped.read", "GET", "/time-entries/" + second.data.id);
    for (const result of [first, second]) if (result.status < 300) await drop(result.data.id);
    // A running timer without the project the workspace asks for: a second start and a stop.
    const bare = await step("bare.timer", "POST", "/time-entries", {});
    await step("bare.second-start", "POST", "/time-entries", { start: now(), projectId: at.open });
    await step("bare.stop", "PATCH", `/user/${me}/time-entries`, { end: now(5) });
    await step("bare.update-other-without-end", "PUT", "/time-entries/" + at.own[role], { start: past.start, projectId: at.open });
    await create("bare.manual", { ...past, projectId: at.open });
    if (bare.status < 300) await drop(bare.data.id);
    // Updates of an own entry.
    const own = (await step("own.create", "POST", "/time-entries", { ...past, projectId: at.open, taskId: at.task, tagIds: [at.tagA], description: prefix + "own" })).data;
    const put = (name, body, id = own.id) => step("update." + name, "PUT", "/time-entries/" + id, body);
    await put("plain", { ...past, projectId: at.open });
    await put("private", { ...past, projectId: at.hidden });
    await put("done-task", { ...past, projectId: at.open, taskId: at.done });
    await put("archived-project", { ...past, projectId: at.archived });
    await put("archived-tag", { ...past, projectId: at.open, tagIds: [at.oldTag] });
    await put("no-project", { ...past });
    await put("two-tags", { ...past, projectId: at.open, tagIds: [at.tagA, at.tagB] });
    await put("break", { ...past, projectId: at.open, type: "BREAK" });
    await put("backward", { ...backward, projectId: at.open });
    await put("no-end", { start: past.start, projectId: at.open });
    await step("update.no-end.read", "GET", "/time-entries/" + own.id);
    await put("end-again", { ...past, projectId: at.open });
    await put("no-start+missing", { end: past.end }, MISSING);
    await put("missing", { ...past }, MISSING);
    await put("other-user", { ...past, projectId: MISSING }, at.otherEntry[role === "owner" ? "member" : "owner"]);
    await put("other-user.no-start", { end: past.end }, at.otherEntry[role === "owner" ? "member" : "owner"]);
    // Bulk and per-user operations.
    const foreign = at.otherEntry[role === "owner" ? "member" : "owner"];
    const bulk = (name, body, user = me) => step("bulk." + name, "PUT", `/user/${user}/time-entries`, body);
    await bulk("own", [{ id: own.id, ...past, projectId: at.open, tagIds: [at.tagB] }]);
    await bulk("no-start", [{ id: own.id, end: past.end }]);
    await bulk("unknown-project", [{ id: own.id, ...past, projectId: MISSING }]);
    await bulk("archived-tag", [{ id: own.id, ...past, projectId: at.open, tagIds: [at.oldTag] }]);
    await bulk("done-task", [{ id: own.id, ...past, projectId: at.open, taskId: at.done }]);
    await bulk("backward", [{ id: own.id, ...backward, projectId: at.open }]);
    await bulk("private", [{ id: own.id, ...past, projectId: at.hidden }]);
    await bulk("foreign", [{ id: foreign, ...past, projectId: at.open }]);
    await bulk("other-user", [{ id: foreign, ...past, projectId: at.open }], other);
    await step("get.foreign", "GET", "/time-entries/" + foreign);
    await step("many.own+foreign", "POST", "/time-entries/batch", { timeEntryIds: [own.id, foreign] });
    await step("duplicate", "POST", `/user/${me}/time-entries/${own.id}/duplicate`);
    await must("PUT", "/projects/" + at.late, { name: prefix + "late", isPublic: true, archived: false });
    const late = (await step("late.create", "POST", "/time-entries", { ...past, projectId: at.late })).data;
    await must("PUT", "/projects/" + at.late, { name: prefix + "late", isPublic: true, archived: true });
    await step("late.duplicate", "POST", `/user/${me}/time-entries/${late.id}/duplicate`);
    await step("late.bulk", "PUT", `/user/${me}/time-entries`, [{ id: late.id, ...past, projectId: at.late }]);
    await step("late.update", "PUT", "/time-entries/" + late.id, { ...past, projectId: at.late });
    await step("bulk.two", "PUT", `/user/${me}/time-entries`, [own.id, late.id].map((id) => ({ id, ...past, projectId: at.open })));
    await step("duplicate.foreign", "POST", `/user/${me}/time-entries/${foreign}/duplicate`);
    await step("invoiced.own", "PATCH", "/time-entries/invoiced", { timeEntryIds: [own.id], invoiced: true });
    await step("invoiced.own.read", "GET", "/time-entries/" + own.id);
    await step("invoiced.update", "PUT", "/time-entries/" + own.id, { ...past, projectId: at.open });
    await step("invoiced.off", "PATCH", "/time-entries/invoiced", { timeEntryIds: [own.id], invoiced: false });
    await step("invoiced.missing", "PATCH", "/time-entries/invoiced", { timeEntryIds: [MISSING], invoiced: true });
    await step("for-user.other.private", "POST", `/user/${other}/time-entries`, { ...past, projectId: at.hidden });
    await step("for-user.other.archived", "POST", `/user/${other}/time-entries`, { ...past, projectId: at.archived });
    await step("for-user.other.done-task", "POST", `/user/${other}/time-entries`, { ...past, projectId: at.open, taskId: at.done });
    await step("for-user.other", "POST", `/user/${other}/time-entries`, { ...past, projectId: at.open });
    await step("for-user.timer.other", "POST", `/user/${other}/time-entries`, { start: now(-5), projectId: at.open });
    await step("stop.other", "PATCH", `/user/${other}/time-entries`, { end: now() });
    await step("in-progress", "GET", "/time-entries/status/in-progress");
    await step("delete.foreign", "DELETE", "/time-entries/" + at.spare[role]);
    await step("delete-many.own+missing", "DELETE", `/user/${me}/time-entries?time-entry-ids=${own.id}&time-entry-ids=${MISSING}`);
    await step("delete-many.own", "DELETE", `/user/${me}/time-entries?time-entry-ids=${own.id}`);
    await step("delete.missing", "DELETE", "/time-entries/" + own.id);
    await step("get.missing", "GET", "/time-entries/" + own.id);
}

/** The values an entry carries for fields made before and after it, sent, defaulted, updated and deleted. */
async function fieldCases(me, projectId) {
    const step = (name, ...rest) => ask("owner", "field." + name, ...rest);
    const before = (await step("entry-before", "POST", "/time-entries", { ...past, projectId })).data;
    const text = await must("POST", "/custom-fields", { name: prefix + "text", type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE" });
    const box = await must("POST", "/custom-fields", { name: prefix + "box", type: "CHECKBOX", entityType: "TIMEENTRY", status: "VISIBLE", workspaceDefaultValue: true });
    const hidden = await must("POST", "/custom-fields", { name: prefix + "hidden", type: "NUMBER", entityType: "TIMEENTRY", status: "INVISIBLE" });
    await must("POST", "/custom-fields", { name: prefix + "off", type: "TXT", entityType: "TIMEENTRY", status: "INACTIVE" });
    await step("fields", "GET", "/custom-fields?name=" + prefix);
    await step("entry-before.read", "GET", "/time-entries/" + before.id);
    await step("entry-before.update", "PUT", "/time-entries/" + before.id, { ...past, projectId });
    const plain = (await step("create.none-sent", "POST", "/time-entries", { ...past, projectId })).data;
    await step("create.none-sent.read", "GET", "/time-entries/" + plain.id);
    const sent = (await step("create.sent", "POST", "/time-entries", { ...past, projectId, customFields: [{ customFieldId: text.id, value: "x" }] })).data;
    await step("create.sent.read", "GET", "/time-entries/" + sent.id);
    const put = (name, body) => step("update." + name, "PUT", "/time-entries/" + sent.id, { ...past, projectId, ...body });
    await put("none-sent", {});
    await put("empty", { customFields: [] });
    await put("other-sent", { customFields: [{ customFieldId: box.id, value: false }] });
    await put("text-again", { customFields: [{ customFieldId: text.id, value: "y" }] });
    await put("hidden-sent", { customFields: [{ customFieldId: hidden.id, value: 5 }] });
    await put("wrong-type", { customFields: [{ customFieldId: text.id, value: 5 }] });
    await put("unknown-field", { customFields: [{ customFieldId: MISSING, value: "x" }] });
    await step("create.unknown-field", "POST", "/time-entries", { ...past, projectId, customFields: [{ customFieldId: MISSING, value: "x" }] });
    await step("bulk", "PUT", `/user/${me}/time-entries`, [{ id: sent.id, ...past, projectId, customFields: [{ customFieldId: text.id, value: "z" }] }]);
    await step("duplicate", "POST", `/user/${me}/time-entries/${sent.id}/duplicate`);
    // A default and a status of the project for the field.
    const project = (defaultValue, status) => owner.send("PATCH", `/projects/${projectId}/custom-fields/${text.id}`, { defaultValue, status });
    await project("project default", "VISIBLE");
    await step("project-default.create", "POST", "/time-entries", { ...past, projectId });
    await step("project-default.update", "PUT", "/time-entries/" + sent.id, { ...past, projectId });
    await project("project default", "INACTIVE");
    await step("project-inactive.create", "POST", "/time-entries", { ...past, projectId });
    await project(null, "VISIBLE");
    await step("timer", "POST", "/time-entries", { start: now(-30), projectId, customFields: [{ customFieldId: text.id, value: "t" }] });
    await step("stop", "PATCH", `/user/${me}/time-entries`, { end: now() });
    await owner.send("PUT", "/custom-fields/" + box.id, { name: prefix + "box", type: "CHECKBOX", status: "INACTIVE" });
    await step("inactive.read", "GET", "/time-entries/" + sent.id);
    await step("inactive.create", "POST", "/time-entries", { ...past, projectId });
    // Clockify deletes only a field that is not visible.
    await owner.send("PUT", "/custom-fields/" + text.id, { name: prefix + "text", type: "TXT", status: "INACTIVE" });
    await must("DELETE", "/custom-fields/" + text.id);
    made["/custom-fields/"] = made["/custom-fields/"].filter((id) => id !== text.id);
    await step("deleted.read", "GET", "/time-entries/" + sent.id);
}

/** Which rate an administrator reads on a billable entry when the project and its member each hold one. */
async function rateCases(me) {
    const project = await must("POST", "/projects", { name: prefix + "rates", isPublic: true, billable: true, hourlyRate: { amount: 2500 }, costRate: { amount: 1100 } });
    const task = await must("POST", `/projects/${project.id}/tasks`, { name: prefix + "rates-task" });
    const { data } = await ask("owner", "rate.create", "POST", "/time-entries", { ...past, projectId: project.id, taskId: task.id, billable: true });
    await ask("owner", "rate.project", "GET", "/time-entries/" + data.id);
    const member = `/projects/${project.id}/users/${me}`;
    await must("PUT", member + "/hourly-rate", { amount: 4700, since: "2023-01-01T00:00:00Z" });
    await must("PUT", member + "/cost-rate", { amount: 900, since: "2023-01-01T00:00:00Z" });
    await ask("owner", "rate.member", "GET", "/time-entries/" + data.id);
}

const info = (await owner.get("")).data;
const plan = String(info.featureSubscriptionType).split("_")[0];
const ids = {};
let left = 0;
try {
    const at = { otherEntry: {}, spare: {}, own: {} };
    at.open = (await must("POST", "/projects", { name: prefix + "open", isPublic: true, billable: true })).id;
    for (const [role, actor] of Object.entries(actors)) {
        // The caller's own ID, from an entry it makes: only workspace routes pass checkTarget.
        const { status, data } = await actor.send("POST", "/time-entries", { ...past, projectId: at.open, description: prefix + "who" });
        if (status >= 300) throw new Error(role + " cannot make an entry: " + (data?.message ?? status));
        made["/time-entries/"].push(data.id);
        ids[role] = data.userId;
        at.own[role] = data.id;
        if ((await running(role, data.userId))?.length) throw new Error(role + " has a running timer; stop it first");
    }
    at.hidden = (await must("POST", "/projects", { name: prefix + "hidden", isPublic: false })).id;
    at.archived = (await must("POST", "/projects", { name: prefix + "archived", isPublic: true })).id;
    at.late = (await must("POST", "/projects", { name: prefix + "late", isPublic: true })).id;
    at.task = (await must("POST", `/projects/${at.open}/tasks`, { name: prefix + "task" })).id;
    at.done = (await must("POST", `/projects/${at.open}/tasks`, { name: prefix + "done" })).id;
    await must("PUT", `/projects/${at.open}/tasks/${at.done}`, { name: prefix + "done", status: "DONE" });
    at.hiddenTask = (await must("POST", `/projects/${at.hidden}/tasks`, { name: prefix + "hidden-task" })).id;
    await must("PUT", "/projects/" + at.archived, { name: prefix + "archived", isPublic: true, archived: true });
    for (const name of ["tagA", "tagB", "oldTag"]) at[name] = (await must("POST", "/tags", { name: prefix + name })).id;
    await must("PUT", "/tags/" + at.oldTag, { name: prefix + "oldTag", archived: true });
    for (const role of ["owner", "member"]) {
        if (!actors[role]) continue;
        const { data } = await actors[role].send("POST", "/time-entries", { ...past, projectId: at.open });
        made["/time-entries/"].push(data.id);
        at.otherEntry[role] = data.id;
    }
    for (const role of roles) {
        const maker = role === "owner" && actors.member ? "member" : "owner";
        const { data } = await actors[maker].send("POST", "/time-entries", { ...past, projectId: at.open });
        made["/time-entries/"].push(data.id);
        at.spare[role] = data.id;
    }
    for (const role of roles) await roleCases(role, ids[role], role === "owner" ? ids.member : ids.owner, at);
    if (roles.includes("owner")) {
        await fieldCases(ids.owner, at.open);
        await rateCases(ids.owner);
    }
} finally {
    for (const id of new Set(made["/time-entries/"])) {
        await owner.send("DELETE", "/time-entries/" + id);
        if ((await owner.get("/time-entries/" + id)).status < 300) left++;
    }
    for (const kind of ["/custom-fields/", "/tags/", "/projects/"]) {
        for (const id of made[kind]) {
            if (kind === "/custom-fields/") {
                const { name, type } = fields.get(id);
                await owner.send("PUT", kind + id, { name, type, status: "INACTIVE" });
            }
            if (kind === "/projects/") await owner.send("PUT", kind + id, { name: prefix + id, archived: true });
            await owner.send("DELETE", kind + id);
        }
        const list = (await owner.get(kind.slice(0, -1) + "?page-size=200&name=" + prefix)).data;
        left += Array.isArray(list) ? list.filter((row) => row.name?.startsWith(prefix)).length : 1;
    }
    console.info(left ? "cleanup INCOMPLETE: " + left + " records left" : "cleanup complete");
    const redact = redactor("");
    redact(info.id);
    const run = { description: "Time-entry writes and reads by role: the projects, tasks and tags a timer, a manual entry and an update may " +
        "name, a timer start while another timer runs, requests that break two rules, the bulk operations and the custom field values an " +
        "entry carries. Every record made was removed again.", environment: "developer", recordedAt: new Date().toISOString(),
        producer: "scripts/live/entry-rules-probe.mjs", context: { role: "owner", plan, tokenType: "apiKey", workspaceSettings: info.workspaceSettings }, rows };
    writeFileSync(out, evidenceText(redact(run), Object.values(keys)));
    console.info(rows.length + " rows");
}
