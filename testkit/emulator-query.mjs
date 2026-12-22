// What Clockify makes of a query parameter that is sent without a value, such as `?name=`. The twin settles it here, before the request reaches its
// operation, so that no operation has to know an empty value. Every row number is one of live-empty-filters.json, which has the owner's key only.
const recording = "spec/evidence/recordings/live-empty-filters.json";
const paged = ["page", "page-size"], sorted = [...paged, "sort-column", "sort-order"];

/**
 * The parameters that count as left out when they have no value. The test emulator-query.test.mjs computes this table from the recording and compares it,
 * so add nothing by hand: an operation or a parameter that was not measured keeps its empty value, and its operation answers it.
 *
 * In some lists an empty flag could also mean false, because the recorded list shows no record that false leaves out: `in-progress`, `is-template`, and
 * `archived` of projects, tags and expense categories. The list of clients does show an archived client with `archived=` (directory-clients.json row 124).
 */
export const leftOut = {
    "approvals.list": [...sorted, "status", "types"],
    "balances.getForUser": [...paged, "sort", "sort-order"],
    "balances.listForPolicy": [...paged, "sort", "sort-order"],
    "clients.list": [...sorted, "address", "archived", "name", "note"],
    "customFields.listForProject": [...paged, "entity-type", "status"],
    "customFields.listForWorkspace": [...paged, "entity-type", "name", "status"],
    "expenseCategories.list": [...sorted, "archived", "name"],
    "expenses.list": [...paged, "user-id"],
    "holidays.list": paged,
    "invoicePayments.list": paged,
    "invoices.list": [...sorted, "statuses"],
    "projects.get": ["custom-field-entity-type", "expense-date", "expense-limit", "hydrated"],
    "projects.list": [...sorted, "access", "archived", "billable", "client-status", "clients", "contains-client", "contains-group", "contains-user",
        "expense-date", "expense-limit", "hydrated", "is-template", "name", "user-status", "userGroups", "users"],
    "scheduling.getUserCapacity": paged,
    "scheduling.list": [...sorted, "name"],
    "schedulingDeprecated.getProjectTotals": [...paged, "search"],
    "sharedReports.list": ["page", "pageSize", "sharedReportsFilter"],
    "sharedReports.view": ["dateRangeEnd", "dateRangeStart", "page", "pageSize", "sortColumn", "sortOrder"],
    "tags.list": [...sorted, "archived", "excluded-ids", "name"],
    "tasks.list": [...sorted, "is-active", "name"],
    "timeEntries.get": ["consider-duration-format", "hydrated"],
    "timeEntries.listForUser": [...paged, "description", "end", "hydrated", "in-progress", "start"],
    "timeEntries.listInProgress": paged,
    "timeOffPolicies.list": [...sorted, "name", "status"],
    "userGroups.list": [...sorted, "includeTeamManagers", "name", "project-id"],
    "users.findUserTeamManagers": sorted,
    "users.getCurrentUser": ["include-memberships"],
    "users.list": [...sorted, "account-statuses", "email", "include-roles", "memberships", "name", "project-id", "status"],
    "webhooks.list": ["type"],
};

/**
 * The other parameters with an empty value, each with its row. The flags are refused here. The rest keeps the empty value for its operation: the filters
 * of a person's entries match nothing, a shared report opens in another form, and an empty person or bound of a list is refused.
 */
export const others = {
    "holidays.list": { "assigned-to": 159 },
    "holidays.listInPeriod": { "assigned-to": 163, end: 165, start: 164 },
    "projects.list": { "strict-name-search": 47 },
    "scheduling.getUserCapacity": { end: 202, start: 201 },
    "scheduling.list": { end: 186, start: 185 },
    "scheduling.listOnProject": { end: 199, start: 198 },
    "schedulingDeprecated.getProjectTotals": { end: 194, start: 193 },
    "sharedReports.view": { exportType: 217 },
    "tags.list": { "strict-name-search": 87 },
    "tasks.list": { "strict-name-search": 79 },
    "timeEntries.listForUser": { "get-week-before": 105, project: 98, "project-required": 101, tags: 100, task: 99, "task-required": 102 },
};
const flags = ["project-required", "strict-name-search", "task-required"];

/** The roles beside the owner that are recorded with `archived=`, in repeats-roles-<role>.json, repeats-<role>-projects.json and repeats-<role>-finance.json. */
export const withArchived = {
    "clients.list": ["admin", "member", "project_manager", "team_manager"],
    "expenseCategories.list": ["admin", "project_manager", "team_manager"],
    "projects.list": ["admin", "member", "project_manager", "team_manager"],
};

/**
 * The query as the operation reads it. `refusal` is the answer to a flag without a value. `inferredFor` says whether no recording sends one of the empty
 * values with the key of a role. The owner is recorded with each of them. An add-on token, for which the role is undefined, is recorded with none.
 */
export function readQuery(action, query) {
    const own = others[action] ?? {}, empty = Object.keys(query).filter(key => query[key] === "" && (own[key] || leftOut[action]?.includes(key)));
    const read = Object.fromEntries(Object.entries(query).filter(([key]) => own[key] || !empty.includes(key)));
    const inferredFor = role => empty.some(key => role !== "owner" && !(key === "archived" && withArchived[action]?.includes(role)));
    const flag = empty.find(key => flags.includes(key));
    return { query: read, inferredFor, ...(flag && { refusal: { code: 3000, source: recording + "#/rows/" + own[flag],
        message: `Method parameter '${flag}': Failed to convert value of type 'java.lang.String' to required type 'boolean'; Invalid boolean value []` } }) };
}
