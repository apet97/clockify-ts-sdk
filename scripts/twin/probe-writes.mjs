// Source locations refer to scripts/live/<file>.mjs. Patterns match feature/label.
// 'withhold' means the projection depends on selected fixtures or earlier replies.
// The same operation can have both a request rewrite and a response rule.
const sweep = "capabilities(?:-validation)?/sweep-";
const invoice = "capabilities/sweep-targets-invoicing";
const profile = "(?:capabilities(?:-validation)?/profile-field|" + sweep + ")";
const calendar = "(?:capabilities/calendar-|capabilities/private-check|capabilities-validation/private-report|" + sweep + ")";
const templates = "(?:capabilities/templates|" + sweep + ")";
const finance = "(?:capabilities(?:-validation)?/finance-empty|capabilities-validation/empty-draft|" + sweep + ")";
const calendarWrites = "createHoliday updateHoliday postWorkspacesWorkspaceIdSharedReports putWorkspacesWorkspaceIdSharedReportsSharedReportId";
// Legacy CLI labels were free-form. The matching operation and request
// selectors are conservative even on those runs (no credit for the body).
const expenses = "(?:capabilities/sweep-targets-expenses|capabilities-validation/(?:expense-control|sweep-clean-category))";
const entries = "getWorkspacesWorkspaceIdUserUserIdTimeEntries";
function rule(file, lines, kind, pattern, ops, predicate = () => true) {
    return { file, lines, kind, matches: new RegExp("^" + pattern), ops:ops.split(" "), predicate };
}
const expenseScan = ({ query }) => query["user-id"] != null && +query["page-size"] === 200;
const page = size => ({body}) => !!body?.clients && +body.pageSize === size;

