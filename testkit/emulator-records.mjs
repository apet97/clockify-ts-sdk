
import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { broughtName } from "./emulator-input-limits.mjs";
import { entryReply, entryTime, isoDuration, projectColor, projectDuration } from "./entry-shapes.mjs";
import {
    accountRefusal, defaultAccounts, listInstant, measuredEntryBillable, measuredProjectBillable,
    measuredDefaultVisibility, measuredProjectVisibility, membershipStates,
} from "./emulator-admission.mjs";
import { administrationReads, administrationWrite } from "./emulator-administration.mjs";
import { approvalFields, fieldValues, recordedChange } from "./emulator-approval-records.mjs";
import { overdue } from "./emulator-automatic-entries.mjs";
import { administers, holdsRole, managesWork } from "./emulator-controls.mjs";
import { changedEntries } from "./emulator-entry-controls.mjs";
import { heldByInvoice, releaseEntry } from "./emulator-money.mjs";
import { reportKind } from "./emulator-report-rules.mjs";
import { report } from "./emulator-reports.mjs";
import { hydratedEntry } from "./emulator-entry-list.mjs";
import { sharedReport } from "./emulator-shared-reports.mjs";
import { entriesInListWindow } from "./report-rows.mjs";
import { projectControl, projectReply } from "./emulator-project-controls.mjs";
import {
    copiedProject, durationForm, estimatesAfter, hydratedProject, hydrationUnseen, isDuration, isManager, keepsAssignees, partsOf, projectEstimate, projectNameTaken, projectRows, shownParts, taskNameTaken,
    taskPlan, taskReply, taskRows, unshownPart, visibleProjects,
} from "./emulator-projects.mjs";
import { memberProfile } from "./emulator-member-profiles.mjs";
import { entryRates, lostRate, MEMBER_RATE, newRate, newTaskRate, PROJECT_RATE, workspaceMembers } from "./emulator-people-rules.mjs";
import { alphabetical, assignment } from "./emulator-assignments.mjs";
import { unrecordedValue } from "./emulator-entry-rules.mjs";
import { expenseCategory } from "./emulator-categories.mjs";
import { invoice } from "./emulator-invoices.mjs";
import { expense } from "./emulator-expenses.mjs";
import { fieldResult } from "./emulator-fields.mjs";
import { balanceRows, inPolicyOrder, readablePolicies, timeOffRequests } from "./emulator-timeoff.mjs";
import { approvalList } from "./emulator-approval-list.mjs";
import { directory, markFields, personView, rolesView } from "./emulator-directory.mjs";
import { entityRequest } from "./emulator-entities.mjs";
import { PAGING } from "./emulator-behavior.generated.mjs";
import { automatic, costRatesOff, only, outside, refused, storedName, unaccepted } from "./emulator-values.mjs";

const maxPageSize = 200;
const defaultPageSize = 50;
const timerSchemaDefault = 10;
// Page 0 is the first page of each list: 35 lists are recorded, and only the running timers refuse it (live-timers.json row 100). In these
// lists page -1 is the first page too (rows 5, 34, 63, 86, 32, 25, 24 and 41 of admin-domain-reads.json, probe-project-lists.json (two),
// live-project-details.json, live-approval-details.json, directory-clients.json, directory-tags.json and directory-user-groups.json). The file for the tags is
// held out, and no readable recording asks for that page of them.
const minusOneAlso = new Set(["users.list", "projects.list", "tasks.list", "timeEntries.listForUser", "approvals.list", "clients.list", "tags.list", "userGroups.list"]);
const stamp = (instant) => new Date(instant).toISOString().replace(/\.\d{3}Z$/, "Z");
const find = (rows, id) => rows.find((row) => row.id === id);
/** Whether a project is private and does not hold this person. */
const isClosedTo = (project, userId) => project && !project.public && !project.memberships?.some(row => row.userId === userId);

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
const statusUnset = () => outside("A member's project and task replies need onlyAdminsSeeProjectStatus as true or false.",
    "settings.onlyAdminsSeeProjectStatus");
const badInstants = () => outside("The twin lists time entries only when each seeded entry holds its start and end as UTC instants.", "seed.entries");

// The name filter of these lists ignores the letter case, and strict-name-search does not (probe-project-lists.json rows 38, 39, 59
// and 60).
const foldsNames = new Set(["projects", "tasks", "users"]);

function matching(rows, field, needle, table, exact = false, at = "query") {
    if (needle === undefined) return rows;
    const compare = (text, term) => exact ? text === term : text.includes(term);
    const matches = [];
    for (const row of rows) {
        const value = row[field];
        if (value === null && field === "description") continue;
        if (typeof value !== "string" || value === "redacted") return unfiltered(field, table, "text that is not redacted");
        if (compare(value, needle)) matches.push(row);
        else if (compare(value.toLowerCase(), needle.toLowerCase())) {
            if (foldsNames.has(table)) {
                if (!exact) matches.push(row);
                continue;
            }
            return outside("A seeded " + field + " matches this filter only in another letter case. The twin has no answer for that match.", at + "." + field);
        }
    }
    return matches;
}

function listed(rows, query, table) {
    for (const [key, value] of [["archived", query.archived], ["billable", query.billable],
        ["template", query["is-template"]]]) {
        if (value === undefined || value === "") continue;
        if (rows.some(row => typeof row[key] !== "boolean")) return unfiltered(key, table, flag);
        rows = rows.filter(row => row[key] === (value === "true"));
    }
    if (query["is-active"] !== undefined) {
        if (rows.some(row => !["ACTIVE", "DONE", "ALL"].includes(row.status))) return unfiltered("status", table, "ACTIVE, DONE or ALL");
        rows = rows.filter(row => row.status === (query["is-active"] === "true" ? "ACTIVE" : "DONE"));
    }
    return matching(rows, "name", query.name, table, query["strict-name-search"] === "true");
}

// The filter names the role of the owner OWNER, and the person holds it as WORKSPACE_OWN (live-roles.json row 17).
const holds = (user, role) => user.roles.some(binding => binding.role === role || (role === "OWNER" && binding.role === "WORKSPACE_OWN"));

/** The questions of the filter of people, under the names that the list gives them. An empty list asks nothing (live-people-filters.json rows 77 to 79). */
const asListQuery = ({ page, pageSize, name, email, status, memberships, includeRoles, roles, accountStatuses, sortColumn, sortOrder, userGroups }) => ({ page, "page-size": pageSize, groups: userGroups?.length ? userGroups : undefined,
    name, email, status, memberships, "include-roles": String(includeRoles === true), roles: roles?.length ? roles : undefined,
    "account-statuses": accountStatuses?.length ? accountStatuses : undefined, "sort-column": sortColumn, "sort-order": sortOrder });

/**
 * The people in the order that the request asks for (live-people-filters.json rows 59 to 76). People with the same value stand by their ID in
 * both directions, and nobody without a rate has a higher place than a rate of 0. ACCESS leaves the order of the IDs. An order without a column
 * sorts by the email (live-change-types.json rows 30 to 33, which is held out: no other recording shows it).
 */
function sortedPeople(rows, { "sort-column": column = "EMAIL", "sort-order": order }, workspaceId) {
    const rate = key => ({ memberships }) => (Array.isArray(memberships) ? memberships : [])
        .find(item => item?.membershipType === "WORKSPACE" && item.targetId === workspaceId)?.[key]?.amount ?? -1;
    const value = { EMAIL: row => row.email, ID: row => row.id, ACCESS: () => 0, HOURLYRATE: rate("hourlyRate"), COSTRATE: rate("costRate") }[column];
    const ascending = (a, b) => a < b ? -1 : a > b ? 1 : 0, direction = order === "DESCENDING" ? -1 : 1;
    return rows.toSorted((a, b) => direction * (column === "NAME" ? alphabetical(a.name, b.name) : ascending(value(a), value(b))) || ascending(a.id, b.id));
}

