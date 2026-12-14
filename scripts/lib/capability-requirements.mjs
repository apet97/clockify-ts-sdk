import { isDeepStrictEqual as equal } from "node:util";

const writes = new Set(["timeEntries.create", "timeEntries.createForUser", "timeEntries.update",
    "timeEntries.startTimer", "timeEntries.updateForUser"]);
const requirements = [
    ["forceProjects", "project", "projectId", "required-field"],
    ["forceTasks", "task", "taskId", "required-task"],
    ["forceTags", "tag", "tagIds", "required-tag"],
    ["forceDescription", "description", "description", "required-description"],
];
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const instant = (value) => typeof value === "string" && Number.isFinite(Date.parse(value));

// Record the age of the requested start on the local clock at dispatch.
// A missing end or a formatted date alone cannot distinguish the two controls.
export function timerStartConfirmed(action, row, recordedAt) {
    const { startOffsetMs } = row.observed ?? {};
    const variant = row.entity?.timerStart;
    if (variant === undefined && startOffsetMs === undefined) return true;
    const body = row.request?.body;
    if (action !== "timeEntries.create" || row.method !== "POST" || row.entity?.mode !== "timer" ||
        !instant(body?.start) || body.end != null || !Number.isSafeInteger(startOffsetMs) || !instant(recordedAt)) return false;
    // The recorder stamps the run before its first request. The timer input
    // can predate the run, but the local wire guard that measured its age cannot.
    if (Date.parse(body.start) + startOffsetMs < Date.parse(recordedAt)) return false;
    return variant === "current" ? startOffsetMs >= 0 && startOffsetMs < 2000 :
        variant === "backdated" && startOffsetMs >= 65000 && startOffsetMs < 67000;
}

// A related creation right can affect more than POST. The owner settings
// don't contain the team manager's own checkbox.
export const linkedCreation = {
    "clients.get": "onlyAdminsCreateProject",
    "projects.updateTemplate": "onlyAdminsCreateProject",
    "tasks.update": "onlyAdminsCreateTask",
};

function managerFacts(run, row, action, settings, result) {
    const column = linkedCreation[action];
    if (row.role === "team_manager" && column && settings[column] === true) {
        const create = column === "onlyAdminsCreateProject" ? "createProject" : "addTaskOnProject";
        const choices = new Set(run.rows.filter(r => r.settings === row.settings && r.role === row.role &&
            r.case === "probe" && r.operationId === create && r.method === "POST" &&
            typeof r.entity?.teamManagerCreation === "boolean" && [201, 403].includes(r.status))
            .map(r => r.entity.teamManagerCreation));
        if (choices.size > 1) return;
        if (choices.size) {
            const [choice] = choices;
            if (result.teamManagerCreation !== undefined && result.teamManagerCreation !== choice) return;
            result.teamManagerCreation = choice;
        }
    }
    if (action === "timeEntries.listInProgress" && row.role?.endsWith("_manager") &&
        settings.onlyAdminsSeeAllTimeEntries === true && result.managerEntryVisibility === undefined) {
        const reads = run.rows.filter(r => r.role === row.role && r.settings === row.settings &&
            r.case === "probe" && r.operationId === "getWorkspaceInfo" && r.status === 200);
        const read = reads[0]?.response;
        if (reads.length === 1 && read?.id && read.id === run.rows[0].response?.id &&
            read.featureSubscriptionType === row.plan && read.workspaceSettings?.onlyAdminsSeeAllTimeEntries === false &&
            read.workspaceSettings?.onlyAdminsSeePublicProjectsEntries === false) {
            result.managerEntryVisibility = "all";
        }
    }
    return result;
}

function present(field, value) {
    if (value == null) return false;
    if (field === "description") {
        // "Example" is the recorder's placeholder, including for empty strings.
        if (typeof value === "string" && value !== "Example") return value.trim() !== "";
    } else if (field === "tag") {
        if (Array.isArray(value) && value.every(id)) return value.length > 0;
    } else if (id(value)) return true;
}

