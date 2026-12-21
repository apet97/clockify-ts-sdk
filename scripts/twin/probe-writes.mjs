import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Cited lines show the inputs fixed before dispatch, the call, and the stored
// request. In elevation-templates the helper copies only the input's empty arrays.
// Review changes to these lines before allowing matching rows to earn credit.
const citations = {
    "elevation-templates:18": { lines:[14,16,17,18,114,119,134,135,136],
        sha256:"6b0f7dfb2108b47faddf836072235d625389e64247e0fe592ace929ce5edbbee" },
    "capability-audit:89": { lines:[62,63,64,65,82,89,90,91],
        sha256:"bc2bdfde1b0513491343e8e7ed2ad4b5df04d21ea0976524320083ad459c0985" },
    "elevation-audit:168": { lines:[144,159,164,168],
        sha256:"b9025bc50422ab4c6dcba5bb4c1646421a7afd73aed9c588723dcb8575b8bea7" },
    "elevation-payment-ids:83": { lines:[12,78,79,81,82,83,91,92],
        sha256:"eef2266f91091cd3716559a0af5fce6bf475681d3332ea37f4003be2fc0d359b" },
    "elevation-calendar:134": { lines:[101,110,114,117,134],
        sha256:"9ec244d8c61dc87a373c5d9e569e4e23a060598b21fe2e55a1976eafdfdbdb87" },
    "elevation-profile-field:173": { lines:[155,156,158,162,173,174],
        sha256:"e1dafd2e9e8cbd7eeb28dfcb94515e98daeac12dbc974de6be705754f92c9985" },
    "elevation-finance:508": { lines:[503,504,508],
        sha256:"8b4ec93a3b8c3e007a56dfa5a56723347f24dbdd93cb5f8af05d2afddb97af8e" },
    "capability-disabled-invoicing:176": { lines:[173,174,176],
        sha256:"e71c7cc24ebc5a01e7685d444c715f0e7fb2e05665139ef5cc548665817960ec" },
};

function citedSource(file, lines) {
    const text = readFileSync(new URL("../live/" + file + ".mjs", import.meta.url), "utf8").split(/\r?\n/);
    return createHash("sha256").update(lines.map(i=>text[i-1]).join("\n")).digest("hex");
}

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
    const citation = kind === "request" ? citations[file+":"+lines.join(",")] : undefined;
    const source = citation && lines.every(n=>citation.lines.includes(n)) ? citedSource(file,citation.lines) : undefined;
    return { file, lines, kind, matches: new RegExp("^" + pattern), ops:ops.split(" "), predicate, citation, source };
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
    rule("elevation-measures", [401,412], "amounts", "reports/measures-amounts(?:-readonly)?$",
        "generateDetailedReport generateSummaryReport generateWeeklyReport"),
    rule("elevation-measures", [444,471], "order", "reports/measures-summary-order(?:-readonly)?$", "generateSummaryReport"),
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
    const kinds = new Set();
    for (const r of rules) {
        if (!r.ops.includes(operationId) || !r.matches.test(label) || !r.predicate(data)) continue;
        kinds.add(r.kind);
        if (r.kind === "extend") kinds.add("extend:" + r.file + ":" + r.lines.join(","));
        if (r.kind === "request" && (!r.source || r.source !== r.citation?.sha256)) kinds.add("uncited");
    }
    return kinds;
}

export const exclusions = {
    // Standard recorders, always applied: the elevation recorder and the developer-workspace recorder.
    elevation: [328,330,333],
    "developer-recording": [85,86],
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
