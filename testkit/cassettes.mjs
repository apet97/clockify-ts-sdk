import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "./entry-shapes.mjs";

const maxItemOrder = 2_147_483_647;
const minRedactedSecretLength = 6;

const placeholder = "000000000000000000000001";
const identifier = /^[a-f0-9]{24}$/i;
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const words = (list) => new Set(list.trim().split(/\s+/));

function checkWorkspace(workspaceId) {
    if (typeof workspaceId !== "string" || !identifier.test(workspaceId)) throw new TypeError("Expected a workspace ID.");
}

const fields = words(
    "from to importExpenses projectFilter roundTimeEntryDuration timeEntryGroupType timeEntryPrimaryGroupBy " +
    "timeEntrySecondaryGroupBy invoiceStatus containsImportedTimes containsImportedExpenses paid " +
    "userGroupIds everyoneIncludingNew automaticTimeEntryCreation approve teamManagers requiresApproval specificMembers allowHalfDay hasExpiration " +
    "userGroups ids contains memberships membershipStatus remove allowNegativeBalance timeUnit toilSyncMethod " +
    "hoursPerDay period published recurring repeat weeks notifyUsers seriesUpdateOption projectsAndTasks " +
    "webhooks workspaceWebhookCount webhookId webhookEvent triggerSourceType enabled deliveryEnabled planEnabled " +
    "statusCode retryCount template isTemplate templateProjectId id projectId userId workspaceId clientId tagIds taskId timeInterval start end duration description billable name fileId " +
    "archived approved locked invoiced timeEntryIds status code isPublic public type featureSubscriptionType workspaceSettings " +
    "adminOnlyPages forceProjects forceDescription forceTags forceTasks onlyAdminsCreateProject onlyAdminsCreateTag " +
    "onlyAdminsCreateTask onlyAdminsSeeAllTimeEntries onlyAdminsSeeBillableRates onlyAdminsCanChangeBillableStatus " +
    "changeDay firstDay dayOfMonth olderThanPeriod olderThanValue lockTimeEntries lockTimeZone automaticLock approvalSettings approvalEnabled approvalPeriod approvalRoles " +
    "entityCreationPermissions whoCanCreateProjectsAndClients whoCanCreateTags whoCanCreateTasks " +
    "timeTrackingMode timeRoundingInReports weekStart currency currencies default approvalRequestId isLocked " +
    "canManagerEditUsersTime onlyAdminsSeePublicProjectsEntries onlyAdminsSeeProjectStatus taskBillableEnabled " +
    "taskRateEnabled invoicingEnabled expensesEnabled schedulingEnabled isCostRateActive timeApprovalEnabled " +
    "isProjectPublicByDefault role roles userIds amount customFieldId customFields customFieldValues required entityType defaultValue onlyAdminCanEdit",
);
const reportFields = words(
    "attendanceFilter actions authors authorIds page pageSize count requests statuses policyId amountShown amounts entriesCount totalBillableTime totalTime " +
    "totals timeEntries timeentries dateRangeStart dateRangeEnd dateRangeType timeZone detailedFilter summaryFilter " +
    "weeklyFilter sortColumn sortOrder groups group subgroup groupOne groupTwo groupThree users clients projects " +
    "tags tasks containedInTimeentry rounding currencyCode currencyId _id get_id totalAmount " +
    "totalAmountByCurrency amountByCurrency numOfCurrencies hourlyRate costRate rate isDefault withoutDescription " +
    "costAmount profitAmount children totalsByDay days date since exportType weekStart billableAmount",
);
// Only a recording of the maintainers' own test workspace keeps these. In a user's workspace they are real prices and
// invoice numbers, so createRecorder drops them.
const testWorkspaceFields = words(
    "categoryId notes changeFields hasUnitPrice priceInCents unit number issuedDate dueDate subject discountPercent taxPercent tax2Percent " +
    "taxType applyTaxes itemType quantity unitPrice invoiceNumber strictSearch paymentDate allowedValues datePeriod startDate endDate " +
    "occursAnnually includeNonWorkingDays recurringAssignment search userFilter filter",
);
const testWorkspaceValues = words(
    "SUMMARY DETAILED SENT PAID PARTIALLY_PAID VOID OVERDUE SIMPLE COMPOUND NONE TAX1 TAX2 TAX1TAX2 HOURS CATEGORY NOTES BILLABLE Service Product",
);
const queryFields = words(
    "seriesUpdateOption " +
    "page page-size pageSize limit size archived name description billable in-progress is-active include-roles " +
    "start end project task tags project-required task-required hydrated strict-name-search clients users contains-client client-status " +
    "assigned-to user-id project-id entity-type status statuses sort-column sort-order type types timeViewMode userLocale time-entry-ids",
);
const allowedValues = words(
    "THIS_ONE IGNORE_NEW_USERS GROUPED ADMINS ADMINS_AND_PROJECT_MANAGERS " +
    "ACTIVE ARCHIVED DONE ALL INACTIVE PENDING APPROVED WITHDRAWN_APPROVAL REJECTED DECLINED REGULAR BREAK TXT TIMEENTRY VISIBLE INVISIBLE " +
    "NEW_TAG WORKSPACE_ID SUCCEEDED RETRYING FAILED CREATE_TAG PROJECTS OWNER WORKSPACE_OWN WORKSPACE_ADMIN TEAM_MANAGER PROJECT_MANAGER ADMIN MEMBER EVERYONE " +
    "TRIAL FREE BASIC STANDARD PRO ENTERPRISE DEFAULT STOPWATCH_ONLY TEAM REPORTS DAILY WEEKLY MONTHLY YEARLY " +
    "OLDER_THAN DAYS WEEKS MONTHS UNSENT MONDAY TUESDAY WEDNESDAY THURSDAY FRIDAY SATURDAY SUNDAY " +
    "HIDE_AMOUNT HIDE_RATES SHOW_AMOUNT EARNED COST PROFIT TIME USER PROJECT TASK CLIENT TAG DATE " +
    "DESCRIPTION DURATION ID ZONED_DATE NATURAL USER_DATE ASC DESC UTC CONTAINS DOES_NOT_CONTAIN CONTAINS_ONLY " +
    "JSON JSON_V1 ABSOLUTE ASCENDING DESCENDING GROUP TIMEENTRY MONTH WEEK AMOUNT BILLABILITY",
);

