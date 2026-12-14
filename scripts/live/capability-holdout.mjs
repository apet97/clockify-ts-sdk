// A supplement resumes one completed validation profile. No ledger writes,
// compilation, fixture IDs or cached outcomes are needed to select it.
import { readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual as equal } from "node:util";

import { canPerform } from "@apet97/clockify115-sdk/capabilities";
import { operations } from "@apet97/clockify115-sdk/operations";

import { questionKey } from "../lib/capability-panel.mjs";
import {
    createProbe, differences, holdoutParts, identifyAll, measureHoldoutPart, preflightCallers, requiredHoldoutParts,
    settingsDistance,
} from "./capability-sweep.mjs";
import {
    actorContexts, actorSettings, confirmedManagerVisibility, isMeasurement, measurementContext, validateSweep,
} from "./capability-validation.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { confirmSettings, roleNames, runElevation } from "./elevation.mjs";

const feature = "capabilities-validation";
const all = ["approved", "reports", "entities", "entries", "duplicates", "field-txt", "field-number",
    "field-link", "field-single", "field-multiple", "field-checkbox"];
// These sections require an independent UI change and must never run with
// the ordinary supplements, or with one another.
const publicProject = { archived: false, visibility: "public", managed: false };
const teamSections = new Map([
    ["team-projects", {
        resource: "projects", flag: "onlyAdminsCreateProject", policy: "whoCanCreateProjectsAndClients",
        creator: "projects.create", facts: {}, linked: {
            "clients.create": {}, "clients.get": { archived: false },
            "projects.updateTemplate": { ...publicProject, template: false },
            "projects.createFromTemplate": { ...publicProject, template: true },
        },
    }],
    ["team-tasks", {
        resource: "tasks", flag: "onlyAdminsCreateTask", policy: "whoCanCreateTasks",
        creator: "tasks.create", facts: publicProject, linked: {
            "tasks.update": { ...publicProject, taskStatus: "ACTIVE" },
        },
    }],
]);

// A successful receipt must belong to a section the runner actually emits.
// A suffix alone does not establish which settings or roles it exercised.
export function isHoldoutSection(kind, section) {
    if (kind === "audit") return roleNames.some(role => section === role.replace("_", "-"));
    return kind === "sweep" && (section === undefined || all.includes(section) || holdoutParts.includes(section) || teamSections.has(section) ||
        section === "audit-identities" || /^manager-(all|public|own)$/.test(section));
}

