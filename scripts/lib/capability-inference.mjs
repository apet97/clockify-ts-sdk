import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";

import { managerWrites } from "./capability-management.mjs";
import { invalidSettings, isEqualOrStricter, isStricter, SETTING_MONOTONICITY } from "./capability-monotonicity.mjs";
import { canonical, creationColumns, creationSwitches, explainedLocks, mirroredSettings, settingValues } from "./capability-settings.mjs";
import { matchesSpotControl, spotEntry } from "./capability-spot-evidence.mjs";

export const DISABLED_MODULE = "disabled-module";
export const REFUSED_ROLE = "refused-role";
export const REQUIRED_FIELD = "required-field";
export const ENTRY_POLICY = "entry-policy";
const carried = [ENTRY_POLICY, REQUIRED_FIELD, REFUSED_ROLE];
export const DERIVED_RULES = Object.freeze([DISABLED_MODULE, REFUSED_ROLE, REQUIRED_FIELD, ENTRY_POLICY]);

/** Workspace switches that turn a feature off for the owner as well. */
export const MODULE_SWITCHES = Object.freeze([
    "expensesEnabled", "invoicingEnabled", "timeOff.active", "schedulingEnabled", "schedulingSettings.enabled",
    "isCostRateActive", "taskRateEnabled",
]);
const mirrorOf = (setting) => mirroredSettings.find((pair) => pair.includes(setting))?.find((key) => key !== setting);

export const NON_MONOTONIC_EXCLUSIONS = Object.freeze([
    { id: "member-delete-own-expense", action: "expenses.delete", roles: ["member", "team_manager"],
        reason: "Member deleting own expense (and team manager deleting managed user's expense) succeeds while create/edit is 403." },
    { id: "member-project-template", action: "projects.updateTemplate", roles: ["member"],
        reason: "Member setting/clearing templates on owner's project is non-monotonic." },
    { id: "project-manager-delete-own-expense", action: "expenses.delete", roles: ["project_manager"],
        reason: "Project manager deleting own expense succeeds while create/edit is 403." },
    { id: "manager-project-template", action: "projects.updateTemplate", roles: ["team_manager", "project_manager"],
        reason: "Managers set/clear templates on a project they don't manage while editing that project is 403." },
].map((item) => Object.freeze({ ...item, roles: Object.freeze(item.roles) })));

export function isExcluded(action, role) {
    return NON_MONOTONIC_EXCLUSIONS.some((item) => item.action === action && item.roles.includes(role));
}

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const success = (status) => Number.isInteger(status) && status >= 200 && status < 300;
const familyOf = (action) => action.split(".")[0];
const compareText = (a, b) => a < b ? -1 : a > b ? 1 : 0;

const valuesOf = (settings) => canonical(settingValues(settings));
const invalid = (values) => invalidSettings((key) => values[key]);
const entityKey = (entity) => JSON.stringify(Object.keys(entity).sort().map((key) => [key, entity[key]]));
const actorKey = (action, role) => action + "/" + role;
const caseKey = (action, role, entity) => JSON.stringify([action, role, entityKey(entity)]);
const sameScope = (a, b) => a.plan === b.plan && a.region === b.region && a.tokenType === b.tokenType;

function compatible(entity, other) {
    return Object.keys(entity).every((key) => !Object.hasOwn(other, key) || equal(entity[key], other[key]));
}

function sameFieldState(entity, other) {
    return entity.requiredCustomField !== true || Object.hasOwn(other, "requiredCustomField");
}

function comparedSettings(settings, action, role) {
    const { irrelevant = {}, scoped } = settings.actions[action] ?? {};
    const own = scoped?.[role] ?? {};
    return settings.settings.filter((key) => !Object.hasOwn(irrelevant, key) && !Object.hasOwn(own, key));
}

