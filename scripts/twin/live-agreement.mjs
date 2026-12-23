#!/usr/bin/env node
// Replays each recording of spec/evidence/recordings/ through the twin and compares every value of every reply with Clockify's.
// The state file spec/evidence/live-agreement.json has the counts of each recording and its wrong rows. No count may get worse.
// - live-*.json: the recorder kept whole replies. Each group of differences that stays needs a reason.
// - The older recordings: many probes kept a part of a reply only (keptBy). A reason covers a whole recording. The file has the
//   number of recordings with differences that nobody has explained, and it may only fall.
//   node scripts/twin/live-agreement.mjs --check [<recording>…]   fails when an answer got worse or a reason is missing
//   node scripts/twin/live-agreement.mjs --write                  writes the better counts, and drops a reason without a row
//   node scripts/twin/live-agreement.mjs --accept <recording>…    takes the counts of a recording that is new or recorded again
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";
import { matchRoute } from "../../testkit/emulator-admission.mjs";
import { isDirectInvocation, writeFileAtomic } from "../lib/script-files.mjs";
import { probed, recordedBody, templatePath } from "./coverage-replay.mjs";
import { measureRecorded } from "./measured.mjs";
import { splitOf } from "./split.mjs";

const root = new URL("../../", import.meta.url);
const folder = "spec/evidence/recordings/";
const stateFile = "spec/evidence/live-agreement.json";
const command = "node scripts/twin/live-agreement.mjs ";

const text = value => typeof value === "string";
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const success = status => status >= 200 && status < 300;
const objectId = /\b[0-9a-f]{24}\b/g;
const wholeId = /^[0-9a-f]{24}$/;
/** An ID that the replay never bound has no counterpart on the other side, so both sides read this instead. */
const unbound = "<unbound ID>";
/**
 * The same for a record that the twin cannot have in the replay of an older recording: the workspace had it before the recording began, or the request
 * that made it names such a record. A custom field that no row makes is one too.
 */
const older = unbound + " from before the recording";
const withIds = (value, idOf) => value === undefined ? null : JSON.parse(JSON.stringify(value).replace(objectId, idOf));

// ---- The comparison of two replies ----

/** What the recorder writes in place of people, texts of other records, web addresses and the name of the workspace. */
const standIn = /redacted|Person \d\d|person-\d\d@example\.invalid|https:\/\/example\.invalid\/|zz-workspace|^\(the workspace name\)$/i;
/** An ID in the form of its parts. Its time is the time when the record was made, so the twin's ID has another one. */
const idParts = value => plain(value) && Number.isInteger(value.timestamp) && (value.date === value.timestamp * 1000);
const clock = /^(?:createdAt|updatedAt|changedAt|deletedAt|respondedAt|approvalTime|approvalSubmissionTime)$/;
const seconds = value => Date.parse(/^\d\d:\d\d:\d\d/.test(value) ? "1 Jan 2026 " + value + " UTC" : value) / 1000;
/**
 * Clockify gives these lists in two orders for one state. The hours per day: live-edges-of-a-period rows 99 and 100. The working days and the roles
 * for approvals: live-settings-order rows 0 and 1. The roles of a person: live-roles rows 8 and 10. The export fields: live-invoiced rows 17 and 40.
 * The members of a project: one request after one state, live-project-amounts row 18 and live-settings-rates row 30. The memberships of a
 * person: one read, live-people-filters rows 14 and 31. The features of a workspace: 24 seconds apart, reads-role-owner-nulls row 0 and
 * reads-role-admin-nulls row 0. The custom fields in a detailed report: the entries of one reply have different orders, report-surface-detailed row 34.
 * The hidden zero fields of an invoice: an update and the next read, money-invoices rows 17 and 18. The free days of an assignment: one request
 * three times, live-plan-forms rows 153, 155 and 157.
 */
const withoutOrder = /(?:^|\.)(?:workingDays|totalHoursPerDay|exportFields|features|approvalRoles|roles|roles\[\]\.entities|memberships|visibleZeroFields|excludeDays|timeentries\[\]\.(?:customFields|userCustomFields))$/;
const ofPeople = /(?:^|\.)(?:userIds|memberships)$/;
/** The recorder keeps a person and the workspace whole, or a few chosen fields of them. Only the whole record has this field. */
const wholeBy = { users: "email", workspaces: "name" };

/**
 * The places of a reply that say nothing about the twin: the recorder changed or dropped the value, or the value is the
 * clock or a random choice of Clockify. One of `recorded` and `twin` is undefined when only the other reply has it. `item`
 * tells that they are items of a list, `person` that the items are people, and `page` that the list is the page of the reply.
 */