/**
 * The memberships of a person that a list joins. Clockify gives them in another order from call to call (live-people-filters.json rows 10 to 44),
 * so the one of the workspace is the last one here: code that takes the first one for it fails as it does there.
 */
function joinedMemberships(user, kinds, workspace, { projects, groups }) {
    const common = { hourlyRate: null, costRate: null, membershipStatus: "ACTIVE" };
    return [
        ...!kinds.includes("USERGROUP") ? [] : groups.filter(({ userIds }) => userIds?.includes(user.id))
            .map(({ id }) => ({ ...common, userId: user.id, targetId: id, membershipType: "USERGROUP" })),
        ...!kinds.includes("PROJECT") ? [] : projects.flatMap(({ id, memberships = [] }) => memberships.filter(({ userId }) => userId === user.id)
            .map(({ userId, hourlyRate = null, costRate = null, membershipStatus = "ACTIVE" }) =>
                ({ userId, hourlyRate, costRate, targetId: id, membershipType: "PROJECT", membershipStatus }))),
        ...!kinds.includes("WORKSPACE") ? [] : workspace,
    ];
}

/**
 * The people that a list (`at` is query) or a filter (body) asks for. Both answered the same question with the same rows
 * (live-roles.json rows 8 to 15, live-inactive-members.json rows 0 to 31).
 */
function listedUsers(query, at, paged, ctx, modeled, headers) {
    const { state, workspaceId } = ctx, accounts = query["account-statuses"] ? [query["account-statuses"]].flat() : defaultAccounts;
    const page = rows => paged(rows, false, query);
    const kinds = query.memberships === "ALL" ? ["WORKSPACE", "PROJECT", "USERGROUP"] : [query.memberships || "NONE"];
    let rows = state.users;
    const wrong = rows.find(row => accountRefusal(row, workspaceId));
    if (wrong) return refused(accountRefusal(wrong, workspaceId), at + ".status");
    rows = rows.filter(row => accounts.includes(row.status));
    if (query.roles) {
        if (rows.some(row => !Array.isArray(row.roles))) return unfiltered("roles", "users", "a list");
        rows = rows.filter(row => query.roles.some(role => holds(row, role)));
    }
    // The people of one group, and nobody for a group that does not exist (live-everyday-gaps.json rows 86 and 88).
    if (query.groups) rows = rows.filter(row => query.groups.some(id => find(state.groups, id)?.userIds?.includes(row.id)));
    rows = matching(rows, "name", query.name, "users", false, at);
    if (!rows) return;
    rows = matching(rows, "email", query.email, "users", false, at);
    if (!rows) return;
    const selected = [];
    const filterMembership = query.status && query.status !== "ALL";
    for (const row of rows) {
        const { memberships, roles } = row, user = personView(row, workspaceId, state);
        let bindings = [];
        if (filterMembership || kinds.includes("WORKSPACE")) {
            bindings = Array.isArray(memberships)
                ? memberships.filter(item => item?.membershipType === "WORKSPACE" && item.targetId === workspaceId) : [];
            if (bindings.length !== 1 || (bindings[0].userId !== undefined && bindings[0].userId !== user.id) ||
                !membershipStates.includes(bindings[0].membershipStatus)) {
                const filter = filterMembership ? "status" : "memberships";
                return refused("The twin cannot answer `" + filter + "` for the seeded users. " +
                    "Each user in the seed needs memberships with exactly one entry of membershipType WORKSPACE for this workspace " +
                    "(targetId) and a membershipStatus of " + membershipStates.join(", ") + ".", at + "." + filter);
            }
            if (filterMembership && bindings[0].membershipStatus !== query.status) continue;
        }
        user.memberships = joinedMemberships(user, kinds, bindings, state);
        // An administrator and a member see who is in a private project of others (live-people-filters.json rows 14, 15, 24 and 25).
        if (managesWork(ctx.role) && user.memberships.some(({ membershipType, targetId }) => membershipType === "PROJECT" && isClosedTo(find(state.projects, targetId), ctx.userId))) {
            return outside("No recording shows whether this role sees who is in a private project of others.", at + ".memberships");
        }
        // While only administrators see billable rates, the others get null for both rates, also in the own membership (live-people-rates.json
        // rows 2 to 9). Else a member and a team manager get both rates of everybody, also the cost rate (live-settings-rates.json rows 79, 80,
        // 112 and 113, for the membership of the workspace).
        const { onlyAdminsSeeBillableRates: hidden } = ctx.workspace.workspaceSettings ?? {};
        if (!administers(ctx.role) && hidden) user.memberships = user.memberships.map(binding => ({ ...binding, hourlyRate: null, costRate: null }));
        else if (!administers(ctx.role) && user.memberships.some(({ hourlyRate, costRate, membershipType }) => (hourlyRate || costRate) &&
            (hidden === undefined || membershipType !== "WORKSPACE" || holdsRole(ctx.role, "project_manager")))) {
            return outside("With onlyAdminsSeeBillableRates off, the rates are recorded for a member and a team manager, in the membership of the workspace.", at + ".memberships");
        }
        if (query["include-roles"] === "true") {
            if (!Array.isArray(roles)) return outside("The twin answers include-roles only when each seeded user holds roles as a list.", "seed.users");
            user.roles = rolesView(row, ctx);
        }
        selected.push(user);
    }
    const field = query["sort-column"] === "NAME" ? "name" : "email", places = new Map(sortedPeople(rows, query, workspaceId).map(({ id }, index) => [id, index]));
    if (!["EMAIL", "NAME"].includes(query["sort-column"] ?? "EMAIL") || selected.every(user => typeof user[field] === "string" && user[field] !== "redacted")) {
        selected.sort((a, b) => places.get(a.id) - places.get(b.id));
    } else if (!modeled && selected.length > Number(query["page-size"] ?? defaultPageSize)) {
        return outside("The twin orders users by " + field + ". A seeded user has no readable " + field + ", and the users do not fit on one page.", "seed.users");
    }
    const shown = page(selected);
    // The roles of a team manager are recorded (live-roles.json), and those of a project manager follow their form. A manager's role without entities has no
    // recorded form. The default of a field is recorded too, and an own value has the form of the reply to its write (reads-effect-e1-admin.json row 63).
    if (shown?.some(({ id, roles }) => roles?.some(({ role, entities }) => role === "PROJECT_MANAGER" || !entities) || find(state.memberProfiles, id)?.customFieldId)) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return shown;
}