function managerChoices(action, role, entity) {
    const team = role === "team_manager", manager = team || role === "project_manager";
    const other = entity.subject === "other", absent = (name) => entity[name] === undefined;
    return [
        [manager && (other || action === "timeEntries.listInProgress") && absent("managerEntryVisibility"), "onlyAdminsSeeAllTimeEntries"],
        [team && creationSwitches[action] && absent("teamManagerCreation"), creationSwitches[action]],
        [manager && absent("managerBillableEdit") && (action === "timeEntries.update" ||
            (action === "timeEntries.create" && entity.billable === true)), "onlyAdminsCanChangeBillableStatus"],
        [team && other && managerWrites.includes(action) && absent("managedUser"), "canManagerEditUsersTime"],
    ].filter(([asks]) => asks).map(([, setting]) => setting);
}

const entryChoices = ["onlyAdminsSeeAllTimeEntries", "onlyAdminsCanChangeBillableStatus"];
function settledRole({ roleLimits }, action, role, entity) {
    const rule = roleLimits?.[action];
    return Boolean(rule?.cases[role]) && (!rule.subject || rule.subject === entity.subject);
}

function unexplained({ keys, locks }, entity, ...profiles) {
    const explained = explainedLocks(locks, entity, ...profiles);
    return explained.length ? keys.filter((key) => !explained.includes(key)) : keys;
}

function equalOrStricterProfile(question, entity, candidate, anchor, fixed = []) {
    return unexplained(question, entity, candidate, anchor).every((key) => {
        if (candidate[key] === undefined && anchor[key] === undefined) return true;
        return fixed.includes(key) ? candidate[key] !== undefined && equal(candidate[key], anchor[key]) :
            isEqualOrStricter(key, candidate[key], anchor[key]);
    });
}

export function matchesSpotCheckAnchor(table, check, values, anchor) {
    if (invalid(values) || !includes(values, check.change ?? {})) return false;
    if (check.rule === DISABLED_MODULE) return Object.hasOwn(values, check.setting) && equal(values[check.setting], check.value);
    if (!carried.includes(check.rule)) throw new Error("unknown_spot_check_rule");
    const { action, role, entity, fixedSettings } = check;
    const question = { keys: comparedSettings(table, action, role), locks: table.actions[action] ?? {} };
    return equalOrStricterProfile(question, entity, values, anchor, fixedSettings);
}

function questions(data) {
    const cache = new Map();
    return (action, role) => {
        const key = actorKey(action, role);
        if (!cache.has(key)) cache.set(key, { keys: comparedSettings(data.settings, action, role),
            locks: data.settings.actions[action] ?? {} });
        return cache.get(key);
    };
}

function wireEvidence(data, captures) {
    const runs = new Map(captures.map(({ cassette, run }) => [cassette, run]));
    const actions = new Map();
    const observations = data.rows.map(([action, role, profileId, entity, status, source, index, reason, callerSettings]) => {
        const cassette = data.sources[source];
        const wire = runs.get(cassette)?.rows[index];
        if (!wire) throw new Error("missing capture for " + cassette + "#rows/" + index);
        actions.set(wire.operationId, action);
        return { action, role, profileId, entity, status, reason, wireStatus: wire.status, wireCode: wire.code,
            source: cassette + "#rows/" + index, callerView: callerSettings !== undefined };
    });
    const profiles = data.profiles.map((profile) => ({ ...profile, values: valuesOf(profile.settings) }));
    const supported = observations.filter((row) => row.status === "supported")
        .map((row) => ({ ...row, profile: profiles[row.profileId] }));
    const seen = new Set(supported.map((row) => row.source));
    for (const { cassette, run } of captures) {
        const snapshots = new Map();
        for (const [index, row] of run.rows.entries()) {
            const action = actions.get(row.operationId);
            const settings = run.settings?.[row.settings];
            const source = cassette + "#rows/" + index;
            if (!action || !success(row.status) || !record(settings) || seen.has(source)) continue;
            if (!snapshots.has(row.settings)) snapshots.set(row.settings, valuesOf(settings));
            supported.push({ action, role: row.role, entity: row.entity, source, profile: {
                plan: row.plan, region: row.region, tokenType: row.tokenType, values: snapshots.get(row.settings),
            } });
        }
    }
    const successes = Map.groupBy(supported, (row) => actorKey(row.action, row.role));
    return { observations, profiles, successes: (action, role) => successes.get(actorKey(action, role)) ?? [] };
}