export const skipped = {
    "masked text": ({ recorded, twin }) => text(recorded) && text(twin) && standIn.test(recorded),
    "time of an ID": ({ recorded, twin }) => idParts(recorded) && idParts(twin),
    "clock": ({ recorded, twin, key }) => clock.test(key) && text(recorded) && text(twin) && Math.abs(seconds(recorded) - seconds(twin)) <= 2,
    "colour that Clockify chose": ({ recorded, twin, key, sent }) => /colou?r$/i.test(key) && text(recorded) && text(twin) && !sent.has(recorded),
    "field that the recorder cut": ({ recorded, cut, item }) => recorded === undefined && cut && !item,
    "custom field of another run": ({ recorded, twin, key, row, item, fields }) => row.foreignFields > 0 && (item ? recorded === undefined && text(twin?.customFieldId) && !fields.has(twin.customFieldId)
        : /^(customField|userCustomFields$)/.test(key) && Array.isArray(recorded) && !recorded.length && twin === undefined),
    "count with other records": ({ recorded, twin, key, partial }) => partial && (isCount(key, recorded) || isTotal(key, recorded)) && Number.isInteger(twin),
    "total of a dropped record": ({ recorded, twin, item, row }) => item && recorded === undefined && row.dropped > 0 && plain(twin) && idOf(twin) === undefined,
    "page with other records": ({ recorded, twin, page, partial }) => page && partial && (recorded === undefined || twin === undefined),
    "people found by a masked name": ({ recorded, twin, page, searched }) => page && searched && (recorded === undefined || twin === undefined),
    "people that the recorder cut": ({ recorded, person, cut }) => person && cut && recorded === undefined,
    "field that an older probe left out": ({ recorded, item, chosen }) => chosen && !item && recorded === undefined,
    "record from before the recording": ({ recorded, twin, item }) => item && twin === undefined && plain(recorded) && (recorded.id ?? recorded._id) === older,
    "custom field from before the recording": ({ recorded, twin }) => twin === undefined && Boolean([recorded].flat().length) && [recorded].flat().every(value => value?.customFieldId === older),
    "count with records from before the recording": ({ recorded, twin, key, before }) => before > 0 && (isCount(key, recorded) || isTotal(key, recorded)) && recorded - twin === before,
    "record that an older probe left out": ({ recorded, twin, row, item, chosen, short }) => (chosen || short) && item && recorded === undefined && plain(twin) && (idOf(twin) ?? "") !== row.probe?.id,
    // Clockify adds the amounts of a report in an order of its own, and a sum of fractions depends on it in the last digit (reports.json row 33).
    "last digit of a sum": ({ recorded, twin }) => Number.isFinite(recorded) && Number.isFinite(twin) && !Number.isInteger(recorded) && Math.abs(recorded - twin) <= Math.abs(recorded) * 1e-14,
    "length of a long text": ({ recorded, twin }) => plain(recorded) && Object.keys(recorded).join() === "length" && text(twin) && twin.length === recorded.length,
};
/** These rules skip whole records. A row that needs one of them, and has no other difference, is not scored. */
const wholeRecords = new Set(["page with other records", "people found by a masked name", "record from before the recording"]);

const isCount = (key, value) => /count$/i.test(key) && Number.isInteger(value);
/** A list of invoices has the number of its records in `total`. */
const isTotal = (key, value) => key === "total" && Number.isInteger(value);
/** What tells one item of a list from the others: its ID, and for a balance its policy and its person. */
const idOf = item => {
    if (!plain(item)) return item;
    const { id, _id, approvalRequest, policyId, userId } = item;
    return [id, _id, approvalRequest?.id, policyId && userId && policyId + " " + userId, userId].find(key => text(key) && !key.includes(unbound) && key.split(" ").every(part => wholeId.test(part)));
};
const labelOf = item => plain(item) ? idOf(item) ?? item.date ?? item.name ?? item.type ?? item : item;

/**
 * Compares two replies and gives each difference with its kind (`missing`, `extra`, `value` or `order`) and its field: the
 * path without numbers, IDs and dates. The items of a list are paired by their ID, not by their place. `fields` are the custom
 * fields that the recording made: the recorder leaves out the values of all others and counts them in `foreignFields`. `chosen`
 * tells that the probe kept only some fields and records, and `cutFields` that it kept each record with some of its fields.
 */
