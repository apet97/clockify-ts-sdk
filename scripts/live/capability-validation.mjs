import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { canPerform } from "@apet97/clockify115-sdk/capabilities";
import { operations } from "@apet97/clockify115-sdk/operations";

import { managedTarget } from "../lib/capability-management.mjs";
import { questionKey } from "../lib/capability-panel.mjs";
import { costReportControls } from "../lib/capability-report.mjs";
import { completeRequiredFacts, duplicateControl, timerStartConfirmed } from "../lib/capability-requirements.mjs";
import { confirmedEntityRefusal } from "./capability-entities.mjs";
import { isEntryRestriction } from "./capability-entries.mjs";
import { fieldRefusal } from "./capability-entry-fields.mjs";

const byId = new Map([...operations()].map(([name, op]) => [op.operationId, name]));
const workspaceRead = operations().get("workspaces.get").operationId;
const managers = ["team_manager", "project_manager"];
export const managerVisibilityReceipt = "ui-managers-see-all";
const limits = JSON.parse(readFileSync(new URL("../../spec/evidence/capability-roles.json", import.meta.url)));
const roleActions = new Map(Object.values(limits.rules).flatMap((rule) =>
    rule.actions.map(action => [action, rule])));
const refusals = new Set(["required-field", "required-task", "required-tag", "required-description", "locked", "archived"]);

function outcome(action, row, run, index) {
    const { rows } = run;
    if (!timerStartConfirmed(action, row, run.recordedAt)) return "unknown";
    if (action === "auditLogReport.search") {
        if (row.status >= 200 && row.status < 300) return "supported";
        const prior = rows[rows.indexOf(row) - 1];
        return row.case === "probe" && row.status === 401 && row.plan === "TRIAL" &&
            row.observed === "plan-feature-unavailable" && prior?.case === "audit-credential-control" &&
            prior.operationId === operations().get("workspaces.get").operationId &&
            prior.role === row.role && prior.status === 200 && prior.settings === row.settings &&
            prior.plan === row.plan && prior.region === row.region && prior.tokenType === row.tokenType
            ? "restricted" : "unknown";
    }
    if (row.status === 400 && action === "timeEntries.duplicate" && duplicateControl(run, index)) return "restricted";
    if (row.status === 400 && (costReportControls(run, index, action) || fieldRefusal(row, rows) || isEntryRestriction(row, rows) ||
        confirmedEntityRefusal(action, row, rows))) return "restricted";
    if (row.case !== "probe") return "unknown";
    if (action === "expenses.downloadReceipt") {
        if (row.status === 403 && row.observed === "receipt-refused") return "restricted";
        return row.status === 200 && ["exact-test-png", "recompressed-test-png"].includes(row.observed)
            ? "supported" : "unknown";
    }
    if (row.status >= 200 && row.status < 300) return "supported";
    if (row.status === 403 || (row.status === 400 && refusals.has(row.observed))) return "restricted";
    if (action === "customFields.removeFromProject" && row.status === 400 && row.code === 501 &&
        row.entity.fieldStatus === "VISIBLE" && row.entity.fieldOverride === true) {
        const counterpart = { ...row.entity, fieldStatus: "INACTIVE" };
        if (rows.some((r) => r.case === "probe" && r.operationId === row.operationId && r.role === row.role &&
            r.settings === row.settings && r.status === 200 && isDeepStrictEqual(r.entity, counterpart))) return "restricted";
    }
    return "unknown";
}

export function isMeasurement(row) {
    return ["probe", "core-unconfirmed", "entry-field-attempt", "entry-field-stop-attempt",
        "receipt-attempt", "audit-attempt"].includes(row.case);
}

export function isValidationAttempt(row) {
    return isMeasurement(row) || Boolean(row.entity && (row.case?.endsWith("-attempt") ||
        row.case === "unconfirmed-report" || row.case === "billable-fixture" || row.case === "counterpart-read"));
}

function targetContext(run, row, index, facts) {
    const action = byId.get(row.operationId);
    if (!action || !facts || !run.settings[row.settings]) throw new Error("unidentified_probe");
    const { role, plan, region, tokenType } = row;
    const entity = completeRequiredFacts(run, index, action, facts);
    if (!entity) throw new Error("unconfirmed_required_fields");
    return { action, context: { role, plan, region, tokenType, entity, settings: run.settings[row.settings] } };
}

export function measurementContext(run, row, index = run.rows.indexOf(row)) {
    const target = targetContext(run, row, index, row.entity);
    if (row.entity.managedUser !== undefined && !managedTarget(run, index, target.action)) {
        throw new Error("unconfirmed_managed_target");
    }
    return target;
}

