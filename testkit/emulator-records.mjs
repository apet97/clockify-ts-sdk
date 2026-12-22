import { entryReply, isoDuration, projectDuration } from "./entry-shapes.mjs";
import {
    accountStates, defaultAccounts, listInstant, measuredEntryBillable, measuredProjectBillable,
    measuredProjectVisibility, measuredReport, membershipStates, privateSummary,
} from "./emulator-admission.mjs";
import { administers } from "./emulator-controls.mjs";
import { report } from "./emulator-reports.mjs";
import { entriesInListWindow } from "./report-rows.mjs";
import { calendarAction, calendarRequest } from "./emulator-calendar.mjs";
import { projectControl, projectRateView } from "./emulator-project-controls.mjs";
import { memberProfile } from "./emulator-member-profiles.mjs";
import { assignment } from "./emulator-assignments.mjs";
import { unrecordedValue } from "./emulator-entry-rules.mjs";
import { expenseCategory } from "./emulator-categories.mjs";
import { draftInvoice } from "./emulator-invoices.mjs";
import { expense } from "./emulator-expenses.mjs";
import { prepareField } from "./emulator-fields.mjs";
import { timeOff } from "./emulator-timeoff.mjs";
import { directory } from "./emulator-directory.mjs";
import { PAGING } from "./emulator-behavior.generated.mjs";
import { outside, refused, unaccepted } from "./emulator-values.mjs";

const maxPageSize = 200;
const defaultPageSize = 50;
const timerSchemaDefault = 10;
const stamp = (instant) => new Date(instant).toISOString().replace(/\.\d{3}Z$/, "Z");
const only = (body, fields) => Object.keys(body).every((key) => fields.includes(key));
const find = (rows, id) => rows.find((row) => row.id === id);

// Reasons for a request that the twin has no answer for. Each returns undefined, as `outside` does.
const flag = "true or false";
const filled = "text that is not empty";
const absent = (table) => outside("The seed holds no record in " + table + " with this ID.", "seed." + table);
const wants = (field, form) => outside("The twin answers this request only when body." + field + " is " + form + ".", "body." + field);
const unfiltered = (key, table, form) => outside("The twin filters on " + key + " only when each seeded record holds it as " + form + ".", "seed." + table);
const inUse = (users, name) => outside("The twin deletes this record only when no seeded " + users + " refers to it.", "path." + name);
const nameHeld = () => outside("The twin writes a name only when no other seeded record of this kind holds it.", "body.name");
const noCurrency = () => outside("The workspace has no default currency.");
const unbuilt = () => outside("The twin holds no response or state change for this operation.");
const stateOnly = () => outside("The twin answers this operation from state only when decisions is \"model\".");
const ratesUnseen = () => outside("The twin cannot show the rates of a seeded project to this role.", "seed.projects");
const statusUnset = () => outside("A member's project and task replies need onlyAdminsSeeProjectStatus as true or false.",
    "settings.onlyAdminsSeeProjectStatus");
const badInstants = () => outside("The twin lists time entries only when each seeded entry holds its start and end as UTC instants.", "seed.entries");

function matching(rows, field, needle, table, exact = false) {
    if (needle === undefined) return rows;
    const compare = (text, term) => exact ? text === term : text.includes(term);
    const matches = [];
    for (const row of rows) {
        const value = row[field];
        if (value === null && field === "description") continue;
        if (typeof value !== "string" || value === "redacted") return unfiltered(field, table, "text that is not redacted");
        if (compare(value, needle)) matches.push(row);
        else if (compare(value.toLowerCase(), needle.toLowerCase())) {
            return outside("A seeded " + field + " matches this filter only in another letter case. The twin has no answer for that match.", "query." + field);
        }
    }
    return matches;
}

function listed(rows, query, table) {
    for (const [key, value] of [["archived", query.archived], ["billable", query.billable],
        ["template", query["is-template"]], ["public", query.access]]) {
        if (value === undefined) continue;
        if (rows.some(row => typeof row[key] !== "boolean")) return unfiltered(key, table, flag);
        rows = rows.filter(row => row[key] === (value === "true" || value === "PUBLIC"));
    }
    if (query["is-active"] !== undefined) {
        if (rows.some(row => !["ACTIVE", "DONE"].includes(row.status))) return unfiltered("status", table, "ACTIVE or DONE");
        rows = rows.filter(row => row.status === (query["is-active"] === "true" ? "ACTIVE" : "DONE"));
    }
    if (query["excluded-ids"]) rows = rows.filter(row => row.id !== query["excluded-ids"]);
    return matching(rows, "name", query.name, table, query["strict-name-search"] === "true");
}

