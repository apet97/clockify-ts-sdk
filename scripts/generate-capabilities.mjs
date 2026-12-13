#!/usr/bin/env node
// Compile only registered, scoped probes and explicitly named historical cases.
// The generated SDK module contains neither the wire bodies nor the account keys.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { requiredControl } from "./lib/required-control.mjs";
import { checkElevationEvidence } from "./live/elevation-evidence.mjs";
import { sha256Hex } from "./live/live-evidence-attestation.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root));
const matrixPath = "spec/evidence/role-access-matrix.json";
const output = "wrapper/internal/capability-data.ts";
// Matrix columns and the generated SDK must have the same role order.
export const roles = Object.freeze(["owner", "team_manager", "project_manager", "member"]);
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const success = (status) => Number.isInteger(status) && status >= 200 && status < 300;

// Clockify can return the same approval roles or admin pages in a different order.
function canonical(value) {
    if (Array.isArray(value)) {
        return value.map(canonical).sort((a, b) => {
            const left = JSON.stringify(a);
            const right = JSON.stringify(b);
            return left < right ? -1 : left > right ? 1 : 0;
        });
    }
    if (!record(value)) return value;
    // Keep repeated history parameters in their observed order.
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, key === "changes" ? value[key] : canonical(value[key])]));
}

function fieldReason(entity) {
    if (!entity.fieldType || entity.fieldType === "TXT") return "required-custom-field";
    return entity.fieldType === "NUMBER" ? "required-number-field" : "required-typed-field";
}

// For the reversed transition, require a new, billable, completed entry and
// the owner's independent readback. Other billable fixtures are setup only.
function billableStart(run, index) {
    const row = run.rows[index];
    const read = run.rows[index + 1];
    const entry = row?.response;
    const body = row?.request?.body;
    if (!entry?.id || !entry.userId || !entry.workspaceId || row.status !== 201 || row.case !== "probe" ||
        row.observed !== "billable-create-confirmed" || body?.billable !== true ||
        !isDeepStrictEqual(Object.keys(body).sort(), ["billable", "description", "end", "start"]) ||
        row.operationId !== "postWorkspacesWorkspaceIdTimeEntries" ||
        !isDeepStrictEqual(row.entity, {
            subject: "self", project: false, approved: false, locked: false, mode: "manual", billable: true,
        }) || read?.case !== "billable-readback" || read.role !== "owner" || read.status !== 200 ||
        read.method !== "GET" || read.settings !== row.settings ||
        read.request.path !== "/workspaces/" + entry.workspaceId + "/time-entries/" + entry.id) return false;
    return [entry, read.response].every((r) => r?.id === entry.id && r.userId === entry.userId &&
        r.workspaceId === entry.workspaceId && r.type === "REGULAR" && r.billable === true &&
        r.isLocked === false && r.approvalRequestId == null && !r.projectId && !r.taskId && !r.tagIds?.length &&
        r.description === body.description && Date.parse(r.timeInterval?.start) === Date.parse(body.start) &&
        Date.parse(r.timeInterval?.end) === Date.parse(body.end));
}

// The workspace response alone cannot distinguish these UI choices. Omitted
// annotations must not turn a scoped observation into a general permission.
function explicitSwitches(action, role, settings, entity) {
    // The approved-entry control only sent an identical replacement.
    if (action === "timeEntries.update" && entity.approved === true && entity.unchanged !== true) return false;
    if (role.endsWith("_manager")) {
        if (entity.subject === "other" && settings.onlyAdminsSeeAllTimeEntries === true &&
            !["all", "public", "own"].includes(entity.managerEntryVisibility)) return false;
        if (action === "timeEntries.update" && settings.onlyAdminsCanChangeBillableStatus === true &&
            typeof entity.managerBillableEdit !== "boolean") return false;
    }
    const creationSwitch = {
        "projects.create": "onlyAdminsCreateProject", "clients.create": "onlyAdminsCreateProject",
        "tasks.create": "onlyAdminsCreateTask", "tags.create": "onlyAdminsCreateTag",
    }[action];
    if (creationSwitch && settings[creationSwitch] === true && typeof entity.teamManagerCreation !== "boolean") return false;
    if (action.startsWith("timeEntries.") && entity.fieldType === "CHECKBOX") {
        // The measured required and optional checkbox controls both cleared
        // the default. An unchecked submission still supplied a value.
        if (entity.checkboxDefault !== null) return false;
        if (action === "timeEntries.createForUser" && typeof entity.customFieldSupplied !== "boolean") return false;
        return entity.customFieldSupplied === true ? typeof entity.customFieldChecked === "boolean" :
            entity.customFieldChecked === undefined;
    }
    return entity.checkboxDefault === undefined && entity.customFieldChecked === undefined;
}

