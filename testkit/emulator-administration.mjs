// The recorded rules of the user, workspace, webhook, scheduling and entity change operations.
// Clockify checks a request in one order, whatever the operation: first its fields (the same answer for every role),
// then the role of the caller, then the records that the request names, then the change. Each rule below follows that order.
import { joinedKinds, listedAccounts, peopleColumns } from "./emulator-admission.mjs";
import { isTime } from "./emulator-assignments.mjs";
import { administers, holdsRole, managesProject, mayManage, planners, sharesSchedule } from "./emulator-controls.mjs";
import { seesProject } from "./emulator-entities.mjs";
import { EMPTY_BODY_REFUSALS } from "./emulator-write-refusals.mjs";
import { membershipState, newRate, PERSON_RATE, setMembershipStatus, WORKSPACE_RATE, workspaceMember, workspaceMembers } from "./emulator-people-rules.mjs";
import { costRatesOff, find, malformedId, nameTaken, outside, plain, stamp, text, unseen } from "./emulator-values.mjs";
import { listedHookTypes } from "./emulator-webhooks.mjs";

const recordings = "spec/evidence/recordings/";
const refusal = (status, message, code = 501) => ({ status, code, message });
const invalid = message => refusal(400, message);
const denied = refusal(403, "Access Denied");
/** The rule stops here: no recording shows this case, so the caller keeps its own answer or refusal. */
const unrecorded = null;
/** For a refusal that is recorded with its status and body code, and without its text. */
const textUnknown = "unknown: Clockify's refusal text is not recorded.";
const measuredRoles = new Set(["owner", "admin", "team_manager", "project_manager", "member"]);

/** The set of values that a recorded refusal of an empty body names. */
const namedSet = action => new Set(EMPTY_BODY_REFUSALS[action].message.match(/following set: ([A-Z_, ]+)\./)[1].split(", "));
const events = namedSet("webhooks.update");
const roles = namedSet("users.giveRole");
const statuses = namedSet("workspaces.updateUserStatus");
const hookTypes = ["USER_CREATED", "SYSTEM", "ADDON"];
const triggers = ["PROJECT_ID", "USER_ID", "TAG_ID", "TASK_ID", "WORKSPACE_ID", "ASSIGNMENT_ID", "EXPENSE_ID"];
const fromSet = (field, values, may = "can't be empty and can't be null") => `You entered invalid value for field: [${field}]. This field ${may}. ` +
    `Make sure that every value representing: [${field}] must be from the following set: ${[...values].join(", ")}.`;
const dateRefusal = field => `You entered invalid value for field : [${field}]. Values that represent [${field}] can't be null and can't be ` +
    `empty. Please make sure that the [${field}] date is not greater than 9999-12-31 and not less than 0001-01-01. Ensure that the ` +
    `[${field}] date is in following format: "yyyy-MM-ddThh:mm:ssZ" Example: 2018-11-29T13:00:46Z.`;

const memberStates = ["PENDING", "ACTIVE", "DECLINED", "INACTIVE", "ALL"];
const memberState = value => text(value) && !memberStates.includes(value) ?
    invalid(fromSet("status", memberStates, "can be empty and can be null")) : undefined;

const accountState = (field, values) => Array.isArray(values) && values.some(value => !listedAccounts.includes(value)) ?
    invalid(fromSet(field, listedAccounts, "can be empty and can't be null")) : undefined;

/**
 * A check of the optional fields of a body against the forms that the recordings show: { field: [test, words for it] }.
 * Another form gets no answer.
 */
const recordedForms = forms => ({ body }) => {
    const wrong = Object.keys(forms).find(field => body[field] !== undefined && !forms[field][0](body[field]));
    return wrong && unseen("The " + wrong + " of this request is recorded only as absent or as " + forms[wrong][1] + ".", "body." + wrong);
};
const flag = value => typeof value === "boolean";
const listOf = values => value => Array.isArray(value) && value.length > 0 && value.every(item => values.includes(item));

const emptyOr = test => value => Array.isArray(value) && value.length === 0 || test(value);

const peopleRoles = ["WORKSPACE_ADMIN", "OWNER", "TEAM_MANAGER", "PROJECT_MANAGER"];
const peopleForms = recordedForms({
    name: [text, "text"], email: [text, "text"], includeRoles: [flag, "true or false"],
    roles: [emptyOr(listOf(peopleRoles)), "a list of " + peopleRoles.join(", ")],
    accountStatuses: [emptyOr(listOf(listedAccounts)), "a list of " + listedAccounts.join(", ")],
    userGroups: [emptyOr(value => Array.isArray(value) && value.length === 1 && text(value[0])), "a list with one ID"], memberships: [value => joinedKinds.includes(value), "one of " + joinedKinds.join(", ")],
    sortColumn: [value => peopleColumns.includes(value), "one of " + peopleColumns.join(", ")],
    sortOrder: [value => ["ASCENDING", "DESCENDING"].includes(value), "ASCENDING or DESCENDING"],
});
const joinedKind = value => text(value) && !joinedKinds.includes(value) ? invalid(fromSet("memberships", joinedKinds, "can be empty and can be null")) : undefined;

/** The person's binding of one role, as the roster holds it. */
const roleBinding = (user, role) => user.roles?.find(row => row?.role === role);