// A PATCH has only an end timestamp. Require the immediately preceding
// successful timer POST and a single in-progress read by the target user.
// The caller stopping someone else's timer can have a different role.
// A changed end is evidence about the saved duration only. Reuse the
// identity and running-entry checks without approving a different end
// as a successful exact write in the permission table.
export function timerInterval(rows, index) {
    const stop = rows[index];
    const end = stop.response?.timeInterval?.end;
    if (stop.operationId !== "patchWorkspacesWorkspaceIdUserUserIdTimeEntries" || stop.status !== 200 ||
        stop.entity?.subject !== "self" || !instant(end)) return;
    const body = timerInput(rows, index, stop.entity, requirements, end);
    if (!body) return;
    const requested = Date.parse(stop.request.body.end) - Date.parse(body.start);
    const saved = Date.parse(end) - Date.parse(body.start);
    if (requested > 0 && saved > 0) return { requested, saved };
}

// The final in-progress read must be adjacent to the stop. At most two
// complete, empty responses to that exact same request may precede it.
export function timerSeed(rows, index) {
    const check = rows[index - 1];
    let prior = index - 2;
    while (rows[prior]?.case === "core-timer-pending") {
        const row = rows[prior--];
        if (index - prior > 4 || check?.case !== "core-timer-check" || row.lastPage !== true ||
            row.status !== 200 || !equal(row.response, []) || !equal(row.request, check.request) ||
            ["operationId", "method", "role", "plan", "settings", "tokenType", "region"].some(key => row[key] !== check[key])) return;
    }
    return rows[prior];
}

function timerInput(rows, index, entity, active, observedEnd) {
    const seed = timerSeed(rows, index), check = rows[index - 1], stop = rows[index];
    const entry = seed?.response, input = seed?.request?.body, body = stop.request?.body;
    if (entity.running !== true || !id(entry?.id) || !id(entry.userId) || !id(entry.workspaceId) ||
        !instant(input?.start) || input.end != null || !instant(body?.end) || !equal(body, { end: body.end }) ||
        seed.method !== "POST" || seed.operationId !== "postWorkspacesWorkspaceIdTimeEntries" || seed.status !== 201 ||
        seed.request.path !== "/workspaces/" + entry.workspaceId + "/time-entries" ||
        check?.method !== "GET" || check.operationId !== "getWorkspacesWorkspaceIdUserUserIdTimeEntries" ||
        check.status !== 200 || check.role !== seed.role || check.lastPage !== true ||
        check.request?.query?.["in-progress"] !== "true" || !Array.isArray(check.response) || check.response.length !== 1 ||
        check.request.path !== "/workspaces/" + entry.workspaceId + "/user/" + entry.userId + "/time-entries" ||
        stop.method !== "PATCH" || stop.request.path !== check.request.path ||
        entity.subject !== (stop.role === seed.role ? "self" : "other") ||
        ["settings", "plan", "region", "tokenType"].some((key) => seed[key] !== stop[key] || check[key] !== stop[key])) return;

    const matches = (item, end) => item?.id === entry.id && item.userId === entry.userId &&
        item.workspaceId === entry.workspaceId && Date.parse(item.timeInterval?.start) === Date.parse(input.start) &&
        (end ? Date.parse(item.timeInterval.end) === Date.parse(end) : item.timeInterval.end === null);
    const current = check.response[0];
    if (!matches(entry) || !matches(current) || (stop.status === 200 && !matches(stop.response, observedEnd ?? body.end))) return;
    for (const [, field, key] of active) {
        const value = input[key] ?? null;
        if (!equal(entry[key], value) ||
            (seed.entity && Object.hasOwn(seed.entity, field) && seed.entity[field] !== present(field, value))) return;
        // An omitted description is null on the POST receipt, and can become
        // a redacted empty string on GET. Never infer presence from that GET.
        const consistent = (item) => equal(item[key], value) ||
            (field === "description" && value === null && item[key] === "Example");
        if (!consistent(current) || (stop.status === 200 && !consistent(stop.response))) return;
    }
    return input;
}