export function compareReplies(recordedReply, twinReply, { action, row, sent = new Set(), others = false, callers = [], fields = new Set(), chosen = false, cutFields = false, onSkip = () => {} }) {
    const query = { ...row.request?.query, ...(plain(row.request?.body) && row.request.body) };
    const users = action.startsWith("users."), wholeKey = wholeBy[action.split(".")[0]];
    const searched = (users || /^scheduling\.(?:list|getUsersCapacityFiltered)$/.test(action)) && [query.name, query.email, query.search].some(Boolean);
    // `total` of a list has the records that the probe left out of this page (row.others), and those of the other pages.
    const onPage = plain(recordedReply) ? (Object.values(recordedReply).find(Array.isArray)?.length ?? 0) + (row.others ?? 0) : 0;
    const partial = others && (Number(query.page ?? 1) > 1 || row.headers?.["last-page"] === "false" || row.others > 0 && recordedReply?.total > onPage);
    const short = row.count > recordedReply?.length; // admin-domain-reads.json keeps the first rows of a list, and its count beside it.
    const skips = place => {
        const rule = Object.keys(skipped).find(name => skipped[name]({ key: "", row, sent, others, searched, partial, fields, chosen, short, ...place }));
        if (rule) onSkip(rule);
        return rule !== undefined;
    };
    /** A count has the records of others too. A whole page shows each record of the recording, and the twin must count those. */
    const ownCounts = object => {
        const pages = Object.values(object).filter(Array.isArray);
        return !others || partial || pages.length !== 1 ? object
            : Object.fromEntries(Object.entries(object).map(([key, value]) => [key, isCount(key, value) || isTotal(key, value) && value === onPage ? pages[0].length : value]));
    };
    /**
     * A person or a group that no request and no head of the recording names, or a record of such a person. The workspace has others than the twin. A record
     * that the recording names is none, also when the recording does not name its caller (lag-people.json row 242).
     */
    const isStranger = (item, field) => {
        const isUnknown = id => id === unbound || id === older;
        if (!plain(item)) return /(?:userIds|userGroupIds)\[\]$/.test(field) && isUnknown(item);
        return isUnknown(item.userId ?? (users && /^\[\](?:\.roles\[\]\.entities\[\])?$/.test(field) ? item.id : undefined)) && (item.id === undefined || isUnknown(item.id));
    };
    const keyOf = item => plain(item) ? item.id ?? item._id ?? item.customFieldId : undefined;
    /** The twin has no record from before the recording, so none that it made for a row of the recording is the same. */
    const areTwo = (recorded, twin) => keyOf(recorded) === older && text(keyOf(twin)) && ![unbound, older].includes(keyOf(twin));

    function lists(recorded, twin, field, cut) {
        const item = field + "[]", page = !field.includes("[]");
        const differ = (a, b) => compare(a, b, item, "", cut);
        const [left, right] = [recorded, twin].map(list => new Map([...list.entries()].filter(([, entry]) => !isStranger(entry, item))));
        const pairs = [], found = [];
        const pair = (i, j) => {
            pairs.push([i, j]);
            found.push(...differ(left.get(i), right.get(j)));
            left.delete(i);
            right.delete(j);
        };
        // Equal items go together first, then each item goes with the one that differs least.
        const pairUp = canBeSame => {
            for (const most of [0, Infinity]) for (const [i, entry] of [...left]) {
                const [least] = [...right].filter(([, other]) => canBeSame(idOf(entry), idOf(other)) && !areTwo(entry, other))
                    .map(([j, other]) => ({ j, count: differ(entry, other).length })).sort((one, two) => one.count - two.count);
                if (least?.count <= most) pair(i, least.j);
            }
        };
        pairUp((one, two) => one !== undefined && isDeepStrictEqual(one, two));
        pairUp((one, two) => one === undefined || two === undefined); // Two different IDs are two records.
        // Clockify sorts a page of people by their names or addresses, and the recorder replaces both.
        const peoplePage = users && page, person = peoplePage || ofPeople.test(field), cutPeople = cut || peoplePage && recorded.length > 0 && !recorded.some(item => Object.hasOwn(item, wholeKey));
        // A workspace has all its members, or the callers alone when the recorder left out the others.
        const callersAlone = action.startsWith("workspaces.") && person && recorded.length > 0 && recorded.every(({ userId }) => callers.includes(userId));
        for (const entry of left.values()) if (!skips({ recorded: entry, item: true, page })) found.push({ kind: "missing", field: item, recorded: entry });
        for (const entry of right.values()) if (!skips({ twin: entry, item: true, page, person, cut: cutPeople || callersAlone && !callers.includes(entry.userId) })) found.push({ kind: "extra", field: item, twin: entry });
        const order = pairs.sort((a, b) => a[0] - b[0]).map(([, j]) => j);
        if (order.some((j, at) => at > 0 && j < order[at - 1]) && !withoutOrder.test(field) && !peoplePage) {
            found.push({ kind: "order", field: item, recorded: pairs.map(([i]) => labelOf(recorded[i])), twin: [...order].sort((a, b) => a - b).map(j => labelOf(twin[j])) });
        }
        return found;
    }

    function compare(recorded, twin, field = "", key = "", cut = false, before = 0) {
        if (isDeepStrictEqual(recorded, twin) || recorded === older && twin === unbound || skips({ recorded, twin, key, cut, before })) return [];
        if (Array.isArray(recorded) && Array.isArray(twin)) return lists(recorded, twin, field, cut);
        if (!plain(recorded) || !plain(twin)) return [{ kind: recorded === undefined ? "extra" : twin === undefined ? "missing" : "value", field, recorded, twin }];
        const inside = cut || wholeKey !== undefined && ["", "[]"].includes(field) && !Object.hasOwn(recorded, wholeKey), own = ownCounts(recorded);
        const pages = Object.values(recorded).filter(Array.isArray), beside = pages.length === 1 ? pages[0].filter(item => keyOf(item) === older).length : 0;
        return [...new Set([...Object.keys(recorded), ...Object.keys(twin)])].flatMap(name =>
            compare(own[name], twin[name], field + "." + (/^(?:<unbound ID>.*|[0-9a-f]{24}|\d{4}-\d\d-\d\d.*)$/.test(name) ? "*" : name), name, inside, beside));
    }
    return compare(recordedReply, twinReply, "", "", cutFields);
}

