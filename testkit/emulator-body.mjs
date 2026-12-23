// What Clockify makes of a body value of another JSON type, such as "true" for a flag or 5 for a text. The twin settles it here, before the request reaches
// its operation, so that no operation has to know such a value. Every row number without a file is one of live-other-types.json, which has the owner's key only.
import { plain, unseen } from "./emulator-values.mjs";

const recording = "spec/evidence/recordings/live-other-types.json";

/**
 * The texts of each body: Clockify reads a number as its text. The test emulator-body.test.mjs computes this table and the next ones from the recording and
 * compares them, so add nothing by hand: a key that was not measured keeps its value, and its operation answers it.
 */
export const texts = {
    "balanceAssignment.createBalanceAssignment": ["policyId"],
    "clients.create": ["address", "email", "note"],
    "customFields.createForWorkspace": ["entityType", "placeholder", "status", "type"],
    "customFields.updateForProject": ["status"],
    "customFields.updateForWorkspace": ["entityType", "status", "type"],
    "expenseCategories.create": ["unit"],
    "expenseReport.generateDetailedReportV1": ["approvalState", "dateRangeEnd", "dateRangeStart", "dateRangeType", "exportType", "invoicingState", "note", "sortColumn", "sortOrder", "timeZone", "userLocale", "weekStart", "zoomLevel"],
    "holidays.create": ["color"],
    "holidays.update": ["color"],
    "invoiceItems.create": ["applyTaxes", "itemType"],
    "invoiceItems.import": ["from", "timeEntryGroupType", "timeEntryPrimaryGroupBy", "timeEntrySecondaryGroupBy", "to"],
    "invoicePayments.create": ["paymentDate"],
    "invoices.create": ["clientId", "currency", "dueDate", "issuedDate", "timeViewMode"],
    "invoices.filter": ["invoiceNumber", "sortColumn", "sortOrder"],
    "invoices.update": ["billFrom", "clientAddress", "clientId", "currency", "dueDate", "issuedDate", "subject"],
    "invoices.updateStatus": ["invoiceStatus"],
    "projects.create": ["clientId"],
    "projects.createFromTemplate": ["clientId", "color", "templateProjectId"],
    "projects.update": ["clientId"],
    "projects.updateUserCostRate": ["since"],
    "projects.updateUserHourlyRate": ["since"],
    "reports.attendance": ["amountShown", "approvalState", "dateFormat", "dateRangeEnd", "dateRangeStart", "dateRangeType", "exportType", "invoicingState", "sortOrder", "timeFormat", "timeZone", "userLocale", "weekStart", "zoomLevel"],
    "reports.detailed": ["amountShown", "approvalState", "dateFormat", "dateRangeEnd", "dateRangeStart", "dateRangeType", "exportType", "invoicingState", "sortOrder", "timeFormat", "timeZone", "userLocale", "weekStart", "zoomLevel"],
    "reports.summary": ["amountShown", "approvalState", "dateFormat", "dateRangeEnd", "dateRangeStart", "dateRangeType", "exportType", "invoicingState", "sortOrder", "timeFormat", "timeZone", "userLocale", "weekStart", "zoomLevel"],
    "reports.weekly": ["amountShown", "approvalState", "dateFormat", "dateRangeEnd", "dateRangeStart", "dateRangeType", "exportType", "invoicingState", "sortOrder", "timeFormat", "timeZone", "userLocale", "weekStart", "zoomLevel"],
    "scheduling.copy": ["seriesUpdateOption", "userId"],
    "scheduling.createRecurring": ["end", "projectId", "start", "userId"],
    "scheduling.getUsersCapacityFiltered": ["end", "search", "start", "statusFilter"],
    "scheduling.listPerProject": ["end", "search", "start", "statusFilter"],
    "scheduling.updateRecurring": ["end", "seriesUpdateOption", "start"],
    "sharedReports.create": ["type"],
    "sharedReports.update": ["type"],
    "tasks.create": ["assigneeId", "status"],
    "tasks.update": ["assigneeId", "status"],
    "timeEntries.create": ["end", "projectId", "start", "type"],
    "timeEntries.createForUser": ["end", "projectId", "start", "taskId", "type"],
    "timeEntries.startTimer": ["end", "projectId", "start", "taskId", "type"],
    "timeEntries.update": ["end", "projectId", "start", "type"],
    "timeOff.list": ["end", "start"],
    "timeOffPolicies.create": ["color", "icon", "timeUnit"],
    "timeOffPolicies.update": ["color", "icon", "timeUnit", "toilSyncMethod"],
    "userGroups.addMembers": ["userId"],
    "webhooks.create": ["triggerSourceType", "url", "webhookEvent"],
    "webhooks.searchLogs": ["from", "status", "to"],
    "webhooks.update": ["triggerSourceType", "url", "webhookEvent"],
};