const changeTypes = words(
    "APPROVAL_REQUESTS BALANCE CLIENTS CUSTOM_FIELDS HOLIDAYS INVOICES PROJECTS PTO_POLICY SCHEDULED_ASSIGNMENT " +
    "TAGS TASKS TIME_ENTRY TIME_ENTRY_CUSTOM_FIELD_VALUE TIME_ENTRY_RATE TIME_OFF_REQUEST USER USER_GROUPS",
);

function knownText(value, key) {
    if (key === "type" && (["NUMBER", "LINK", "CHECKBOX", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE"].includes(value) ||
        changeTypes.has(value))) return true;
    if (key === "userLocale") return value === "en-US";
    if (allowedValues.has(value) || value === "true" || value === "false") return true;
    if (["code", "currency", "currencyCode"].includes(key) && /^[A-Z]{3}$/.test(value)) return true;
    if (["page", "pageSize", "page-size", "size", "limit"].includes(key)) return /^\d{1,9}$/.test(value);
    if (key === "duration") return /^P[0-9THMS.D]+$/.test(value);
    if (key === "lockTimeZone" || key === "timeZone") {
        try {
            new Intl.DateTimeFormat("en", { timeZone: value });
            return true;
        } catch {
            return false;
        }
    }
    return /^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:?\d\d))?$/.test(value);
}