// These report probes target one user and optionally one public project.
// Resolve both against setup in this cassette. An empty 200 does not prove
// visibility of the seeded entries, even when the request itself was valid.
function reportControl(run, index, action) {
    const { request, response, status, entity, role } = run.rows[index];
    const body = request?.body;
    const single = (filter) => filter?.contains === "CONTAINS" && Array.isArray(filter.ids) &&
        filter.ids.length === 1 && typeof filter.ids[0] === "string" ? filter.ids[0] : undefined;
    const user = single(body?.users);
    const project = single(body?.projects);
    if (!user || (body.projects !== undefined && !project) || !["self", "other"].includes(entity.subject)) return false;
    const access = run.feature === "capabilities";
    if (access && entity.subject === "other" && (typeof body.description !== "string" || !body.description)) return false;
    const prior = run.rows.slice(0, index);
    if (project) {
        const fixture = prior.find((r) => r.operationId === "createProject" && r.status === 201 && r.response?.id === project);
        if (fixture?.response.public !== true || fixture.response.archived !== false || entity.visibility !== "public") return false;
        if (access && (entity.project !== true || entity.archived !== false)) return false;
    } else if (entity.visibility !== undefined || entity.project === true) return false;
    const entries = prior.filter((r) => r.operationId === "postWorkspacesWorkspaceIdTimeEntries" && r.status === 201 &&
        r.response?.userId === user && (r.response.projectId ?? undefined) === project &&
        (body.description === undefined || body.description === r.response.description));
    if (!entries.length || !entries.every((r) => r.response.id && (r.role === role ? "self" : "other") === entity.subject &&
        Date.parse(r.response.timeInterval?.start) >= Date.parse(body.dateRangeStart) &&
        Date.parse(r.response.timeInterval?.end) <= Date.parse(body.dateRangeEnd))) return false;
    if (status === 403) return true;
    const seconds = entries.reduce((total, { response: { timeInterval } }) =>
        total + (Date.parse(timeInterval?.end) - Date.parse(timeInterval?.start)) / 1000, 0);
    const totals = response?.totals;
    if (!(seconds > 0) || totals?.length !== 1 || totals[0]?.totalTime !== seconds ||
        totals[0].entriesCount !== entries.length) return false;
    if (action === "reports.detailed") {
        const results = response.timeentries;
        return Array.isArray(results) && results.length === entries.length && entries.every(({ response: expected }) =>
            results.some((r) => r?._id === expected.id && r.userId === user && (r.projectId ?? undefined) === project));
    }
    const group = response.groupOne?.[0];
    if (response.groupOne?.length !== 1 || group?.duration !== seconds) return false;
    const child = group.children?.[0];
    if (action === "reports.weekly") return group._id === user && group.children?.length === 1 &&
        child?.duration === seconds && child._id === (project ?? null);
    const groups = project ? (access ? ["PROJECT", "USER"] : ["PROJECT"]) : ["PROJECT", "TASK"];
    return isDeepStrictEqual(body.summaryFilter?.groups, groups) && group._id === (project ?? null) &&
        (groups[1] !== "USER" || (group.children?.length === 1 && child?._id === user && child.duration === seconds));
}

