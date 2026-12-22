// Reads and small writes that need only local state: user directories, holidays in a period,
// scheduling capacity, deprecated templates.
// Admission and the behaviour model decide the status; these handlers compute the body.
import { alphabetical, contains, isTime, reachedPeople } from "./emulator-assignments.mjs";
import { changes } from "./emulator-changes.mjs";
import { administers, coversPerson, holdsRole, managesProject, managesWork, sharesSchedule } from "./emulator-controls.mjs";
import { isWorkweek, listedFields, workingTime, workweek } from "./emulator-member-profiles.mjs";
import { membershipState, workspaceMembers } from "./emulator-people-rules.mjs";
import { projectFields } from "./emulator-project-controls.mjs";
import { wholeTask } from "./emulator-projects.mjs";
import { localDate } from "./emulator-report-entries.mjs";
import { shift, weekOf } from "./emulator-reports.mjs";
import { find, outside, refused, stamp, text, unaccepted, weekStartOf } from "./emulator-values.mjs";
import { personSettings } from "./entry-shapes.mjs";

const day = 86_400_000;
const only = (record, keys) => Object.keys(record).every(key => keys.includes(key));

// Reasons for a request that state cannot answer. Each returns undefined, as `outside` does.
const absent = (table) => outside("The seed holds no record in " + table + " with this ID.", "seed." + table);
const noTemplate = () => outside("The twin holds no template with this ID.", "path.templateId");
const wants = (parameter, form) => outside("The twin answers this request only when " + parameter + " is " + form + ".", parameter);
const period = (input, at) => wants(at + (isTime(input.start) ? ".end" : ".start"), "a time with seconds and with Z or an offset");

/**
 * A person as each read shows one: the caller, a row of a list, a team manager (live-roles.json, rows 0 to 28). The first day of the week is the
 * one of the person's settings. The day of the member profile is only in the caller's own read (weekStartOf, live-addon-week-starts.json rows 0 to 4).
 * That read has no custom fields (live-user-field-defaults.json rows 16, 22 and 27), and it gives no `state` here.
 */
export function personView({ id, email, name, profilePicture = "", activeWorkspace, defaultWorkspace, settings, status, customFields }, workspaceId, state) {
    return { id, email, name, memberships: [], profilePicture, activeWorkspace: activeWorkspace ?? workspaceId,
        defaultWorkspace: defaultWorkspace ?? workspaceId, settings: { ...personSettings("UTC"), ...settings }, status,
        customFields: customFields?.length ? customFields : state ? listedFields(id, state) : [] };
}

/** The recorder counted the custom fields of a person in a time entry and in a list of managers, and left them out. Their form is the one of the lists of people. */
export const markFields = (headers, person) => {
    if (person?.customFields.length) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return person;
};

/** The workspace in the list of the caller's workspaces: every role reads it without the rates of its members (live-roles.json, rows 4 to 7). */
export const listedWorkspace = (workspace, state) => ({ ...workspace,
    memberships: workspaceMembers({ workspace, state }).map(row => ({ ...row, hourlyRate: null, costRate: null })) });

/**
 * The roles of a person as a list shows them (live-roles.json, rows 8 to 15). An administrator's role names the workspace.
 * No recording lists a project manager with its projects: that form follows the one of a team manager, and the reply has the label "inferred".
 * It also has the label when the seed does not say whom or what a manager manages. The role then has no `entities`: an empty list would say nobody,
 * while the read of a person's team managers names him for everybody.
 */
export function rolesView({ roles }, ctx) {
    const { state, workspaceId } = ctx;
    return roles.map(({ role, entities }) => role === "TEAM_MANAGER" || role === "PROJECT_MANAGER" ?
        { formatterRoleName: role === "TEAM_MANAGER" ? "Team manager" : "Project manager", role,
            ...(entities && { entities: entities.map(({ id, name = "", source = null }) => ({ id, name,
                membershipStatus: role === "TEAM_MANAGER" && find(state.users, id) ? membershipState(id, ctx) : "", source })) }) } :
        { formatterRoleName: "Admin", role: role === "OWNER" ? "WORKSPACE_OWN" : role,
            entities: [{ id: workspaceId, name: "", membershipStatus: "", source: null }] });
}

function days(start, end) {
    const from = Date.parse(start.slice(0, 10) + "T00:00:00Z"), to = Date.parse(end);
    const rows = [];
    for (let at = from; at <= to && rows.length < 366; at += day) rows.push(new Date(at).toISOString().slice(0, 10));
    return rows;
}

/** The days of a period in UTC, as the totals of people and of projects cover them: also the day of `end` (live-edges-of-a-period.json rows 101 to 152). */
const wholeDays = ({ start, end }) => [start, end].map(time => stamp(time).slice(0, 10));
/**
 * The days that the totals of one person cover: whole weeks of the caller, from the one with `start` to the one with the day before the day of `end`, on the
 * caller's clock. A period of only the first day of a week covers none. Recorded for an owner, an administrator and a member (rows 98 to 174 there).
 */