/** A fresh projector assigns stable, synthetic IDs in first-seen order across one run. */
const testText = /^zz-sdk-test-[a-z0-9-]+$/i;
/** `testWorkspace` is for a recording of the pinned developer workspace only: it also keeps prices, dates and numbers of money records. */
export function projectEvidence(workspaceId, { reports = false, testWorkspace = false } = {}) {
    checkWorkspace(workspaceId);
    const ids = new Map();
    const id = (value) => {
        if (!ids.has(value)) ids.set(value, String(ids.size + 1).padStart(24, "0"));
        return ids.get(value);
    };
    id(workspaceId);
    function clean(value, key = "") {
        if (key === "customFields" || key === "customFieldValues") {
            if (!Array.isArray(value)) return null;
            return value.map((field) => {
                if (!object(field)) return null;
                const { customFieldId, sourceType } = field;
                return {
                    ...(typeof customFieldId === "string" && identifier.test(customFieldId) && { customFieldId: id(customFieldId) }),
                    ...(["PROJECT", "WORKSPACE"].includes(sourceType) && { sourceType }),
                };
            });
        }
        if (value === null || typeof value === "boolean") return value;
        if (typeof value === "number") return Number.isFinite(value) ? value : null;
        if (Array.isArray(value)) return value.map((v) => clean(v, key));
        if (object(value)) {
            return Object.fromEntries(Object.entries(value)
                .filter(([k, v]) => fields.has(k) || (testWorkspace && testWorkspaceFields.has(k)) ||
                    (k === "users" && value.everyoneIncludingNew === false &&
                        (v === null || isDeepStrictEqual(v, { contains: "CONTAINS", ids: [], status: "ACTIVE" }))) ||
                    (k === "value" && ["whoCanCreateTasks", "whoCanCreateTags", "whoCanCreateProjectsAndClients"].includes(key) &&
                        ["EVERYONE", "ADMINS", "ADMINS_AND_PROJECT_MANAGERS"].includes(v)) ||
                    (reports && (reportFields.has(k) || (k === "value" && key === "amounts" && typeof v === "number"))))
                .map(([k, v]) => [k, clean(v, k)]));
        }
        if (typeof value !== "string") return null;
        if (identifier.test(value) || (key === "fileId" && value.length > 0)) return id(value);
        // A name that a test gave holds nothing private, in any field.
        if (testWorkspace && (testWorkspaceValues.has(value) || (testText.test(value) && !/[a-f0-9]{24}/i.test(value)))) return value;
        if (key === "name" || key === "description" || key === "defaultValue") {
            return testText.test(value) && !/[a-f0-9]{24}/i.test(value) ? value : "Example";
        }
        return knownText(value, key) ? value : "redacted";
    }
    const path = (s) => {
        const tail = checkedPath(s, workspaceId);
        if (tail.length === 4 && tail[0] === "expenses" && tail[2] === "files") {
            return "/workspaces/" + id(workspaceId) + "/expenses/" + id(tail[1]) + "/files/" + id(tail[3]);
        }
        return s.replace(/[0-9a-f]{24}/gi, id);
    };
    const query = (params) => queryObject(params, clean);
    return { clean, path, query };
}

function queryObject(params, clean) {
    const pairs = new Map();
    for (const [key, text] of params) {
        if (clean && !queryFields.has(key)) continue;
        const value = clean ? clean(text, key) : text;
        const previous = pairs.get(key);
        pairs.set(key, previous === undefined ? value : [previous, value].flat());
    }
    return Object.fromEntries(pairs);
}

const segments = words(
    "addons webhooks approval-requests resubmit-entries-for-approval users clients cost-rate custom-fields " +
    "entities created deleted updated expenses categories status files holidays in-period hourly-rate invoices " +
    "info settings duplicate export items import payments limited-users member-profile projects from-template " +
    "estimate memberships tasks template reports attendance detailed summary weekly scheduling assignments all " +
    "totals publish recurring series user-filter copy shared-reports tags templates time-entries batch invoiced " +
    "in-progress time-off balance assignment user policy policies requests user-groups custom-field value " +
    "managers roles logs statuses audit-log",
);

