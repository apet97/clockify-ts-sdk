// npm run twin:measured — replay the measured developer-workspace recordings (write refusals and their
// repeat samples, reads, repeats, lag, omissions, effects, input limits, settings and role recordings)
// through the twin and count how often it gives Clockify's answer: the same status and, for a refusal,
// the same body code and a message Clockify gave for the same request. twin:fidelity does not replay
// these files; this is their own agreement measure. Rows that name a record the recording did not
// create (pre-existing workspace data the twin cannot hold) are counted as unbound, outside the score, and so are rows
// whose body lacks a field that nobody can complete (sent-body.mjs).
//
// Binding. A path ID is bound three ways, all from what the recording knew before the row was sent:
// - created: an earlier row's create answer, matched to the record the twin created for the same request;
// - seeded: an earlier row's answer (a read, list, create or update) showed the record, so it is copied into the
//   twin's workspace before this row runs (the latest earlier copy, with IDs the replay already bound translated);
// - absent: the probe named this ID as missing when it built the request (row.entity.missingId, field = the path
//   parameter), or an earlier row already did; the twin gets an ID it holds no record for;
// - caller or member: a user ID. It is a caller when the head of the recording says so, or when the rows show it (callersOf). For an owner or an admin,
//   any other user that no probe named as missing is an active member without a role, whom the twin gets before this row runs. For a lower role the user
//   stays unbound: the caller and another user get different answers.
// An ID in a query or a body is bound to a record or a user in the same way.
// A row with `existing` shows records that the workspace had before the recording. It is replayed and not scored.
// A row with `settings: "baseline"` ran before the setting was changed that the recording is about (context.baseline).
// Nothing reads the row's own answer or a later row to bind it. Only the callers are known before the first row, because a key belongs to one person for
// the whole session. Every file is one session. Files whose name hashes into the held-out split are reported apart, in three lines: those that a
// hand-written module of the emulator names, those that only a test names, and the others. split.mjs says what each line proves.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDirectInvocation, writeFileAtomic } from "../live/live-evidence-attestation.mjs";
import { matchRoute } from "../../testkit/emulator-admission.mjs";
import { inSetOrder } from "../../testkit/emulator-people-rules.mjs";
import { activeMembership } from "../../testkit/entry-shapes.mjs";
import { heldOutGroups, heldOutNames, splitOf } from "./split.mjs";
import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { colleagues, namedCallers, twinOfCallers } from "./callers.mjs";
import { grants } from "./replay.mjs";
import { sentBody, sentForm } from "./sent-body.mjs";

const root = new URL("../../", import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const workspaceId = "000000000000000000000001";
const objectId = /^[0-9a-f]{24}$/;
const unboundId = "<unbound ID>";
/**
 * What the people behind the four keys of the developer workspace had before each recording began. The same four send every live session, whose head
 * names only their IDs, time zones and rates. Their profiles give the name, the address and the own working time (rows 1 to 4 of the first
 * recording). Their own reads give what each chose for its pages, such as the dashboard (rows 0 to 3 of the second one). The first day of the week
 * in these reads is the one of the profile.
 * The third recording has the same values. The first two take theirs from it, because their rows would else be compared with themselves. It has the
 * profiles of the owner and the member only.
 */
const [profileFile, choicesFile, thirdFile] = ["live-member-profiles.json", "live-roles.json", "live-addon-week-starts.json"];
const rowsOf = name => read("spec/evidence/recordings/" + name).rows;
const profilesOf = rows => Object.fromEntries(rows.map(row => [row.case.replace(/^(?:profile\.)?of-/, ""), row.response]));
const choicesOf = rows => Object.fromEntries(rows.map(({ role, response: { settings: { weekStart: _day, ...settings } } }) => [role, settings]));
const people = { profiles: profilesOf(rowsOf(profileFile).slice(1, 5)), choices: choicesOf(rowsOf(choicesFile).slice(0, 4)) };
const third = { profiles: profilesOf(rowsOf(thirdFile).slice(0, 2)), choices: choicesOf(rowsOf(thirdFile).filter(row => row.case === "own")) };
export const measuredPattern = /^(?:write-errors|reads|repeats|lag|omissions|effects|input-limits|settings|clears-roles|probe|directory|money|live)-?.*\.json$|^write-errors\.json$/;

export function measuredFiles() {
    const recordings = readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => measuredPattern.test(name))
        .map(name => "spec/evidence/recordings/" + name);
    const samples = readdirSync(new URL("spec/evidence/samples/", root)).filter(name => /^write-refusals-repeat-.*\.json$/.test(name))
        .map(name => "spec/evidence/samples/" + name);
    return [...recordings, ...samples].sort();
}

export { splitOf };

