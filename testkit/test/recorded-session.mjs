// Sends the requests of a session that scripts/live/whole-reply-probe.mjs recorded to a twin again.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { colleagues } from "../../scripts/twin/callers.mjs";
import { grants } from "../../scripts/twin/replay.mjs";
import { emulateAddon } from "../addon.mjs";
import { roleBindings } from "../emulator-environment.mjs";
import { createClockifyEmulator } from "../index.mjs";

const id = /[0-9a-f]{24}/g, read = (name) => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));
/** The own working time and week of the person with each role, who is the same one in every session: rows 1 to 4, "of-owner" to "of-member". */
const profiles = Object.fromEntries(read("live-member-profiles").rows.slice(1, 5).map((row) => [row.case.slice(3), row.response]));
/** The person who manages projects has no recorded profile, and in every recorded report eight hours from Monday to Friday. */
profiles.project_manager = { weekStart: "MONDAY", workCapacity: "PT8H", workingDays: ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"] };

/** What the same people chose for their own pages, such as the dashboard: each caller's own read, live-roles.json rows 0 to 3. */
const choices = Object.fromEntries(read("live-roles").rows.slice(0, 4).map((row) => [row.role, row.response.settings]));

/** Where the twin keeps the record that each of these writes makes. The recorded record takes the place of a write that the twin refuses. */
const tables = [[/\/time-off\/policies\/[0-9a-f]{24}\/requests$/, "timeOffRequests"], [/\/time-off\/policies$/, "policies"], [/\/holidays$/, "holidays"]];

/** The name, the address and the picture of each person that a reply of the session shows. `callers` has the ID of the person with each role. */
function peopleOf(rows, callers) {
    const people = new Map(), note = (userId, name, email, profilePicture) => userId && name &&
        people.set(userId, { ...people.get(userId), name, ...(email && { email }), ...(profilePicture && { profilePicture }) });
    // A list of shared reports has only the name of an author, and the created report has only the ID.
    const authors = new Map(rows.filter(({ response }) => response?.id && response.filter).map(({ response }) => [response.id, response.userId]));
    const walk = (value) => {
        if (value === null || typeof value !== "object") return;
        note(value.userId, value.userName, value.userEmail);
        note(value.updatedBy, value.updatedByUserName);
        if (value.activeWorkspace) note(value.id, value.name, value.email, value.profilePicture);
        note(authors.get(value.id), value.reportAuthor);
        if (/^Person \d+$/.test(value.name)) note(value.id ?? value._id, value.name);
        Object.values(value).forEach(walk);
    };
    for (const { role, method, request, response } of rows) {
        // The reply to a submission has the caller's name beside the IDs of the persons who made and changed the request (live-pending-records.json row 90).
        const { creator, owner } = (method === "POST" && /\/approval-requests/.test(request.path) && response) || {};
        if (creator) note(callers[role], creator.userName, creator.userEmail);
        walk(creator ? owner : response);
    }
    return people;
}

/**
 * A twin with the people, settings and rates of the session. `send` sends a recorded row as its caller, and the answer has the recorded IDs.
 * With the `scopes` of an add-on, a row that was sent with an installation token is sent with one again. A recording whose head does not name its
 * callers needs a `context`, which can also name the `managers` of the other people.
 */
export function recordedSession(name, { scopes, context: known } = {}) {
    const { context, environment, recordedAt, rows } = { ...read(name), ...(known && { context: known }) }, scope = grants[environment];
    const workspaceId = rows.find(({ request }) => request.path.startsWith("/workspaces/")).request.path.split("/")[2], { callers, rates, timeZones, workspaceSettings } = context, people = peopleOf(rows, callers);
    // A session asks for each person's managers, and so it shows whom the team manager manages (live-manager-attendance.json rows 0 to 9).
    const asked = context.managers ?? rows.filter(({ path }) => /\/managers$/.test(path)).map(({ request, response }) => ({ userId: request.path.split("/").at(-2), managers: response.map(({ id: manager }) => manager) }));
    const managed = asked.filter(({ managers }) => managers.includes(callers.team_manager)).map(({ userId }) => userId);
    const others = [...new Set([...asked.map(({ userId }) => userId), ...people.keys()])].filter((userId) => !Object.values(callers).includes(userId));
    const worker = (userId, membershipStatus = "ACTIVE") => ({ userId, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus }), who = colleagues(rows);
    const colleague = (userId) => {
        const { name = "A person without a name", roles, membershipStatus, memberships: [{ hourlyRate, costRate } = {}] = [] } = who(userId);
        return { id: userId, ...people.get(userId), name, status: "ACTIVE", settings: { timeZone: "Etc/UTC" }, roles, memberships: [{ ...worker(userId, membershipStatus), ...(hourlyRate && { hourlyRate, costRate }) }] };
    };
    const create = scopes ? options => emulateAddon({ ...options, developer: true, manifest: { key: "example.recorded", scopes }, handler: () => new Response() }) : createClockifyEmulator;
    // The recorder leaves the billing period out of the plan. Every reply of the developer workspace that shows its plan has ENTERPRISE_YEAR_2021.
    const plan = environment === "developer" && context.plan === "ENTERPRISE" ? "ENTERPRISE_YEAR_2021" : context.plan;
    const twin = create({ role: "owner", userId: callers.owner, workspaceId, plan, decisions: "model", now: recordedAt, settings: workspaceSettings, rateLimit: false, seed: {
        users: [...Object.entries(callers).map(([role, userId]) => ({ id: userId, name: role, email: role + "@example.invalid", ...people.get(userId), status: "ACTIVE",
            // The settings say MONDAY for everybody, also beside a profile with another day (live-addon-week-starts.json rows 0 to 4).
            settings: { ...choices[role], timeZone: timeZones[role], weekStart: "MONDAY" },
            // The team manager of the workspace manages two people, and neither of them is a caller (live-roles.json row 8).
            roles: roleBindings(role).map((binding) => binding.role === "TEAM_MANAGER" ? { ...binding, entities: managed.map((item) => ({ id: item, name: who(item).name, membershipStatus: "ACTIVE" })) } : binding),
            memberships: [{ ...worker(userId), ...rates[role] }] })), ...others.map(colleague)],
        memberProfiles: Object.entries(callers).map(([role, userId]) => ({ id: userId, weekStart: profiles[role].weekStart, workCapacity: profiles[role].workCapacity, workingDays: profiles[role].workingDays })) } });
    const { name: workspaceName, imageUrl } = rows.map(({ response }) => response?.filters?.workspace).find(Boolean) ?? twin.workspace;
    Object.assign(twin.workspace, { name: workspaceName, imageUrl });
    // Without the member and the two time entries that a twin starts with.
    twin.state.users.splice(0, Infinity, ...twin.state.users.filter((user) => [...others, ...Object.values(callers)].includes(user.id)));
    twin.state.entries.length = 0;
    // The custom fields that the workspace had before the session. Only the link of a detailed report shows them (live-shared-reports.json row 33).
    const own = new Set(rows.filter(({ method }) => method === "POST").map(({ response }) => response?.id)), link = rows.find(({ response }) => response?.filters && response.customFields);
    const fields = link?.response.customFields.filter((field) => !own.has(field.id)) ?? [];
    twin.state.customFields.push(...fields.map((field) => ({ ...field, workspaceId, entityType: "TIMEENTRY", required: false, onlyAdminCanEdit: false })));
    const local = new Map(), recorded = new Map(), swap = (text, ids) => text.replace(id, (found) => ids.get(found) ?? found), began = Date.parse(recordedAt);
    const ownIds = (record) => JSON.parse(swap(JSON.stringify(record), local)), pair = (theirs, ours) => { local.set(theirs, ours); recorded.set(ours, theirs); };
    /** Clockify and the twin write the entries of a holiday and of time off by themselves. A reply that shows one says which ID it has at Clockify. */
    const learn = ({ id: theirs, type, userId, timeInterval }) => {
        const ours = type && type !== "REGULAR" && twin.state.entries.find((entry) => entry.type === type && entry.userId === userId && entry.timeInterval.start === timeInterval.start);
        if (ours && !recorded.has(ours.id)) pair(theirs, ours.id);
    };
    // A session of a changed setting names the values before the change, and marks the rows of that time.
    const settle = (early) => {
        for (const [name, value] of Object.entries(context.baseline ?? {})) {
            const keys = name.split("."), last = keys.pop(), at = (settings) => keys.reduce((item, key) => item[key], settings);
            at(twin.settings)[last] = structuredClone(early ? value : at(workspaceSettings)[last]);
        }
    };
    return { rows, twin, async send({ role, method, observed, credential, settings, request: { path, query, body }, status, response }) {
        settle(settings === "baseline");
        const caller = role === "owner" ? twin : twin.asUser(callers[role], { settings: twin.settings, ...(scope && { scope }) });
        const init = { method, headers: scopes && credential === "installation token" ? { "X-Addon-Token": twin.authToken } : {} };
        // A request for approval says when it changed. The clock of Clockify and the one of the recorder differ by some tenths of a second. After a
        // resubmission it still has the time of the submission.
        const changed = Date.parse(response?.status?.updatedAt);
        if (observed) await twin.advance(Math.max(0, (changed > began + observed.sentMs - 1000 ? changed : began + observed.receivedMs) - twin.now()));
        if (/\/expenses(\/[0-9a-f]{24})?$/.test(path) && body) {
            init.body = new globalThis.FormData();
            for (const [key, value] of Object.entries(body)) {
                if (value?.base64 !== undefined) init.body.append(key, new globalThis.File([Buffer.from(value.base64, "base64")], value.name, { type: value.type }));
                else init.body.append(key, swap(String(value), local));
            }
        } else if (body) Object.assign(init, { body: swap(JSON.stringify(body), local), headers: { ...init.headers, "Content-Type": "application/json" } });
        // The recording holds the values of a repeated key as a list.
        const search = new URLSearchParams(Object.entries(query ?? {}).flatMap(([key, value]) => [value].flat().map((item) => [key, item])));
        const reply = await caller.fetch(swap(path + (search.size ? "?" + search : ""), local), init);
        const bytes = Buffer.from(await reply.arrayBuffer()), text = bytes.toString();
        const table = method === "POST" && reply.status === 501 && status < 300 && tables.find(([route]) => route.test(path))?.[1];
        if (table) {
            twin.state[table].push(ownIds(response));
            return { status, body: response };
        }
        if (method === "GET" && /\/time-entries$/.test(path) && Array.isArray(response)) response.forEach(learn);
        // A task that comes with a new project shows its ID only in the list of the tasks.
        if (method === "GET" && /\/tasks$/.test(path) && reply.status < 300 && status < 300) for (const task of response.filter((item) => !local.has(item.id))) {
            const ours = JSON.parse(text).find((item) => item.name === task.name && !recorded.has(item.id));
            if (ours) pair(task.id, ours.id);
        }
        // The new templates of one request come back as a list, in the order of the request, and so does a new assignment.
        if (method === "POST" && /\/(templates|assignments\/recurring)$/.test(path) && reply.status < 300 && status < 300) JSON.parse(text).forEach((record, index) => response[index] && pair(response[index].id, record.id));
        const made = ["POST", "PUT"].includes(method) && reply.status < 300 && response?.id ? JSON.parse(text) : {};
        // An expense also makes the ID of its receipt.
        for (const key of ["id", "fileId"]) if (response?.[key] && made[key]) pair(response[key], made[key]);
        // The reply to a payment is the invoice, and a grant of time off has none. Only the lists show their IDs.
        if (method === "GET" && /\/payments$|\/balance\/assignment\/user\//.test(path) && reply.status < 300) JSON.parse(text).forEach((record, index) => response[index] && pair(response[index].id, record.id));
        // The company and the item types of the invoice settings are the workspace's own.
        if (method === "GET" && /\/invoices\/settings$/.test(path) && reply.status < 300) for (const [key, ours] of Object.entries(JSON.parse(text).defaults)) if (/Id$/.test(key)) pair(response.defaults[key], ours);
        // The recorder keeps no file, so the content of a download is null as in the recording. `file` is what it does keep.
        const file = { contentType: reply.headers.get("Content-Type"), contentDisposition: reply.headers.get("Content-Disposition"),
            bytes: bytes.length, startsWith: bytes.toString("hex", 0, 8) };
        return { status: reply.status, file, body: text && /json/.test(file.contentType) ? JSON.parse(swap(text, recorded)) : null };
    } };
}

/**
 * Sends a whole session again. Each answer has the recorded status and refusal, and what `part` takes from a recorded reply is in the reply
 * of the twin too. The cases that `left` matches are sent and not compared.
 */
export async function sameAnswers(name, part, left) {
    const { rows, send, twin } = recordedSession(name);
    try {
        for (const [index, row] of rows.entries()) {
            const { status, body } = await send(row), at = index + " " + row.case;
            if (left?.test(row.case)) continue;
            assert.equal(status, row.status, at + " " + JSON.stringify(body)?.slice(0, 300));
            if (status >= 400) assert.deepEqual([body.code, body.message], [row.response.code, row.response.message], at);
            else assert.deepEqual(part(comparable(body, row.response), row), part(row.response, row), at);
        }
    } finally {
        await twin.close();
    }
}

/**
 * A reply without what a twin cannot repeat: the colours that Clockify picks, the masked IDs of the currencies, the order of the export
 * fields, of the custom fields in the filters of a link, of the people who see a report and of the days and roles in the copy of the workspace, the
 * values of custom fields that the recorder left out, and the text that it masked in the recorded reply. A row of a report is compared with the
 * values that the recorder kept: those of the fields that the session made.
 */
const isTime = (id) => id?.date === id?.timestamp * 1000;
/** The currencies of an expense report. The recorder masked their IDs, so only the form of an ID is compared. */
export const currencyForms = (currencies) => currencies.map(({ _id, workspaceId, ...rest }) => ({ _id: isTime(_id), workspaceId: isTime(workspaceId), ...rest }));
export function comparable(value, recorded = value, key = "") {
    if (recorded === "redacted" && typeof value === "string" && value) return recorded;
    if (/color$/i.test(key) && value) return "(a colour)";
    // The name of the workspace, on an invoice with the company of the settings. The workspace of the twin has another name.
    if (key === "billFrom" && value && recorded) return recorded;
    if (key === "workspaceCurrencies") return currencyForms(value);
    // A shared report has a list of fields here, and the settings of the invoices an object. The days and the roles have two orders in the links of one session.
    // The columns of a link stand by their hashes, and those with one hash place in the order in which its creation had them (live-inactive-field-link.json rows 15 and 20).
    if (["exportFields", "exportVisibleElements", "exportVisibleCustomFieldIds", "workingDays", "approvalRoles", "roles"].includes(key) && value?.every?.((item) => typeof item === "string")) return value.toSorted();
    // The ID of the default currency. No other row of these sessions shows it.
    if (key === "currencyId" && value) return "(an ID)";
    // The order of these people follows from their real IDs, which the recorder replaced. emulator-sharing.test.mjs has IDs with the same places.
    if (key === "visibleToUsers" && value) return value.toSorted((a, b) => (a.id ?? a) < (b.id ?? b) ? -1 : 1);
    if (Array.isArray(value)) return value.map((item, index) => comparable(item, recorded?.[index]));
    if (value === null || typeof value !== "object") return value;
    const cut = (name) => ["customFields", "userCustomFields"].includes(name) && !value.filters, own = (name) => ({ customFieldId }) => recorded[name].some((item) => item.customFieldId === customFieldId);
    return Object.fromEntries(Object.entries(value).filter(([name]) => !cut(name) || recorded?.[name]?.length)
        .map(([name, item]) => [name, comparable(cut(name) ? item.filter(own(name)) : item, recorded?.[name], name)]));
}

// Clockify names the user or the workspace in this message at random (write-errors-repeat-owner.json rows 519 to 528).
const either = (message) => message?.replace(/^(Time entry (?:with ID \S+ )?doesn't belong to) (User|Workspace)$/, "$1 either")
    // The refusal of a project rate for an unknown person names the project or the workspace (rows 259 to 263).
    .replace(/^User doesn't belong to (Project|Workspace)$/, "User doesn't belong to either");
export const same = (row, { status, body }) => status === row.status &&
    (status < 400 || (body?.code === row.response?.code && either(body?.message) === either(row.response?.message)));

/** Whether the twin's answer is the recorded one, with every field of a reply that `comparable` keeps. */
export const sameReply = (row, reply) => same(row, reply) && (row.status >= 400 || isDeepStrictEqual(comparable(reply.body, row.response), comparable(row.response)));

/** Sends a session again and lists the judged rows that `right` does not accept, by default those with another status or refusal. */
export async function differences(name, judged = () => true, right = same) {
    const { rows, twin, send } = recordedSession(name), differ = [];
    try {
        for (const [index, row] of rows.entries()) {
            const reply = await send(row);
            if (judged(row) && !right(row, reply)) {
                differ.push([index, row.role, row.case, row.status, "twin", reply.status, JSON.stringify(reply.body)?.slice(0, 120)].join(" "));
            }
        }
    } finally {
        await twin.close();
    }
    return differ;
}