function outside() {
    throw new TypeError("Request outside the scoped Clockify routes.");
}

function checkedPath(path, workspaceId, method) {
    const root = "/workspaces/" + workspaceId;
    if (typeof path !== "string" || (path !== root && !path.startsWith(root + "/"))) outside();
    const tail = path.slice(root.length).split("/").slice(1);
    if (tail[0] === "webhooks" && tail[2] === "token") {
        if (tail.length !== 3 || !identifier.test(tail[1]) || (method && method !== "PATCH")) outside();
        return tail;
    }
    if (tail[0] === "expenses" && tail[2] === "files") {
        if (tail.length !== 4 || (method && method !== "GET") || !identifier.test(tail[1]) ||
            !(identifier.test(tail[3]) || (tail[3].length === 39 && /^(?:[a-z0-9_-]+\.)+[a-z0-9_-]+$/i.test(tail[3])))) outside();
        return tail;
    }
    if (tail[0] === "invoices" && tail[2] === "items" && tail.length >= 4) {
        if (tail.length !== 4 || !identifier.test(tail[1])) outside();
        const order = tail[3];
        if (order === "import" && (!method || method === "POST")) return tail;
        if ((method && method !== "DELETE") || !/^[1-9]\d{0,9}$/.test(order) || Number(order) > maxItemOrder) outside();
        return tail;
    }
    if (tail.some((part) => !segments.has(part) && !identifier.test(part))) outside();
    return tail;
}

function routeOf(request, workspaceId) {
    const url = new URL(request.url);
    const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) && url.protocol === "http:";
    const regular = url.origin === "https://api.clockify.me";
    const reports = url.origin === "https://reports.api.clockify.me";
    const audit = url.origin === "https://auditlog-api.api.clockify.me";
    if (!(regular || reports || audit || local) || url.hash || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(request.method)) outside();
    const prefix = reports || audit ? "/v1" : "/api/v1";
    if (!url.pathname.startsWith(prefix + "/")) outside();
    const tail = checkedPath(url.pathname.slice(prefix.length), workspaceId, request.method);
    if (tail[0] === "webhooks" && tail[2] === "token" && (request.body || url.search)) outside();
    if (tail[0] === "invoices" && tail[2] === "items" && tail.length === 4 &&
        request.method === "DELETE" && (request.body || url.search)) outside();
    if (audit && (request.method !== "POST" || tail.length !== 1 || tail[0] !== "audit-log" || url.search)) outside();
    if (tail[0] === "audit-log" && !(audit || local)) outside();
    if (!local && reports !== ["reports", "shared-reports"].includes(tail[0])) outside();
    return { path: url.pathname.slice(prefix.length), query: url.searchParams, tail };
}

function checkScope(workspaceId, value, key = "", response = false) {
    const reference = response ? /^workspaceId$/i : /workspace/i;
    if (reference.test(key) && value !== workspaceId) outside();
    if (value && typeof value === "object") {
        for (const [child, v] of Object.entries(value)) checkScope(workspaceId, v, child, response);
    }
}

const lastClone = new WeakMap();

/** Node before 22.21, and 23.0 to 24.6, cancels the body of the original when its last clone is garbage-collected. So the original keeps it. */
function keptClone(original) {
    const clone = original.clone();
    lastClone.set(original, clone);
    return clone;
}

