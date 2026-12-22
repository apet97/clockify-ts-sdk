// What Clockify answers when the workspace plan lacks the feature that an operation needs (spec/model/plans.json).
// Only a workspace without paid features can show it, so the live drift run asks there, one request for each case.
//
// Safe on a schedule: a case is sent only when the workspace lacks the feature, so Clockify must refuse it. A write
// aims at the run's own marked project, at a new marked record, or at a record ID that does not exist. If Clockify
// accepts a write after all, `track` gives the caller the calls that remove the record. NEVER_SENT names the
// operations that would send mail, invite a person, or change a setting, a role or a member.

import { checkPlan, featureAvailable, featureFlags, planFeatureFlags } from "../../wrapper/dist/esm/plan-guard.js";
import { PLAN_FEATURE_FLAGS, PLAN_REQUIREMENTS } from "../../wrapper/dist/esm/internal/capability-data.js";
import { operations } from "../../wrapper/dist/esm/operations.js";
import { isTransient, maskText, refusalSentence } from "./expect.mjs";

/** The most requests that the plan cases of one run send, with the calls that remove their records. */
export const PLAN_REQUEST_LIMIT = 60;

const NO_RECORD = "0".repeat(24);
const DAY = 86_400_000;
const FAR = { start: "2099-06-01T00:00:00Z", end: "2099-06-02T00:00:00Z" };
const range = { dateRangeStart: FAR.start, dateRangeEnd: FAR.end };
/** The 40 days up to yesterday: a plan without the longer report range has 31. */
const longRange = ({ now }) => ({ dateRangeStart: new Date(now - 41 * DAY).toISOString(), dateRangeEnd: new Date(now - DAY).toISOString() });

const mail = "an accepted request can send mail to other people";
const invites = "an accepted request invites a person";
const setting = "an accepted request changes a workspace setting";
const member = "an accepted request changes a member of the workspace";

/** Operations that no run sends, with the reason. */
export const NEVER_SENT = Object.freeze({
    "approvals.submit": mail,
    "approvals.resubmit": mail,
    "approvals.submitForUser": mail,
    "approvals.resubmitForUser": mail,
    "approvals.submitForUserWithType": mail,
    "approvals.submitWithType": mail,
    "scheduling.publish": mail,
    "workspaces.addUser": invites,
    "workspaces.addLimitedUsersWithInfo": invites,
    "workspaces.updateCostRate": setting,
    "workspaces.updateBillableRate": setting,
    "invoiceSettings.update": setting,
    "workspaces.updateUserCostRate": member,
    "workspaces.updateUserHourlyRate": member,
    "users.updateUserCustomFieldValue": member,
    "memberProfiles.update": member,
    "users.giveRole": "an accepted request changes a role",
});

const undoProject = (id, name) => [
    ["projects.update", { path: { projectId: id }, body: { name, archived: true, isPublic: true } }],
    ["projects.delete", { path: { projectId: id } }],
];
/** The calls that remove a record that a create made. A task has none: it goes with its project. */
export const UNDO = {
    "tags.create": (id) => [["tags.delete", { path: { tagId: id } }]],
    "projects.create": undoProject,
    "projects.createFromTemplate": undoProject,
    "timeEntries.create": (id) => [["timeEntries.delete", { path: { timeEntryId: id } }]],
    "customFields.createForWorkspace": (id) => [["customFields.deleteForWorkspace", { path: { customFieldId: id } }]],
    "invoices.create": (id) => [["invoices.delete", { path: { invoiceId: id } }]],
    "expenses.create": (id) => [["expenses.delete", { path: { expenseId: id } }]],
    "expenseCategories.create": (id) => [
        ["expenseCategories.archive", { path: { categoryId: id }, body: { archived: true } }],
        ["expenseCategories.delete", { path: { categoryId: id } }],
    ],
    "holidays.create": (id) => [["holidays.delete", { path: { holidayId: id } }]],
    "timeOffPolicies.create": (id) => [
        ["timeOffPolicies.updateStatus", { path: { policyId: id }, body: { status: "ARCHIVED" } }],
        ["timeOffPolicies.delete", { path: { policyId: id } }],
    ],
    "sharedReports.create": (id) => [["sharedReports.delete", { path: { sharedReportId: id } }]],
    "scheduling.createRecurring": (id) => [["scheduling.deleteRecurring", { path: { assignmentId: id } }]],
};

/**
 * Where a later run finds the marked record of a create: the list, its input, the field that holds the marker and,
 * where the reply is no plain list, its rows. `prefix` starts every marker.
 */