/**
 * The values that are no texts, by the Java type that Clockify names in its refusal, each with the row that refuses a text for it. The reports name no type:
 * `flag`, `number` and `part` (a list or an object) stand for it.
 */
export const types = {
    "balanceAssignment.createBalanceAssignment": { DateRangeV1Request: { dateRange: 444 }, double: { balance: 443 }, "java.util.HashSet": { userIds: 446 } },
    "balanceAssignment.updateBalanceAssignment": { DateRangeV1Request: { dateRange: 450 }, double: { balanceChange: 449 } },
    "balances.update": { double: { value: 441 }, "java.util.HashSet": { userIds: 439 } },
    "clients.update": { "java.lang.Boolean": { archived: 108 }, "java.util.ArrayList": { ccEmails: 109 } },
    "customFields.createForWorkspace": { "java.lang.Boolean": { onlyAdminCanEdit: 115 }, "java.util.ArrayList": { allowedValues: 111 } },
    "customFields.updateForWorkspace": { "java.lang.Boolean": { onlyAdminCanEdit: 127, required: 129 }, "java.util.ArrayList": { allowedValues: 125 } },
    "expenseCategories.create": { boolean: { hasUnitPrice: 517 }, "java.lang.Integer": { priceInCents: 519 } },
    "expenseReport.generateDetailedReportV1": { flag: { withoutNote: 287 }, number: { page: 274, pageSize: 276 }, part: { categories: 264, clients: 265, currency: 266, tasks: 280, userGroups: 282 } },
    "holidays.create": { ContainsFilter: { userGroups: 378 }, DatePeriodRequest: { datePeriod: 371 }, boolean: { everyoneIncludingNew: 374, occursAnnually: 377 } },
    "holidays.update": { ContainsUserGroupFilterRequest: { userGroups: 386 }, DatePeriodRequest: { datePeriod: 381 }, boolean: { everyoneIncludingNew: 383, occursAnnually: 385 } },
    "invoiceItems.create": { "java.lang.Long": { quantity: 321, unitPrice: 323 } },
    "invoiceItems.import": { "java.lang.Boolean": { importExpenses: 330, roundTimeEntryDuration: 333 }, "java.util.HashSet": { expenseFieldsForDetailedGroup: 325, timeEntryFieldsForDetailedGroup: 334 } },
    "invoicePayments.create": { "java.lang.Long": { amount: 341 } },
    "invoices.filter": { BaseFilterRequest: { companies: 344 }, TimeRangeRequestDtoV1: { issueDate: 354 }, boolean: { strictSearch: 367 }, "java.lang.Integer": { page: 360, pageSize: 362 }, "java.lang.Long": { exactAmount: 346, exactBalance: 348, greaterThanAmount: 350, greaterThanBalance: 352, lessThanAmount: 356, lessThanBalance: 358 }, "java.util.ArrayList": { statuses: 365 } },
    "invoices.update": { "java.lang.Double": { discountPercent: 308, tax2Percent: 312, taxPercent: 314 } },
    "projects.create": { CostRateRequestV1: { costRate: 55 }, EstimateRequest: { estimate: 56 }, HourlyRateRequestV1: { hourlyRate: 57 }, "java.lang.Boolean": { billable: 54, isPublic: 59 }, "java.util.ArrayList<MembershipRequest>": { memberships: 60 }, "java.util.ArrayList<TaskRequest>": { tasks: 61 } },
    "projects.createFromTemplate": { "java.lang.Boolean": { isPublic: 90 } },
    "projects.setMembers": { "java.lang.Boolean": { remove: 74 }, "java.util.ArrayList": { userIds: 76 } },
    "projects.update": { boolean: { isPublic: 68 }, "java.lang.Boolean": { archived: 64, billable: 66 } },
    "projects.updateEstimate": { EstimateResetRequest: { estimateReset: 71 }, EstimateWithOptionsRequest: { budgetEstimate: 70 }, TimeEstimateRequest: { timeEstimate: 72 } },
    "projects.updateMemberships": { ContainsFilter: { userGroups: 78 }, "java.util.ArrayList<UserIdWithRatesRequest>": { memberships: 77 } },
    "projects.updateUserCostRate": { "java.lang.Integer": { amount: 84 } },
    "projects.updateUserHourlyRate": { "java.lang.Integer": { amount: 81 } },
    "reports.attendance": { flag: { archived: 237, rounding: 249, withoutDescription: 260 }, part: { amounts: 234, attendanceFilter: 262, clients: 238, currency: 239, customFields: 240, tags: 251, tasks: 252, userGroups: 255 } },
    "reports.detailed": { flag: { archived: 138, billable: 164, rounding: 150, withoutDescription: 161 }, part: { amounts: 135, clients: 139, currency: 140, customFields: 141, detailedFilter: 165, tags: 152, tasks: 153, userCustomFields: 166, userGroups: 156 } },
    "reports.summary": { flag: { archived: 171, billable: 197, rounding: 183, withoutDescription: 194 }, part: { amounts: 168, clients: 172, currency: 173, customFields: 174, summaryFilter: 198, tags: 185, tasks: 186, userCustomFields: 199, userGroups: 189 } },
    "reports.weekly": { flag: { archived: 204, billable: 230, rounding: 216, withoutDescription: 227 }, part: { amounts: 201, clients: 205, currency: 206, customFields: 207, tags: 218, tasks: 219, userCustomFields: 232, userGroups: 222, weeklyFilter: 231 } },
    "scheduling.changeRecurringPeriod": { "java.lang.Boolean": { repeat: 521 }, "java.lang.Integer": { weeks: 523 } },
    "scheduling.createRecurring": { CreateRecurringAssignmentRequestV1: { recurringAssignment: 459 }, boolean: { includeNonWorkingDays: 457 }, "java.lang.Boolean": { billable: 453 }, "java.lang.Double": { hoursPerDay: 455 } },
    "scheduling.getUsersCapacityFiltered": { ContainsUserGroupFilterRequestV1: { userGroupFilter: 490 }, "java.lang.Integer": { page: 484, pageSize: 486 } },
    "scheduling.listPerProject": { "java.lang.Integer": { page: 476, pageSize: 478 } },
    "scheduling.updateRecurring": { boolean: { includeNonWorkingDays: 468 }, "java.lang.Boolean": { billable: 464 }, "java.lang.Double": { hoursPerDay: 466 } },
    "sharedReports.create": { flag: { isPublic: 292 }, part: { filter: 290 } },
    "sharedReports.update": { flag: { isPublic: 296 } },
    "tags.update": { "java.lang.Boolean": { archived: 510 } },
    "tasks.create": { "java.lang.Long": { budgetEstimate: 97 }, "java.util.HashSet": { userGroupIds: 99 } },
    "tasks.update": { boolean: { billable: 102 }, "java.lang.Long": { budgetEstimate: 104 }, "java.util.HashSet": { userGroupIds: 106 } },
    "timeEntries.create": { "java.lang.Boolean": { billable: 16 }, "java.util.ArrayList<UpdateCustomFieldRequest>": { customFields: 21 } },
    "timeEntries.createForUser": { "java.lang.Boolean": { billable: 23 }, "java.util.ArrayList": { tagIds: 26 }, "java.util.ArrayList<UpdateCustomFieldRequest>": { customFields: 29 } },
    "timeEntries.getMultipleTimeEntries": { boolean: { hydrated: 51 }, "java.util.ArrayList": { timeEntryIds: 52 } },
    "timeEntries.markInvoiced": { boolean: { invoiced: 48 }, "java.util.HashSet": { timeEntryIds: 49 } },
    "timeEntries.startTimer": { "java.lang.Boolean": { billable: 41 } },
    "timeEntries.update": { "java.lang.Boolean": { billable: 33 }, "java.util.ArrayList<UpdateCustomFieldRequest>": { customFields: 34 } },
    "timeOff.list": { "java.lang.Integer": { page: 432, pageSize: 434 }, "java.util.HashSet": { statuses: 436, userGroups: 437, users: 438 } },
    "timeOff.submit": { TimeOffRequestPeriodV1Request: { timeOffPeriod: 428 } },
    "timeOff.submitForUser": { TimeOffRequestPeriodV1Request: { timeOffPeriod: 429 } },
    "timeOffPolicies.create": { AutomaticAccrualRequest: { automaticAccrual: 396 }, AutomaticTimeEntryCreationRequest: { automaticTimeEntryCreation: 397 }, ContainsFilter: { userGroups: 405 }, NegativeBalanceRequest: { negativeBalance: 404 }, PolicyApprovalDto: { approve: 393 }, boolean: { allowHalfDay: 390, allowNegativeBalance: 392, archived: 395, everyoneIncludingNew: 400, hasExpiration: 402 } },
    "timeOffPolicies.update": { AutomaticAccrualRequest: { automaticAccrual: 415 }, AutomaticTimeEntryCreationRequest: { automaticTimeEntryCreation: 416 }, ContainsFilter: { userGroups: 424 }, NegativeBalanceRequest: { negativeBalance: 423 }, PolicyApprovalDto: { approve: 412 }, boolean: { allowHalfDay: 409, allowNegativeBalance: 411, archived: 414, everyoneIncludingNew: 419, hasExpiration: 421 } },
    "webhooks.create": { "java.util.ArrayList": { triggerSource: 493 } },
    "webhooks.searchLogs": { "java.lang.Boolean": { sortByNewest: 503 } },
    "webhooks.update": { "java.util.ArrayList": { triggerSource: 497 } },
};