// The twin table that holds the record a path parameter names.
const paramTables = { timeEntryId: "entries", id: undefined, expenseId: "expenses", clientId: "clients", tagId: "tags",
    projectId: "projects", taskId: "tasks", invoiceId: "invoices", groupId: "groups", userGroupId: "groups",
    policyId: "policies", holidayId: "holidays", webhookId: "webhooks", sharedReportId: "sharedReports",
    categoryId: "expenseCategories", assignmentId: "assignments", approvalRequestId: "approvals",
    customFieldId: "customFields", templateId: "templates", requestId: "timeOffRequests",
    balanceAssignmentId: "balanceAssignments", userId: "users" };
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

const routes = (() => {
    const { operations } = read("spec/surface/operation-parity.json");
    return new Map(operations.map(op => [op.method + " " + op.path, op.operationId]));
})();
/** The searches that are sent with POST and answer with a list of records. */
const searches = new Set(["filterWorkspaceUsers", "getWebhookLogs"]);
const operationOf = row => row.operationId ?? routes.get(row.method + " " + (row.path ?? "").split("?")[0]) ?? row.method + " " + row.path;
// A row that names an actor was sent by that caller instead: the owner prepares and removes the records of a role recording.
const roleOf = (row, context) => (row.role ?? row.actor ?? context?.role ?? "owner").replaceAll("-", "_");
/**
 * The reports of 2026-12-22 have the rows of two people without a role. The head names the rows of the second one (context.secondMember), and one of these
 * recordings shows that person in rows 1 and 11. That recording does not get it, because its rows would then be compared with themselves.
 */
const secondMember = "second_member", secondFile = "report-surface-people.json";
const secondPerson = (([, { response: roster }], { response: profile }) => ({ ...roster.find(({ name }) => name === profile.name), ...profile }))(rowsOf(secondFile), rowsOf(secondFile)[11]);
const keyOf = (file, row, context) => [operationOf(row), row.case ?? "", roleOf(row, context), row.status].join("|");
// The recorder replaced some messages with "redacted"; those rows compare status and code only.
const messageOf = body => body && typeof body === "object" && !Array.isArray(body) && typeof body.message === "string" &&
    body.message !== "redacted" ? body.message : null;
/** The texts of each request with an empty body in the repeats. */
let repeated;
/**
 * Clockify checks an empty body in no fixed order, and its text names any one of the missing fields. The repeats sent each such request several
 * times. This gives all texts of the requests that got `message` too, whoever sent them. It reads no held-out repeat.
 */
function textsBeside(row, message) {
    const empty = ({ request }) => JSON.stringify(request?.body) === "{}";
    if (!empty(row)) return [];
    if (!repeated) {
        repeated = new Map();
        for (const file of measuredFiles().filter(name => name.includes("/samples/") && splitOf(name) !== "held-out")) {
            const run = read(file);
            for (const sample of run.rows.filter(item => empty(item) && messageOf(item.response) !== null)) {
                const key = keyOf(file, { ...sample, case: sample.case.replace(/\.sample\d+$/, "") }, run.context);
                repeated.set(key, (repeated.get(key) ?? new Set()).add(messageOf(sample.response)));
            }
        }
    }
    return [...repeated].filter(([key, texts]) => key.startsWith(operationOf(row) + "|") && key.endsWith("|" + row.status) && texts.has(message)).flatMap(([, texts]) => [...texts]);
}
const codeOf = body => body && typeof body === "object" && !Array.isArray(body) && Number.isInteger(body.code) ? body.code : null;

function translate(value, known, key = "") {
    if (Array.isArray(value)) return value.map(item => translate(item, known, key));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, translate(item, known, k)]));
    return typeof value === "string" ? value.split(",").map(part => known.get(part) ?? part).join() : value;
}

function requestFor(row, known) {
    const raw = row.request.path;
    const unbound = raw.split("/").filter(part => objectId.test(part) && part !== workspaceId && !known.has(part));
    const path = raw.split("/").map(part => known.get(part) ?? part).join("/");
    const query = new URLSearchParams();
    for (const [key, item] of Object.entries(row.request?.query ?? {})) {
        for (const field of Array.isArray(item) ? item : [item]) query.append(key, String(translate(field, known)));
    }
    const body = row.request && Object.hasOwn(row.request, "body") ? translate(row.request.body, known) : undefined;
    const init = { method: row.method };
    if (body !== undefined) {
        if (["createExpense", "updateExpense"].includes(operationOf(row)) && body && typeof body === "object")
            init.body = sentForm(body, row.response?.notes === "redacted" ? "Withheld note" : undefined, operationOf(row) === "createExpense" && Boolean(row.response?.fileId));
        else {
            init.body = JSON.stringify(body);
            init.headers = { "Content-Type": "application/json" };
        }
    }
    return { target: path + (query.size ? "?" + query : ""), init, unbound };
}