function controlledSwitches(rows, { profiles, successes }) {
    const [row] = rows;
    const refused = profiles[row.profileId];
    const found = new Set();
    if (invalid(refused.values)) return found;
    for (const other of successes(row.action, "owner")) {
        if (!success(other.wireStatus) || other.callerView || !rows.some((item) => equal(other.entity, item.entity))) continue;
        const allowed = other.profile;
        if (!sameScope(refused, allowed) || invalid(allowed.values)) continue;
        const keys = new Set([...Object.keys(refused.values), ...Object.keys(allowed.values)]);
        const changed = [...keys].filter((key) => !equal(refused.values[key], allowed.values[key]));
        if (!changed.length || changed.length > 2 || (changed.length === 2 && mirrorOf(changed[0]) !== changed[1])) continue;
        for (const key of changed) {
            if (typeof refused.values[key] === "boolean" && isStricter(key, refused.values[key], allowed.values[key])) found.add(key);
        }
    }
    return found;
}

function disabledModules(evidence, roles) {
    const { observations, profiles, successes } = evidence;
    const candidates = new Map();
    const denials = observations.filter((row) => row.role === "owner" && carriedRule(row) === REFUSED_ROLE);
    for (const rows of Map.groupBy(denials, (row) => actorKey(row.action, row.profileId)).values()) {
        const [row] = rows;
        const { values } = profiles[row.profileId];
        for (const setting of controlledSwitches(rows, evidence)) {
            const value = values[setting];
            const key = JSON.stringify([row.action, setting, value]);
            if (!candidates.has(key)) candidates.set(key, { ...row, setting, value, refusals: new Map() });
            const { refusals } = candidates.get(key);
            for (const refusal of rows) {
                const asked = entityKey(refusal.entity);
                if (!refusals.has(asked)) refusals.set(asked, refusal.source);
            }
        }
    }
    const rules = [], conflicts = [];
    for (const role of roles) {
        for (const { action, setting, value, entity, profileId, refusals } of candidates.values()) {
            if (isExcluded(action, role)) continue;
            const base = { rule: DISABLED_MODULE, action, role, setting, value, entity, derivedFrom: [...refusals.values()] };
            const contradictedBy = (role === "owner" ? ["owner"] : ["owner", role]).flatMap((actor) => successes(action, actor))
                .filter((row) => equal(row.profile.values[setting], value)).map((row) => row.source);
            if (contradictedBy.length) conflicts.push({ ...base, contradictedBy: [...new Set(contradictedBy)] });
            else rules.push({ ...base, anchorProfileId: profileId });
        }
    }
    return { rules, conflicts };
}

const roleCode = code => code == null || code === 403 || code === 501;
const requiredInput = {
    "required-field": "projectId", "task-without-project": "projectId", "required-task": "taskId",
    "required-tag": "tagIds", "required-description": "description", "required-custom-field": "customFields",
    "required-number-field": "customFields", "required-typed-field": "customFields",
};

function carriedRule({ status, wireStatus, wireCode, callerView, reason, action, role }) {
    if (status !== "restricted" || callerView || isExcluded(action, role)) return undefined;
    if (Object.hasOwn(requiredInput, reason)) {
        return wireStatus === 400 || wireStatus === 403 ? REQUIRED_FIELD : undefined;
    }
    if (wireStatus !== 403) return;
    if ((reason === "locked" && wireCode === 1003) || (reason === "force-timer" && wireCode === 4030)) return ENTRY_POLICY;
    if (reason == null && roleCode(wireCode)) return REFUSED_ROLE;
}

