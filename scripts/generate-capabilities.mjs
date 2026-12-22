#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import {
    compileDerivedRules, DERIVED_RULES, DISABLED_MODULE, ENTRY_POLICY, pendingSpotChecks, REFUSED_ROLE, REQUIRED_FIELD, verifySpotCheckCoverage, verifySpotChecks,
} from "./lib/capability-inference.mjs";
import { baseRoles as roles, managedTarget, managerWrites } from "./lib/capability-management.mjs";
import { compilePlans, renderPlanTable } from "./lib/capability-plans.mjs";
import { compileAdminModel, compileCreationControls, compileRoleLimits } from "./lib/capability-roles.mjs";
import { costReportControls } from "./lib/capability-report.mjs";
import { completeRequiredFacts, duplicateControl, linkedCreation, refusedBillableStart, stoppedReportSeed, timerStartConfirmed } from "./lib/capability-requirements.mjs";
import { canonical, creationColumns, creationSwitches, deriveSettings, primaryCreation, renderSettings, requestFacts, settingValues } from "./lib/capability-settings.mjs";
import { requiredControl } from "./lib/required-control.mjs";
import { checkElevationEvidence } from "./live/elevation-evidence.mjs";
import { sha256Hex } from "./live/live-evidence-attestation.mjs";

const root = new URL("../", import.meta.url);
const read = (file) => readFileSync(new URL(file, root));
const matrixPath = "spec/evidence/role-access-matrix.json";
const output = "wrapper/internal/capability-data.ts";
const settingsPath = "spec/evidence/capability-settings.json";
export { roles };
const capabilityRoles = Object.freeze([...roles, "admin"]);
const observedStatuses = Object.freeze(["restricted", "supported"]);

function codedObservations(observations) {
    return JSON.stringify(observations.map(([profile, status, ...rest]) => {
        const code = observedStatuses.indexOf(status);
        if (code < 0) throw new Error("Unknown observed status " + JSON.stringify(status) + " for profile " + profile);
        return [profile, code, ...rest];
    }));
}

/** Name a role or a combination like team_manager+project_manager. Undefined for anything else. */
export function canonicalRole(label) {
    const names = typeof label === "string" ? label.split("+") : [];
    if (!names.length || new Set(names).size !== names.length || !names.every((name) => capabilityRoles.includes(name))) return;
    return names.sort().join("+");
}
const holds = (role, name) => role.split("+").includes(name);
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const success = (status) => Number.isInteger(status) && status >= 200 && status < 300;

function fieldReason(entity) {
    if (!entity.fieldType || entity.fieldType === "TXT") return "required-custom-field";
    return entity.fieldType === "NUMBER" ? "required-number-field" : "required-typed-field";
}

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

function explicitSwitches(action, role, settings, entity) {
    if (holds(role, "team_manager") && entity.subject === "other" && settings.canManagerEditUsersTime === true &&
        managerWrites.includes(action) && typeof entity.managedUser !== "boolean") return false;
    if (action === "timeEntries.update" && entity.approved === true && entity.unchanged !== true) return false;
    if (holds(role, "team_manager") || holds(role, "project_manager")) {
        if ((entity.subject === "other" || action === "timeEntries.listInProgress") && settings.onlyAdminsSeeAllTimeEntries === true &&
            !["all", "public", "own"].includes(entity.managerEntryVisibility)) return false;
        if (action === "timeEntries.update" && settings.onlyAdminsCanChangeBillableStatus === true &&
            typeof entity.managerBillableEdit !== "boolean") return false;
    }
    const creationSwitch = primaryCreation[action];
    if (creationSwitch && settings[creationSwitch] === true && typeof entity.teamManagerCreation !== "boolean") return false;
    if (holds(role, "team_manager") && linkedCreation[action] && settings[linkedCreation[action]] === true &&
        typeof entity.teamManagerCreation !== "boolean") return false;
    if (action.startsWith("timeEntries.") && entity.fieldType === "CHECKBOX") {
        if (entity.checkboxDefault !== null) return false;
        if (action === "timeEntries.createForUser" && typeof entity.customFieldSupplied !== "boolean") return false;
        return entity.customFieldSupplied === true ? typeof entity.customFieldChecked === "boolean" :
            entity.customFieldChecked === undefined;
    }
    return entity.checkboxDefault === undefined && entity.customFieldChecked === undefined;
}