const admins = ({ role }) => administers(role) ? undefined : denied;
const everyone = () => undefined;
/** Everyone reads the people of the workspace, except a member while the Team page is for administrators only. */
const teamPage = ({ role, settings }) => role === "member" && settings.adminOnlyPages?.includes("TEAM") ? denied : undefined;
/** A read of the caller's own person, or any person for an administrator and a manager of a project. */
const ownPerson = input => input.params.userId === input.userId || administers(input.role) ? undefined : projectManagers(input);
/** Administrators, and a project manager while the roster gives it a project. */
function projectManagers(input) {
    const manages = managesProject({ ...input, users: input.seed.users });
    return manages === undefined ? unrecorded : manages ? undefined : denied;
}

const noUser = invalid("User doesn't belong to Workspace");
const noProject = invalid("Project doesn't belong to Workspace");
const noWebhook = invalid("Webhook doesn't belong to Workspace");
const positive = invalid("Page size must be a positive value");
const missingParameter = (name, type) => refusal(400, `Required request parameter '${name}' for method parameter type ${type} is not present`, 3001);
/** The first answer of a list of checks that is an answer. */
const first = (...answers) => answers.find(answer => answer !== undefined);

/** A page or a page size that is no whole number: the text names the parameter and its type. */
const wholeNumber = (query, name, type, source) => text(query[name]) && !/^-?\d+$/.test(query[name]) ? { ...refusal(400, `Method parameter '${name}': Failed ` +
    `to convert value of type 'java.lang.String' to required type '${type}'; For input string: "${query[name]}"`, 3000), ...(source && { source: recordings + source }) } : undefined;
/** A page size that Clockify refuses. A size above the measured largest one is refused by the paging facts, for the same roles. */
function pageSize(value, at) {
    if (value === undefined || (at === "body.pageSize" && value === null)) return undefined;
    if (!Number.isSafeInteger(Number(value)) || value === "") return unseen("The page size is recorded only as a whole number.", at);
    return Number(value) > 0 ? undefined : positive;
}

// Clockify's refusal of an assignment without a start puts this sentence where the name of the field belongs.
const emptyStart = "You entered date in invalid format. Example of correct format: | 2018-11-29T13:00:46Z |";
/**
 * The start and the end of a request. Of two missing dates, and of two texts in a body that are no time, Clockify names one, and not always the same one
 * (live-missing-fields.json, live-plan-forms.json rows 56 to 59): the twin names the start. `noDate` answers the fields with such a text.
 */
function period({ start, end }, at, missing, noDate = ([name]) => undated(name)) {
    if (start == null) return missing("start");
    if (end == null) return missing("end");
    const wrong = Object.entries({ start, end }).filter(([, value]) => !isTime(value)).map(([name]) => name);
    if (!wrong.length) return undefined;
    return [start, end].every(value => typeof value === "string") ? noDate(wrong) :
        unseen("The " + wrong[0] + " of this request is recorded only as text, such as 2018-11-29T13:00:46Z.", at + "." + wrong[0]);
}
const reversed = ({ start, end }) => Date.parse(start) > Date.parse(end) ?
    invalid(`Start datetime ${stamp(start)} is greater than end datetime ${stamp(end)}.`) : undefined;
const undated = (...names) => invalid(names.map(dateRefusal).join(","));
const unnamedStart = name => undated(name === "start" ? emptyStart : name);
/** A query with two such texts gets both sentences in one text, in no fixed order (live-plan-forms.json rows 22 to 43). */
const queryPeriod = (query, noDate = names => undated(...names)) => period(query, "query", name => missingParameter(name, "String"), noDate);
const bodyPeriod = body => period(body ?? {}, "body", undated);
/** The period of the reads of totals (live-capacity.json rows 53 to 72, live-edges-of-a-period.json rows 58 to 70). A GET says the same sentence for each text that is no time. */
const totalsPeriod = ({ query, body }) => body ? bodyPeriod(body) : queryPeriod(query, names => invalid(names.map(() => dateRefusal(emptyStart)).join(",")));

function roleRequest({ body, params, seed }, change) {
    const user = find(seed.users, params.userId);
    if (!user) return noUser;
    if (body.sourceType !== undefined && body.sourceType !== "USER_GROUP") {
        return unseen("The sourceType of a role is recorded only as absent or as USER_GROUP.", "body.sourceType");
    }
    // That would change what a person may do in the whole workspace.
    if (body.role === "WORKSPACE_ADMIN") {
        return unseen("No recording gives or takes the administrator role. Give it in seed.users: roles: [{ role: \"WORKSPACE_ADMIN\" }].", "body.role");
    }
    const held = roleBinding(user, body.role)?.entities?.some(row => row?.id === body.entityId);
    if (change === "remove") return held ? undefined : invalid("Roles were not updated because role does not exist.");
    if (held) return invalid("Roles were not updated because role already exists.");
    if (body.role === "TEAM_MANAGER") {
        return find(body.sourceType === "USER_GROUP" ? seed.groups : seed.users, body.entityId) ? undefined : unrecorded;
    }
    const project = find(seed.projects, body.entityId);
    if (!project) return unrecorded;
    // A person who is not on a private project cannot manage it (repeats-fixes2.json, repeats-fixes3.json).
    return project.public === false && !project.memberships?.some(row => row.userId === user.id) ?
        refusal(403, `You are not allowed to see the project with ID ${project.id}.`, 403) : undefined;
}