function carriedRefusals(data, { observations, profiles, successes }) {
    const groups = new Map();
    for (const row of observations) {
        const rule = carriedRule(row);
        if (!rule) continue;
        const key = rule + caseKey(row.action, row.role, row.entity);
        if (!groups.has(key)) groups.set(key, { rule, refusals: new Map() });
        const { refusals } = groups.get(key);
        if (!refusals.has(row.profileId)) refusals.set(row.profileId, row);
    }
    const questionOf = questions(data);
    const conflicts = [], fixed = new Map(), candidates = [];
    for (const { rule, refusals } of groups.values()) {
        const anchors = [];
        for (const row of refusals.values()) {
            const { action, role, entity, profileId, source } = row;
            const anchor = profiles[profileId];
            const question = questionOf(action, role);
            const contradictions = successes(action, role).filter(({ profile, entity: other }) =>
                record(other) && sameScope(profile, anchor) && compatible(entity, other) &&
                (rule !== REQUIRED_FIELD || sameFieldState(entity, other)) && equalOrStricterProfile(question, entity, profile.values, anchor.values));
            if (!contradictions.length) {
                anchors.push(row);
                continue;
            }
            const settings = question.keys.filter((key) =>
                contradictions.some(({ profile }) => !equal(profile.values[key], anchor.values[key])));
            conflicts.push({ rule, action, role, entity, anchorProfileId: profileId, settings,
                derivedFrom: [source], contradictedBy: [...new Set(contradictions.map((item) => item.source))] });
            const actor = actorKey(action, role);
            fixed.set(actor, [...new Set([...fixed.get(actor) ?? [], ...settings])].sort());
        }
        if (anchors.length) candidates.push({ rule, anchors });
    }
    const rules = candidates.flatMap(({ rule, anchors }) => {
        const { action, role, entity } = anchors[0];
        const held = fixed.get(actorKey(action, role)) ?? [];
        const covers = (a, b) => sameScope(profiles[a.profileId], profiles[b.profileId]) &&
            equalOrStricterProfile(questionOf(action, role), entity, profiles[b.profileId].values, profiles[a.profileId].values, held);
        return anchors.filter((row, i) => !anchors.some((other, j) =>
            i !== j && covers(other, row) && (j < i || !covers(row, other)))).map(({ entity, profileId, source, wireStatus, wireCode, reason }) => ({
            rule, action, role, entity, anchorProfileId: profileId, derivedFrom: [source],
            ...(rule !== REFUSED_ROLE && { expected: { status: wireStatus, code: wireCode ?? null,
                ...(rule === REQUIRED_FIELD && { field: requiredInput[reason] }) } }),
            ...(held.length && { fixedSettings: held }),
        }));
    });
    return { rules, conflicts };
}

/**
 * Index compiled rules for lookups. A query is
 * `{ action, role, entity, profile: { plan, region, tokenType, settings, recordedSettings? } }`.
 */
export function inferenceContext(data, { rules }) {
    return {
        data, profiles: data.profiles.map((profile) => ({ ...profile, values: valuesOf(profile.settings) })),
        modules: Map.groupBy(rules.filter((item) => item.rule === DISABLED_MODULE), (item) => actorKey(item.action, item.role)),
        refusals: Map.groupBy(carried.flatMap((rule) => rules.filter((item) => item.rule === rule)),
            (item) => caseKey(item.action, item.role, item.entity)),
        rows: Map.groupBy(data.rows, ([action, role, , entity]) => caseKey(action, role, entity)),
        settings: new Set(data.settings.settings),
        actions: new Set(data.actions), question: questions(data),
    };
}

/**
 * Return a traceable refusal or undefined. The result is never "supported",
 * and any recorded answer for the same case takes precedence over it.
 * `metadata` names setting paths that are known not to affect permissions.
 */