/** These probes kept whole replies, or a summary in place of one. Every other older probe kept the fields and the records that it asked about. */
const wholeReplies = /^scripts\/live\/(?:whole-reply-probe|money-probe|directory-probe|probe-queue|report-surface-probe|admin-domain-probe|project-manager-probe|reads-\w+)\.mjs/;
/**
 * What the probe of a recording kept: `whole`, `chosen`, or `fields` for the probe that kept every record with the fields of its list `shown`. Undefined
 * for a live recording, which has each reply as Clockify sent it.
 */
export const keptBy = (name, { producer }) => name.startsWith("live-") ? undefined : /^scripts\/live\/entry-rules-probe\.mjs/.test(producer) ? "fields" : wholeReplies.test(producer) ? "whole" : "chosen";

/**
 * Finds the records that the workspace had before an older recording began, with the row that proves it: a reply shows the record before the first write, or
 * a request names it and no row has made it. The twin has none of them. A record that a reply shows after a write can be an effect of that write.
 */
export function fromBefore(rows) {
    const since = new Map(), made = new Set();
    let written = false;
    for (const [index, row] of rows.entries()) {
        const write = success(row.status) && isWrite(row, actionOf(row));
        for (const id of idsIn([row.request, !written && !write && success(row.status) && row.response])) if (!made.has(id) && !since.has(id)) since.set(id, index);
        if (write && row.method === "POST") for (const id of [row.response].flat().map(record => record?.id)) made.add(id);
        written ||= write;
    }
    return since;
}

/** The two sides to compare in an older recording, or the rule that nothing can be compared. */
function olderReply(row, twin, chosen) {
    const recorded = recordedBody(row.response), empty = value => value === null || plain(value) && !Object.keys(value).length;
    if (recorded === undefined) return { rule: "summary of the reply" };
    if (empty(recorded) && !(empty(twin) || twin === "")) return { rule: "reply without its body" };
    if (!chosen) return { recorded, twin };
    // The probe kept the list without the object around it, or one record of the list.
    const lists = plain(twin) ? Object.values(twin).filter(Array.isArray) : [];
    const list = Array.isArray(twin) ? twin : lists.length === 1 && (Array.isArray(recorded) || probed(row, twin) || text(recorded?.id) && !Object.hasOwn(twin, "id")) ? lists[0] : undefined;
    return list ? { recorded: [recorded].flat(), twin: list } : { recorded, twin };
}

/**
 * Clockify checks a missing start and a missing end of a plan in no fixed order, so its text names either one:
 * live-missing-fields.json rows 2, 12, 22 and 32 are one request with both texts. With one of the two dates, the text is fixed.
 */
function namesEitherDate(action, { request: { query, body }, response }, reply) {
    const sent = { ...query, ...(plain(body) && { ...body, ...body.period }) }, open = message => String(message).replace(/\[(?:start|end)\]/g, "[date]");
    return action.startsWith("scheduling.") && !sent.start && !sent.end && open(response?.message) === open(reply.body?.message);
}

/**
 * The texts that are right for each refusal: those that Clockify gave to the same request in the same state, so with no successful write between
 * them. It checks some values in no fixed order. live-two-wrong-values.json rows 12 to 68 are one request, eight times, with three texts.
 */
export function textsInOneState(rows) {
    let state = new Map();
    return rows.map(row => {
        if (success(row.status)) {
            if (isWrite(row, actionOf(row))) state = new Map();
            return undefined;
        }
        const request = JSON.stringify([row.role, row.method, row.request, row.status, row.response?.code]);
        if (!state.has(request)) state.set(request, new Set());
        return state.get(request).add(row.response?.message);
    });
}

/**
 * The class of one row: `equal`, `different`, `unanswered` (the twin gives a 501) or `not scored`, with the differences or
 * with the rule. A row is not scored when its key did not have the role that it names (`lacked`), when its answer needs a record that the recording did not make, or when the recorder
 * dropped the records or the body that the row would show. In an older recording, it is also not scored when Clockify accepts a
 * record that no row shows, and when the twin has another status after the recorder masked a text of the request: the twin then
 * checks another request than Clockify did. `kept` is the word of keptBy. `isOld` tells of an ID that fromBefore found by this row.
 */
