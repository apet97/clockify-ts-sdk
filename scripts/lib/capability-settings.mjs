import { isDeepStrictEqual as equal } from "node:util";
import { linkedCreation, timerInterval, timerSeed } from "./capability-requirements.mjs";

export const creationColumns = {
    onlyAdminsCreateProject: "entityCreationPermissions.whoCanCreateProjectsAndClients",
    onlyAdminsCreateTag: "entityCreationPermissions.whoCanCreateTags",
    onlyAdminsCreateTask: "entityCreationPermissions.whoCanCreateTasks",
};

/** The workspace switch that limits who may create each kind of record. */
export const primaryCreation = {
    "projects.create": "onlyAdminsCreateProject", "projects.createFromTemplate": "onlyAdminsCreateProject",
    "clients.create": "onlyAdminsCreateProject",
    "tasks.create": "onlyAdminsCreateTask", "tags.create": "onlyAdminsCreateTag",
};
export const creationSwitches = { ...primaryCreation, ...linkedCreation };

export function canonical(value) {
    if (Array.isArray(value)) {
        return value.map(canonical).sort((a, b) => {
            const left = JSON.stringify(a);
            const right = JSON.stringify(b);
            return left < right ? -1 : left > right ? 1 : 0;
        });
    }
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, key === "changes" ? value[key] : canonical(value[key])]));
}

export function settingValues(settings) {
    const result = { ...settings };
    if (Object.hasOwn(settings, "adminOnlyPages")) {
        const pages = ["PROJECT", "REPORTS", "TEAM"];
        const selected = settings.adminOnlyPages;
        if (!Array.isArray(selected) || selected.some((page) => !pages.includes(page)) ||
            selected.length !== new Set(selected).size) throw new Error("unexpected adminOnlyPages");
        delete result.adminOnlyPages;
        for (const page of pages) result["adminOnlyPages." + page] = selected.includes(page);
    }
    for (const name of ["approvalSettings", "entityCreationPermissions", "auditLogSettings", "breakSettings",
        "schedulingSettings", "timeOff", "expenseApprovalSettings", "round"]) {
        const group = settings[name];
        if (!group || typeof group !== "object") continue;
        delete result[name];
        for (const [key, value] of Object.entries(group)) result[name + "." + key] = value;
    }
    return result;
}

export const mirroredSettings = [
    ["timeApprovalEnabled", "approvalSettings.approvalEnabled"],
    ["schedulingEnabled", "schedulingSettings.enabled"],
];

function contrast(left, right, keys) {
    if (left.plan !== right.plan || left.tokenType !== right.tokenType || left.region !== right.region) return [];
    const a = left.settings, b = right.settings;
    if (!keys.every((key) => Object.hasOwn(a, key) === Object.hasOwn(b, key))) return [];
    const changed = keys.filter((key) => !equal(a[key], b[key]));
    if (changed.length <= 1) return changed;
    if (changed.length !== 2) return [];
    if (changed.includes("durationFormat")) {
        const mirrors = (s) => ["FULL", "COMPACT", "DECIMAL"].includes(s.durationFormat) &&
            s.trackTimeDownToSecond === (s.durationFormat !== "COMPACT") &&
            s.decimalFormat === (s.durationFormat === "DECIMAL");
        if (mirrors(a) && mirrors(b)) return changed;
    }
    const flag = changed.find((key) => Object.hasOwn(creationColumns, key));
    if (flag && changed.includes(creationColumns[flag])) {
        const field = creationColumns[flag];
        const mirrors = (s) => {
            const value = s[field];
            return ["EVERYONE", "ADMINS", "ADMINS_AND_PROJECT_MANAGERS"].includes(value) &&
                s[flag] === (value !== "EVERYONE");
        };
        if (mirrors(a) && mirrors(b)) return changed;
    }
    for (const [outer, inner] of mirroredSettings) {
        const mirrors = (s) => typeof s[outer] === "boolean" && s[outer] === s[inner];
        if (changed.includes(outer) && changed.includes(inner) && mirrors(a) && mirrors(b)) return changed;
    }
    return [];
}