function listedUsers(rows, query, page, workspaceId, modeled) {
    const accounts = query["account-statuses"] ? [query["account-statuses"]] : defaultAccounts;
    if (rows.some(row => !accountStates.includes(row.status))) return unfiltered("status", "users", "one of " + accountStates.join(", "));
    rows = rows.filter(row => accounts.includes(row.status));
    rows = matching(rows, "name", query.name, "users");
    if (!rows) return;
    rows = matching(rows, "email", query.email, "users");
    if (!rows) return;
    const selected = [];
    const filterMembership = query.status && query.status !== "ALL";
    for (const { memberships, roles, ...user } of rows) {
        if (filterMembership || query.memberships === "WORKSPACE") {
            const bindings = Array.isArray(memberships)
                ? memberships.filter(item => item?.membershipType === "WORKSPACE" && item.targetId === workspaceId) : [];
            if (bindings.length !== 1 || (bindings[0].userId !== undefined && bindings[0].userId !== user.id) ||
                !membershipStates.includes(bindings[0].membershipStatus)) {
                const filter = filterMembership ? "status" : "memberships";
                return refused("The twin cannot answer `" + filter + "` for the seeded users. " +
                    "Each user in the seed needs memberships with exactly one entry of membershipType WORKSPACE for this workspace " +
                    "(targetId) and a membershipStatus of " + membershipStates.join(", ") + ".", "query." + filter);
            }
            if (filterMembership && bindings[0].membershipStatus !== query.status) continue;
            if (query.memberships === "WORKSPACE") user.memberships = bindings;
        }
        if (query["include-roles"] === "true") {
            if (!Array.isArray(roles)) return outside("The twin answers include-roles only when each seeded user holds roles as a list.", "seed.users");
            user.roles = roles;
        }
        // Recorded lists carry custom field values and an empty membership list unless memberships are asked for.
        selected.push(modeled ? { customFields: [], memberships: [], ...user } : user);
    }
    if (selected.every(user => typeof user.email === "string" && user.email !== "redacted")) {
        selected.sort((a, b) => a.email < b.email ? -1 : a.email > b.email ? 1 : 0);
    } else if (!modeled && selected.length > Number(query["page-size"] ?? defaultPageSize)) {
        return outside("The twin orders users by email. A seeded user has no readable email, and the users do not fit on one page.", "seed.users");
    }
    return page(selected);
}

/** A new project from a template: its client, billability and members, plus the caller, with the name and visibility sent. */
function projectFromTemplate(body, { state, view, workspace, workspaceId, userId, nextId }, present) {
    const fields = ["name", "isPublic", "templateProjectId"];
    if (!only(body, fields)) return unaccepted("body", body, fields);
    if (typeof body.name !== "string" || !body.name.trim()) return wants("name", filled);
    if (typeof body.isPublic !== "boolean") return wants("isPublic", flag);
    const template = find(state.projects, body.templateProjectId);
    if (template?.template !== true || template.workspaceId !== workspaceId || typeof template.billable !== "boolean" ||
        !Array.isArray(template.memberships) || template.userGroups?.length) {
        return outside("The twin copies only a seeded template project of this workspace. " +
            "The template needs billable as true or false, a memberships list and no user groups.", "body.templateProjectId");
    }
    if (state.projects.some(row => row.name?.toLowerCase() === body.name.toLowerCase())) return nameHeld();
    const currency = workspace.currencies?.find(row => row.isDefault)?.code;
    if (!currency) return noCurrency();
    const blank = { hourlyRate: null, costRate: null };
    const memberships = template.memberships.map(({ userId: member, membershipStatus }) => ({ userId: member, membershipStatus, ...blank }));
    if (!memberships.some(row => row.userId === userId)) memberships.push({ userId, membershipStatus: "ACTIVE", ...blank });
    return () => {
        const record = { name: body.name, workspaceId, archived: false, public: body.isPublic, memberships,
            hourlyRate: { amount: 0, currency }, costRate: null, template: false, billable: template.billable,
            clientId: template.clientId ?? "", id: nextId(), duration: "PT0S" };
        view.write("projects", record.id, record);
        return present(record);
    };
}

