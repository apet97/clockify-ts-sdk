// Seeds the twin with the records that scripts/live/report-surface-probe.mjs made in Clockify, sends each recorded
// request again, and expects the recorded reply.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";
import { MOCK_ROLE_FIXTURES } from "../mock-clockify-server.mjs";
import { currencyForms } from "./recorded-session.mjs";

/** Two members sent requests. The context of a recording lists the rows of the second one, so each row gets the key of its caller. */
const recording = (name) => {
    const document = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/report-surface-" + name + ".json", import.meta.url)));
    const second = new Set(document.context.secondMember.rows);
    return { ...document, rows: document.rows.map((row, index) => ({ ...row, caller: second.has(index) ? "second member" : row.role })) };
};

const detailed = recording("detailed"), edges = recording("edges"), generated = (document, operation) => document.rows.filter((row) => row.operationId === operation && row.status === 200);
const entryRow = /^(?:world\.entry-|timer\.)(.+)$/;
const details = new Map([detailed, edges].flatMap((document) => generated(document, "generateDetailedReport")).flatMap((row) => row.response.timeentries).filter((row) => row.earnedRate !== undefined).map((row) => [row._id, row]));
/** Each run made the same entries with new IDs. The detailed report names their rates and people. */
const entries = new Map([edges, detailed].flatMap((document) => document.rows).filter((row) => entryRow.test(row.case))
    .map((row) => [entryRow.exec(row.case)[1], { caller: row.caller, ...details.get(row.response.id) }]));
const callerOf = new Map([...entries.values()].filter((entry) => entry.userName).map((entry) => [entry.userName, entry.caller]));
const persons = recording("people"), roster = persons.rows.find((row) => row.case === "roster").response;
/** Each person's own week and working hours. The recordings name people by the order of their names, so a name is the same person in every file. */
const schedules = new Map(persons.rows.filter((row) => row.case === "profile").map((row) => [row.response.name, row.response]));

const summaries = recording("summary-weekly");
/** The user groups that the workspace already had, with the callers among their members, in the order of a user's groups. */
const olderGroups = (() => {
    const own = summaries.rows.find((row) => row.case === "world.group-UG").response.id, groups = new Map();
    const callers = new Map(summaries.rows.filter((row) => entryRow.test(row.case)).map((row) => [row.response.userId, row.caller]));
    for (const group of summaries.rows.find((row) => row.case === "summary.groups-USER_GROUP-USER").response.groupOne) {
        group._id.forEach((id, index) => {
            if (id === own) return;
            if (!groups.has(id)) groups.set(id, { id, name: group.name.split(", ")[index], callers: new Set() });
            for (const child of group.children) groups.get(id).callers.add(callers.get(child._id));
        });
    }
    return [...groups.values()];
})();

/** The records behind a recording: what the world.* rows made, and the people, groups and rates that the replies name. */
function worldOf(document) {
    const made = document.rows.filter((row) => /^(world|timer)\./.test(row.case) && row.response?.id);
    const last = (prefix) => [...new Map(made.filter((row) => row.case.startsWith("world." + prefix)).map((row) => [row.response.id, row.response])).values()];
    const changed = (row) => made.findLast((other) => other.response.id === row.id).response;
    const invoiced = new Set(document.rows.find((row) => row.case === "world.invoiced")?.request.body.timeEntryIds);
    const color = new Map(document.rows.flatMap((row) => [...row.response?.timeentries ?? [], ...row.response?.groupOne ?? []]).filter((row) => row.projectColor ?? row.color)
        .map((row) => [row.projectColor ? row.projectId : row._id, row.projectColor ?? row.color]));
    const ids = new Map();
    for (const row of document.rows.flatMap((item) => [...item.response?.timeentries ?? [], ...item.response?.entities ?? [], ...item.case === "roster" ? item.response : []])) {
        ids.set(row.userName ?? row.name, row.userId ?? row.id);
    }
    for (const row of made.filter((item) => entryRow.test(item.case) && item.response.timeInterval.end)) ids.set(entries.get(entryRow.exec(row.case)[1]).userName, row.response.userId);
    const people = roster.filter((person) => ids.has(person.name)).map(({ name, email, status, settings, roles, memberships }) => ({ id: ids.get(name), name, email, status, settings,
        memberships: memberships.map(({ targetId, membershipType, membershipStatus }) => ({ targetId, membershipType, membershipStatus })), caller: callerOf.get(name),
        // A person outside this recording keeps the ID that he has in the roster.
        roles: roles.map((item) => ({ ...item, entities: item.entities.map((entity) => ({ ...entity, id: ids.get(entity.name) ?? entity.id })) })) }));
    // The groups that existed before the run, then the group of the run.
    const members = (group) => people.filter((person) => group.callers.has(person.caller)).map((person) => person.id);
    const groups = [...olderGroups].map((group) => ({ id: group.id, name: group.name, userIds: members(group) }));
    const values = made.find((row) => entryRow.test(row.case))?.response.customFieldValues ?? [];
    const personal = document.rows.find((row) => row.response?.timeentries?.length)?.response.timeentries[0].userCustomFields ?? [];
    return { people, seed: {
        clients: last("client-").map(({ id, name }) => ({ id, name, archived: false })),
        projects: last("project-").map(changed).map(({ id, name, clientId, archived, billable, public: open }) => ({ id, name, clientId, archived, billable, public: open, color: color.get(id) })),
        tasks: last("task-").map(changed).map(({ id, name, projectId, status }) => ({ id, name, projectId, status })),
        tags: last("tag-").map(changed).map(({ id, name, archived }) => ({ id, name, archived })),
        customFields: [...values.map(({ customFieldId: id, name, type }) => ({ id, name, type, entityType: "TIMEENTRY" })),
            ...personal.map(({ customFieldId: id }) => ({ id, name: id, type: "TXT", entityType: "USER" }))],
        expenseCategories: last("category-").map(({ id, name, hasUnitPrice, unit, priceInCents, archived }) => ({ id, name, hasUnitPrice, unit, priceInCents, archived })),
        expenses: last("expense-").map(({ workspaceId: _, ...expense }) => ({ ...expense, fileName: "receipt.png" })),
        memberProfiles: people.map((person) => { const { weekStart, workCapacity, workingDays } = schedules.get(person.name); return { id: person.id, weekStart, workCapacity, workingDays }; }),
        groups: [{ id: MOCK_ROLE_FIXTURES.group.id, name: MOCK_ROLE_FIXTURES.group.name, userIds: [] }, ...groups, ...last("group-").map(({ id, name, userIds }) => ({ id, name, userIds }))],
        entries: made.filter((row) => entryRow.test(row.case)).map(({ case: name, response }) => {
            const { id, description, userId, billable, projectId, taskId, tagIds, timeInterval, type, customFieldValues } = response;
            const { earnedRate = 0, costRate = 0 } = entries.get(entryRow.exec(name)[1]), usd = (amount) => ({ amount, currency: "USD" });
            return { id, description, userId, billable, projectId, taskId, tagIds, timeInterval, type, customFieldValues, isLocked: false,
                ...(invoiced.has(id) && { invoiced: true }), hourlyRate: usd(earnedRate), costRate: usd(costRate) };
        }),
    } };
}