const roleFields = ({ body }) => !plain(body) ? unrecorded : body.role !== undefined && !roles.has(body.role) ?
    invalid(fromSet("role", roles)) : roles.has(body.role) && text(body.entityId) ? undefined : unrecorded;

const membershipOf = (user, workspaceId) => user.memberships?.find(row => row.membershipType === "WORKSPACE" && row.targetId === workspaceId);

function statusChange({ body, params, seed, role, workspace }) {
    const user = find(seed.users, params.userId);
    if (!user) return noUser;
    const administrator = user.roles?.some(row => ["WORKSPACE_ADMIN", "OWNER", "WORKSPACE_OWN"].includes(row?.role));
    const [row] = workspaceMember(params.userId, { workspace, state: seed });
    if ((row?.membershipStatus ?? user.status) === body.status) return invalid(textUnknown);
    if (role === "admin") return administrator && body.status === "INACTIVE" ? denied : unrecorded;
    return administrator ? unrecorded : undefined;
}

const amount = message => ({ body }) => !plain(body) ? unrecorded : body.amount == null ? invalid(message) : undefined;
const member = ({ params, seed }) => find(seed.users, params.userId) ? undefined : noUser;
/** The person of an assignment: the refusal names a wrong length of the ID (live-other-types.json rows 460 and 473). */
function assignee({ body, seed }) {
    if (body.userId === "") return unseen("No recording has an assignment for an empty userId.", "body.userId");
    const malformed = malformedId(body.userId, "body.userId");
    return malformed && !find(seed.users, body.userId) ? malformed.message ? invalid(malformed.message) : malformed : member({ params: body, seed });
}
/** Each recorded rate of a member is one of an active member, so a stated other status gets no answer. */
function ratedMember(input) {
    const { workspace, params, seed } = input, context = { workspace, state: seed }, status = membershipState(params.userId, context);
    if (!workspaceMember(params.userId, context).length) return member(input);
    return status === "ACTIVE" ? undefined : unseen("A member's rate is recorded only for an active member. This one is " + status + ".", "path.userId");
}
function costRate({ workspace }) {
    const why = costRatesOff(workspace);
    return why ? unseen(...why) : undefined;
}

/** Clockify names one wrong field of a webhook, and not always the same one. The rule names the first in this order. */
function webhookFields({ body, query }) {
    if (!plain(body) || Object.keys(query).length) return unrecorded;
    if (typeof body.name === "string" && (body.name.trim().length < 2 || body.name.length > 30)) return invalid("length must be between 2 and 30");
    // The elevation cassettes withhold the receiver URL and the trigger source together, so a request without both is not
    // a recorded refusal. Each one alone is.
    // An empty or a blank URL counts as none (live-empty-texts.json rows 168 to 171).
    const url = typeof body.url === "string" && !body.url.trim() ? null : body.url;
    if (url == null && body.triggerSource != null) return invalid("must not be blank");
    if (url != null && !URL.canParse(url)) return invalid("must be a valid URL");
    if (body.triggerSource == null && url != null) return invalid("must not be null");
    if (!events.has(body.webhookEvent)) return invalid(fromSet("webhookEvent", events));
    if (!triggers.includes(body.triggerSourceType)) return invalid(fromSet("triggerSourceType", triggers));
    return undefined;
}

const logStates = new Set(["ALL", "SUCCEEDED", "FAILED"]);
/** The states of a delivery. No recording shows a filter for ALL of them: emulator-webhooks.mjs answers it with its reason. */
const deliveryStates = new Set(["ALL", "SUCCEEDED", "RETRYING", "FAILED"]);
/** The names of the times of an open period that Clockify refuses, and its sentence, which says that they may be absent (live-more-time-forms.json rows 337 to 393). */
const noTimes = (period, names) => names.filter(name => text(period?.[name]) && !isTime(period[name]));
const openDate = (...names) => invalid(names.map(dateRefusal).join(",").replaceAll("can't be null", "can be null"));
/** Of two such times the search for deliveries names the first (live-webhooks.json row 53). */
const noLogDate = ({ body }) => { const [name] = noTimes(body, ["from", "to"]); return name && openDate(name); };
/** A list of changes refuses an empty text too, and names both such times. The end came first in each of the three lists (live-plan-forms.json rows 26 to 43). */
const noChangeDate = ({ query }) => { const names = ["end", "start"].filter(name => typeof query[name] === "string" && !isTime(query[name])); return names.length ? openDate(...names) : undefined; };
/** The tables that hold the records a webhook can watch, by trigger type. */
const watched = { PROJECT_ID: "projects", USER_ID: "users", TAG_ID: "tags", TASK_ID: "tasks", ASSIGNMENT_ID: "assignments", EXPENSE_ID: "expenses" };
function triggerSource({ body: { triggerSource: ids, triggerSourceType: type }, seed, workspaceId, entity }) {
    if (!entity) return unrecorded;
    const absent = (ids ?? []).find(id => type === "WORKSPACE_ID" ? id !== workspaceId : !find(seed[watched[type]], id));
    if (absent === undefined) return undefined;
    return type === "PROJECT_ID" ? invalid(`Project with ID ${absent} doesn't belong to Workspace with ID ${workspaceId}`) :
        unseen(`No recording shows a webhook with the triggerSourceType ${type} and an ID that the workspace does not hold.`, "body.triggerSource");
}
/** A webhook of the seed, in a request with inputs that the twin reads (emulator-webhooks.mjs, modeledWebhookInput). */
const webhook = ({ params, seed, entity }) => !find(seed.webhooks, params.webhookId) ? noWebhook : entity ? undefined : unrecorded;