/** The filters for which a list is refused. They are objects, such as `{ ids: [], contains: "CONTAINS" }`. */
export const filters = {
    "expenseReport.generateDetailedReportV1": { part: { projects: 277, users: 284 } },
    "holidays.create": { ContainsFilter: { users: 379 } },
    "holidays.update": { ContainsUsersFilterRequestForHoliday: { users: 387 } },
    "invoiceItems.import": { ContainsArchivedFilterRequest: { projectFilter: 331 } },
    "invoices.filter": { ContainsArchivedFilterRequest: { clients: 368 } },
    "projects.setMembers": { ContainsFilter: { userGroups: 75 } },
    "reports.attendance": { part: { projects: 247, users: 257 } },
    "reports.detailed": { part: { projects: 148, users: 158 } },
    "reports.summary": { part: { projects: 181, users: 191 } },
    "reports.weekly": { part: { projects: 214, users: 224 } },
    "scheduling.getUsersCapacityFiltered": { ContainsUsersFilterRequestV1: { userFilter: 491 } },
    "timeOffPolicies.create": { ContainsFilter: { users: 406 } },
    "timeOffPolicies.update": { ContainsFilter: { users: 425 } },
};

/** The keys that an operation does not read: any text passes and changes nothing. */
export const ignored = {
    "clients.create": { ccEmails: 512 },
    "customFields.createForWorkspace": { required: 120 },
    "sharedReports.update": { filter: 294 },
    "tasks.create": { billable: 95 },
};