/** A twin that holds the records of a recording. ask() sends a recorded request as its caller. */
function twinOf(document) {
    const { seed, people } = worldOf(document), idOf = (caller) => people.find((person) => person.caller === caller)?.id;
    // The twin gives a new shared report an ID of its own. Requests and replies are compared with the recorded one.
    const made = new Map(), swap = (value, pairs) => pairs.reduce((result, [from, to]) => result.replaceAll(from, to), value);
    let local;
    return async (row) => {
        local ??= createClockifyEmulator({ role: "owner", userId: idOf("owner"), rateLimit: false, plan: document.context.plan, workspace: { id: "000000000000000000000001" },
            seed: { ...seed, users: [{ id: MOCK_ROLE_FIXTURES.otherUserId, ...MOCK_ROLE_FIXTURES.otherUser, status: "DELETED" },
                ...people.map(({ caller: _, ...person }) => person)] } });
        const caller = row.caller === "owner" ? local : local.asUser(idOf(row.caller), { settings: local.settings }), { query, body, path } = row.request;
        const reply = await caller.fetch(swap(path, [...made].map(([own, recorded]) => [recorded, own])) + (query ? "?" + new URLSearchParams(query) : ""), { method: row.method, ...(body && { body: JSON.stringify(body) }) });
        const text = await reply.text();
        if (row.case.startsWith("shared.create") && reply.status === 200) made.set(JSON.parse(text).id, row.response.id);
        const data = swap(text, [...made]);
        return { status: reply.status, lastPage: reply.headers.get("Last-Page") ?? undefined, body: data ? JSON.parse(data) : null };
    };
}

/**
 * What a reply holds in no fixed order, or without a rule that the recordings show: the order of custom fields, export fields and field errors,
 * and the colour of a group without a colour of its own. The twin has no internal currency ID.
 */
function comparable(value, key = "") {
    if (key === "workspaceCurrencies") return currencyForms(value);
    if (Array.isArray(value)) {
        const items = value.map((item) => comparable(item));
        if (key === "exportFields") return items.sort();
        return /customFields$/i.test(key) ? items.sort((a, b) => a.customFieldId.localeCompare(b.customFieldId)) : items;
    }
    if (key === "message" && /arg\d/.test(value)) return value.split(/, (?=\w+\.arg)/).sort().join(", ");
    if (value === null || typeof value !== "object") return typeof value === "number" ? Number(value.toFixed(6)) : value;
    const free = value.color && !("workspaceCurrencyCode" in value && "clientName" in value);
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, free && name === "color" ? "(a colour)" : comparable(item, name)])
        .sort(([a], [b]) => a.localeCompare(b)));
}

// A recorded ID holds no order, so the sorts by ID cannot be compared. The long range and the range type select older entries of the workspace,
// and undo.check ran after the records were removed.
const skipped = /\.world\.|\.undo\.|detailed\..*sort-(ID|NATURAL)|long-range|edge-range-type$/;
for (const [name, document] of [["detailed", detailed], ["summary-weekly", summaries], ["attendance-expenses-shared", recording("attendance-expenses-shared")], ["edges", edges], ["people", persons]]) {
    const ask = twinOf(document);
    for (const row of document.rows.filter((item) => (item.operationId || item.case.startsWith("shared.")) && !skipped.test(item.case))) {
        test(name + ": " + row.case + " as " + row.caller, async () => {
            const reply = await ask(row);
            assert.equal(reply.status, row.status, JSON.stringify(reply.body).slice(0, 300));
            assert.deepEqual(comparable(reply.body), comparable(row.response));
            if (row.lastPage !== undefined) assert.equal(reply.lastPage, String(row.lastPage));
        });
    }
}