const changeTypes = ["APPROVAL_REQUESTS", "BALANCE", "CLIENTS", "CUSTOM_FIELDS", "HOLIDAYS", "INVOICES", "PROJECTS", "PTO_POLICY",
    "SCHEDULED_ASSIGNMENT", "TAGS", "TASKS", "TIME_ENTRY", "TIME_ENTRY_CUSTOM_FIELD_VALUE", "TIME_ENTRY_RATE", "TIME_OFF_REQUEST",
    "USER", "USER_GROUPS"];
// Without `type`, Clockify refuses before it looks at the credential (addon-scopes-partial.json, `answers` 24 to 26). Every other value comes after the role
// (admin-domain-reads.json row 33).
const changes = source => ({ http: 200, source, fields: ({ query }) => query.type === undefined ? missingParameter("type", "List") : undefined, state: ({ query }) =>
    [query.type].flat().some(type => !changeTypes.includes(type)) ? invalid(fromSet("type", changeTypes)) : pageSize(query.limit, "query.limit") ?? noChangeDate({ query }) });

const wrongHours = refusal(400, "Hours per day must contain a value between 0.01 and 24", 400);
const numeric = ({ body }) => body.hoursPerDay == null || typeof body.hoursPerDay === "number" ? undefined : unseen("The hoursPerDay is recorded only as a number.", "body.hoursPerDay");
const hoursPerDay = input => numeric(input) ?? (input.body.hoursPerDay <= 0 ? invalid("Assignment hours per day should be greater than zero.") :
    input.body.hoursPerDay < 0.01 || input.body.hoursPerDay > 24 ? wrongHours : undefined);
const required = ({ body }, field, message) => body?.[field] == null ? invalid(message) : undefined;

/** A choice that is not in its set (live-plan-lists.json rows 31, 32, 146, 151 and 153). A query says that it may be empty. */
const choice = (value, field, values, at) => value == null || values.includes(value) ? undefined :
    text(value) ? invalid(fromSet(field, values, at === "query" ? "can be empty and can be null" : "can't be empty and can be null")) :
        unseen("The " + field + " is recorded only as absent or as text.", at + "." + field);
/** Which rows of a series a request changes. Without the option, Clockify changes the one row. */
const seriesOption = (value, at) => choice(value, "seriesUpdateOption", ["THIS_ONE", "THIS_AND_FOLLOWING", "ALL"], at);
const published = ({ body }) => choice(body.statusFilter, "statusFilter", ["PUBLISHED", "UNPUBLISHED", "ALL"], "body");
const timeOfDay = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,9})?)?$/;
/** An assignment refuses a startTime that is no time of day (live-edges-of-a-period.json rows 73 to 76, live-plan-forms.json rows 144 to 146). */
const clock = ({ body: { startTime } }) => typeof startTime === "string" && !timeOfDay.test(startTime) ?
    invalid("You entered invalid value for field : [startTime]. Please make sure that the value for this field is a valid time format") : undefined;
/** A field that counts as left out when it is null (live-empty-texts.json rows 242, 243, 248 and 249, live-null-fields.json rows 399 to 407). */
const orNull = ([test, words]) => [value => value === null || test(value), "null or " + words];
/** The optional fields of an assignment write and of a publish. */
const assignmentForms = recordedForms({
    note: orNull([value => typeof value === "string", "text"]),
    // Clockify keeps this time as it was sent (live-time-forms.json rows 104 to 110, live-plan-forms.json rows 136 and 137).
    startTime: orNull([value => typeof value === "string", "text"]),
    billable: orNull([flag, "true or false"]),
    includeNonWorkingDays: orNull([flag, "true or false"]),
    // A new assignment is a draft, also with true (live-capacity.json rows 13 to 15, live-plan-forms.json row 147).
    published: [flag, "true or false"],
    notifyUsers: orNull([flag, "true or false"]),
});
/**
 * The rows of a member and of a team manager who plan, for each operation (`planners`). `closed` is refused with ADMINS_AND_PROJECT_MANAGERS
 * (live-settings-who-plans.json). The other rows have ANYONE (live-settings-everyone-plans.json): `own` is accepted and `refused` is not, both about the
 * caller's own work, and `other` is refused about another person's.
 */
