#!/usr/bin/env node
// Measures the filters, groupings, orders and refusals of the report API on the developer workspace, with
// complete replies. report-measure-probe.mjs keeps selected fields only, so it cannot decide what a row or a
// group contains.
//
// World: two weeks around 2019-05-01, a range that holds no other entry (the run checks it first). Five projects
// (two clients, one project without a client, one private, one archived), two tasks (one done), three tags (one
// archived), one user group, two custom fields, and entries of four role keys. Every record has the prefix
// zz-report- and is removed before the script ends, also when it fails. The
// project manager key is not used: verifyActorRole found no project manager in the workspace on 2026-12-22.
//
// Usage: node scripts/live/report-surface-probe.mjs <phase>[,<phase>] <output directory>
// The keys come from roleKeys() (scripts/sealed/live-walk.mjs) and are never written. Every request passes
// checkTarget, so it reaches the pinned workspace only.
import { writeFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE, checkTarget, evidenceText } from "./developer-recording.mjs";
import { verifyActorRole } from "./elevation.mjs";
import { redactor } from "./invoice-units-probe.mjs";

const API = "https://developer.clockify.me/api/v1", REPORTS = "https://developer.clockify.me/report/v1";
const ROOT = "/workspaces/" + DEVELOPER_WORKSPACE;
const PREFIX = "zz-report-";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const OPERATIONS = {
    detailed: "generateDetailedReport", summary: "generateSummaryReport", weekly: "generateWeeklyReport",
    attendance: "generateAttendanceReport", "expenses/detailed": "generateDetailedReportV1",
};

/** Names and emails of the workspace's people become ranks in name order, so that a name order stays visible. */
export function personMask(users) {
    const order = [...users].sort((a, b) => a.name.localeCompare(b.name));
    const swaps = order.flatMap((user, index) => {
        const label = String(index + 1).padStart(2, "0");
        return [[user.email, "person-" + label + "@example.invalid"], [user.name, "Person " + label]];
    }).filter(([text]) => text).flatMap(([text, label]) => [[text, label], [text.toLowerCase(), label.toLowerCase()]])
        .sort((a, b) => b[0].length - a[0].length);
    const mask = (value, key = "") => {
        if (Array.isArray(value)) return value.map((item) => mask(item, key));
        if (value && typeof value === "object") {
            return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, mask(item, name)]));
        }
        if (typeof value !== "string") return value;
        if (/image|picture|avatar|logo/i.test(key)) return "https://example.invalid/image.png";
        return swaps.reduce((text, [from, to]) => text.replaceAll(from, to), value);
    };
    return mask;
}

export function createProbe(keys, run) {
    const rows = [], redact = redactor(DEVELOPER_WORKSPACE);
    redact(DEVELOPER_WORKSPACE);
    let mask = (value) => value, last = 0;
    async function call(name, role, method, base, tail, body, { operationId, form, query } = {}) {
        const search = query ? "?" + new URLSearchParams(query) : "";
        const url = base + ROOT + tail + search;
        checkTarget(url);
        const headers = { "X-Api-Key": keys[role], ...(!form && body !== undefined && { "Content-Type": "application/json" }) };
        for (let attempt = 0; ; attempt += 1) {
            await wait(Math.max(0, last + 510 - Date.now()));
            last = Date.now();
            const response = await fetch(url, { method, headers, redirect: "error",
                body: form ?? (body === undefined ? undefined : JSON.stringify(body)) });
            const receivedMs = Date.now(), text = await response.text();
            if (response.status === 429 && attempt < 3) {
                await wait(30_000);
                continue;
            }
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = "(not JSON, " + text.length + " characters)"; }
            const page = response.headers.get("Last-Page")?.toLowerCase();
            rows.push({ case: name, role, ...(operationId && { operationId }), method, status: response.status,
                request: { path: ROOT + tail, ...(query && { query }), ...(body !== undefined && { body }) },
                ...(page && { lastPage: page === "true" }), observed: { sentMs: last, receivedMs }, response: data });
            return { status: response.status, data };
        }
    }
    const api = (name, role, method, tail, body, extra) => call(name, role, method, API, tail, body, extra);
    const report = (verb, name, body, role = "owner") =>
        call(verb + "." + name, role, "POST", REPORTS, "/reports/" + verb, body, { operationId: OPERATIONS[verb] });
    const shared = (name, role, method, tail, body, query) =>
        call("shared." + name, role, method, REPORTS, "/shared-reports" + tail, body, { query });
    async function must(...args) {
        const answer = await api(...args);
        if (answer.status >= 300) throw new Error(args[0] + " answered " + answer.status);
        return answer.data;
    }
    return { api, report, shared, must, people: (users) => { mask = personMask(users); }, rows,
        text: (context) => evidenceText(redact(mask({ ...context, rows })), Object.values(keys)), run };
}

export const RANGE = { dateRangeStart: "2019-04-29T00:00:00.000Z", dateRangeEnd: "2019-05-12T23:59:59.999Z" };
const at = (start, seconds) => ({ start, end: new Date(Date.parse(start) + seconds * 1000).toISOString().replace(".000Z", "Z") });