function wholeWeeks({ start, end }, { state, userId }) {
    const zone = find(state.users, userId)?.settings?.timeZone ?? "UTC", weekStart = weekStartOf(userId, state), [first, last] = [start, end].map(time => localDate(Date.parse(time), zone));
    return [weekOf(first, weekStart)[0], weekOf(shift(last, -1), weekStart)[1]];
}
const onDays = ({ period }, [first, last]) => { const [from, to] = wholeDays(period); return from <= last && to >= first; };

/** Each of the days from the first to the last one that has an assignment, with its hours, in order. A day that an assignment leaves out counts no hours. */
function assignedHours(assignments, [first, last]) {
    const hours = new Map();
    for (const row of assignments) {
        for (const date of days(row.period.start, row.period.end)) {
            if (date < first || date > last) continue;
            const works = !row.excludeDays?.some(day => day.date.slice(0, 10) === date);
            const { total = 0, works: known = false } = hours.get(date) ?? {};
            hours.set(date, { total: total + (works ? row.hoursPerDay ?? 0 : 0), works: works || known });
        }
    }
    return [...hours].map(([date, day]) => ({ date, ...day })).sort((a, b) => a.date < b.date ? -1 : 1);
}

/**
 * The working time of a person in the totals, or a reason as text. In a workspace with 8 hours a day, a person without an own capacity has
 * 7 here with an assigned day (reads-role-admin-nulls.json rows 0, 17 and 38; live-plan-order.json row 10) and null without one
 * (live-capacity.json row 35), so the totals do not take the workspace's value. An own capacity stands there always (row 44). Every
 * recorded workspace works 8 hours from Monday to Friday.
 */
function totalsTime(userId, { state, workspace }) {
    const own = find(state.memberProfiles, userId), { workCapacity, workingDays } = workspace.workspaceSettings;
    const usual = [undefined, null, "PT8H"].includes(workCapacity) && isWorkweek(workingDays ?? workweek);
    return usual || (own?.workCapacity && own.workingDays) ? workingTime(userId, state, { workCapacity: "PT7H" }) :
        refused("The totals of a person without an own working time are recorded only in a workspace that works 8 hours from Monday to Friday.", "settings.workCapacity");
}

/**
 * The hours of one person on each assigned day of a period, as the two capacity reads answer them. Clockify gives the days in another order
 * from call to call (live-capacity.json rows 17 and 26), so the first day is the last one here: code that takes the first one for the
 * earliest fails as it does there.
 */
function capacity(user, hours, ctx) {
    const { workspaceId, state } = ctx, userStatus = membershipState(user.id, ctx), time = totalsTime(user.id, ctx);
    return typeof time === "string" ? undefined : { userId: user.id, workspaceId, userName: user.name ?? "", userImage: user.profilePicture ?? "", userStatus,
        capacityPerDay: hours.length || find(state.memberProfiles, user.id)?.workCapacity ? time.seconds : null, workingDays: userStatus === "ACTIVE" ? time.days : null,
        totalHoursPerDay: [...hours.slice(1), ...hours.slice(0, 1)].map(({ date, total }) => ({ date: date + "T00:00:00Z", totalHours: total })) };
}