const plans = {
    "scheduling.list": { closed: [26, 68], own: [26, 65] },
    "scheduling.createRecurring": { closed: [27, 69], own: [27, 66], other: [41, 80], unknownProject: [30, 69], unseenProject: [32, 71] },
    "scheduling.updateRecurring": { closed: [35, 77], own: [34, 73], other: [49, 88] },
    "scheduling.changeRecurringPeriod": { closed: [37, 79], own: [35, 74], other: [51, 90] },
    "scheduling.deleteRecurring": { closed: [43, 85], own: [40, 79], other: [55, 94] },
    "scheduling.copy": { closed: [39, 81], refused: [38, 77], other: [53, 92] },
    // The team manager's request gets 200 and publishes nothing of its own: emulator-assignments.mjs.
    "scheduling.publish": { closed: [61, 103], own: [undefined, 96], refused: [57] },
};
const everyonePlans = "live-settings-everyone-plans.json#/rows/";
const refusedPlan = (rows, role, file = everyonePlans) => ({ ...denied, source: recordings + file + rows[planners.indexOf(role)] });

/**
 * Whether somebody below administrator may plan, while the setting says that more people than the administrators do. Undefined admits the request, and null is a
 * read that keeps its answer. Not recorded: a project manager, a person of the caller's own team, and the own work in a private project of which the caller is a member.
 */
function plansBelowAdmin({ action, params, body, role, settings, seed, userId }) {
    const { whoCanCreateAssignments: who } = settings.schedulingSettings, plan = plans[action];
    if (!plan) return unrecorded;
    if (!planners.includes(role)) return unseen("While more people than the administrators may plan, this request is recorded for a member and a team manager only.", "role");
    if (sharesSchedule(role, settings)) {
        return unseen("No recording has this request while everyone sees all assignments and more people than the administrators may plan.", "settings.schedulingSettings");
    }
    if (who === "ADMINS_AND_PROJECT_MANAGERS") return refusedPlan(plan.closed, role, "live-settings-who-plans.json#/rows/");
    if (who !== "ANYONE") return unseen("schedulingSettings.whoCanCreateAssignments is recorded as ADMINS, ADMINS_AND_PROJECT_MANAGERS and ANYONE.", "settings.schedulingSettings");
    const creates = action === "scheduling.createRecurring", copies = action === "scheduling.copy", row = find(seed.assignments, params.assignmentId);
    if (params.assignmentId !== undefined && !row) return unseen("No recording has this request of this role for an assignment that does not exist.", "path.assignmentId");
    const others = [row?.userId, creates || copies ? body.userId : undefined].filter(id => id !== undefined && id !== userId);
    if (others.some(id => mayManage(userId, id, seed))) {
        return unseen("No recording shows a team manager who plans the work of a person in the own team. Say in the seed whom the TEAM_MANAGER role covers, as entities.", "seed.users");
    }
    if (others.length) return refusedPlan(plan.other, role);
    if (plan.refused?.[planners.indexOf(role)] !== undefined) return refusedPlan(plan.refused, role);
    if (action === "scheduling.list" || action === "scheduling.publish") return undefined;
    const project = find(seed.projects, creates ? body.projectId : row.projectId);
    if (project?.public === true) return undefined;
    if (creates && !project) return refusedPlan(plan.unknownProject, role);
    return creates && !seesProject(project, seed, userId) ? refusedPlan(plan.unseenProject, role) :
        unseen("No recording shows this request for the own work in a private project " + (creates ? "of which the caller is a member." : "."), "seed.projects");
}

/**
 * The scheduling module: off, it refuses every role. While everyone sees all assignments, a member and a team manager read two lists more:
 * `shared` names the recorded row of each. The other reads (`shared: true`) keep their answer, and no recording shows a project manager or a
 * write of these roles (live-settings-all-assignments.json rows 16 to 27).
 */
function scheduled(allowed, shared) {
    return input => {
        const { schedulingEnabled, schedulingSettings } = input.settings;
        if (schedulingEnabled === false) return denied;
        if (administers(input.role)) return allowed(input);
        if ((schedulingSettings?.whoCanCreateAssignments ?? "ADMINS") !== "ADMINS") return plansBelowAdmin(input);
        if (!sharesSchedule(input.role, input.settings)) return allowed(input);
        return !shared || holdsRole(input.role, "project_manager") ? unrecorded : shared === true ? allowed(input) : undefined;
    };
}
const schedule = (source, rule) => ({ http: 200, source, ...rule, role: scheduled(rule.role ?? admins, rule.shared) });
const assignment = ({ params, seed }) => find(seed.assignments, params.assignmentId) ? undefined : denied;
/**
 * Whether the project of an assignment is archived. Clockify then takes no new assignment of it, and still takes one with a finished task and one for a
 * deactivated person (measured 2026-12-23).
 */
const inArchive = (projectId, seed) => find(seed.projects, projectId)?.archived === true;
/** A copy and a longer series make new assignments too. */
const moreInArchive = ({ params, seed }) => inArchive(find(seed.assignments, params.assignmentId)?.projectId, seed) ?
    unseen("No recording copies an assignment of an archived project or changes its series.", "seed.projects") : undefined;
/** No task: Clockify checks no empty ID, and keeps it as it was sent (live-empty-texts.json rows 244 and 245). */
const noTask = ({ taskId }) => taskId == null || taskId === "";
/** An update takes the task of another project too (live-plan-forms.json row 150). */
const assignmentTask = ({ body, seed }) => noTask(body) || find(seed.tasks, body.taskId) ? undefined : invalid("Task doesn't belong to Workspace");