export function deriveRefusal({ action, role, entity, profile }, context, { metadata = [] } = {}) {
    if (!record(profile?.settings) || !record(entity) || isExcluded(action, role)) return undefined;
    const modules = context.modules.get(actorKey(action, role)) ?? [];
    const refusals = context.refusals.get(caseKey(action, role, entity)) ?? [];
    if (!context.actions.has(action) || !(modules.length || refusals.length)) return undefined;
    const choices = managerChoices(action, role, entity);
    const compared = context.question(action, role);
    const question = { ...compared, keys: [...new Set([...compared.keys, ...choices.filter((key) => context.settings.has(key))])] };
    let values;
    try {
        values = valuesOf(profile.settings);
    } catch {
        return undefined;
    }
    if (invalid(values)) return undefined;
    const known = (key) => values[key] !== undefined;
    const observed = (context.rows.get(caseKey(action, role, entity)) ?? []).some(([, , profileId]) => {
        const other = context.profiles[profileId];
        return sameScope(profile, other) && unexplained(question, entity, values, other.values).every((key) => equal(values[key], other.values[key]));
    });
    if (observed) return undefined;
    const answer = ({ rule, setting, value, anchorProfileId, derivedFrom }) => ({
        status: "restricted", evidence: "derived", rule, ...(setting && { setting, value }), anchorProfileId, derivedFrom,
    });
    const module = modules.find((item) => sameScope(profile, context.profiles[item.anchorProfileId]) &&
        equal(values[item.setting], item.value));
    if (module) return answer(module);
    const asked = settledRole(context.data, action, role, entity) ? choices.filter((key) => !entryChoices.includes(key)) : choices;
    if (asked.some((key) => values[key] === true)) return undefined;
    const narrow = new Set(profile.recordedSettings === "0.11" ? context.data.settings.additional : []);
    if (Object.keys(values).some((key) => !context.settings.has(key) && !metadata.includes(key)) ||
        question.keys.some((key) => !known(key) && !narrow.has(key)) ||
        (values.automaticLock != null && values.lockTimeEntries === null)) return undefined;
    const refused = refusals.find((item) => {
        const anchor = context.profiles[item.anchorProfileId];
        return sameScope(profile, anchor) && equalOrStricterProfile(question, entity, values, anchor.values, item.fixedSettings);
    });
    return refused && answer(refused);
}

function tighten(values, setting) {
    const order = SETTING_MONOTONICITY[setting];
    if (!Array.isArray(order)) return undefined;
    const index = order.indexOf(values[setting]);
    if (index < 0 || index + 1 === order.length) return;
    const change = { [setting]: order[index + 1] };
    const policy = creationColumns[setting];
    if (policy && values[policy] === "EVERYONE") change[policy] = "ADMINS_AND_PROJECT_MANAGERS";
    if (setting === "onlyAdminsSeePublicProjectsEntries") {
        if (typeof values.onlyAdminsSeeAllTimeEntries !== "boolean") return;
        change.onlyAdminsSeeAllTimeEntries = true;
    }
    return change;
}

export const SPOT_CHECK_TOGGLES = Object.freeze([
    "breakSettings.breaksEnabled", "onlyAdminsCreateProject", "onlyAdminsCreateTask", "onlyAdminsCreateTag",
    "onlyAdminsSeeDashboard", "onlyAdminsSeeProjectStatus", "adminOnlyPages.PROJECT", "adminOnlyPages.REPORTS",
    "adminOnlyPages.TEAM", "onlyAdminsSeeAllTimeEntries", "onlyAdminsSeePublicProjectsEntries",
    "onlyAdminsCanChangeBillableStatus", "forceProjects", "forceTags", "timeTrackingMode",
]);
const toggles = new Set(SPOT_CHECK_TOGGLES);
const includes = (values, change) => Object.entries(change).every(([key, value]) => equal(values[key], value));

/**
 * Pick about 5% of the compiled rules for a live check, with at least one per
 * rule and action family, per rule and role, and per switch that a rule may
 * tighten. Each check tightens one more setting than the recording (`change`),
 * so it measures the inference and not the recording. Anchors with every
 * recorded setting come first: a live workspace can't match an older, narrower
 * recording. A family with no other anchor keeps one.
 *
 * `measured` lists checks with an answer, whatever it was, as `{ id, values }`.
 * They keep their change and are preferred, so a new rule adds checks instead
 * of replacing the measured ones. A failed check stays in the sample.
 */