// A generic 400/501 alone says nothing about billability. Check the exact
// description-only PUT on the same entry, the readbacks bracketing the second
// PUT and the cleanup before looking for the successful alternate profile.
function billableEdit(run, index) {
    const row = run.rows[index];
    if (!row?.entity || (row.entity.billable === true && (row.case !== "probe" ||
        row.observed !== "true-to-false-confirmed" || row.status !== 200))) return false;
    const fixture = run.rows[index - 4];
    const control = run.rows[index - 2];
    const before = run.rows[index - 1];
    const after = run.rows[index + 1];
    const cleanup = run.rows[index + 3];
    const path = row.request?.path;
    const body = row.request?.body;
    const previous = control?.request?.body;
    const entry = fixture?.response;
    const initial = row.entity.billable;
    if (!path || !body || !previous || row.entity.changesBillable !== true || typeof initial !== "boolean" ||
        row.entity.subject !== "self" || row.entity.project !== false ||
        row.entity.approved !== false || row.entity.locked !== false ||
        (initial ? !billableStart(run, index - 4) : fixture?.case !== "billable-fixture") ||
        fixture.role !== row.role || fixture.settings !== row.settings || fixture.status !== 201 ||
        entry?.billable !== initial || !entry.id || !entry.userId || !entry.workspaceId ||
        path !== "/workspaces/" + entry.workspaceId + "/time-entries/" + entry.id ||
        !/^zz-sdk-test-\d{17}-billable-(?:owner|team-manager|project-manager|member)-change$/.test(body.description) ||
        !body.description.endsWith("-" + row.role.replace("_", "-") + "-change") ||
        previous.description !== body.description.replace(/-change$/, "-control") ||
        control?.case !== "probe" || control.operationId !== row.operationId || control.role !== row.role ||
        control.settings !== row.settings || control.request.path !== path || control.status !== 200 ||
        !isDeepStrictEqual(control.entity, { ...row.entity, changesBillable: false }) ||
        control.observed !== "description-only-confirmed" || previous.billable !== initial || body.billable !== !initial ||
        !isDeepStrictEqual({ ...previous, description: body.description, billable: !initial }, body) ||
        cleanup?.case !== "billable-cleanup" || cleanup.role !== "owner" || cleanup.request?.path !== path ||
        cleanup.method !== "DELETE" || cleanup.status !== 204 || run.rows.at(-1)?.case !== "billable-settings") return false;
    return [before, after].every((r) => {
        const expected = r === after && row.status === 200 ? body : previous;
        const value = r?.response;
        return r?.case === "billable-readback" && r.role === "owner" && r.status === 200 && r.method === "GET" &&
            r.request?.path === path && value?.id === entry.id && value.userId === entry.userId &&
            value.workspaceId === entry.workspaceId && value.projectId == null && value.taskId == null &&
            !value.tagIds?.length && value.isLocked === false && value.approvalRequestId == null &&
            value.billable === expected.billable && value.description === expected.description &&
            value.timeInterval?.start === body.start && value.timeInterval?.end === body.end;
    });
}

function outcome(action, row) {
    if (success(row.status)) return ["supported"];
    const fieldAction = ["timeEntries.create", "timeEntries.createForUser"].includes(action) ||
        (action === "timeEntries.updateForUser" && row.entity?.running === true);
    if (fieldAction && row.observed === "omission-refused" &&
        row.status === 400 && row.code === 501 && row.entity?.requiredCustomField === true &&
        row.entity.customFieldSupplied !== true) return ["restricted", fieldReason(row.entity)];
    const entry = action.startsWith("timeEntries.");
    if (entry && row.status === 403 && row.code === 1003 && row.entity?.locked === true) return ["restricted", "locked"];
    if (entry && row.status === 403 && row.code === 4005) return ["restricted", "approved"];
    if (row.status === 400 || row.status === 403) {
        if (["required-field", "required-task", "required-tag", "required-description", "archived", "locked"].includes(row.observed)) return ["restricted", row.observed];
        if (row.status === 403) return ["restricted"];
    }
    return undefined;
}

// A 400/501 alone has no permission meaning. An entity comparison also needs
// the same actor's successful active public control and an owner success on the
// target state. Describe the refused combination without assigning a cause.
function entryControls(row, entity, run) {
    const body = row.request?.body;
    if (row.case !== "probe" || row.role === "owner" || entity.mode !== "manual" || entity.subject !== "self" ||
        entity.project !== true || entity.locked !== false || entity.approved !== false ||
        !body?.projectId || typeof body.description !== "string" || !body.description.startsWith("zz-sdk-test-") ||
        Date.parse(body.end) - Date.parse(body.start) !== 60000 ||
        Object.keys(body).some((key) => !["start", "end", "description", "projectId", "taskId"].includes(key))) return;
    const privateProject = entity.visibility === "private";
    if (privateProject && entity.projectMember !== false) return;
    if (!privateProject && !entity.archived && entity.taskStatus !== "DONE") return;
    const fixture = (r) => r.case === "setup" && r.role === "owner" && success(r.status);
    if (!run.rows.some((r) => fixture(r) && r.response?.id === body.projectId &&
        r.response.archived === entity.archived && r.response.public === !privateProject)) return;
    if (body.taskId && !run.rows.some((r) => fixture(r) && r.response?.projectId === body.projectId &&
        r.response.id === body.taskId && r.response.status === entity.taskStatus)) return;
    const owner = { ...entity, ...(privateProject && { projectMember: true }) };
    const active = { ...entity, archived: false, visibility: "public", ...(body.taskId && { taskStatus: "ACTIVE" }) };
    delete active.projectMember;
    return [["owner", owner], [row.role, active]];
}