async function expenseForm(request, tail, query) {
    const update = request.method === "PUT" && tail.length === 2 && identifier.test(tail[1]);
    if (tail[0] !== "expenses" || query.size || !(update || (request.method === "POST" && tail.length === 1))) outside();
    const keys = new Set(["amount", "billable", "categoryId", "userId", "notes", "date"]);
    if (update) keys.add("changeFields");
    const form = await keptClone(request).formData().catch(outside);
    for (const [key, value] of form) if (typeof value !== "string" || !keys.delete(key)) outside();
    const { amount, billable, categoryId, userId, notes, date, changeFields } = Object.fromEntries(form);
    if (keys.size || amount !== "1" || billable !== "false" || !identifier.test(categoryId) || !identifier.test(userId) ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString() !== date.slice(0, -1) + ".000Z" ||
        !/^zz-sdk-test-\d{17}-(owner|team-manager|project-manager|member)-(self|other)(-edit)?$/.test(notes) ||
        (update && changeFields !== "NOTES")) outside();
    return { amount: 1, billable: false, categoryId, userId, date, ...(update && { changeFields }), notes };
}

const digest = (value) => createHash("sha256").update(value).digest("hex");

async function inspect(input, init, workspaceId) {
    let request;
    try {
        request = new Request(input, { ...init, redirect: "error" });
    } catch {
        throw new TypeError("Invalid cassette request.");
    }
    const { path, query, tail } = routeOf(request, workspaceId);
    for (const [key, value] of query) checkScope(workspaceId, value, key);
    let body;
    const type = request.headers.get("content-type") ?? "";
    if (/^multipart\//i.test(type)) {
        if (!/^multipart\/form-data;/i.test(type) || !request.body) outside();
        const { notes, ...expense } = await expenseForm(request, tail, query);
        return { request, path, query, body: expense, notes };
    } else if (request.body) {
        try {
            body = await keptClone(request).json();
        } catch {
            throw new TypeError("Cassettes only support JSON request bodies.");
        }
        checkScope(workspaceId, body);
    }
    const addItem = request.method === "POST" && tail.length === 3 && tail[0] === "invoices" &&
        identifier.test(tail[1]) && tail[2] === "items";
    return { request, path, query, body, addItem };
}

function projectBody(call, clean) {
    const body = clean(call.body);
    if (call.notes !== undefined) {
        body.categoryId = clean(call.body.categoryId);
        if (call.body.changeFields) body.changeFields = "NOTES";
        body.notesSha256 = digest(call.notes);
    }
    if (call.addItem && call.body?.unitPrice === 0 && call.body.quantity === 100) {
        body.unitPrice = 0;
        body.quantity = 100;
        if (call.body.applyTaxes === "NONE") body.applyTaxes = "NONE";
        if (call.body.itemType === "Service") body.itemType = "Service";
    }
    return body;
}

function hiddenValues(headers) {
    const hidden = new Set();
    for (const [name, value] of headers) {
        if (["content-type", "content-length", "last-page"].includes(name)) continue;
        hidden.add(value);
        if (/authorization|cookie/i.test(name)) {
            for (const part of value.split(/[\s;,=]+/)) if (part) hidden.add(part);
        }
    }
    return hidden;
}

function hideSensitive(hidden, value, key = "", sensitive = false) {
    const blocked = sensitive || /header|apikey|token|authorization|signature|cookie|secret|password|privatekey|email/.test(
        key.replace(/[^a-z0-9]/gi, "").toLowerCase(),
    );
    if (object(value) || Array.isArray(value)) {
        for (const [k, v] of Object.entries(value)) hideSensitive(hidden, v, k, blocked);
    } else if (blocked && typeof value === "string" && value) {
        hidden.add(value);
    }
}

function scrub(value, hidden) {
    if (Array.isArray(value)) return value.map((item) => scrub(item, hidden));
    if (object(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v, hidden)]));
    if (typeof value === "string") {
        for (const secret of hidden) {
            if (secret === value || (secret.length >= minRedactedSecretLength && value.includes(secret))) return "redacted";
        }
    }
    return value;
}

function metadata(options) {
    const result = {};
    for (const [key, values] of Object.entries({
        role: ["owner", "team_manager", "project_manager", "member"],
        plan: ["FREE", "TRIAL", "BASIC", "STANDARD", "PRO", "ENTERPRISE", "unknown"],
    })) {
        if (options[key] === undefined) continue;
        if (!values.includes(options[key])) throw new TypeError("Unknown cassette metadata.");
        result[key] = options[key];
    }
    return result;
}