export function classify({ action, row, reply, same, lacked = false, unnamed = false, sent, others, callers, texts, fields = new Set(), kept, isOld = () => false }) {
    if (lacked) return { class: "not scored", rule: "key without the role of its label" };
    if (kept && templatePath.test(row.request.path.replaceAll("{workspaceId}", ""))) return { class: "not scored", rule: "path without its IDs" };
    if (unnamed || kept && success(row.status) && reply.unshown) return { class: "not scored", rule: "record that the recording did not make" };
    if (kept && !same.status && textsOf([row.request.query, row.request.body]).has("redacted")) return { class: "not scored", rule: "request with a masked text" };
    if (reply.status === 501) return { class: "unanswered", differences: [{ kind: "unanswered", field: reply.body?.parameter }] };
    if (!same.status) return { class: "different", differences: [{ kind: "status", recorded: row.status, twin: reply.status }] };
    if (!success(row.status)) {
        const otherText = texts?.has(reply.body?.message) || namesEitherDate(action, row, reply);
        const wrong = ["code", "message"].filter(name => !same[name] && !(name === "message" && otherText));
        return wrong.length ? { class: "different", differences: wrong.map(kind => ({ kind, recorded: row.response?.[kind], twin: reply.body?.[kind] })) } : { class: "equal" };
    }
    if (reply.learned) return { class: "not scored", rule: "state from before the recording" };
    if (row.download) return { class: "not scored", rule: "download without its body" };
    const chosen = kept === "chosen", parts = kept && olderReply(row, reply.body, chosen);
    if (parts?.rule) return { class: "not scored", rule: parts.rule };
    const { recorded, twin } = parts ?? { recorded: row.response, twin: reply.body };
    const rules = new Set(), recordedIds = new Set(reply.recordedIds.values());
    // A live recorder leaves out the records from before the recording, and the custom fields that no row makes.
    const foreign = new Set(kept && [...JSON.stringify(recorded).matchAll(/"customFieldId":"([0-9a-f]{24})"/g)].map(([, id]) => id).filter(id => !fields.has(id)));
    // The replay gives the twin whole records of the recording, so the twin can answer with an ID that has no counterpart, such as a tag of a seeded entry.
    const unknown = id => kept && isOld(id) || foreign.has(id) ? older : unbound;
    const differences = compareReplies(withIds(recorded, id => recordedIds.has(id) ? id : unknown(id)), withIds(twin, id => reply.recordedIds.get(id) ?? unknown(id)),
        { action, row, sent, others, callers, fields, chosen, cutFields: kept === "fields", onSkip: rule => rules.add(rule) });
    if (differences.length) return { class: "different", differences };
    const rule = [...rules].find(name => wholeRecords.has(name));
    return rule ? { class: "not scored", rule } : { class: "equal" };
}

/** The group of a difference: the operation, the kind and the field, and for a refusal both answers without IDs and names. */
export function groupOf(action, { kind, field = "", recorded, twin }) {
    const short = value => text(value) ? value.replace(objectId, "*").replace(/\bzz-live-[\w-]+/g, "*") : value ?? null;
    return ["status", "code", "message"].includes(kind) ? { action, kind, recorded: short(recorded), twin: short(twin) } : { action, kind, field };
}

// ---- The replay of the recordings ----

const read = name => JSON.parse(readFileSync(new URL(folder + name, root), "utf8"));
/** The recordings that have requests. A few have another thing, such as the scopes of a token. */
export const recordings = () => readdirSync(new URL(folder, root)).filter(name => name.endsWith(".json") && Array.isArray(read(name).rows)).sort();
/** Whether each group of differences needs a reason of its own. The recorder of the live recordings kept whole replies. */
const isLive = name => name.startsWith("live-");

const textsOf = (value, found = new Set()) => {
    if (text(value)) found.add(value);
    else if (value !== null && typeof value === "object") for (const item of Object.values(value)) textsOf(item, found);
    return found;
};
const actionOf = row => matchRoute({ method: row.method, path: row.request.path })?.action ?? row.method + " " + row.path;
const isWrite = (row, action) => row.method !== "GET" && operations().get(action)?.effect !== "read";
const idsIn = value => JSON.stringify(value ?? null).match(objectId) ?? [];
/** The custom fields that the recording made. */
export const madeFields = rows => new Set(rows.filter(row => actionOf(row) === "customFields.createForWorkspace" && success(row.status)).map(row => row.response.id));
const columns = { "equal": "equal", "unanswered": "unanswered", "different": "different", "not scored": "notScored" };

/**
 * Finds the effects of a write that the twin did not take as Clockify did: Clockify refused it and the twin did not, or the
 * other way round. Each row goes through the function in the order of the recording. It gives the index of the first such
 * write whose records the row shows. `known` are the IDs that stand in most rows: the workspace and the callers.
 */
export function effectFinder(known) {
    const untaken = [];
    return ({ index, action, row, reply }) => {
        const records = new Set([...idsIn([row.request, row.response]), ...idsIn(reply.body).map(id => reply.recordedIds.get(id) ?? id)]);
        const cause = untaken.find(write => write.records.some(id => records.has(id)))?.index;
        if (isWrite(row, action) && success(row.status) !== success(reply.status)) {
            untaken.push({ index, records: [...records].filter(id => !known.includes(id)) });
        }
        return cause;
    };
}

/**
 * Replays the recordings. `counts` has the four counts of each one and the indexes of its wrong rows. `rows` has each row
 * that is not equal; `follows` names the write that a wrong row is an effect of.
 */