export function requestFacts(wire, action, sweep) {
    const normalize = (value, key) => {
        if (Array.isArray(value)) return value.map((item) => normalize(item, key));
        if (value && typeof value === "object") {
            return Object.keys(value).sort().map((name) => [name, normalize(value[name], name)]);
        }
        if (typeof value !== "string") return value;
        if (/^0{18}\d{6}$/.test(value)) return "<fixture>";
        if (sweep && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
            if (key === "date" && action.startsWith("expenses.")) return "<recent-expense>";
            if (key === "end" && action === "timeEntries.updateForUser") return "<stop>";
            if (key === "start" && action === "timeEntries.create" && !wire.request.body.end) return "<start>";
        }
        if (key === "description" && /^zz-sdk-test-\d{17}-fields-\d+$/.test(value)) return "<field-control>";
        return value.replace(/^zz-sdk-test-\d{15,17}-/, "zz-sdk-test-");
    };
    return normalize([wire?.request?.query, wire?.request?.body, wire?.observed === "owner-created-target"]);
}

function fixtureControls(captures, byId) {
    const controls = new WeakMap();
    for (const { run } of captures) {
        const seeds = new Map();
        for (const { request, operationId, status, role, response } of run.rows) {
            if (!request) continue;
            const { body, path, query } = request;
            const ids = [...(path?.split("/") ?? []), body?.projectId, body?.templateProjectId, body?.taskId,
                ...[body?.timeEntryIds, query?.["time-entry-ids"]].flat(),
                ...(Array.isArray(body) ? body.map((item) => item?.id) : [])];
            const targets = ids.map((id) => seeds.get(id));
            if (targets.some(Boolean)) controls.set(request, targets);
            if (status !== 201 || !response?.id) continue;
            const action = byId.get(operationId);
            const inherited = action === "projects.create" && body?.billable === undefined;
            const seed = [action, role, inherited ? "workspace-default" : response.billable];
            if (action === "projects.create" || action === "projects.createFromTemplate") {
                seed.push(response.public, response.archived, response.template, response.memberships?.length);
            } else if (action === "tasks.create") {
                seed.push(response.status);
            } else if (action === "timeEntries.create" || action === "timeEntries.createForUser") {
                seed.push(Boolean(body?.description), Boolean(response.projectId), Boolean(response.taskId),
                    response.tagIds?.length ?? 0, response.timeInterval?.end === null);
            } else continue;
            seeds.set(response.id, seed);
        }
    }
    return controls;
}

function comparisonKey(action, role, entity, wire, sweep, settings, controls, cutoff = false) {
    const facts = { ...entity };
    if (action === "timeEntries.create" && wire?.request?.body) {
        const body = wire.request.body;
        facts.task = Boolean(body.taskId);
        facts.tag = Boolean(body.tagIds?.length);
        facts.description = Boolean(body.description);
        if (cutoff) {
            delete facts.locked;
            facts.start = body.start;
            facts.end = body.end;
        }
    }
    if (sweep) {
        if (typeof facts.kiosk === "boolean" && facts.kiosk === settings.kioskEnabled) facts.kiosk = "workspace";
        if (Object.hasOwn(primaryCreation, action) || (role === "team_manager" && linkedCreation[action])) {
            facts.teamManagerCreation ??= true;
        }
        if (role.endsWith("_manager") && (entity.subject === "other" || action === "timeEntries.listInProgress")) {
            facts.managerEntryVisibility ??= "all";
        }
        if (role.endsWith("_manager") && (action === "timeEntries.update" ||
            (action === "timeEntries.create" && entity.billable === true))) facts.managerBillableEdit ??= true;
    }
    return JSON.stringify([action, role, Object.keys(facts).sort().map((key) => [key, facts[key]]),
        requestFacts(wire, action, sweep), controls.get(wire?.request)]);
}

