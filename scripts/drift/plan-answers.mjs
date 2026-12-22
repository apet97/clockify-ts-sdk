// What Clockify answers when the workspace plan lacks the feature that an operation needs (spec/model/plans.json).
// Only a workspace without paid features can show it, so the live drift run asks there, one request for each case.
//
// Safe on a schedule: a case is sent only when the workspace lacks the feature, so Clockify must refuse it. A write
// aims at the run's own marked project, at a new marked record, or at a record ID that does not exist. If Clockify
// accepts a write after all, `track` gives the caller the calls that remove the record. NEVER_SENT names the
// operations that would send mail, invite a person, or change a setting, a role or a member.

import { checkPlan, featureAvailable, featureFlags } from "../../wrapper/dist/esm/plan-guard.js";
import { PLAN_REQUIREMENTS } from "../../wrapper/dist/esm/internal/capability-data.js";
import { operations } from "../../wrapper/dist/esm/operations.js";
import { isTransient, maskText, refusalSentence } from "./expect.mjs";

/** The most requests that the plan cases of one run send, with the calls that remove their records. */
export const PLAN_REQUEST_LIMIT = 60;

const NO_RECORD = "0".repeat(24);
const DAY = 86_400_000;
const FAR = { start: "2099-06-01T00:00:00Z", end: "2099-06-02T00:00:00Z" };
const range = { dateRangeStart: FAR.start, dateRangeEnd: FAR.end };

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

// The calls that remove a record that Clockify created after all.
const UNDO = {
    "projects.create": (id, name) => [
        ["projects.update", { path: { projectId: id }, body: { name, archived: true, isPublic: true } }],
        ["projects.delete", { path: { projectId: id } }],
    ],
    "timeEntries.create": (id) => [["timeEntries.delete", { path: { timeEntryId: id } }]],
    "customFields.createForWorkspace": (id) => [["customFields.deleteForWorkspace", { path: { customFieldId: id } }]],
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
    "userGroups.create": (id) => [["userGroups.delete", { path: { groupId: id } }]],
    "scheduling.createRecurring": (id) => [["scheduling.deleteRecurring", { path: { assignmentId: id } }]],
};

/**
 * The cases: [action, input, the plan condition of plans.json that the request meets].
 * The input reads { projectId, projectName, taskId, taskName, entryId, userId, name, entry, now }; `name` is a new marker.
 *
 * They are in three parts, because the FREE plan allows 30 requests in an hour for a workspace. The first part goes to
 * the report and audit log hosts, which have their own quota (measured 2026-12-22), so it runs beside the model checks.
 * Each other part fits in one hour with its own records.
 */