/** A new project from a template: its client, billability and members, plus the caller, with the name and visibility sent. */
function projectFromTemplate(body, ctx, present) {
    const { state, workspaceId } = ctx;
    const fields = ["name", "isPublic", "templateProjectId", "clientId", "color"];
    if (!only(body, fields)) return unaccepted("body", body, fields);
    if (typeof body.name !== "string" || !body.name.trim()) return wants("name", filled);
    if (body.isPublic !== undefined && typeof body.isPublic !== "boolean") return wants("isPublic", flag);
    if (body.color !== undefined && !/^#[0-9A-Fa-f]{6}$/.test(body.color)) return wants("color", "a #RRGGBB color");
    if (body.clientId && find(state.clients, body.clientId)?.archived !== false) return wants("clientId", "a seeded client that is not archived");
    const template = find(state.projects, body.templateProjectId);
    if (template?.template !== true || template.workspaceId !== workspaceId || typeof template.billable !== "boolean" ||
        !Array.isArray(template.memberships) || template.userGroups?.length || template.timeEstimate?.active ||
        state.tasks.some(task => task.projectId === template.id && (task.hourlyRate || task.costRate))) {
        return outside("The twin copies only a seeded template project of this workspace. The template needs billable as true or false " +
            "and a memberships list, and no user groups, active time estimate or task rates.", "body.templateProjectId");
    }
    if (projectNameTaken(state, body.name, body.clientId)) return nameHeld();
    return copiedProject(template, body, ctx, present);
}

function namedRecord({ table, verb, params, body, query, page, headers, source, modeled }, ctx) {
    const { state, view, nextId, workspaceId, userId, role } = ctx;
    const tasks = table === "tasks";
    const projects = table === "projects";
    const id = params.taskId ?? params.projectId;
    const withDuration = (row) => tasks ? row : ({ ...row, duration: projectDuration(row.id, view.totals("projects")) });
    const statusSetting = ctx.workspace.workspaceSettings.onlyAdminsSeeProjectStatus;
    const hidden = role === "member" && statusSetting === true;
    const missingStatus = role === "member" && typeof statusSetting !== "boolean";
    const present = (row) => {
        const visible = projects ? projectReply(row, ctx) : tasks ? taskReply(row, ctx) : row;
        return visible && hidden ? { ...visible, duration: null } : visible;
    };
    const markTotals = (rows) => {
        if (rows?.some(row => view.emptied(row.id) === "inferred")) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    };
    if (verb === "list") {
        let rows = tasks ? taskRows(params.projectId, ctx, query) : view.read(table);
        if (!rows) return;
        if (projects) {
            rows = visibleProjects(rows, ctx).map(withDuration);
            if (!rows.every(present)) return;
        }
        if (missingStatus && rows.length) return statusUnset();
        if (hidden && tasks && rows.length) {
            return outside("The twin lists tasks for a member only when onlyAdminsSeeProjectStatus is false or the list is empty.",
                "settings.onlyAdminsSeeProjectStatus");
        }
        rows = listed(rows, query, table);
        if (projects && rows) rows = projectRows(rows, query, ctx, headers);
        if (!rows) return;
        let shown = page(rows);
        if (projects) shown = shown?.map(present);
        if (projects && shown && query.hydrated === "true") {
            shown = shown.map(row => hydratedProject(row, ctx));
            if (hydrationUnseen(shown, ctx)) return;
            markTotals(shown.flatMap(row => row.tasks));
        }
        if (tasks) markTotals(shown);
        return shown;
    }
    if (missingStatus) return statusUnset();
    if (verb === "get") {
        const row = find(view.read(table), id);
        const shown = row && present(withDuration(row));
        if (row && !shown) return;
        const hydrated = projects && row && query?.hydrated === "true";
        const full = hydrated ? hydratedProject(shown, ctx, query["custom-field-entity-type"] ?? "TIMEENTRY") : shown;
        if (hydrated && hydrationUnseen([full], ctx)) return;
        if (hydrated) markTotals(full.tasks);
        // The limits 0 and 5 were sent for a project with one expense and with none: both changed nothing.
        if (hydrated && full.expenses.length > Math.max(1, Number(query["expense-limit"] ?? Infinity))) return outside(
            "expense-limit is recorded only for a project with no more expenses than the limit. Record it for a project with more.", "query.expense-limit");
        return full ?? ctx.notVisible;
    }
    const current = !tasks || params.taskId ? find(state[table], id) : undefined;
    if (current && !present(current)) return;
    if (tasks && verb === "update" && keepsAssignees(params, body, { role, userId, settings: ctx.workspace.workspaceSettings, seed: state }) !== false) return;
    if (verb === "delete" && current) {
        // Recorded deletes of an archived project succeed and take its tasks and assignments with it.
        const cascade = projects && current.archived === true;
        if (projects && !cascade && state.tasks.some(task => task.projectId === id)) {
            return outside("The twin deletes a project that has seeded tasks only when the project is archived.", "path.projectId");
        }
        const field = projects ? "projectId" : "taskId";
        if ([...(cascade ? [] : [state.assignments]), state.expenses].some(rows => rows.some(row => row[field] === id))) {
            return inUse(cascade ? "expense" : "assignment or expense", field);
        }
        // The entries of a deleted project or task stay and lose it (probe-project-writes.json rows 31 to 35). That is no update of
        // the entry (live-change-links.json rows 38 and 43).
        const release = field => {
            for (const entry of state.entries.filter(row => row[field] === id)) view.writeUnlisted("entries", entry.id, { ...entry, [field]: null, taskId: null });
        };
        if (cascade) return () => {
            release("projectId");
            view.write(table, id, null);
            for (const table of ["tasks", "assignments"]) {
                for (const row of state[table].filter(row => row.projectId === id)) view.write(table, row.id, null);
            }
            return present({ ...current, duration: "PT0S" });
        };
        return () => {
            const shown = present(current);
            release(field);
            view.write(table, id, null);
            return shown;
        };
    }
    if (projects && verb === "createFromTemplate") return projectFromTemplate(body, ctx, present);
    if (verb !== "create" && verb !== "update") return verb === "delete" ? absent(table) : unbuilt();
    // A project PUT without a name keeps the name. The other fields follow the PUT rules below.
    if (projects && current && verb === "update" && body.name === undefined && typeof current.name === "string") {
        body = { ...body, name: current.name };
    }
    const write = table + "." + verb, fields = [...(tasks ? ["name", "status", "billable"] : ["name", "isPublic", "archived"]), ...shownParts(write, role, modeled, body, tasks ? current : undefined)];
    if (projects && administers(role)) fields.push("billable", "clientId", "hourlyRate", "costRate");
    else if (projects && current && isManager(role, state, userId, id)) fields.push("billable");
    const unshown = Object.keys(body).find(key => partsOf(write).includes(key) && !fields.includes(key));
    if (unshown) return unshownPart(write, unshown, role, body, tasks ? current : undefined);
    if (tasks) {
        for (const key of ["assigneeIds", "userGroupIds"]) if (body[key] !== undefined && !Array.isArray(body[key])) return wants(key, "a list of IDs");
        if (body.estimate !== undefined && !isDuration(body.estimate)) return wants("estimate", durationForm);
        if (body.budgetEstimate !== undefined && !Number.isSafeInteger(body.budgetEstimate)) return wants("budgetEstimate", "a whole amount");
        if (body.budgetEstimate !== undefined && !administers(role) && ctx.workspace.workspaceSettings.onlyAdminsSeeBillableRates === false) return wants("budgetEstimate", "left out while budgets show");
    }
    if (projects && !current && administers(role)) {
        const rows = (key, keys) => body[key] === undefined || (Array.isArray(body[key]) && body[key].every(row => only(row, keys)));
        if (body.estimate !== undefined && (body.estimate?.type !== "MANUAL" || !isDuration(body.estimate.estimate))) return wants("estimate", "of type MANUAL with " + durationForm);
        if (!rows("memberships", ["userId", "membershipStatus", "membershipType"]) || body.memberships?.some(row => !find(state.users, row.userId))) {
            return wants("memberships", "a list of seeded users without rates");
        }
        const names = rows("tasks", ["name"]) ? (body.tasks ?? []).map(row => row.name) : [undefined];
        if (names.some(name => typeof name !== "string" || !name || !broughtName(name) || inputLimitRefusal("tasks.create", { name })) ||
            new Set(names.map(storedName)).size !== names.length) return wants("tasks", "a list of different task names within the length limit, without spaces around them and without other white space in them");
    }
    // A project's rates are an amount in the default currency, from a date; only the amount shows. A fraction is cut off
    // (input-limits.json row 41, input-limits-more.json row 8).
    // A new project also takes the currency of the workspace in its rate (live-everyday-gaps.json rows 36 and 37), and an update takes includeApproved, which
    // changes nothing here (live-open-approved-week.json rows 24 to 35).
    const own = ctx.workspace.currencies?.find(row => row.isDefault)?.code;
    const rate = (value, named) => value === undefined || (value === null && current) || (only(value, ["amount", "since", ...(named ? ["currency"] : []), ...(current ? ["includeApproved"] : [])]) && [undefined, own].includes(value.currency) &&
        Number.isFinite(value.amount) && value.amount >= 0 && (value.since === undefined || Number.isFinite(Date.parse(value.since))) && [undefined, true, false].includes(value.includeApproved));
    if (projects && !(rate(body.hourlyRate, !current) && rate(body.costRate))) {
        return wants(rate(body.hourlyRate, !current) ? "costRate" : "hourlyRate", "an object with an amount from 0 and an optional since date" +
            (body.hourlyRate?.currency && !current ? ", in the currency of the workspace" : ", without a currency"));
    }
    if (projects && body.costRate && costRatesOff(ctx.workspace)) return outside(...costRatesOff(ctx.workspace));
    // A project PUT without billable or isPublic sets them to false, and keeps every other field it leaves out. A client
    // must exist (an empty one clears it), a color is a #RRGGBB hex and a note is text.
    if (projects && (current || administers(role))) {
        fields.push("color", "note");
        if (body.billable !== undefined && typeof body.billable !== "boolean") return wants("billable", flag);
        if (body.color !== undefined && !/^#[0-9A-Fa-f]{6}$/.test(body.color)) return wants("color", "a #RRGGBB color");
        if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return wants("note", "text or null");
    }
    const client = projects && body.clientId ? find(state.clients, body.clientId) : undefined;
    if (projects && body.clientId != null && body.clientId !== "" && client?.archived !== false && !(client?.archived && client.id === current?.clientId)) {
        return wants("clientId", "a seeded client that is not archived, or the client that the project has");
    }
    if (!only(body, fields)) return unaccepted("body", body, fields);
    if (typeof body.name !== "string" || !body.name.trim()) return wants("name", filled);
    if (body.archived !== undefined && typeof body.archived !== "boolean") return wants("archived", flag);
    if (body.isPublic !== undefined && typeof body.isPublic !== "boolean") return wants("isPublic", flag);
    if (body.status !== undefined && !["ACTIVE", "DONE", "ALL"].includes(body.status)) return wants("status", "ACTIVE, DONE or ALL");
    // Without task billability the workspace ignores a task's billable. With it, only requests without one are recorded.
    const ownBilling = ctx.workspace.workspaceSettings.taskBillableEnabled === true;
    if (tasks && ownBilling && body.billable !== undefined) return outside(
        "No recording writes a task with billable in the body while taskBillableEnabled is true.", "body.billable");
    // A create whose name an existing record holds in another case, or a project of another client holds, is accepted
    // (input-limits.json). So is a rename of a project or task (probe-project-lists.json row 69, probe-project-records.json row 21).
    const clientId = body.clientId === undefined ? current?.clientId : body.clientId, moved = projects && (clientId || "") !== (current?.clientId || "");
    if ((body.name !== current?.name || moved) && (tasks ? taskNameTaken(state, body.name, params.projectId, current) :
        projectNameTaken(state, body.name, clientId, current))) return nameHeld();
    let visibility = body.isPublic;
    if (projects && visibility === undefined) {
        const byDefault = ctx.workspace.workspaceSettings.isProjectPublicByDefault;
        visibility = current ? false : measuredProjectVisibility(source, byDefault) ?? measuredDefaultVisibility(byDefault);
        if (visibility === undefined) {
            return outside("Without isPublic, the twin needs a recording of the default visibility for this isProjectPublicByDefault value.",
                "settings.isProjectPublicByDefault");
        }
        // An update without it makes a public project private for the owner and an administrator (developer-walk-001-20261221210901542.json rows 1745 to 1748
        // and 312 to 315). No recording shows the project afterwards for its manager, and the twin takes the result of every measured role.
        if (current?.public && isManager(role, state, userId, id)) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    }
    const record = { ...current, name: body.name };
    if (tasks) {
        record.projectId = params.projectId;
        // A new task sent as ALL is ACTIVE; an update stores ALL.
        record.status = (!current && body.status === "ALL" ? undefined : body.status) ?? current?.status ?? "ACTIVE";
        record.billable ??= find(state.projects, params.projectId)?.billable;
        // An administrator's PUT without billable clears it where tasks have their own; another role's PUT keeps it. The owner's case is known only from validation
        // sessions of the model, such as capabilities-validation-sweep-holdout-b-entities-20261214115016695.json row 134, so they are no independent check of this
        // rule. No recording shows an admin.
        if (current && ownBilling && administers(role)) record.billable = false;
        record.hourlyRate ??= null;
        record.costRate ??= null;
        Object.assign(record, taskPlan(body, current, role));
    } else {
        record.workspaceId = workspaceId;
        record.archived = body.archived ?? Boolean(current?.archived);
        if (projects) {
            record.public = visibility;
            const currency = ctx.workspace.currencies?.find(row => row.isDefault)?.code;
            const amount = value => ({ amount: Math.trunc(value?.amount ?? 0), currency });
            // A new project carries unset member rates and a zero rate in the default currency, also where its creator reads
            // null (capabilities-sweep-baseline-20261213213822215.json rows 634 and 635).
            if (!current) {
                // The members of the body come before the creator, and its tasks are ACTIVE (probe-project-writes.json rows 22 to 24).
                record.memberships = [...new Set([...body.memberships?.map(row => row.userId) ?? [], userId])]
                    .map(member => ({ userId: member, membershipStatus: "ACTIVE", hourlyRate: null, costRate: null }));
                if (body.estimate) Object.assign(record, projectEstimate(body.estimate));
                if (currency) record.hourlyRate = amount(body.hourlyRate);
                record.costRate = body.costRate && currency ? amount(body.costRate) : null;
            } else {
                if (!currency && (body.hourlyRate || body.costRate)) return noCurrency();
                for (const key of ["hourlyRate", "costRate"]) if (body[key] !== undefined) record[key] = body[key] && amount(body[key]);
            }
            record.template ??= false;
            const setting = ctx.workspace.workspaceSettings.defaultBillableProjects;
            record.billable = body.billable ?? (current ? false : measuredProjectBillable(role, body.isPublic, setting, ctx.recordedSettings));
            // Every measured default follows the workspace setting whatever the visibility, so model
            // decisions read an unmeasured visibility from the measured public one.
            if (record.billable === undefined && modeled) {
                record.billable = measuredProjectBillable(role, true, setting, ctx.recordedSettings);
                headers["X-Clockify-Emulator-Decision"] = "model";
            }
            if (record.billable === undefined) {
                return outside("Without billable, the twin needs a recording of the default for this role, visibility and defaultBillableProjects value.",
                    "settings.defaultBillableProjects");
            }
            if (body.clientId !== undefined) record.clientId = body.clientId ?? "";
            if (typeof body.color === "string") record.color = body.color;
            if (body.note !== undefined) record.note = body.note ?? "";
            record.clientId ??= "";
        }
    }
    if (!present(record)) return;
    return () => {
        record.id ??= nextId();
        if (projects) Object.assign(record, { color: projectColor(record), duration: projectDuration(record.id, state.entries) });
        view.write(table, record.id, record);
        // An archived project keeps its totals (developer-walk-001-20261221210901542.json rows 1172 to 1182).
        if (projects && current && !record.archived) {
            const shown = body.isPublic !== undefined && body.isPublic !== current.public;
            if (shown || body.hourlyRate !== undefined || record.billable !== current.billable) view.countAnew(record.id, shown);
        }
        if (projects) for (const key of ["hourlyRate", "costRate"]) {
            if (body[key]) newRate(PROJECT_RATE, key, body[key].since, ctx, entry => entry.projectId === record.id);
        }
        if (projects) for (const task of body.tasks ?? []) {
            namedRecord({ table: "tasks", verb: "create", params: { projectId: record.id }, body: { ...task, name: storedName(task.name) }, query: {}, modeled }, ctx)();
        }
        return present(record);
    };
}

/** Member, task, estimate and template writes from state: a stored rate is the amount in the default currency. */
function rateWrite(action, params, body, ctx) {
    const { state, view } = ctx;
    const project = find(state.projects, params.projectId);
    const currency = ctx.workspace.currencies?.find(row => row.isDefault)?.code;
    if (!project) return absent("projects");
    if (!currency) return noCurrency();
    const key = /Cost/.test(action) ? "costRate" : "hourlyRate";
    const memberships = Array.isArray(project.memberships) ? project.memberships : [];
    const store = changes => {
        const left = changes.memberships ? memberships.map(row => row.userId).filter(id => !changes.memberships.some(row => row.userId === id)) : [];
        const names = ids => ids?.some(id => left.includes(id)), stay = ids => ids?.filter(id => !left.includes(id)) ?? [];
        const tasks = state.tasks.filter(row => row.projectId === project.id && (names(row.assigneeIds) || names(row.userGroupIds)));
        // An assignee who leaves a private project loses its tasks (probe-project-writes.json rows 19 and 20). In a public project the assignee
        // keeps them (live-change-links.json rows 25 and 30). Both people left with updateMemberships, the first with userGroups in the body and the
        // second without. That the kind of project decides is inferred, and so are the other bodies, setMembers and a group that leaves.
        const recorded = action === "projects.updateMemberships" && (project.public === true) === (body.userGroups === undefined);
        if (tasks.some(row => !recorded || names(row.userGroupIds))) ctx.headers["X-Clockify-Emulator-Evidence"] = "inferred";
        // The reply to a PUT counts the entries of the project. The replies to these writes do not: live-null-fields.json rows 66 to 75
        // against row 65. A write of the template flag is recorded only without entries.
        const updated = { ...project, ...changes }, reply = projectReply({ ...updated, duration: "PT0S" }, ctx);
        return reply && (() => {
            view.write("projects", project.id, updated);
            // Only a held-out recording shows that the loss is no update of the task (live-change-order.json row 69).
            if (project.public !== true) for (const task of tasks) view.writeUnlisted("tasks", task.id, { ...task, assigneeIds: stay(task.assigneeIds), userGroupIds: stay(task.userGroupIds) });
            return reply;
        });
    };
    if (action === "projects.updateEstimate") {
        const estimates = estimatesAfter(project, body, state);
        return estimates && store(estimates);
    }
    if (action === "projects.updateTemplate") {
        const unmarked = body.isTemplate === null && project.template === false; // live-project-writes.json row 175
        if (!only(body, ["isTemplate"]) || (!unmarked && !["undefined", "boolean", "string"].includes(typeof body.isTemplate))) {
            return wants("isTemplate", "true or false, or absent. null is recorded only for a project that is no template");
        }
        return store({ template: /^true$/i.test(body.isTemplate) });
    }
    if (["projects.setMembers", "projects.updateMemberships"].includes(action)) {
        // reads-effect-e1-admin.json rows 5 to 62: setMembers adds or removes, updateMemberships puts its list in place of the members.
        // An added group comes before an added user (probe-project-lists.json row 13). In a new list the users come first, and
        // remove takes groups too (probe-project-writes.json rows 19 and 10).
        const amount = value => value ? { amount: Math.trunc(value.amount ?? 0), currency } : null;
        const member = (id, rates = {}) => ({ userId: id, membershipStatus: "ACTIVE", hourlyRate: amount(rates.hourlyRate), costRate: amount(rates.costRate) });
        const listed = body.userGroups?.ids ?? [], seeded = id => find(state.groups ?? [], id);
        // One unknown group alone adds nobody, and the reply is 200 (live-project-writes.json row 65).
        const nobody = action === "projects.setMembers" && body.remove !== true && listed.length === 1 && !seeded(listed[0]) && /^[0-9a-f]{24}$/.test(listed[0]);
        if (!Array.isArray(listed) || !(nobody || listed.every(seeded))) return wants("userGroups", "a filter whose ids name seeded groups");
        const groups = nobody ? [] : listed;
        if (action === "projects.updateMemberships") {
            const rates = body.memberships.flatMap(row => [row.hourlyRate, row.costRate]).filter(value => value != null);
            if (!rates.every(value => Number.isFinite(value.amount))) return wants("memberships", "a list of users whose rates have a number as amount");
            if (body.memberships.some(row => row.costRate) && costRatesOff(ctx.workspace)) return outside(...costRatesOff(ctx.workspace));
            return store({ memberships: [...body.memberships.map(row => member(row.userId, row)), ...groups.map(id => member(id))] });
        }
        const named = [...groups, ...body.userIds ?? []];
        if (body.remove === true) return store({ memberships: memberships.filter(row => !named.includes(row.userId)) });
        const added = named.filter(id => !memberships.some(row => row.userId === id));
        return store({ memberships: [...memberships, ...added.map(id => member(id))] });
    }
    if (typeof body.amount !== "number" || !Number.isFinite(body.amount)) return wants("amount", "a number");
    const rate = { amount: Math.trunc(body.amount), currency };
    if (action.startsWith("tasks.")) {
        const task = find(state.tasks, params.taskId);
        if (!task || task.projectId !== project.id) return outside("The seed holds no task with this ID in this project.", "seed.tasks");
        const updated = { ...task, [key]: rate }, reply = taskReply(updated, ctx);
        return reply && (() => {
            view.write("tasks", task.id, updated);
            newTaskRate(updated, key, body.since, ctx);
            return reply;
        });
    }
    if (!memberships.some(row => row.userId === params.userId)) return outside("The seeded project has no member with this user ID.", "path.userId");
    const stored = store({ memberships: memberships.map(row => row.userId === params.userId ? { ...row, [key]: rate } : row) });
    return stored && (() => {
        const reply = stored();
        newRate(MEMBER_RATE, key, body.since, ctx, entry => entry.projectId === project.id && entry.userId === params.userId);
        return reply;
    });
}

/** The zone of an entry. Every whole recorded reply has one, so a seeded entry without it gets that of its person when it changes. */
const entryZone = ({ timeInterval, userId }, state) => timeInterval.timeZone ?? find(state.users, userId)?.settings?.timeZone;

/** A running entry that ends now, as a stop leaves it. */
function stoppedTimer(timer, end, state) {
    const start = stamp(timer.timeInterval.start), timeZone = entryZone(timer, state);
    // Recorded stops (1,399 of 1,399 successful replies) answer a string description, also for a timer started without one.
    return { ...timer, description: timer.description ?? "", isLocked: timer.isLocked === true,
        timeInterval: { start, end, duration: isoDuration(start, end), ...(timeZone && { timeZone }) } };
}

/**
 * The entries that the start of a timer ends, or undefined with the reason. Clockify ends the caller's running entry at the
 * time of the request, not at the start of the new one (entry-rules-2026-12-22.json, timer.first.read; webhook-log/entries.json).
 */
function endedByStart(verb, targetId, { state, workspace, now }) {
    const running = state.entries.filter(row => row.userId === targetId && row.timeInterval?.end === null);
    if (!running.length) return [];
    if (verb !== "create") return outside("No recording starts a timer for the user in the path while that user has a running entry.", "seed.entries");
    if (running.length > 1) return outside("A start is recorded while the caller has one running entry, not more.", "seed.entries");
    if (![undefined, "DEFAULT"].includes(workspace.workspaceSettings.timeTrackingMode)) {
        return outside("In timer-only mode, no recording starts a timer while the caller has a running entry.", "settings.timeTrackingMode");
    }
    if (workspace.workspaceSettings.durationFormat === "COMPACT") {
        return outside("No recording starts a timer while an entry runs where durations show whole minutes.", "settings.durationFormat");
    }
    if (state.customFields.some(field => field.entityType === "TIMEENTRY" && field.required)) {
        return outside("No recording starts a timer while an entry runs in a workspace with a required custom field.", "seed.customFields");
    }
    if (!(Date.parse(running[0].timeInterval.start) <= now())) {
        return outside("The caller's running entry starts after the twin's clock, so the start cannot stop it. Start timers at the time that now() gives, or set `now`.", "seed.entries");
    }
    return [stoppedTimer(running[0], stamp(now()), state)];
}

/**
 * The stored entries that a write changes, each with the person and the start that it gets, or with nothing for a deletion. A bulk edit comes back to
 * entries() for each of its entries.
 */
function changesOf(verb, params, { body, query }, state) {
    const rows = verb === "updateForUser" ? state.entries.filter(row => row.userId === params.userId && row.timeInterval?.end === null) :
        ["update", "markInvoiced", "delete", "deleteMany"].includes(verb) ? changedEntries("timeEntries." + verb, params, { body, query }).map(id => find(state.entries, id)) : [];
    return rows.filter(Boolean).map(row => [row, verb.startsWith("delete") ? undefined :
        { userId: row.userId, start: (verb === "update" && body.start) || row.timeInterval?.start }]);
}

function entries({ verb, params, body, query, page, headers, entity, source, fromTimer }, ctx) {
    const { state, view, nextId, workspaceId, userId, notVisible } = ctx;
    const { timeEntryId: id } = params;
    const settings = ctx.workspace.workspaceSettings;
    // The new start decides: an administrator's move out of the locked time unlocks the entry (live-settings-lock.json rows 125 and 129).
    const locked = start => settings.lockTimeEntries == null ? entity.locked === true : Date.parse(start) < Date.parse(settings.lockTimeEntries);
    const visible = view.read("entries");
    // A new entry and a copy have the caller's zone, not that of the person they are for.
    const callerZone = find(state.users, userId)?.settings?.timeZone;
    const masked = !administers(ctx.role) && settings.onlyAdminsSeeBillableRates === true;
    // Clockify keeps an entry written without a description as an empty one: a create and an update echo null, and
    // recorded reads, copies and bulk deletes show a string.
    // Every role sees an entry that starts before the lock date as locked, also one from before the lock was set (live-settings-lock.json rows
    // 41 to 49). An entry that still runs is not locked.
    const read = row => row && { ...row, ...(row.description === null && { description: "" }),
        ...(row.timeInterval?.end != null && locked(row.timeInterval.start) && { isLocked: true }) };
    // The reads show a field that is inactive in the workspace and visible on the entry's project, and the reply to the creation leaves it out
    // (live-project-details.json rows 75 to 86).
    const inactive = (state.customFields ?? []).filter(field => field.entityType === "TIMEENTRY" && field.status === "INACTIVE")
        .flatMap(field => (field.projectDefaultValues ?? []).filter(item => item.status === "VISIBLE").map(({ projectId, value }) => ({ ...field, projectId, value })));
    // The read of one entry shows the name that a field has now (live-change-links.json rows 17, 23 and 44). Between the new name and that read the
    // entry lost its tag, its task and its project (rows 31, 36 and 41), so the new name on an entry without such a change is inferred. No recording
    // that a rule may use lists or copies an entry or stops a timer after a new name: those replies keep the stored one. Each of them says `inferred`.
    const nameNow = item => item.name === undefined ? undefined : find(state.customFields ?? [], item.customFieldId)?.name ?? item.name;
    const renamed = row => row.customFieldValues?.some(item => nameNow(item) !== item.name);
    const noteRenamed = rows => { if (rows?.some(renamed)) headers["X-Clockify-Emulator-Evidence"] = "inferred"; };
    // The rules refuse the stop of a timer on an archived project in a workspace that needs a project. Nobody measured it in another one.
    const noteArchived = ([timer]) => { if (find(state.projects, timer?.projectId)?.archived) headers["X-Clockify-Emulator-Evidence"] = "inferred"; };
    const shown = rows => {
        const on = row => inactive.filter(field => field.projectId === row.projectId && !row.customFieldValues?.some(item => item.customFieldId === field.id));
        if (rows?.some(row => on(row).some(field => (field.value ?? field.workspaceDefaultValue ?? null) !== null))) {
            return outside("No recording shows an entry whose project has a default for a field that is inactive in the workspace.", "seed.customFields");
        }
        noteRenamed(rows);
        if (verb === "get") rows = rows?.map(row => renamed(row) ? { ...row, customFieldValues: row.customFieldValues.map(item => ({ ...item, name: nameNow(item) })) } : row);
        return rows?.map(row => entryReply(read({ ...row, ...(masked && { hourlyRate: null, costRate: null }), ...(on(row).length && { customFieldValues: [
            ...row.customFieldValues ?? [], ...on(row).map(({ id: customFieldId, name, type }) => ({ customFieldId, timeEntryId: row.id, value: null, name, type }))] }) })));
    };
    if (!recordedChange(changesOf(verb, params, { body, query }, state), state)) return;
    // Clockify calls an entry for a day off or a holiday locked, except in the plain list (live-time-off-entries.json rows 47, 48 and 53).
    const closed = reply => automatic(reply) ? { ...reply, isLocked: true } : reply;
    const hydrate = reply => {
        const full = hydratedEntry(reply, ctx);
        markFields(headers, full?.user);
        // Below administrator only a member's entry without a project is recorded (live-settings-no-project.json rows 33 and 35).
        if (!reply.projectId && !administers(ctx.role) && ctx.role !== "member") headers["X-Clockify-Emulator-Evidence"] = "inferred";
        return full;
    };
    if (verb === "get") {
        const row = find(visible, id), reply = row && shown([row])?.map(closed)[0];
        if (!row) return notVisible;
        return reply && query.hydrated === "true" ? hydrate(reply) : reply;
    }
    if (verb === "listInProgress") {
        if (visible.some(row => !listInstant(row.timeInterval?.start) ||
            (row.timeInterval.end !== null && !listInstant(row.timeInterval.end)))) return badInstants();
        const timers = visible.filter(row => row.timeInterval.end === null);
        if (query["page-size"] === undefined && timers.length > timerSchemaDefault) {
            return outside("The twin lists more than " + timerSchemaDefault + " running timers only with a page-size in the request.", "query.page-size");
        }
        return shown(page(timers));
    }
    if (verb === "listForUser") {
        const late = overdue(state, ctx.now());
        if (late) return outside(...late);
        const hydrated = replies => {
            const full = query.hydrated === "true" ? replies?.map(reply => hydrate(closed(reply))) : replies;
            return full?.every(Boolean) ? full : undefined;
        };
        // get-week-before replaces the page number and every other filter except in-progress=true (probe-entry-list-bounds.json).
        const week = query["get-week-before"] !== undefined && query["in-progress"] !== "true";
        const filters = week ? { "get-week-before": query["get-week-before"] } : query;
        // An empty get-week-before lists nothing, also beside a start and an end that hold entries.
        let rows = visible.filter((r) => r.userId === params.userId && filters["get-week-before"] !== "");
        if (rows.some(row => !listInstant(row.timeInterval?.start))) return badInstants();
        // Lists with in-progress=true hold the running timer on every page, also on page 0, and ignore every other filter
        // (developer-walk-001-20261221210901542.json#rows/36, 383, 518, 544, 1120, 1448 and 2037).
        if (query["in-progress"] === "true") {
            for (const [key, form] of [["page", /^\d+$/], ["page-size", /^[1-9]\d*$/]]) {
                if (query[key] !== undefined && !form.test(query[key])) {
                    return outside("The twin answers an in-progress list only with whole numbers for page and page-size.", "query." + key);
                }
            }
            if (rows.some(row => row.timeInterval.end !== null && !listInstant(row.timeInterval.end))) return badInstants();
            headers["Last-Page"] = "true";
            return hydrated(shown(rows.filter(row => row.timeInterval.end === null)));
        }
        for (const key of ["project", "task"]) {
            if (filters[key] === undefined && filters[key + "-required"] !== "true") continue;
            const field = key + "Id";
            if (rows.some(row => row[field] !== null && typeof row[field] !== "string")) return unfiltered(field, "entries", "text or null");
            rows = rows.filter(row => filters[key] === undefined ? Boolean(row[field]) : row[field] === filters[key]);
        }
        if (filters.tags !== undefined) {
            if (rows.some(row => row.tagIds !== null && !Array.isArray(row.tagIds))) return unfiltered("tagIds", "entries", "a list or null");
            // An entry is listed only with every tag of the request (developer-walk-001-20261221210901542.json rows 91 and 262).
            rows = rows.filter(row => [filters.tags].flat().every(id => row.tagIds?.includes(id)));
        }
        rows = matching(rows, "description", filters.description, "entries");
        if (!rows) return;
        // The caller's zone reads the bounds, whoever is listed.
        // Clockify drops the parts of a second of each bound (live-more-time-forms.json rows 85 and 92).
        const [start, end, before] = ["start", "end", "get-week-before"].map(key => typeof filters[key] === "string" ? filters[key].replace(/\.\d+/, "") : filters[key]);
        const listed = entriesInListWindow(rows, { start, end, "get-week-before": before }, callerZone);
        if (listed.refused) return outside(...listed.refused);
        rows = listed.rows;
        // Of two entries with the same start the later created one comes first (live-page-sizes.json row 69), and in a hydrated list last
        // (live-settings-lock.json rows 45 to 48, 76 to 79, 111 to 114 and 146 to 149). An update moves neither (live-same-start-entries.json
        // rows 14 to 32). Entries that were created within one second can come in the other order (live-settings-rates.json rows 98 and 131, live-settings-task-rates.json row 98).
        if (query.hydrated !== "true") rows.reverse();
        // An entry with parts of a second in its start comes after the others of that second (live-time-forms.json row 66), as in the order of the texts.
        // For two of them in one second that order is inferred.
        const startOf = row => row.timeInterval.start.replace(".000Z", "Z"), parts = rows.map(startOf).filter(start => start.includes(".")).map(start => start.slice(0, 19));
        rows.sort((a, b) => startOf(a) < startOf(b) ? 1 : startOf(a) > startOf(b) ? -1 : 0);
        if (new Set(parts).size < parts.length) headers["X-Clockify-Emulator-Evidence"] = "inferred";
        return hydrated(shown(page(rows, false, week ? { ...query, page: 1 } : query)));
    }
    if (verb === "getMultipleTimeEntries") return shown(visible.filter((e) => body.timeEntryIds.includes(e.id)))?.map(closed);
    if (verb === "markInvoiced") {
        const marked = body.timeEntryIds.map(key => find(state.entries, key));
        if (!marked.every(Boolean)) return absent("entries");
        // An invoice that holds an entry stays as it is after every write to the entry but one: `invoiced: false` takes the entry off
        // (live-invoice-entry-writes.json rows 15 to 47, live-invoiced-cases.json rows 18 and 23).
        return () => {
            for (const { invoiced: _, ...row } of marked) {
                const invoice = heldByInvoice(state, row.id);
                if (invoice && !body.invoiced) releaseEntry(invoice, row.id);
                view.writeUnlisted("entries", row.id, { ...row, ...(body.invoiced && { invoiced: true }) });
            }
            return null;
        };
    }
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
            return rows.map(({ invoiced: _, ...row }) => closed(entryReply({ ...read(row), customFieldValues: [] })));
        };
    }
    if (verb === "duplicate") {
        if (!current) return absent("entries");
        if (current.invoiced) return outside("No recording copies a time entry that is marked as invoiced.", "seed.entries");
        return () => {
            const { start, end, duration } = current.timeInterval;
            const { hourlyRate: _, costRate: _cost, ...rest } = structuredClone(current);
            const copy = { ...rest, id: nextId(), timeInterval: { start, end, duration, ...(callerZone && { timeZone: callerZone }) } };
            Object.assign(copy, entryRates(copy, ctx));
            copy.customFieldValues = copy.customFieldValues?.map(value => value.timeEntryId ? { ...value, timeEntryId: copy.id } : value);
            view.write("entries", copy.id, copy, ctx.role);
            noteRenamed([copy]);
            return closed(entryReply(read(copy)));
        };
    }
    if (verb === "updateForUser") {
        const timer = state.entries.find((e) => e.userId === params.userId && e.timeInterval?.end === null);
        if (!timer) return outside("The seeded user has no running timer.", "path.userId");
        const { start } = timer.timeInterval;
        // The compact duration counts whole minutes: a stop after 65 seconds ends the entry 2 minutes after its start
        // (capabilities-sweep-compact-duration-core-20261214073807902.json#rows/427).
        const minutes = Math.ceil((Date.parse(stamp(body.end)) - Date.parse(start)) / 60_000);
        const compact = settings.durationFormat === "COMPACT";
        if (compact && !minutes) return outside("No recording stops a timer in the second of its start in a workspace whose durations are whole minutes.", "body.end");
        const end = compact ? stamp(Date.parse(start) + minutes * 60_000) : stamp(body.end);
        const updated = stoppedTimer(timer, end, state);
        noteArchived([timer]);
        return () => {
            view.write("entries", timer.id, updated);
            noteRenamed([updated]);
            return entryReply(read(updated));
        };
    }
    if (!["create", "createForUser", "update"].includes(verb)) return unbuilt();
    const fields = ["start", "end", "type", "billable", "description", "projectId", "taskId", "tagIds", "customFields"];
    if (!only(body, fields)) return unaccepted("body", body, fields);
    if (body.start === null) return wants("start", "a UTC instant");
    if (unrecordedValue(body, state) && entity.customFieldSupplied !== true) {
        return outside("A field value is recorded only as text for a TXT field, a number for a NUMBER field and a boolean for a CHECKBOX field.", "body.customFields");
    }
    // An administrator makes an entry of Clockify's own types, and an update turns an entry into one (live-day-off-writes.json rows 37 to 54).
    const types = ["REGULAR", "BREAK", ...(verb === "create" || (verb === "update" && !fromTimer) ? ["TIME_OFF", "HOLIDAY"] : [])];
    if (body.type != null && !types.includes(body.type)) return wants("type", types.join(" or "));
    if (body.description !== undefined && typeof body.description !== "string") return wants("description", "text");
    if (body.billable !== undefined && typeof body.billable !== "boolean") return wants("billable", flag);
    if (body.tagIds != null && (!Array.isArray(body.tagIds) || body.tagIds.some((key) => !find(state.tags, key)))) {
        return wants("tagIds", "a list of seeded tags");
    }
    if (body.taskId && find(state.tasks, body.taskId)?.projectId !== body.projectId) return wants("taskId", "a seeded task of the project in projectId");
    if (verb === "createForUser" && !find(state.users, params.userId)) return absent("users");
    // The times are in UTC already, with the parts of a second that this write keeps (`storedEntry`).
    const [start, end] = [body.start, body.end].map(time => time ? entryTime(time, true) ?? stamp(time) : null);
    const stopped = end || verb === "update" ? [] : endedByStart(verb, params.userId ?? userId, ctx);
    if (!stopped) return;
    noteArchived(stopped);
    // Where only administrators change the flag, a member's new entry is billable like its project, whatever the request says
    // (live-settings-billable.json rows 29 to 31 and 43), and with a task like the task too (capabilities-spot-check-sweep-checks-20261216010821390.json#rows/16).
    const inherits = verb !== "update" && ctx.role === "member" &&
        settings.onlyAdminsCanChangeBillableStatus === true && find(state.projects, body.projectId)?.billable === true;
    if (inherits && !(end && (!body.taskId || find(state.tasks, body.taskId)?.billable === true))) {
        return outside("Where only administrators change the billable flag, a member's entry on a billable project is recorded only with an end, and with no task or a billable one.",
            "settings.onlyAdminsCanChangeBillableStatus");
    }
    // An update keeps the zone of the entry, also when its caller has another one.
    const timeZone = current ? entryZone(current, state) : callerZone;
    const record = {
        userId: current?.userId ?? params.userId ?? userId, workspaceId,
        description: body.description ?? null,
        // A PUT without billable keeps the entry's flag (for example omit-defaults-roles.json#rows/31, 54, 82 and 100).
        billable: measuredEntryBillable(source) ?? (inherits || (body.billable ?? current?.billable ?? false)),
        type: body.type ?? current?.type ?? "REGULAR",
        projectId: body.projectId || null, taskId: body.taskId ?? null,
        // In the order of the IDs, whatever the request's (developer-walk-001-20261221210901542.json rows 32 and 1389).
        tagIds: body.tagIds?.toSorted() ?? (verb === "update" && administers(ctx.role) ? [] : null),
        timeInterval: { start, end, duration: end ? isoDuration(start, end) : null, ...(timeZone && { timeZone }) },
        // The lock date can move, so only the replies say that it locks the entry.
        isLocked: end !== null && settings.lockTimeEntries == null && entity.locked === true,
        ...(verb === "update" && current?.invoiced && { invoiced: true }),
    };
    // An update gives an entry the rates of today only when it changes the project or the billable flag (live-rates-after-updates.json rows 30 to 55).
    // No recording changes the task while tasks have rates. The entry then takes the rates that count with the new task.
    const decides = ["projectId", "billable", ...(settings.taskRateEnabled ? ["taskId"] : [])];
    const keeps = current && ["hourlyRate", "costRate"].every(key => current[key] || lostRate(current, key)) &&
        decides.every(key => (record[key] || null) === (current[key] || null));
    Object.assign(record, keeps ? { hourlyRate: current.hourlyRate, costRate: current.costRate } : entryRates(record, ctx));
    const approval = verb === "update" && !fromTimer ? approvalFields({ ...current, timeInterval: record.timeInterval }, state) : {};
    if (!approval) return;
    return () => {
        for (const row of stopped) view.write("entries", row.id, row);
        record.id = current?.id ?? nextId();
        record.customFieldValues = fieldValues(record.id, record.projectId, body.customFields, current?.customFieldValues, state);
        const own = ctx.role === "owner" && verb === "create" && record.userId === ctx.userId;
        view.write("entries", record.id, record, ctx.role, own ? "create" : undefined);
        // The reply to an update repeats an empty text as the project, and the later reads show none (live-settings-no-project.json rows 63 and 70).
        return { ...closed(entryReply({ ...record, isLocked: end !== null && locked(start) })), ...(body.projectId === "" && { projectId: "" }), ...approval };
    };
}

