// The IDs of one recorded session and those of its twin. measured.mjs sends the rows, and asks this module before and after each one.
//
// A path ID is bound in one of four ways, each from what the recording knew before the row was sent:
// - created: an earlier row's create answer, matched to the record the twin created for the same request;
// - seeded: an earlier row's answer (a read, list, create or update) showed the record, so it is copied into the
//   twin's workspace before this row runs (the latest earlier copy, with IDs the replay already bound translated);
// - absent: the probe named this ID as missing when it built the request (row.entity.missingId, field = the path
//   parameter), or an earlier row already did; the twin gets an ID it holds no record for;
// - caller or member: a user ID. It is a caller when the head of the recording says so, or when the rows show it (callersOf in measured-start.mjs). For
//   an owner or an admin, any other user that no probe named as missing is an active member without a role, whom the twin gets before this row runs. For a
//   lower role the user stays unbound: the caller and another user get different answers.
// An ID in a query or a body is bound to a record or a user in the same way.
// Nothing reads the row's own answer or a later row to bind it. Only the callers are known before the first row, because a key belongs to one person for
// the whole session.
import { readFileSync } from "node:fs";

import { matchRoute } from "../../testkit/emulator-admission.mjs";
import { inSetOrder } from "../../testkit/emulator-people-rules.mjs";
import { activeMembership } from "../../testkit/entry-shapes.mjs";

export const workspaceId = "000000000000000000000001";
export const objectId = /^[0-9a-f]{24}$/;

const routes = (() => {
    const { operations } = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8"));
    return new Map(operations.map(op => [op.method + " " + op.path, op.operationId]));
})();
export const operationOf = row => row.operationId ?? routes.get(row.method + " " + (row.path ?? "").split("?")[0]) ?? row.method + " " + row.path;
/** The searches that are sent with POST and answer with a list of records. */
const searches = new Set(["filterWorkspaceUsers", "getWebhookLogs"]);

// The twin table that holds the record a path parameter names.
const paramTables = { timeEntryId: "entries", id: undefined, expenseId: "expenses", clientId: "clients", tagId: "tags",
    projectId: "projects", taskId: "tasks", invoiceId: "invoices", groupId: "groups", userGroupId: "groups",
    policyId: "policies", holidayId: "holidays", webhookId: "webhooks", sharedReportId: "sharedReports",
    categoryId: "expenseCategories", assignmentId: "assignments", approvalRequestId: "approvals",
    customFieldId: "customFields", templateId: "templates", requestId: "timeOffRequests",
    balanceAssignmentId: "balanceAssignments", userId: "users" };
export const recordTables = [...new Set(Object.values(paramTables))].filter(table => table !== undefined && table !== "users");
// The same for a key of a query or a body: an ID, a list of IDs, or a filter that holds a list of `ids`.
const referenceTables = { ...paramTables, id: undefined, assignee: "users", users: "users", clients: "clients", projects: "projects",
    tasks: "tasks", tags: "tags", tagIds: "tags", userIds: "users", assigneeIds: "users", userGroups: "groups", userGroupIds: "groups", timeEntryIds: "entries", "time-entry-ids": "entries",
    templateProjectId: "projects", "assigned-to": "users", "project-id": "projects", "user-id": "users" };

/** What `entityId` names in the grant or the removal of a role: a project, or for a team manager a group or a person. */
const managed = ({ role, sourceType }) => role === "PROJECT_MANAGER" ? "projectId" : sourceType === "USER_GROUP" ? "groupId" : "userId";
/** Each ID that a query or a body names, with the twin table of the key above it. One text can hold a list of IDs with commas between them. */
function references(value, key = "", out = []) {
    if (Array.isArray(value)) value.forEach(item => references(item, key, out));
    else if (value && typeof value === "object") for (const [k, item] of Object.entries(value)) references(item, k === "ids" ? key : k === "entityId" && value.role ? managed(value) : k, out);
    else if (typeof value === "string") for (const id of value.split(",")) if (objectId.test(id)) out.push([referenceTables[key], id]);
    return out;
}
/** The query and the body of a request, with the entries that a bulk update changes: its body is a list of them. */
const namedIn = ({ query, body } = {}) => [query, body, Array.isArray(body) && { timeEntryIds: body.map(item => item?.id) }];