function groupedRows({ profiles, rows, sources }, { captures = [], witnesses = [], unconfirmed = [], byId } = {}) {
    const files = [...sources];
    const runs = new Map(captures.map(({ cassette, run }) => [cassette, run]));
    const controls = fixtureControls(captures, byId);
    const groupForProfile = () => ({ cases: new Map(), cutoffs: new Map(), intervals: new Map(), unresolved: new Map() });
    const groups = profiles.map(groupForProfile);
    const uncertain = [];
    function add(group, name, key, item) {
        const prior = group[name].get(key);
        if (prior && (prior.status !== item.status || prior.reason !== item.reason)) {
            group[name].delete(key);
            group.unresolved.set(key, item.action);
        } else if (prior) {
            prior.refs.push(...item.refs);
        } else if (!group.unresolved.has(key)) {
            group[name].set(key, item);
        }
    }
    function interval(group, cassette, index, settings) {
        const run = runs.get(cassette);
        if (run?.feature !== "capabilities" || !cassette.includes("/capabilities-sweep-")) return;
        const row = run.rows[index];
        const timing = timerInterval(run.rows, index);
        if (!timing) return;
        const { role } = row;
        const seed = timerSeed(run.rows, index);
        if (seed?.case !== "probe" || !seed.entity || seed.entity.mode !== "timer") return;
        const action = "timeEntries.updateForUser";
        const key = JSON.stringify([
            timing.requested,
            comparisonKey("timeEntries.create", role, seed.entity, seed, true, settings, controls),
            comparisonKey(action, role, row.entity, row, true, settings, controls),
        ]);
        if (!files.includes(cassette)) files.push(cassette);
        add(group, "intervals", key, { action, role, status: timing.saved, refs: [[files.indexOf(cassette), index]] });
    }
    for (const [i, row] of rows.entries()) {
        const [action, role, profile, entity, status, source, index, reason] = row;
        const group = groups[profile];
        for (const witness of witnesses[i] ?? [{ cassette: sources[source], index }]) {
            const wire = runs.get(witness.cassette)?.rows[witness.index];
            if (!files.includes(witness.cassette)) files.push(witness.cassette);
            const sweep = witness.cassette.includes("/capabilities-sweep-");
            const item = { action, role, status, reason, refs: [[files.indexOf(witness.cassette), witness.index]] };
            const settings = profiles[profile].settings;
            const key = comparisonKey(action, role, entity, wire, sweep, settings, controls);
            add(group, "cases", key, item);
            if (action === "timeEntries.updateForUser" && wire) interval(group, witness.cassette, witness.index, settings);
            if (action === "timeEntries.create" && wire?.request?.body?.start) {
                add(group, "cutoffs", comparisonKey(action, role, entity, wire, sweep, settings, controls, true),
                    { ...item, refs: [...item.refs] });
            }
        }
    }
    for (const { row, settings, sweep, unresolved, cassette, index } of unconfirmed) {
        const action = byId.get(row.operationId);
        if (!action) continue;
        let profile = profiles.findIndex((p) => p.plan === row.plan && p.tokenType === row.tokenType && equal(p.settings, settings));
        if (profile < 0) {
            profile = profiles.push({ plan: row.plan, tokenType: row.tokenType, region: row.region, settings }) - 1;
            groups.push(groupForProfile());
        }
        const key = comparisonKey(action, row.role, row.entity, row, sweep, settings, controls);
        if (unresolved || !groups[profile].cases.has(key)) groups[profile].unresolved.set(key, action);
        if (unresolved) {
            if (action === "timeEntries.updateForUser" && row.case === "core-unconfirmed") {
                interval(groups[profile], cassette, index, settings);
            }
            const entity = Object.fromEntries(Object.keys(row.entity).sort().map((k) => [k, row.entity[k]]));
            uncertain.push([action, row.role, profile, entity, "unknown"]);
        }
    }
    return { groups, files, uncertain };
}