async function build(probe, undo) {
    const { must, api, run } = probe, name = (text) => PREFIX + run + " " + text;
    const world = { users: {}, name };
    const roster = (await probe.api("roster", "owner", "GET", "/users", undefined, { query: rosterQuery })).data;
    probe.people(roster);
    probe.rows.length = 0;
    const empty = await probe.report("detailed", "world.empty", { ...RANGE, timeZone: "UTC", amountShown: "HIDE_AMOUNT", detailedFilter: { page: 1, pageSize: 50 } });
    if (empty.data?.timeentries?.length !== 0) throw new Error("The range already holds entries.");
    const make = async (key, tail, body, remove) => {
        const data = await must("world." + key, "owner", "POST", tail, body);
        undo.unshift(() => remove(data.id));
        return data.id;
    };
    const client = (key, text) => make(key, "/clients", { name: name(text) }, async (id) => {
        await api("undo.client", "owner", "PUT", "/clients/" + id, { name: name(text), archived: true });
        await api("undo.client", "owner", "DELETE", "/clients/" + id);
    });
    world.CA = await client("client-CA", "Client Able");
    world.CB = await client("client-CB", "client baker");
    const project = (key, text, body) => make(key, "/projects", { name: name(text), isPublic: true, ...body }, async (id) => {
        await api("undo.project", "owner", "PUT", "/projects/" + id, { archived: true });
        await api("undo.project", "owner", "DELETE", "/projects/" + id);
    });
    world.PA = await project("project-PA", "Alpha", { clientId: world.CA, billable: true, hourlyRate: { amount: 3333 }, costRate: { amount: 1111 } });
    world.PB = await project("project-PB", "beta", { clientId: world.CB, billable: false });
    world.PC = await project("project-PC", "Gamma", { billable: true, hourlyRate: { amount: 10000 } });
    world.PD = await project("project-PD", "Delta", { clientId: world.CA, billable: true, isPublic: false, hourlyRate: { amount: 5000 }, costRate: { amount: 700 } });
    world.PE = await project("project-PE", "Epsilon", { clientId: world.CB, billable: true, hourlyRate: { amount: 2000 } });
    const task = (key, projectId, text) => make(key, "/projects/" + projectId + "/tasks", { name: name(text) }, async (id) => {
        await api("undo.task", "owner", "PUT", "/projects/" + projectId + "/tasks/" + id, { name: name(text), status: "DONE" });
        await api("undo.task", "owner", "DELETE", "/projects/" + projectId + "/tasks/" + id);
    });
    world.T1 = await task("task-T1", world.PA, "Task one");
    world.T2 = await task("task-T2", world.PA, "a second task");
    world.T3 = await task("task-T3", world.PC, "Task one");
    const tag = (key, text) => make(key, "/tags", { name: name(text) }, (id) => api("undo.tag", "owner", "DELETE", "/tags/" + id));
    world.G1 = await tag("tag-G1", "Tag one");
    world.G2 = await tag("tag-G2", "tag two");
    world.G3 = await tag("tag-G3", "Tag three");
    const field = (key, text, type) => make(key, "/custom-fields", { name: name(text), type, entityType: "TIMEENTRY", status: "VISIBLE", ...(type === "TXT" && { workspaceDefaultValue: null }) },
        (id) => api("undo.custom-field", "owner", "DELETE", "/custom-fields/" + id));
    world.F1 = await field("field-F1", "Text field", "TXT");
    world.F2 = await field("field-F2", "Number field", "NUMBER");
    const entry = async (key, role, start, seconds, body) => {
        const { data, status } = await api("world.entry-" + key, role, "POST", "/time-entries",
            { ...at(start, seconds), billable: false, ...body, ...(body.description !== undefined && { description: body.description && name(body.description) }) });
        if (status >= 300) return console.warn("entry " + key + " answered " + status, data?.message);
        undo.unshift(() => api("undo.entry", role, "DELETE", "/time-entries/" + data.id));
        world[key] = data.id;
        world.users[role] = data.userId;
    };
    const { PA, PB, PC, PD, PE, T1, T2, T3, G1, G2, G3, F1, F2 } = world;
    await entry("e1", "owner", "2019-04-29T08:00:00Z", 5400, { projectId: PA, taskId: T1, tagIds: [G1], billable: true, description: "alpha build",
        customFields: [{ customFieldId: F1, value: "north" }, { customFieldId: F2, value: 7 }] });
    await entry("e2", "owner", "2019-04-30T23:30:00Z", 3600, { projectId: PA, tagIds: [G1, G2], billable: true, description: "Midnight release" });
    await entry("e3", "admin", "2019-05-01T09:00:00Z", 2700, { projectId: PB, description: "" });
    await entry("e4", "member", "2019-05-01T09:00:00Z", 1200, { projectId: PA, taskId: T2, tagIds: [G2], billable: true, description: "alpha review",
        customFields: [{ customFieldId: F1, value: "North-East" }, { customFieldId: F2, value: 12 }] });
    await entry("e5", "member", "2019-05-02T10:00:00Z", 3600, { projectId: PC, taskId: T3, billable: true, description: "gamma" });
    await entry("e6", "team_manager", "2019-05-02T10:30:00Z", 3600, { projectId: PB, tagIds: [G3], billable: true, description: "beta support" });
    await entry("e7", "admin", "2019-05-03T13:00:00Z", 7200, { projectId: PC, description: "Gamma plan" });
    await entry("e8", "owner", "2019-05-04T10:00:00Z", 1800, { projectId: PD, billable: true, description: "delta" });
    await entry("e9", "owner", "2019-05-05T22:30:00Z", 9000, { projectId: PE, billable: true, description: "epsilon" });
    await entry("e10", "member", "2019-05-08T06:00:00Z", 754, { projectId: PA, billable: true, description: "alpha build" });
    await entry("e11", "owner", "2019-05-09T12:00:00Z", 1800, { projectId: PB, type: "BREAK", description: "lunch" });
    // The user of an entry is the owner of the key. A row's role is what the roster gives that user, so a key without its role ends the run.
    for (const role of ["owner", "admin", "team_manager", "member"]) verifyActorRole(roster, world.users[role], role);
    world.UG = await make("group-UG", "/user-groups", { name: name("Group") }, (id) => api("undo.group", "owner", "DELETE", "/user-groups/" + id));
    for (const role of ["member", "team_manager"]) await must("world.group-member", "owner", "POST", "/user-groups/" + world.UG + "/users", { userId: world.users[role] });
    // After the entries exist: an archived project, a finished task, an archived tag and an invoiced entry.
    await must("world.archive-project", "owner", "PUT", "/projects/" + PE, { archived: true });
    await must("world.finish-task", "owner", "PUT", "/projects/" + PA + "/tasks/" + T2, { name: name("a second task"), status: "DONE" });
    await must("world.archive-tag", "owner", "PUT", "/tags/" + G3, { name: name("Tag three"), archived: true });
    await must("world.invoiced", "owner", "PATCH", "/time-entries/invoiced", { timeEntryIds: [world.e5], invoiced: true });
    return world;
}

const rosterQuery = { "page-size": "200", "include-roles": "true", memberships: "WORKSPACE" };

const base = { ...RANGE, timeZone: "UTC", exportType: "JSON", amountShown: "EARNED" };
const detail = (extra = {}, filter = {}) => ({ ...base, detailedFilter: { page: 1, pageSize: 50, ...filter }, ...extra });
const groups = (list, extra = {}, filter = {}) => ({ ...base, summaryFilter: { groups: list, ...filter }, ...extra });
const week = (group, subgroup, extra = {}) => ({ ...base, dateRangeEnd: "2019-05-05T23:59:59.999Z", weeklyFilter: { group, subgroup }, ...extra });
const ids = (list, contains = "CONTAINS", status = "ALL") => ({ ids: list, contains, status });