/** Only an explicitly injected transport can perform I/O. Responses remain readable by the caller. */
export function createRecorder(options) {
    const { workspaceId, fetch: transport, feature = "testkit" } = options;
    if (typeof transport !== "function") throw new TypeError("An explicit fetch transport is required.");
    if (!["capabilities", "intent", "plan", "testkit", "sync", "reports", "domain"].includes(feature)) {
        throw new TypeError("Unknown cassette feature.");
    }
    const { clean, path, query } = projectEvidence(workspaceId, { reports: true });
    const context = metadata(options);
    const workspaceIdSha256 = digest(workspaceId);
    const rows = [];
    let busy = false;
    async function record(input, init) {
        if (busy) throw new Error("Record one cassette request at a time.");
        busy = true;
        try {
            const call = await inspect(input, init, workspaceId);
            const hidden = hiddenValues(call.request.headers);
            if (call.notes !== undefined) hidden.add(call.notes);
            for (const [k, value] of call.query) hideSensitive(hidden, value, k);
            hideSensitive(hidden, call.body);
            const request = { path: path(call.path), query: scrub(query(call.query), hidden) };
            if (call.body !== undefined) request.body = scrub(projectBody(call, clean), hidden);
            const row = { ...context, method: call.request.method, request, status: null, response: null };
            rows.push(row);
            let response;
            try {
                response = await transport(call.request);
                if (!(response instanceof Response) || response.redirected) throw new Error();
            } catch {
                throw new TypeError("Cassette transport failed.");
            }
            const data = await keptClone(response).json().catch(() => null);
            checkScope(workspaceId, data, "", true);
            if (call.path === "/workspaces/" + workspaceId && data?.id !== undefined && data.id !== workspaceId) outside();
            row.status = response.status;
            const last = response.headers.get("Last-Page")?.trim().toLowerCase();
            if (last === "true" || last === "false") row.lastPage = last === "true";
            for (const value of hiddenValues(response.headers)) hidden.add(value);
            hideSensitive(hidden, data);
            if (response.ok) {
                const projected = clean(data);
                if (call.notes !== undefined && typeof data?.categoryId === "string" && identifier.test(data.categoryId)) {
                    projected.categoryId = clean(data.categoryId);
                }
                row.response = scrub(projected, hidden);
            }
            else if (Number.isSafeInteger(data?.code)) row.response = { code: data.code };
            return response;
        } finally {
            busy = false;
        }
    }
    return {
        fetch: record,
        cassette() {
            if (busy) throw new Error("Await the active cassette request first.");
            return { schemaVersion: 1, workspaceIdSha256, feature, rows: structuredClone(rows) };
        },
    };
}

function invalid() {
    throw new TypeError("Invalid or unsupported Clockify cassette.");
}

function legacyRow(cassette) {
    if (!object(cassette.request)) invalid();
    const { workspaceId, ...input } = cassette.request;
    checkWorkspace(workspaceId);
    const path = "/workspaces/" + workspaceId;
    const row = { method: "GET", status: 200, response: cassette.response };
    switch (cassette.operationId) {
        case "getWorkspaceProjects": {
            const query = Object.fromEntries(Object.entries(input).map(([k, v]) => [k, String(v)]));
            return { ...row, request: { path: path + "/projects", query } };
        }
        case "getInvoice":
            if (!identifier.test(input.invoiceId)) invalid();
            return { ...row, request: { path: path + "/invoices/" + input.invoiceId, query: {} } };
        case "getTimeOffRequests":
            return { ...row, method: "POST", request: { path: path + "/time-off/requests", query: {}, body: input } };
        default:
            return invalid();
    }
}

