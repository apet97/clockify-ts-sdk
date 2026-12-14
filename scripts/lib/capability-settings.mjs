// A comparison has one actor, one operation, the same target facts, credential,
// plan and a pair of settings profiles. A differing outcome is a counterexample
// even if other roles or other complete sets of controls agree.
import { isDeepStrictEqual as equal } from "node:util";
import { linkedCreation, timerInterval, timerSeed } from "./capability-requirements.mjs";

export const creationColumns = {
    onlyAdminsCreateProject: "entityCreationPermissions.whoCanCreateProjectsAndClients",
    onlyAdminsCreateTag: "entityCreationPermissions.whoCanCreateTags",
    onlyAdminsCreateTask: "entityCreationPermissions.whoCanCreateTasks",
};

// Independent controls can share a container in the workspace DTO. A
// change to approval cadence tells us nothing about who may approve.
export function settingValues(settings) {
    const result = { ...settings };
    // WorkspaceSettingsDtoV1 encodes three independently editable page
    // permissions in one array. Hiding Reports is no evidence about Team.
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

// One UI choice can write two DTO fields. Do not attribute a multi-switch
// change to either field unless the two values are mirrors of that choice.
function contrast(left, right, keys) {
    if (left.plan !== right.plan || left.tokenType !== right.tokenType || left.region !== right.region) return [];
    const a = left.settings, b = right.settings;
    // Different generations of the recorder can observe different columns.
    // Require the same columns on both sides. A new column must neither erase
    // old controlled pairs nor become a difference by virtue of its presence.
    if (!keys.every((key) => Object.hasOwn(a, key) === Object.hasOwn(b, key))) return [];
    const changed = keys.filter((key) => !equal(a[key], b[key]));
    if (changed.length <= 1) return changed;
    if (changed.length !== 2) return [];
    // The duration dropdown replaces decimalFormat and trackTimeDownToSecond.
    // Compare Full to Compact or Decimal with one legacy flag held fixed.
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
    for (const [outer, inner] of [
        ["timeApprovalEnabled", "approvalSettings.approvalEnabled"],
        ["schedulingEnabled", "schedulingSettings.enabled"],
    ]) {
        const mirrors = (s) => typeof s[outer] === "boolean" && s[outer] === s[inner];
        if (changed.includes(outer) && changed.includes(inner) && mirrors(a) && mirrors(b)) return changed;
    }
    return [];
}

// Ignore the unique fixture IDs and generated name prefixes. Keep request
// options (including query order within repeated values) and distinguish an
// omitted input from an explicit false. A control run uses fresh fixtures.
export function requestFacts(wire, action, sweep) {
    const normalize = (value, key) => {
        if (Array.isArray(value)) return value.map((item) => normalize(item, key));
        if (value && typeof value === "object") {
            return Object.keys(value).sort().map((name) => [name, normalize(value[name], name)]);
        }
        if (typeof value !== "string") return value;
        if (/^0{18}\d{6}$/.test(value)) return "<fixture>";
        if (sweep && /^\d{4}-\d{2}-\d{2}T/.test(value)) {
            // A running timer is relative to the current clock, as is the
            // non-invoiced expense. Fixed intervals stay exact for lock tests.
            if (key === "date" && action.startsWith("expenses.")) return "<recent-expense>";
            if (key === "end" && action === "timeEntries.updateForUser") return "<stop>";
            if (key === "start" && action === "timeEntries.create" && !wire.request.body.end) return "<start>";
        }
        if (key === "description" && /^zz-sdk-test-\d{17}-fields-\d+$/.test(value)) return "<field-control>";
        return value.replace(/^zz-sdk-test-\d{15,17}-/, "zz-sdk-test-");
    };
    return normalize([wire?.request?.query, wire?.request?.body, wire?.observed === "owner-created-target"]);
}

// Fresh IDs identify different objects in each run. Keep the material facts
// of their creation receipts before replacing IDs with placeholders. In
// particular, identical GETs may target entries with different tasks or tags,
// and a task may inherit billability from its project. Never consult a later
// receipt or use an ID from a different recording to reconstruct a target.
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
            const seed = [action, role, response.billable];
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

// Compare controlled inputs, not the incidental omission of a false flag in
// an older entity label. Wire evidence is used only for comparing cases. The
// SDK still requires the exact entity schema associated with an observation.
function comparisonKey(action, role, entity, wire, sweep, settings, controls, cutoff = false) {
    const facts = { ...entity };
    if (action === "timeEntries.create" && wire?.request?.body) {
        const body = wire.request.body;
        facts.task = Boolean(body.taskId);
        facts.tag = Boolean(body.tagIds?.length);
        facts.description = Boolean(body.description);
        if (cutoff) {
            // At the very same instant, lock state is an effect of changing
            // the cutoff. It is not an independent change to the request.
            delete facts.locked;
            facts.start = body.start;
            facts.end = body.end;
        }
    }
    if (sweep) {
        // The entry control repeats the recorded Kiosk switch in its
        // entity label. The label isn't an independent change to the POST.
        if (typeof facts.kiosk === "boolean" && facts.kiosk === settings.kioskEnabled) facts.kiosk = "workspace";
        // The sweep explicitly holds these UI-only controls constant, even
        // when the workspace doesn't require the disambiguating entity fact.
        if ((role === "team_manager" && linkedCreation[action]) ||
            ["projects.create", "projects.createFromTemplate", "clients.create", "tags.create", "tasks.create"].includes(action)) {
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
    // A PATCH can return 200 with an end other than the requested one.
    // Compare the exact elapsed time, the verified start and the target.
    // This counterexample can retain a switch, never remove it or grant access.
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
    // Empty 200 reports, ambiguous validation errors and conflicting runs
    // cannot be used as the agreeing half of a permission comparison.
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

// Independent single-switch comparisons cannot justify erasing a known
// interaction. If projected cases disagree, retain every differing switch
// until a controlled experiment identifies which one changed the decision.
function retainInteractions({ profiles, rows }, table) {
    const merged = new Map();
    for (const [action, role, profileId, entity, status, , , reason] of rows) {
        const { plan, tokenType, settings } = profiles[profileId];
        const ignored = table[action].irrelevant;
        const kept = Object.entries(settings).filter(([key]) => !ignored[key]);
        const key = JSON.stringify([action, role, plan, tokenType, entity, kept]);
        if (!merged.has(key)) merged.set(key, { ignored, status, reason, conflict: false, samples: [] });
        const group = merged.get(key);
        if (group.status !== status || group.reason !== reason) group.conflict = true;
        group.samples.push(settings);
    }
    for (const { conflict, samples, ignored } of merged.values()) {
        if (!conflict) continue;
        for (const key of Object.keys(ignored)) {
            if (samples.some((settings) => !equal(settings[key], samples[0][key]))) delete ignored[key];
        }
    }
}

// Each witness resolves to a zero-based ledger source and row. Keeping these
// out of the SDK avoids shipping eight path strings per irrelevant setting.
export function deriveSettings(data, roles, evidence) {
    const { actions } = data;
    // A run consisting entirely of missing targets still limits projection,
    // without becoming an SDK observation or a matchable profile.
    const comparisons = [...data.profiles];
    const { groups, files, uncertain } = groupedRows({ ...data, profiles: comparisons }, evidence);
    const profiles = comparisons.map((p) => ({ ...p, settings: settingValues(p.settings) }));
    const keys = [...new Set(profiles.flatMap(({ settings }) => Object.keys(settings)))].sort();
    const table = Object.fromEntries(actions.map((action) => [action, { relevant: {}, irrelevant: {}, untested: [] }]));
    const ambiguous = new Set();
    // Prefer controls that recorded more settings. Within a profile pair,
    // prefer a switch in one recording, then two matching sweep panels.
    // Selection only changes citations. Every counterexample still counts.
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
            // Every agreeing actor must have a control in THIS pair of
            // profiles. Never pool different, partial experiments.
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
                        for (const setting of changed) table[action].relevant[setting] ??= { role, rows: pair };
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
    retainInteractions({ profiles, rows: [...data.rows, ...uncertain] }, table);
    for (const { relevant, irrelevant, untested } of Object.values(table)) {
        for (const key of keys) if (!relevant[key] && !irrelevant[key]) untested.push(key);
    }
    const additional = keys.filter((key) => profiles.some((p) => !Object.hasOwn(p.settings, key)));
    return { schemaVersion: 1, settings: keys, additional, sources: files, actions: table };
}

// Keep a single comparison on each line to make changes reviewable in a diff.
export function renderSettings({ schemaVersion, settings, additional, sources, actions, excluded }) {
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
        '      "untested": ' + JSON.stringify(row.untested),
        "    }",
    ].join("\n")).join(",\n"), "  }", "}");
    return lines.join("\n") + "\n";
}
