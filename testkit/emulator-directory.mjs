// Reads and small writes that need only local state: user directories, holidays in a period,
// scheduling capacity, deprecated templates, expense and invoice lists, invoice items.
// Admission and the behaviour model decide the status; these handlers compute the body.
import { managesProjects } from "./emulator-administration.mjs";
import { administers, holdsRole } from "./emulator-controls.mjs";
import { find, instant, outside, text, unaccepted } from "./emulator-values.mjs";

const day = 86_400_000;
const only = (record, keys) => Object.keys(record).every(key => keys.includes(key));

const changeTables = { PROJECTS: "projects", TAGS: "tags", CLIENTS: "clients", TASKS: "tasks", TIME_ENTRY: "entries" };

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

/** The records of one change type that this twin created and still holds, as they are now. A seeded record has no creation time. */
function createdRecords(type, { journal, view }) {
    const table = changeTables[type];
    if (!table) return [];
    const at = (id, kind) => journal.findLast(row => row.table === table && row.id === id && row.kind === kind)?.at;
    const shown = time => time === undefined ? null : new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");
    return (view.read(table)).flatMap(({ id, ...record }) => {
        const createdAt = at(id, "created");
        // Recorded: a client carries its ID as _id here, and as id everywhere else.
        return createdAt === undefined ? [] : [{ createdAt, row: { auditMetadata: { updatedAt: shown(at(id, "updated")), createdAt: shown(createdAt) },
            documentCode: type, [type === "CLIENTS" ? "_id" : "id"]: id, ...record } }];
    });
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

const membershipStatus = (user, workspaceId) =>
    user.memberships?.find(row => row.membershipType === "WORKSPACE" && row.targetId === workspaceId)?.membershipStatus ?? user.status;
// The recorded profile of a person that nobody changed: 8 hours in seconds, Monday to Friday.
const defaultCapacity = 28_800;
const defaultWorkingDays = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY"];

/** Each date of the assignments inside a period with its hours, in order. A day that an assignment leaves out counts no hours. */
function assignedHours(assignments, { start, end }) {
    const hours = new Map();
    for (const row of assignments) {
        for (const date of days(row.period.start, row.period.end)) {
            if (date < start.slice(0, 10) || date > end.slice(0, 10)) continue;
            const works = !row.excludeDays?.some(day => day.date.slice(0, 10) === date);
            const { total = 0, works: known = false } = hours.get(date) ?? {};
            hours.set(date, { total: total + (works ? row.hoursPerDay ?? 0 : 0), works: works || known });
        }
    }
    return [...hours].map(([date, day]) => ({ date, ...day })).sort((a, b) => a.date < b.date ? -1 : 1);
}

/** The hours of one person on each assigned day of a period, as the two capacity reads answer them. */
function capacity(user, assignments, input, workspaceId) {
    const hours = assignedHours(assignments.filter(row => row.userId === user.id), input);
    const userStatus = membershipStatus(user, workspaceId);
    return { userId: user.id, workspaceId, userName: user.name ?? "", userImage: "", userStatus,
        capacityPerDay: hours.length ? defaultCapacity : null, workingDays: userStatus === "ACTIVE" ? defaultWorkingDays : null,
        totalHoursPerDay: hours.map(({ date, total }) => ({ date: date + "T00:00:00Z", totalHours: total })) };
}

/** One project's schedule: first each date of an assignment, then the dates between them. */
function projectTotals(project, assignments, input, state, workspaceId) {
    const hours = assignedHours(assignments.filter(row => row.projectId === project.id), input);
    const covered = hours.map(({ date }) => date);
    const between = hours.length ? days(covered[0], covered.at(-1)).filter(date => !covered.includes(date)) : [];
    return {
        workspaceId, projectId: project.id, projectName: project.name, projectColor: project.color ?? "",
        projectArchived: project.archived === true, clientName: find(state.clients, project.clientId)?.name ?? null,
        totalHours: hours.reduce((sum, { total }) => sum + total, 0),
        assignments: [...hours.map(({ date, works }) => ({ date: date + "T00:00:00Z", hasAssignment: works })),
            ...between.map(date => ({ date: date + "T00:00:00Z", hasAssignment: false }))],
        milestones: [], projectBillable: project.billable === true, taskId: null, taskName: null,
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
    const { state, workspaceId, userId, role, nextId, view, page } = ctx;
    if (action.startsWith("templateDeprecated.")) state.templates ??= [];
    const overlaps = (row, start, end) => Date.parse(row.period.end) >= Date.parse(start) && Date.parse(row.period.start) <= Date.parse(end);
    switch (action) {
        case "entityChangesExperimental.listCreated":
        case "entityChangesExperimental.listUpdated":
        case "entityChangesExperimental.listDeleted": {
            const types = [query.type].flat();
            const from = query.start === undefined ? -Infinity : Date.parse(query.start);
            const to = query.end === undefined ? Infinity : Date.parse(query.end);
            if (Number.isNaN(from)) return wants("query.start", "an instant");
            if (Number.isNaN(to)) return wants("query.end", "an instant");
            const size = Number(query.limit ?? 50), number = Number(query.page ?? 1);
            if (!Number.isSafeInteger(size) || size < 1) return wants("query.limit", whole);
            if (!Number.isSafeInteger(number) || number < 0) return wants("query.page", "a whole number from 0");
            // Every recorded list of updated or deleted records is empty: over four years of the developer workspace, and right
            // after an update and a delete (admin-domain-changes.json).
            if (action !== "entityChangesExperimental.listCreated") return [];
            if (types.some(type => !changeTables[type]) && !(to < ctx.journal.since)) {
                return outside("The twin follows new records of the types " + Object.keys(changeTables).join(", ") + " only. " +
                    "For another documented type it answers only a period that ends before the twin started.", "query.type");
            }
            const rows = types.flatMap(type => createdRecords(type, ctx)).filter(({ createdAt }) => createdAt >= from && createdAt <= to);
            if (rows.length && number < 1) return wants("query.page", whole);
            return rows.slice((number - 1) * size, number * size).map(({ row }) => row);
        }
        case "approvals.list": {
            const status = query.status;
            const rows = state.approvals.filter(row => (!status || status === "ALL" || row.status?.state === status) &&
                (administers(role) || holdsRole(role, "team_manager") || row.owner?.userId === userId));
            return sized(rows, query.page, query["page-size"], "query")?.map(row => ({ ...row, ...approvalAmounts(row, state) }));
        }
        case "users.filterWorkspaceUsers": {
            const known = ["page", "pageSize", "name", "email", "status", "includeRoles"];
            if (!only(body, known)) return unaccepted("body", body, known);
            const status = body.status ?? "ALL";
            let rows = state.users.filter(user => status === "ALL" || membershipStatus(user, workspaceId) === status);
            if (text(body.email)) rows = rows.filter(user => user.email?.includes(body.email));
            if (text(body.name)) rows = rows.filter(user => user.name?.toLowerCase().includes(body.name.toLowerCase()));
            // Page 0 and a page below it answer the first page, as recorded.
            return page(rows, false, { ...body, page: Math.max(1, Number(body.page ?? 1)) })?.map(user =>
                body.includeRoles === true ? { ...memberView(user), roles: user.roles ?? [] } : memberView(user));
        }
        case "users.findUserTeamManagers": {
            const rows = state.users.filter(user => user.id !== params.userId && user.status === "ACTIVE" &&
                user.roles?.some(binding => binding?.role === "TEAM_MANAGER" &&
                    (!Array.isArray(binding.entities) || binding.entities.some(item => item?.id === params.userId))));
            return page(rows)?.map(memberView);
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
            const answer = capacity(user, state.assignments, query, workspaceId);
            // Without an assigned day in the period the recorded reply is null, not an empty list of days.
            if (!answer.totalHoursPerDay.length) return page([]) && null;
            const rows = page(answer.totalHoursPerDay);
            if (rows && !rows.length) return outside("No recording shows a page of the days of one person past the last day.", "query.page");
            return rows && { ...answer, totalHoursPerDay: rows };
        }
        case "scheduling.getUsersCapacityFiltered": {
            const known = ["start", "end", "page", "pageSize", "userFilter", "statusFilter"];
            if (!only(body, known)) return unaccepted("body", body, known);
            if (!instant(body.start) || !instant(body.end)) return period(body, "body");
            const { userFilter: filter, statusFilter = "ALL" } = body;
            if (statusFilter !== "ALL" || (filter && (filter.contains !== "CONTAINS" || !Array.isArray(filter.ids) || ![undefined, "ALL", "ACTIVE"].includes(filter.status)))) {
                return outside("The twin filters this list only by user IDs, with userFilter.contains CONTAINS, userFilter.status ALL or ACTIVE and statusFilter ALL.",
                    statusFilter === "ALL" ? "body.userFilter" : "body.statusFilter");
            }
            // A project manager who manages a project reads the schedule of others, and gets no own row without an assigned day
            // (capabilities-access-20261213044300889.json rows 71 and 74, with a roster that names no project). One who manages no
            // project gets the own row, as a member does (reads-role-project-manager-nulls.json rows 34 and 44).
            if (holdsRole(role, "project_manager") && managesProjects({ role, seed: state, userId }) !== false) {
                return state.assignments.some(row => overlaps(row, body.start, body.end)) ?
                    outside("The hours of all people are recorded for a manager of a project only when nobody is assigned in the period.", "role") :
                    page([], false, body);
            }
            // Administrators see each person who has an assigned day. Another role sees the own row, also without such a day, and a
            // team manager the rows of the people it manages.
            const managed = holdsRole(role, "team_manager") ? find(state.users, userId)?.roles?.filter(row => row?.role === "TEAM_MANAGER")
                .flatMap(row => row.entities?.map(entity => entity.id) ?? []) ?? [] : [];
            const own = id => !administers(role) && id === userId;
            const people = state.users.filter(user => (administers(role) || own(user.id) || managed.includes(user.id)) &&
                (!filter || (filter.ids.includes(user.id) && (filter.status !== "ACTIVE" || membershipStatus(user, workspaceId) === "ACTIVE"))));
            return page(people.map(user => capacity(user, state.assignments, body, workspaceId))
                .filter(row => own(row.userId) || row.totalHoursPerDay.length), false, body);
        }
        case "scheduling.listPerProject":
        case "schedulingDeprecated.getProjectTotals": {
            const [input, at] = action === "scheduling.listPerProject" ? [body, "body"] : [query, "query"];
            if (!instant(input.start) || !instant(input.end)) return period(input, at);
            const known = ["start", "end", "page", ...at === "body" ? ["pageSize", "search", "statusFilter"] : ["page-size"]];
            if (!only(input, known)) return unaccepted(at, input, known);
            const { search, statusFilter = "ALL" } = input;
            if (statusFilter !== "ALL") return outside("The statusFilter of this list is recorded only as ALL.", "body.statusFilter");
            const named = search === undefined ? view.read("projects") : view.read("projects").filter(project => project.name.includes(search));
            if (search !== undefined && !named.some(project => project.name === search)) {
                return outside("The search of this list is recorded only with the whole name of a project.", "body.search");
            }
            const assignments = state.assignments.filter(row => overlaps(row, input.start, input.end));
            const projects = named.filter(project => assignments.some(row => row.projectId === project.id));
            return page(projects.map(project => projectTotals(project, assignments, input, state, workspaceId)), false, input);
        }
        case "scheduling.listOnProject": {
            if (!instant(query.start) || !instant(query.end)) return period(query, "query");
            const project = find(view.read("projects"), params.projectId);
            if (!project) return absent("projects");
            const assignments = state.assignments.filter(row => row.projectId === project.id && overlaps(row, query.start, query.end));
            return assignments.length ? projectTotals(project, assignments, query, state, workspaceId) : null;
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
            const wanted = query["user-id"];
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