const phases = {
    // What a report reads from people: membership, zone, week start, capacity and working days. 
    async people({ api, report, people }) {
        const roster = await api("roster", "owner", "GET", "/users", undefined, { query: rosterQuery });
        people(roster.data);
        for (const user of roster.data) await api("profile", "owner", "GET", "/member-profile/" + user.id);
        for (const role of ["owner", "team_manager", "member"]) {
            for (const list of [undefined, ["USER"], ["DATE"], ["DATE", "USER"]]) {
                await report("attendance", "people-" + (list?.join("-") ?? "all"), { dateRangeStart: "2019-04-15T00:00:00.000Z", dateRangeEnd: "2019-04-16T23:59:59.999Z",
                    attendanceFilter: { page: 1, pageSize: 200, ...(list && { groups: list }) } }, role);
            }
        }
    },
    async detailed({ report }, w) {
        for (const amountShown of ["EARNED", "COST", "PROFIT", "HIDE_AMOUNT"]) await report("detailed", "measure-" + amountShown, detail({ amountShown }));
        await report("detailed", "measure-default", detail({ amountShown: undefined }));
        await report("detailed", "amounts-all", detail({ amountShown: undefined, amounts: ["EARNED", "COST", "PROFIT"] }));
        for (const sortColumn of ["ID", "DESCRIPTION", "USER", "DURATION", "DATE", "ZONED_DATE", "NATURAL", "USER_DATE"]) {
            for (const sortOrder of ["ASCENDING", "DESCENDING"]) await report("detailed", "sort-" + sortColumn + "-" + sortOrder, detail({ sortOrder }, { sortColumn }));
        }
        await report("detailed", "sort-order-only", detail({ sortOrder: "ASCENDING" }));
        const filters = {
            "users-only": { users: ids([w.users.owner, w.users.member], "CONTAINS_ONLY") },
            "users-not": { users: ids([w.users.owner], "DOES_NOT_CONTAIN") },
            "users-active": { users: ids([w.users.owner], "CONTAINS", "ACTIVE") },
            "users-inactive": { users: ids([w.users.owner], "CONTAINS", "INACTIVE") },
            "users-empty": { users: ids([]) },
            "groups-in": { userGroups: ids([w.UG]) },
            "groups-not": { userGroups: ids([w.UG], "DOES_NOT_CONTAIN") },
            "groups-and-users": { userGroups: ids([w.UG]), users: ids([w.users.owner]) },
            "clients-in": { clients: ids([w.CA]) },
            "clients-not": { clients: ids([w.CA], "DOES_NOT_CONTAIN") },
            "clients-empty": { clients: ids([]) },
            "clients-and-projects": { clients: ids([w.CA]), projects: ids([w.PC]) },
            "projects-in": { projects: ids([w.PA, w.PC]) },
            "projects-not": { projects: ids([w.PA], "DOES_NOT_CONTAIN") },
            "projects-active": { projects: ids([w.PA, w.PE], "CONTAINS", "ACTIVE") },
            "projects-archived": { projects: ids([w.PA, w.PE], "CONTAINS", "ARCHIVED") },
            "projects-empty-active": { projects: ids([], "CONTAINS", "ACTIVE") },
            "projects-empty-archived": { projects: ids([], "CONTAINS", "ARCHIVED") },
            "tasks-in": { tasks: ids([w.T1]) },
            "tasks-not": { tasks: ids([w.T1], "DOES_NOT_CONTAIN") },
            "tasks-active": { tasks: ids([w.T1, w.T2], "CONTAINS", "ACTIVE") },
            "tasks-archived": { tasks: ids([w.T1, w.T2], "CONTAINS", "ARCHIVED") },
            "tasks-and-projects": { tasks: ids([w.T1]), projects: ids([w.PC]) },
            "tags-in": { tags: ids([w.G1, w.G2]) },
            "tags-contained-in": { tags: { ids: [w.G1, w.G2], containedInTimeentry: "CONTAINS", status: "ALL" } },
            "tags-contained-only": { tags: { ids: [w.G1, w.G2], containedInTimeentry: "CONTAINS_ONLY", status: "ALL" } },
            "tags-contained-not": { tags: { ids: [w.G1, w.G2], containedInTimeentry: "DOES_NOT_CONTAIN", status: "ALL" } },
            "tags-only": { tags: ids([w.G2], "CONTAINS_ONLY") },
            "tags-not": { tags: ids([w.G2], "DOES_NOT_CONTAIN") },
            "tags-active": { tags: ids([w.G1, w.G3], "CONTAINS", "ACTIVE") },
            "tags-archived": { tags: ids([w.G1, w.G3], "CONTAINS", "ARCHIVED") },
            "billable-true": { billable: true },
            "billable-false": { billable: false },
            "billable-null": { billable: null },
            "invoiced": { invoicingState: "INVOICED" },
            "uninvoiced": { invoicingState: "UNINVOICED" },
            "invoicing-all": { invoicingState: "ALL" },
            "approved": { approvalState: "APPROVED" },
            "unapproved": { approvalState: "UNAPPROVED" },
            "approval-all": { approvalState: "ALL" },
            "description-case": { description: "ALPHA BUILD" },
            "description-part": { description: "eview" },
            "description-words": { description: "build alpha" },
            "description-empty": { description: "" },
            "description-none": { withoutDescription: true },
            "description-none-false": { withoutDescription: false },
            "archived-true": { archived: true },
            "archived-false": { archived: false },
            "field-text": { customFields: [{ id: w.F1, type: "TXT", value: "north" }] },
            "field-text-part": { customFields: [{ id: w.F1, type: "TXT", value: "east" }] },
            "field-text-empty": { customFields: [{ id: w.F1, type: "TXT", isEmpty: true }] },
            "field-number": { customFields: [{ id: w.F2, type: "NUMBER", value: 7, numberCondition: "EQUAL" }] },
            "field-number-greater": { customFields: [{ id: w.F2, type: "NUMBER", value: 7, numberCondition: "GREATER_THAN" }] },
            "unknown-project": { projects: ids(["5c0000000000000000000001"]) },
            "unknown-user": { users: ids(["5c0000000000000000000001"]) },
            "zone-belgrade": { timeZone: "Europe/Belgrade" },
            "zone-new-york": { timeZone: "America/New_York" },
            "zone-absent": { timeZone: undefined },
            "rounding": { rounding: true },
            "rounding-profit": { rounding: true, amountShown: "PROFIT" },
            "bounds-without-zone": { dateRangeStart: "2019-04-30T00:00:00", dateRangeEnd: "2019-05-01T23:59:59" },
            "one-day": { dateRangeStart: "2019-05-01T00:00:00.000Z", dateRangeEnd: "2019-05-01T23:59:59.999Z" },
            "range-type-absolute": { dateRangeType: "ABSOLUTE" },
        };
        for (const [name, extra] of Object.entries(filters)) await report("detailed", "filter-" + name, detail(extra));
        const options = {
            "totals-excluded": { options: { totals: "EXCLUDE" } }, "totals-calculated": { options: { totals: "CALCULATE" } },
            "audit-without-task": { auditFilter: { withoutTask: true } }, "audit-without-project": { auditFilter: { withoutProject: true } },
            "audit-shorter": { auditFilter: { duration: 1800, durationShorter: true } }, "audit-longer": { auditFilter: { duration: 1800, durationShorter: false } },
            "page-2": { page: 2, pageSize: 4 }, "page-past-end": { page: 9, pageSize: 4 },
        };
        for (const [name, filter] of Object.entries(options)) await report("detailed", "option-" + name, detail({}, filter));
    },
    async summary({ report }, w) {
        const single = ["PROJECT", "CLIENT", "TASK", "TAG", "USER", "USER_GROUP", "DATE", "WEEK", "MONTH", "TIMEENTRY", "DESCRIPTION", "BILLABLE", "CURRENCY", "CUSTOM_FIELD"];
        for (const group of single) await report("summary", "group-" + group, groups([group]));
        const several = [["PROJECT", "TASK"], ["PROJECT", "USER"], ["PROJECT", "TASK", "USER"], ["PROJECT", "TIMEENTRY"], ["PROJECT", "DATE"], ["CLIENT", "PROJECT"], ["CLIENT", "PROJECT", "TASK"],
            ["USER", "PROJECT"], ["USER", "DATE"], ["USER", "TIMEENTRY"], ["USER", "PROJECT", "TIMEENTRY"], ["DATE", "PROJECT"], ["DATE", "USER"], ["DATE", "TIMEENTRY"], ["WEEK", "USER"], ["MONTH", "PROJECT"], ["TAG", "PROJECT"],
            ["TAG", "USER"], ["PROJECT", "TAG"], ["USER", "TAG"], ["USER_GROUP", "USER"], ["USER_GROUP", "PROJECT"], ["TASK", "USER"], ["PROJECT", "PROJECT"], ["PROJECT", "USER", "DATE"], ["CLIENT", "USER", "PROJECT", "TASK"]];
        for (const list of several) await report("summary", "groups-" + list.join("-"), groups(list));
        for (const amountShown of ["COST", "PROFIT", "HIDE_AMOUNT"]) {
            await report("summary", "measure-" + amountShown, groups(["PROJECT", "USER"], { amountShown }));
            await report("summary", "date-" + amountShown, groups(["DATE"], { amountShown }));
        }
        await report("summary", "amounts-all", groups(["PROJECT", "USER"], { amountShown: undefined, amounts: ["EARNED", "COST", "PROFIT"] }));
        for (const sortColumn of ["GROUP", "DURATION", "AMOUNT"]) {
            for (const sortOrder of ["ASCENDING", "DESCENDING"]) {
                for (const list of [["PROJECT", "USER"], ["DATE"]]) await report("summary", "sort-" + sortColumn + "-" + sortOrder + "-" + list[0], groups(list, { sortOrder }, { sortColumn }));
            }
        }
        await report("summary", "sort-order-only", groups(["PROJECT"], { sortOrder: "ASCENDING" }));
        const extras = { "zone-belgrade": { timeZone: "Europe/Belgrade" }, "zone-new-york": { timeZone: "America/New_York" }, "zone-absent": { timeZone: undefined },
            "week-sunday": { weekStart: "SUNDAY" }, "zoom-month": { zoomLevel: "MONTH" }, "rounding": { rounding: true } };
        for (const [name, extra] of Object.entries(extras)) {
            for (const list of [["DATE"], ["WEEK"], ["MONTH"]]) await report("summary", name + "-" + list[0], groups(list, extra));
        }
        const filters = { "users": { users: ids([w.users.member]) }, "groups": { userGroups: ids([w.UG]) }, "clients": { clients: ids([w.CA]) }, "tasks": { tasks: ids([w.T1]) },
            "tags": { tags: ids([w.G1]) }, "billable": { billable: true }, "uninvoiced": { invoicingState: "UNINVOICED" }, "unapproved": { approvalState: "UNAPPROVED" },
            "description": { description: "alpha" }, "without-description": { withoutDescription: true }, "archived-project": { projects: ids([w.PE], "CONTAINS", "ARCHIVED") } };
        for (const [name, extra] of Object.entries(filters)) await report("summary", "filter-" + name, groups(["PROJECT", "USER"], extra));
        await report("summary", "chart-PROJECT", groups(["PROJECT"], {}, { summaryChartType: "PROJECT" }));
        await report("summary", "chart-BILLABILITY", groups(["PROJECT"], {}, { summaryChartType: "BILLABILITY" }));
    },
    async weekly({ report }, w) {
        for (const group of ["USER", "PROJECT", "CLIENT", "TASK", "TAG", "USER_GROUP"]) {
            for (const subgroup of ["TIME", "PROJECT", "USER"]) await report("weekly", "group-" + group + "-" + subgroup, week(group, subgroup));
        }
        await report("weekly", "no-subgroup", { ...week("USER"), weeklyFilter: { group: "USER" } });
        await report("weekly", "no-filter", { ...week("USER"), weeklyFilter: undefined });
        for (const amountShown of ["COST", "PROFIT", "HIDE_AMOUNT"]) for (const group of ["USER", "PROJECT"]) await report("weekly", "measure-" + amountShown + "-" + group, week(group, "TIME", { amountShown }));
        await report("weekly", "amounts-all", week("PROJECT", "TIME", { amountShown: undefined, amounts: ["EARNED", "COST", "PROFIT"] }));
        const extras = { "zone-belgrade": { timeZone: "Europe/Belgrade" }, "zone-absent": { timeZone: undefined }, "rounding": { rounding: true }, "users": { users: ids([w.users.owner]) },
            "projects": { projects: ids([w.PA]) }, "billable": { billable: true }, "tags": { tags: ids([w.G1]) }, "second-week": { dateRangeStart: "2019-05-06T00:00:00.000Z", dateRangeEnd: "2019-05-12T23:59:59.999Z" },
            "midweek": { dateRangeStart: "2019-05-01T00:00:00.000Z", dateRangeEnd: "2019-05-07T23:59:59.999Z" }, "week-sunday": { weekStart: "SUNDAY" },
            "two-weeks": { dateRangeEnd: RANGE.dateRangeEnd }, "one-day": { dateRangeEnd: "2019-04-29T23:59:59.999Z" }, "six-days": { dateRangeEnd: "2019-05-04T23:59:59.999Z" },
            "whole-end": { dateRangeEnd: "2019-05-06T00:00:00.000Z" }, "empty": { dateRangeStart: "2019-06-03T00:00:00.000Z", dateRangeEnd: "2019-06-09T23:59:59.999Z" },
            "empty-hidden": { dateRangeStart: "2019-06-03T00:00:00.000Z", dateRangeEnd: "2019-06-09T23:59:59.999Z", amountShown: "HIDE_AMOUNT" } };
        for (const [name, extra] of Object.entries(extras)) await report("weekly", name, week("USER", "TIME", extra));
        for (const sortOrder of ["ASCENDING", "DESCENDING"]) await report("weekly", "sort-" + sortOrder, week("PROJECT", "TIME", { sortOrder }));
    },
    async refusals({ report }, w) {
        const bad = {
            "no-dates": { dateRangeStart: undefined, dateRangeEnd: undefined }, "no-end": { dateRangeEnd: undefined }, "reversed": { dateRangeStart: RANGE.dateRangeEnd, dateRangeEnd: RANGE.dateRangeStart },
            "date-only": { dateRangeStart: "2019-04-29", dateRangeEnd: "2019-05-12" }, "bad-zone": { timeZone: "Mars/Olympus" }, "bad-measure": { amountShown: "REVENUE" },
            "bad-export": { exportType: "YAML" }, "export-absent": { exportType: undefined }, "export-v1": { exportType: "JSON_V1" }, "bad-sort-order": { sortOrder: "UP" }, "bad-contains": { users: { ids: [w.users.owner], contains: "HAS" } },
            "bad-user-status": { users: { ids: [w.users.owner], contains: "CONTAINS", status: "GONE" } }, "bad-id": { projects: ids(["nope"]) }, "unknown-field": { colour: "red" },
            "bad-billable": { billable: "maybe" }, "bad-approval": { approvalState: "MAYBE" }, "bad-invoicing": { invoicingState: "MAYBE" }, "bad-week-start": { weekStart: "FUNDAY" },
            "long-range": { dateRangeStart: "2017-01-01T00:00:00.000Z", dateRangeEnd: "2019-12-31T23:59:59.999Z" },
        };
        for (const [name, extra] of Object.entries(bad)) {
            await report("detailed", "refusal-" + name, detail(extra));
            await report("summary", "refusal-" + name, groups(["PROJECT"], extra));
        }
        for (const [name, filter] of Object.entries({ "no-groups": {}, "empty-groups": { groups: [] }, "bad-group": { groups: ["COLOUR"] }, "bad-sort": { groups: ["PROJECT"], sortColumn: "COLOUR" } })) {
            await report("summary", "refusal-" + name, { ...base, summaryFilter: filter });
        }
        await report("summary", "refusal-no-filter", base);
        await report("detailed", "refusal-bad-sort", detail({}, { sortColumn: "COLOUR" }));
        await report("detailed", "refusal-empty-filter", { ...base, detailedFilter: {} });
        for (const verb of ["detailed", "summary", "weekly", "attendance", "expenses/detailed"]) await report(verb, "refusal-empty-body", {});
        await report("attendance", "refusal-no-filter", RANGE);
        await report("weekly", "refusal-bad-group", week("COLOUR", "TIME"));
    },
    async roles({ report }, w) {
        for (const role of ["admin", "team_manager", "member"]) {
            for (const amountShown of ["HIDE_AMOUNT", "EARNED", "COST", undefined]) {
                await report("detailed", "role-" + amountShown, detail({ amountShown }), role);
                await report("summary", "role-" + amountShown, groups(["PROJECT", "USER"], { amountShown }), role);
                await report("weekly", "role-" + amountShown, week("USER", "TIME", { amountShown }), role);
            }
            await report("detailed", "role-amounts", detail({ amountShown: undefined, amounts: ["COST"] }), role);
            await report("detailed", "role-own", detail({ amountShown: "HIDE_AMOUNT", users: ids([w.users[role]]) }), role);
            await report("detailed", "role-other", detail({ amountShown: "HIDE_AMOUNT", users: ids([w.users.owner]) }), role);
            await report("summary", "role-date", groups(["DATE"], { amountShown: "HIDE_AMOUNT" }), role);
            await report("attendance", "role", { ...RANGE, dateRangeEnd: "2019-05-01T23:59:59.999Z", attendanceFilter: { page: 1, pageSize: 200 } }, role);
        }
    },
    async attendance({ report }, w) {
        const range = { ...RANGE, dateRangeEnd: "2019-05-01T23:59:59.999Z" };
        const attend = (filter = {}, extra = {}) => ({ ...range, attendanceFilter: { page: 1, pageSize: 200, ...filter }, ...extra });
        await report("attendance", "all", attend());
        const users = ids([w.users.owner, w.users.member, w.users.admin]);
        await report("attendance", "users", attend({}, { users }));
        await report("attendance", "users-page", attend({ pageSize: 4 }, { users }));
        await report("attendance", "users-page-2", attend({ page: 2, pageSize: 4 }, { users }));
        for (const sortColumn of ["USER", "DATE", "WORK", "START", "END", "BREAK", "CAPACITY", "OVERTIME", "UNDERTIME"]) {
            for (const sortOrder of ["ASCENDING", "DESCENDING"]) await report("attendance", "sort-" + sortColumn + "-" + sortOrder, attend({ sortColumn }, { users, sortOrder }));
        }
        for (const list of [["USER"], ["DATE"], ["USER_GROUP"], ["USER", "DATE"]]) await report("attendance", "groups-" + list.join("-"), attend({ groups: list }, { users }));
        for (const [name, filter] of Object.entries({ "work-larger": { workFilters: [{ filtrationType: "LARGER_THAN", value: "PT1H" }] }, "break-larger": { breakFilters: [{ filtrationType: "LARGER_THAN", value: "PT1M" }] },
            "time-off-true": { hasTimeOff: true }, "time-off-false": { hasTimeOff: false } })) await report("attendance", "filter-" + name, attend(filter, { users }));
        await report("attendance", "groups-filter", attend({}, { userGroups: ids([w.UG]) }));
        await report("attendance", "zone-belgrade", attend({}, { users, timeZone: "Europe/Belgrade" }));
        await report("attendance", "two-weeks", { ...RANGE, users, attendanceFilter: { page: 1, pageSize: 200 } });
        await report("attendance", "break-day", { ...RANGE, dateRangeStart: "2019-05-08T00:00:00.000Z", dateRangeEnd: "2019-05-09T23:59:59.999Z", users, attendanceFilter: { page: 1, pageSize: 200 } });
    },
    async expenses(probe, w, undo) {
        const { api, report, must } = probe;
        const category = async (key, text, body) => {
            const { id } = await must("world.category-" + key, "owner", "POST", "/expenses/categories", { name: w.name(text), ...body });
            undo.unshift(async () => {
                await api("undo.category", "owner", "PATCH", "/expenses/categories/" + id + "/status", { archived: true });
                await api("undo.category", "owner", "DELETE", "/expenses/categories/" + id);
            });
            return id;
        };
        const travel = await category("travel", "Travel", { hasUnitPrice: false });
        const mileage = await category("mileage", "mileage", { hasUnitPrice: true, priceInCents: 50, unit: "km" });
        const expense = async (key, role, fields) => {
            const form = new FormData();
            for (const [field, value] of Object.entries(fields)) form.append(field, String(value));
            form.append("file", new Blob([Buffer.from(PNG, "base64")], { type: "image/png" }), "receipt.png");
            const { status, data } = await api("world.expense-" + key, role, "POST", "/expenses", fields, { form });
            if (status >= 300) return console.warn("expense " + key + " answered " + status, data?.message);
            undo.unshift(() => api("undo.expense", role, "DELETE", "/expenses/" + data.id));
        };
        await expense("x1", "owner", { userId: w.users.owner, projectId: w.PA, taskId: w.T1, categoryId: travel, amount: 1234.5, date: "2019-04-30T12:00:00Z", billable: true, notes: w.name("train") });
        await expense("x2", "member", { userId: w.users.member, projectId: w.PC, categoryId: travel, amount: 1000, date: "2019-05-01T12:00:00Z", billable: false, notes: "" });
        await expense("x3", "owner", { userId: w.users.owner, projectId: w.PB, categoryId: mileage, amount: 1200, date: "2019-05-02T12:00:00Z", billable: true, notes: w.name("car") });
        const plain = { ...RANGE, timeZone: "UTC", exportType: "JSON", page: 1, pageSize: 50 };
        const cases = { all: {}, "sort-ID": { sortColumn: "ID" }, "page-2": { page: 2, pageSize: 2 }, "page-size-1": { pageSize: 1 }, "page-absent": { page: undefined, pageSize: undefined },
            users: { users: ids([w.users.member]) }, "users-not": { users: ids([w.users.member], "DOES_NOT_CONTAIN") }, projects: { projects: ids([w.PA]) }, clients: { clients: ids([w.CB]) }, tasks: { tasks: ids([w.T1]) },
            categories: { categories: ids([travel]) }, "categories-not": { categories: ids([travel], "DOES_NOT_CONTAIN") }, groups: { userGroups: ids([w.UG]) }, "billable-true": { billable: true }, "billable-false": { billable: false },
            note: { note: "TRAIN" }, "without-note": { withoutNote: true }, uninvoiced: { invoicingState: "UNINVOICED" }, invoiced: { invoicingState: "INVOICED" }, approved: { approvalState: "APPROVED" }, unapproved: { approvalState: "UNAPPROVED" },
            "zone-new-york": { timeZone: "America/New_York" }, "zone-absent": { timeZone: undefined }, empty: { dateRangeStart: "2019-06-03T00:00:00.000Z", dateRangeEnd: "2019-06-09T23:59:59.999Z" }, "page-size-1001": { pageSize: 1001 },
            "export-v1": { exportType: "JSON_V1" }, "reversed": { dateRangeStart: RANGE.dateRangeEnd, dateRangeEnd: RANGE.dateRangeStart } };
        for (const [name, extra] of Object.entries(cases)) await report("expenses/detailed", name, { ...plain, ...extra });
        for (const sortColumn of ["PROJECT", "USER", "CATEGORY", "DATE", "AMOUNT"]) for (const sortOrder of ["ASCENDING", "DESCENDING"]) await report("expenses/detailed", "sort-" + sortColumn + "-" + sortOrder, { ...plain, sortColumn, sortOrder });
        for (const role of ["admin", "team_manager", "member"]) await report("expenses/detailed", "role", plain, role);
    },
    async shared(probe, w, undo) {
        const { shared } = probe;
        const filters = { SUMMARY: groups(["PROJECT", "USER"]), DETAILED: detail(), WEEKLY: week("USER", "TIME"), ATTENDANCE: { ...RANGE, exportType: "JSON", attendanceFilter: { page: 1, pageSize: 50 } }, EXPENSE_DETAILED: { ...RANGE, exportType: "JSON", page: 1, pageSize: 50 } };
        const make = async (name, role, body) => {
            const answer = await shared("create-" + name, role, "POST", "", body);
            const id = answer.status < 300 ? answer.data?.id : undefined;
            if (id) undo.unshift(() => shared("undo", role, "DELETE", "/" + id));
            return id;
        };
        const made = {};
        for (const [type, filter] of Object.entries(filters)) made[type] = await make(type, "owner", { name: w.name(type), type, isPublic: false, filter });
        made.public = await make("public", "owner", { name: w.name("public"), type: "SUMMARY", isPublic: true, fixedDate: true, filter: filters.SUMMARY });
        made.users = await make("visible-users", "owner", { name: w.name("visible"), type: "SUMMARY", isPublic: false, visibleToUsers: [w.users.member], visibleToUserGroups: [w.UG], filter: filters.SUMMARY });
        await make("same-name", "owner", { name: w.name("SUMMARY"), type: "SUMMARY", isPublic: false, filter: filters.SUMMARY });
        const refusals = { "empty-body": {}, "no-name": { type: "SUMMARY", isPublic: false, filter: filters.SUMMARY }, "blank-name": { name: "", type: "SUMMARY", isPublic: false, filter: filters.SUMMARY },
            "no-type": { name: w.name("r1"), isPublic: false, filter: filters.SUMMARY }, "bad-type": { name: w.name("r2"), type: "COLOUR", isPublic: false, filter: filters.SUMMARY }, "no-filter": { name: w.name("r3"), type: "SUMMARY", isPublic: false },
            "no-public": { name: w.name("r4"), type: "SUMMARY", filter: filters.SUMMARY }, "other-filter": { name: w.name("r5"), type: "SUMMARY", isPublic: false, filter: filters.DETAILED },
            "long-name": { name: (PREFIX + "x".repeat(300)).slice(0, 260), type: "SUMMARY", isPublic: false, filter: filters.SUMMARY } };
        for (const [name, body] of Object.entries(refusals)) await make(name, "owner", body);
        for (const role of ["admin", "team_manager", "member"]) made[role] = await make("role", role, { name: w.name("by " + role), type: "SUMMARY", isPublic: false, filter: filters.SUMMARY });
        for (const role of ["owner", "admin", "team_manager", "member"]) {
            for (const sharedReportsFilter of ["ALL", "ALL_ADMIN", "CREATED_BY_ME", "SHARED_WITH_ME", undefined]) {
                await shared("list-" + sharedReportsFilter, role, "GET", "", undefined, { page: "1", pageSize: "50", ...(sharedReportsFilter && { sharedReportsFilter }) });
            }
        }
        for (const query of [{ page: "2", pageSize: "3" }, { page: "1", pageSize: "3" }, { page: "1", pageSize: "1000" }, { page: "0", pageSize: "3" }, { page: "1", pageSize: "0" }, { sharedReportsFilter: "NONE" }]) await shared("list-page", "owner", "GET", "", undefined, query);
        const update = (name, role, id, body) => shared("update-" + name, role, "PUT", "/" + id, body);
        await update("name-only", "owner", made.SUMMARY, { name: w.name("renamed") });
        await update("public", "owner", made.SUMMARY, { name: w.name("renamed"), isPublic: true });
        await update("viewers", "owner", made.SUMMARY, { name: w.name("renamed"), isPublic: false, visibleToUsers: [w.users.member], visibleToUserGroups: [] });
        await update("viewers-kept", "owner", made.SUMMARY, { name: w.name("renamed") });
        await update("filter", "owner", made.SUMMARY, { name: w.name("renamed"), type: "DETAILED", filter: filters.DETAILED });
        await update("same-name", "owner", made.SUMMARY, { name: w.name("public") });
        await update("empty-body", "owner", made.SUMMARY, {});
        await update("missing", "owner", "5c0000000000000000000001", { name: w.name("missing") });
        for (const role of ["admin", "team_manager", "member"]) await update("of-owner", role, made.WEEKLY, { name: w.name("taken by " + role) });
        await shared("list-after", "owner", "GET", "", undefined, { page: "1", pageSize: "50" });
        for (const role of ["team_manager", "member", "admin"]) await shared("delete-of-owner", role, "DELETE", "/" + made.DETAILED);
        await shared("delete-again", "owner", "DELETE", "/" + made.DETAILED);
    },
    // What the first round left open, on entries of its own in March and April 2019.
    async edges({ api, report, must }, w, undo) {
        const { PA, PB, PC, T1, T3, G1, G2, F1 } = w, { owner, member } = w.users;
        const april = { dateRangeStart: "2019-04-15T00:00:00.000Z", dateRangeEnd: "2019-04-21T23:59:59.999Z" };
        const entry = async (key, role, start, seconds, body) => {
            const { data, status } = await api("world.entry-" + key, role, "POST", "/time-entries", { ...at(start, seconds), billable: true, ...body });
            if (status >= 300) return console.warn("entry " + key + " answered " + status, data?.message);
            undo.unshift(() => api("undo.entry", role, "DELETE", "/time-entries/" + data.id));
        };
        const twin = await must("world.project-PF", "owner", "POST", "/projects", { name: w.name("Alpha"), isPublic: true, clientId: w.CB, billable: true, hourlyRate: { amount: 600 } });
        undo.unshift(async () => {
            await api("undo.project", "owner", "PUT", "/projects/" + twin.id, { archived: true });
            await api("undo.project", "owner", "DELETE", "/projects/" + twin.id);
        });
        const field = (value) => [{ customFieldId: F1, value }];
        await entry("m1", "owner", "2019-04-15T08:00:00Z", 600, { projectId: PA, tagIds: [G2, G1], description: "both", customFields: field("NORTH") });
        await entry("m2", "owner", "2019-04-15T09:00:00Z", 1800, { projectId: PC, taskId: T3, description: "one", customFields: field("north") });
        await entry("m3", "owner", "2019-04-15T10:00:00Z", 2400, { projectId: PA, taskId: T1, tagIds: [G2], description: "two" });
        await entry("m4", "owner", "2019-04-16T23:00:00Z", 7200, { projectId: PA, tagIds: [G1], description: "cross" });
        await entry("m5", "member", "2019-04-17T06:00:00Z", 36000, { projectId: PA, description: "long day" });
        await entry("m6", "member", "2019-04-17T17:00:00Z", 1800, { projectId: PB, billable: false, type: "BREAK", description: "rest" });
        await entry("m7", "owner", "2019-03-31T00:30:00Z", 3600, { projectId: PA, description: "clock change" });
        await entry("m8", "member", "2019-04-16T08:00:00Z", 3600, { projectId: PA, description: "same start" });
        await entry("m9", "admin", "2019-04-16T08:00:00Z", 1800, { projectId: PB, billable: false, description: "same start" });
        await entry("m10", "owner", "2019-04-15T12:00:00Z", 900, { projectId: twin.id, description: "same project name" });

        const detailed = (name, extra, filter, role) => report("detailed", "edge-" + name, detail({ ...april, ...extra }, filter), role);
        const summary = (name, list, extra, role) => report("summary", "edge-" + name, groups(list, { ...april, ...extra }), role);
        await detailed("all");
        // The first four of the first round's entries: none has a task or is invoiced, and later ones do.
        await report("detailed", "edge-first-page", detail({}, { pageSize: 4 }));
        for (const sortColumn of ["USER", "DURATION", "ID", "DESCRIPTION"]) await detailed("sort-" + sortColumn, { sortOrder: "ASCENDING" }, { sortColumn });
        const tagged = (list, contains, containedInTimeentry) => ({ tags: { ids: list, contains, ...(containedInTimeentry && { containedInTimeentry }), status: "ALL" } });
        for (const [name, extra] of Object.entries({
            "tags-only-both": tagged([G1, G2], "CONTAINS_ONLY"), "tags-only-one": tagged([G1], "CONTAINS_ONLY"), "tags-not-one": tagged([G1], "DOES_NOT_CONTAIN"),
            "tags-not-both": tagged([G1, G2], "DOES_NOT_CONTAIN"), "tags-in-entry-only-one": tagged([G1], "CONTAINS", "CONTAINS_ONLY"),
            "tags-in-entry-not-one": tagged([G2], "CONTAINS", "DOES_NOT_CONTAIN"), "tags-in-entry-any": tagged([G1, G2], "CONTAINS", "CONTAINS"),
            "tags-empty": tagged([], "CONTAINS"), "tasks-not": { tasks: ids([T1], "DOES_NOT_CONTAIN") }, "tasks-empty": { tasks: ids([]) },
            "groups-empty": { userGroups: ids([]) },
            "field-part": { customFields: [{ id: F1, value: "ort", type: "TXT" }] }, "field-case": { customFields: [{ id: F1, value: "North", type: "TXT" }] }, "field-lower": { customFields: [{ id: F1, value: "north", type: "TXT" }] },
            "range-type": { dateRangeType: "LAST_WEEK" }, "range-type-only": { dateRangeStart: undefined, dateRangeEnd: undefined, dateRangeType: "LAST_WEEK" },
        })) await detailed(name, extra);
        for (const auditFilter of [{ withoutTask: true, duration: 1800, durationShorter: true }, { withoutProject: true, duration: 1800, durationShorter: true }, { withoutTask: true, durationShorter: true }, { withoutTask: true, duration: 0, durationShorter: false }]) {
            await detailed("audit-" + Object.entries(auditFilter).join("-").replaceAll(",", "="), {}, { auditFilter });
        }
        for (const list of [["PROJECT"], ["PROJECT", "TIMEENTRY"], ["USER", "TASK"], ["TAG"], ["DATE"], ["DATE", "USER"], ["WEEK", "PROJECT"], ["MONTH"], ["USER", "DATE", "TIMEENTRY"]]) await summary(list.join("-"), list);
        const crossing = { dateRangeStart: "2019-04-17T00:00:00.000Z", dateRangeEnd: "2019-04-17T23:59:59.999Z" };
        await detailed("crossing", crossing);
        for (const list of [["DATE"], ["WEEK"], ["MONTH"], ["PROJECT"]]) await summary("crossing-" + list, list, crossing);
        await report("weekly", "edge-crossing", week("USER", "TIME", { dateRangeStart: "2019-04-17T00:00:00.000Z", dateRangeEnd: "2019-04-23T23:59:59.999Z" }));
        await report("weekly", "edge-same-names", week("PROJECT", "TIME", april));
        for (const role of ["admin", "team_manager", "member"]) {
            for (const kind of ["WEEK", "MONTH"]) await summary("role-" + kind, [kind], { amountShown: "HIDE_AMOUNT" }, role);
            await detailed("role-zone", { amountShown: "HIDE_AMOUNT", timeZone: undefined }, {}, role);
        }
        const change = { dateRangeStart: "2019-03-31T00:00:00.000Z", dateRangeEnd: "2019-03-31T23:59:59.999Z", timeZone: "Europe/Belgrade" };
        await detailed("clock-change", change);
        await summary("clock-change", ["DATE"], { ...change, dateRangeStart: "2019-03-30T00:00:00.000Z", dateRangeEnd: "2019-04-01T23:59:59.999Z" });
        await report("weekly", "edge-clock-change", week("USER", "TIME", { ...change, dateRangeStart: "2019-03-25T00:00:00.000Z" }));

        const attend = (name, filter = {}, extra = {}, role = "owner") => report("attendance", "edge-" + name, { dateRangeStart: "2019-04-15T00:00:00.000Z", dateRangeEnd: "2019-04-17T23:59:59.999Z",
            attendanceFilter: { page: 1, pageSize: 200, ...filter }, ...extra }, role);
        const two = { users: ids([owner, member]) };
        await attend("two", {}, two);
        for (const kind of ["work", "break", "overtime", "undertime", "capacity", "balance"]) {
            for (const filtrationType of ["LARGER_THAN", "SMALLER_THAN", "EXACTLY"]) await attend(kind + "-" + filtrationType, { [kind + "Filters"]: [{ filtrationType, value: kind === "work" ? "100" : "50" }] }, two);
        }
        await attend("start", { startFilters: [{ filtrationType: "LARGER_THAN", value: "09:00" }] }, two);
        await attend("end", { endFilters: [{ filtrationType: "SMALLER_THAN", value: "17:00" }] }, two);
        for (const sortColumn of ["BALANCE", "TIME_OFF", "OVERTIME", "WORK", "GROUP"]) await attend("sort-" + sortColumn, { sortColumn }, { ...two, sortOrder: "DESCENDING" });
        for (const list of [["USER"], ["DATE"], ["DATE", "USER"], ["PROJECT"]]) await attend("groups-" + list.join("-"), { groups: list }, two);
        await attend("no-page", { page: undefined, pageSize: undefined }, two);
        await attend("page-size-1", { page: 2, pageSize: 1 }, two);
        await attend("not", {}, { users: ids([owner], "DOES_NOT_CONTAIN") });
        for (const role of ["team_manager", "member"]) {
            await attend("others", {}, { users: ids([owner]) }, role);
            await attend("own", {}, { users: ids([w.users[role]]) }, role);
        }
        await attend("manager-groups", { groups: ["USER"] }, {}, "team_manager");

        // A running timer in the reports of today. Skipped when the member already runs one.
        const running = await api("timer.running", "member", "GET", "/user/" + member + "/time-entries", undefined, { query: { "in-progress": "true" } });
        if (running.data?.length !== 0) return console.warn("The member runs a timer: no running rows.");
        const started = await must("timer.start", "member", "POST", "/time-entries", { start: new Date(Date.now() - 1_800_000).toISOString().replace(/\.\d+Z/, "Z"), projectId: PA, billable: true, description: w.name("running") });
        undo.unshift(() => api("undo.entry", "member", "DELETE", "/time-entries/" + started.id));
        const now = new Date().toISOString().slice(0, 10), first = new Date(Date.parse(now) - 6 * 86_400_000).toISOString().slice(0, 10);
        const today = { dateRangeStart: first + "T00:00:00.000Z", dateRangeEnd: now + "T23:59:59.999Z", projects: ids([PA]) };
        await report("detailed", "edge-running", detail(today));
        await report("detailed", "edge-running-hidden", detail({ ...today, amountShown: "HIDE_AMOUNT" }));
        await report("detailed", "edge-running-rounded", detail({ ...today, rounding: true }));
        await report("summary", "edge-running", groups(["PROJECT", "USER"], today));
        await report("summary", "edge-running-date", groups(["DATE"], today));
        await report("weekly", "edge-running", week("USER", "TIME", today));
        await report("attendance", "edge-running", { dateRangeStart: now + "T00:00:00.000Z", dateRangeEnd: now + "T23:59:59.999Z", attendanceFilter: { page: 1, pageSize: 200 }, users: ids([member]) });
    },
};