export async function replayRecordings(names = recordings()) {
    const counts = {}, rows = [], about = new Map();
    const factsOf = (name, run) => {
        const callers = Object.values(run.context?.callers ?? {}); // Many older recordings do not name them.
        return { callers, kept: keptBy(name, run), texts: textsInOneState(run.rows), sent: textsOf(run.rows.map(row => [row.request?.query, row.request?.body])), others: new Set(run.rows.filter(row => row.dropped || row.others).map(actionOf)), since: fromBefore(run.rows),
            effectOf: effectFinder(["000000000000000000000001", ...callers]), fields: madeFields(run.rows) };
    };
    await measureRecorded(names.map(name => folder + name), (score, row, reply, run) => {
        const recording = score.file.slice(folder.length), action = actionOf(row), { index } = score;
        if (!about.has(recording)) about.set(recording, factsOf(recording, run));
        const { texts, others, effectOf, since, ...facts } = about.get(recording), follows = effectOf({ index, action, row, reply });
        const judged = classify({ action, row, reply, same: score.same, lacked: score.lacked, unnamed: score.unbound, others: others.has(action), texts: texts[index], isOld: id => since.get(id) <= index, ...facts });
        if (judged.rule === "record that the recording did not make" && success(row.status) && !success(reply.status) && row.method === "POST") since.set(row.response?.id, index);
        const count = counts[recording] ??= { equal: 0, unanswered: 0, different: 0, notScored: 0, wrong: [] };
        count[columns[judged.class]]++;
        if (judged.differences) count.wrong.push(index);
        if (judged.class === "equal") return;
        rows.push({ recording, index, role: score.role, case: score.case, action, method: row.method, request: row.request, ...judged, ...(judged.differences && { follows }),
            heldOut: score.split === "held-out", recorded: { status: row.status, body: row.response }, twin: { status: reply.status, body: reply.body } });
    });
    return { counts, rows };
}

// ---- The state file ----

/**
 * The groups that need a reason, the largest first: those of the live recordings. A row after a write that the twin did not take needs one too:
 * two requests that name the same record can each have a cause of their own (live-more-time-forms.json rows 12 and 275). A held-out recording
 * (split.mjs) gives counts only: no rule of the twin may come from it.
 */
export function groupsOf(rows) {
    const groups = new Map();
    for (const row of rows.filter(({ recording, differences, heldOut }) => isLive(recording) && differences && !heldOut)) {
        for (const difference of row.differences) {
            const match = groupOf(row.action, difference), key = JSON.stringify(match);
            if (!groups.has(key)) groups.set(key, { match, rows: [], examples: [] });
            const group = groups.get(key);
            if (group.rows.at(-1) !== row) group.rows.push(row), group.examples.push(difference);
        }
    }
    return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
}

/** An entry covers one group, or the groups of several fields when its `field` is a list. */
const covers = ({ match: { field: fields, ...match } }, { match: { field, ...group } }) =>
    isDeepStrictEqual(match, group) && (field === undefined ? fields === undefined : [fields].flat().includes(field));
const evidenceOf = ({ recording, index }) => folder + recording + "#rows/" + index;
const rowsOf = (entry, groups) => [...new Set(groups.filter(group => covers(entry, group)).flatMap(group => group.rows))];
/**
 * The counts that are worse: fewer equal rows, more wrong answers, or more rows without Clockify's answer. A 501 in place of a
 * wrong answer is no loss: the emulator then says that it does not know.
 */
const worseCounts = (now, was) => Object.entries({ equal: now.equal < was.equal, different: now.different > was.different,
    unanswered: now.different + now.unanswered > was.different + was.unanswered }).filter(([, worse]) => worse).map(([key]) => key);

/** The older recordings with a difference and without a reason. Nobody reads a held-out one, so nobody can explain it. */
const unexplainedIn = ({ reasons = [] }, counts) => Object.keys(counts).filter(name => !isLive(name) && splitOf(name) !== "held-out" && counts[name].wrong.length && !reasons.some(entry => entry.recordings.includes(name)));

const show = value => {
    const shown = value === undefined ? "nothing" : JSON.stringify(value);
    return shown.length > 400 ? shown.slice(0, 400) + "…" : shown;
};
/** One row with both answers, so that a reader can repair it without this script. `fields` names every field of one cause. */
export function describe({ recording, index, role, case: name, action, method, request, recorded, twin, heldOut, follows }, difference, fields = [difference.field ?? ""]) {
    const { kind } = difference, field = fields.join(", "), whole = ["status", "code", "message", "unanswered"].includes(kind);
    const query = new URLSearchParams(request.query ?? {}).toString();
    return "  " + recording + " row " + index + " (" + role + ", " + name + "): " + action + ", " + kind + (field && " at " + field) + (follows === undefined ? "" : ", after the write in row " + follows) +
        "\n    request:  " + method + " " + request.path + (query && "?" + query) + (request.body ? " " + show(request.body) : "") +
        "\n    Clockify: " + (heldOut ? "not shown, because the recording is held out (scripts/twin/split.mjs)" : recorded.status + " " + show(whole ? recorded.body : difference.recorded)) +
        "\n    twin:     " + twin.status + " " + show(whole ? twin.body : difference.twin);
}
const some = (list, most = 5) => list.slice(0, most).join("\n") + (list.length > most ? "\n  and " + (list.length - most) + " more" : "");