export function selectSpotCheckSample({ data, rules, rate = 0.05, measured: answered = [] }) {
    const profiles = data.profiles.map((profile) => valuesOf(profile.settings));
    const additional = data.settings.additional ?? [];
    const narrow = profiles.map((values) => additional.length > 0 && !additional.some((key) => values[key] !== undefined));
    const recorded = new Map();
    for (const [action, role, profileId, entity] of data.rows) {
        const key = caseKey(action, role, entity);
        if (!recorded.has(key)) recorded.set(key, []);
        recorded.get(key).push(profiles[profileId]);
    }
    const prior = Map.groupBy(answered, ({ id }) => id);
    const exercised = new Set([...prior.keys()].map((id) => id.split(":")[1]));
    const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
    const questionOf = questions(data);
    const cells = rules.map((item) => {
        const { rule, action, role, setting, value, entity, anchorProfileId, derivedFrom, expected, fixedSettings = [] } = item;
        const { keys } = questionOf(action, role);
        const anchor = profiles[anchorProfileId];
        const measured = recorded.get(caseKey(action, role, entity)) ?? [];
        const asked = rule === DISABLED_MODULE && role !== "owner" && entity.managed === true ? { ...entity, managed: false } : entity;
        const choices = managerChoices(action, role, asked);
        const options = new Map(keys.filter((key) => toggles.has(key) && !MODULE_SWITCHES.includes(key) &&
            !(key === "timeTrackingMode" && familyOf(action) === "timeEntries")).map((key) => [key, tighten(anchor, key)]).filter(([, change]) =>
            change && !Object.keys(change).some((key) => fixedSettings.includes(key) || choices.includes(key)) &&
            !measured.some((values) => keys.every((key) => equal(values[key], Object.hasOwn(change, key) ? change[key] : anchor[key])))));
        const identity = (kind) => {
            const seed = digest([kind, action, role, setting ?? null, entityKey(entity), derivedFrom]);
            return { seed, id: kind + ":" + action + ":" + role + ":" + seed.slice(0, 12) };
        };
        const previous = rule === ENTRY_POLICY && identity(REFUSED_ROLE);
        const { seed, id } = previous && prior.has(previous.id) ? previous : identity(rule);
        const names = [...options.keys()];
        const seeded = names[Number.parseInt(seed.slice(0, 8), 16) % names.length];
        const width = (key) => Object.keys(options.get(key)).length;
        const [kept] = names.filter((key) => prior.get(id)?.some(({ values }) => includes(values, options.get(key))))
            .sort((a, b) => width(b) - width(a) || Number(b === seeded) - Number(a === seeded));
        const chosen = kept ?? seeded;
        const check = (key) => ({ id: key === chosen ? id : id + ":" + key, rule, family: familyOf(action), action, role,
            ...(setting !== undefined && { setting, value }), ...(fixedSettings.length && { fixedSettings }),
            ...(key === undefined ? { notToggleable: true } : { change: options.get(key) }), ...(expected && { expected }),
            profileId: anchorProfileId, entity: asked, derivedFrom });
        return { cell: check(chosen), check, options, usable: role !== "admin" && !narrow[anchorProfileId] };
    }).map((item) => ({ ...item, order: digest(item.cell.id) })).sort((a, b) =>
        Number(a.cell.role === "admin") - Number(b.cell.role === "admin") ||
        Number(narrow[a.cell.profileId]) - Number(narrow[b.cell.profileId]) ||
        Number(!a.cell.change) - Number(!b.cell.change) ||
        Number(!prior.has(a.cell.id)) - Number(!prior.has(b.cell.id)) ||
        Number(!exercised.has(a.cell.action)) - Number(!exercised.has(b.cell.action)) || compareText(a.order, b.order));
    const selected = new Map();
    const firstOf = (items, groupOf) => {
        const covered = new Set([...selected.keys()].map(groupOf));
        for (const item of items) {
            const group = groupOf(item);
            if (covered.has(group)) continue;
            covered.add(group);
            selected.set(item, item.cell);
        }
    };
    firstOf(cells, ({ cell }) => cell.rule + "/" + cell.family);
    const open = cells.filter(({ usable }) => usable);
    firstOf(open, ({ cell }) => cell.rule + "/" + cell.role);
    for (const key of toggles) {
        if ([...selected.values()].some(({ change }) => change && Object.hasOwn(change, key))) continue;
        const free = open.filter((item) => item.options.has(key) && !selected.has(item));
        const planned = ({ cell }) => Object.hasOwn(cell.change, key), known = ({ cell }) => exercised.has(cell.action);
        const item = free.find((other) => planned(other) && known(other)) ?? free.find(known) ?? free.find(planned) ?? free[0];
        if (item) selected.set(item, item.check(key));
    }
    const size = Math.max(selected.size, Math.ceil(cells.length * rate));
    for (const item of cells) {
        if (selected.size >= size) break;
        if (!selected.has(item)) selected.set(item, item.cell);
    }
    return [...selected.values()].sort((a, b) => compareText(a.id, b.id));
}