export function retryContext(run, row, index) {
    if (!["capabilities-validation-incomplete", "capabilities-validation-mismatch"].includes(run.feature) ||
        !isValidationAttempt(row)) throw new Error("expected_prior_validation_attempt");
    const facts = row.case === "field-attempt"
        ? { ...row.entity, mode: "manual", ...(row.entity.project && { visibility: "public" }) } : row.entity;
    const target = isMeasurement(row) ? measurementContext(run, row, index) : targetContext(run, row, index, facts);
    if (row.status >= 200 && row.status < 300) target.receipt = "supported";
    if (row.status === 403 || (row.status === 400 && refusals.has(row.observed))) target.receipt = "restricted";
    return target;
}

function actorViews(run) {
    const actors = new Map(), reads = new Map();
    for (const row of run.rows) {
        if (row.operationId !== workspaceRead || row.status !== 200 ||
            !(["probe", "manager-settings-read"].includes(row.case) ||
                (row.case === "audit-credential-control" && row.response?.workspaceSettings))) continue;
        const settings = row.response?.workspaceSettings;
        if (!settings || JSON.stringify(settings).includes('"redacted"')) throw new Error("unconfirmed_actor_settings");
        if (reads.has(row.role) && !isDeepStrictEqual(reads.get(row.role), settings)) {
            throw new Error("changed_actor_settings");
        }
        reads.set(row.role, settings);
        if (!isDeepStrictEqual(settings, run.settings[row.settings])) actors.set(row.role, settings);
    }
    return { actors, reads };
}

export function actorSettings(run) {
    return actorViews(run).actors;
}

export function unrestrictedVisibility(settings) {
    return settings?.onlyAdminsSeeAllTimeEntries === false && settings.onlyAdminsSeePublicProjectsEntries === false;
}

export function confirmedManagerVisibility(run) {
    const { rows } = run;
    const claims = rows.filter(row => row.observed === managerVisibilityReceipt);
    if (!claims.length) return false;
    const first = rows[0], workspace = first.response?.id;
    const path = "/workspaces/" + workspace;
    const id = value => typeof value === "string" && /^0{18}\d{6}$/.test(value);
    const same = row => row?.settings === first.settings && row.plan === "TRIAL" &&
        row.region === "global" && row.tokenType === "apiKey";
    const roster = rows.filter(row => row.case === "sweep-roster");
    const users = roster[0]?.response;
    const entries = rows.filter(row => row.case === "identity-entry");
    const roles = ["owner", ...managers, "member"];
    const firstProbe = rows.findIndex(isValidationAttempt);
    const fail = () => { throw new Error("unconfirmed_manager_visibility"); };
    if (!["capabilities-validation", "capabilities-validation-incomplete", "capabilities-validation-mismatch"].includes(run.feature) ||
        claims.length !== managers.length || first.case !== "workspace" || first.role !== "owner" ||
        first.operationId !== workspaceRead || first.status !== 200 || !same(first) || !id(workspace) ||
        first.response.featureSubscriptionType !== "TRIAL" || first.request?.path !== path ||
        roster.length !== 1 || roster[0].role !== "owner" || !same(roster[0]) || roster[0].status !== 200 ||
        roster[0].operationId !== "findWorkspaceUsers" || roster[0].lastPage !== true ||
        roster[0].request?.path !== path + "/users" || roster[0].request.query?.["include-roles"] !== "true" ||
        !Array.isArray(users) || entries.length !== roles.length ||
        new Set(entries.map(r => r.response?.userId)).size !== roles.length) fail();
    const rosterIndex = rows.indexOf(roster[0]);
    for (const role of roles) {
        const entry = entries.find(row => row.role === role);
        const who = entry?.response?.userId;
        const assigned = users.filter(u => u?.id === who);
        if (!entry || rows.indexOf(entry) <= rosterIndex || (firstProbe !== -1 && rows.indexOf(entry) >= firstProbe) ||
            !same(entry) || entry.operationId !== "postWorkspacesWorkspaceIdTimeEntries" || entry.method !== "POST" ||
            entry.status !== 201 || entry.request?.path !== path + "/time-entries" ||
            entry.response?.workspaceId !== workspace || !id(who) || who === workspace ||
            assigned.length !== 1 || assigned[0].status !== "ACTIVE") fail();
        if (!managers.includes(role)) continue;
        const grants = assigned[0].roles;
        const read = claims.find(row => row.role === role);
        if (!Array.isArray(grants) || !grants.length || grants.some(r => r.role !== role.toUpperCase()) ||
            !read || rows.indexOf(read) >= rosterIndex || read.case !== "manager-settings-read" ||
            !same(read) || read.operationId !== workspaceRead || read.method !== "GET" || read.status !== 200 ||
            read.request?.path !== path || read.response?.id !== workspace ||
            read.response.featureSubscriptionType !== "TRIAL" || !unrestrictedVisibility(read.response.workspaceSettings)) fail();
    }
    return true;
}