const pathNames = { workspaces: "workspaceId", projects: "projectId", tasks: "taskId", tags: "tagId", clients: "clientId", "time-entries": "timeEntryId",
    "user-groups": "userGroupId", "shared-reports": "sharedReportId", "custom-fields": "customFieldId", "member-profile": "userId", user: "userId", users: "userId",
    categories: "categoryId", expenses: "expenseId" };
const template = (path) => path.split("/").map((part, index, all) => /^[0-9a-f]{24}$/.test(part) ? "{" + pathNames[all[index - 1]] + "}" : part).join("/");
const pick = (row, keys) => Object.fromEntries(keys.map((key) => [key, row[key]]));
/** What a recording keeps of the rows that describe the workspace and its people. */
const kept = {
    workspace: (row) => pick(row, ["currencies", "workspaceSettings", "featureSubscriptionType"]),
    roster: (rows) => rows.map((row) => ({ ...pick(row, ["id", "name", "email", "status", "roles", "memberships"]), settings: pick(row.settings, ["timeZone", "weekStart", "dateFormat", "timeFormat"]) })),
    profile: (row) => pick(row, ["name", "weekStart", "workCapacity", "workingDays"]),
};
const contextSettings = ["onlyAdminsCreateProject", "onlyAdminsCreateTag", "onlyAdminsCreateTask", "onlyAdminsSeeBillableRates", "onlyAdminsSeeAllTimeEntries",
    "onlyAdminsSeePublicProjectsEntries", "isCostRateActive", "adminOnlyPages", "overtimeCalculationPeriod", "timeTrackingMode", "lockTimeEntries"];