// Reports can be seeded with a timer if manual POSTs are disabled. Never
// use a later unrelated stop, or count the in-progress receipt as time.
export function stoppedReportSeed(run, start, before) {
    let current = start + 1;
    while (current < before && run.rows[current]?.case === "core-timer-pending") current++;
    if (current + 1 >= before || timerSeed(run.rows, current + 1) !== run.rows[start]) return;
    const seed = run.rows[start], check = run.rows[current], stop = run.rows[current + 1];
    if (seed?.case !== "core-timer-seed" || check?.case !== "core-timer-check" ||
        stop?.case !== "core-timer-seed" || stop.status !== 200 ||
        stop.operationId !== "patchWorkspacesWorkspaceIdUserUserIdTimeEntries" ||
        run.settings[seed.settings]?.timeTrackingMode !== "STOPWATCH_ONLY" ||
        !timerInput(run.rows, current + 1, { subject: "self", running: true }, requirements)) return;
    return stop.response;
}

// Duplicating an entry has no body. Read the missing fields from the original
// POST, not the redacted GET description. Both the actor and target must agree.
function duplicateFacts(run, index, entity) {
    const { rows } = run;
    const row = rows[index], check = rows[index - 1];
    if (check?.case !== "duplicate-source-check") return { ...entity };
    const entry = check.response;
    if (!id(entry?.workspaceId) || !id(entry.id) || !id(entry.userId)) return;
    const root = "/workspaces/" + entry.workspaceId;
    const path = root + "/user/" + entry.userId + "/time-entries/" + entry.id + "/duplicate";
    const seed = rows.slice(0, index - 1).find((r) => r.case === "duplicate-source" && r.response?.id === entry.id);
    const body = seed?.request?.body;
    if (!body || seed.status !== 201 || seed.role !== row.role || seed.method !== "POST" ||
        seed.request.path !== root + "/time-entries" || seed.response.userId !== entry.userId ||
        seed.response.workspaceId !== entry.workspaceId || check.status !== 200 || check.role !== "owner" ||
        check.method !== "GET" || check.request?.path !== root + "/time-entries/" + entry.id ||
        check.settings !== row.settings || !equal(row.request, { path, query: {} }) ||
        entity.subject !== "self" || entity.approved !== false || entity.locked !== false ||
        entry.isLocked !== false || entry.approvalRequestId || entry.billable !== false ||
        !instant(body.start) || !instant(body.end) || entry.timeInterval?.start !== body.start ||
        entry.timeInterval.end !== body.end) return;
    const facts = { ...entity };
    for (const [, field, key] of requirements) {
        const value = body[key] ?? null, supplied = present(field, value);
        if (supplied === undefined || (Object.hasOwn(facts, field) && facts[field] !== supplied) ||
            !equal(seed.response[key], value) || (!equal(entry[key], value) &&
                !(field === "description" && value === null && entry[key] === "Example"))) return;
        facts[field] = supplied;
    }
    return facts;
}