export const FIND = {
    "timeEntries.create": (prefix, userId) => ["timeEntries.listForUser", { path: { userId }, query: { description: prefix, "page-size": 10 } }, "description"],
    "projects.create": (prefix) => ["projects.list", { query: { name: prefix, "page-size": 10 } }, "name"],
    "tags.create": (prefix) => ["tags.list", { query: { name: prefix, "page-size": 10 } }, "name"],
    "invoices.create": () => ["invoices.list", { query: { "page-size": 50, "sort-column": "ID", "sort-order": "DESCENDING" } }, "number", (body) => body?.invoices],
    "expenses.create": (prefix, userId) => ["expenses.list", { query: { "page-size": 50, "user-id": userId } }, "notes", (body) => body?.expenses?.expenses],
    "expenseCategories.create": (prefix) => ["expenseCategories.list", { query: { name: prefix, "page-size": 50 } }, "name", (body) => body?.categories],
    "holidays.create": () => ["holidays.list", {}, "name"],
    "timeOffPolicies.create": (prefix) => ["timeOffPolicies.list", { query: { name: prefix, status: "ALL" } }, "name"],
    "sharedReports.create": () => ["sharedReports.list", { query: { pageSize: 50 } }, "name", (body) => body?.reports],
    "customFields.createForWorkspace": (prefix) => ["customFields.listForWorkspace", { query: { name: prefix } }, "name"],
    "scheduling.createRecurring": () => ["scheduling.list", { query: FAR }, "note"],
};

/** The ID of the record that a create reply holds. */
export const madeId = ({ status, body }) => {
    const id = status >= 200 && status < 300 ? (Array.isArray(body) ? body[0] : body)?.id : undefined;
    return typeof id === "string" ? id : undefined;
};

/**
 * The cases, in the order of their value: [action, input, the plan condition of plans.json that the request meets].
 * The input reads { projectId, projectName, taskId, taskName, entryId, userId, name, entry, now }; `name` is a new marker.
 */
