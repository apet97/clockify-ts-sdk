// The twin against sessions with time entries that scripts/live/whole-reply-probe.mjs recorded with one API key for each role.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isDeepStrictEqual } from "node:util";

import { replaySession } from "../../scripts/twin/measured.mjs";
import { replay } from "../../scripts/twin/replay.mjs";
import { createClockifyEmulator, emulatorSettings } from "../emulator.mjs";
import { comparable, differences, recordedSession, same } from "./recorded-session.mjs";

/** The recorded status and refusal, or the whole recorded reply. */
const whole = (row, reply) => same(row, reply) && (row.status >= 300 || isDeepStrictEqual(comparable(reply.body, row.response), comparable(row.response)));

test("a request about several entries, or about a deleted one, is refused as Clockify refuses it, for each role", async () => {
    // The two cases that are left out: who manages whom, and the refusal of the web server, for which 500 IDs make the address too long.
    assert.deepEqual(await differences("live-timers", (row) => !/^managers\.|^delete-many\.500-ids$/.test(row.case)), []);
    assert.deepEqual(await differences("live-entry-replacements"), []);
});

test("null and an empty text in a field of an entry, a project or a task count as left out, and a bulk edit needs an end", async () => {
    // The other writes and the lists of these sessions have their own tests.
    const mine = ({ request: { path, query } }) => /\/(?:time-entries|projects|tasks)(?:\/|$)/.test(path) && !/\/(?:custom-fields|invoices|expenses|scheduling|reports)/.test(path) && !query;
    for (const name of ["live-empty-texts", "live-null-fields", "live-settings-no-project"]) assert.deepEqual(await differences(name, mine, whole), [], name);
});

test("a bulk edit clears the tags and the task that it leaves out, keeps the custom fields, and refuses an archived tag that the entry has", async () => {
    assert.deepEqual(await differences("live-bulk-update-left-out", (row) => /\/time-entries(?:\/|$)/.test(row.request.path), whole), []);
});

test("a hydrated entry without a project shows its person to an administrator, and to the member who made it none", async () => {
    assert.deepEqual(await differences("live-settings-no-project", (row) => /^(?:submitted|second-week)\..*(?:hydrated|list)$/.test(row.case), whole), []);
});