function zoned({ query }) {
    return /(?:Z|[+-]\d\d:\d\d)$/.test(query.start);
}
export const rules = [
    rule("elevation-lists", [53,100,116], "length", "lists/readonly$",
        entries + " findWorkspaceUsers getWorkspaceProjects getWorkspacesWorkspaceIdClients getWorkspacesWorkspaceIdTags",
        request => !zoned(request)),
    rule("elevation-lists", [84,93], "starts", "lists/readonly$", entries, zoned),
    rule("elevation-measures", [427,438], "amounts", "reports/measures-amounts(?:-readonly)?$",
        "generateDetailedReport generateSummaryReport generateWeeklyReport"),
    rule("elevation-measures", [470,497], "order", "reports/measures-summary-order(?:-readonly)?$", "generateSummaryReport"),
    rule("elevation-profile-field", [49,124,127,182,186], "withhold", profile,
        "getMemberProfile updateMemberProfile updateUserCustomFieldValue"),
    rule("elevation-profile-field", [173], "request", profile, "updateMemberProfile updateUserCustomFieldValue"),
    rule("elevation-calendar", [134], "request", calendar, calendarWrites),
    rule("elevation-calendar", [136,227,233], "withhold", calendar, calendarWrites),
    rule("elevation-calendar", [150,184], "withhold", calendar,
        "getWorkspaceHolidays getWorkspacesWorkspaceIdSharedReports", ({query}) =>
            +query.page === 1 && (+query["page-size"] === 200 || +query.pageSize === 50)),
    rule("elevation-templates", [18], "extend", templates, "createMany getTemplates getTemplate update delete_1"),
    rule("elevation-templates", [18], "request", templates, "createMany"),
    rule("elevation-policy", [116,118], "withhold",
        "(?:capabilities(?:-validation)?/approved|capabilities-validation/approval-control|" + sweep + ".*-approved)",
        "getApprovalRequests getWorkspacesWorkspaceIdTimeEntriesTimeEntryId"),
    rule("elevation-changes", [169,188], "withhold", "capabilities/changes-combined-(?:fixture|deleted)",
        "getCreatedEntityInfo getUpdatedEntityInfo getDeletedEntityInfo"),
    rule("elevation-finance", [447], "withhold", finance, "getInvoiceById importInvoiceItems"),
    rule("elevation-finance", [508], "request", finance, "filterInvoices", page(1)),
    // Earlier empty-draft captures omit the request body altogether.
    rule("elevation-finance", [509], "withhold", "capabilities-validation/empty-draft-", "filterInvoices"),
    rule("elevation-finance", [509], "withhold", finance, "filterInvoices", page(1)),
    rule("capability-disabled-invoicing", [67], "withhold", invoice,
        "getInvoiceById duplicateInvoice updateInvoice addInvoiceItem deleteInvoiceItem importInvoiceItems"),
    rule("capability-disabled-invoicing", [176], "request", invoice, "filterInvoices", page(50)),
    rule("capability-disabled-invoicing", [181], "withhold", invoice, "filterInvoices", page(50)),
    rule("capability-disabled-expenses", [139], "withhold", expenses,
        "getExpenseCategories", ({query}) => +query["page-size"] === 200 && query.name != null),
    rule("capability-disabled-expenses", [157], "withhold", expenses,
        "getWorkspaceExpenses", expenseScan),
    rule("capability-disabled-scheduling", [121], "withhold", "capabilities/sweep-targets-scheduling",
        "getAllSchedulingAssignments", ({query}) => +query.page === 1 && +query["page-size"] === 50),
    rule("capability-disabled-time-off", [117], "withhold", "capabilities/sweep-targets-time-off",
        "getTimeOffPolicies", ({query}) => query.status === "ALL" && +query["page-size"] === 200),
    rule("capability-managed", [88], "withhold", sweep, "findUserTeamManagers",
        ({query}) => +query.page === 1 && +query["page-size"] === 200),
    rule("capability-managed", [114], "withhold", sweep, "findWorkspaceUsers",
        ({query}) => String(query["include-roles"]) === "true" && +query["page-size"] === 200),
    rule("capability-managed", [262], "withhold", sweep, "getWorkspaceExpenses", expenseScan),
    rule("elevation-audit", [168], "request", "capabilities/audit-", "searchAuditLogs"),
    rule("capability-audit", [89], "request", "capabilities-validation/audit-holdout-", "searchAuditLogs"),
    rule("elevation-payment-ids", [83], "request", "domain/payment-ids", "filterInvoices"),
];

export function probeKinds(label, {operationId,request}) {
    if (!request) return new Set();
    const data = { body: request.body, query: request.query ?? {} };
    return new Set(rules.filter(r => r.ops.includes(operationId) && r.matches.test(label) &&
        r.predicate(data)).map(r => r.kind));
}

export const exclusions = {
    // Standard recorder, always applied.
    elevation: [328,330,333],
    // Null (withheld), validated empty lists or the original projection. No new vocabulary.
    "capability-addon":[47], "capability-admin-combined-probe":[49],
    "capability-approvals-timeoff-probe":[42,100,247,270], "capability-audit":[92,150],
    "capability-disabled-expenses":[116,130,146], "capability-disabled-invoicing":[130,144,146,175,185,187],
    "capability-disabled-scheduling":[102,116], "capability-disabled-time-off":[95,101,185],
    "capability-domains":[69], "capability-entities":[272], "capability-holdout-core8":[16],
    "capability-holdout":[317], "capability-managed":[68,82,255,279,305,361,415],
    "capability-manager":[83,86], "capability-new-actions-probe":[46,93,131,139,211,228,237,257,291,341,374,386],
    "capability-probe":[186], "capability-rates-probe":[34], "capability-reference":[123],
    "capability-required-duplicates":[119,199,201,221,227], "capability-spot-fixtures":[342,364,475,551],
    "capability-sweep":[232], "capability-timer-mode":[40,171,177,264,266],
    "elevation-audit":[167,179], "elevation-finance":[184,526,530], "elevation-payment-ids":[73,87],
    "elevation-restored-records":[101], "elevation-restored":[68], "elevation-visibility":[111,120,208],
};