export function actorContexts(context, actors) {
    const settings = actors.get(context.role);
    if (!settings) return [];
    const contexts = [{ ...context, settings }];
    for (const key of ["managerEntryVisibility", "managerBillableEdit", "teamManagerCreation"]) {
        if (!Object.hasOwn(context.entity, key)) continue;
        for (const actual of [...contexts]) {
            const entity = { ...actual.entity };
            delete entity[key];
            contexts.push({ ...actual, entity });
        }
    }
    return contexts;
}

export function validationViews(run, panel) {
    const { actors, reads } = actorViews(run);
    const all = confirmedManagerVisibility(run);
    if (all && !(panel instanceof Map)) throw new Error("missing_manager_panel");
    function candidates(action, context) {
        const views = [];
        for (const [actor, inputs] of [[false, [context]], [true, actorContexts(context, actors)]]) {
            for (const input of inputs) views.push({ actor, context: input });
            if (!all || !managers.includes(context.role) ||
                (context.entity.subject !== "other" && action !== "timeEntries.listInProgress")) continue;
            const key = value => questionKey(action, context.role, value);
            const original = new Set(inputs.map(input => key(input.entity)));
            for (const input of inputs) {
                const entity = { ...input.entity };
                if (entity.managerEntryVisibility === undefined) entity.managerEntryVisibility = "all";
                else if (entity.managerEntryVisibility === "all") delete entity.managerEntryVisibility;
                else throw new Error("conflicting_manager_visibility");
                if (panel.has(key(entity)) && !original.has(key(entity))) {
                    views.push({ actor, context: { ...input, entity }, alternate: true });
                }
            }
        }
        return views;
    }
    return { actors, reads, all, candidates };
}

export function roleOnlyPrediction(action, context, lookup) {
    if (!Object.keys(context.entity).length) return;
    let entity;
    const rule = roleActions.get(action);
    if (rule) {
        if (rule.subject && context.entity.subject !== rule.subject) return;
        entity = rule.subject ? { subject: rule.subject } : {};
    } else if (Object.hasOwn(limits.creation, action) && Object.hasOwn(context.entity, "teamManagerCreation")) {
        entity = { ...context.entity };
        delete entity.teamManagerCreation;
    } else return;
    const result = lookup(action, { ...context, entity });
    if (rule && !rule.roles.includes(context.role) && result.rule !== "disabled-module") return;
    if (["inferred", "derived"].includes(result.evidence)) {
        return { entity, ...result };
    }
}

export function validateSweep(run, verify = true, lookup = canPerform, panel) {
    if (verify && run.feature !== "capabilities-validation") throw new Error("expected_held_out_capture");
    let probes = 0, predicted = 0, supported = 0, restricted = 0, actorChecks = 0;
    const mismatches = [], actions = new Set(), pairs = new Set();
    const views = verify && validationViews(run, panel);
    for (const [index, row] of run.rows.entries()) {
        if (!isMeasurement(row)) continue;
        const { action, context } = measurementContext(run, row, index);
        const { role } = context;
        probes++;
        actions.add(action);
        pairs.add(action + "/" + role);
        if (!verify) continue;
        const actual = outcome(action, row, run, index);
        const previous = mismatches.length;
        let answered = false;
        for (const { context: candidate, actor, alternate } of views.candidates(action, context)) {
            const detail = { ...(actor && { actor }), ...(alternate && { managerEntryVisibility:
                candidate.entity.managerEntryVisibility ?? "omitted" }) };
            const bare = roleOnlyPrediction(action, candidate, lookup);
            if (bare) {
                answered = true;
                if (bare.status !== actual || row.status !== (bare.status === "restricted" ? 403 : 201)) {
                    mismatches.push({ index, action, role, expected: bare.status, actual, roleOnly: true, ...detail });
                }
            }
            const prediction = lookup(action, candidate);
            if (prediction.status === "unknown") continue;
            answered = true;
            if (actor) actorChecks++;
            if (actual !== prediction.status || (action === "auditLogReport.search" &&
                (prediction.evidence !== "documented" || prediction.requiredPlan !== "ENTERPRISE" ||
                    prediction.reason !== "plan_feature_unavailable"))) {
                mismatches.push({ index, action, role, expected: prediction.status, actual, ...detail });
            }
        }
        if (!answered) continue;
        predicted++;
        if (mismatches.length !== previous) continue;
        if (actual === "supported") supported++;
        else restricted++;
    }
    return { actions: actions.size, pairs: pairs.size, probes, predicted, supported, restricted, actorChecks, mismatches };
}