/** Records an answer shows: the body itself, its items, or the items of an array it carries one level down. */
function shownRecords(response) {
    const out = [];
    // An answer cut down to its ID (the recorder kept only that) shows no record.
    const take = item => { if (item && typeof item === "object" && !Array.isArray(item) && typeof item.id === "string" &&
        Object.keys(item).length > 2) out.push(item); };
    if (Array.isArray(response)) response.forEach(take);
    else if (response && typeof response === "object") {
        take(response);
        for (const value of Object.values(response)) if (Array.isArray(value)) value.forEach(take);
    }
    return out;
}

/** A recorded value with the twin's IDs. */
export function translate(value, known, key = "") {
    if (Array.isArray(value)) return value.map(item => translate(item, known, key));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, translate(item, known, k)]));
    return typeof value === "string" ? value.split(",").map(part => known.get(part) ?? part).join() : value;
}

// The whole-reply probes send one ID that no workspace has, and name each such case after it: never, update.never, never.read,
// add.never-user (UNKNOWN in scripts/live/whole-reply-helpers.mjs), entries-of-nobody, and for the schedule unknown-group, not-unknown,
// known-and-unknown and copy.person-unknown, and for a policy unknown-user and unknown-user-and-member. Every other ID of the row was shown or
// accepted before.
const namedNever = /(?:^|[.-])(?:of-nobody|never(?:-(?:user|group|policy|field|project|template))?|known-and-unknown|not-unknown|unknown-(?:person|group|user(?:-and-member)?)|(?:person|task)-unknown)(?:\.|$)/;
/** The IDs in a query, a body or a reply. */
const idsIn = value => JSON.stringify(value ?? null).match(/\b[0-9a-f]{24}\b/g) ?? [];
/** The older probes call the missing record unknown. "status-unknown" is about the status and not about a record. */
const namesNobody = new RegExp(namedNever.source + /|(?:^|[.-])(?<!(?:status|state)-)unknown(?:[.-]|$)/.source);
/**
 * The IDs that no record has. A case with such a name is about one missing record, and this is the only ID of the row that no accepted request shows in its
 * reply. The rows before it can name the same ID (directory-user-groups.json rows 2 and 16).
 */
function missingIn(rows, known) {
    const shown = new Set([...known.keys(), ...rows.flatMap(row => row.status < 300 ? idsIn(row.response) : [])]);
    return rows.filter(row => namesNobody.test(row.case)).map(row => [...new Set(idsIn(row.request))].filter(id => !shown.has(id))).filter(({ length }) => length === 1).flat();
}

/** Adds a person to the workspace of the twin and gives the ID back. */
export function addPerson(twin, id, { name = "Local member", roles = [], membershipStatus = "ACTIVE", settings = { timeZone: "UTC" }, memberships: [{ hourlyRate, costRate } = {}] = [], weekStart, workCapacity, workingDays } = {}) {
    const membership = () => ({ ...activeMembership(workspaceId, id, "WORKSPACE"), membershipStatus, ...(hourlyRate && { hourlyRate, costRate }) });
    twin.state.users.push({ id, name, email: id + "@example.invalid", status: "ACTIVE", roles, settings: structuredClone(settings), memberships: [membership()] });
    twin.workspace.memberships.push(membership());
    if (workingDays) twin.state.memberProfiles.push({ id, workCapacity, workingDays, weekStart });
    return id;
}

/**
 * The record that the twin made by itself for a recorded one, whose ID only a later answer shows: a person has one balance assignment for a policy and
 * its dates, and one entry that Clockify made for a day off or a holiday from the same start. The IDs in `record` are those of the twin.
 */