// The whole-reply probes send one ID that no workspace has, and name each such case after it: never, update.never, never.read,
// add.never-user (UNKNOWN in scripts/live/whole-reply-helpers.mjs), entries-of-nobody, and for the schedule unknown-group, not-unknown,
// known-and-unknown and copy.person-unknown, and for a policy unknown-user and unknown-user-and-member. Every other ID of the row was shown or
// accepted before.
const namedNever = /(?:^|[.-])(?:of-nobody|never(?:-(?:user|group|policy|field|project|template))?|known-and-unknown|not-unknown|unknown-(?:person|group|user(?:-and-member)?)|(?:person|task)-unknown)(?:\.|$)/;

/** Adds a person to the workspace of the twin and gives the ID back. */
function addPerson(twin, id, { name = "Local member", roles = [], membershipStatus = "ACTIVE", settings = { timeZone: "UTC" }, memberships: [{ hourlyRate, costRate } = {}] = [], weekStart, workCapacity, workingDays } = {}) {
    const membership = () => ({ ...activeMembership(workspaceId, id, "WORKSPACE"), membershipStatus, ...(hourlyRate && { hourlyRate, costRate }) });
    twin.state.users.push({ id, name, email: id + "@example.invalid", status: "ACTIVE", roles, settings: structuredClone(settings), memberships: [membership()] });
    twin.workspace.memberships.push(membership());
    if (workingDays) twin.state.memberProfiles.push({ id, workCapacity, workingDays, weekStart });
    return id;
}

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
 * Bind the IDs of a row that no earlier create bound, from what earlier rows showed (seen, and `caller` for the user
 * who sends the row) or the probe named as missing (absent). Returns how each was bound.
 */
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

function bindIds(row, known, seen, absent, twin, fresh, origin, caller) {
    const raw = (row.request?.path ?? row.path).replaceAll("{workspaceId}", workspaceId).split("?")[0];
    const route = matchRoute({ method: row.method, path: raw });
    const how = new Set(raw.split("/").map(part => origin.get(part)).filter(Boolean));
    const bind = (table, id) => {
        const record = seen.get(id) ?? (row.status < 300 ? plainRecords[route.action]?.[table] : undefined);
        const keep = (local, name) => { known.set(id, local); origin.set(id, name); how.add(name); };
        if (table === "users") {
            if (caller.recorded === id) return keep(caller.local, "caller");
            // Clockify adds only people of the workspace to a project, so the success of a lower role shows that these are.
            if (!caller.administers && !(route.action === "projects.setMembers" && row.status < 300)) return;
            const { id: local = fresh("5eed"), ...rest } = caller.others?.(id) ?? {};
            return keep(addPerson(twin, local, rest), "member");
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
        if (own) return keep(own.id, "created");
        twin.state[table].push(local);
        keep(local.id, "seeded");
    };
    if (!route) return [...how];
    const leave = id => {
        absent.add(id);
        known.set(id, fresh("ab5e"));
        origin.set(id, "absent");
        how.add("absent");
    };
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
        if (absent.has(id) || named || never(id)) leave(id);
        else bind(paramTables[param], id);
    }
    // A probe that names a missing record in the body keeps that ID unknown.
    if (row.entity?.refField === undefined) {
        for (const [table, id] of references(namedIn(row.request))) {
            if (!known.has(id)) never(id) ? leave(id) : bind(table, id);
        }
    }
    return [...how];
}

/** The rates of the developer workspace and of the people behind the four keys. All recordings that state them have the same. */
const developerRates = read("spec/evidence/recordings/" + profileFile).context.rates;
/** All settings of the developer workspace, as one recording has them. */
const developerSettings = read("spec/evidence/recordings/admin-domain-webhooks.json").context.workspaceSettings;
/**
 * The workspace settings the recording ran under. It states them directly, or as the first settings snapshot, which stands after the results of two
 * checks in the recordings of repeated requests. The recordings of invoices and expenses have a few of them beside each other. Some recordings of the
 * developer workspace state none or only a few: the others are those of developerSettings. A recording with snapshots names the changed setting in
 * each row, so it gets none here.
 */
function settingsOf({ environment, snapshots, context = {} }) {
    const plain = value => value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
    const first = plain(context.settings) && Object.values(context.settings).find(plain);
    const stated = plain(context.workspaceSettings?.workspaceSettings) ?? plain(context.workspaceSettings) ?? plain(first?.workspaceSettings) ?? first;
    const settings = stated && Object.hasOwn(stated, "onlyAdminsCreateProject") ? stated : undefined;
    const few = Object.fromEntries(Object.entries(plain(context.settings) ?? {}).filter(([key]) => Object.hasOwn(developerSettings, key)));
    return environment === "developer" && !snapshots ? { ...developerSettings, ...few, ...settings } : settings;
}