const rules = {
    "users.list": { http: 200, source: "reads-role-member-nulls.json#/rows/5", role: teamPage, fields: ({ query, entity }) => first(
        wholeNumber(query, "page-size", "java.lang.Integer"), pageSize(query["page-size"], "query.page-size"), memberState(query.status), joinedKind(query.memberships),
        accountState("account-statuses", text(query["account-statuses"]) && [query["account-statuses"]]), entity ? undefined : unrecorded) },
    "users.filterWorkspaceUsers": { http: 200, source: "reads-role-admin-nulls.json#/rows/44", role: teamPage,
        fields: ({ body = {} }) => first(pageSize(body.pageSize, "body.pageSize"), memberState(body.status), joinedKind(body.memberships), accountState("accountStatuses", body.accountStatuses),
            peopleForms({ body })) },
    "users.findUserTeamManagers": { http: 200, source: "reads-role-admin-nulls.json#/rows/35", state: ({ query }) => pageSize(query["page-size"], "query.page-size") },
    "users.giveRole": { http: 201, source: "repeats-fixes3.json#/rows/2", fields: roleFields, state: input => roleRequest(input, "give") },
    "users.removeRole": { http: 204, source: "reads-r13-admin.json#/rows/32", fields: roleFields, state: input => roleRequest(input, "remove") },
    "workspaces.addUser": { fields: ({ body }) => plain(body) && !Object.keys(body).length ? invalid("must not be blank") : unrecorded },
    "workspaces.addLimitedUsersWithInfo": { fields: ({ body }) => Array.isArray(body?.users) && !body.users.length ?
        invalid(EMPTY_BODY_REFUSALS["workspaces.addLimitedUsersWithInfo"].message) : unrecorded },
    "workspaces.updateUserStatus": { http: 200,
        source: "spec/evidence/cassettes/elevation/capabilities-sweep-new-actions-user-status-20261216035329273.json#/rows/25",
        fields: ({ body }) => !plain(body) ? unrecorded : statuses.has(body.status) ? undefined : invalid(fromSet("status", statuses)),
        state: statusChange },
    "workspaces.updateBillableRate": { http: 200, source: "reads-r13-admin.json#/rows/36", fields: amount("must not be null") },
    "workspaces.updateCostRate": { http: 200, source: "reads-r13-admin.json#/rows/35", fields: amount("Amount is required"), state: costRate },
    "workspaces.updateUserHourlyRate": { http: 200, source: "reads-r13-admin.json#/rows/37", fields: amount("must not be null"), state: ratedMember },
    "workspaces.updateUserCostRate": { http: 200, source: "repeats-misc.json#/rows/42", fields: amount("Amount is required"), state: input => ratedMember(input) ?? costRate(input) },
    // The recorded list of add-on webhooks (row 34) is cut, so the twin has no answer for that type.
    "webhooks.list": { http: 200, source: "live-webhooks.json#/rows/32",
        fields: ({ query }) => text(query.type) && !hookTypes.includes(query.type) ? invalid(fromSet("type", hookTypes)) : undefined,
        state: ({ query }) => query.type === undefined || listedHookTypes.includes(query.type) ? undefined : unrecorded },
    "webhooks.listForAddon": { http: 200, source: "reads-uncalled-admin.json#/rows/8" },
    "webhooks.get": { http: 200, source: "reads-r13-admin.json#/rows/19", state: webhook },
    // Clockify refuses null as a name that exists. Each webhook that a user made there had a name (admin-domain-webhooks.json rows 6 and 12).
    "webhooks.create": { http: 201, source: "reads-writes-admin.json#/rows/24", fields: webhookFields, state: input => input.body.name === null ? invalid("Webhook already exists") :
        nameTaken(input.seed.webhooks, input.body.name) ? invalid(`Webhook with name '${input.body.name}' already exists`) : triggerSource(input) },
    "webhooks.update": { http: 200, source: "reads-writes-admin.json#/rows/26", fields: webhookFields, state: input => first(webhook(input), triggerSource(input)) },
    "webhooks.delete": { http: 200, source: "lag-people-admin.json#/rows/330", state: webhook },
    "webhooks.updateToken": { http: 200, source: "reads-writes-admin.json#/rows/27", state: webhook },
    "webhooks.searchLogs": { http: 200, source: "webhook-redelivery.json#/rows/3", state: input => first(pageSize(input.query.size, "query.size"),
        text(input.body?.status) && !logStates.has(input.body.status) ? invalid(fromSet("status", logStates).replace("can't be null", "can be null")) : undefined,
        noLogDate(input), webhook(input)) },
    "webhooks.getWebhookEventStatusesWithLatestLog": { http: 200, source: "reads-role-owner-nulls.json#/rows/43", state: input => first(pageSize(input.query.size, "query.size"),
        text(input.query.statuses) && !deliveryStates.has(input.query.statuses) ? refusal(400, '400 BAD_REQUEST "Validation failure"', 3000) : undefined, webhook(input)) },
    "entityChangesExperimental.listCreated": changes("reads-role-admin-nulls.json#/rows/32"),
    "entityChangesExperimental.listUpdated": changes("reads-role-admin-nulls.json#/rows/33"),
    "entityChangesExperimental.listDeleted": changes("reads-role-admin-nulls.json#/rows/34"),
    "scheduling.list": schedule("reads-role-admin-nulls.json#/rows/36", { role: projectManagers, shared: "live-settings-all-assignments.json#/rows/16", fields: ({ query }) => first(
        wholeNumber(query, "page-size", "int", "live-plan-forms.json#/rows/63"), wholeNumber(query, "page", "int", "live-plan-forms.json#/rows/64"), queryPeriod(query),
        choice(query["sort-column"], "sort-column", ["PROJECT", "USER", "ID"], "query"), choice(query["sort-order"], "sort-order", ["ASCENDING", "DESCENDING"], "query")),
        state: ({ query }) => pageSize(query["page-size"], "query.page-size") }),
    "scheduling.listOnProject": schedule("reads-role-admin-nulls.json#/rows/41", { role: projectManagers, shared: true, fields: totalsPeriod,
        state: ({ query, params, seed }) => find(seed.projects, params.projectId) ? reversed(query) : noProject }),
    "scheduling.listPerProject": schedule("reads-role-admin-nulls.json#/rows/46", { role: projectManagers, shared: true, fields: input =>
        first(totalsPeriod(input), published(input), input.body.pageSize > 200 ? invalid("Maximum page size is 200") : undefined),
        // -1 is refused with the number as its text, and a page of 0 is empty (live-plan-forms.json rows 122 and 123).
        state: ({ body }) => body.pageSize === -1 ? invalid("-1") : body.pageSize < 0 ? unrecorded : reversed(body) }),
    "schedulingDeprecated.getProjectTotals": schedule("reads-role-admin-nulls.json#/rows/37", { role: projectManagers,
        fields: totalsPeriod, state: ({ query }) => first(pageSize(query["page-size"], "query.page-size"), reversed(query)) }),
    "scheduling.getUserCapacity": schedule("reads-role-admin-nulls.json#/rows/38", { role: ownPerson, shared: true, fields: totalsPeriod,
        state: input => first(member(input), pageSize(input.query["page-size"], "query.page-size"), reversed(input.query)) }),
    "scheduling.getUsersCapacityFiltered": schedule("reads-role-admin-nulls.json#/rows/47", { role: everyone, shared: "live-settings-all-assignments.json#/rows/19",
        fields: input => first(totalsPeriod(input), published(input), pageSize(input.body.pageSize, "body.pageSize")), state: ({ body }) => reversed(body) }),
    "scheduling.createRecurring": schedule("admin-domain-scheduling.json#/rows/3", { http: 201, fields: input => first(
        required(input, "projectId", "Project id is required"), required(input, "userId", "User id is required"),
        required(input, "hoursPerDay", "Assignment hours per day is required."),
        // A missing or wrong start gets another text than such an end (live-edges-of-a-period.json rows 57 to 69, live-plan-forms.json rows 110 to 119).
        period(input.body, "body", unnamedStart, ([name]) => unnamedStart(name)),
        hoursPerDay(input), clock(input), assignmentForms(input)),
        state: ({ body, seed }) => first(find(seed.projects, body.projectId) ? undefined : noProject, assignee({ body, seed }),
            noTask(body) || find(seed.tasks, body.taskId)?.projectId === body.projectId ? undefined : invalid("Task doesn't belong to Project"),
            reversed(body), inArchive(body.projectId, seed) ? invalid("You can not create entities for archived project") : undefined) }),
    "scheduling.updateRecurring": schedule("reads-effect-e3-admin.json#/rows/111", { fields: input => first(
        // An update takes any hours: 0, -1, 25 and 0.005 are stored (live-plan-lists.json rows 140 to 144).
        bodyPeriod(input.body), numeric(input), clock(input), assignmentForms(input), seriesOption(input.body.seriesUpdateOption, "body")),
        state: input => first(assignment(input), reversed(input.body), assignmentTask(input)) }),
    "scheduling.deleteRecurring": schedule("reads-effect-e3-admin.json#/rows/132", {
        fields: ({ query }) => seriesOption(query.seriesUpdateOption, "query"), state: assignment }),
    "scheduling.changeRecurringPeriod": schedule("reads-effect-e3-admin.json#/rows/118", { state: input => first(assignment(input), moreInArchive(input)) }),
    "scheduling.copy": schedule("reads-effect-e3-admin.json#/rows/142", { fields: input => first(required(input, "userId", "must not be null"),
        seriesOption(input.body.seriesUpdateOption, "body")),
        state: ({ params, body, seed }) => {
            const row = find(seed.assignments, params.assignmentId);
            if (!row) return refusal(404, `SCHEDULE_ASSIGNMENT with ID '${params.assignmentId}' not found`);
            return first(assignee({ body, seed }), row.hoursPerDay > 0 ? undefined : wrongHours, moreInArchive({ params, seed }));
        } }),
    "scheduling.publish": schedule("clears-r13-effect.json#/rows/25", { fields: input => first(bodyPeriod(input.body),
        choice(input.body?.viewType, "viewType", ["PROJECTS", "TEAM", "ALL"], "body"), assignmentForms(input)),
        state: ({ body }) => reversed(body) }),
};