/** The recording file of a redacted run: one row on a line, without the removals. settings are the workspace settings of the run. */
export function recordingOf({ recordedAt, producer, environment, rows }, settings, plan) {
    const lines = rows.filter((row) => !row.case.startsWith("undo.") && row.case !== "timer.running")
        .map(({ case: name, role, operationId, method, request, response, ...row }) => JSON.stringify({ case: name, role, ...(operationId && { operationId }), method,
            path: template(request.path), ...row, request, response: Object.hasOwn(kept, name) ? kept[name](response) : response }));
    const head = {
        description: "Report replies for known records: two clients, five or six projects, three tasks, three tags, two custom fields, a user group, and entries of the owner, " +
            "admin, team manager and member (row.role, which the roster of the same run confirmed). The rows named world.* made the records. Replies are complete. IDs are replaced, and people " +
            "are named Person NN in the order of their names. Every record was removed.",
        environment, recordedAt, producer, context: { plan, tokenType: "apiKey", workspaceSettings: pick(settings, contextSettings) },
        settings: { before: settings, unchanged: true }, rows: [],
    };
    return JSON.stringify(head, null, 1).replace(/"rows": \[\]\n\}$/, () => "\"rows\": [\n" + lines.map((line) => "  " + line).join(",\n") + "\n ]\n}") + "\n";
}

