// Reads and small writes that need only local state: user directories, holidays in a period,
// scheduling capacity, deprecated templates, expense and invoice lists, invoice items.
// Admission and the behaviour model decide the status; these handlers compute the body.
import { administers, holdsRole } from "./emulator-controls.mjs";
import { find, instant, outside, text } from "./emulator-values.mjs";

const day = 86_400_000;

const changeTables = { PROJECTS: "projects", TAGS: "tags", CLIENTS: "clients", TASKS: "tasks", TIME_ENTRIES: "entries", TIME_ENTRY: "entries" };
// Documented change types the journal does not follow. Before the journal begins no type has a change to list.
const untrackedChanges = new Set(["APPROVAL_REQUESTS", "BALANCE", "CUSTOM_FIELDS", "HOLIDAYS", "INVOICES", "PTO_POLICY",
    "SCHEDULED_ASSIGNMENT", "TIME_ENTRY_CUSTOM_FIELD_VALUE", "TIME_ENTRY_RATE", "TIME_OFF_REQUEST", "USER", "USER_GROUPS"]);
const changeCodes = { projects: "PROJECT", tags: "TAG", clients: "CLIENT", tasks: "TASK", entries: "TIME_ENTRY" };

// Reasons for a request that state cannot answer. Each returns undefined, as `outside` does.
const absent = (table) => outside("The seed holds no record in " + table + " with this ID.", "seed." + table);
const noTemplate = () => outside("The twin holds no template with this ID.", "path.templateId");
const whole = "a whole number from 1";
const wants = (parameter, form) => outside("The twin answers this request only when " + parameter + " is " + form + ".", parameter);
const period = (input, at) => wants(at + (instant(input.start) ? ".end" : ".start"), "an instant");
const adminOnly = () => outside("The twin answers this operation from state only for the owner or an admin.", "role");

/** Billable and cost amounts of the entries an approval request covers. */
function approvalAmounts(row, state) {
    const start = Date.parse(row.dateRange?.start), end = Date.parse(row.dateRange?.end);
    let billableAmount = 0, costAmount = 0;
    for (const entry of state.entries) {
        const at = Date.parse(entry.timeInterval?.start), until = Date.parse(entry.timeInterval?.end);
        if (entry.userId !== row.owner?.userId || !(at >= start && at <= end) || !Number.isFinite(until)) continue;
        const hours = (until - at) / 3_600_000;
        if (entry.billable) billableAmount += Math.round(hours * (entry.hourlyRate?.amount ?? 0));
        costAmount += Math.round(hours * (entry.costRate?.amount ?? 0));
    }
    return { billableAmount, costAmount };
}

/** A workspace member as user lists show one. */
export function memberView(user) {
    const shown = Object.fromEntries(Object.entries(user).filter(([key]) => key !== "memberships" && key !== "roles"));
    return { customFields: [], ...shown, memberships: [] };
}

/** An invoice as item writes return it, without its item list. */
const invoiceView = invoice => Object.fromEntries(Object.entries(invoice).filter(([key]) => key !== "items"));

/** One page of rows, or undefined when the page or its size is not valid. Give `at` (query or body) where that refuses the request. */
function sized(rows, page, size, at) {
    const number = Number(page ?? 1), limit = Number(size ?? 50);
    if (!Number.isSafeInteger(number) || number < 1) return at && wants(at + ".page", whole);
    if (!Number.isSafeInteger(limit) || limit < 1) return at && wants(at + (at === "body" ? ".pageSize" : ".page-size"), whole);
    return rows.slice((number - 1) * limit, number * limit);
}

function days(start, end) {
    const from = Date.parse(start.slice(0, 10) + "T00:00:00Z"), to = Date.parse(end);
    const rows = [];
    for (let at = from; at <= to && rows.length < 366; at += day) rows.push(new Date(at).toISOString().slice(0, 10));
    return rows;
}