/** The operations that a rule above decides. */
export const administrationRules = Object.keys(rules);

/**
 * What the recordings say about a request of these operations: a refusal as { status, code, message } with a source when it
 * names its own row, a success as { http, source }, a case that the twin must not answer as unseen(reason, parameter),
 * or undefined when the older rules of the twin decide.
 */
export function administrationDecision({ action, params }, { query = {}, body }, ctx) {
    const rule = rules[action];
    if (!rule || !measuredRoles.has(ctx.role)) return undefined;
    // Every recorded body of these operations is an object.
    if (body !== undefined && !plain(body)) return unseen("This request is recorded only with a body object.", "body");
    const input = { action, params, query, body, ...ctx };
    const empty = plain(body) && !Object.keys(body).length ? EMPTY_BODY_REFUSALS[action] : undefined;
    if (empty) return refusal(empty.status, empty.message, empty.code);
    for (const step of [rule.fields, rule.role ?? admins, rule.state]) {
        const answer = step?.(input);
        if (answer !== undefined) return answer ?? undefined;
    }
    // With the setting on, the recorded refusal of these roles is not the answer: it was recorded with the setting off.
    const shared = typeof rule.shared === "string" && sharesSchedule(ctx.role, ctx.settings);
    const own = ctx.settings.schedulingSettings?.whoCanCreateAssignments === "ANYONE" ? plans[action]?.own?.[planners.indexOf(ctx.role)] : undefined;
    return { http: rule.http, source: (own !== undefined ? everyonePlans + own : shared ? rule.shared : rule.source).replace(/^(?!spec)/, recordings), shared };
}