function ownRecord(table, record, twin, known) {
    const bound = new Set(known.values()), alike = {
        balanceAssignments: item => item.userId === record.userId && item.policyId === record.policyId &&
            ["start", "end"].every(key => item.dateRange?.[key] === record.dateRange?.[key]),
        entries: item => ["TIME_OFF", "HOLIDAY"].includes(record.type) && item.type === record.type && item.userId === record.userId &&
            item.timeInterval.start === record.timeInterval.start && !bound.has(item.id),
    }[table];
    return alike && twin.state[table].find(alike);
}

/**
 * Gives the twin's holidays IDs in the order of these recorded ones. Clockify lists the holidays of a person by ID, and the IDs of one second do not
 * follow the order of creation. A holiday that is not among them keeps its place behind the one before it.
 */
function orderHolidays(recorded, { state: { holidays } }, known) {
    const order = new Set([undefined, ...recorded.map(({ id }) => known.get(id))]), rising = holidays.map(({ id }) => id).toSorted();
    let last;
    const after = Map.groupBy(rising, id => last = order.has(id) ? id : last);
    const given = new Map([...order].flatMap(id => after.get(id) ?? []).map((id, place) => [id, rising[place]]));
    for (const holiday of holidays) holiday.id = given.get(holiday.id);
    for (const [id, local] of known) if (given.has(local)) known.set(id, given.get(local));
}

// The answer to a role grant shows no more of the project or the group than its ID, a new or changed entry no more of its project, and the answer to the
// write of a person's value shows of the field its name and its type. The success says that the record was there before the recording began, so the replay
// takes a plain one for it.
const plainProject = { name: "Local project", public: true, archived: false, template: false, memberships: [] };
const plainRecords = {
    "users.giveRole": { projects: plainProject, groups: { name: "Local group", userIds: [], teamManagers: [] } },
    "timeEntries.create": { projects: plainProject },
    "timeEntries.startTimer": { projects: plainProject },
    "users.updateUserCustomFieldValue": { customFields: { name: "Local field", type: "TXT", entityType: "USER", status: "VISIBLE", required: false,
        onlyAdminCanEdit: false, description: null, placeholder: null, allowedValues: [], workspaceDefaultValue: null, projectDefaultValues: [] } },
};