function capacity(user, assignments, start, end, workspaceId) {
    const dates = days(start, end);
    return {
        userId: user.id, userName: user.name ?? "", userImage: "", userStatus: user.status ?? "ACTIVE", workspaceId,
        capacityPerDay: 28_800, workingDays: "MONDAY,TUESDAY,WEDNESDAY,THURSDAY,FRIDAY",
        totalHoursPerDay: dates.map(date => ({ date, totalHours: assignments.filter(row => row.userId === user.id &&
            row.period.start.slice(0, 10) <= date && date <= row.period.end.slice(0, 10))
            .reduce((sum, row) => sum + (row.hoursPerDay ?? 0), 0) })),
    };
}

function projectTotals(project, assignments, start, end, state, workspaceId) {
    const rows = assignments.filter(row => row.projectId === project.id);
    const dates = days(start, end);
    return {
        projectId: project.id, projectName: project.name, projectArchived: project.archived === true,
        projectBillable: project.billable === true, projectColor: project.color ?? "",
        clientName: find(state.clients, project.clientId)?.name ?? "", taskId: null, taskName: null, workspaceId,
        milestones: [],
        assignments: dates.map(date => ({ date, hasAssignment: rows.some(row =>
            row.period.start.slice(0, 10) <= date && date <= row.period.end.slice(0, 10)) })),
        totalHours: rows.reduce((sum, row) => sum + (row.hoursPerDay ?? 0), 0),
    };
}

function template(body, userId, workspaceId, nextId) {
    const links = Array.isArray(body?.projectsAndTasks) ? body.projectsAndTasks : [];
    return { id: nextId(), name: body.name, userId, workspaceId,
        projectsAndTasks: links.map(link => ({ projectId: link.projectId, taskId: link.taskId ?? null })),
        weekStart: body.weekStart ?? null, entries: [] };
}