/** What is wrong with the replay or with the file, one text each. Without `whole`, only some recordings were replayed. */
export function problems(state, { counts, rows }, whole = true) {
    const found = [], groups = groupsOf(rows);
    for (const [name, now] of Object.entries(counts)) {
        const was = state.recordings[name];
        if (!was) {
            found.push(name + " is not in " + stateFile + ". Run: " + command + "--accept " + name);
            continue;
        }
        const own = rows.filter(row => row.recording === name), fresh = own.filter(({ index, differences }) => differences && !was.wrong.includes(index));
        const worse = worseCounts(now, was);
        if (!fresh.length && !worse.length) continue;
        const shown = fresh.length ? [...fresh.filter(({ follows }) => follows === undefined), ...fresh.filter(({ follows }) => follows !== undefined)] : own.filter(row => worse.includes(columns[row.class]) || row.class === "not scored" && worse.includes("equal"));
        found.push(name + " got worse: " + ["equal", "unanswered", "different", "notScored"].map(key => key + " " + now[key] + (now[key] === was[key] ? "" : " (was " + was[key] + ")")).join(", ") + ".\n" +
            some(shown.map(row => row.differences ? describe(row, row.differences[0]) : "  " + name + " row " + row.index + " (" + row.role + ", " + row.case + "): " + row.action + " is not scored: " + row.rule)));
    }
    // Groups with the same rows have one cause, such as a person whose settings the twin does not show. One entry covers them.
    const open = groups.filter(group => !state.groups.some(entry => covers(entry, group)));
    for (const [{ match, rows: own, examples }, ...others] of Map.groupBy(open, group => JSON.stringify([{ ...group.match, field: 0 }, group.rows.map(evidenceOf)])).values()) {
        const fields = [match, ...others.map(group => group.match)].map(({ field }) => field ?? "");
        found.push(own.length + (own.length === 1 ? " row differs" : " rows differ") + " without a reason in " + stateFile + ".\n" + describe(own[0], examples[0], fields) +
            "\n    Repair the twin, or add this to \"groups\" with the reason why no rule can exist:\n    " +
            JSON.stringify({ match: others.length ? { ...match, field: fields } : match, evidence: evidenceOf(own[0]), reason: "" }));
    }
    for (const entry of state.groups) {
        const own = rowsOf(entry, groups), name = "The reason for " + JSON.stringify(entry.match);
        if (!entry.reason?.trim()) found.push(name + " has no text.");
        if (!whole) continue;
        if (!own.length) found.push(name + " has no row any more. Run: " + command + "--write");
        else if (entry.count === undefined) found.push(name + " has no count. Run: " + command + "--write");
        else if (own.length > entry.count) {
            const added = own.find(row => !state.recordings[row.recording]?.wrong.includes(row.index)) ?? own.at(-1);
            found.push(name + " has " + own.length + " rows, and its count is " + entry.count + ".\n" + describe(added, added.differences.find(difference => covers(entry, { match: groupOf(added.action, difference) }))));
        } else if (!own.some(row => evidenceOf(row) === entry.evidence)) found.push(name + " names " + entry.evidence + ", and that row is not in the group. Run: " + command + "--write");
        for (const field of [entry.match.field].flat().filter(field => own.length && !groups.some(group => covers({ match: { ...entry.match, field } }, group)))) {
            found.push(name + " names the field " + field + ", and no row differs there any more. Run: " + command + "--write");
        }
    }
    for (const { recordings: names, reason, lacked } of state.reasons ?? []) {
        const name = "The reason for " + names.join(", "), done = names.filter(recording => !counts[recording]?.wrong.length);
        if (!reason?.trim()) found.push(name + " has no text.");
        if (whole && done.length && !lacked) found.push("The reason for " + done.join(", ") + " has no row any more. Run: " + command + "--write");
    }
    const unexplained = unexplainedIn(state, counts);
    if (whole && unexplained.length > (state.unexplained ?? 0)) {
        found.push(unexplained.length + " older recordings have differences that nobody has explained, and " + stateFile + " allows " + (state.unexplained ?? 0) + ": " + unexplained.join(", ") +
            ".\n    Repair the twin, or add an entry to \"reasons\": {\"recordings\": [\"" + unexplained[0] + "\"], \"reason\": \"\"}");
    }
    if (whole) for (const name of Object.keys(state.recordings)) if (!counts[name]) found.push(name + " is in " + stateFile + " and not in " + folder + ". Run: " + command + "--write");
    return found;
}

const byName = (a, b) => JSON.stringify(a.match) < JSON.stringify(b.match) ? -1 : 1;

/**
 * The state with each better count, by worseCounts. No entry is added. An entry without a row goes, and so does a field or a
 * recording without a row, but not a reason that names the role which a key lacked: other builders read it (lacked-roles.mjs). An example that is no row of the group any more gives way to the first row that is.
 */