const REPORT_CASES = [
    ["reports.summary", () => ({ body: { ...range, exportType: "CSV", summaryFilter: { groups: ["PROJECT"] } } }), { exportType: "CSV" }],
    ["reports.detailed", (c) => ({ body: { ...longRange(c), exportType: "JSON", detailedFilter: { page: 1, pageSize: 1 } } }), { over31Days: true }],
    ["reports.summary", (c) => ({ body: { ...longRange(c), exportType: "JSON", summaryFilter: { groups: ["PROJECT"] } } }), { over31Days: true }],
    ["sharedReports.list", () => ({})],
    ["sharedReports.create", (c) => ({ body: { name: c.name, type: "SUMMARY", isPublic: false, filter: { ...range, exportType: "JSON_V1", summaryFilter: { groups: ["USER"] } } } })],
    ["reports.attendance", () => ({ body: { ...range, attendanceFilter: { page: 1, pageSize: 1 } } })],
    ["auditLogReport.search", (c) => ({ body: { start: new Date(c.now - DAY).toISOString(), end: new Date(c.now).toISOString(), actions: ["CREATE_PROJECT"], authors: {} } })],
];
const FIRST_CASES = [
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: true, billable: true } }), { billable: true }],
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: false } }), { visibility: "private" }],
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: true, hourlyRate: { amount: 100 } } }), { hourlyRate: true }],
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: true, costRate: { amount: 100 } } }), { costRate: true }],
    ["timeEntries.create", (c) => ({ body: { ...c.entry, description: c.name, billable: true } }), { billable: true }],
    ["timeEntries.create", (c) => ({ body: { ...c.entry, description: c.name, type: "BREAK" } }), { entryType: "BREAK" }],
    ["approvals.list", () => ({})],
    ["invoices.list", () => ({})],
    ["timeOffPolicies.list", () => ({})],
    ["expenses.list", () => ({})],
    ["customFields.listForWorkspace", () => ({})],
    ["scheduling.list", () => ({ query: FAR })],
    ["holidays.list", () => ({})],
    ["projects.createFromTemplate", (c) => ({ body: { name: c.name, templateProjectId: NO_RECORD } })],
    ["invoiceSettings.get", () => ({})],
    ["timeOff.list", () => ({ body: { page: 1, pageSize: 1 } })],
    ["balances.getForUser", (c) => ({ path: { userId: c.userId } })],
];
const OWN_RECORD_CASES = [
    // The workspace owner states that this is refused on FREE: a project PUT must send isPublic true.
    ["projects.update", (c) => ({ path: { projectId: c.projectId }, body: { name: c.projectName } })],
    ["projects.update", (c) => ({ path: { projectId: c.projectId }, body: { name: c.projectName, isPublic: true, billable: true } }), { changesBillable: true }],
    ["projects.update", (c) => ({ path: { projectId: c.projectId }, body: { name: c.projectName, isPublic: false } }), { requestedVisibility: "private" }],
    ["timeEntries.update", (c) => ({ path: { timeEntryId: c.entryId }, body: { ...c.entry, billable: true } }), { changesBillable: true }],
    ["projects.updateUserHourlyRate", (c) => ({ path: { projectId: c.projectId, userId: c.userId }, body: { amount: 100 } })],
    ["projects.updateUserCostRate", (c) => ({ path: { projectId: c.projectId, userId: c.userId }, body: { amount: 100 } })],
    ["tasks.updateBillableRate", (c) => ({ path: { projectId: c.projectId, taskId: c.taskId }, body: { amount: 100 } })],
    ["tasks.updateCostRate", (c) => ({ path: { projectId: c.projectId, taskId: c.taskId }, body: { amount: 100 } })],
    ["projects.updateEstimate", (c) => ({ path: { projectId: c.projectId }, body: { timeEstimate: { active: true, estimate: "PT1H", type: "MANUAL" } } })],
    ["projects.updateTemplate", (c) => ({ path: { projectId: c.projectId }, body: { isTemplate: true } })],
];
const OTHER_CASES = [
    ["timeEntries.deleteMany", (c) => ({ path: { userId: c.userId }, query: { "time-entry-ids": [NO_RECORD] } })],
    ["approvals.updateStatus", () => ({ path: { approvalRequestId: NO_RECORD }, body: { state: "APPROVED" } })],
    ["invoices.create", (c) => ({ body: { clientId: NO_RECORD, currency: "USD", number: c.name, issuedDate: FAR.start, dueDate: FAR.end } })],
    ["invoices.get", () => ({ path: { invoiceId: NO_RECORD } })],
    ["timeEntries.markInvoiced", () => ({ body: { timeEntryIds: [NO_RECORD], invoiced: true } })],
    ["timeOffPolicies.create", (c) => ({ body: { name: c.name, approve: { requiresApproval: false }, timeUnit: "DAYS", everyoneIncludingNew: false } })],
    ["holidays.create", (c) => ({ body: { name: c.name, datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" }, occursAnnually: false, everyoneIncludingNew: false } })],
    ["expenses.create", (c) => ({ body: { userId: c.userId, categoryId: NO_RECORD, amount: 100, date: FAR.start, notes: c.name } })],
    ["expenseCategories.create", (c) => ({ body: { name: c.name } })],
    ["customFields.createForWorkspace", (c) => ({ body: { name: c.name, type: "TXT", entityType: "TIMEENTRY" } })],
    ["customFields.listForProject", (c) => ({ path: { projectId: NO_RECORD } })],
    ["scheduling.createRecurring", (c) => ({ body: { userId: c.userId, projectId: NO_RECORD, ...FAR, hoursPerDay: 1, note: c.name } })],
];

/**
 * The parts of the suite. The FREE plan allows 30 requests in an hour for a workspace (measured 2026-12-22), and the
 * suite sends about 100, so a run there does one part. The report and audit log hosts have a limit of their own.
 */
export const PARTS = Object.freeze([
    { holds: "the model checks of tags, clients and lists, and the report cases", model: "tags", host: "reports", cases: REPORT_CASES },
    { holds: "the model checks of a project, its task, its rate and a time entry", model: "project", cases: [] },
    { holds: "what a plain write and the first read of each feature answer", host: "api", cases: FIRST_CASES },
    { holds: "what a change of an own project, task and time entry answers", host: "api", cases: OWN_RECORD_CASES },
    { holds: "what the other operations of each feature answer", host: "api", cases: OTHER_CASES },
]);

/**
 * The plan gate that this request meets, or undefined: { features, answer }. features: what it needs and the workspace
 * lacks, as Clockify's Feature flags where it has one. answer: what the recordings say that Clockify answers.
 */
export function planGate(facts, action, input, condition) {
    try {
        checkPlan(action, facts, input, condition);
    } catch (error) {
        if (error?.name !== "PlanUnavailableError") throw error;
        const features = error.features.flatMap((feature) => {
            const flags = featureFlags(feature);
            return flags.length ? flags : [feature];
        });
        return { features, answer: error.answer };
    }
    return undefined;
}
export const lackingFeatures = (...request) => planGate(...request)?.features;

/** The Feature flags that the plan has and the workspace's own list lacks, with every other flag of the same feature. */
export function contradictedFlags(facts) {
    if (!facts.plan || !facts.features) return [];
    return planFeatureFlags(facts.plan).filter((flag) => {
        const feature = PLAN_FEATURE_FLAGS[flag]?.feature;
        return feature && !featureFlags(feature).some((name) => facts.features.has(name));
    });
}

const phrase = (condition) => Object.entries(condition).map(([field, value]) => `${field} = ${value}`).join(", ");

/**
 * Ask each case that the workspace cannot have, within `limit` requests. `part` is the one part of PARTS to ask, or undefined for all.
 * `send(action, input)` sends one request without retries and returns { status, body } or { failure }.
 * `track(calls)` takes the calls that remove a record of this run; they count as requests of this limit.
 */
export async function planAnswers({ send, track, facts, userId, mark, now, part, limit = PLAN_REQUEST_LIMIT, scrub = (text) => text }) {
    const cases = PARTS.flatMap(({ cases: rows }, index) => rows.map(([action, input, condition]) => ({ action, input, condition, part: index,
        features: lackingFeatures(facts, action, input({ now }), condition) })));
    const asked = (c) => c.features && (part === undefined || c.part === part);
    const rows = [];
    const unmeasured = [];
    let requests = 0;
    let reserved = 0;
    const room = (action) => limit - requests - reserved - 1 - (UNDO[action]?.(NO_RECORD, "").length ?? 0) >= 0;
    const ask = async (action, input, name) => {
        requests += 1;
        const reply = await send(action, input);
        const made = madeId(reply);
        if (made && UNDO[action]) {
            const calls = UNDO[action](made, name);
            reserved += calls.length;
            track(calls);
        }
        return { ...reply, id: made };
    };

    const start = Math.floor((now - DAY) / 60_000) * 60_000;
    const context = { userId, now, entry: { start: new Date(start).toISOString(), end: new Date(start + 60_000).toISOString() } };
    const own = async (action, input, name) => room(action) ? (await ask(action, input, name)).id : undefined;
    if (cases.some((c) => PARTS[c.part].cases === OWN_RECORD_CASES && asked(c))) {
        // The run's own records, in the form that a workspace without paid features accepts.
        context.projectName = mark();
        context.projectId = await own("projects.create", { body: { name: context.projectName, isPublic: true } }, context.projectName);
        context.taskName = mark();
        if (context.projectId) context.taskId = await own("tasks.create", { path: { projectId: context.projectId }, body: { name: context.taskName } });
        context.entryId = await own("timeEntries.create", { body: { ...context.entry, description: mark() } });
    }
    let spent = false;
    for (const each of cases) {
        const { action, input, condition, features } = each;
        const about = { action, ...(condition && { condition: phrase(condition) }) };
        if (!features) {
            unmeasured.push({ ...about, reason: facts.features || facts.plan ? "the workspace has the feature" : "the workspace read gave no plan and no features" });
            continue;
        }
        if (!asked(each)) {
            unmeasured.push({ ...about, features, reason: `part ${each.part + 1} of ${PARTS.length} asks it` });
            continue;
        }
        const name = mark();
        const request = input({ ...context, name });
        const missing = Object.entries(request.path ?? {}).find(([, value]) => value === undefined)?.[0];
        if (missing) {
            unmeasured.push({ ...about, features, reason: `the run has no record for ${missing}` });
        } else if (spent) {
            unmeasured.push({ ...about, features, reason: "the request limit of the workspace is reached (429)" });
        } else if (!room(action)) {
            unmeasured.push({ ...about, features, reason: `the limit of ${limit} requests was reached` });
        } else {
            const reply = await ask(action, request, name);
            const { method, path } = operations().get(action);
            const { code, message } = refusalSentence(reply);
            spent = reply.status === 429;
            if (reply.failure || isTransient(reply.status)) {
                unmeasured.push({ ...about, features, reason: `no answer: ${reply.failure ??
                    [`status ${reply.status}`, code !== undefined && `code ${code}`, message && scrub(message)].filter(Boolean).join(", ")}` });
            } else {
                rows.push({ ...about, features, method, path, request: { query: request.query, body: request.body }, status: reply.status,
                    ...(code !== undefined && { code }), ...(message !== undefined && { message: scrub(message) }) });
            }
        }
    }
    // Every other operation that plans.json gates gets its reason, so the report covers the whole table.
    const listed = new Set(cases.map(({ action }) => action));
    const measured = (feature) => rows.filter((row) => PLAN_REQUIREMENTS[row.action].features.includes(feature)).map((row) => row.action);
    for (const [action, rule] of Object.entries(PLAN_REQUIREMENTS)) {
        if (listed.has(action) || (rule.plan === "FREE" && !rule.when?.length)) continue;
        const [feature] = rule.features;
        const needs = rule.plan === "FREE" ? { condition: rule.when.map(({ field, value }) => `${field} = ${value}`).join(" or ") } : {};
        const has = rule.plan !== "FREE" && rule.features.every((name) => featureAvailable(facts, name, rule.plan));
        const same = rule.plan === "FREE" ? [] : measured(feature);
        unmeasured.push({ action, ...needs, reason: has ? "the workspace has the feature" : NEVER_SENT[action] ??
            `no part asks it${same.length ? `; ${same.join(", ")} measured ${feature}` : ""}` });
    }
    return { limit, requests: requests + reserved, rows: JSON.parse(maskText(JSON.stringify(rows))), unmeasured };
}