function namedRecord({ table, verb, params, body, query, page, source, modeled }, ctx) {
    const { state, view, nextId, workspaceId, userId, hooks, role } = ctx;
    const tasks = table === "tasks";
    const projects = table === "projects";
    const id = params.taskId ?? params.projectId ?? params.tagId ?? params.clientId ?? params.groupId;
    const withDuration = (row) => ({ ...row, duration: projectDuration(row.id, view.totals("projects")) });
    const statusSetting = ctx.workspace.workspaceSettings.onlyAdminsSeeProjectStatus;
    const hidden = role === "member" && statusSetting === true;
    const missingStatus = role === "member" && (projects || tasks) && typeof statusSetting !== "boolean";
    const present = (row) => {
        const visible = projects ? projectRateView(row, ctx) : row;
        return visible && hidden && (projects || tasks) ? { ...visible, duration: null } : visible;
    };
    // Recorded client reads and creates name the currency; updates and deletes return its ID only.
    const coded = (row) => {
        if (table !== "clients" || !row || row.currencyId == null) return row;
        const code = ctx.workspace.currencies?.find(currency => currency.id === row.currencyId)?.code;
        return code ? { ...row, currencyCode: code } : row;
    };
    if (verb === "list") {
        let rows = view.read(table);
        if (projects && !administers(role)) rows = rows.filter((project) => project.public ||
            project.memberships?.some((m) => m.userId === userId && m.membershipStatus === "ACTIVE"));
        if (projects) {
            rows = rows.map((row) => present(withDuration(row)));
            if (rows.some(row => !row)) return ratesUnseen();
        }
        if (tasks) rows = rows.filter((task) => task.projectId === params.projectId)
            .map((task) => task.duration === "PT0S" ? { ...task, duration: null } : task);
        if (missingStatus && rows.length) return statusUnset();
        if (hidden && tasks && rows.length) {
            return outside("The twin lists tasks for a member only when onlyAdminsSeeProjectStatus is false or the list is empty.",
                "settings.onlyAdminsSeeProjectStatus");
        }
        rows = listed(rows, query, table);
        if (!rows) return;
        return page(rows)?.map(coded);
    }
    if (missingStatus) return statusUnset();
    if (verb === "get") {
        const row = find(view.read(table), id);
        return row ? coded(present(projects ? withDuration(row) : row)) ?? ratesUnseen() : ctx.notVisible;
    }
    const current = !tasks || params.taskId ? find(state[table], id) : undefined;
    if (projects && current && !present(current)) return ratesUnseen();
    if (verb === "delete" && current) {
        // Recorded deletes of an archived project succeed and take its tasks and assignments with it.
        const cascade = projects && current.archived === true;
        if (projects && !cascade && state.tasks.some(task => task.projectId === id)) {
            return outside("The twin deletes a project that has seeded tasks only when the project is archived.", "path.projectId");
        }
        if (projects || tasks) {
            const field = projects ? "projectId" : "taskId";
            if ([state.entries, ...(cascade ? [] : [state.assignments]), state.expenses].some(rows => rows.some(row => row[field] === id))) {
                return inUse("time entry, assignment or expense", field);
            }
        }
        if (cascade) return () => {
            for (const table of ["tasks", "assignments"]) {
                for (let i = state[table].length - 1; i >= 0; i--) if (state[table][i].projectId === id) state[table].splice(i, 1);
            }
            view.write(table, id, null);
            return present(current);
        };
        if (table === "clients" && [state.projects, state.invoices].some(rows => rows.some(row => row.clientId === id))) {
            return inUse("project or invoice", "clientId");
        }
        if (table === "tags" && state.entries.some(row => row.tagIds?.includes(id))) return inUse("time entry", "tagId");
        return () => {
            view.write(table, id, null);
            return projects ? present(current) : current;
        };
    }
    if (projects && verb === "createFromTemplate") return projectFromTemplate(body, ctx, present);
    if (verb !== "create" && verb !== "update") return verb === "delete" ? absent(table) : unbuilt();
    // Recorded cleanups archive a project with a PUT of {archived} alone: 200, and the DELETE that follows succeeds
    // (omissions-*.json, input-limits*.json rows cleanup.project-archive). The recorder kept only the reply's ID, so the
    // name stays as it was; the other fields follow the PUT rules below.
    if (projects && current && verb === "update" && only(body, ["archived"]) && typeof body.archived === "boolean" &&
        typeof current.name === "string") body = { ...body, name: current.name };
    const fields = tasks ? ["name", "status"] : projects ? ["name", "isPublic", "archived"] : ["name", "archived"];
    if (projects && !current && administers(role)) fields.push("billable", ...(modeled ? ["clientId", "hourlyRate", "costRate"] : []));
    // A new project's rates are an amount in the default currency, from a date; only the amount shows.
    const rate = (value) => value === undefined || (value !== null && typeof value === "object" && only(value, ["amount", "since"]) &&
        Number.isSafeInteger(value.amount) && value.amount >= 0 && (value.since === undefined || Number.isFinite(Date.parse(value.since))));
    if (projects && !current && !(rate(body.hourlyRate) && rate(body.costRate))) {
        return wants(rate(body.hourlyRate) ? "costRate" : "hourlyRate", "an object with a whole amount from 0 and an optional since date");
    }
    // A project PUT replaces every writable field: billable, client, color and note change as sent. A client must
    // exist (an empty one clears it), a color is a #RRGGBB hex and a note is text.
    if (projects && current) {
        fields.push("billable", "clientId", "color", "note");
        if (body.billable !== undefined && typeof body.billable !== "boolean") return wants("billable", flag);
        if (body.color !== undefined && !/^#[0-9A-Fa-f]{6}$/.test(body.color)) return wants("color", "a #RRGGBB color");
        if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return wants("note", "text or null");
    }
    if (projects && (modeled || current) && body.clientId != null && body.clientId !== "" &&
        find(state.clients, body.clientId)?.archived !== false) return wants("clientId", "a seeded client that is not archived");
    if (!only(body, fields)) return unaccepted("body", body, fields);
    if (typeof body.name !== "string" || !body.name.trim()) return wants("name", filled);
    if (body.archived !== undefined && typeof body.archived !== "boolean") return wants("archived", flag);
    if (body.isPublic !== undefined && typeof body.isPublic !== "boolean") return wants("isPublic", flag);
    if (body.status !== undefined && !["ACTIVE", "DONE"].includes(body.status)) return wants("status", "ACTIVE or DONE");
    // A create whose name an existing record holds in another case, or a project of another client holds, is accepted
    // (input-limits.json); an update's is unmeasured.
    if (state[table].some((row) => row.id !== current?.id && (!tasks || row.projectId === params.projectId) &&
        (current || !projects || (row.clientId || "") === (body.clientId || "")) &&
        (current ? row.name?.toLowerCase() === body.name.toLowerCase() : row.name === body.name))) return nameHeld();
    let visibility = body.isPublic;
    if (projects && visibility === undefined) {
        visibility = current ? false : measuredProjectVisibility(source, ctx.workspace.workspaceSettings.isProjectPublicByDefault);
        if (visibility === undefined) {
            return outside("Without isPublic, the twin needs a recording of the default visibility for this isProjectPublicByDefault value.",
                "settings.isProjectPublicByDefault");
        }
    }
    const record = { ...current, name: body.name };
    if (tasks) {
        record.projectId = params.projectId;
        record.status = body.status ?? current?.status ?? "ACTIVE";
        record.duration ??= "PT0S";
        record.billable ??= find(state.projects, params.projectId)?.billable;
        record.userGroupIds ??= [];
        record.hourlyRate ??= null;
        record.costRate ??= null;
        // Measured (reads-nulls.json): a task without an assignee answers assigneeId null.
        record.assigneeId ??= null;
    } else if (table === "groups") {
        record.workspaceId = workspaceId;
        record.userIds = [];
        record.teamManagers = [];
    } else {
        record.workspaceId = workspaceId;
        record.archived = body.archived ?? (table === "tags" ? false : Boolean(current?.archived));
        if (projects) {
            record.public = visibility;
            // A new project carries unset member rates. An admin's project shows a zero rate in the default
            // currency; recordings of other creators show a null rate, which is stored as seen.
            if (!current) {
                const currency = ctx.workspace.currencies?.find(row => row.isDefault)?.code;
                record.memberships = [{ userId, membershipStatus: "ACTIVE", hourlyRate: null, costRate: null }];
                if (!administers(role) && !modeled) record.hourlyRate = null;
                else if (currency) record.hourlyRate = { amount: body.hourlyRate?.amount ?? 0, currency };
                record.costRate = body.costRate && currency ? { amount: body.costRate.amount, currency } : null;
            }
            record.template ??= false;
            const setting = ctx.workspace.workspaceSettings.defaultBillableProjects;
            // Every measured default follows the workspace setting whatever the visibility, so model
            // decisions read an unmeasured visibility from the measured public one.
            record.billable = body.billable ?? (current ? false :
                measuredProjectBillable(role, body.isPublic, setting, ctx.recordedSettings) ??
                (modeled ? measuredProjectBillable(role, true, setting, ctx.recordedSettings) : undefined));
            if (record.billable === undefined) {
                return outside("Without billable, the twin needs a recording of the default for this role, visibility and defaultBillableProjects value.",
                    "settings.defaultBillableProjects");
            }
            const writes = modeled || current;
            if (writes && body.clientId !== undefined) record.clientId = body.clientId ?? "";
            if (writes && typeof body.color === "string") record.color = body.color;
            if (writes && body.note !== undefined) record.note = body.note ?? "";
            record.clientId ??= "";
            // Measured (reads-nulls.json): a new project answers these unset estimates as null.

        } else if (table === "clients" && !current) {
            const currency = ctx.workspace.currencies?.find(row => row.isDefault);
            if (currency?.id) record.currencyId = currency.id;
            // Measured (reads-nulls.json): omitted contact fields and ccEmails come back null.
            for (const key of ["email", "address", "note"]) record[key] = body[key] ?? null;
            record.ccEmails = body.ccEmails ?? null;
        }
    }
    return () => {
        record.id ??= nextId();
        if (projects) record.duration = projectDuration(record.id, state.entries);
        view.write(table, record.id, record);
        if (table === "tags" && verb === "create") hooks.newTag(record);
        if (verb !== "create") return present(record);
        const reply = coded(present(record));
        // Measured (reads-nulls.json): a new project answers its unset estimates as null.
        return projects && reply ? { timeEstimate: { estimate: "PT0S", type: "AUTO", resetOption: null, active: false, includeNonBillable: true },
            budgetEstimate: null, estimateReset: null, ...reply } : reply;
    };
}

/** Member, task and estimate writes from state: the stored rate is the amount in the default currency. */
function rateWrite(action, params, body, ctx) {
    const { state, view } = ctx;
    const project = find(state.projects, params.projectId);
    const currency = ctx.workspace.currencies?.find(row => row.isDefault)?.code;
    if (!project) return absent("projects");
    if (!currency) return noCurrency();
    const key = /Cost/.test(action) ? "costRate" : "hourlyRate";
    if (action === "projects.updateEstimate") {
        return () => {
            const updated = { ...project, ...(body.timeEstimate && { timeEstimate: body.timeEstimate }),
                ...(body.budgetEstimate && { budgetEstimate: body.budgetEstimate }) };
            view.write("projects", project.id, updated);
            return projectRateView(updated, ctx) ?? updated;
        };
    }
    if (typeof body.amount !== "number" || !Number.isFinite(body.amount)) return wants("amount", "a number");
    const rate = { amount: body.amount, currency };
    if (action.startsWith("tasks.")) {
        const task = find(state.tasks, params.taskId);
        if (!task || task.projectId !== project.id) return outside("The seed holds no task with this ID in this project.", "seed.tasks");
        return () => {
            const updated = { ...task, [key]: rate };
            view.write("tasks", task.id, updated);
            return updated;
        };
    }
    const memberships = Array.isArray(project.memberships) ? project.memberships : [];
    if (!memberships.some(row => row.userId === params.userId)) return outside("The seeded project has no member with this user ID.", "path.userId");
    return () => {
        const updated = { ...project, memberships: memberships.map(row => row.userId === params.userId ? { ...row, [key]: rate } : row) };
        view.write("projects", project.id, updated);
        return updated;
    };
}

function sharedReport({ verb, params, body, page }, { state, userId, workspaceId, nextId }) {
    const reports = state.sharedReports;
    if (verb === "list") {
        if (!reports.every(privateSummary)) {
            return outside("The twin lists shared reports only when each seeded one is a private SUMMARY report that names no viewers.", "seed.sharedReports");
        }
        const own = reports.filter((row) => row.userId === userId);
        const items = page(own.map(({ id, name, type, isPublic }) => ({
            id, name, type, isPublic, visibleToUsers: [], visibleToUserGroups: [],
        })));
        if (items) return { reports: items, count: own.length };
        return;
    }
    const index = reports.findIndex((row) => row.id === params.sharedReportId);
    if (verb === "delete" && index >= 0) return () => {
        reports.splice(index, 1);
        return null;
    };
    if (reports.some((row) => row.name === body.name)) {
        return outside("The twin writes a shared report only under a name that no seeded shared report holds.", "body.name");
    }
    if (verb === "update" && index >= 0) return () => {
        reports[index] = { ...reports[index], name: body.name, visibleToUsers: null, visibleToUserGroups: null };
        return reports[index];
    };
    if (verb !== "create") return verb === "update" || verb === "delete" ? absent("sharedReports") : unbuilt();
    return () => {
        const result = { id: nextId(), workspaceId, userId, name: body.name, type: "SUMMARY",
            isPublic: false, visibleToUsers: null, visibleToUserGroups: null };
        reports.push(result);
        return result;
    };
}

const rateSet = rate => rate != null && rate.amount !== 0;

/**
 * The rates an administrator reads on an entry (walk-001-entry-lists.json#rows/0 to 5): each rate is the project's, or the
 * member's in the workspace when the project has none (a zero rate counts as unset), and the hourly rate of an entry that
 * is not billable is zero. The member's rate on the project comes before both (entry-rules-2026-12-22.json#rows/380).
 */
function entryRates({ userId, projectId, taskId, billable }, { state, workspace }) {
    const currency = workspace.currencies?.find(row => row.isDefault);
    const project = find(state.projects, projectId);
    const client = state.clients.find(row => row.id === project?.clientId);
    const task = find(state.tasks, taskId);
    const member = rows => rows?.find(row => row.userId === userId);
    const levels = [member(project?.memberships), project, member(workspace.memberships)];
    const unmeasured = field => rateSet(task?.[field]) || (rateSet(workspace[field]) && !levels.some(row => rateSet(row?.[field])));
    if (!currency || (client?.currencyId && client.currencyId !== currency.id) || unmeasured("hourlyRate") || unmeasured("costRate") ||
        (levels.some(row => rateSet(row?.costRate)) && workspace.workspaceSettings.isCostRateActive !== true)) return {};
    const rate = (field, shown = true) => ({
        amount: shown ? levels.map(row => row?.[field]).find(rateSet)?.amount ?? 0 : 0, currency: currency.code });
    return { hourlyRate: rate("hourlyRate", billable), costRate: rate("costRate") };
}

/**
 * The field values of an entry as Clockify stores them on a write (entry-rules-2026-12-22.json, field.*): one for each
 * time-entry field of the workspace that is not inactive, with the value sent, the value held before, or the default of
 * the project or the workspace. A value for any other field is dropped. A field made later shows only after the next write.
 */
function fieldValues(timeEntryId, projectId, sent = [], held = [], { customFields = [] }) {
    const first = (rows, match) => rows?.find(row => match(row) && row.value !== undefined)?.value;
    return customFields.filter(field => field.entityType === "TIMEENTRY" && field.status !== "INACTIVE")
        .map(({ id, name, type, workspaceDefaultValue, projectDefaultValues }) => ({ customFieldId: id, timeEntryId,
            value: first(sent, row => row.customFieldId === id) ?? first(held, row => row.customFieldId === id) ??
                first(projectDefaultValues, row => row.projectId === projectId) ?? workspaceDefaultValue ?? null, name, type }));
}

function entries({ verb, params, body, query, page, headers, entity, source, fromTimer }, ctx) {
    const { state, view, nextId, workspaceId, userId, notVisible } = ctx;
    const { timeEntryId: id } = params;
    const settings = ctx.workspace.workspaceSettings;
    const locked = start => entity.locked === true || Date.parse(start) < Date.parse(settings.lockTimeEntries);
    const visible = view.read("entries");
    const masked = !administers(ctx.role) && settings.onlyAdminsSeeBillableRates === true;
    // Clockify keeps an entry written without a description as an empty one: a create and an update echo null, and
    // recorded reads, copies and bulk deletes show a string.
    const read = row => row?.description === null ? { ...row, description: "" } : row;
    const shown = row => entryReply(read(masked && row ? { ...row, hourlyRate: null, costRate: null } : row));
    if (verb === "get") return shown(find(visible, id)) ?? notVisible;
    if (verb === "listInProgress") {
        if (visible.some(row => !listInstant(row.timeInterval?.start) ||
            (row.timeInterval.end !== null && !listInstant(row.timeInterval.end)))) return badInstants();
        const timers = visible.filter(row => row.timeInterval.end === null);
        if (query["page-size"] === undefined && timers.length > timerSchemaDefault) {
            return outside("The twin lists more than " + timerSchemaDefault + " running timers only with a page-size in the request.", "query.page-size");
        }
        return page(timers)?.map(shown);
    }
    if (verb === "listForUser") {
        let rows = visible.filter((r) => r.userId === params.userId);
        if (rows.some(row => !listInstant(row.timeInterval?.start))) return badInstants();
        // Lists with in-progress=true hold the running timer on every page, also on page 0, and ignore every other filter
        // (walk-001-entry-lists.json#rows/6 to 12).
        if (query["in-progress"] === "true") {
            for (const [key, form] of [["page", /^\d+$/], ["page-size", /^[1-9]\d*$/]]) {
                if (query[key] !== undefined && !form.test(query[key])) {
                    return outside("The twin answers an in-progress list only with whole numbers for page and page-size.", "query." + key);
                }
            }
            if (rows.some(row => row.timeInterval.end !== null && !listInstant(row.timeInterval.end))) return badInstants();
            headers["Last-Page"] = "true";
            return rows.filter(row => row.timeInterval.end === null).map(shown);
        }
        for (const key of ["project", "task"]) {
            if (query[key] === undefined && query[key + "-required"] !== "true") continue;
            const field = key + "Id";
            if (rows.some(row => row[field] !== null && typeof row[field] !== "string")) return unfiltered(field, "entries", "text or null");
            rows = rows.filter(row => query[key] ? row[field] === query[key] : Boolean(row[field]));
        }
        if (query.tags) {
            if (rows.some(row => row.tagIds !== null && !Array.isArray(row.tagIds))) return unfiltered("tagIds", "entries", "a list or null");
            rows = rows.filter(row => row.tagIds?.includes(query.tags));
        }
        rows = matching(rows, "description", query.description, "entries");
        if (!rows) return;
        // The caller's zone reads the bounds, whoever is listed.
        const listed = entriesInListWindow(rows, query, find(state.users, userId)?.settings?.timeZone);
        if (listed.refused) return outside(...listed.refused);
        rows = listed.rows;
        rows.sort((a, b) => Date.parse(b.timeInterval.start) - Date.parse(a.timeInterval.start));
        return page(rows)?.map(shown);
    }
    if (verb === "getMultipleTimeEntries") return visible.filter((e) => body.timeEntryIds.includes(e.id)).map(shown);
    if (verb === "markInvoiced") return () => null;
    if (verb === "startTimer") {
        const updates = body.map(({ id: timeEntryId, ...input }) =>
            entries({ verb: "update", params: { timeEntryId }, body: { ...input, tagIds: input.tagIds ?? [] }, entity, fromTimer: true }, ctx));
        return updates.every(Boolean) ? () => updates.map(update => update()) : undefined;
    }
    const current = find(state.entries, id);
    if (verb === "delete") {
        if (!current) return absent("entries");
        return () => {
            const own = ctx.role === "owner" && current.userId === ctx.userId;
            view.write("entries", id, null, ctx.role, own ? "delete" : undefined);
            return null;
        };
    }
    if (verb === "deleteMany") {
        const rows = [query["time-entry-ids"]].flat().map((key) => find(state.entries, key));
        if (rows.some((r) => !r)) return outside("The seed holds no time entry for one of these IDs.", "query.time-entry-ids");
        return () => {
            for (const row of rows) view.write("entries", row.id, null);
            // Recorded replies show the deleted entries without their field values.
            return rows.map(row => ({ ...read(row), customFieldValues: [] }));
        };
    }
    if (verb === "duplicate") {
        if (!current) return absent("entries");
        return () => {
            const copy = { ...structuredClone(current), id: nextId() };
            copy.customFieldValues = copy.customFieldValues?.map(value => value.timeEntryId ? { ...value, timeEntryId: copy.id } : value);
            view.write("entries", copy.id, copy, ctx.role);
            return entryReply(read(copy));
        };
    }
    if (verb === "updateForUser") {
        const timer = state.entries.find((e) => e.userId === params.userId && e.timeInterval?.end === null);
        if (!timer) return outside("The seeded user has no running timer.", "path.userId");
        const { start } = timer.timeInterval;
        // The compact duration counts whole minutes: a stop after 65 seconds ends the entry 2 minutes after its start
        // (capabilities-sweep-compact-duration-core-20261214073807902.json#rows/427).
        const minutes = Math.ceil((Date.parse(stamp(body.end)) - Date.parse(start)) / 60_000);
        const end = settings.durationFormat === "COMPACT" ? stamp(Date.parse(start) + minutes * 60_000) : stamp(body.end);
        const zone = timer.timeInterval.timeZone;
        // Recorded stops (1,399 of 1,399 successful replies) answer a string description, also for a timer started without one.
        const updated = { ...timer, description: timer.description ?? "", isLocked: locked(start),
            timeInterval: { start, end, duration: isoDuration(start, end), ...(zone && { timeZone: zone }) } };
        return () => {
            view.write("entries", timer.id, updated);
            return entryReply(updated);
        };
    }
    if (!["create", "createForUser", "update"].includes(verb)) return unbuilt();
    const fields = ["start", "end", "type", "billable", "description", "projectId", "taskId", "tagIds", "customFields"];
    if (!only(body, fields)) return unaccepted("body", body, fields);
    if (body.start === null) return wants("start", "a UTC instant");
    if (unrecordedValue(body, state) && entity.customFieldSupplied !== true) {
        return outside("A field value is recorded only as text for a TXT field, a number for a NUMBER field and a boolean for a CHECKBOX field.", "body.customFields");
    }
    if (body.type != null && !["REGULAR", "BREAK"].includes(body.type)) return wants("type", "REGULAR or BREAK");
    if (body.description !== undefined && typeof body.description !== "string") return wants("description", "text");
    if (body.billable !== undefined && typeof body.billable !== "boolean") return wants("billable", flag);
    if (body.tagIds != null && (!Array.isArray(body.tagIds) || body.tagIds.some((key) => !find(state.tags, key)))) {
        return wants("tagIds", "a list of seeded tags");
    }
    if (body.taskId && find(state.tasks, body.taskId)?.projectId !== body.projectId) return wants("taskId", "a seeded task of the project in projectId");
    if (verb === "createForUser" && !find(state.users, params.userId)) return absent("users");
    const start = stamp(body.start);
    const end = body.end ? stamp(body.end) : null;
    // Where only administrators change the flag, a member's new entry is billable like its project and task (four recorded
    // manual entries, for example capabilities-spot-check-sweep-checks-20261216010821390.json#rows/16).
    const inherits = verb !== "update" && body.billable === undefined && ctx.role === "member" &&
        settings.onlyAdminsCanChangeBillableStatus === true && find(state.projects, body.projectId)?.billable === true;
    if (inherits && !(end && find(state.tasks, body.taskId)?.billable === true)) {
        return outside("Where only administrators change the billable flag, a member's entry on a billable project is recorded only with an end and a billable task.",
            "settings.onlyAdminsCanChangeBillableStatus");
    }
    // Recorded entry writes carry the caller's own zone, not the target user's.
    const timeZone = find(state.users, userId)?.settings?.timeZone;
    const record = {
        userId: current?.userId ?? params.userId ?? userId, workspaceId,
        description: body.description ?? null,
        // A PUT without billable keeps the entry's flag (for example omit-defaults-roles.json#rows/31, 54, 82 and 100).
        billable: measuredEntryBillable(source) ?? body.billable ?? current?.billable ?? inherits,
        type: body.type ?? current?.type ?? "REGULAR",
        projectId: body.projectId ?? null, taskId: body.taskId ?? null,
        tagIds: body.tagIds ?? (verb === "update" && administers(ctx.role) ? [] : null),
        timeInterval: { start, end, duration: end ? isoDuration(start, end) : null, ...(timeZone && { timeZone }) },
        isLocked: end !== null && locked(start),
    };
    Object.assign(record, entryRates(record, ctx));
    // A new timer ends the user's running one at the current second.
    const running = verb !== "update" && end === null ?
        state.entries.find(row => row.userId === record.userId && row.timeInterval?.end === null) : undefined;
    const ended = running && stamp(ctx.now());
    if (running && settings.durationFormat === "COMPACT") {
        return outside("No recording replaces a running timer where durations show whole minutes.", "settings.durationFormat");
    }
    if (running && Date.parse(running.timeInterval.start) > Date.parse(ended)) {
        return outside("A new timer ends the running one now, and the running one starts after the twin's clock. Advance the clock past its start.",
            "seed.entries");
    }
    return () => {
        record.id = current?.id ?? nextId();
        record.customFieldValues = fieldValues(record.id, record.projectId, body.customFields, current?.customFieldValues, state);
        if (running) {
            const { start: began } = running.timeInterval;
            view.write("entries", running.id, { ...running, timeInterval: { ...running.timeInterval, end: ended, duration: isoDuration(began, ended) } });
        }
        const own = ctx.role === "owner" && verb === "create" && record.userId === ctx.userId;
        view.write("entries", record.id, record, ctx.role, own ? "create" : undefined);
        // An update reply reports both statuses as UNSUBMITTED; a later read of the same entry reports null.
        return verb === "update" && !fromTimer ?
            { ...entryReply(record), approvalStatus: "UNSUBMITTED", detailedApprovalStatus: "UNSUBMITTED" } : entryReply(record);
    };
}

/** Prepare a read result or a commit without allocating IDs or changing state. Unsupported requests return undefined. */
export function prepareRequest(route, request, prediction, ctx, headers, pageFault = "none") {
    const { params, action } = route;
    const [table, verb] = action.split(".");
    const { body = {}, query = {} } = request;
    const { state, hooks, workspace } = ctx;
    if (verb === "get" && ["projects", "tasks", "timeEntries", "clients", "tags"].includes(table) &&
        Object.keys(query).length) return outside("The twin reads one record only without query parameters.", "query." + Object.keys(query)[0]);
    // A measured list keeps its own default and largest page size.
    const measured = PAGING.operations[action];
    function page(rows, zeroBased = false, at = query, limit = measured?.maxPageSize ?? maxPageSize) {
        const offset = Number(at.page ?? (zeroBased ? 0 : 1)) - (zeroBased ? 0 : 1);
        const size = Math.min(limit, Number(at["page-size"] ?? at.pageSize ?? at.size ?? measured?.defaultSize ?? defaultPageSize));
        if (!Number.isSafeInteger(offset) || offset < 0) return outside("The page number is not a whole number that the twin can page to.", "query.page");
        if (!Number.isSafeInteger(size) || size < 1) return outside("The page size is not a whole number from 1.", "query.page-size");
        if (pageFault === "skip-page") return [];
        const start = (pageFault === "repeat-page" ? offset - 1 : offset) * size;
        if (pageFault?.kind === "partial-page") {
            // A short page that still claims more: the rows it drops are not repeated on the next page.
            headers["Last-Page"] = "false";
            return rows.slice(start, start + Math.min(size - 1, pageFault.rows ?? Math.floor(size / 2)));
        }
        headers["Last-Page"] = String(start + size >= rows.length);
        return rows.slice(start, start + size);
    }
    const input = { table, verb, params, query, body, page, headers, entity: prediction.entity, source: prediction.httpSource ?? prediction.source };
    const modeled = ctx.environment?.decisions === "model";
    // With model decisions, families the recorded controls leave open are answered from state.
    const fromState = () => modeled ? directory(action, { ...request, params }, ctx) : undefined;
    if (table === "templateDeprecated") {
        const control = action === "templateDeprecated.getTemplates" ? projectControl(action, params, request, ctx) : undefined;
        const stated = control ?? (modeled ? fromState() : stateOnly());
        return stated === undefined ? unbuilt() : stated;
    }
    if (table === "projects" && ["updateTemplate", "setMembers", "updateMemberships"].includes(verb)) return projectControl(action, params, request, ctx);
    if (["timeOff", "balances", "balanceAssignment", "timeOffPolicies"].includes(table) && verb !== "list" || action === "timeOff.list") {
        const control = calendarAction(action) ? calendarRequest(action, params, request, ctx) : undefined;
        return control ?? (modeled ? timeOff(action, { ...request, params }, ctx) : stateOnly());
    }
    const stated = fromState();
    if (stated !== undefined) return stated;
    if (modeled && /^(projects\.updateUser(Hourly|Cost)Rate|tasks\.update(Billable|Cost)Rate|projects\.updateEstimate)$/.test(action)) {
        return rateWrite(action, params, body, ctx);
    }
    if (["clients", "tags", "projects", "tasks"].includes(table)) return namedRecord({ ...input, modeled }, ctx);
    if (table === "userGroups") return namedRecord({ ...input, table: "groups" }, ctx);
    if (calendarAction(action)) return calendarRequest(action, params, request, ctx);
    if (table === "memberProfiles" || action === "users.updateUserCustomFieldValue") return memberProfile(action, params, request, ctx);
    if (table === "reports") return report(input, ctx, measuredReport(input.source));
    if (table === "sharedReports") return sharedReport(input, ctx);
    if (table === "customFields") return prepareField(verb, params, request, ctx, input.entity);
    if (table === "scheduling") return assignment(input, ctx);
    if (table === "expenseCategories") return expenseCategory(input, ctx);
    if (table === "invoices" || table === "invoicePayments" || action === "invoiceItems.import") return draftInvoice(input, ctx);
    if (table === "expenses") return expense(input, ctx);
    if (table === "timeEntries") return entries(input, ctx);
    if (action === "webhooks.listForAddon") {
        // Measured live: an add-on with no registrations, or an unknown add-on ID, lists none and counts none.
        // Webhooks created through the API belong to no add-on. An installed test add-on's own list is unmeasured.
        if (ctx.addonInstalled) return outside("The twin lists the webhooks of an add-on only while no add-on is installed in it.");
        if (!/^[0-9a-f]{24}$/.test(params.addonId ?? "")) {
            return outside("The twin lists the webhooks of an add-on only for an addonId of 24 hexadecimal characters.", "path.addonId");
        }
        const rows = state.webhooks.filter(hook => hook.addonId === params.addonId);
        return { workspaceWebhookCount: rows.length, webhooks: rows };
    }
    if (table === "webhooks") return hooks.handle(verb, params, body, query, page, ctx.userId);
    switch (action) {
        case "workspaces.get": {
            // Recorded non-admin reads show no member cost rates, and no member billable rates when only admins see them.
            if (administers(ctx.role) || !Array.isArray(workspace.memberships)) return workspace;
            const billable = workspace.workspaceSettings?.onlyAdminsSeeBillableRates === true;
            return { ...workspace, memberships: workspace.memberships.map(row => ({ ...row, costRate: null,
                ...(billable && { hourlyRate: null }) })) };
        }
        case "workspaces.updateBillableRate":
        case "workspaces.updateCostRate":
        case "workspaces.updateUserHourlyRate":
        case "workspaces.updateUserCostRate": {
            // An administrator sets the workspace or one member's rate; the reply is the whole workspace.
            const field = /HourlyRate$|BillableRate$/.test(action) ? "hourlyRate" : "costRate";
            const currency = workspace.hourlyRate?.currency ?? workspace.costRate?.currency;
            if (!administers(ctx.role)) return outside("The twin sets a workspace rate only for the owner or an admin.", "role");
            if (!Number.isSafeInteger(body?.amount) || body.amount < 0) return wants("amount", "a whole number from 0");
            if (!currency) return outside("The workspace holds no rate with a currency.");
            if (body.currency !== undefined && body.currency !== currency) return wants("currency", "absent or " + currency);
            const member = params.userId === undefined ? undefined :
                workspace.memberships?.find(row => row.userId === params.userId);
            if (params.userId !== undefined && !member) return outside("The workspace has no member with this user ID.", "path.userId");
            return () => {
                const rate = { amount: body.amount, currency };
                if (member) member[field] = rate;
                else workspace[field] = rate;
                // Rate replies list no currencies, unlike a workspace read.
                return { ...workspace, currencies: [] };
            };
        }
        case "users.list": return listedUsers(state.users, query, page, ctx.workspaceId, modeled);
        case "holidays.list": return page(state.holidays);
        case "timeOffPolicies.list": {
            let rows = matching(state.policies, "name", query.name, "policies");
            if (!rows) return;
            if (query.status && query.status !== "ALL") {
                if (rows.some(row => typeof row.archived !== "boolean")) return unfiltered("archived", "policies", flag);
                rows = rows.filter(row => row.archived === (query.status === "ARCHIVED"));
            }
            return page(rows);
        }
    }
    return unbuilt();
}