/** One unexpected live answer disables its rule for the whole action family. */
export function applySpotChecks(compiled, spotCheckResults = []) {
    const failures = spotCheckResults.filter((item) => {
        if (!DERIVED_RULES.includes(item.rule) || !item.family || item.family !== familyOf(item.action)) {
            throw new Error("invalid spot-check result " + item.id);
        }
        return item.actualStatus !== "restricted";
    }).map(({ id, family, rule, action, role, actualStatus, source }) => ({ id, family, rule, action, role, actualStatus, source }));
    const disabled = new Set(failures.map(({ rule, family }) => rule + "/" + family));
    return {
        ...compiled,
        rules: compiled.rules.filter(({ rule, action }) => !disabled.has(rule + "/" + familyOf(action))),
        spotCheckFailures: [...compiled.spotCheckFailures ?? [], ...failures],
    };
}

export function spotCheckStatus(rows, row, { id, action, rule, expected }) {
    const needsEntry = action === "timeEntries.updateForUser" || action === "timeEntries.duplicate";
    const entry = needsEntry && spotEntry(rows, row, action);
    if (needsEntry && !entry) return;
    if (success(row.status)) return "supported";
    if (rule !== REQUIRED_FIELD && rule !== ENTRY_POLICY) return row.status === 403 && roleCode(row.code) ? "restricted" : "HTTP " + row.status;
    if (!expected || row.status !== expected.status || (row.code ?? null) !== expected.code) return "HTTP " + row.status;
    if (rule === ENTRY_POLICY || (id && matchesSpotControl(rows, row, spotCheckTag(id), entry, expected.field))) return "restricted";
}
export const spotCheckTag = (id) => "spot-check:" + id;

function recordedChecks(captures) {
    const prefix = spotCheckTag("");
    return captures.flatMap(({ run }) => run.rows
        .filter((row) => row.case === "probe" && row.observed?.startsWith(prefix) && record(row.entity) && record(run.settings?.[row.settings]))
        .map((row) => ({ id: row.observed.slice(prefix.length), values: valuesOf(run.settings[row.settings]), row, run })));
}

/**
 * Planned checks without a confirming answer. The run has to name the check,
 * ask its question under the planned settings and get the expected refusal.
 */
export function pendingSpotChecks({ spotChecks }, captures, { actionOf, roleOf = (role) => role, table, profileOf }) {
    const answers = Map.groupBy(recordedChecks(captures), ({ id }) => id);
    return spotChecks.filter((check) => {
        if (!answers.has(check.id)) return true;
        const profile = profileOf(check);
        const anchor = valuesOf(profile.settings);
        return !answers.get(check.id).some(({ run, row, values }) =>
            sameScope(profile, row) && actionOf(row.operationId) === check.action && roleOf(row.role) === check.role &&
            equal(row.entity, check.entity) &&
            matchesSpotCheckAnchor(table, check, values, anchor) && spotCheckStatus(run.rows, row, check) === "restricted");
    });
}

/**
 * Compare the probes of a spot-check run with the compiled rules. The recorded
 * request decides which rule it checks, so a run can't vouch for another case.
 */