const workspaceMembership = (user, workspaceId) => ({ userId: user.id, hourlyRate: null, costRate: null, targetId: workspaceId,
    membershipType: "WORKSPACE", membershipStatus: user.status, ...membershipOf(user, workspaceId) });

/** The reads above that are answered from state, whatever decides them. */
export const administrationReads = new Set(["users.findUserTeamManagers", "scheduling.getUserCapacity",
    "scheduling.getUsersCapacityFiltered", "scheduling.listPerProject", "scheduling.listOnProject", "schedulingDeprecated.getProjectTotals",
    "entityChangesExperimental.listCreated", "entityChangesExperimental.listUpdated", "entityChangesExperimental.listDeleted"]);

/** The workspace as a write to a rate or to a member's status answers it. It lists no currencies, unlike a read of the workspace. */
const workspaceReply = context => ({ ...context.workspace, memberships: workspaceMembers(context), currencies: [] });

/** The state change of a write that a rule above admitted. Undefined for an operation that is not one of these. */
export function administrationWrite(action, { userId }, body, ctx) {
    const { state, workspace, workspaceId } = ctx, user = find(state.users, userId);
    switch (action) {
        case "users.giveRole": return () => {
            const { role, entityId, sourceType } = body;
            const source = sourceType === "USER_GROUP" ? { type: sourceType, id: entityId } : null;
            const { name } = find(role === "PROJECT_MANAGER" ? state.projects : source ? state.groups : state.users, entityId);
            const entity = { id: entityId, name, source };
            const binding = roleBinding(user, role);
            if (binding) binding.entities = [...(binding.entities ?? []), entity];
            else user.roles = [...(user.roles ?? []), { role, entities: [entity] }];
            return [{ workspaceId, userId, role: { name: role, id: entityId, source } }];
        };
        case "users.removeRole": return () => {
            const binding = roleBinding(user, body.role);
            binding.entities = binding.entities.filter(row => row.id !== body.entityId);
            if (!binding.entities.length) user.roles = user.roles.filter(row => row !== binding);
            return null;
        };
        case "workspaces.updateUserStatus": return () => {
            // The reply still has the old status, and the next read has the new one (row 2 of capabilities-new-actions-target-restore-20261216035229926.json,
            // and row 0 of the recording in the rule above, one minute later).
            const reply = workspaceReply(ctx);
            setMembershipStatus(user, body.status, ctx);
            return reply;
        };
        case "workspaces.updateBillableRate":
        case "workspaces.updateCostRate":
        case "workspaces.updateUserHourlyRate":
        case "workspaces.updateUserCostRate": {
            const field = /CostRate$/.test(action) ? "costRate" : "hourlyRate";
            const currency = workspace.hourlyRate?.currency ?? workspace.costRate?.currency;
            if (!Number.isSafeInteger(body.amount) || body.amount < 0) {
                return outside("The twin stores a rate only when body.amount is a whole number from 0.", "body.amount");
            }
            if (!currency) return outside("The workspace holds no rate with a currency.");
            if (body.currency !== undefined && body.currency !== currency) {
                return outside("The twin stores a rate only when body.currency is absent or " + currency + ".", "body.currency");
            }
            return () => {
                const listed = workspace.memberships ??= [];
                if (userId !== undefined && !listed.some(row => row.userId === userId)) listed.push(workspaceMembership(user, workspaceId));
                for (const holder of userId === undefined ? [workspace] : workspaceMember(userId, { workspace, state })) holder[field] = { amount: body.amount, currency };
                newRate(userId === undefined ? WORKSPACE_RATE : PERSON_RATE, field, body.since, ctx, entry => userId === undefined || entry.userId === userId);
                return workspaceReply(ctx);
            };
        }
    }
    return undefined;
}
