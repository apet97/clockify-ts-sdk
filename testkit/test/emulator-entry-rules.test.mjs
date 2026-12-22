// The twin against spec/evidence/recordings/entry-rules-2026-12-22.json: each recorded request, in order and with the
// recorded role, gets the recorded status and message, and the recorded facts of each entry in the reply.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createClockifyEmulator } from "../emulator.mjs";

const { rows, context } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/entry-rules-2026-12-22.json", import.meta.url), "utf8"));
const row = (name, role = "owner") => rows.find(item => item.case === name && item.role === role);
const body = (name, role) => row(name, role).request.body;
const tail = (name, role) => row(name, role).request.path.split("/").at(-1);
const idIn = /\b0{12}[0-9a-f]{12}\b/g;
const missing = body("manual.unknown-project").projectId;
const open = body("manual.done-task").projectId, hidden = body("manual.private").projectId, archived = body("manual.archived-project").projectId;
const past = { start: "2023-11-06T09:00:00Z", end: "2023-11-06T10:00:00Z", duration: "PT1H" };
// Made and deleted between two recorded rows.
const dropped = name => /^(timer\.(?!first|second)|manual\.|bare\.manual)/.test(name);
// Clockify names the user or the workspace in this message at random (spec/evidence/recordings/write-errors-repeat.json).
const message = value => value?.replace(/^(Time entry with ID \S+ doesn't belong to) (User|Workspace)$/, "$1 either");

/** The parts of an entry that the write rules decide. Tag lists show null or [] by role; the other tests hold that. */
function facts(entry) {
    if (Array.isArray(entry)) return entry.map(facts).sort((a, b) => (a.id < b.id ? -1 : 1));
    const { id, projectId, taskId, tagIds, type, description, timeInterval, customFieldValues = [] } = entry;
    const { start, end, duration } = timeInterval;
    return { id, projectId, taskId, tagIds: tagIds ?? [], type, description, start, end, duration,
        fields: Object.fromEntries(customFieldValues.map(item => [item.customFieldId, [item.name, item.type, item.value, item.timeEntryId]])) };
}

/** One role's workspace before its first recorded request, and the send of one recorded row. */
async function stage(role) {
    const first = row("timer.private", role).response;
    const other = row(role === "owner" ? "get.foreign" : "timer.private", role === "owner" ? role : "owner").response.userId;
    const project = (id, more) => ({ id, name: "zz-" + id, public: true, archived: false, billable: true, memberships: [], ...more });
    const e = createClockifyEmulator({ rateLimit: false, plan: context.plan, settings: context.workspaceSettings, seed: {
        projects: [project(open), project(hidden, { public: false }), project(archived, { archived: true }), project(body("late.create", role).projectId)],
        tasks: [["manual.done-task", "DONE"], ["own.create", "ACTIVE"], ["manual.private-task", "ACTIVE"]].map(([name, status]) =>
            ({ id: body(name).taskId, projectId: body(name).projectId, name, status })),
        tags: [...body("manual.two-tags").tagIds, ...body("manual.archived-tag").tagIds].map((id, at) => ({ id, name: "zz-" + at, archived: at === 2 })),
        customFields: first.customFieldValues.map(({ customFieldId: id, name, type, value }) =>
            ({ id, name, type, entityType: "TIMEENTRY", status: "VISIBLE", required: false, workspaceDefaultValue: value })),
    } });
    const actor = role === "owner" ? e : e.asRole(role);
    const ids = new Map([["000000000000000000000001", e.workspaceId], [first.userId, actor.userId], [other, role === "owner" ? e.fixtures.otherUserId : e.userId], [missing, "f".repeat(24)]]);
    const local = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value).replace(idIn, id => ids.get(id) ?? id));
    const held = (id, userId) => ({ id, userId, projectId: open, taskId: null, tagIds: [], billable: false, type: "REGULAR", description: "",
        timeInterval: past, isLocked: false, customFieldValues: first.customFieldValues.map(item => ({ ...item, timeEntryId: id })) });
    e.state.entries.push(...[[tail("bare.update-other-without-end", role), first.userId], [body("bulk.foreign", role)[0].id, other],
        [tail("delete.foreign", role), other]].map(([id, userId]) => held(id, local(userId))));
    const send = async (recorded) => {
        const { method, request } = recorded;
        const sent = local(request.body);
        const query = new URLSearchParams(Object.entries(local(request.query) ?? {}).flatMap(([key, value]) => [value].flat().map(item => [key, item])));
        const response = await actor.fetch(local(request.path) + (query.size ? "?" + query : ""), {
            method, ...(sent && { body: JSON.stringify(sent), headers: { "Content-Type": "application/json" } }) });
        const text = await response.text();
        const reply = text ? JSON.parse(text) : null;
        if (response.ok && reply?.id && !ids.has(recorded.response?.id)) ids.set(recorded.response.id, reply.id);
        return { status: response.status, reply };
    };
    const drop = id => { e.state.entries = e.state.entries.filter(entry => entry.id !== local(id)); };
    return { e, send, drop, local };
}