export function readSpotChecks({ data, compiled, captures, actionOf, roleOf = (role) => role }) {
    if (!captures.length) return [];
    const context = inferenceContext(data, compiled);
    return captures.flatMap(({ cassette, run }) => {
        let probes = 0;
        const results = run.rows.flatMap((row, index) => {
            const action = actionOf(row.operationId);
            const settings = run.settings?.[row.settings];
            if (row.case !== "probe" || !action || !record(row.entity) || !record(settings)) return [];
            const { plan, region, tokenType, entity } = row;
            const role = roleOf(row.role);
            const cell = compiled.spotChecks.filter((item) => item.action === action && item.role === role &&
                equal(item.entity, entity));
            const tagged = cell.find((item) => row.observed === spotCheckTag(item.id));
            const rule = tagged?.rule ?? deriveRefusal({
                action, role, entity, profile: { plan, region, tokenType, settings },
            }, context)?.rule;
            if (!rule) return [];
            probes++;
            const source = cassette + "#rows/" + index;
            const planned = tagged ?? cell.find((item) => item.rule === rule);
            const { expected } = planned ?? compiled.rules.find((item) => item.rule === rule && item.action === action &&
                item.role === role && equal(item.entity, entity)) ?? {};
            const actualStatus = spotCheckStatus(run.rows, row, { id: tagged?.id, action, rule, expected });
            return actualStatus === undefined ? [] : [{ id: planned?.id ?? rule + ":" + action + ":" + role, family: familyOf(action),
                rule, action, role, source, actualStatus }];
        });
        if (!probes) throw new Error("no probe in " + cassette + " checks a derived refusal");
        return results;
    });
}

/** Fail the build, even though the disabled rule can no longer answer. */
export function verifySpotChecks({ spotCheckFailures = [] }) {
    if (!spotCheckFailures.length) return;
    throw new Error("spot checks contradict derived refusals: " + spotCheckFailures.map(({ id, actualStatus, source }) =>
        id + " was " + actualStatus + " in " + source).join("; "));
}

/** Fail the build while any planned check lacks its live confirmation. */
export function verifySpotCheckCoverage(pending) {
    if (!pending.length) return;
    throw new Error(pending.length + " planned spot checks have no confirming recording: " + pending.map(({ id, notToggleable }) =>
        id + (notToggleable ? " (no setting to switch)" : "")).join(", "));
}

/**
 * Compile all rules. Pass the captures that produced `data`, without held-out
 * or spot-check runs. `roles` are the measured roles; admin is always added for
 * disabled modules, where the owner's refusal answers for everyone, including
 * the owner under settings that no probe combined with that module.
 */
export function compileDerivedRules({ data, captures, roles, spotCheckResults = [], spotCheckCaptures = [], actionOf, roleOf }) {
    const evidence = wireEvidence(data, captures);
    const modules = disabledModules(evidence, new Set(["admin", ...roles]));
    const refusals = carriedRefusals(data, evidence);
    const moduleRules = Map.groupBy(modules.rules, (rule) => actorKey(rule.action, rule.role));
    const explained = ({ action, role, anchorProfileId }) => moduleRules.get(actorKey(action, role))?.some((rule) =>
        sameScope(data.profiles[rule.anchorProfileId], data.profiles[anchorProfileId]) &&
        equal(evidence.profiles[anchorProfileId].values[rule.setting], rule.value));
    const rules = [...modules.rules, ...refusals.rules.filter((rule) => !explained(rule))];
    const compiled = {
        monotonicity: SETTING_MONOTONICITY, exclusions: NON_MONOTONIC_EXCLUSIONS,
        rules, conflicts: [...modules.conflicts, ...refusals.conflicts],
        spotChecks: selectSpotCheckSample({ data, rules, measured: recordedChecks(spotCheckCaptures) }), spotCheckFailures: [],
    };
    const recorded = readSpotChecks({ data, compiled, captures: spotCheckCaptures, actionOf, roleOf });
    return applySpotChecks(compiled, [...spotCheckResults, ...recorded]);
}