/** Compute a reply from local state. Undefined means the request is outside what state can answer. */
export function directory(action, { params, query = {}, body = {} }, ctx) {
    const { state, workspaceId, userId, role, nextId, view } = ctx;
    if (action.startsWith("templateDeprecated.")) state.templates ??= [];
    const overlaps = (row, start, end) => Date.parse(row.period.end) >= Date.parse(start) && Date.parse(row.period.start) <= Date.parse(end);
    switch (action) {
        case "entityChangesExperimental.listCreated":
        case "entityChangesExperimental.listUpdated":
        case "entityChangesExperimental.listDeleted": {
            const types = [query.type].flat();
            const tables = types.map(type => changeTables[type]);
            if (!ctx.journal) return outside("The twin keeps no change journal here.");
            if (!instant(query.start) || !instant(query.end)) return period(query, "query");
            const kind = action.slice("entityChangesExperimental.list".length).toLowerCase();
            const from = Date.parse(query.start), to = Date.parse(query.end);
            if (tables.some(table => !table)) {
                const known = types.every(type => changeTables[type] || untrackedChanges.has(type));
                if (!known || !(to < ctx.journal.since)) {
                    return outside("The twin follows changes of the types " + Object.keys(changeTables).join(", ") + " only. " +
                        "For another documented type it answers only a period that ends before the twin started.", "query.type");
                }
            }
            const rows = ctx.journal.filter(row => row.kind === kind && tables.includes(row.table) && row.at >= from && row.at <= to);
            const limit = Number(query.limit ?? 50);
            if (!Number.isSafeInteger(limit) || limit < 1) return wants("query.limit", whole);
            return rows.slice(0, limit).map(row => kind === "deleted" ? { id: row.id, deletedAt: new Date(row.at).toISOString(),
                documentCode: changeCodes[row.table], document: row.document } : row.document);
        }
        case "approvals.list": {
            const status = query.status;
            const rows = state.approvals.filter(row => (!status || status === "ALL" || row.status?.state === status) &&
                (administers(role) || holdsRole(role, "team_manager") || row.owner?.userId === userId));
            return sized(rows, query.page, query["page-size"], "query")?.map(row => ({ ...row, ...approvalAmounts(row, state) }));
        }
        case "users.filterWorkspaceUsers": {
            let rows = state.users.filter(user => (body.status ?? "ACTIVE") === "ALL" || user.status === (body.status ?? "ACTIVE"));
            if (text(body.email)) rows = rows.filter(user => user.email?.includes(body.email));
            if (text(body.name)) rows = rows.filter(user => user.name?.toLowerCase().includes(body.name.toLowerCase()));
            return sized(rows, body.page, body.pageSize, "body")?.map(memberView);
        }
        case "users.findUserTeamManagers": {
            if (!find(state.users, params.userId)) return absent("users");
            const rows = state.users.filter(user => user.id !== params.userId && user.status === "ACTIVE" &&
                user.roles?.some(binding => binding?.role === "TEAM_MANAGER" &&
                    (!Array.isArray(binding.entities) || binding.entities.some(item => item?.id === params.userId))));
            return sized(rows, query.page, query["page-size"], "query")?.map(memberView);
        }
        case "holidays.listInPeriod": {
            const target = query["assigned-to"] ?? userId;
            if (!instant(query.start) || !instant(query.end)) return period(query, "query");
            const groups = state.groups.filter(group => group.userIds?.includes(target)).map(group => group.id);
            return state.holidays.filter(row => (row.everyoneIncludingNew || row.userIds?.includes(target) ||
                row.userGroupIds?.some(id => groups.includes(id))) &&
                (!row.datePeriod || (row.datePeriod.endDate >= query.start.slice(0, 10) &&
                    row.datePeriod.startDate <= query.end.slice(0, 10))));
        }
        case "scheduling.getUserCapacity": {
            const user = find(state.users, params.userId);
            if (!user) return absent("users");
            if (!instant(query.start) || !instant(query.end)) return period(query, "query");
            return capacity(user, state.assignments.filter(row => overlaps(row, query.start, query.end)), query.start, query.end, workspaceId);
        }
        case "scheduling.getUsersCapacityFiltered": {
            if (!instant(body.start) || !instant(body.end)) return period(body, "body");
            const rows = state.users.filter(user => user.status === "ACTIVE");
            const assignments = state.assignments.filter(row => overlaps(row, body.start, body.end));
            return sized(rows, body.page, body.pageSize, "body")?.map(user => capacity(user, assignments, body.start, body.end, workspaceId));
        }
        case "scheduling.listPerProject":
        case "schedulingDeprecated.getProjectTotals": {
            const [input, at] = action === "scheduling.listPerProject" ? [body, "body"] : [query, "query"];
            if (!instant(input.start) || !instant(input.end)) return period(input, at);
            const assignments = state.assignments.filter(row => (administers(role) || row.userId === userId) &&
                overlaps(row, input.start, input.end));
            const projects = view.read("projects").filter(project => assignments.some(row => row.projectId === project.id));
            const rows = projects.map(project => projectTotals(project, assignments, input.start, input.end, state, workspaceId));
            return sized(rows, input.page, input.pageSize ?? input["page-size"], at);
        }
        case "templateDeprecated.getTemplates": {
            let rows = state.templates.filter(row => row.userId === userId);
            if (text(query.name)) rows = rows.filter(row => row.name.toLowerCase().includes(query.name.toLowerCase()));
            return sized(rows, query.page, query["page-size"], "query");
        }
        case "templateDeprecated.createMany": {
            if (!Array.isArray(body) || !body.length || body.some(item => !text(item?.name))) {
                return wants("body", "a list of one or more templates, each with a name");
            }
            return () => {
                const rows = body.map(item => template(item, userId, workspaceId, nextId));
                state.templates.push(...rows);
                return rows;
            };
        }
        case "templateDeprecated.getTemplate": return find(state.templates, params.templateId) ?? noTemplate();
        case "templateDeprecated.update": {
            const current = find(state.templates, params.templateId);
            if (!current) return noTemplate();
            return () => Object.assign(current, text(body.name) ? { name: body.name } : {});
        }
        case "templateDeprecated.delete1": {
            const current = find(state.templates, params.templateId);
            if (!current) return noTemplate();
            return () => {
                state.templates.splice(state.templates.indexOf(current), 1);
                return current;
            };
        }
        case "expenses.list": {
            // Measured (addon-user-tokens-expenses.json): without a user, an API key lists the caller's expenses and an
            // add-on token lists everybody's.
            const wanted = query["user-id"] ?? (ctx.addonToken ? undefined : userId);
            const rows = state.expenses.filter(row => (!wanted || row.userId === wanted) &&
                (administers(role) || holdsRole(role, "team_manager") || row.userId === userId));
            const page = sized(rows, query.page, query["page-size"], "query");
            return page && { expenses: page };
        }
        case "expenseReport.generateDetailedReportV1": {
            if (!instant(body.dateRangeStart) || !instant(body.dateRangeEnd)) {
                return wants("body.dateRange" + (instant(body.dateRangeStart) ? "End" : "Start"), "an instant");
            }
            const rows = state.expenses.filter(row => (administers(role) || row.userId === userId) &&
                (!row.date || (row.date >= body.dateRangeStart && row.date <= body.dateRangeEnd)));
            const codes = (ctx.workspace.currencies ?? []).map(row => row.code);
            const total = rows.reduce((sum, row) => sum + (Number(row.total) || 0), 0);
            return { totals: { _id: "", totalAmount: total, numOfCurrencies: codes.length,
                totalAmountByCurrency: rows.length ? [{ currency: codes[0], amount: total }] : [] } };
        }
        case "invoices.list":
            if (!administers(role)) return adminOnly();
            return { total: state.invoices.length, invoices: sized(state.invoices, query.page, query["page-size"]) ?? [] };
        case "invoices.filter": {
            if (!administers(role)) return adminOnly();
            const clients = Array.isArray(body.clients?.ids) && body.clients.ids.length ? body.clients.ids : undefined;
            const rows = state.invoices.filter(row => !clients || clients.includes(row.clientId));
            return { total: rows.length, invoices: sized(rows, body.page, body.pageSize) ?? [] };
        }
        case "invoiceSettings.get":
            if (!administers(role)) return adminOnly();
            return state.invoiceSettings ??= { defaults: { companyId: null, defaultImportExpenseType: "CATEGORY",
                defaultImportTimeType: "PROJECT", dueDays: 30, itemTypeId: null, notes: "", subject: "", tax: 0, tax2: 0,
                taxType: "SIMPLE" }, exportFields: {}, labels: {} };
        case "invoiceItems.create":
        case "invoiceItems.delete": {
            const invoice = find(state.invoices, params.invoiceId);
            if (!invoice) return absent("invoices");
            if (!administers(role)) return adminOnly();
            const items = invoice.items ??= [];
            const total = rows => rows.reduce((sum, item) => sum + Math.round((item.unitPrice ?? 0) * (item.quantity ?? 0) / 100), 0);
            if (action === "invoiceItems.create") {
                if (typeof body.quantity !== "number" || typeof body.unitPrice !== "number") {
                    return wants("body." + (typeof body.quantity === "number" ? "unitPrice" : "quantity"), "a number");
                }
                return () => {
                    items.push({ order: items.length + 1, description: body.description ?? "", quantity: body.quantity,
                        unitPrice: body.unitPrice, itemType: body.itemType ?? null });
                    invoice.amount = total(items);
                    return invoiceView(invoice);
                };
            }
            const order = Number(params.order);
            if (!Number.isSafeInteger(order) || order < 1 || order > items.length) return wants("path.order", "the position of an item of this invoice");
            return () => {
                items.splice(order - 1, 1);
                items.forEach((item, index) => { item.order = index + 1; });
                invoice.amount = total(items);
                return invoiceView(invoice);
            };
        }
    }
}