const REPORT_CASES = [
    ["reports.summary", () => ({ body: { ...range, amountShown: "EARNED", summaryFilter: { groups: ["PROJECT"] } } }), { measure: "EARNED" }],
    ["reports.summary", () => ({ body: { ...range, exportType: "CSV", summaryFilter: { groups: ["PROJECT"] } } }), { exportType: "CSV" }],
    ["sharedReports.list", () => ({})],
    ["sharedReports.create", (c) => ({ body: { name: c.name, type: "SUMMARY", isPublic: false, filter: { ...range, exportType: "JSON_V1", summaryFilter: { groups: ["USER"] } } } })],
    ["reports.attendance", () => ({ body: { ...range, attendanceFilter: { page: 1, pageSize: 1 } } })],
    ["auditLogReport.search", (c) => ({ body: { start: new Date(c.now - DAY).toISOString(), end: new Date(c.now).toISOString(), actions: ["CREATE_PROJECT"], authors: {} } })],
    ["expenseReport.generateDetailedReportV1", () => ({ body: range })],
];
const PROJECT_CASES = [
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: true, billable: true } }), { billable: true }],
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: false } }), { visibility: "private" }],
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: true, hourlyRate: { amount: 100 } } }), { hourlyRate: true }],
    ["projects.create", (c) => ({ body: { name: c.name, isPublic: true, costRate: { amount: 100 } } }), { costRate: true }],
    ["projects.update", (c) => ({ path: { projectId: c.projectId }, body: { name: c.projectName, isPublic: true, billable: true } }), { changesBillable: true }],
    ["projects.update", (c) => ({ path: { projectId: c.projectId }, body: { name: c.projectName, isPublic: false } }), { requestedVisibility: "private" }],
    // The workspace owner states that this is refused on FREE: a project PUT must send isPublic true.
    ["projects.update", (c) => ({ path: { projectId: c.projectId }, body: { name: c.projectName } })],
    ["tasks.create", (c) => ({ path: { projectId: c.projectId }, body: { name: c.name, billable: true } }), { billable: true }],
    ["tasks.create", (c) => ({ path: { projectId: c.projectId }, body: { name: c.name, estimate: "PT1H" } }), { timeEstimate: true }],
    ["tasks.update", (c) => ({ path: { projectId: c.projectId, taskId: c.taskId }, body: { name: c.taskName, billable: true } }), { changesBillable: true }],
    ["timeEntries.create", (c) => ({ body: { ...c.entry, description: c.name, billable: true } }), { billable: true }],
    ["timeEntries.create", (c) => ({ body: { ...c.entry, description: c.name, type: "BREAK" } }), { entryType: "BREAK" }],
    ["timeEntries.update", (c) => ({ path: { timeEntryId: c.entryId }, body: { ...c.entry, billable: true } }), { changesBillable: true }],
    ["projects.updateUserHourlyRate", (c) => ({ path: { projectId: c.projectId, userId: c.userId }, body: { amount: 100 } })],
    ["projects.updateUserCostRate", (c) => ({ path: { projectId: c.projectId, userId: c.userId }, body: { amount: 100 } })],
    ["tasks.updateBillableRate", (c) => ({ path: { projectId: c.projectId, taskId: c.taskId }, body: { amount: 100 } })],
    ["tasks.updateCostRate", (c) => ({ path: { projectId: c.projectId, taskId: c.taskId }, body: { amount: 100 } })],
    ["projects.updateEstimate", (c) => ({ path: { projectId: c.projectId }, body: { timeEstimate: { active: true, estimate: "PT1H", type: "MANUAL" } } })],
    ["projects.updateMemberships", (c) => ({ path: { projectId: c.projectId }, body: { memberships: [{ userId: c.userId }] } })],
    ["projects.setMembers", (c) => ({ path: { projectId: c.projectId }, body: { userIds: [c.userId], remove: false } })],
    ["projects.updateTemplate", (c) => ({ path: { projectId: c.projectId }, body: { isTemplate: true } })],
    ["projects.createFromTemplate", (c) => ({ body: { name: c.name, templateProjectId: NO_RECORD } })],
];
const OTHER_CASES = [
    ["userGroups.list", () => ({})],
    ["userGroups.create", (c) => ({ body: { name: c.name } })],
    ["timeEntries.deleteMany", (c) => ({ path: { userId: c.userId }, query: { "time-entry-ids": [NO_RECORD] } })],
    ["approvals.list", () => ({})],
    ["approvals.updateStatus", () => ({ path: { approvalRequestId: NO_RECORD }, body: { state: "APPROVED" } })],
    ["invoices.list", () => ({})],
    ["invoices.create", (c) => ({ body: { clientId: NO_RECORD, currency: "USD", number: c.name, issuedDate: FAR.start, dueDate: FAR.end } })],
    ["invoices.get", () => ({ path: { invoiceId: NO_RECORD } })],
    ["invoiceSettings.get", () => ({})],
    ["timeEntries.markInvoiced", () => ({ body: { timeEntryIds: [NO_RECORD], invoiced: true } })],
    ["timeOffPolicies.list", () => ({})],
    ["timeOffPolicies.create", (c) => ({ body: { name: c.name, approve: { requiresApproval: false }, timeUnit: "DAYS", everyoneIncludingNew: false } })],
    ["timeOff.list", () => ({ body: { page: 1, pageSize: 1 } })],
    ["balances.getForUser", (c) => ({ path: { userId: c.userId } })],
    ["holidays.list", () => ({})],
    ["holidays.create", (c) => ({ body: { name: c.name, datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" }, occursAnnually: false, everyoneIncludingNew: false } })],
    ["users.findUserTeamManagers", (c) => ({ path: { userId: c.userId } })],
    ["expenses.list", () => ({})],
    ["expenses.create", (c) => ({ body: { userId: c.userId, categoryId: NO_RECORD, amount: 100, date: FAR.start, notes: c.name } })],
    ["expenseCategories.create", (c) => ({ body: { name: c.name } })],
    ["customFields.listForWorkspace", () => ({})],
    ["customFields.createForWorkspace", (c) => ({ body: { name: c.name, type: "TXT", entityType: "TIMEENTRY" } })],
    ["customFields.listForProject", (c) => ({ path: { projectId: NO_RECORD } })],
    ["scheduling.list", () => ({ query: FAR })],
    ["scheduling.createRecurring", (c) => ({ body: { userId: c.userId, projectId: NO_RECORD, ...FAR, hoursPerDay: 1 } })],
];
export const PLAN_PARTS = Object.freeze([REPORT_CASES, PROJECT_CASES, OTHER_CASES]);

/** The features that this request needs and the workspace lacks, as Clockify's Feature flags where it has one; undefined when it lacks none. */
export function lackingFeatures(facts, action, input, condition) {
    try {
        checkPlan(action, facts, input, condition);
    } catch (error) {
        if (error?.name !== "PlanUnavailableError") throw error;
        return error.features.flatMap((feature) => {
            const flags = featureFlags(feature);
            return flags.length ? flags : [feature];
        });
    }
    return undefined;
}

const phrase = (condition) => Object.entries(condition).map(([field, value]) => `${field} = ${value}`).join(", ");

/**
 * Ask each case that the workspace cannot have, within `limit` requests. `part` is the one part of PLAN_PARTS to ask, or undefined for all.
 * `send(action, input)` sends one request without retries and returns { status, body } or { failure }.
 * `track(calls)` takes the calls that remove a record of this run; they count as requests of this limit.
 */
export async function planAnswers({ send, track, facts, userId, mark, now, part, limit = PLAN_REQUEST_LIMIT, scrub = (text) => text }) {
    const cases = PLAN_PARTS.flatMap((rows, index) => rows.map(([action, input, condition]) => ({ action, input, condition, part: index,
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
        const made = reply.status >= 200 && reply.status < 300 ? (Array.isArray(reply.body) ? reply.body[0] : reply.body)?.id : undefined;
        if (typeof made === "string" && UNDO[action]) {
            const calls = UNDO[action](made, name);
            reserved += calls.length;
            track(calls);
        }
        return { ...reply, id: made };
    };

    const context = { userId, now };
    const own = async (action, input, name) => room(action) ? (await ask(action, input, name)).id : undefined;
    if (cases.some((c) => PLAN_PARTS[c.part] === PROJECT_CASES && asked(c))) {
        const start = Math.floor((now - DAY) / 60_000) * 60_000;
        context.entry = { start: new Date(start).toISOString(), end: new Date(start + 60_000).toISOString() };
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
            unmeasured.push({ ...about, features, reason: `part ${each.part + 1} of ${PLAN_PARTS.length} asks it` });
            continue;
        }
        const name = mark();
        const request = input({ ...context, name });
        const missing = Object.entries(request.path ?? {}).find(([, value]) => value === undefined)?.[0];
        if (missing) {
            unmeasured.push({ ...about, features, reason: `the run has no record for ${missing}` });
        } else if (spent) {
            unmeasured.push({ ...about, features, reason: "the request quota of the workspace is spent (status 429)" });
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