function retainInteractions({ profiles, rows }, table, select) {
    const merged = new Map();
    for (const [action, role, profileId, entity, status, , , reason] of rows) {
        const { plan, tokenType, settings } = profiles[profileId];
        const { irrelevant } = table[action];
        const ignored = select(table[action], role);
        if (!ignored) continue;
        const { mediated, unlocked } = table[action];
        const explained = mediatedLock(mediated, entity, settings);
        const outside = explainedLocks({ unlocked }, entity, settings);
        const kept = Object.entries(settings).filter(([key]) => !irrelevant[key] && !Object.hasOwn(ignored, key) && !outside.includes(key))
            .map(([key, value]) => [key, explained && Object.hasOwn(mediated, key) ? mediated[key] : value]);
        const key = JSON.stringify([action, role, plan, tokenType, entity, kept]);
        if (!merged.has(key)) merged.set(key, { row: table[action], ignored, status, reason, conflict: false, samples: [] });
        const group = merged.get(key);
        if (group.status !== status || group.reason !== reason) group.conflict = true;
        group.samples.push(settings);
    }
    for (const { row, conflict, samples, ignored } of merged.values()) {
        if (!conflict) continue;
        const varies = (key) => samples.some((settings) => !equal(settings[key], samples[0][key]));
        for (const key of Object.keys(ignored)) if (varies(key)) delete ignored[key];
        if (Object.keys(row.mediated ?? {}).some(varies)) delete row.mediated;
        for (const key of Object.keys(row.unlocked ?? {})) if (varies(key)) delete row.unlocked[key];
    }
}

function mediatedLock(mediated, entity, settings) {
    return Object.keys(mediated ?? {}).length > 0 && typeof entity?.locked === "boolean" &&
        typeof settings.lockTimeEntries === "string" && settings.automaticLock !== undefined;
}

/**
 * Lock settings whose difference the entry's own locked state explains. Two
 * cutoffs are alike once the fact is known. "No lock" is never like a cutoff,
 * except for an unlocked entry where all four roles had agreeing controls.
 */
export function explainedLocks({ mediated, unlocked }, entity, ...profiles) {
    const keys = profiles.every((settings) => mediatedLock(mediated, entity, settings)) ? Object.keys(mediated) : [];
    const known = (settings) => settings.automaticLock !== undefined && settings.lockTimeEntries !== undefined &&
        (settings.automaticLock === null || settings.lockTimeEntries !== null);
    return entity?.locked === false && profiles.every(known) ? [...new Set([...keys, ...Object.keys(unlocked ?? {})])] : keys;
}

function cutoffControls({ profiles, rows }, table, entityOf) {
    const caseOf = ([action, role, profile, entity]) => JSON.stringify([action, role, profile,
        Object.keys(entity).sort().filter((key) => key !== "locked").map((key) => [key, entity[key]])]);
    const allowed = new Map(rows.filter(([, , , entity, status]) => status === "supported" && entity.locked === false)
        .map((row) => [caseOf(row), row]));
    for (const row of rows) {
        const [action, role, profileId, entity, status, source, index, reason] = row;
        if (status !== "restricted" || reason !== "locked" || entity.locked !== true) continue;
        const after = allowed.get(caseOf(row));
        const { settings } = profiles[profileId];
        const mediated = { lockTimeEntries: "locked", automaticLock: "locked" };
        if (!after || !mediatedLock(mediated, entity, settings)) continue;
        table[action].mediated = mediated;
        for (const setting of Object.keys(mediated)) {
            const proof = table[action].irrelevant[setting];
            delete table[action].irrelevant[setting];
            if (proof && Object.values(proof).flat().every((ref) => entityOf(ref)?.locked === false)) {
                (table[action].unlocked ??= {})[setting] = proof;
            }
            if (settings[setting] === null) continue;
            table[action].relevant[setting] ??= { role, rows: [[source, index], [after[5], after[6]]], control: "cutoff" };
        }
    }
}

const projectPolicy = ["onlyAdminsCreateProject", creationColumns.onlyAdminsCreateProject];
const taskPolicy = ["onlyAdminsCreateTask", creationColumns.onlyAdminsCreateTask];
const tagPolicy = ["onlyAdminsCreateTag", creationColumns.onlyAdminsCreateTag];
const billable = ["onlyAdminsCanChangeBillableStatus"];
/**
 * Role-scoped comparisons that agree in every recording but predict answers no
 * held-out run measured. They stay relevant to the role until one does. Remove
 * an entry once capability-coverage.mjs --gaps stays empty without it.
 */