/** Prepare a read result or a commit without allocating IDs or changing state. Unsupported requests return undefined. */
export function prepareRequest(route, request, prediction, ctx, headers, pageFault = "none") {
    const { params, action } = route;
    const [table, verb] = action.split(".");
    const { body = {}, query = {} } = request;
    const { state, hooks, workspace } = ctx;
    const asked = Object.keys(query).find(key => action !== "timeEntries.get" || key !== "hydrated" || !["true", "false"].includes(query.hydrated));
    if (verb === "get" && ["tasks", "timeEntries", "clients", "tags"].includes(table) && asked) {
        return outside("The twin reads one record only without query parameters, and a time entry also with hydrated.", "query." + asked);
    }
    // A measured list keeps its own default and largest page size.
    const measured = PAGING.operations[action];
    function page(rows, zeroBased = false, at = query, limit = measured?.maxPageSize ?? maxPageSize) {
        const lowest = String(at.page) === "0" || (String(at.page) === "-1" && minusOneAlso.has(action));
        const offset = lowest ? 0 : Number(at.page ?? (zeroBased ? 0 : 1)) - (zeroBased ? 0 : 1);
        const size = Math.min(limit, Number(at["page-size"] ?? at.pageSize ?? at.size ?? measured?.defaultSize ?? defaultPageSize));
        // Without a row, every page is empty, whatever its number and its size mean (admin-domain-reads.json row 79 has size 0).
        if (Number.isSafeInteger(offset) && Number.isSafeInteger(size) && !rows.length) {
            headers["Last-Page"] = "true";
            return [];
        }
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
    const kind = reportKind(action);
    if (kind) return report({ kind, query, body, page, headers }, ctx);
    if (table === "sharedReports") return sharedReport(input, ctx);
    // With model decisions, families the recorded controls leave open are answered from state.
    const fromState = () => modeled || administrationReads.has(action) ?
        directory(action, { ...request, params }, { ...ctx, page, headers }) : undefined;
    if (table === "templateDeprecated") {
        const control = action === "templateDeprecated.getTemplates" ? projectControl(action, params, request, ctx) : undefined;
        const stated = control ?? (modeled ? fromState() : stateOnly());
        return stated === undefined ? unbuilt() : stated;
    }
    if (table === "projects" && ["updateTemplate", "setMembers", "updateMemberships"].includes(verb)) {
        const stateful = (modeled && administers(ctx.role)) || isManager(ctx.role, ctx.state, ctx.userId, params.projectId);
        return stateful ? rateWrite(action, params, body, { ...ctx, headers }) : projectControl(action, params, request, ctx);
    }
    if (action === "timeOff.list") {
        // The count is the count of all pages.
        const rows = timeOffRequests(request, ctx), shown = rows && page(rows, false, body);
        return shown && { count: rows.length, requests: shown };
    }
    if (action === "balances.listForPolicy" || action === "balances.getForUser") {
        // The same, but a page after the last one has the count 0 (live-balances.json rows 57 to 60).
        const rows = balanceRows(action, { params, query }, ctx), shown = rows && page(rows);
        return shown && { count: shown.length && rows.length, balances: shown };
    }
    if (action === "approvals.list") return approvalList(request, page, { ...ctx, headers });
    const stated = fromState();
    if (stated !== undefined) return stated;
    if (/^(projects\.updateUser(Hourly|Cost)Rate|tasks\.update(Billable|Cost)Rate|projects\.updateEstimate)$/.test(action)) {
        return rateWrite(action, params, body, { ...ctx, headers });
    }
    if (["clients", "tags", "userGroups"].includes(table)) return entityRequest(input, table, ctx);
    if (["projects", "tasks"].includes(table)) return namedRecord({ ...input, modeled }, ctx);
    if (table === "memberProfiles" || action === "users.updateUserCustomFieldValue") return memberProfile(action, params, request, ctx);
    if (table === "customFields") return fieldResult(verb, params, request, ctx);
    if (table === "scheduling") return assignment(input, ctx);
    if (table === "expenseCategories") return expenseCategory(input, ctx);
    if (["invoices", "invoiceItems", "invoicePayments", "invoiceSettings"].includes(table)) return invoice(input, { ...ctx, headers });
    if (table === "expenses") return expense(input, { ...ctx, headers });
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
    const administered = administrationWrite(action, params, body, ctx);
    if (administered) return administered;
    if (table === "webhooks") return hooks.handle(verb, params, body, query, page, ctx.userId);
    switch (action) {
        case "workspaces.get": {
            const memberships = workspaceMembers({ workspace, state }), hidden = workspace.workspaceSettings?.onlyAdminsSeeBillableRates;
            // One setting decides for both rates of a person, also for the cost rate. Off, every role reads what the owner reads
            // (capabilities-sweep-member-rates-on-20261214044552030.json rows 0, 37, 51 and 65). On, a role below admin reads null
            // (live-settings-task-rates.json rows 81 and 114).
            if (administers(ctx.role) || hidden === false) return { ...workspace, memberships };
            if (hidden !== true && memberships.some(({ hourlyRate, costRate }) => hourlyRate || costRate)) {
                return outside("The twin shows the rates of people to a role below admin only when onlyAdminsSeeBillableRates is true or false.", "settings.onlyAdminsSeeBillableRates");
            }
            return { ...workspace, memberships: memberships.map(row => ({ ...row, hourlyRate: null, costRate: null })) };
        }
        case "users.list": return listedUsers(query, "query", page, ctx, modeled, headers);
        case "users.filterWorkspaceUsers": {
            const known = ["page", "pageSize", "name", "email", "status", "memberships", "includeRoles", "roles", "accountStatuses", "sortColumn", "sortOrder", "userGroups"];
            return only(body, known) ? listedUsers(asListQuery(body), "body", page, ctx, modeled, headers) : unaccepted("body", body, known);
        }
        case "timeOffPolicies.list": {
            const found = matching(readablePolicies(ctx, query.status), "name", query.name, "policies"), rows = found && inPolicyOrder(found, state);
            return rows && page(rows);
        }
    }
    return unbuilt();
}