// Compare the same disposable field on the same operation and actor. The
// numeric 400/501 error alone says nothing about whether a field is required.
function confirmedValue(run, row) {
    const body = row.request?.body;
    const field = body?.customFields?.[0];
    if (row.observed !== "field-readback-confirmed" || row.status !== 201 ||
        row.entity?.customFieldSupplied !== true || body?.customFields?.length !== 1 ||
        !field?.customFieldId || field.sourceType !== "WORKSPACE" || !row.response?.id) return false;
    return run.rows.some((read) => read.case === "entry-field-value-check" && read.status === 200 &&
        read.method === "GET" && read.response?.id === row.response.id && read.response.userId === row.response.userId &&
        read.response.customFieldValues?.some((v) => v?.customFieldId === field.customFieldId));
}

function checkedField(run, entity) {
    if (entity.kiosk !== false || entity.subject !== "self" || entity.task !== false ||
        entity.approved !== false || entity.locked !== false || entity.customFieldSupplied === true ||
        typeof entity.requiredCustomField !== "boolean") return;
    const required = entity.requiredCustomField;
    const marker = required ? "ui-kiosk-off-required-checked" : "ui-kiosk-off-optional-checked";
    const inventory = run.rows.find((r) => r.observed === marker && r.case === "entry-field-inventory" &&
        r.operationId === "listWorkspaceCustomFields" && r.status === 200);
    const type = entity.fieldType ?? "TXT";
    if (!Array.isArray(inventory?.response)) return;
    const field = inventory.response.find((f) => f?.required === required && f.type === type &&
        f.status === "VISIBLE" && f.entityType === "TIMEENTRY" &&
        /^zz-sdk-test-\d{17}-entry-(txt|number|checkbox|link|single|multiple)$/.test(f.name));
    if (!field?.id || !["TXT", "NUMBER", "CHECKBOX", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE"].includes(type)) return;
    return field;
}

// Require both sides of a timer control. Check the last active timer, the
// independent read after the PATCH and the exact cleanup, including on refusals.
function stopOmission(run, index, profile, entity) {
    const field = checkedField(run, entity);
    const row = run.rows[index];
    const target = row.request?.path?.split("/").at(-2);
    const body = row.request?.body;
    if (!field || !target || entity.running !== true || !body?.end || Object.keys(body).length !== 1 ||
        !Number.isFinite(Date.parse(body.end)) || (entity.requiredCustomField
            ? row.observed !== "field-reference-only" || row.status !== 400 || row.code !== 501
            : row.observed !== "omission-accepted" || row.status !== 200)) return;
    const before = run.rows[index - 1], after = run.rows[index + 1];
    if (before?.case !== "entry-field-timer-check" || before.role !== row.role || before.lastPage !== true ||
        before.status !== 200 || before.response?.length !== 1 || after?.case !== "entry-field-stop-after" ||
        after.role !== "owner" || after.status !== 200) return;
    const timer = before.response[0], saved = after.response;
    if (!timer?.id || timer.userId !== target || timer.timeInterval?.end !== null ||
        !(Date.parse(timer.timeInterval.start) < Date.parse(body.end)) || saved?.id !== timer.id || saved.userId !== target ||
        typeof timer.description !== "string" || !timer.description.endsWith("-field-stop") ||
        saved.description !== timer.description || Boolean(timer.projectId) !== entity.project ||
        saved.projectId !== timer.projectId || timer.taskId || saved.taskId ||
        !timer.customFieldValues?.some((v) => v.customFieldId === field.id) ||
        (entity.requiredCustomField ? saved.timeInterval?.end !== null : Date.parse(saved.timeInterval?.end) !== Date.parse(body.end))) return;
    const deleted = run.rows.slice(index + 2).some((r) => r.case === "entry-field-entry-cleanup" &&
        r.method === "DELETE" && r.status === 204 && r.request.path.endsWith("/" + timer.id));
    if (!deleted || !run.rows.some((r) => r.case === "entry-field-settings-check" && r.status === 200)) return;
    return JSON.stringify([field.name, field.type, "stop", row.role, profile, canonical({ ...entity, requiredCustomField: false })]);
}

function fieldOmission(run, row, action, profile, entity) {
    const field = checkedField(run, entity);
    const body = row.request?.body;
    if (!field || !["timeEntries.create", "timeEntries.createForUser"].includes(action) ||
        typeof body?.description !== "string" || !body.description.startsWith("zz-sdk-test-") ||
        Boolean(body.projectId) !== entity.project || Date.parse(body.end) - Date.parse(body.start) !== 60000 ||
        Object.keys(body).some((key) => !["description", "start", "end", "projectId"].includes(key))) return;
    const { required, type } = field;
    // The controlled run promotes the supplied case only after an independent
    // GET confirmed the input value and the project and entry cleanup succeeded.
    if (required && !run.rows.some((r) => r.case === "probe" && r.role === row.role &&
        confirmedValue(run, r) && r.entity?.fieldType === type &&
        r.request.body?.customFields?.[0]?.customFieldId === field.id && r.request.body.projectId === body.projectId &&
        r.request.body.start === body.start && r.request.body.end === body.end)) return;
    return JSON.stringify([field.name, type, action, row.role, profile, body.start, body.end,
        canonical({ ...entity, requiredCustomField: false })]);
}

function historicalRows(matrix, names) {
    const cases = new Map();
    for (const row of matrix.rows) {
        const name = names.get(row.method + " " + row.route.split("?")[0]);
        const role = roles.indexOf(row.role);
        if (!name || role < 0 || !Object.hasOwn(matrix.profiles, row.profile) || row.plan !== matrix.plan) {
            throw new Error("unrecognized historical route, role, profile or plan");
        }
        const key = JSON.stringify([name, row.profile, row.case]);
        if (!cases.has(key)) cases.set(key, roles.map(() => undefined));
        const observed = cases.get(key);
        const status = success(row.status) || row.status === 403 ? row.status : null;
        const code = status === 403 && (row.code === 4005 || row.code === 1003) ? row.code : null;
        // Preserve disagreement as unknown, even if a later observation repeats one answer.
        const previous = observed[role];
        observed[role] = previous && (previous.status !== status || previous.code !== code)
            ? { status: null, code: null } : { status, code };
    }
    const rows = [];
    for (const [key, observations] of cases) {
        const statuses = observations.map((value) => value?.status ?? null);
        const codes = observations.map((value) => value?.code ?? null);
        if (statuses.some(Boolean)) rows.push([...JSON.parse(key), statuses, ...(codes.some(Boolean) ? [codes] : [])]);
    }
    return rows;
}

export function compileCapabilities({ operations, matrix, captures }) {
    // The operation catalog generator consumes this same operation-parity.json SDK mapping.
    const byId = new Map();
    const byRoute = new Map();
    for (const { operationId, sdk, method, path } of operations) {
        if (!sdk.startsWith("client.")) throw new Error("unexpected catalog SDK name");
        const action = sdk.slice("client.".length);
        byId.set(operationId, action);
        byRoute.set(method + " " + path, action);
    }
    const actions = [...byId.values()];
    if ([new Set(actions).size, byRoute.size, byId.size].some((size) => size !== operations.length)) {
        throw new Error("ambiguous operation catalog");
    }
    const observations = new Map();
    // A generic 400/501 does not identify the failed rule. Require a successful delete
    // for that role on an otherwise identical fixture in the alternate state.
    const refusals = [];
    const optionalFields = new Set();
    const transitions = new Map([
        ["tasks.delete", ["taskStatus", "ACTIVE", "DONE", "active-task"]],
        ["projects.delete", ["archived", false, true, "active-project"]],
        ["clients.delete", ["archived", false, true, "active-client"]],
        ["customFields.removeFromProject", ["fieldStatus", "VISIBLE", "INACTIVE", "visible-field"]],
    ]);
    for (const { cassette, run } of captures) {
        const requiredField = run.feature === "testkit" && run.rows.some((row) =>
            row.case === "custom-field-read" && row.observed === "ui-kiosk-off-required-checked" &&
            row.status === 200 && Array.isArray(row.response) && row.response.some((field) =>
                field.required === true && field.type === "TXT" && field.status === "VISIBLE" && field.entityType === "TIMEENTRY"));
        const reports = run.feature === "reports";
        if (run.feature !== "capabilities" && !requiredField && !reports) continue;
        for (const [index, row] of run.rows.entries()) {
            const fieldAttempt = ["entry-field-attempt", "entry-field-stop-attempt"].includes(row.case) &&
                row.status === 400 && row.code === 501;
            const billableAttempt = row.case === "billable-attempt" && row.status === 400 && row.code === 501 &&
                ["refused-unchanged", "billable-refused-unchanged"].includes(row.observed);
            if (requiredField ? !["required-field-public-project", "required-field-no-project"].includes(row.case)
                : row.case !== "probe" && row.case !== "settings-probe" && !fieldAttempt && !billableAttempt) continue;
            const action = byId.get(row.operationId);
            if (!action || action !== byRoute.get(row.method + " " + row.path)) throw new Error("unknown probe operation");
            const { role, plan, region, tokenType } = row;
            const settings = run.settings[row.settings];
            if (!roles.includes(role) || !plan || plan === "unknown" || region !== "global" || tokenType !== "apiKey"
                || !record(settings) || !Object.keys(settings).length || !record(row.entity)) continue;
            const result = outcome(action, row);
            const profile = canonical({ plan, region, tokenType, settings });
            const entity = { ...row.entity };
            if (!explicitSwitches(action, role, settings, entity)) continue;
            if (action === "timeEntries.createForUser" && entity.customFieldSupplied === true &&
                success(row.status) && !confirmedValue(run, row)) continue;
            if (action.startsWith("entityChangesExperimental.")) {
                const types = entity.changes;
                const multiple = Array.isArray(types) && types.length > 1 && types.every((t) => typeof t === "string");
                if ((!multiple && typeof types !== "string") || !isDeepStrictEqual(types, row.request?.query?.type)) continue;
            }
            if (entity.taskStatus === undefined &&
                ["tasks.update", "tasks.updateCostRate", "tasks.updateBillableRate"].includes(action)) {
                // Earlier task probes omitted status. Match the requested task and
                // project against the last response before this operation.
                const path = row.request?.path?.split("/");
                if (!path || path[3] !== "projects" || path[5] !== "tasks" || !path[4] || !path[6]) continue;
                const previous = run.rows.slice(0, index).findLast((r) => success(r.status) &&
                    ["addTaskOnProject", "updateTaskOnProject", "updateTaskCostRate", "updateTaskBillableRate"].includes(r.operationId) &&
                    r.response?.projectId === path[4] && r.response.id === path[6]);
                if (!["ACTIVE", "DONE"].includes(previous?.response?.status)) continue;
                entity.taskStatus = previous.response.status;
            }
            if (action === "customFields.removeFromProject") {
                const target = row.request?.path?.split("/").at(-1);
                const created = run.rows.find((r) => r.role === "owner" && r.operationId === "createWorkspaceCustomField" &&
                    r.status === 201 && r.response?.id === target && r.request?.body?.status === r.response?.status);
                const status = created?.response?.status;
                if (!target || !["VISIBLE", "INACTIVE"].includes(status) ||
                    (entity.fieldStatus !== undefined && entity.fieldStatus !== status)) continue;
                entity.fieldStatus = status;
            }
            if (reports && !["reports.summary", "reports.detailed", "reports.weekly"].includes(action)) continue;
            if (["reports.summary", "reports.detailed", "reports.weekly"].includes(action)) {
                const measure = row.request?.body?.amountShown;
                if (!["EARNED", "COST", "PROFIT", "HIDE_AMOUNT"].includes(measure) ||
                    (entity.measure !== undefined && entity.measure !== measure) || !reportControl(run, index, action)) continue;
                entity.measure = measure;
            }
            if (action === "approvals.list") {
                const state = row.request?.query?.status;
                if (!["APPROVED", "PENDING", "WITHDRAWN_APPROVAL"].includes(state) ||
                    (entity.approvalState !== undefined && entity.approvalState !== state)) continue;
                entity.approvalState = state;
            }
            if (action === "timeEntries.create" &&
                (entity.billable === true || row.request?.body?.billable === true || row.observed === "billable-create-confirmed") &&
                !billableStart(run, index)) continue;
            if (action === "timeEntries.create" && row.request?.body) {
                const body = row.request.body;
                entity.mode = body.end ? "manual" : "timer";
                if (requiredField || body.taskId) entity.task = Boolean(body.taskId);
                if (body.projectId) {
                    // A full project update may change visibility as well as archive
                    // status. Never use the original POST or a later cleanup receipt.
                    const project = run.rows.slice(0, index).findLast((r) => success(r.status) &&
                        ["createProject", "updateProject", "getProjectById"].includes(r.operationId) &&
                        r.response?.id === body.projectId);
                    if (typeof project?.response?.public !== "boolean" || typeof project.response.archived !== "boolean" ||
                        (entity.archived !== undefined && project.response.archived !== entity.archived) ||
                        (entity.visibility !== undefined && (entity.visibility === "public") !== project.response.public) ||
                        (!project.response.public && typeof entity.projectMember !== "boolean")) continue;
                    entity.archived = project.response.archived;
                    entity.visibility = project.response.public ? "public" : "private";
                }
            }
            const key = JSON.stringify([action, role, profile, canonical(entity)]);
            if (action === "timeEntries.update" && entity.changesBillable === false && entity.billable === true &&
                (!billableStart(run, index - 2) || !billableEdit(run, index + 2))) continue;
            if (action === "timeEntries.update" && entity.changesBillable === true) {
                if (!billableEdit(run, index)) continue;
                if (billableAttempt) {
                    if (entity.billable !== false || settings.onlyAdminsCanChangeBillableStatus !== true || role === "owner") continue;
                    const manager = role.endsWith("_manager");
                    if (manager && entity.managerBillableEdit !== false) continue;
                    const enabled = manager ? profile : canonical({ ...profile,
                        settings: { ...settings, onlyAdminsCanChangeBillableStatus: false } });
                    const other = manager ? { ...entity, managerBillableEdit: true } : entity;
                    const { managerBillableEdit: _switch, ...owner } = entity;
                    refusals.push({ key, reason: "billable-change", cassette, index, controls: [
                        JSON.stringify([action, role, profile, canonical({ ...entity, changesBillable: false })]),
                        JSON.stringify([action, "owner", profile, canonical(owner)]),
                        JSON.stringify([action, role, enabled, canonical(other)]),
                    ] });
                    continue;
                }
            }
            if (fieldAttempt || row.observed === "omission-accepted") {
                const field = action === "timeEntries.updateForUser" ? stopOmission(run, index, profile, entity) :
                    fieldOmission(run, row, action, profile, entity);
                if (fieldAttempt) {
                    if (field && entity.requiredCustomField) {
                        const optional = canonical({ ...entity, requiredCustomField: false });
                        refusals.push({ key, controls: [JSON.stringify([action, role, profile, optional])],
                            field, reason: fieldReason(entity), cassette, index });
                    }
                    continue;
                }
                if (field && success(row.status) && !entity.requiredCustomField) optionalFields.add(field);
            }
            if (!result) {
                const rule = transitions.get(action);
                if (row.status === 400 && row.code === 501 && rule && entity[rule[0]] === rule[1]) {
                    const target = canonical({ ...entity, [rule[0]]: rule[2] });
                    refusals.push({ key, controls: [JSON.stringify([action, role, profile, target])],
                        reason: rule[3], cassette, index });
                } else if (action === "timeEntries.create" && row.status === 400 && row.code === 501) {
                    const taskControl = requiredControl(row, entity, run);
                    if (taskControl) {
                        refusals.push({ key, controls: [JSON.stringify([action, role, profile, canonical(taskControl)])],
                            reason: "task-without-project", cassette, index });
                        continue;
                    }
                    const controls = entryControls(row, entity, run);
                    const reason = entity.archived === true && entity.visibility === "public" && entity.taskStatus !== "DONE"
                        ? "archived" : "entry-combination";
                    if (controls) refusals.push({ key, controls: controls.map(([actor, target]) =>
                        JSON.stringify([action, actor, profile, canonical(target)])), reason, cassette, index });
                }
                continue;
            }
            const previous = observations.get(key);
            if (previous === undefined) observations.set(key, { result, cassette, index });
            else if (previous !== null && JSON.stringify(previous.result) !== JSON.stringify(result)) observations.set(key, null);
        }
    }
    for (const { key, controls, reason, cassette, index, field } of refusals) {
        if (field && !optionalFields.has(field)) continue;
        if (!controls.every((control) => observations.get(control)?.result[0] === "supported")) continue;
        const previous = observations.get(key);
        if (previous === undefined) observations.set(key, { result: ["restricted", reason], cassette, index });
        else if (previous !== null && (previous.result[0] !== "restricted" ||
            (reason !== "entry-combination" && previous.result[1] !== reason))) observations.set(key, null);
    }
    const profiles = [];
    const sources = [];
    const rows = [];
    for (const [key, observation] of observations) {
        if (observation === null) continue;
        const [action, role, profile, entity] = JSON.parse(key);
        const { result: [status, reason], cassette, index } = observation;
        let profileId = profiles.findIndex((item) => JSON.stringify(item) === JSON.stringify(profile));
        if (profileId < 0) profileId = profiles.push(profile) - 1;
        if (!sources.includes(cassette)) sources.push(cassette);
        rows.push([action, role, profileId, entity, status, sources.indexOf(cassette), index, ...(reason ? [reason] : [])]);
    }
    return { actions, profiles, sources, rows, historical: historicalRows(matrix, byRoute), plan: matrix.plan };
}

function registeredCaptures() {
    const ledger = "spec/evidence/live-probe-ledger.json";
    const snapshot = read(ledger);
    checkElevationEvidence();
    if (!read(ledger).equals(snapshot)) throw new Error("ledger changed while compiling capabilities");
    const runs = JSON.parse(snapshot).elevation.runs.filter((run) => ["capabilities", "testkit", "reports"].includes(run.feature));
    // Filenames are grouped by scenario in the ledger. Keep the earliest valid source stable.
    runs.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
    return runs.map(({ cassette, sha256 }) => {
        const bytes = read(cassette);
        if (sha256Hex(bytes) !== sha256) throw new Error("capture changed while compiling capabilities");
        return { cassette, run: JSON.parse(bytes) };
    });
}

const lines = (items) => items.map((item) => "    " + JSON.stringify(item) + ",").join("\n");

function render({ actions, profiles, sources, rows, historical, plan }) {
    // Reuse entity shapes, and type-check bounded batches to avoid TS2590 when
    // thousands of heterogeneous tuple literals appear in one initializer.
    const entities = new Map();
    const blocks = [];
    const batch = 200;
    for (let i = 0; i < rows.length; i += batch) {
        blocks.push(rows.slice(i, i + batch).map(([action, role, profile, state, ...rest]) => {
            const key = JSON.stringify(state);
            if (!entities.has(key)) entities.set(key, entities.size);
            const prefix = JSON.stringify([action, role, profile]).slice(0, -1);
            return "    " + prefix + ",entities[" + entities.get(key) + "]," + JSON.stringify(rest).slice(1) + ",";
        }).join("\n"));
    }
    return `// Generated by scripts/generate-capabilities.mjs. Do not edit.
import type { CapabilityEntity } from "../capabilities.js";
import type { OperationName } from "../operations.js";

export const CAPABILITY_ACTIONS: readonly OperationName[] = [
${lines(actions)}
];
export const CAPABILITY_ROLES = ${JSON.stringify(roles)} as const;
export const CAPABILITY_PROFILES: readonly {
    readonly plan: string;
    readonly region: "global";
    readonly tokenType: "apiKey";
    readonly settings: Readonly<Record<string, unknown>>;
}[] = [
${lines(profiles)}
];
export const CAPABILITY_SOURCES: readonly string[] = [
${lines(sources)}
];
// Both source and row are zero-based. A repeated observation links to its first occurrence.
type CapabilityRow = readonly [
    action: OperationName, role: (typeof CAPABILITY_ROLES)[number], profile: number,
    entity: CapabilityEntity, status: "supported" | "restricted",
    source: number, row: number, reason?: "required-field" | "required-custom-field" | "required-number-field" | "required-typed-field"
        | "archived" | "locked" | "approved"
        | "required-tag" | "required-task" | "required-description" | "active-task" | "active-project" | "active-client"
        | "billable-change"
        | "entry-combination" | "visible-field" | "task-without-project",
];
const entities = [
${[...entities.keys()].map((row) => "    " + row + ",").join("\n")}
] as const satisfies readonly CapabilityEntity[];
${blocks.map((block, index) => "const rows" + index + ": readonly CapabilityRow[] = [\n" + block + "\n];").join("\n")}
export const CAPABILITY_ROWS: readonly CapabilityRow[] = [${blocks.map((_, index) => "...rows" + index).join(", ")}];

// ${matrixPath}, indexed by explicit profile and case only.
// Status and code columns follow CAPABILITY_ROLES. A null means no definite answer.
export const HISTORICAL_PLAN = ${JSON.stringify(plan)};
export const HISTORICAL_ROWS: readonly (readonly [
    action: OperationName, profile: string, caseName: string,
    statuses: readonly (number | null)[], codes?: readonly (number | null)[],
])[] = [
${lines(historical)}
];
`;
}

/** Load the checked sources for the SDK generator and the offline evidence viewer. */
export function registeredCapabilities() {
    return compileCapabilities({
        operations: JSON.parse(read("spec/surface/operation-parity.json")).operations,
        matrix: JSON.parse(read(matrixPath)),
        captures: registeredCaptures(),
    });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const data = registeredCapabilities();
    const content = render(data);
    if (process.argv.includes("--check")) {
        if (read(output).toString() !== content) throw new Error("Regenerate " + output + " with node scripts/generate-capabilities.mjs");
    } else {
        writeFileSync(new URL(output, root), content);
    }
    console.log(`${data.actions.length} actions, ${data.rows.length} observations, ${data.historical.length} historical cases`);
}