export const SCOPED_PENDING = Object.freeze([
    ...["clients.create", "clients.get", "projects.create", "projects.updateTemplate"].map((action) =>
        ({ action, settings: projectPolicy, roles: ["owner", "team_manager"] })),
    { action: "projects.createFromTemplate", settings: projectPolicy, roles: ["owner", "team_manager", "project_manager"] },
    { action: "tags.create", settings: tagPolicy, roles: ["owner", "team_manager"] },
    { action: "tasks.create", settings: taskPolicy, roles: ["owner", "team_manager"] },
    { action: "tasks.update", settings: taskPolicy, roles: ["owner", "team_manager", "project_manager"] },
    ...["tasks.updateBillableRate", "tasks.updateCostRate"].map((action) => ({ action, settings: ["taskRateEnabled"], roles: ["project_manager"] })),
    ...["timeEntries.create", "timeEntries.update"].map((action) => ({ action, settings: billable, roles: ["team_manager", "project_manager"] })),
    { action: "timeEntries.update", settings: ["canManagerEditUsersTime"], roles: ["project_manager"] },
].map(Object.freeze));

export function deriveSettings(data, roles, evidence) {
    const { actions } = data;
    const comparisons = [...data.profiles];
    const { groups, files, uncertain } = groupedRows({ ...data, profiles: comparisons }, evidence);
    const profiles = comparisons.map((p) => ({ ...p, settings: settingValues(p.settings) }));
    const keys = [...new Set(profiles.flatMap(({ settings }) => Object.keys(settings)))].sort();
    const table = Object.fromEntries(actions.map((action) => [action, { relevant: {}, irrelevant: {}, untested: [] }]));
    const ambiguous = new Set();
    const agreed = {}, differed = new Set();
    const order = profiles.map((_, i) => i).sort((a, b) =>
        Object.keys(profiles[b].settings).length - Object.keys(profiles[a].settings).length);
    const sweep = files.map((file) => file.includes("/capabilities-sweep-"));
    const rank = ([[a], [b]]) => a === b ? 2 : sweep[a] && sweep[b] ? 1 : 0;
    for (const [position, i] of order.entries()) {
        const left = profiles[i];
        for (const j of order.slice(position + 1)) {
            const changed = contrast(left, profiles[j], keys);
            if (!changed.length) continue;
            const a = groups[i], b = groups[j];
            for (const [x, y] of [[a, b], [b, a]]) {
                for (const [key, action] of x.unresolved) {
                    if (y.cases.has(key)) for (const setting of changed) ambiguous.add(action + "/" + setting);
                }
            }
            const same = new Map();
            function compare(first, second, differencesOnly = false) {
                for (const [key, row] of first) {
                    const other = second.get(key);
                    if (!other) continue;
                    const { action, role } = row;
                    let pair;
                    for (const before of row.refs) {
                        for (const after of other.refs) {
                            const candidate = [before, after];
                            if (!pair || rank(candidate) > rank(pair)) pair = candidate;
                        }
                    }
                    if (row.status !== other.status || row.reason !== other.reason) {
                        for (const setting of changed) {
                            table[action].relevant[setting] ??= { role, rows: pair };
                            for (const name of role.split("+")) differed.add([action, name, setting].join("/"));
                        }
                    } else if (!differencesOnly) {
                        if (!same.has(action)) same.set(action, {});
                        const controls = same.get(action);
                        if (!controls[role] || rank(pair) > rank(controls[role])) controls[role] = pair;
                    }
                }
            }
            compare(a.cases, b.cases);
            if (changed.includes("durationFormat")) compare(a.intervals, b.intervals, true);
            if (changed.includes("lockTimeEntries")) compare(a.cutoffs, b.cutoffs, true);
            for (const [action, controls] of same) {
                for (const role of roles) {
                    if (!controls[role]) continue;
                    const proofs = (agreed[action] ??= {})[role] ??= {};
                    for (const setting of changed) proofs[setting] ??= controls[role];
                }
                if (!roles.every((role) => controls[role])) continue;
                const proof = Object.fromEntries(roles.map((role) => [role, controls[role]]));
                for (const setting of changed) table[action].irrelevant[setting] ??= proof;
            }
        }
    }
    for (const [action, { relevant, irrelevant }] of Object.entries(table)) {
        for (const key of keys) {
            if (relevant[key] || evidence?.conflicts?.has(action) || ambiguous.has(action + "/" + key)) {
                delete irrelevant[key];
            }
        }
    }
    const runs = new Map(evidence?.captures?.map(({ cassette, run }) => [cassette, run]));
    cutoffControls({ profiles, rows: data.rows }, table, ([file, index]) => runs.get(files[file])?.rows[index]?.entity);
    const projected = { profiles, rows: [...data.rows, ...uncertain] };
    retainInteractions(projected, table, ({ irrelevant }) => irrelevant);
    for (const [action, row] of Object.entries(table)) {
        if (evidence?.conflicts?.has(action)) continue;
        for (const role of roles) {
            const proofs = Object.entries(agreed[action]?.[role] ?? {}).filter(([setting]) => row.relevant[setting] &&
                !Object.hasOwn(row.mediated ?? {}, setting) && !differed.has([action, role, setting].join("/")) &&
                !ambiguous.has(action + "/" + setting) &&
                !SCOPED_PENDING.some((item) => item.action === action && item.settings.includes(setting) && item.roles.includes(role)));
            if (proofs.length) (row.scoped ??= {})[role] = Object.fromEntries(proofs);
        }
    }
    retainInteractions(projected, table, ({ scoped }, role) => scoped?.[role]);
    for (const { relevant, irrelevant, untested } of Object.values(table)) {
        for (const key of keys) if (!relevant[key] && !irrelevant[key]) untested.push(key);
    }
    const additional = keys.filter((key) => profiles.some((p) => !Object.hasOwn(p.settings, key)));
    return { schemaVersion: 1, settings: keys, additional, sources: files, actions: table };
}