async function main() {
    const [names = "", folder] = process.argv.slice(2);
    const wanted = names.split(",");
    if (!folder || wanted.some((name) => !Object.hasOwn(phases, name))) throw new Error("Usage: <phase>[,<phase>] <output directory>. Phases: " + Object.keys(phases).join(", "));
    const keys = roleKeys(), undo = [];
    const probe = createProbe(keys, Date.now().toString(36));
    const recordedAt = new Date().toISOString();
    let failure;
    const workspace = (await probe.api("workspace", "owner", "GET", "")).data;
    try {
        const world = await build(probe, undo);
        for (const name of wanted) await phases[name](probe, world, undo);
    } catch (error) {
        failure = error;
    }
    for (const remove of undo) {
        try { await remove(); } catch (error) { console.error("cleanup: " + error.message); }
    }
    const left = await probe.api("undo.check", "owner", "GET", "/projects", undefined, { query: { name: PREFIX, "page-size": "50" } });
    const entries = await probe.report("detailed", "undo.check", { ...RANGE, timeZone: "UTC", amountShown: "HIDE_AMOUNT", detailedFilter: { page: 1, pageSize: 50 } });
    const refused = probe.rows.filter((row) => row.case.startsWith("undo.") && row.status >= 300).map((row) => row.case + " " + row.status);
    console.log(probe.rows.length + " rows. Left: " + left.data?.length + " projects, " + entries.data?.timeentries?.length + " entries. Refused removals: " + (refused.join(", ") || "none"));
    const raw = JSON.parse(probe.text({ recordedAt, producer: "scripts/live/report-surface-probe.mjs", environment: "developer" }));
    writeFileSync(folder + "/report-surface-" + wanted.join("-").replaceAll("/", "-") + ".json",
        recordingOf(raw, workspace.workspaceSettings, workspace.featureSubscriptionType.split("_")[0]));
    if (failure) throw failure;
}

if (process.argv[1] && import.meta.url === new URL("file://" + process.argv[1]).href) await main();