/** The IDs of one session. `known` has the twin's ID for each recorded one, and `fresh` makes a new one. */
export function sessionIds(twin) {
    const known = new Map([[workspaceId, workspaceId]]);
    // The latest record that an accepted answer showed for an ID, the IDs that a probe named as missing, and how each ID of a path was bound.
    const seen = new Map(), absent = new Set(), origin = new Map();
    let counter = 0;
    const fresh = prefix => prefix + (++counter).toString(16).padStart(20, "0");
    const keep = (id, local, how) => {
        known.set(id, local);
        origin.set(id, how);
        return how;
    };
    const leave = id => {
        absent.add(id);
        return keep(id, fresh("ab5e"), "absent");
    };

    /** Binds an ID that no earlier create bound, from what earlier rows showed. Returns how, or undefined for an ID that stays unbound. */
    function bindOne(table, id, row, route, caller) {
        const record = seen.get(id) ?? (row.status < 300 ? plainRecords[route.action]?.[table] : undefined);
        if (table === "users") {
            if (caller.recorded === id) return keep(id, caller.local, "caller");
            // Clockify adds only people of the workspace to a project, so the success of a lower role shows that these are.
            if (!caller.administers && !(route.action === "projects.setMembers" && row.status < 300)) return;
            const { id: local = fresh("5eed"), ...rest } = caller.others?.(id) ?? {};
            return keep(id, addPerson(twin, local, rest), "member");
        }
        if (!table || !record || !Array.isArray(twin.state[table])) return;
        // A client names its currency by ID and by code, and the twin has its own ID for that code.
        const currency = record.currencyId && twin.workspace.currencies?.find(({ code }) => code === record.currencyCode);
        if (currency) known.set(record.currencyId, currency.id);
        const seed = fresh("5eed"); // A record can name itself, such as an entry in its custom fields. Clockify shows no workspace of a task.
        const local = { ...translate(structuredClone(record), new Map([...known, [id, seed]])), id: seed, ...(table !== "tasks" && { workspaceId }) };
        // A probe that kept a few fields of an entry left out its person and its time, and the request that writes the entry names both.
        if (table === "entries") {
            const { start, end } = [row.request?.body].flat().find(item => item?.id === id) ?? {};
            local.userId ??= known.get(route.params.userId);
            if (start) local.timeInterval ??= { start, end };
        }
        const own = ownRecord(table, local, twin, known);
        if (own) return keep(id, own.id, "created");
        twin.state[table].push(local);
        return keep(id, local.id, "seeded");
    }

    /** The records that the row created, or a series of them. A write can answer with several in one order. A search creates none, so the place in its list says nothing. */
    function learnCreated(row, status, body) {
        // The recordings of repeated requests keep only the IDs of a list.
        const [made, recorded] = [body, Array.isArray(body) && row.response?.ids?.map(id => ({ id })) || row.response].map(reply => Array.isArray(reply) ? reply : [reply]);
        const writes = row.method === "POST" ? made.length === 1 || !searches.has(operationOf(row)) : row.method !== "GET" && Array.isArray(row.response);
        // The creation of a payment answers with its invoice, so only the list shows the payment's ID.
        const payments = row.method === "GET" && /\/payments$/.test(row.path);
        if (!(row.status < 300 && status < 300 && made.length === recorded.length && (row.method !== "GET" || payments))) return;
        for (const [i, item] of recorded.entries()) {
            // An update of an expense can bring a new receipt.
            for (const key of writes || payments ? ["id", "fileId"] : ["fileId"]) {
                if (typeof made[i]?.[key] === "string" && typeof item?.[key] === "string" && !known.has(item[key])) known.set(item[key], made[i][key]);
            }
        }
    }
    /** The company and the item types of the invoice settings are the workspace's own: only a read of the settings shows them. */
    function learnInvoiceDefaults(row, status, body) {
        if (row.method !== "GET" || status !== 200 || !/\/invoices\/settings$/.test(row.path)) return;
        for (const [key, id] of Object.entries(row.response?.defaults ?? {})) if (objectId.test(id) && !known.has(id)) known.set(id, body.defaults[key]);
    }
    /** A profile shows the custom fields that the workspace has for its people. */
    function learnProfileFields(row) {
        for (const { customField } of row.method === "GET" && row.status === 200 && row.response?.userCustomFieldValues || []) {
            if (!customField || known.has(customField.id)) continue;
            known.set(customField.id, fresh("5eed"));
            twin.state.customFields.push({ ...customField, id: known.get(customField.id), workspaceId });
        }
    }
    /**
     * The link of a detailed report lists the custom fields that the workspace has for its time entries, and their IDs in the order of a Java
     * HashSet. The rows after the first link know those of earlier sessions too. Their IDs in the twin get places around those of the fields that
     * this session made, in the same order, and no two get the same place. Returns whether there were any.
     */
    function learnLinkFields(row) {
        const { customFields: fields = [], filters } = row.method === "GET" && row.status === 200 && row.response?.filters ? row.response : {};
        const older = fields.filter(({ id }) => !known.has(id));
        if (!older.length) return false;
        const all = filters.exportVisibleCustomFieldIds, made = all.map(id => known.get(id));
        let ids, tries = 1000;
        do ids = inSetOrder([...made.filter(Boolean), ...older.map(() => fresh("5eed"))]);
        while (--tries && (made.some((id, place) => id && ids[place] !== id) || inSetOrder(ids.toReversed()).join() !== ids.join()));
        const added = ids.filter(id => !made.includes(id));
        for (const id of all.filter(shown => older.some(field => field.id === shown))) known.set(id, added.shift());
        twin.state.customFields.unshift(...older.map(field => ({ ...field, id: known.get(field.id), workspaceId, entityType: "TIMEENTRY", required: false, onlyAdminCanEdit: false })));
        return true;
    }
    /** The records in the answer, from which later rows may be seeded. */
    function learnRecords(row) {
        if (row.status < 300) for (const record of shownRecords(row.response)) {
            seen.set(record.id, record);
            // Now and not when a row names the entry, because it can be gone by then with its day off (live-time-off-entries.json rows 96 to 99).
            const own = record.timeInterval && !known.has(record.id) && ownRecord("entries", translate(record, known), twin, known);
            if (own) keep(record.id, own.id, "created");
        }
    }

    return {
        known, fresh,
        /** Binds the person behind a key before the first row. */
        nameCaller: (id, local) => keep(id, local, "caller"),
        /** Marks the IDs that the names of the cases call missing. */
        leaveMissing(rows) {
            for (const id of missingIn(rows, known)) leave(id);
        },
        /**
         * Binds the IDs of a row before it is sent. `caller` is who sends it: the ID in the recording and in the twin, whether that person administers the
         * workspace, and what is known of the others. Returns how each ID was bound.
         */
        bind(row, caller) {
            const raw = (row.request?.path ?? row.path).replaceAll("{workspaceId}", workspaceId).split("?")[0];
            const route = matchRoute({ method: row.method, path: raw });
            const how = new Set(raw.split("/").map(part => origin.get(part)));
            if (route) {
                const never = id => namedNever.test(row.case) && !seen.has(id) && caller.recorded !== id;
                // A probe's missing ID is in the path unless it names a body field (refField) instead.
                const missing = row.entity?.missingId === true && row.entity.refField === undefined;
                const label = missing ? row.entity.field : undefined;
                const open = Object.entries(route.params).filter(([, id]) => objectId.test(id) && id !== workspaceId && !known.has(id));
                // Without a named field the label points at the one path ID not yet bound, unless the path already holds an ID an
                // earlier row named as missing (the probe reuses one missing ID).
                const sole = missing && open.length === 1 && !Object.values(route.params).some(id => absent.has(id));
                for (const [param, id] of open) {
                    const named = label !== undefined ? label === param : sole;
                    how.add(absent.has(id) || named || never(id) ? leave(id) : bindOne(paramTables[param], id, row, route, caller));
                }
                // A probe that names a missing record in the body keeps that ID unknown.
                if (row.entity?.refField === undefined) for (const [table, id] of references(namedIn(row.request))) {
                    if (!known.has(id)) how.add(never(id) ? leave(id) : bindOne(table, id, row, route, caller));
                }
            }
            return [...how].filter(Boolean);
        },
        /**
         * idRanks has the place of each real ID in a list of holidays. The order of a long list depends on each of them, so the twin also gets those that
         * the workspace had before (live-many-holidays.json row 10). Returns whether there were any.
         */
        rankHolidays(row) {
            if (!row.idRanks || !/\/holidays(?:\/in-period)?$/.test(row.path)) return false;
            const listed = row.response.toSorted((a, b) => row.idRanks[row.response.indexOf(a)] - row.idRanks[row.response.indexOf(b)]);
            const earlier = listed.filter(({ id }) => !known.has(id));
            for (const { id } of earlier) known.set(id, fresh("5eed"));
            twin.state.holidays.unshift(...earlier.map(holiday => translate(holiday, known)));
            if (listed.length) orderHolidays(listed, twin, known);
            return earlier.length > 0;
        },
        /**
         * Learns from the answer of a row, only now that the row ran. `learned` tells that the twin got records out of it that the workspace had before, and
         * `recordedIds` has the recorded ID for each ID that the twin's reply can hold.
         */
        learn(row, status, body) {
            learnCreated(row, status, body);
            learnInvoiceDefaults(row, status, body);
            learnProfileFields(row);
            const learned = learnLinkFields(row);
            learnRecords(row);
            const recordedIds = new Map([...known].map(([recorded, local]) => [local, recorded]));
            // The rows after the first list of a person's holidays know the order of their IDs.
            if (row.request?.query?.["assigned-to"] && status === 200 && Array.isArray(row.response) && /\/holidays/.test(row.path)) orderHolidays(row.response, twin, known);
            return { learned, recordedIds };
        },
        /** Whether the query or the body names a record that no earlier row showed. */
        namesUnshown: row => references(namedIn(row.request)).some(([table, id]) => table && !known.has(id)),
    };
}