// An opaque error is usable only when the identical source could be copied
// before the one switch changed. Verify both inventories, the successful
// copy's removal, and the restored profile. Never infer a reason from 501.
export function duplicateControl(run, index) {
    const { rows, settings } = run;
    const row = rows[index];
    if (row?.case !== "probe" || row.method !== "POST" || row.status !== 400 || row.code !== 501 ||
        rows[index - 1]?.case !== "duplicate-source-check") return;
    const facts = duplicateFacts(run, index, row.entity);
    if (!facts) return;
    const control = rows.slice(0, index).findIndex((r) => r.case === "probe" && r.operationId === row.operationId &&
        r.method === row.method && r.role === row.role && equal(r.request, row.request) && equal(r.entity, row.entity) &&
        r.plan === row.plan && r.tokenType === row.tokenType && r.region === row.region && r.status === 201);
    if (control < 1 || rows[control - 1].case !== "duplicate-source-check" ||
        !equal(duplicateFacts(run, control, row.entity), facts)) return;
    const base = rows[control].settings, prior = settings[base], active = settings[row.settings];
    const change = requirements.find(([name, field]) => prior?.[name] === false && !facts[field] &&
        equal({ ...prior, [name]: true }, active));
    const restored = rows.at(-1);
    if (!change || restored?.case !== "module-final" || restored.status !== 200 || restored.settings !== base ||
        !rows.slice(control + 4, index).some((r) => r.case === "requirement-enabled" && r.role === "owner" &&
            r.operationId === "getWorkspaceInfo" && r.status === 200 && r.settings === row.settings)) return;
    const entry = rows[index - 1].response, copy = rows[control].response, removed = rows[control + 2];
    const root = "/workspaces/" + entry.workspaceId;
    const inventory = (i, profile, length) => {
        const r = rows[i];
        return r?.case === "duplicate-inventory" && r.role === "owner" && r.status === 200 && r.lastPage === true &&
            r.request?.path === root + "/user/" + entry.userId + "/time-entries" && r.settings === profile &&
            Array.isArray(r.response) && r.response.length === length && r.response.some((v) => equal(v, entry));
    };
    if (!equal(rows[control - 1].response, entry) || !id(copy?.id) || copy.id === entry.id ||
        copy.userId !== entry.userId || copy.workspaceId !== entry.workspaceId ||
        !inventory(control + 1, base, 2) || !rows[control + 1].response.some((v) => v.id === copy.id) ||
        removed?.case !== "duplicate-cleanup" || removed.method !== "DELETE" || removed.role !== "owner" ||
        removed.status !== 204 || removed.request?.path !== root + "/time-entries/" + copy.id ||
        !inventory(control + 3, base, 1) || !inventory(index + 1, row.settings, 1)) return;
    return base;
}

// Complete only fields required in this profile. An older label may omit a
// field, but a contradictory label must never become a second observation.
export function completeRequiredFacts(run, index, action, entity) {
    if (!record(entity)) return;
    if (action === "timeEntries.duplicate") return duplicateFacts(run, index, entity);
    const result = { ...entity };
    const row = run?.rows?.[index], settings = run?.settings?.[row?.settings];
    if (!writes.has(action)) return row && settings ? managerFacts(run, row, action, settings, result) : result;
    if (!row || !record(settings)) return;
    // The manager's billable checkbox covers creation and edits. The
    // original POST control recorded the checkbox on the companion PUT.
    // Use only the same manager, same run and same workspace snapshot.
    if (action === "timeEntries.create" && entity.billable === true && row.role?.endsWith("_manager") &&
        settings.onlyAdminsCanChangeBillableStatus === true) {
        const choices = new Set(run.rows.filter((r) => r.role === row.role && r.settings === row.settings &&
            r.operationId === "putWorkspacesWorkspaceIdTimeEntriesTimeEntryId" && r.case === "probe" &&
            r.entity?.subject === "self" && r.entity.changesBillable === true &&
            typeof r.entity.managerBillableEdit === "boolean").map((r) => r.entity.managerBillableEdit));
        if (choices.size !== 1) return;
        const [choice] = choices;
        if (result.managerBillableEdit !== undefined && result.managerBillableEdit !== choice) return;
        result.managerBillableEdit = choice;
    }
    const active = requirements.filter(([setting]) => settings[setting] === true);
    if (action === "timeEntries.updateForUser" && run.rows[index - 2]?.case === "core-timer-pending" &&
        !timerInput(run.rows, index, entity, requirements)) return;
    if (!active.length) return result;

    // In early sweeps the completed entry used to seed reports omitted
    // the Kiosk annotation. The workspace read records its UI control.
    // Preserve that condition just as for the dedicated missing-field POSTs.
    if (action === "timeEntries.create" && entity.mode === "manual" &&
        (settings.forceTags || settings.forceDescription) && settings.kioskEnabled === undefined &&
        run.rows[0]?.observed === "ui-kiosk-off") {
        if (entity.kiosk === true) return;
        result.kiosk = false;
    }

    let input = row.request?.body;
    if (action === "timeEntries.updateForUser") {
        input = timerInput(run.rows, index, entity, active);
    } else if (action === "timeEntries.startTimer") {
        // This catalog name is the bulk PUT. A single entity cannot explain
        // multiple replacements, even if all of them have the same fields.
        if (!Array.isArray(input) || input.length !== 1 || !id(input[0]?.id)) return;
        input = input[0];
    } else if (!row.request && row.status === 400 && active.length === 1) {
        // A named refusal can corroborate an explicit absence on an older
        // row without a body. It cannot supply a missing fact.
        const [, field, , reason] = active[0];
        return row.observed === reason && entity[field] === false ? result : undefined;
    }
    if (!record(input) || !instant(input.start)) return;
    for (const [, field, key, reason] of active) {
        const supplied = present(field, input[key]);
        if (supplied === undefined || (Object.hasOwn(entity, field) && entity[field] !== supplied) ||
            (row.observed === reason && supplied)) return;
        result[field] = supplied;
    }
    return result;
}