async function replay(role, wanted, before) {
    const s = await stage(role);
    const differences = [];
    for (const recorded of rows.filter(item => item.role === role && wanted(item.case))) {
        const { case: name, status, response } = recorded;
        await before(name, s);
        const got = await s.send(recorded);
        const expected = s.local(response);
        const seen = got.status >= 400 ? [got.status, message(got.reply?.message)] : [got.status, got.reply && facts(got.reply)];
        // The workspace held the running timer of another person, which this seed does not have.
        const want = status >= 400 ? [status, message(expected?.message)] : [status, name === "in-progress" ? [] : expected && facts(expected)];
        try {
            assert.deepEqual(seen, want);
        } catch {
            differences.push({ name, seen: JSON.stringify(seen), want: JSON.stringify(want) });
        }
        if (dropped(name) && status < 300) s.drop(response.id);
    }
    return differences;
}

for (const role of ["owner", "admin", "team_manager", "member"]) {
    test(`the twin answers each recorded entry request of the ${role} as Clockify did`, async () => {
        const late = body("late.create", role).projectId;
        // The recorded clock shows where Clockify set a time by itself: the end of a replaced timer and the start of a bare one.
        const clock = { "timer.second": row("timer.first.read", role).response.timeInterval.end, "bare.timer": row("bare.timer", role).response.timeInterval.start };
        assert.deepEqual(await replay(role, name => !/^(field|rate)\./.test(name), async (name, { e, drop }) => {
            if (clock[name]) await e.advance(Date.parse(clock[name]) - e.now());
            if (name === "bare.timer") for (const made of ["timer.first", "timer.second"]) drop(row(made, role).response.id);
            if (name === "own.create") drop(row("bare.timer", role).response.id);
            if (name === "late.duplicate") e.state.projects.find(item => item.id === late).archived = true;
        }), []);
    });
}

test("an entry holds the custom field values that Clockify stored on its last write", async () => {
    const [text, box, off, hidden] = row("field.fields").response;
    const names = Object.fromEntries(row("field.create.none-sent").response.customFieldValues.map(item => [item.customFieldId, item.name]));
    const text0 = { ...text, name: names[text.id] };
    const field = (e, { id }) => e.state.customFields.find(item => item.id === id);
    const project = (e, status, value) => { field(e, text).projectDefaultValues = value ? [{ projectId: open, status, value }] : []; };
    const before = {
        "field.fields": ({ e }) => e.state.customFields.push(text0, { ...box, name: names[box.id] }, { ...off, name: "off" }, { ...hidden, name: names[hidden.id] }),
        "field.project-default.create": ({ e }) => project(e, "VISIBLE", "project default"),
        "field.project-inactive.create": ({ e }) => project(e, "INACTIVE", "project default"),
        "field.timer": ({ e }) => project(e),
        "field.inactive.read": ({ e }) => { field(e, box).status = "INACTIVE"; },
    };
    assert.deepEqual(await replay("owner", name => /^field\.(?!fields|deleted)/.test(name), async (name, s) => {
        if (name === "field.entry-before.read") before["field.fields"](s);
        await before[name]?.(s);
    }), []);
});

test("an entry keeps the value of an inactive field and loses it when the field is deleted", async () => {
    // field.inactive.read holds the inactive checkbox; field.deleted.read no longer holds the deleted text field.
    const id = "a".repeat(24), entryId = "b".repeat(24);
    const has = (name, field) => row(name).response.customFieldValues.some(item => item.customFieldId === field.id);
    const [text, box] = row("field.fields").response;
    assert.deepEqual([has("field.inactive.read", box), has("field.inactive.read", text), has("field.deleted.read", text)], [true, true, false]);
    const e = createClockifyEmulator({ rateLimit: false, seed: { customFields: [{ id, name: "Ticket", type: "TXT", entityType: "TIMEENTRY",
        status: "INACTIVE", required: false }] } });
    e.state.entries.push({ id: entryId, userId: e.userId, projectId: null, taskId: null, tagIds: [], billable: false, type: "REGULAR", description: "",
        timeInterval: past, isLocked: false, customFieldValues: [{ customFieldId: id, timeEntryId: entryId, value: "T-1", name: "Ticket", type: "TXT" }] });
    const call = async (path, method = "GET") => e.fetch("/workspaces/" + e.workspaceId + path, { method });
    const values = async () => (await (await call("/time-entries/" + entryId)).json()).customFieldValues.map(item => item.value);
    assert.deepEqual(await values(), ["T-1"]);
    assert.equal((await call("/custom-fields/" + id, "DELETE")).status, 204);
    assert.deepEqual(await values(), []);
});

test("an update without billable keeps the entry's flag", async () => {
    // omit-defaults-roles.json#rows/31, 54, 82 and 100 kept true; entry-rules-2026-12-22.json#rows/37 kept false.
    for (const billable of [true, false]) {
        const e = createClockifyEmulator({ rateLimit: false });
        const send = async (path, method, value) => {
            const response = await e.fetch("/workspaces/" + e.workspaceId + "/time-entries" + path, { method, body: JSON.stringify(value),
                headers: { "Content-Type": "application/json" } });
            return response.json();
        };
        const { start, end } = past;
        const created = await send("", "POST", { start, end, billable });
        assert.equal(created.billable, billable);
        assert.equal((await send("/" + created.id, "PUT", { start, end, description: "moved" })).billable, billable);
    }
});