export function improved(state, { counts, rows }) {
    const groups = groupsOf(rows), recordings = {};
    for (const [name, now] of Object.entries(counts)) {
        const was = state.recordings[name];
        if (!was) continue;
        const different = Math.min(was.different, now.different), unanswered = Math.min(was.different + was.unanswered, now.different + now.unanswered) - different;
        recordings[name] = { equal: Math.max(was.equal, now.equal), unanswered, different, notScored: now.notScored, wrong: was.wrong.filter(index => now.wrong.includes(index)) };
    }
    const reasons = (state.reasons ?? []).map(entry => ({ ...entry, recordings: entry.recordings.filter(name => entry.lacked || counts[name]?.wrong.length) })).filter(entry => entry.recordings.length);
    const { schemaVersion, unexplained = Infinity } = state;
    return { schemaVersion, unexplained: Math.min(unexplained, unexplainedIn({ reasons }, counts).length), recordings, groups: state.groups.flatMap(({ match, count = Infinity, evidence, ...entry }) => {
        const own = rowsOf({ match }, groups);
        if (!own.length) return [];
        const fields = [match.field].flat().filter(field => groups.some(group => covers({ match: { ...match, field } }, group)));
        return [{ match: Array.isArray(match.field) ? { ...match, field: fields } : match, count: Math.min(count, own.length),
            evidence: own.some(row => evidenceOf(row) === evidence) ? evidence : evidenceOf(own[0]), ...entry }];
    }).sort(byName), reasons };
}

/** The state with the counts of these recordings as they are now. The count of an entry goes up by their rows at most. */
export function accepted(state, { counts, rows }, names) {
    const groups = groupsOf(rows);
    return { ...state, recordings: { ...state.recordings, ...Object.fromEntries(names.map(name => [name, counts[name]])) },
        groups: state.groups.map(entry => {
            const own = rowsOf(entry, groups), theirs = own.filter(({ recording }) => names.includes(recording)).length;
            return entry.count === undefined ? entry : { ...entry, count: Math.min(entry.count + theirs, Math.max(entry.count, own.length)) };
        }) };
}

/** The file as text, with each list of numbers on one line. */
const format = state => JSON.stringify(state, null, 2).replace(/\[\s+([\d,\s]+?)\s+\]/g, (_, list) => "[" + list.replace(/\s+/g, " ") + "]") + "\n";

/** The counts of some recordings in one line. A wrong status is a refusal in place of a success, the other way round, or another refusal. */
function totals(title, { counts, rows }, pick) {
    const total = key => Object.entries(counts).reduce((sum, [name, count]) => sum + (pick(name) ? count[key] : 0), 0), own = rows.filter(({ recording }) => pick(recording));
    const rules = Object.entries(Object.groupBy(own.filter(({ rule }) => rule), ({ rule }) => rule)).map(([rule, { length }]) => length + " " + rule).sort((a, b) => parseInt(b) - parseInt(a));
    return Object.keys(counts).filter(pick).length + " " + title + " recordings: " + total("equal") + " rows equal, " + total("different") + " different (" + own.filter(({ differences }) => differences?.[0].kind === "status").length + " with another status), " +
        total("unanswered") + " with a 501, " + total("notScored") + " not scored (" + rules.join("; ") + ").";
}

export function summary(state, { counts, rows }) {
    const wrong = rows.filter(({ recording, differences }) => isLive(recording) && differences), older = Object.keys(counts).filter(name => !isLive(name) && counts[name].wrong.length);
    const better = Object.entries(counts).filter(([name, now]) => state.recordings[name] && worseCounts(state.recordings[name], now).length).length;
    const unknown = Object.entries(counts).reduce((sum, [name, now]) => sum + Math.max(0, now.unanswered - (state.recordings[name] ?? now).unanswered), 0);
    return totals("live", { counts, rows }, isLive) + "\n" +
        "Of the wrong rows, " + wrong.filter(({ follows }) => follows !== undefined).length + " come after a write that the twin did not take as Clockify did, and " + wrong.filter(({ heldOut }) => heldOut).length + " are in held-out recordings.\n" +
        totals("older", { counts, rows }, name => !isLive(name)) + "\n" +
        unexplainedIn(state, counts).length + " older recordings have differences that nobody has explained yet. " + older.filter(name => splitOf(name) === "held-out").length + " more are held out, so nobody reads them." +
        (unknown ? "\n" + unknown + " more rows than " + stateFile + " says get a 501." : "") +
        (better ? "\n" + better + " recordings are better than " + stateFile + " says. Run: " + command + "--write" : "");
}

class LiveAgreementError extends Error {}

export async function main(args, print = console.log) {
    const [mode, ...names] = args, all = recordings();
    if (!["--check", "--write", "--accept"].includes(mode) || names.some(name => !all.includes(name)) || (mode === "--write" && names.length > 0) || (mode === "--accept" && names.length === 0)) {
        throw new LiveAgreementError("Usage: " + command + "--check [<recording>…] | --write | --accept <recording>…\nA recording is the name of a file in " + folder + ", such as " + all[0]);
    }
    const file = new URL(stateFile, root), whole = mode !== "--check" || names.length === 0;
    const state = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { schemaVersion: 1, recordings: {}, groups: [] };
    const result = await replayRecordings(whole ? all : names);
    const next = mode === "--check" ? state : improved(mode === "--accept" ? accepted(state, result, names) : state, result);
    if (mode !== "--check") writeFileAtomic(fileURLToPath(file), format(next));
    print(summary(next, result));
    const found = problems(next, result, whole);
    if (found.length) throw new LiveAgreementError(found.join("\n\n") + "\n\n" + found.length + (found.length === 1 ? " problem." : " problems."));
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    try {
        await main(process.argv.slice(2));
    } catch (error) {
        console.error(error instanceof LiveAgreementError ? error.message : error);
        process.exitCode = 1;
    }
}