const root = new URL("../../spec/evidence/cassettes/elevation/", import.meta.url);
const pin = JSON.parse(readFileSync(new URL("../../live-sandbox-fingerprint.json", root), "utf8")).workspaceIdSha256;
const cassettes = {
    list: () => readdirSync(root, { withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name),
    read: (file) => JSON.parse(readFileSync(new URL(file, root), "utf8")),
};
const same = (a, b) => a && b && !differences(a, b).length;
const workspaceRead = (row) => row?.role === "owner" && row.operationId === "getWorkspaceInfo" && row.status === 200;

// The live recorder labels interrupted sweeps separately. A successful final
// read alone must never hide drift in an intermediate workspace receipt.
function checkRun(run, settings, actors) {
    const first = run.rows[0];
    if (run.schemaVersion !== 1 || run.workspaceIdSha256 !== pin || run.feature !== feature ||
        first?.case !== "workspace" || !workspaceRead(first) ||
        !Object.values(run.settings).every((s) => same(s, settings)) ||
        !run.rows.every((row) => Object.hasOwn(run.settings, row.settings) && roleNames.includes(row.role) &&
            row.plan === "TRIAL" && row.region === "global" && row.tokenType === "apiKey" &&
            (row.operationId !== "getWorkspaceInfo" || (row.status === 200 &&
                row.response?.featureSubscriptionType === "TRIAL" &&
                same(row.response.workspaceSettings, actors.get(row.role) ?? settings))))) {
        throw new Error("unexpected_holdout_settings");
    }
}

// Split parts carry the same preflight and identity controls as the primary.
// Recheck the actual receipt both before accepting it and in offline scoring.
export function checkHoldoutPart(run, settings, actors, managersSeeAll) {
    checkRun(run, settings, actors);
    const last = run.rows.at(-1);
    if (confirmedManagerVisibility(run) !== managersSeeAll) throw new Error("unconfirmed_manager_visibility");
    if (run.rows[0].observed !== "ui-kiosk-off" || !workspaceRead(last) || last.case !== "holdout-settings-check" ||
        last.observed !== "settings-unchanged" || !roleNames.every((role) =>
            (role === "owner" || run.rows.some(r => r.role === role && r.case === "manager-settings-read" &&
                r.operationId === "getWorkspaceInfo" && r.status === 200)) &&
            run.rows.some(r => r.role === role && r.case === "identity-entry" && r.status === 201) &&
            run.rows.some(r => r.role === role && isMeasurement(r)))) {
        throw new Error("incomplete_holdout_part");
    }
}

function completedRuns(label, list, read, part) {
    if (typeof label !== "string" || !/^holdout-[a-z0-9]+$/.test(label)) throw new Error("invalid_holdout_label");
    const prefix = feature + "-sweep-" + label + "-" + (part ? part + "-" : "");
    const completed = [];
    for (const name of list()) {
        if (!name.startsWith(prefix) || !/^\d{17}\.json$/.test(name.slice(prefix.length))) continue;
        const run = read(name);
        // The coverage report independently replays disagreements. Neither
        // a disagreement nor an interrupted run can authorize a supplement.
        if (run.feature === feature + "-incomplete" || run.feature === feature + "-mismatch") continue;
        if (run.feature !== feature || !Number.isFinite(Date.parse(run.recordedAt)) ||
            name !== prefix + run.recordedAt?.replace(/\D/g, "") + ".json") {
            throw new Error("invalid_holdout_primary");
        }
        completed.push(run);
    }
    return completed;
}

export function assertNewPrimary(label, { list, read } = cassettes) {
    if (completedRuns(label, list, read).length) throw new Error("holdout_primary_exists_use_resume");
}

// Verify the public question *and* its wire receipt. In particular, neither
// private nor name-only project creation is the public creation control.
function creatorReceipt(row, workspace, project) {
    const { path, body } = row.request;
    const projectId = path.split("/")[4];
    const placeholder = value => typeof value === "string" && /^0{18}\d{6}$/.test(value) && value !== workspace;
    const name = body?.name;
    if (!/^zz-sdk-test-\d{17}-/.test(name) || (!project && !placeholder(projectId)) ||
        path !== "/workspaces/" + workspace + "/projects" + (project ? "" : "/" + projectId + "/tasks") ||
        !equal(body, project ? { name, isPublic: true } : { name })) return false;
    if (row.status === 403) return true;
    const created = row.response;
    return placeholder(created?.id) && created.name === name && (project
        ? created.workspaceId === workspace && created.public === true && created.archived === false
        : created.id !== projectId && created.projectId === projectId && created.status === "ACTIVE");
}

function checkCreation(run, role, action, facts, enabled, status) {
    const op = operations().get(action);
    const matches = run.rows.filter(r => r.role === role && r.case === "probe" && r.operationId === op.operationId &&
        (action !== "projects.create" || r.request?.body?.isPublic === true));
    const [row] = matches;
    const workspace = run.rows[0].response.id;
    if (matches.length !== 1 || row.status !== status || row.method !== op.method || row.path !== op.path ||
        row.settings !== run.rows[0].settings || !workspace || !row.request?.path?.startsWith("/workspaces/" + workspace + "/") ||
        (action === "projects.create" && !creatorReceipt(row, workspace, true)) ||
        (action === "tasks.create" && !creatorReceipt(row, workspace, false)) ||
        (action === "clients.get" && row.observed !== "owner-created-target") ||
        (action === "projects.updateTemplate" && row.request.body?.isTemplate !== true) ||
        (action === "projects.createFromTemplate" && row.request.body?.isPublic !== true) ||
        (action === "tasks.update" && row.request.body?.status !== "ACTIVE") ||
        !equal(measurementContext(run, row).context.entity, { ...facts, teamManagerCreation: enabled })) {
        throw new Error("unconfirmed_holdout_creation_control");
    }
}

function disabledManagerView(main, team, settings, actors, training) {
    const { flag, policy, creator, facts } = team;
    const manager = actors.get("team_manager"), member = actors.get("member");
    if (settings[flag] !== true || settings.entityCreationPermissions?.[policy] !== "ADMINS_AND_PROJECT_MANAGERS" ||
        member?.[flag] !== true || member.entityCreationPermissions?.[policy] !== "ADMINS" ||
        manager?.[flag] !== false || manager.entityCreationPermissions?.[policy] !== "EVERYONE") {
        throw new Error("unconfirmed_holdout_creation_policy");
    }
    checkCreation(main, "member", creator, facts, true, 403);
    checkCreation(main, "team_manager", creator, facts, true, 201);
    const expected = { ...manager, [flag]: true,
        entityCreationPermissions: { ...manager.entityCreationPermissions, [policy]: "ADMINS" } };
    if (training.some((p) => settingsDistance(expected, p.settings) < 3)) throw new Error("unconfirmed_settings_delta");
    return new Map(actors).set("team_manager", expected);
}

function primaryProfile(label, keys, training, list, read, lookup, team) {
    const completed = completedRuns(label, list, read);
    if (completed.length !== 1) throw new Error("expected_one_holdout_primary");
    const [main] = completed;
    const first = main.rows[0], last = main.rows.at(-1);
    const settings = main.settings[first?.settings];
    const baseline = training.find((p) => !differences(p.settings).length)?.settings;
    if (!settings || !baseline || settings.kioskEnabled !== false || JSON.stringify(settings).includes('"redacted"') ||
        !equal(Object.keys(settings).sort(), Object.keys(baseline).sort()) || !equal(differences(settings), keys) ||
        training.some((p) => settingsDistance(settings, p.settings) < 3)) throw new Error("unconfirmed_settings_delta");
    const actors = actorSettings(main);
    const managersSeeAll = confirmedManagerVisibility(main);
    if (actors.has("owner")) throw new Error("changed_actor_settings");
    // Training can advance between the primary and a resumed section. Views
    // matching the owner were checked above, but a caller can be closer.
    for (const view of actors.values()) {
        if (!Object.keys(baseline).every(key => Object.hasOwn(view, key)) ||
            training.some(p => settingsDistance(view, p.settings) < 3)) throw new Error("unconfirmed_actor_distance");
    }
    checkRun(main, settings, actors);
    if (first.observed !== "ui-kiosk-off" || !workspaceRead(last) || last.case !== "sweep-settings-check" ||
        last.observed !== "settings-unchanged" || !roleNames.every((role) => main.rows.some((r) =>
            r.role === role && r.case === "probe" && r.operationId === "getWorkspaceInfo"))) {
        throw new Error("incomplete_holdout_primary");
    }
    for (const [flag, operation] of [["onlyAdminsCreateProject", "createProject"], ["onlyAdminsCreateTask", "addTaskOnProject"]]) {
        if (settings[flag] !== true) continue;
        const controls = main.rows.filter(r => r.case === "probe" && r.role === "team_manager" &&
            r.operationId === operation && r.method === "POST" && r.settings === first.settings);
        if (!controls.length || controls.some(r => r.entity?.teamManagerCreation !== true || ![201, 403].includes(r.status))) {
            throw new Error("unconfirmed_holdout_creation_control");
        }
    }
    // Keep only the public question, never a prior outcome or wire target.
    const measured = new Set();
    for (const [index, row] of main.rows.entries()) {
        if (row.case !== "probe") continue;
        const { action, context } = measurementContext(main, row, index);
        measured.add(questionKey(action, context.role, context.entity));
    }
    function needed(action, context) {
        if (!measured.has(questionKey(action, context.role, context.entity))) {
            for (const candidate of [context, ...actorContexts(context, actors)]) {
                const answer = lookup(action, candidate);
                if (answer.status !== "unknown") return answer;
            }
        }
        return { status: "unknown" };
    }
    function checkStart(run) {
        if (!(Date.parse(run.recordedAt) > Date.parse(main.recordedAt))) throw new Error("stale_holdout_supplement");
        if (!same(run.settings[run.rows[0]?.settings], settings)) throw new Error("unexpected_holdout_settings");
    }
    return { settings, actors: team ? disabledManagerView(main, team, settings, actors, training) : actors,
        managersSeeAll, needed, checkStart };
}

// The manager section intentionally changes a role-editor grant. The owner
// must still see the same full profile, even if the changed key list matches.
export function managerPrimary(label, keys, training, { list, read } = cassettes) {
    const match = /^(holdout-[a-z0-9]+)-manager-(all|public|own)$/.exec(label);
    if (!match) throw new Error("confirm_manager_supplement");
    return primaryProfile(match[1], keys, training, list, read, canPerform).checkStart;
}

// Audit retries may run after registration or directly after the primary.
// Exact receipts identify completed roles, never live subjects or keys.
export function auditProfile(label, keys, training, { list, read } = cassettes) {
    const { settings, actors, checkStart } = primaryProfile(label, keys, training, list, read, canPerform);
    const prefix = feature + "-audit-" + label + "-";
    const receipts = new Map();
    for (const name of list().filter((file) => file.startsWith(prefix))) {
        const run = read(name);
        if (run.feature === feature + "-incomplete" || run.feature === feature + "-mismatch") continue;
        const stamp = run.recordedAt?.replace(/\D/g, "");
        const role = roleNames.find((r) => name === prefix + r.replace("_", "-") + "-" + stamp + ".json");
        if (!role || receipts.has(role)) throw new Error("invalid_audit_receipt");
        checkStart(run);
        checkRun(run, settings, actors);
        receipts.set(role, run);
    }
    return { settings, actors, receipts };
}

async function measure(name, ctx, needed) {
    switch (name) {
        case "approved":
            return (await import("./elevation-approved-entry.mjs")).probeApproved(ctx,
                ctx.workspace.workspaceSettings.forceDescription === false);
        case "reports": {
            const { createSubjectMeasureProbe } = await import("./elevation-measures.mjs");
            const reports = createSubjectMeasureProbe(false, { supplement: true });
            ctx.setGuard(reports.beforeRequest);
            return reports.execute(ctx);
        }
        case "entities":
            return (await import("./capability-entities.mjs")).probeEntities(ctx, needed);
        case "entries":
            return (await import("./capability-entries.mjs")).probeEntries(ctx);
        case "duplicates":
            return (await import("./capability-required-duplicates.mjs")).validateDuplicates(ctx);
        default:
            return (await import("./capability-entry-fields.mjs")).probeEntryFields(ctx, name.slice("field-".length));
    }
}

// Bind the source and transport together. Offline tests supply a complete
// in-memory adapter. The CLI always uses the pinned recorder below.
export function createHoldoutRunner({ list, read, record, lookup = canPerform, measurePart = measureHoldoutPart }) {
    return async function holdoutSections(label, keys, sections = all, training,
        { managersSeeAll = false, panel, quickRelay = false, twoUnmanaged = false } = {}) {
        const team = Array.isArray(sections) && sections.length === 1 && teamSections.get(sections[0]);
        const split = Array.isArray(sections) && sections.every(name => holdoutParts.includes(name));
        if (typeof label !== "string" || !/^holdout-[a-z0-9]+$/.test(label) || !Array.isArray(keys) || !Array.isArray(training) ||
            !training.every((p) => p?.settings) || !Array.isArray(sections) || !sections.length ||
            (twoUnmanaged && (!split || !sections.includes("managed") || !managersSeeAll)) ||
            (!split && (managersSeeAll || (!team && !sections.every((name) => all.includes(name))))) ||
            new Set(sections).size !== sections.length) {
            throw new Error("invalid_holdout_sections");
        }
        const primary = primaryProfile(label, keys, training, list, read, lookup, team);
        const { settings, actors, needed, checkStart } = primary;
        if (split) {
            if (primary.managersSeeAll !== managersSeeAll || (managersSeeAll && !(panel instanceof Map))) {
                throw new Error("confirm_manager_visibility_part");
            }
            if (sections.includes("hooks") && quickRelay !== true) throw new Error("explicit_quick_relay_required");
            for (const name of sections) {
                if (!requiredHoldoutParts(settings).includes(name)) throw new Error("invalid_holdout_part");
                if (completedRuns(label, list, read, name).length) throw new Error("holdout_part_already_complete");
            }
        }
        const required = settings.forceDescription || settings.forceTasks || settings.forceProjects || settings.forceTags;
        for (const name of sections) {
            // These two fixtures require optional fields. Their original
            // helpers also refuse to seed the missing-field cases otherwise.
            if ((name.startsWith("field-") && required) ||
                (name === "duplicates" && (required || settings.lockTimeEntries || settings.automaticLock))) {
                console.info("Incompatible holdout fixture", name);
                continue;
            }
            let guard;
            function beforeRequest(wire) {
                if (wire.dataSent?.notifyUsers === true || wire.dataSent?.sendEmail === true) {
                    throw new Error("notification_forbidden");
                }
                guard?.(wire);
            }
            await record(feature, "sweep-" + label + "-" + name, async (ctx) => {
                const { clients, workspace, workspaceId, mark, last, project, observations } = ctx;
                const initial = observations();
                checkStart(initial);
                checkRun(initial, settings, actors);
                if (initial.rows.length !== 1 || workspace.id !== workspaceId || workspace.featureSubscriptionType !== "TRIAL" ||
                    !same(project(workspace.workspaceSettings), settings)) throw new Error("unexpected_holdout_settings");
                last().observed = "ui-kiosk-off";
                const owner = clients.owner.workspace(workspaceId);
                async function checkActor(role) {
                    mark("manager-settings-read");
                    const current = await clients[role].workspace(workspaceId).workspaces.get();
                    if (current.id !== workspaceId || current.featureSubscriptionType !== "TRIAL" ||
                        !same(project(current.workspaceSettings), actors.get(role) ?? settings)) {
                        throw new Error("changed_actor_settings");
                    }
                }
                if (split) {
                    await preflightCallers(ctx, training, managersSeeAll);
                    checkRun(observations(), settings, actors);
                } else for (const role of roleNames) if (role !== "owner") await checkActor(role);
                mark("holdout-hook-inventory");
                if (checkedHookInventory(await owner.webhooks.list(), workspaceId).length) throw new Error("nonempty_hook_inventory");
                last().response = null;
                // Approved entries, reports and custom fields each verify
                // actor identity internally as part of their own fixture.
                const identity = split || team || ["entities", "entries", "duplicates"].includes(name) ?
                    await identifyAll(ctx, owner) : {};
                if (split && confirmedManagerVisibility(observations()) !== managersSeeAll) {
                    throw new Error("unconfirmed_manager_visibility");
                }
                const batch = {
                    ...ctx, ...identity, managersSeeAll, quickRelay, twoUnmanaged, probe: createProbe(ctx, split), setGuard(fn) { guard = fn; },
                    kiosk: false, teamManagerCreation: !team, managerEntryVisibility: "all", managerBillableEdit: true,
                };
                try {
                    if (split) await measurePart(batch, name);
                    else if (team) {
                        const { probeCore } = await import("./capability-core.mjs");
                        await probeCore(batch, { linkedCreation: team.resource });
                        // The owner's final read cannot detect a change to this grant.
                        await checkActor("team_manager");
                    } else await measure(name, batch, needed);
                } finally {
                    guard = undefined;
                }
                mark("holdout-settings-check");
                confirmSettings(ctx, await owner.workspaces.get());
                last().observed = "settings-unchanged";
                const run = observations();
                if (split) checkHoldoutPart(run, settings, actors, managersSeeAll);
                else checkRun(run, settings, actors);
                const comparison = validateSweep(run, true, lookup, panel);
                console.info("Holdout", name, comparison);
                if (comparison.mismatches.length) throw new Error("prediction_mismatch");
                if (team) {
                    checkCreation(run, "team_manager", team.creator, team.facts, false, 403);
                    for (const [action, facts] of Object.entries(team.linked)) {
                        checkCreation(run, "team_manager", action, facts, false, 403);
                    }
                    return;
                }
                // Only the entity supplement selects individual questions
                // by eligibility. The other panels exercise every actor.
                if (name !== "entities" && !roleNames.every((role) =>
                    run.rows.some((row) => row.role === role && isMeasurement(row)))) throw new Error("missing_holdout_role");
            }, { beforeRequest });
        }
    };
}

export const holdoutSections = createHoldoutRunner({ ...cassettes, record: runElevation });