const flags = {
    flag: ["true", "false"], "java.lang.Boolean": ["true", "false"], boolean: ["true", "True", "TRUE", "false", "False", "FALSE"],
};
const expected = {
    boolean: 'only "true"/"True"/"TRUE" or "false"/"False"/"FALSE" recognized', "java.lang.Boolean": 'only "true" or "false" recognized',
    "java.lang.Integer": "not a valid `java.lang.Integer` value", "java.lang.Long": "not a valid `java.lang.Long` value",
    "java.lang.Double": "not a valid `Double` value", double: "not a valid `double` value (as String to convert)",
};
const isNumber = java => /^number$|Integer$|Long$|[Dd]ouble$/.test(java), decimal = /[Dd]ouble$/;
const jsonType = value => Array.isArray(value) ? "a list" : { boolean: "true or false", number: "a number", object: "an object", string: "a text" }[typeof value];

/** The numbers that are recorded with `true` too, all refused, each with its row of live-plan-forms.json. */
const trueNumbers = { "scheduling.createRecurring": { hoursPerDay: 142 }, "scheduling.updateRecurring": { hoursPerDay: 143 } };

/** What the billable filter of a report takes besides (live-empty-report-filters.json rows 58, 59, 66 and 67): the reports know both. */
const reportFlags = ["TRUE", 1];

/** What a flag or a number makes of a text. Undefined where no recording shows it: Java also reads "NaN", "null", a text in spaces and more. */
function readText(java, text) {
    const value = flags[java] ? { true: true, false: false }[flags[java].includes(text) ? text.toLowerCase() : ""] : Number(text);
    if (flags[java] ? value !== undefined : String(value) === text && value >= 0 && (decimal.test(java) ? Number.isFinite(value) : Number.isSafeInteger(value))) return { value };
    return /^(?!(true|false|null|nan|inf|infinity)$)[a-z]+$/i.test(text) ? {} : undefined;
}

function refusal(action, java, sent, row) {
    const source = typeof row === "string" ? "spec/evidence/recordings/" + row : recording + "#/rows/" + row;
    if (/^(reports|expenseReport|sharedReports)\./.test(action)) return { status: 400, code: 400, message: "Could not parse JSON", source };
    const problem = Array.isArray(sent) ? `Cannot deserialize value of type \`${java}\` from Array value (token \`JsonToken.START_ARRAY\`)` :
        expected[java] ? `Cannot deserialize value of type \`${java}\` from String "${sent}": ${expected[java]}` :
        java.includes("<") ? `Cannot deserialize value of type \`${java}\` from String value (token \`JsonToken.VALUE_STRING\`)` :
        `Cannot construct instance of \`${java}\` (although at least one Creator exists): no String-argument constructor/factory method to deserialize from String value ('${sent}')`;
    return { status: 400, code: 3002, message: "JSON parse error: " + problem, source };
}