function workspaceAlias(value, from, to) {
    if (from === to) return value;
    if (value === from) return to;
    if (Array.isArray(value)) return value.map((v) => workspaceAlias(v, from, to));
    if (!object(value)) return value;
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, workspaceAlias(v, from, to)]));
}

function readRows(cassette) {
    if (!object(cassette)) invalid();
    let rows;
    if ("rows" in cassette || "schemaVersion" in cassette) {
        if (cassette.schemaVersion !== 1 || !Array.isArray(cassette.rows)) invalid();
        rows = cassette.rows;
    } else {
        rows = [legacyRow(cassette)];
    }
    const recordedWorkspace = rows[0]?.request?.path?.split("/")?.[2] ?? placeholder;
    checkWorkspace(recordedWorkspace);
    const root = "/workspaces/" + recordedWorkspace;
    for (const row of rows) {
        const path = row?.request?.path;
        if (!object(row) || typeof path !== "string" || (path !== root && !path.startsWith(root + "/")) ||
            !object(row.request.query) || !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(row.method) ||
            !Object.hasOwn(row, "response") || row.response === undefined ||
            (row.lastPage !== undefined && typeof row.lastPage !== "boolean") ||
            (row.status === null ? row.response !== null : !Number.isInteger(row.status) || row.status < 200 || row.status > 599)) {
            invalid();
        }
    }
    return { rows: structuredClone(rows), recordedWorkspace };
}

function replayBody(call, row) {
    if (call.notes !== undefined) {
        const op = call.request.method === "POST" ? "createExpense" : "updateExpense";
        if (row.operationId === op && !row.request.body?.notesSha256) return call.body;
        return { ...call.body, notesSha256: digest(call.notes) };
    }
    if (call.addItem && row.operationId === "addInvoiceItem" && call.body?.unitPrice === 0 && call.body.quantity === 100) {
        const body = { ...call.body };
        if (body.applyTaxes === "NONE" && !row.request.body?.applyTaxes) delete body.applyTaxes;
        if (body.itemType === "Service" && !row.request.body?.itemType) delete body.itemType;
        return body;
    }
    return call.body;
}

/** Replay the exact projected requests in order. A mismatch never advances the cursor or reaches a transport. */
export function createReplay(cassette, options = {}) {
    const { rows, recordedWorkspace } = readRows(cassette);
    const { workspaceId = recordedWorkspace } = options;
    checkWorkspace(workspaceId);
    let index = 0;
    let busy = false;
    async function replay(input, init) {
        if (busy) throw new Error("Replay one cassette request at a time.");
        const row = rows[index];
        if (!row) throw new Error("Cassette exhausted.");
        busy = true;
        try {
            const call = await inspect(input, init, workspaceId);
            const request = {
                path: call.path.replace("/workspaces/" + workspaceId, "/workspaces/" + recordedWorkspace),
                query: workspaceAlias(queryObject(call.query), workspaceId, recordedWorkspace),
            };
            if (call.body !== undefined) request.body = workspaceAlias(replayBody(call, row), workspaceId, recordedWorkspace);
            if (call.request.method !== row.method || (row.request.body?.notesSha256 && call.notes === undefined) ||
                !isDeepStrictEqual(request, row.request)) {
                throw new Error("Cassette request mismatch at row " + (index + 1) + ".");
            }
            index++;
            if (row.status === null) throw new TypeError("Recorded transport failure.");
            const headers = new Headers();
            if (row.lastPage !== undefined) headers.set("Last-Page", String(row.lastPage));
            const response = { status: row.status, headers };
            if ([204, 205, 304].includes(row.status)) return new Response(null, response);
            return Response.json(workspaceAlias(row.response, recordedWorkspace, workspaceId), response);
        } finally {
            busy = false;
        }
    }
    return {
        fetch: replay,
        get remaining() { return rows.length - index; },
        assertDone() {
            if (index !== rows.length) throw new Error("Unconsumed cassette rows: " + (rows.length - index) + ".");
        },
    };
}