// Require the paired nonbillable POST, both owner readbacks, disposal
// and a second empty search after the named billable refusal.
export function refusedBillableStart(row, rows) {
    if (row.case !== "probe" || row.status !== 400 || row.code !== 501 || !equal(row.response, { code: 501 }) ||
        row.operationId !== "postWorkspacesWorkspaceIdTimeEntries" || row.observed !== "billable-create-refused" || row.entity?.billable !== true ||
        row.request?.body?.billable !== true || row.entity.mode !== "manual" || row.entity.subject !== "self" ||
        row.entity.project !== false || !/^zz-sdk-test-\d{17}-billable-[a-z-]+-start$/.test(row.request.body.description)) {
        return false;
    }
    const at = rows.indexOf(row);
    const prior = rows[at - 5], saved = prior?.response;
    if (prior?.observed !== "billable-control-confirmed" || prior.case !== "billable-fixture" || prior.status !== 201 ||
        prior.role !== row.role || prior.settings !== row.settings || prior.operationId !== row.operationId ||
        prior.request?.path !== row.request.path || !equal(prior.request.body, { ...row.request.body, billable: false }) ||
        !id(saved?.id) || !id(saved.workspaceId) || !id(saved.userId) || saved.billable !== false ||
        saved.description !== row.request.body.description || saved.projectId || saved.taskId || saved.tagIds?.length) return false;
    const item = row.request.path + "/" + saved.id;
    const owner = (r, name, status) => r?.role === "owner" && r.operationId === name && r.status === status &&
        r.settings === row.settings;
    const empty = (r, description) => owner(r, "getWorkspacesWorkspaceIdUserUserIdTimeEntries", 200) && r.lastPage === true &&
        r.request?.path === "/workspaces/" + saved.workspaceId + "/user/" + saved.userId + "/time-entries" &&
        r.request.query?.description === description && equal(r.response, []);
    return [rows[at - 4], rows[at - 3]].every((r) => owner(r, "getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", 200) && r.case === "billable-readback" &&
        r.request?.path === item && r.response?.id === saved.id && r.response.userId === saved.userId &&
        r.response.billable === false && r.response.description === saved.description) &&
        owner(rows[at - 2], "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", 204) && rows[at - 2].request?.path === item &&
        empty(rows[at - 1], saved.description.replace(/-start$/, "")) &&
        rows[at + 1]?.case === "billable-refusal-check" && empty(rows[at + 1], saved.description);
}