/** One project's schedule: first each date of an assignment, then the dates between them. */
function projectTotals(project, assignments, covers, state, workspaceId) {
    const hours = assignedHours(assignments.filter(row => row.projectId === project.id), covers);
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

/** A new template. Clockify stores neither its `weekStart` nor its `timeEntryIds` (live-templates.json rows 18 and 19). */
function template(body, userId, workspaceId, nextId) {
    const links = Array.isArray(body?.projectsAndTasks) ? body.projectsAndTasks : [];
    return { id: nextId(), name: body.name, userId, workspaceId,
        projectsAndTasks: links.map(link => ({ projectId: link.projectId, taskId: link.taskId ?? null })),
        weekStart: null, entries: [] };
}

/**
 * A template of the list with hydrated=true: its projects and tasks as records, in a form that no other reply has (live-templates.json row 35). It is
 * recorded for a project without a client, rates and an estimate, and for a task without assignees, rates and an estimate. The project had an entry
 * of one hour, and its duration is PT0S.
 */
function hydratedTemplate(row, ctx) {
    const { state, workspaceId } = ctx, sourceType = "PRODUCTION";
    const projectsAndTasks = row.projectsAndTasks.map(({ projectId, taskId }) => {
        const stored = find(state.projects, projectId), task = taskId ? find(state.tasks, taskId) : null;
        if (!stored || task === undefined) return absent(stored ? "tasks" : "projects");
        const project = projectFields(stored, ctx), { hourlyRate, costRate, clientId, timeEstimate, budgetEstimate, estimateReset, memberships } = project;
        const priced = item => Boolean(item.hourlyRate || item.costRate);
        if (hourlyRate?.amount || costRate || clientId || timeEstimate.active || timeEstimate.type !== "AUTO" || budgetEstimate || estimateReset || memberships.some(priced)) {
            return outside("The hydrated list of templates is recorded only for a project without a client, rates and an estimate.", "seed.projects");
        }
        const shown = task && wholeTask(task, ctx);
        if (task && (priced(shown) || shown.assigneeIds.length || shown.userGroupIds.length || shown.estimate !== "PT0S" || shown.budgetEstimate)) {
            return outside("The hydrated list of templates is recorded only for a task without assignees, rates and an estimate.", "seed.tasks");
        }
        return { type: "REGULAR", project: { ...project, hourlyRate: { amount: 0 }, duration: "PT0S", currency: null, sourceType,
            memberships: memberships.map(member => ({ ...member, sourceType, membershipTypeOrDefault: "PROJECT" })) },
        task: task && { ...shown, workspaceId, assigneeId: "", progress: null, sourceType } };
    });
    return projectsAndTasks.every(Boolean) ? { ...row, projectsAndTasks } : undefined;
}

/** Compute a reply from local state. Undefined means the request is outside what state can answer. */
export function directory(action, { params, query = {}, body = {} }, ctx) {
    const { state, workspaceId, userId, role, nextId, view, page } = ctx;
    if (action.startsWith("templateDeprecated.")) state.templates ??= [];
    /**
     * The assignments on some days in the state that a statusFilter names (live-scheduling-publish.json rows 8 and 9,
     * live-assignment-filters.json rows 95 to 100). A member sees no draft, also not an own one (live-capacity.json rows 44 and 45).
     */
    const planned = (covers, { statusFilter: filter = "ALL" }) => state.assignments.filter(row => onDays(row, covers) &&
        (filter === "ALL" || row.published === (filter === "PUBLISHED")) && (administers(role) || row.published !== false));
    /** Whether a draft of this person would decide the answer to a team manager or a project manager. No recording shows them one. */
    const draftOf = (user, covers) => managesWork(role) && state.assignments.some(row => row.userId === user.id && row.published === false && onDays(row, covers));
    const drafts = () => outside("No recording shows whether a team manager or a project manager sees a draft in the hours of a person.", "seed.assignments");
    switch (action) {
        case "entityChangesExperimental.listCreated": return changes("created", query, ctx);
        case "entityChangesExperimental.listUpdated": return changes("updated", query, ctx);
        case "entityChangesExperimental.listDeleted": return changes("deleted", query, ctx);
        case "users.findUserTeamManagers": {
            const covers = user => user.roles?.filter(binding => binding?.role === "TEAM_MANAGER")
                .map(({ entities }) => !Array.isArray(entities) || coversPerson(entities, params.userId, state.groups)) ?? [];
            const others = state.users.filter(user => user.id !== params.userId), managers = others.filter(user => covers(user).includes(true));
            if (others.some(user => covers(user).includes(undefined))) return undefined;
            if (managers.some(user => user.status !== "ACTIVE" || membershipState(user.id, ctx) !== "ACTIVE")) {
                return outside("No recording lists the team managers of a person when one of them is not active in the workspace.", "seed.users");
            }
            return page(managers)?.map(user => markFields(ctx.headers, personView(user, workspaceId, state)));
        }
        case "scheduling.getUserCapacity": {
            const user = find(state.users, params.userId);
            if (!user) return absent("users");
            if (!isTime(query.start) || !isTime(query.end)) return period(query, "query");
            const covers = wholeWeeks(query, ctx), own = planned(covers, query).filter(row => row.userId === user.id), hours = assignedHours(own, covers);
            if (draftOf(user, covers)) return drafts();
            // A manager's totals are recorded only for a period that holds the whole assignments. Other periods follow the weeks of the other roles.
            if (managesWork(role) && own.some(row => Date.parse(row.period.start) < Date.parse(query.start) || Date.parse(row.period.end) > Date.parse(query.end))) {
                ctx.headers["X-Clockify-Emulator-Evidence"] = "inferred";
            }
            const rows = page(hours);
            if (!rows || rows.length) return rows && capacity(user, rows, ctx);
            // Without an assigned day in these weeks, and on a page past the last day, the recorded reply is null, not an empty list of days. It has no
            // Last-Page header (live-capacity.json rows 45 and 79, live-plan-forms.json row 125).
            delete ctx.headers["Last-Page"];
            return null;
        }
        case "scheduling.getUsersCapacityFiltered": {
            const known = ["start", "end", "page", "pageSize", "userFilter", "userGroupFilter", "statusFilter", "search"];
            if (!only(body, known)) return unaccepted("body", body, known);
            if (!isTime(body.start) || !isTime(body.end)) return period(body, "body");
            // Null counts as left out (live-null-fields.json row 419).
            const search = body.search ?? "";
            if (typeof search !== "string") return outside("The search of this list is recorded only as text, null or left out.", "body.search");
            const reached = reachedPeople(body, ctx);
            if (!reached) return undefined;
            // A project manager who manages a project reads the schedule of others, and gets no own row without an assigned day
            // (capabilities-access-20261213044300889.json rows 71 and 74, with a roster that names no project; it is held out, and no
            // other recording shows it). One who manages no
            // project gets the own row, as a member does (reads-role-project-manager-nulls.json rows 34 and 44).
            if (holdsRole(role, "project_manager") && managesProject({ role, users: state.users, userId }) !== false) {
                return state.assignments.some(row => onDays(row, wholeDays(body))) ?
                    outside("The hours of all people are recorded for a manager of a project only when nobody is assigned in the period.", "role") :
                    page([], false, body);
            }
            // Administrators see each person who has an assigned day. Another role sees the own row, also without such a day, and a
            // team manager the rows of the people it manages.
            const managed = holdsRole(role, "team_manager") ? find(state.users, userId)?.roles?.filter(row => row?.role === "TEAM_MANAGER")
                .flatMap(row => row.entities ?? []) ?? [] : [];
            const own = id => !administers(role) && id === userId;
            // With the setting on, a member and a team manager get the published assignments of everybody (live-settings-all-assignments.json rows 19 and 25).
            const shared = sharesSchedule(role, ctx.workspace.workspaceSettings);
            const sees = ({ id }) => administers(role) || shared || own(id) || coversPerson(managed, id, state.groups);
            const wanted = state.users.filter(user => reached(user.id) && contains(user.name, search));
            if (wanted.some(user => sees(user) === undefined)) return undefined;
            const people = wanted.filter(sees).sort((a, b) => alphabetical(a.name ?? "", b.name ?? ""));
            const covers = wholeDays(body), assignments = planned(covers, body), hoursOf = user => assignedHours(assignments.filter(row => row.userId === user.id), covers);
            if (!shared && people.some(user => draftOf(user, covers))) return drafts();
            const rows = people.map(user => [user, hoursOf(user)]).filter(([user, hours]) => own(user.id) || hours.length)
                .map(([user, hours]) => capacity(user, hours, ctx));
            return rows.every(Boolean) ? page(rows, false, body) : undefined;
        }
        case "scheduling.listPerProject":
        case "schedulingDeprecated.getProjectTotals": {
            const [input, at] = action === "scheduling.listPerProject" ? [body, "body"] : [query, "query"];
            if (!isTime(input.start) || !isTime(input.end)) return period(input, at);
            const known = ["start", "end", "page", "search", ...at === "body" ? ["pageSize", "statusFilter"] : ["page-size"]], search = input.search ?? "";
            if (!only(input, known)) return unaccepted(at, input, known);
            if (typeof search !== "string") return outside("The search of this list is recorded only as text, null or left out.", at + ".search");
            const covers = wholeDays(input), assignments = planned(covers, input);
            const projects = view.read("projects").filter(project => contains(project.name, search) && assignments.some(row => row.projectId === project.id))
                .sort((a, b) => alphabetical(a.name, b.name));
            // A first page of the size 0 is empty, and it is not the last one (live-plan-forms.json row 122).
            if (projects.length && body.pageSize === 0 && [undefined, 1].includes(body.page)) {
                ctx.headers["Last-Page"] = "false";
                return [];
            }
            return page(projects.map(project => projectTotals(project, assignments, covers, state, workspaceId)), false, input);
        }
        case "scheduling.listOnProject": {
            if (!isTime(query.start) || !isTime(query.end)) return period(query, "query");
            const project = find(view.read("projects"), params.projectId);
            if (!project) return absent("projects");
            const covers = wholeDays(query), assignments = state.assignments.filter(row => row.projectId === project.id && onDays(row, covers));
            return assignments.length ? projectTotals(project, assignments, covers, state, workspaceId) : null;
        }
        case "templateDeprecated.getTemplates": {
            // The newest template comes first, in a hydrated list the oldest, and page 0 is the first page (live-templates.json rows 29 to 37).
            const hydrated = query.hydrated === "true";
            let rows = state.templates.filter(row => row.userId === userId);
            if (!hydrated) rows.reverse();
            if (text(query.name)) rows = rows.filter(row => row.name.toLowerCase().includes(query.name.toLowerCase()));
            rows = page(rows);
            if (hydrated) rows = rows.map(row => hydratedTemplate(row, ctx));
            return rows.every(Boolean) ? rows : undefined;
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
    }
}