/** A new entry without a user belongs to the caller. */
const ownEntry = row => row.method === "POST" && row.status === 201 && /\/workspaces\/[^/]+\/time-entries$/.test(row.request?.path ?? row.path);
/** The time zones of the callers, by role: from the head of the recording, or from the first entry that each one creates. */
const zonesOf = ({ rows, context = {} }) => context.timeZones ?? Object.fromEntries(rows.filter(ownEntry).map(row => [roleOf(row, context), row.response?.timeInterval?.timeZone])
    .filter(([, zone]) => /^\w+\/\w+/.test(zone)).toReversed());

/**
 * The people whose keys sent the rows, by role. The head of a recording names them, or namedCallers. For the other older recordings the accepted rows show
 * them: a caller reads its own profile, creates an entry without a user, has that entry in the list of its entries, is the one member of its new project, or
 * is the person in its new webhook or shared report. The probes of repeated requests, of input limits and of left-out fields put nobody but the caller into a
 * request that Clockify accepts, except for the person who gets a role or joins a group. A project manager is the person who gets that role. A role for which
 * this finds several people stays without a name.
 */
function callersOf(file, { producer, rows, context = {} }) {
    const named = context.callers ?? namedCallers[file.split("/").at(-1)];
    if (named) return named;
    const alone = /scripts\/live\/(?:repeat|input-limits|update-omission)[\w-]*\.mjs|\/raw-gap\d\//.test(producer), ofRole = context.role?.replaceAll("-", "_") ?? "owner";
    const makers = new Map(rows.filter(ownEntry).map(row => [row.response?.id, roleOf(row, context)]));
    const own = rows.filter(({ status }) => status < 300).flatMap(row => {
        const { path = "", query, body } = row.request ?? {}, role = roleOf(row, context);
        const [, person] = row.method === "GET" && /\/user\/([0-9a-f]{24})\/time-entries$/.exec(path) || [], shown = person && [row.response].flat().find(entry => makers.has(entry?.id));
        if (shown) return [[makers.get(shown.id), person]];
        if (row.method === "POST" && /\/projects$/.test(path) && row.response?.memberships?.length === 1 && !body?.memberships) return [[role, row.response.memberships[0].userId]];
        if (row.method === "GET" && /\/user$/.test(path)) return [[role, row.response?.id]];
        if (ownEntry(row) || row.method === "POST" && /\/(?:webhooks|shared-reports)$/.test(path)) return [[role, row.response?.userId]];
        if (!alone || role !== ofRole) return [];
        const [, id, part] = /(?<!\/user-groups\/[0-9a-f]{24})\/users?\/([0-9a-f]{24})(?:\/(roles)$)?/.exec(path) ?? [, /\/expenses$/.test(path) ? body?.userId ?? query?.["user-id"] : undefined];
        return part && !(role === "project_manager" && body?.role === "PROJECT_MANAGER") ? [] : [[role, id]];
    }).filter(([, id]) => objectId.test(id));
    const people = Map.groupBy(own, ([role]) => role);
    return Object.fromEntries([...people].filter(([, found]) => new Set(found.map(([, id]) => id)).size === 1).map(([, [pair]]) => pair));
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

/**
 * Replays one session. `accept` gets the score of each row, the recorded row, and the twin's reply. `unshown` tells that
 * the query or the body names a record that no earlier row showed. `recordedIds` gives the recorded ID for an ID of the twin.
 * `learned` tells that the replay takes a state from before the recording out of this row, so the twin's reply does not show it.
 * `run.decisions` is the twin's option of that name.
 */
export async function replaySession(file, run, messages, accept) {
    if (!Array.isArray(run.rows)) return;
    const context = run.context ?? {}, { plan = "ENTERPRISE" } = context, settings = settingsOf(run);
    // The recorder leaves the billing period out of the plan. The developer workspace shows ENTERPRISE_YEAR_2021 (plan-workspace-20261220.json).
    const planName = run.environment === "developer" && plan === "ENTERPRISE" ? "ENTERPRISE_YEAR_2021" : plan;
    const options = { role: "owner", plan: planName, workspaceId, rateLimit: false, decisions: run.decisions ?? "model",
        now: run.recordedAt ?? "2026-12-20T12:00:00Z",
        ...(settings && { settings }) };
    const twin = run.environment === "developer" && context.callers ? twinOfCallers(createClockifyEmulator, options) : createClockifyEmulator(options);
    // The twin starts with records of its own: a tag, three projects, a policy and more. No recorded workspace has them, and each list and
    // each total would show them. Its people stay, because the callers of the recording take their places.
    for (const table of new Set(Object.values(paramTables))) if (table !== "users" && twin.state[table]) twin.state[table].length = 0;
    const known = new Map([[workspaceId, workspaceId]]);
    const seen = new Map(), absent = new Set(), origin = new Map();
    let counter = 0;
    const fresh = prefix => prefix + (++counter).toString(16).padStart(20, "0");
    const split = splitOf(file);
    const actors = new Map(), callers = new Map(), scope = grants[run.environment];
    let second;
    const actor = role => {
        if (role === "owner") return twin;
        if (!actors.has(role)) actors.set(role, role !== secondMember ? twin.asRole(role, scope && { scope })
            : twin.asUser(second ??= addPerson(twin, fresh("5eed"), file.endsWith(secondFile) ? {} : secondPerson), { settings: twin.workspace.workspaceSettings, ...(scope && { scope }) }));
        return actors.get(role);
    };
    const zones = zonesOf(run), rates = context.rates ?? (run.environment === "developer" ? developerRates : {});
    Object.assign(twin.workspace, structuredClone(rates.workspace));
    for (const [role, id] of Object.entries(callersOf(file, run))) {
        const local = actor(role).userId, person = twin.state.users.find(user => user.id === local);
        const choices = (file.endsWith(choicesFile) ? third : people).choices[role], profile = (file.endsWith(profileFile) ? third : people).profiles[role];
        if (run.environment === "developer") Object.assign(person.settings, structuredClone(choices));
        if (zones[role]) person.settings.timeZone = zones[role];
        Object.assign(person.memberships.find(({ membershipType }) => membershipType === "WORKSPACE"), structuredClone(rates[role]));
        if (run.environment === "developer" && profile) {
            const { name, email, workCapacity, workingDays, weekStart } = profile;
            Object.assign(person, { name, email });
            twin.state.memberProfiles.push({ id: local, workCapacity, workingDays, weekStart });
        }
        known.set(id, local);
        origin.set(id, "caller");
        callers.set(role, id);
        // The team manager of the developer workspace manages two people, and neither of them is a caller (live-roles.json row 8).
        if (role === "team_manager" && run.environment === "developer") {
            person.roles.find(binding => binding.role === "TEAM_MANAGER").entities = [];
            actors.delete(role);
        }
    }
    for (const id of missingIn(run.rows, known)) {
        absent.add(id);
        known.set(id, fresh("ab5e"));
        origin.set(id, "absent");
    }
    // A recording of a changed setting names the values before the change (context.baseline), and marks the rows of that time.
    let before = false;
    const settle = (baseline) => {
        if (!context.baseline || baseline === before) return;
        before = baseline;
        for (const [path, value] of Object.entries(context.baseline)) {
            const keys = path.split("."), last = keys.pop(), at = (settings) => keys.reduce((item, key) => item[key], settings);
            at(twin.workspace.workspaceSettings)[last] = structuredClone(baseline ? value : at(settings)[last]);
        }
        actors.clear(); // Each caller holds a copy of the settings.
    };
    // The two recordings that say who the others are do not get it, because their rows would then be compared with themselves.
    const others = run.environment === "developer" && !/live-(?:roles|inactive-members)\.json$/.test(file) ? colleagues(run.rows) : undefined;
    try {
        for (const [index, row] of run.rows.entries()) {
            if (!Number.isInteger(row.status) || !row.method) continue;
            settle(row.settings === "baseline");
            const role = roleOf(row, context);
            const binding = bindIds(row, known, seen, absent, twin, fresh, origin,
                { recorded: callers.get(role), local: actor(role).userId, administers: role === "owner" || role === "admin", others });
            // idRanks has the place of each real ID in a list of holidays. The order of a long list depends on each of them, so the twin also gets those that
            // the workspace had before (live-many-holidays.json row 10).
            const listed = row.idRanks && /\/holidays(?:\/in-period)?$/.test(row.path) ? row.response.toSorted((a, b) => row.idRanks[row.response.indexOf(a)] - row.idRanks[row.response.indexOf(b)]) : [];
            const earlier = listed.filter(({ id }) => !known.has(id));
            for (const { id } of earlier) known.set(id, fresh("5eed"));
            twin.state.holidays.unshift(...earlier.map(holiday => translate(holiday, known)));
            if (listed.length) orderHolidays(listed, twin, known);
            let learned = earlier.length > 0;
            const named = { ...row, request: { ...row.request, path: (row.request?.path ?? row.path).replaceAll("{workspaceId}", workspaceId) } };
            const { body: sent, withheld } = sentBody(named, {}, index);
            const { target, init, unbound } = requestFor({ ...named, request: { ...named.request, body: sent } }, known);
            // The recorder archives this project with a request that it does not record (`gone` in scripts/live/whole-reply-areas.mjs and
            // scripts/live/whole-reply-lists.mjs).
            if (row.case === "gone.delete" && operationOf(row) === "deleteProject") {
                await twin.fetch(target, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: true }) });
            }
            // The same for the webhook of this log (`webhooks` in scripts/live/whole-reply-areas.mjs).
            if (row.case === "logs.after-delete") await twin.fetch(target.replace(/\/logs$/, ""), { method: "DELETE" });
            // The recorder removes each series before it makes the next one, with requests that it does not record (`clear` of seriesUpdate in
            // scripts/live/whole-reply-states.mjs).
            if (/ series-update$/.test(run.producer) && row.case.endsWith(".create")) twin.state.assignments.length = 0;
            // The clock follows the recording, because a period can lie between two of its writes. A row without a time does not move it.
            // Clockify stamps a change of an approval in whole seconds. A stamp after the request was sent means that the change fell into the next second,
            // which a report shows (live-approval-columns.json rows 45 and 46).
            const asked = Date.parse(run.recordedAt) + row.observed?.sentMs, stamped = Date.parse(row.response?.status?.updatedAt);
            const time = stamped > asked && stamped - asked < 1000 ? stamped : asked;
            if (time > twin.now()) await twin.advance(time - twin.now());
            let status, body;
            try {
                const response = await actor(role).fetch(target, init);
                status = response.status;
                const text = await response.text();
                try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
            } catch (error) {
                status = "throws";
                body = { message: String(error.message) };
            }
            if (/\/users\/[0-9a-f]{24}\/roles$/.test(row.request?.path ?? "") && status < 300) actors.clear(); // Each caller holds a copy of its roles.
            // The rows after a list of managers know whom the team manager manages. The list itself is compared without it.
            const [, managed] = /\/users\/([0-9a-f]{24})\/managers$/.exec(row.request?.path ?? "") ?? [], person = known.get(managed);
            if (person && Array.isArray(row.response) && row.response.some(({ id }) => id === callers.get("team_manager"))) {
                const { entities } = twin.state.users.find(({ id }) => id === known.get(callers.get("team_manager"))).roles.find((binding) => binding.role === "TEAM_MANAGER");
                learned = !entities.some(({ id }) => id === person);
                // One of the two managed people has left the workspace (live-roles.json row 8).
                if (learned) entities.push({ id: person, name: "", source: null, membershipStatus: others?.(managed).membershipStatus ?? "ACTIVE" });
                actors.delete("team_manager"); // A caller holds a copy of its roles.
            }
            // Bind a record the recording created to the one the twin created. A write can answer with several records in one order, such as
            // a series of assignments. A search creates none, so the place in its list says nothing.
            const answer = Array.isArray(row.response) && row.response.length === 1 ? row.response[0] : row.response;
            // The recordings of repeated requests keep only the IDs of a list.
            const [made, recorded] = [body, Array.isArray(body) && row.response?.ids?.map(id => ({ id })) || row.response].map(reply => Array.isArray(reply) ? reply : [reply]);
            const writes = row.method === "POST" ? made.length === 1 || !searches.has(operationOf(row)) : row.method !== "GET" && Array.isArray(row.response);
            // The creation of a payment answers with its invoice, so only the list shows the payment's ID.
            const payments = row.method === "GET" && /\/payments$/.test(row.path);
            if (row.status < 300 && status < 300 && made.length === recorded.length && (row.method !== "GET" || payments)) {
                for (const [i, item] of recorded.entries()) {
                    // An update of an expense can bring a new receipt.
                    for (const key of writes || payments ? ["id", "fileId"] : ["fileId"]) {
                        if (typeof made[i]?.[key] === "string" && typeof item?.[key] === "string" && !known.has(item[key])) known.set(item[key], made[i][key]);
                    }
                }
            }
            // The company and the item types of the invoice settings are the workspace's own: only a read of the settings shows them.
            if (row.method === "GET" && status === 200 && /\/invoices\/settings$/.test(row.path)) {
                for (const [key, id] of Object.entries(row.response?.defaults ?? {})) if (objectId.test(id) && !known.has(id)) known.set(id, body.defaults[key]);
            }
            // A profile shows the custom fields that the workspace has for its people.
            for (const { customField } of row.method === "GET" && row.status === 200 && row.response?.userCustomFieldValues || []) {
                if (!customField || known.has(customField.id)) continue;
                known.set(customField.id, fresh("5eed"));
                twin.state.customFields.push({ ...customField, id: known.get(customField.id), workspaceId });
            }
            // The link of a detailed report lists the custom fields that the workspace has for its time entries, and their IDs in the order of a Java
            // HashSet. The rows after the first link know those of earlier sessions too. Their IDs in the twin get places around those of the fields that
            // this session made, in the same order, and no two get the same place.
            const { customFields: fields = [], filters } = row.method === "GET" && row.status === 200 && row.response?.filters ? row.response : {};
            const older = fields.filter(({ id }) => !known.has(id));
            if (older.length) {
                const all = filters.exportVisibleCustomFieldIds, made = all.map(id => known.get(id));
                let ids, tries = 1000;
                do ids = inSetOrder([...made.filter(Boolean), ...older.map(() => fresh("5eed"))]);
                while (--tries && (made.some((id, place) => id && ids[place] !== id) || inSetOrder(ids.toReversed()).join() !== ids.join()));
                const added = ids.filter(id => !made.includes(id));
                for (const id of all.filter(id => older.some(field => field.id === id))) known.set(id, added.shift());
                twin.state.customFields.unshift(...older.map(field => ({ ...field, id: known.get(field.id), workspaceId, entityType: "TIMEENTRY", required: false, onlyAdminCanEdit: false })));
                learned = true;
            }
            // Only now, after the row ran, does its answer become something later rows may be seeded from.
            if (row.status < 300) for (const record of shownRecords(row.response)) {
                seen.set(record.id, record);
                // Now and not when a row names the entry, because it can be gone by then with its day off (live-time-off-entries.json rows 96 to 99).
                const own = record.timeInterval && !known.has(record.id) && ownRecord("entries", translate(record, known), twin, known);
                if (!own) continue;
                known.set(record.id, own.id);
                origin.set(record.id, "created");
            }
            if (ownEntry(row) && objectId.test(answer?.userId)) callers.set(role, answer.userId);
            const recordedCode = codeOf(row.response), recordedMessage = messageOf(row.response);
            // A message that quotes an ID quotes the twin's; read it back as the recorded ID it stands for. An ID that the replay
            // never bound (the caller's own) has no counterpart to compare with.
            const recordedIds = new Map([...known].map(([recorded, local]) => [local, recorded]));
            const twinMessage = messageOf(body)?.replace(/\b[0-9a-f]{24}\b/g, id => recordedIds.get(id) ?? unboundId) ?? null;
            const comparable = message => message.replace(/\b[0-9a-f]{24}\b/g, id => known.has(id) ? id : unboundId);
            const same = { status: status === row.status,
                code: row.status < 400 || recordedCode === null || codeOf(body) === recordedCode,
                message: row.status < 400 || recordedMessage === null ||
                    [...messages.get(keyOf(file, row, context)) ?? [recordedMessage], ...textsBeside(row, recordedMessage)].some(message => comparable(message) === twinMessage) };
            accept({ file, split, index, operationId: operationOf(row), role: role === secondMember ? "member" : role, case: row.case ?? null, unbound: row.existing === true || unbound.length > 0 || withheld.length > 0, binding,
                recorded: { status: row.status, code: recordedCode, message: recordedMessage },
                twin: { status, code: codeOf(body), message: twinMessage }, same,
                matched: same.status && same.code && same.message }, row, { status, body, recordedIds, learned,
                    unshown: references(namedIn(row.request)).some(([table, id]) => table && !known.has(id)) });
            // The rows after the first list of a person's holidays know the order of their IDs.
            if (row.request?.query?.["assigned-to"] && status === 200 && Array.isArray(row.response) && /\/holidays/.test(row.path)) orderHolidays(row.response, twin, known);
        }
    } finally {
        await twin.close();
    }
}