function reportControl(run, index, action, reports, pairedRefusal = false) {
    const { request, response, status, entity, role } = run.rows[index];
    const body = request?.body;
    const single = (filter) => filter?.contains === "CONTAINS" && Array.isArray(filter.ids) &&
        filter.ids.length === 1 && typeof filter.ids[0] === "string" ? filter.ids[0] : undefined;
    const user = single(body?.users);
    const project = single(body?.projects);
    if (!user || (body.projects !== undefined && !project) || !["self", "other"].includes(entity.subject)) return false;
    if (action === "reports.weekly") {
        const from = Date.parse(body.dateRangeStart);
        const through = Date.parse(body.dateRangeEnd);
        if (from % 86400000 !== 0 || through - from !== 7 * 86400000 - 1) return false;
    }
    const access = !reports;
    if (access && entity.subject === "other" && (typeof body.description !== "string" || !body.description)) return false;
    const prior = run.rows.slice(0, index);
    if (project) {
        const fixture = prior.find((r) => r.operationId === "createProject" && r.status === 201 && r.response?.id === project);
        if (fixture?.response.public !== true || fixture.response.archived !== false || entity.visibility !== "public") return false;
        if (access && (entity.project !== true || entity.archived !== false)) return false;
    } else if (entity.visibility !== undefined || entity.project === true) return false;
    const entries = prior.filter((r) => r.operationId === "postWorkspacesWorkspaceIdTimeEntries" && r.status === 201 &&
        r.response?.userId === user && (r.response.projectId ?? undefined) === project &&
        (body.description === undefined || body.description === r.response.description)).map((r) => {
        if (r.response.timeInterval?.end !== null) return r;
        const stopped = stoppedReportSeed(run, prior.indexOf(r), index);
        return stopped ? { ...r, response: stopped } : r;
    });
    if (!entries.length || !entries.every((r) => r.response.id && (r.role === role ? "self" : "other") === entity.subject &&
        Date.parse(r.response.timeInterval?.start) >= Date.parse(body.dateRangeStart) &&
        Date.parse(r.response.timeInterval?.end) <= Date.parse(body.dateRangeEnd))) return false;
    if (status === 403 || pairedRefusal) return true;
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

function outcome(action, row, settings) {
    if (success(row.status)) return ["supported"];
    const fieldAction = ["timeEntries.create", "timeEntries.createForUser"].includes(action) ||
        (action === "timeEntries.updateForUser" && row.entity?.running === true);
    if (fieldAction && row.observed === "omission-refused" &&
        row.status === 400 && row.code === 501 && row.entity?.requiredCustomField === true &&
        row.entity.customFieldSupplied !== true) return ["restricted", fieldReason(row.entity)];
    const entry = action.startsWith("timeEntries.");
    if (entry && settings.timeTrackingMode === "STOPWATCH_ONLY" && row.status === 403 && row.code === 4030) {
        return ["restricted", "force-timer"];
    }
    if (entry && row.status === 403 && row.code === 1003 && row.entity?.locked === true) return ["restricted", "locked"];
    if (entry && row.status === 403 && row.code === 4005) return ["restricted", "approved"];
    if (row.status === 400 || row.status === 403) {
        if (["required-field", "required-task", "required-tag", "required-description", "archived", "locked"].includes(row.observed)) return ["restricted", row.observed];
        if (row.status === 403) return ["restricted"];
    }
    return undefined;
}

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

function validationFile(cassette) {
    return /(?:^|\/)(?:capabilities-(?:validation-|sweep-holdout-|spot-check-)|reports-measures-subjects-verify-)/.test(cassette);
}

function projectVisibilityConfirmed({ request, response, status, entity }) {
    const body = request?.body;
    if (!record(body)) return false;
    if (entity.visibility === undefined && entity.usesProjectDefault === undefined) return body.isPublic === true;
    if (typeof body.name !== "string" || !body.name || (status !== 201 && status !== 403)) return false;
    if (entity.usesProjectDefault === true && entity.visibility === undefined) {
        return Object.keys(body).length === 1 && (status === 403 || typeof response?.public === "boolean");
    }
    return entity.visibility === "private" && entity.usesProjectDefault === undefined && body.isPublic === false &&
        Object.keys(body).length === 2 && (status === 403 || response?.public === false);
}

export function compileCapabilities({ operations, matrix, captures }) {
    captures = captures.filter(({ cassette, run }) => !validationFile(cassette) &&
        ["capabilities", "testkit", "reports"].includes(run.feature));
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
    const auditPlanResponses = [];
    const evidence = new Map();
    function witness(key, cassette, index) {
        if (!evidence.has(key)) evidence.set(key, []);
        evidence.get(key).push({ cassette, index });
    }
    const unconfirmed = [];
    const refusals = [];
    const costRequests = new Set();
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
        const reports = run.feature === "reports" || (run.feature === "capabilities" &&
            /\/capabilities-sweep-reference-reports-\d+\.json$/.test(cassette));
        if (run.feature !== "capabilities" && !requiredField && !reports) continue;
        for (const [index, row] of run.rows.entries()) {
            if (byId.get(row.operationId) === "auditLogReport.search") {
                if (row.status === 401 && row.plan === "TRIAL" && roles.includes(row.role)) {
                    auditPlanResponses.push({ role: row.role, source: cassette + "#rows/" + index });
                }
                continue;
            }
            if ((["other-attempt", "core-unconfirmed"].includes(row.case) ||
                row.observed === "billable-create-unconfirmed") && row.entity) {
                const settings = run.settings[row.settings];
                const role = canonicalRole(row.role);
                if (row.region === "global" && row.tokenType === "apiKey" && role &&
                    row.plan === "TRIAL" && record(settings)) {
                    unconfirmed.push({ row: { ...row, role }, cassette, index, settings: canonical(settings), sweep: cassette.includes("/capabilities-sweep-"),
                        unresolved: true });
                }
            }
            const fieldAttempt = ["entry-field-attempt", "entry-field-stop-attempt"].includes(row.case) &&
                row.status === 400 && row.code === 501;
            const billableAttempt = row.case === "billable-attempt" && row.status === 400 && row.code === 501 &&
                ["refused-unchanged", "billable-refused-unchanged"].includes(row.observed);
            if (requiredField ? !["required-field-public-project", "required-field-no-project"].includes(row.case)
                : row.case !== "probe" && row.case !== "settings-probe" && !fieldAttempt && !billableAttempt) continue;
            const action = byId.get(row.operationId);
            if (!action || action !== byRoute.get(row.method + " " + row.path)) throw new Error("unknown probe operation");
            const { plan, region, tokenType } = row;
            const role = canonicalRole(row.role);
            const settings = run.settings[row.settings];
            if (!role || !plan || plan === "unknown" || region !== "global" || tokenType !== "apiKey"
                || !record(settings) || !Object.keys(settings).length || !record(row.entity)) continue;
            if (!timerStartConfirmed(action, row, run.recordedAt)) throw new Error("unconfirmed timer start control");
            const result = outcome(action, row, settings);
            const profile = canonical({ plan, region, tokenType, settings });
            if (action === "projects.create" && !projectVisibilityConfirmed(row)) continue;
            const entity = completeRequiredFacts(run, index, action, row.entity);
            if (!entity || !explicitSwitches(action, role, settings, entity)) continue;
            if (entity.managedUser !== undefined && !managedTarget(run, index, action)) continue;
            if (action === "timeEntries.createForUser" && entity.customFieldSupplied === true &&
                success(row.status) && !confirmedValue(run, row)) continue;
            if (action.startsWith("entityChangesExperimental.")) {
                const types = entity.changes;
                const multiple = Array.isArray(types) && types.length > 1 && types.every((t) => typeof t === "string");
                if ((!multiple && typeof types !== "string") || !isDeepStrictEqual(types, row.request?.query?.type)) continue;
            }
            if (entity.taskStatus === undefined &&
                ["tasks.update", "tasks.updateCostRate", "tasks.updateBillableRate"].includes(action)) {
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
                    (entity.measure !== undefined && entity.measure !== measure)) continue;
                entity.measure = measure;
                const sweep = cassette.includes("/capabilities-sweep-");
                if (sweep && !reports && !result) {
                    unconfirmed.push({ row: { ...row, role, entity }, settings: profile.settings, sweep: true });
                    const controls = costReportControls(run, index, action);
                    if (!controls || !reportControl(run, index, action, false, true) ||
                        !controls.every((i) => reportControl(run, i, action, false))) continue;
                    const state = canonical(entity);
                    const enabled = canonical({ ...profile, settings: { ...settings, isCostRateActive: true } });
                    const alternate = JSON.stringify([action, role, enabled, state]);
                    refusals.push({ key: JSON.stringify([action, role, profile, state]), controls: [alternate],
                        cost: JSON.stringify([alternate, requestFacts(row, action, true)]),
                        reason: "cost-report", cassette, index });
                    continue;
                }
                if (!reportControl(run, index, action, reports)) continue;
                if (sweep && settings.isCostRateActive && success(row.status) && ["COST", "PROFIT"].includes(measure)) {
                    const key = JSON.stringify([action, role, profile, canonical(entity)]);
                    costRequests.add(JSON.stringify([key, requestFacts(row, action, true)]));
                }
            }
            if (action === "approvals.list") {
                const state = row.request?.query?.status;
                if (!["APPROVED", "PENDING", "WITHDRAWN_APPROVAL"].includes(state) ||
                    (entity.approvalState !== undefined && entity.approvalState !== state)) continue;
                entity.approvalState = state;
            }
            if (action === "timeEntries.create" &&
                (entity.billable === true || row.request?.body?.billable === true || row.observed === "billable-create-confirmed") &&
                !billableStart(run, index)) {
                if (role === "member" && settings.onlyAdminsCanChangeBillableStatus === true &&
                    refusedBillableStart(row, run.rows)) {
                    const enabled = canonical({ ...profile, settings: { ...settings, onlyAdminsCanChangeBillableStatus: false } });
                    const question = (actor, p) => JSON.stringify([action, actor, p, canonical(entity)]);
                    refusals.push({ key: question(role, profile), reason: "billable-create", cassette, index,
                        controls: [question("owner", profile), question(role, enabled)] });
                }
                if (cassette.includes("/capabilities-sweep-")) {
                    unconfirmed.push({ row: { ...row, role }, settings: profile.settings, sweep: true });
                }
                continue;
            }
            if (action === "timeEntries.create" && row.request?.body) {
                const body = row.request.body;
                entity.mode = body.end ? "manual" : "timer";
                if (requiredField || body.taskId) entity.task = Boolean(body.taskId);
                if (body.projectId) {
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
                if (cassette.includes("/capabilities-sweep-")) {
                    unconfirmed.push({ row: { ...row, role, entity }, settings: profile.settings, sweep: true });
                }
                const rule = transitions.get(action);
                if (action === "timeEntries.duplicate") {
                    const control = duplicateControl(run, index);
                    if (control) {
                        const base = canonical({ ...profile, settings: run.settings[control] });
                        refusals.push({ key, controls: [JSON.stringify([action, role, base, canonical(entity)])],
                            reason: "duplicate-requirement", cassette, index });
                    }
                } else if (row.status === 400 && row.code === 501 && rule && entity[rule[0]] === rule[1]) {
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
            witness(key, cassette, index);
            const previous = observations.get(key);
            if (previous === undefined) observations.set(key, { result, cassette, index });
            else if (previous !== null && JSON.stringify(previous.result) !== JSON.stringify(result)) observations.set(key, null);
        }
    }
    for (const { key, controls, reason, cassette, index, field, cost } of refusals) {
        if (field && !optionalFields.has(field)) continue;
        if (cost && !costRequests.has(cost)) continue;
        if (!controls.every((control) => observations.get(control)?.result[0] === "supported")) continue;
        const previous = observations.get(key);
        if (previous === undefined || previous?.result[1] === reason) witness(key, cassette, index);
        if (previous === undefined) observations.set(key, { result: ["restricted", reason], cassette, index });
        else if (previous !== null && (previous.result[0] !== "restricted" ||
            (reason !== "entry-combination" && previous.result[1] !== reason))) observations.set(key, null);
    }
    const profiles = [];
    for (const { row, settings, unresolved } of unconfirmed) {
        if (!unresolved) continue;
        const { plan, region, tokenType, role, entity } = row;
        const profile = canonical({ plan, region, tokenType, settings });
        const key = JSON.stringify([byId.get(row.operationId), role, profile, canonical(entity)]);
        if (observations.has(key)) observations.set(key, null);
    }
    const sources = [];
    const rows = [];
    const witnesses = [];
    const conflicts = new Set();
    const profileIds = new Map();
    for (const [key, observation] of observations) {
        const [action, role, profile, entity] = JSON.parse(key);
        if (observation === null) {
            conflicts.add(action);
            continue;
        }
        const { result: [status, reason], cassette, index } = observation;
        const signature = JSON.stringify(profile);
        if (!profileIds.has(signature)) profileIds.set(signature, profiles.push(profile) - 1);
        const profileId = profileIds.get(signature);
        if (!sources.includes(cassette)) sources.push(cassette);
        rows.push([action, role, profileId, entity, status, sources.indexOf(cassette), index, ...(reason ? [reason] : [])]);
        witnesses.push(evidence.get(key));
    }
    const data = { actions, profiles, sources, rows, historical: historicalRows(matrix, byRoute), plan: matrix.plan };
    const settings = deriveSettings(data, roles, { captures, witnesses, unconfirmed, byId, conflicts });
    const combined = (row) => row[1].includes("+");
    return { ...data, rows: rows.filter((row) => !combined(row)), combinedRows: rows.filter(combined), settings, auditPlanResponses };
}

function registeredCaptures() {
    const ledger = "spec/evidence/live-probe-ledger.json";
    const snapshot = read(ledger);
    checkElevationEvidence();
    if (!read(ledger).equals(snapshot)) throw new Error("ledger changed while compiling capabilities");
    const runs = JSON.parse(snapshot).elevation.runs.sort((a, b) => Date.parse(a.recordedAt) - Date.parse(b.recordedAt));
    const load = ({ cassette, sha256 }) => {
        const bytes = read(cassette);
        if (sha256Hex(bytes) !== sha256) throw new Error("capture changed while compiling capabilities");
        return { cassette, run: JSON.parse(bytes) };
    };
    return { captures: runs.filter(trainingRun).map(load), spotCheckCaptures: runs.filter(spotCheckRun).map(load) };
}

const trainingRun = ({ feature, cassette }) =>
    ["capabilities", "testkit", "reports"].includes(feature) && !validationFile(cassette);
const spotCheckRun = ({ cassette, feature }) => feature === "capabilities-spot-check" && /(?:^|\/)capabilities-spot-check-[^/]+\.json$/.test(cassette);

export function addCallerViews({ profiles, rows, sources, settings }, captures) {
    const reads = new Map();
    for (const { cassette, run } of captures) {
        if (run.feature !== "capabilities" || validationFile(cassette) || !cassette.includes("/capabilities-sweep-")) continue;
        const start = run.rows[0], end = run.rows.at(-1);
        if (start?.case !== "workspace" || end?.observed !== "settings-unchanged" ||
            !start.response?.id || start.response.id !== end.response?.id ||
            start.settings !== end.settings || ![start, end].every((r) =>
                r.operationId === "getWorkspaceInfo" && r.status === 200 && r.role === "owner")) continue;
        const baseline = canonical(run.settings[start.settings]);
        if (!baseline || ![start, end].every((r) => r.response.featureSubscriptionType === start.plan &&
            isDeepStrictEqual(baseline, canonical(r.response.workspaceSettings)))) continue;
        for (const [index, row] of run.rows.entries()) {
            if (row.case !== "probe" || row.operationId !== "getWorkspaceInfo" || row.role === "owner" ||
                row.settings !== start.settings || row.status !== 200 || row.response?.id !== start.response.id ||
                row.plan !== start.plan || row.tokenType !== start.tokenType || row.region !== start.region ||
                row.response.featureSubscriptionType !== row.plan) continue;
            const actual = canonical(row.response.workspaceSettings);
            if (!record(actual) || !record(actual.entityCreationPermissions)) continue;
            const owner = settingValues(baseline), actor = settingValues(actual);
            if (!isDeepStrictEqual(Object.keys(owner).sort(), Object.keys(actor).sort())) continue;
            const keys = Object.keys(owner).filter((k) => !isDeepStrictEqual(owner[k], actor[k]));
            if (keys.length !== 1) continue;
            const [key] = keys;
            const policy = creationColumns[key] ?? key;
            if (!Object.values(creationColumns).includes(policy) || owner[policy] !== "ADMINS_AND_PROJECT_MANAGERS" ||
                !["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"].includes(actor[policy])) continue;
            reads.set(cassette + "/" + row.role, {
                settings: actual, key, index, profile: row.settings, run, policy: owner[policy],
            });
        }
    }
    const additional = [];
    for (const [action, role, profile, entity, status, source, index, reason] of rows) {
        const read = reads.get(sources[source] + "/" + role);
        if (!read || read.run.rows[index].settings !== read.profile || settings.actions[action].irrelevant[read.key]) continue;
        const current = { ...profiles[profile], settings: read.settings };
        let id = profiles.findIndex((p) => isDeepStrictEqual(p, current));
        if (id < 0) id = profiles.push(current) - 1;
        additional.push([action, role, id, entity, status, source, index, reason ?? null, read.index, read.policy]);
    }
    rows.push(...additional);
}

const lines = (items) => items.map((item) => "    " + JSON.stringify(item) + ",").join("\n");
/** The body of an object literal: one `"name": value,` line per pair. */
const fields = (pairs) => pairs.map(([name, value]) => "    " + JSON.stringify(name) + ": " + JSON.stringify(value) + ",").join("\n");

function render({ profiles, sources, rows, combinedRows, historical, plan, settings, plans, roleLimits, creation, admin, derived }) {
    const entities = new Map();
    const groupKey = (action, role, state) => {
        const entity = JSON.stringify(state);
        if (!entities.has(entity)) entities.set(entity, entities.size);
        return JSON.stringify([action, role]).slice(0, -1) + ",entities[" + entities.get(entity) + "]";
    };
    function grouped(items) {
        const groups = new Map();
        for (const [action, role, profile, state, ...rest] of items) {
            const key = groupKey(action, role, state);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push([profile, ...rest]);
        }
        return groups;
    }
    const groups = grouped(rows);
    const combinedGroups = grouped(combinedRows);
    const positions = new Map([...groups.keys()].map((key, i) => [key, i]));
    const anchors = new Map(DERIVED_RULES.map((rule) => [rule, new Map()]));
    const fixed = {};
    const modules = {};
    for (const item of derived.rules) {
        const { rule, action, role, entity, anchorProfileId, derivedFrom, fixedSettings } = item;
        if (rule !== DISABLED_MODULE) {
            const key = groupKey(action, role, entity);
            const index = groups.get(key)?.findIndex(([profile, , source, row, , caller]) => profile === anchorProfileId &&
                caller === undefined && sources[source] + "#rows/" + row === derivedFrom[0]) ?? -1;
            if (index < 0) throw new Error("no recorded refusal for " + derivedFrom[0]);
            const position = positions.get(key);
            const list = anchors.get(rule);
            if (!list.has(position)) list.set(position, []);
            list.get(position).push(index);
            if (fixedSettings) fixed[action + "/" + role] = fixedSettings;
        } else {
            modules[action] ??= [];
            const { setting, value } = item;
            const same = modules[action].find((other) => other.setting === setting && other.value === value);
            if (same) same.roles.push(role);
            else modules[action].push({ setting, value, roles: [role], profile: anchorProfileId, derivedFrom });
        }
    }
    const anchorTable = (rule) => JSON.stringify([...anchors.get(rule)].map(([row, items]) => [row, ...items]));
    const scopedEntries = Object.entries(settings.actions).filter(([, { scoped }]) => scoped).map(([name, { scoped }]) =>
        [name, Object.fromEntries(Object.entries(scoped).map(([role, proofs]) => [role, Object.keys(proofs).sort()]).filter(([, keys]) => keys.length))])
        .filter(([, byRole]) => Object.keys(byRole).length);
    const settingNames = (kind) => Object.entries(settings.actions)
        .map(([name, item]) => [name, Object.keys(item[kind] ?? {}).sort()]).filter(([, keys]) => keys.length);
    const blocks = [];
    const entries = [...groups];
    for (let i = 0; i < entries.length; i += 100) {
        blocks.push(entries.slice(i, i + 100).map(([key, observations]) =>
            "    " + key + "," + codedObservations(observations) + "],").join("\n"));
    }
    return `// Generated by scripts/generate-capabilities.mjs. Do not edit.
import type { CapabilityEntity } from "../capabilities.js";
import type { OperationName } from "../operations.js";

export const CAPABILITY_ROLES = ${JSON.stringify(capabilityRoles)} as const;
type RoleLimit = {
    readonly subject?: "other";
    readonly source: string;
    readonly recovery: string;
    readonly cases: Readonly<Partial<Record<(typeof CAPABILITY_ROLES)[number], string>>>;
};
export const ROLE_LIMITS: Readonly<Partial<Record<OperationName, RoleLimit>>> = {
${fields(Object.entries(roleLimits))}
};
type CreationPolicy = {
    readonly source: string;
    readonly flag: string;
    readonly field: string;
    readonly pairs: readonly {
        readonly role: string;
        readonly policy: string;
        readonly entity: CapabilityEntity;
        readonly status: "supported" | "restricted";
        readonly cases: readonly [string, string];
    }[];
};
export const CREATION_POLICIES: Readonly<Partial<Record<OperationName, CreationPolicy>>> = {
${fields(Object.entries(creation))}
};
export const MANAGER_WRITES: readonly OperationName[] = ${JSON.stringify(managerWrites)};
export const CREATION_SWITCHES: Readonly<Partial<Record<OperationName, string>>> = ${JSON.stringify(creationSwitches)};
export const CAPABILITY_TIERS = ${JSON.stringify(plans.tiers)} as const;
type Tier = (typeof CAPABILITY_TIERS)[number];
export const PLAN_ALIASES: Readonly<Partial<Record<string, Tier>>> = ${JSON.stringify(plans.aliases)};
export const PLAN_SOURCES = ${JSON.stringify(plans.sources)} as const;
/** The lowest documented tier on which each role exists (PLAN_SOURCES.roles). */
export const ROLE_PLANS: Readonly<Record<"owner" | "admin" | "member" | "project_manager" | "team_manager", Tier>> = ${JSON.stringify(plans.roles)};
type Requirement = { readonly plan: Tier; readonly features: readonly string[] };
export const PLAN_REQUIREMENTS: Readonly<Record<OperationName, Requirement & {
    readonly source: string;
    readonly when?: readonly (Requirement & { readonly field: keyof CapabilityEntity; readonly value: boolean | string })[];
}>> = {
${fields(Object.entries(plans.requirements))}
};
/** Tier word of a FeaturePlan name such as ENTERPRISE_YEAR_2021 (spec/model/plans.json#/planNames). */
export const PLAN_NAME_PATTERN = ${JSON.stringify(plans.planPattern)};
/** Each official Feature flag and the tier that introduces it. null: no official page names its plan. */
export const PLAN_FEATURE_FLAGS: Readonly<Record<string, { readonly feature: string; readonly plan: Tier } | null>> = ${JSON.stringify(plans.flags)};
/** The whole list of Feature flags that a recorded workspace on the tier carried. */
export const PLAN_RECORDED_FLAGS: Readonly<Partial<Record<Tier, readonly string[]>>> = ${JSON.stringify(plans.recordedFlags)};
/** Each WorkspaceSettingsDtoV1 property: its first tier (null: not documented) and the values that use its feature. */
export const PLAN_SETTINGS: Readonly<Record<string, {
    readonly plan: Tier | null; readonly feature?: string;
    readonly on?: readonly { readonly path?: string; readonly notIn: readonly unknown[] }[];
}>> = ${JSON.stringify(plans.settingRules)};
type Answer = { readonly status: number; readonly body: Readonly<Record<string, unknown>>; readonly label: string; readonly source: string; readonly action?: string };
/** What Clockify answers when a feature is unavailable: recorded with the feature off, and recorded on a plan without it. */
export const PLAN_UNAVAILABLE: {
    readonly features: Readonly<Record<string, { readonly setting: string; readonly featureOff?: Answer; readonly settingOn?: Answer }>>;
    /** The recorded plan, and the refusals that it gave. */
    readonly onPlan: { readonly plan: Tier; /** Operations that look an unknown record up before the plan gate. */
        readonly lookups: readonly { readonly action: OperationName; readonly status: number; readonly body?: Readonly<Record<string, unknown>>; readonly source: string }[];
        readonly rows: readonly {
        readonly action: OperationName; readonly field?: keyof CapabilityEntity; readonly value?: boolean | string; readonly feature: string;
        readonly status: number; readonly body: Readonly<Record<string, unknown>>; readonly source: string;
    }[] };
} = ${JSON.stringify(plans.unavailable)};
/** Requirements that the workspace owner stated and that no page holds. */
export const OWNER_STATED_PLAN_FACTS: readonly { readonly plan: Tier; readonly action: OperationName; readonly feature: string; readonly fact: string;
    readonly entity: { readonly field: string; readonly value: string } }[] = ${JSON.stringify(plans.ownerStated)};
export const SETTINGS_EVIDENCE = ${JSON.stringify(settingsPath)};
export const CAPABILITY_SETTINGS: readonly string[] = ${JSON.stringify(settings.settings)};
export const ADDITIONAL_SETTINGS: readonly string[] = ${JSON.stringify(settings.additional)};
export const RELEVANT_SETTINGS: Readonly<Partial<Record<OperationName, readonly string[]>>> = {
${fields(settingNames("relevant"))}
};
export const IRRELEVANT_SETTINGS: Readonly<Partial<Record<OperationName, readonly string[]>>> = {
${fields(settingNames("irrelevant"))}
};
export const SCOPED_IRRELEVANT_SETTINGS: Readonly<Partial<Record<OperationName, Readonly<Partial<Record<string, readonly string[]>>>>>> = {
${fields(scopedEntries)}
};
export const MEDIATED_SETTINGS: Readonly<Partial<Record<OperationName, Readonly<Record<string, keyof CapabilityEntity>>>>> = {
${fields(Object.entries(settings.actions).filter(([, item]) => item.mediated).map(([name, item]) => [name, item.mediated]))}
};
export const UNLOCKED_SETTINGS: Readonly<Partial<Record<OperationName, readonly string[]>>> = {
${fields(settingNames("unlocked"))}
};
export const CAPABILITY_PROFILES: readonly {
    readonly plan: string;
    readonly region: "global";
    readonly tokenType: "apiKey";
    readonly recordedSettings?: "0.11";
    readonly settings: Readonly<Record<string, unknown>>;
}[] = [
${lines(profiles)}
];
export const CAPABILITY_SOURCES: readonly string[] = [
${lines(sources)}
];
export const OBSERVED_STATUSES = ${JSON.stringify(observedStatuses)} as const;
export const OBSERVED = ${JSON.stringify(Object.fromEntries(observedStatuses.map((status, code) => [status, code])))} as const;
type Observation = readonly [
    profile: number, status: (typeof OBSERVED)[keyof typeof OBSERVED],
    source: number, row: number, reason?: "required-field" | "required-custom-field" | "required-number-field" | "required-typed-field"
        | "archived" | "locked" | "approved" | "force-timer"
        | "required-tag" | "required-task" | "required-description" | "active-task" | "active-project" | "active-client"
        | "billable-change" | "billable-create" | "cost-report"
        | "entry-combination" | "visible-field" | "task-without-project" | "duplicate-requirement" | null,
    callerSettingsRow?: number,
    ownerCreationPolicy?: string,
];
type Row<Actor extends string> = readonly [
    action: OperationName, role: Actor,
    entity: CapabilityEntity, observations: readonly Observation[],
];
type CapabilityRow = Row<(typeof CAPABILITY_ROLES)[number]>;
const entities = [
${[...entities.keys()].map((row) => "    " + row + ",").join("\n")}
] as const satisfies readonly CapabilityEntity[];
${blocks.map((block, index) => "const rows" + index + ": readonly CapabilityRow[] = [\n" + block + "\n];").join("\n")}
export const CAPABILITY_ROWS: readonly CapabilityRow[] = [${blocks.map((_, index) => "...rows" + index).join(", ")}];
export const COMBINED_ROWS: readonly Row<string>[] = [
${[...combinedGroups].map(([key, observations]) => "    " + key + "," + codedObservations(observations) + "],").join("\n")}
];

type AdminException = {
    readonly action: OperationName;
    readonly entity: { readonly targetRole: "admin" | "owner" | "other" };
    readonly request?: Readonly<Record<string, string>>;
    readonly status: "restricted" | "unknown";
    readonly recovery: string;
    readonly source: string;
    readonly recording?: string;
};
export const ADMIN_MODEL: {
    readonly equivalentTo: "owner";
    readonly source: string;
    readonly exceptions: readonly AdminException[];
    readonly recordedExceptions: readonly AdminException[];
} = ${JSON.stringify({ equivalentTo: admin.equivalentTo, source: admin.source, exceptions: admin.exceptions, recordedExceptions: admin.recordedExceptions }, null, 4)};

export const DERIVED_MONOTONICITY: Readonly<Partial<Record<string, readonly (boolean | string)[] | { readonly kind: "nullable-present" }>>> = {
${fields(Object.entries(derived.monotonicity))}
};
export const DERIVED_EXCLUSIONS: readonly {
    readonly id: string; readonly action: OperationName; readonly roles: readonly string[]; readonly reason: string;
}[] = [
${lines(derived.exclusions)}
];
export const DERIVED_MODULE_RULES: Readonly<Partial<Record<OperationName, readonly {
    readonly setting: string; readonly value: boolean; readonly roles: readonly string[];
    readonly profile: number; readonly derivedFrom: readonly [string, ...string[]];
}[]>>> = {
${fields(Object.entries(modules))}
};
type Anchors = readonly (readonly [row: number, first: number, ...observations: number[]])[];
export const DERIVED_ROLE_ANCHORS: Anchors = ${anchorTable(REFUSED_ROLE)};
export const DERIVED_ENTRY_ANCHORS: Anchors = ${anchorTable(ENTRY_POLICY)};
export const DERIVED_FIELD_ANCHORS: Anchors = ${anchorTable(REQUIRED_FIELD)};
export const DERIVED_FIXED_SETTINGS: Readonly<Partial<Record<string, readonly string[]>>> = ${JSON.stringify(fixed)};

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
    const { captures, spotCheckCaptures } = registeredCaptures();
    const training = {
        operations: JSON.parse(read("spec/surface/operation-parity.json")).operations,
        matrix: JSON.parse(read(matrixPath)),
        captures,
    };
    const data = compileCapabilities(training);
    const roleLimits = compileRoleLimits(training, data);
    const creation = compileCreationControls(training, data);
    addCallerViews(data, captures);
    const plans = compilePlans(data.actions);
    const excluded = {
        action: "auditLogReport.search", evidence: "documented", reason: "plan_feature_unavailable",
        source: plans.sources.audit, requiredPlan: plans.requirements["auditLogReport.search"].plan,
        responses: data.auditPlanResponses,
    };
    const additional = new Set(data.settings.additional.map((key) => key.split(".")[0]));
    const profiles = data.profiles.map((profile) =>
        Object.keys(profile.settings).some((field) => additional.has(field)) ? profile :
            { ...profile, recordedSettings: "0.11" });
    const admin = compileAdminModel(data, undefined, training);
    const actionOf = new Map(training.operations.map((o) => [o.operationId, o.sdk.slice("client.".length)]));
    const names = { actionOf: (id) => actionOf.get(id), roleOf: canonicalRole };
    const derived = compileDerivedRules({ data: { ...data, roleLimits }, captures, roles, spotCheckCaptures, ...names });
    const pending = pendingSpotChecks(derived, spotCheckCaptures, {
        ...names, table: data.settings, profileOf: (check) => profiles[check.profileId],
    });
    return { ...data, profiles, plans, roleLimits, creation, admin, derived, settings: { ...data.settings, excluded }, pendingSpotChecks: pending };
}

function derivedEvidence({ monotonicity, exclusions, rules, conflicts, spotChecks, spotCheckFailures }, pending) {
    const modules = rules.filter(({ rule }) => rule === DISABLED_MODULE);
    return {
        summary: { ...Object.fromEntries(DERIVED_RULES.map((name) => [name, rules.filter(({ rule }) => rule === name).length])),
            conflicts: conflicts.length, spotChecks: spotChecks.length, spotCheckFailures: spotCheckFailures.length },
        monotonicity, exclusions,
        modules: modules.map(({ action, role, setting, value, derivedFrom }) => ({ action, role, setting, value, derivedFrom })),
        conflicts, spotChecks, pendingSpotChecks: pending.map(check => check.id), spotCheckFailures,
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const data = registeredCapabilities();
    verifySpotChecks(data.derived);
    const outputs = [
        [settingsPath, renderSettings({ ...data.settings, derived: derivedEvidence(data.derived, data.pendingSpotChecks) })],
        ["spec/model/plans.md", renderPlanTable(data.plans)],
        [output, render(data)],
    ];
    for (const [file, content] of outputs) {
        if (process.argv.includes("--check")) {
            if (read(file).toString() !== content) throw new Error("Regenerate " + file + " with node scripts/generate-capabilities.mjs");
        } else {
            writeFileSync(new URL(file, root), content);
        }
    }
    const { spotChecks } = data.derived, pending = data.pendingSpotChecks;
    console.log(`${spotChecks.length - pending.length} of ${spotChecks.length} planned spot checks confirmed, ${pending.length} pending` +
        `, ${spotChecks.filter((check) => check.notToggleable).length} without a setting to switch`);
    if (process.argv.includes("--check")) verifySpotCheckCoverage(pending);
    console.log(`${data.actions.length} actions, ${data.rows.length} observations, ${data.historical.length} historical cases`);
}