test("where no recording has the null, the reply says that it is inferred, and a bulk edit without an end and with another fault is unknown", async () => {
    const e = createClockifyEmulator({ decisions: "model", seed: { tasks: [{ id: "a".repeat(24), projectId: "b".repeat(24), name: "one", status: "ACTIVE", estimate: "PT1H" },
        { id: "c".repeat(24), projectId: "b".repeat(24), name: "two", status: "ACTIVE" }], projects: [{ id: "b".repeat(24), name: "work", public: true, archived: false }] } });
    const send = async (method, path, body, caller = e) => {
        const reply = await caller.fetch("/workspaces/" + e.workspaceId + path, { method, body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
        return [reply.status, reply.headers.get("X-Clockify-Emulator-Evidence"), await reply.json()];
    };
    const tasks = "/projects/" + "b".repeat(24) + "/tasks/", times = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T11:00:00Z", projectId: "b".repeat(24) };
    // An update keeps an estimate that it leaves out. The owner sent null for a task without one (live-empty-texts.json row 127).
    for (const [task, evidence, estimate] of [["a", "inferred", "PT1H"], ["c", null, "PT0S"]]) {
        const [status, label, body] = await send("PUT", tasks + task.repeat(24), { name: "task " + task, estimate: null });
        assert.deepEqual([status, label, body.estimate], [200, evidence, estimate]);
    }
    for (const [caller, evidence] of [[e, null], [e.asRole("member"), "inferred"]]) {
        const [status, label, { id, billable }] = await send("POST", "/time-entries", { ...times, billable: null }, caller);
        assert.deepEqual([status, label, billable], [201, evidence, false]);
        const bulk = "/user/" + (caller === e ? e.userId : caller.userId) + "/time-entries";
        // Row 45 of live-null-fields.json is the owner's.
        assert.deepEqual((await send("PUT", bulk, [{ ...times, id, end: null }], caller)).slice(0, 2), [400, evidence]);
        assert.deepEqual((await send("PUT", bulk, [{ ...times, id, end: null, projectId: "d".repeat(24) }], caller)).slice(0, 1), [501]);
    }
});

test("a project manager's read of another person's running entry says that it is inferred", async () => {
    const [mine, theirs] = ["a", "b"].map((letter) => letter.repeat(24)), at = "2026-12-01T10:00:00Z", project = "c".repeat(24);
    const settings = { ...emulatorSettings(), onlyAdminsSeeAllTimeEntries: false, onlyAdminsSeePublicProjectsEntries: false };
    for (const decisions of ["recorded", "model"]) for (const role of ["project_manager", "member", "team_manager", "admin"]) {
        const e = createClockifyEmulator({ role, decisions, settings, seed: { projects: [{ id: project, name: "work", public: true, archived: false }] } });
        const other = e.asRole(role === "admin" ? "member" : "admin").userId;
        const entry = { workspaceId: e.workspaceId, projectId: project, billable: false, description: "work", tagIds: [], type: "REGULAR", isLocked: false };
        e.state.entries.push({ ...entry, id: mine, userId: e.userId, timeInterval: { start: at, end: null, duration: null } },
            { ...entry, id: theirs, userId: other, timeInterval: { start: at, end: null, duration: null } });
        for (const [id, evidence] of [[mine, null], [theirs, role === "project_manager" ? "inferred" : null]]) {
            const reply = await e.fetch("/workspaces/" + e.workspaceId + "/time-entries/" + id);
            assert.deepEqual([reply.status, reply.headers.get("X-Clockify-Emulator-Evidence")], [200, evidence], [decisions, role, id].join(" "));
        }
    }
});

test("an ID that is no 24 hexadecimal digits is refused by its length or its first wrong letter, and a capital letter is none", async () => {
    const malformed = /\.(?:letters-y|words|capital-letter|23-digits|25-digits|letter-at-the-end|a-number)$/;
    assert.deepEqual(await differences("live-small-refusals", (row) => malformed.test(row.case)), []);
});

test("a lock date refuses every write below administrator that touches an entry before it, and every role sees such an entry as locked", async () => {
    // A bulk update answers in either order (live-timers.json rows 128 and 135).
    const locks = (body) => JSON.stringify([body].flat().filter((item) => item?.timeInterval).map(({ id, isLocked }) => [id, isLocked]).sort());
    const right = (row, reply) => same(row, reply) && (row.status >= 300 || locks(reply.body) === locks(row.response));
    // The expenses and the reports have their own tests.
    assert.deepEqual(await differences("live-settings-lock", (row) => !/^(managers|expense|category|report|request)/.test(row.case), right), []);
});

/** The sweeps of the entry writes of each role under a fixed lock date and under the date that an automatic lock sets. */
const lockSweeps = ["fixed-20261215210326909", "automatic-20261215210538862"].map((name) => "capabilities-sweep-locks-" + name + ".json")
    .map((cassette) => [cassette, JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/" + cassette, import.meta.url), "utf8"))]);

test("a fixed and an automatic lock date refuse the same writes of a member, a project manager and a team manager, and take a new timer from before it", async () => {
    for (const [cassette, run] of lockSweeps) {
        const rows = run.rows.values(), wrong = [], code = (body, http) => http >= 400 ? body?.code : undefined;
        await replay({ feature: run.feature, cassette }, run, ({ reply }) => {
            const { role, method, path, status, response } = rows.next().value;
            if (role !== "owner" && path.includes("/time-entries") && (reply.status !== status || code(reply.data, reply.status) !== code(response, status))) {
                wrong.push([role, method, path, status, reply.status].join(" "));
            }
        });
        assert.deepEqual(wrong, [], cassette);
    }
});

test("a new timer from before the lock date is refused only as recorded: for a member and a team manager with another locked timer under a fixed date", async () => {
    const lockTimeEntries = "2026-12-21T23:00:00Z", before = "2026-12-21T22:00:00Z", after = "2026-12-22T08:00:00Z";
    const automaticLock = Object.values(lockSweeps[1][1].settings)[0].automaticLock;
    assert.ok(automaticLock);
    for (const role of ["member", "project_manager", "team_manager"]) for (const automatic of [false, true]) {
        const locked = automatic || role === "project_manager" ? 501 : 403;
        for (const [running, start, status] of [[null, before, 201], [before, before, locked], [before, after, 501], [after, before, 501], [after, after, 201]]) {
            const settings = { ...emulatorSettings(), lockTimeEntries, ...(automatic && { automaticLock }) }, label = [role, automatic, running, start].join(" ");
            const twin = createClockifyEmulator({ role, settings, now: "2026-12-22T09:00:00Z", decisions: "model", rateLimit: false });
            const begin = async (from) => (await twin.fetch("/workspaces/" + twin.workspaceId + "/time-entries", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ start: from }) })).status;
            twin.state.entries.length = 0;
            if (running) twin.state.entries.push({ id: "f".repeat(24), userId: twin.userId, workspaceId: twin.workspaceId, type: "REGULAR", timeInterval: { start: running, end: null, duration: null } });
            assert.equal(await begin(start), status, label);
            if (status === 403) assert.equal(twin.requests.at(-1).source, "spec/evidence/recordings/live-settings-lock.json#/rows/" + (role === "member" ? 70 : 105));
            await twin.close();
        }
    }
});

test("a lock date locks each expense before it, and refuses every write below administrator that touches one", async () => {
    const shown = (body) => JSON.stringify([body?.expenses?.expenses ?? body].flat().filter((item) => item?.date).map(({ date, locked }) => [date, locked]));
    const right = (row, reply) => same(row, reply) && (row.status >= 300 || shown(reply.body) === shown(row.response));
    assert.deepEqual(await differences("live-settings-lock", (row) => row.case.startsWith("expense."), right), []);
});

test("a person's entries start at page 1 for page 0, page -1 and no page, and an unknown person is refused for each role", async () => {
    // Each entry with its field values. The lists also show the field that is inactive in the workspace and visible on the project.
    const entries = (reply) => [reply].flat().map(({ description, customFieldValues }) => [description, customFieldValues]);
    const right = (row, reply) => same(row, reply) && (row.status >= 300 || assert.deepEqual(entries(reply.body), entries(row.response), row.case) === undefined);
    assert.deepEqual(await differences("live-project-details", (row) => /^entr(?:y|ies|ies-of-nobody)\./.test(row.case), right), []);
});

test("administrators change and delete an entry that Clockify made for a day off or a holiday, and a member edits its own only in bulk", async () => {
    const { rows, twin, send } = recordedSession("live-time-off-entries");
    try {
        for (const row of rows.slice(0, 3)) await send(row);
        const local = Object.fromEntries([["projectId", twin.state.projects, 0], ["taskId", twin.state.tasks, 2]]
            .map(([key, table, row]) => [key, table.find(({ name }) => name === rows[row].response.name).id]));
        // Each entry as the plain list shows it to the owner, and the first and the last request about it.
        const { hourlyRate, costRate } = rows[88].response[0];
        for (const [made, first, last] of [[7, 23, 40], [46, 46, 70], [75, 78, 83], [88, 89, 92]]) {
            twin.state.entries.push({ ...structuredClone(rows[made].response[0]), ...local, hourlyRate, costRate });
            for (let index = first; index <= last; index++) {
                // The hydrated list has the total of the task, which counts more entries than this test makes. The reports have their own tests.
                if (/hydrated|report/.test(rows[index].case)) continue;
                const { status, body } = await send(rows[index]);
                assert.deepEqual([status, body], [rows[index].status, rows[index].response], `row ${index} ${rows[index].role} ${rows[index].case}`);
            }
        }
    } finally {
        await twin.close();
    }
});

test("an update keeps the custom field values that it does not send, in its reply and in the next read, for the owner and a member", async () => {
    const values = (entry) => entry.customFieldValues?.map(({ customFieldId, value }) => [customFieldId, value]);
    const right = (row, reply) => same(row, reply) && JSON.stringify(values(reply.body)) === JSON.stringify(values(row.response));
    assert.deepEqual(await differences("live-entry-replacements", (row) => /^update\.without-(?:customFields|four)/.test(row.case), right), []);
});

test("the reply to a bulk delete has every field of the entries, in either order", async () => {
    // Clockify gives both orders for the same request: rows 137 and 151 have the same two people and the same times.
    const byStart = (rows) => rows.toSorted((a, b) => a.timeInterval.start < b.timeInterval.start ? -1 : 1);
    const whole = (row, reply) => same(row, reply) && (row.status !== 200 || assert.deepEqual(byStart(reply.body), byStart(row.response), row.role + " " + row.case) === undefined);
    assert.deepEqual(await differences("live-timers", (row) => /^several\..*\.delete$/.test(row.case), whole), []);
});

test("below administrator a list with the entries of two people is refused in either order, and an empty bulk edit is answered for everyone", async () => {
    // Rows 35 to 37 and 62 to 64 have malformed IDs in the path.
    const right = (row, reply) => same(row, reply) && (row.status !== 200 || reply.body?.description === row.response.description);
    assert.deepEqual(await differences("live-mixed-entries", (row) => !/^no-id\./.test(row.case), right), []);
});

test("an entry for a day off or a holiday is copied, read, marked, deleted in a list and made by a request as recorded, for each role", async () => {
    const { rows, twin, send } = recordedSession("live-day-off-writes");
    try {
        await send(rows[10]);
        // The entries as the plain list shows them to the owner, and the requests about them. Clockify itself made them from rows 12, 27 and 55.
        for (const [listed, first, last] of [[13, 14, 26], [28, 29, 54], [56, 57, 69]]) {
            twin.state.entries.push(...structuredClone(rows[listed].response));
            for (let index = first; index <= last; index++) {
                const reply = await send(rows[index]), { status, response } = rows[index], name = `row ${index} ${rows[index].role} ${rows[index].case}`;
                if (status >= 400) assert.ok(same(rows[index], reply), name + " " + JSON.stringify(reply));
                else assert.deepEqual([reply.status, reply.body], [status, response], name);
            }
        }
        // A copy by a team manager and an entry of these types from one are not recorded.
        const [, own] = rows[28].response, manager = twin.asUser(own.userId, { settings: twin.settings }), base = `/workspaces/${twin.workspaceId}`;
        const { id: _id, ...entry } = structuredClone(own);
        twin.state.entries.push({ ...entry, id: "f".repeat(24) });
        for (const [path, body, parameter] of [[`/user/${own.userId}/time-entries/${"f".repeat(24)}/duplicate`, undefined, "seed.entries"],
            ["/time-entries", { start: "2018-12-19T00:00:00Z", end: "2018-12-19T00:30:00Z", projectId: twin.state.projects[0].id, type: "TIME_OFF" }, "body.type"]]) {
            const reply = await manager.fetch(base + path, { method: "POST", ...(body && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
            assert.deepEqual([reply.status, (await reply.json()).parameter], [501, parameter], path);
        }
    } finally {
        await twin.close();
    }
});

test("when only admins see all time entries, a member's request for the list of another person is refused before its query is read", async () => {
    // Rows 149 to 181: only a page that is no number is refused before the role. One entry on a public project stays visible (rows 25 to 35).
    const entries = (row) => !row.settings && /\/time-entries(?:\/|$)/.test(row.request.path);
    assert.deepEqual(await differences("live-settings-entries", entries), []);
});

test("of two entries with the same start a plain list shows the newer one first, and a hydrated list the older one", async () => {
    const ids = (entries) => String(entries.map(({ id }) => id)), right = (row, reply) => same(row, reply) && ids(reply.body) === ids(row.response);
    for (const session of ["live-settings-lock", "live-settings-rates", "live-settings-task-rates"]) {
        assert.deepEqual(await differences(session, (row) => /^(?:list\.(?:locked|open)|entries\.other\.hydrated)\b/.test(row.case) && row.status === 200, right), [], session);
    }
});

test("a hydrated entry shows its person whole, with both workspaces, the picture and every setting", async () => {
    const right = (row, reply) => same(row, reply) && assert.deepEqual([reply.body].flat().map(({ user }) => user), [row.response].flat().map(({ user }) => user), row.case) === undefined;
    for (const session of ["live-other-entries", "live-settings-entries", "live-settings-lock", "live-settings-rates", "live-time-off-entries", "live-invoiced"]) {
        assert.deepEqual(await differences(session, (row) => row.status === 200 && row.request.query?.hydrated === "true" && /\/time-entries/.test(row.request.path), right), [], session);
    }
});

test("where only administrators change the billable flag, a member's entry has the flag of its project, and a manager sets it", async () => {
    // Creates, updates and reads of time entries in live-settings-billable.json. The expenses of the recording are not judged here.
    const entries = (row) => !row.settings && /\/time-entries(?:\/|$)/.test(row.request.path);
    const flags = (reply) => [reply].flat().map(({ billable }) => billable);
    const right = (row, reply) => same(row, reply) && (row.status >= 400 || JSON.stringify(flags(reply.body)) === JSON.stringify(flags(row.response)));
    assert.deepEqual(await differences("live-settings-billable", entries, right), []);
});

/** Every number of a reply that is a rate or a sum of money, by its place. A sum of many entries differs in the last digits only. */
function money(value, path = "") {
    if (typeof value === "number") return /rate|amount|value/i.test(path) ? [[path, Math.round(value * 1e6) / 1e6]] : [];
    return Object.entries(value ?? {}).filter(() => typeof value === "object").flatMap(([key, item]) => money(item, path + "." + key));
}

test("a new rate reaches the entries that start at or after its date, without one those from today on, and an entry keeps a rate that came from a stronger level", async () => {
    // Reads, lists, reports and approval requests, after each change of a rate and of an entry. The example request that a twin starts with is not in the recording.
    const own = (body) => Array.isArray(body) ? body.filter((item) => item.approvalRequest?.owner.userName !== "Other User") : body;
    const right = (row, reply) => same(row, reply) && (row.status >= 400 || isDeepStrictEqual(money(own(reply.body)).toSorted(), money(row.response).toSorted()));
    // The last one: the rates of a project and its member while one of two entries is approved.
    for (const session of ["live-rates-on-entries", "live-rates-after-updates", "live-rates-while-pending", "live-open-approved-week"]) {
        assert.deepEqual(await differences(session, undefined, right), [], session);
    }
    // A write of a person's rate in the workspace answers with the whole workspace, so the entries are compared.
    assert.deepEqual(await differences("live-open-person-rate", (row) => /\/time-entries\/[0-9a-f]{24}$/.test(row.request.path), right), []);
});

test("a new rate of a project member leaves an approved entry alone, and an entry that was added to the approved week later loses its rate", async () => {
    // live-open-approved-week.json up to row 58. No row changes a rate after the entry of row 57 joined the approved week.
    const { rows, send, twin } = recordedSession("live-open-approved-week"), made = (part) => twin.state.entries.find(({ description }) => description?.endsWith(part));
    for (const row of rows.slice(0, 59)) await send(row);
    const { projectId, userId } = made("-approved");
    const rates = () => ["-approved", "-later"].map((part) => made(part).hourlyRate?.amount), [kept, joined] = rates();
    assert.ok(joined > 0);
    const reply = await twin.fetch("/workspaces/" + twin.workspaceId + "/projects/" + projectId + "/users/" + userId + "/hourly-rate", { method: "PUT", body: JSON.stringify({ amount: 9999, since: "2012-05-01T00:00:00Z" }) });
    assert.equal(reply.status, 200);
    assert.deepEqual(rates(), [kept, undefined]);
    await twin.close();
});

test("a timer whose project was archived after its start stops only when the workspace needs no project", async () => {
    assert.deepEqual(await differences("live-open-entries-and-projects", (row) => /\.stop$/.test(row.case)), []);
    for (const [forceProjects, status] of [[true, 400], [false, 200]]) {
        const twin = createClockifyEmulator({ rateLimit: false, settings: { forceProjects, kioskEnabled: false } }), { workspaceId, userId } = twin, [project] = twin.state.projects;
        const send = (method, path, body) => twin.fetch("/workspaces/" + workspaceId + path, { method, body: JSON.stringify(body) });
        assert.equal((await send("POST", "/time-entries", { start: "2026-02-02T08:00:00Z", projectId: project.id })).status, 201);
        twin.state.projects.find(({ id }) => id === project.id).archived = true;
        // Nobody measured the stop in a workspace that needs no project, by itself or by the start of the next timer.
        if (!forceProjects) {
            const other = twin.asUser(userId, { settings: twin.settings }), next = await other.fetch("/workspaces/" + workspaceId + "/time-entries", { method: "POST", body: JSON.stringify({ start: "2026-02-02T09:00:00Z" }) });
            assert.deepEqual([next.status, next.headers.get("X-Clockify-Emulator-Evidence")], [201, "inferred"]);
            twin.state.entries.find(({ timeInterval }) => timeInterval.end === null).projectId = project.id;
        }
        const stop = await send("PATCH", "/user/" + userId + "/time-entries", { end: "2026-02-02T10:00:00Z" });
        assert.deepEqual([stop.status, stop.headers.get("X-Clockify-Emulator-Evidence")], [status, forceProjects ? null : "inferred"]);
    }
});

test("a person's own project rate of 0 is no rate: entries from its date on take the next lower rate, and an entry keeps its rate when the person's rate leaves with the list of members", async () => {
    // live-person-rate-off.json: 80 for the member and 50 for everybody, then 0 with three dates, null in the list of members, null as the amount, and the
    // member who leaves and joins again. At last 0 for everybody, below which the member's rate in the workspace counts.
    const right = (row, reply) => same(row, reply) && (row.status >= 400 || isDeepStrictEqual(money(reply.body).toSorted(), money(row.response).toSorted()));
    assert.deepEqual(await differences("live-person-rate-off", undefined, right), []);
});

test("a time takes an offset everywhere, an update keeps the parts of a second of a start unless its end has some, a bulk edit keeps those of both times, and nothing else keeps any", async () => {
    // Every write and read of an entry in the two recordings that send each time in ten forms, and in the two about times with parts of a second.
    // A list says which entries it holds, in their order, and their times.
    const times = (reply) => [reply].flat().map(({ id, timeInterval: { timeZone: _, ...interval } }) => [id, interval]);
    const right = (row, reply) => same(row, reply) && (row.status >= 400 || isDeepStrictEqual(times(reply.body), times(row.response)));
    for (const session of ["live-time-forms", "live-more-time-forms", "live-same-second", "live-update-part-of-a-second"]) {
        assert.deepEqual(await differences(session, (row) => /\/time-entries(?:\/|$)/.test(row.request.path), right), [], session);
    }
});

test("an entry on a private project needs a member of it, by itself or through a group, and the form of the request decides the refusal", async () => {
    for (const session of ["live-project-details", "live-outside-projects"]) {
        assert.deepEqual(await differences(session, (row) => /(?:^|\.)entry(?:\.|$)/.test(row.case)), [], session);
    }
});

test("each role makes, changes, copies and deletes its own entries in a workspace where no manager edits the time of others", async () => {
    // The recordings hold the settings: canManagerEditUsersTime is off, and only administrators create projects. A team manager still changes its own entry.
    // Left out: which of two foreign entries a refusal names (rows 38 and 40), and a timer that the owner started twice within one moment (row 27).
    const random = { "repeats-admin-entries": [38, 40], "repeats-project-manager-entries": [27] };
    for (const name of ["repeats-entries", "repeats-admin-entries", "repeats-team-manager-entries", "repeats-project-manager-entries", "repeats-member-entries"]) {
        const run = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8")), wrong = [];
        let judged = 0;
        await replaySession(name + ".json", run, new Map(), (item) => {
            judged++;
            if (!item.matched && !random[name]?.includes(item.index)) wrong.push([item.index, item.case, item.recorded, item.twin]);
        });
        assert.deepEqual([judged, wrong], [run.rows.length, []], name);
    }
});

test("the read of an entry shows the new name of a custom field and says that it is inferred, and a list, a copy and a stopped timer keep the stored name", async () => {
    // live-change-links.json: row 16 makes the field, row 17 the entry, row 23 renames the field, and row 44 reads the entry.
    // There the entry lost its tag, task and project in between. Here nothing changes it, so the reply is inferred.
    const e = createClockifyEmulator({ decisions: "model", now: "2026-12-22T09:00:00Z" }), { userId } = e;
    const send = async (method, path, body) => {
        const reply = await e.fetch("/workspaces/" + e.workspaceId + path, { method, ...(body && { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
        assert.ok(reply.ok, method + " " + path + " " + reply.status);
        return [await reply.json(), reply.headers.get("X-Clockify-Emulator-Evidence")];
    };
    const [field] = await send("POST", "/custom-fields", { name: "before", type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" });
    const [entry] = await send("POST", "/time-entries", { start: "2018-03-05T08:00:00Z", end: "2018-03-05T09:00:00Z", description: "work" });
    await send("POST", "/time-entries", { start: "2026-12-22T08:00:00Z", description: "timer" });
    const value = { customFieldId: field.id, timeEntryId: entry.id, value: null, name: "before", type: "TXT" }, list = "/user/" + userId + "/time-entries";
    assert.deepEqual(entry.customFieldValues, [value]);
    const [, before] = await send("GET", list);
    await send("PUT", "/custom-fields/" + field.id, { name: "after", type: "TXT", status: "INVISIBLE" });
    for (const query of ["", "?hydrated=true"]) {
        const [read, evidence] = await send("GET", "/time-entries/" + entry.id + query);
        assert.deepEqual([read.customFieldValues.map(({ name }) => name), evidence], [["after"], "inferred"], query);
    }
    // No recording that a rule may use has one of these replies after a rename.
    const [listed, evidence] = await send("GET", list);
    assert.deepEqual([before, listed.find(({ id }) => id === entry.id).customFieldValues, evidence], [null, [value], "inferred"]);
    const names = ([reply, mark]) => [reply.customFieldValues.map(({ name }) => name), mark];
    assert.deepEqual(names(await send("POST", list + "/" + entry.id + "/duplicate")), [["before"], "inferred"]);
    assert.deepEqual(names(await send("PATCH", list, { end: "2026-12-22T08:30:00Z" })), [["before"], "inferred"]);
});