/**
 * One recording with the sender of each row. Some recordings say that an admin read the record before and after each write of another role, and name that role
 * in all three rows. Others have the rows of two people without a role, and name the rows of the second one in the head. Some probes kept the form of an
 * expense beside the body, or inside of it.
 */
function recordingOf(file) {
    const run = read(file);
    for (const { request } of run.rows ?? []) {
        const form = request?.form ?? request?.body?.multipart;
        if (form) request.body = form;
    }
    for (const index of run.context?.secondMember?.rows ?? []) run.rows[index].role = secondMember;
    if (/an admin read, the write, an admin read/.test(run.description)) for (const row of run.rows) if (/(?:^|\.)(?:before|after)\./.test(row.case)) row.role = "admin";
    return run;
}

/** Replays the files and gives the score of each row. `accept` also gets the recorded row, the twin's reply and the recording. */
export async function measureRecorded(files = measuredFiles(), accept = () => {}) {
    // Every message Clockify gave for the same request (operation, case, role, status) across all the files.
    const messages = new Map();
    for (const file of files) {
        const run = recordingOf(file);
        for (const row of run.rows ?? []) {
            const message = messageOf(row.response);
            if (message === null || !Number.isInteger(row.status)) continue;
            const key = keyOf(file, row, run.context);
            if (!messages.has(key)) messages.set(key, new Set());
            messages.get(key).add(message);
        }
    }
    const results = [];
    for (const file of files) {
        const run = recordingOf(file);
        await replaySession(file, run, messages, (item, row, reply) => {
            results.push(item);
            accept(item, row, reply, run);
        });
    }
    return results;
}