export function renderSettings({ schemaVersion, settings, additional, sources, actions, excluded, derived }) {
    const lines = [
        "{", '  "schemaVersion": ' + schemaVersion + ",",
        '  "references": "Each pair contains two [source, row] references, both zero-based. See sources below and rows in the linked recording.",',
        '  "settings": ' + JSON.stringify(settings) + ",",
        '  "additional": ' + JSON.stringify(additional) + ",",
        '  "excluded": ' + JSON.stringify(excluded ?? null, null, 2).replaceAll("\n", "\n  ") + ",",
        '  "sources": [', sources.map((source) => "    " + JSON.stringify(source)).join(",\n"), "  ],",
        '  "actions": {',
    ];
    const group = (data) => Object.keys(data).length ? "{\n" + Object.keys(data).sort().map((key) =>
        "        " + JSON.stringify(key) + ": " + JSON.stringify(data[key])).join(",\n") + "\n      }" : "{}";
    lines.push(Object.entries(actions).map(([action, row]) => [
        "    " + JSON.stringify(action) + ": {",
        '      "relevant": ' + group(row.relevant) + ",",
        '      "irrelevant": ' + group(row.irrelevant) + ",",
        ...(row.scoped ? ['      "scoped": ' + group(row.scoped) + ","] : []),
        ...(Object.keys(row.unlocked ?? {}).length ? ['      "unlocked": ' + group(row.unlocked) + ","] : []),
        ...(row.mediated ? ['      "mediated": ' + JSON.stringify(row.mediated) + ","] : []),
        '      "untested": ' + JSON.stringify(row.untested),
        "    }",
    ].join("\n")).join(",\n"), "  }" + (derived ? "," : ""));
    if (derived) {
        const item = (value) => Array.isArray(value) && value.length
            ? "[\n" + value.map((row) => "      " + JSON.stringify(row)).join(",\n") + "\n    ]" : JSON.stringify(value);
        lines.push('  "derived": {', Object.entries(derived).map(([key, value]) =>
            "    " + JSON.stringify(key) + ": " + item(value)).join(",\n"), "  }");
    }
    lines.push("}");
    return lines.join("\n") + "\n";
}