/** The Java type and the row of a key, from one of the two tables. */
const typeOf = (table, action, key) => Object.entries(table[action] ?? {}).filter(([, keys]) => Object.hasOwn(keys, key)).map(([java, keys]) => [java, keys[key]])[0];

/**
 * What becomes of one value: undefined for one that has its type or was not measured, else `{ value }`, `{ dropped }` or `{ answer }`. The operations judge
 * null and an empty text themselves (live-null-fields.json, live-empty-texts.json).
 */
function readValue(action, key, value) {
    // The update of many entries is not in the recording of the table.
    if (key === "customFields" && action === "timeEntries.startTimer" && typeof value === "string" && value.trim()) {
        return { answer: refusal(action, "java.util.ArrayList<UpdateCustomFieldRequest>", value, "live-everyday-gaps.json#/rows/84") };
    }
    // Without this answer, the operation takes the value for a list and fails inside the twin.
    if (key === "customFields" && action.startsWith("timeEntries.") && value != null && !Array.isArray(value) && !(value && typeof value === "string" && typeOf(types, action, key))) {
        return { answer: unseen(`No recording sends ${key} as ${jsonType(value)}. Send a list such as [{ customFieldId, value }].`, "body." + key) };
    }
    if (value === undefined || value === null || value === "" || (key === "billable" && /^reports\./.test(action) && reportFlags.includes(value))) return undefined;
    const missing = { answer: unseen(`No recording sends ${key} as ${jsonType(value)}.`, "body." + key) };
    const other = () => ({ answer: unseen(`No recording sends ${typeof value === "string" ? "the text " : ""}${JSON.stringify(value)} for ${key}.`, "body." + key) });
    if (texts[action]?.includes(key)) {
        if (typeof value !== "number") return typeof value === "string" ? undefined : missing;
        return Number.isSafeInteger(value) && value >= 0 ? { value: String(value) } : other();
    }
    if (ignored[action] && Object.hasOwn(ignored[action], key)) return typeof value === "string" ? { dropped: true } : undefined;
    const [filter, listRow] = typeOf(filters, action, key) ?? [];
    if (filter) return Array.isArray(value) ? { answer: refusal(action, filter, value, listRow) } : plain(value) ? undefined : missing;
    const [java, row] = typeOf(types, action, key) ?? [];
    if (!java || typeof value === (flags[java] ? "boolean" : isNumber(java) ? "number" : "object")) return undefined;
    if (typeof value === "boolean" && Object.hasOwn(trueNumbers[action] ?? {}, key)) {
        return { answer: !value ? unseen(`No recording sends false for ${key}.`, "body." + key) : { status: 400, code: 3002,
            message: `JSON parse error: Cannot deserialize value of type \`${java}\` from Boolean value (token \`JsonToken.VALUE_TRUE\`)`,
            source: "spec/evidence/recordings/live-plan-forms.json#/rows/" + trueNumbers[action][key] } };
    }
    if (typeof value !== "string") return missing;
    const read = flags[java] || isNumber(java) ? readText(java, value) : value.trim() ? {} : undefined;
    return !read ? other() : Object.hasOwn(read, "value") ? read : { answer: refusal(action, java, value, row) };
}

/**
 * The body as the operation reads it. `answer` is the refusal of a value, or the reason why the twin cannot tell. `ownerOnly` says that only the owner is
 * recorded with such a value. Every role is recorded with a text for `timeEntryIds` (live-timers.json rows 18 to 85).
 */
export function readBody(action, body) {
    const found = [];
    const read = item => !plain(item) ? item : Object.fromEntries(Object.entries(item).flatMap(([key, value]) => {
        const next = readValue(action, key, value);
        if (next) found.push({ key, ...next });
        return next?.dropped ? [] : [[key, next && Object.hasOwn(next, "value") ? next.value : value]];
    }));
    const result = Array.isArray(body) ? body.map(read) : read(body), answers = found.filter(({ answer }) => answer);
    if (!found.length) return { body };
    const answer = answers.length > 1 ? unseen("No recording has two values of another JSON type in one body.", "body." + answers[1].key) : answers[0]?.answer;
    return { body: result, answer, ownerOnly: found.some(({ key }) => key !== "timeEntryIds") };
}