const tally = results => {
    const scored = results.filter(r => !r.unbound);
    const matched = scored.filter(r => r.matched).length;
    const bound = how => scored.filter(r => r.binding?.includes(how));
    return { recordings: new Set(results.map(r => r.file)).size, rows: results.length, unbound: results.length - scored.length, scored: scored.length, matched,
        score: scored.length ? matched / scored.length : null, status: scored.filter(r => r.same.status).length,
        seeded: { scored: bound("seeded").length, matched: bound("seeded").filter(r => r.matched).length },
        absent: { scored: bound("absent").length, matched: bound("absent").filter(r => r.matched).length } };
};

/**
 * Totals, the same per split, and the largest mismatch groups. Groups come from the tuning split only. `named` says for each
 * recording whether a module or a test of the emulator names it (split.mjs): each of these groups of held-out ones has a line.
 */
export function summarize(results, top = 25, named = heldOutGroups([...new Set(results.map(r => r.file))])) {
    const lines = Object.fromEntries(["tuning", ...heldOutNames.map(name => "held-out, " + name)].map(name => [name, []]));
    for (const r of results) lines[r.split === "held-out" ? "held-out, " + named.get(r.file) : "tuning"].push(r);
    const scored = results.filter(r => !r.unbound);
    const byFile = {};
    for (const r of scored) {
        const f = byFile[r.file] ??= { scored: 0, matched: 0 };
        f.scored++;
        if (r.matched) f.matched++;
    }
    const groups = new Map();
    for (const r of scored.filter(item => !item.matched && item.split !== "held-out")) {
        const what = !r.same.status ? "status" : !r.same.code ? "code" : "message";
        const key = JSON.stringify([r.operationId, r.role, what, r.recorded.status, r.recorded.code, r.recorded.message?.slice(0, 120) ?? null,
            r.twin.status, r.twin.code, r.twin.message?.slice(0, 120) ?? null]);
        groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    return {
        ...tally(results),
        splits: Object.fromEntries(Object.entries(lines).map(([name, rows]) => [name, tally(rows)])),
        byFile,
        groups: [...groups].sort(([, a], [, b]) => b - a).slice(0, top).map(([key, count]) => {
            const [operationId, role, what, rs, rc, rm, ts, tc, tm] = JSON.parse(key);
            return { count, operationId, role, what, clockify: { status: rs, code: rc, message: rm }, twin: { status: ts, code: tc, message: tm } };
        }),
    };
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    const result = summarize(await measureRecorded(), Number(process.argv[2] ?? 25));
    const out = fileURLToPath(new URL("../../output/", import.meta.url));
    writeFileAtomic(out + "twin-measured.json", JSON.stringify(result, null, 2) + "\n");
    console.log(`Measured recordings: ${result.matched} of ${result.scored} scored rows give Clockify's answer ` +
        `(${(100 * result.score).toFixed(2)}%); status alone ${result.status}. ${result.unbound} rows name a record no earlier row showed (unscored).`);
    for (const [name, t] of Object.entries(result.splits)) {
        console.log(`  ${name}: ${t.matched} of ${t.scored} (${t.scored ? (100 * t.score).toFixed(2) + "%" : "no score"}) in ${t.recordings} recordings, ${t.unbound} unbound; ` +
            `seeded rows ${t.seeded.matched}/${t.seeded.scored}, probe-named absent rows ${t.absent.matched}/${t.absent.scored}`);
    }
    console.log("  (Named: a hand-written module or a test of the emulator names the recording, so a rule can be written with the recording in view. " +
        "Generated tables and the behaviour model read every recording. The check on unseen requests is the sealed walk, scripts/sealed/score.mjs.)");
    console.log("Largest mismatch groups (tuning split):");
    for (const g of result.groups) {
        console.log(`  ${g.count}× ${g.operationId} [${g.role}] ${g.what}: Clockify ${g.clockify.status}/${g.clockify.code} ${JSON.stringify(g.clockify.message)} — twin ${g.twin.status}/${g.twin.code} ${JSON.stringify(g.twin.message)}`);
    }
}
