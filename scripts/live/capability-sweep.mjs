// One pinned, serial measurement for a UI-confirmed settings profile. The
// workspace has no public API for changing these switches. Never toggle them
// here. Verify the *entire* projected delta before creating a single fixture.
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { questions } from "../lib/capability-panel.mjs";
import { probeCrud } from "./elevation-crud.mjs";
import { createHookRotationProbe, probeHookAccess } from "./elevation-hook-access.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { createProfileFieldProbe } from "./elevation-profile-field.mjs";
import { openReceiver } from "./elevation-receiver.mjs";
import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

export const referenceProfile = "spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json";
const before = new URL("../../" + referenceProfile, import.meta.url);
const baseline = JSON.parse(readFileSync(before, "utf8")).rows[0].response.workspaceSettings;
const id = (value) => typeof value === "string" && /^[0-9a-f]{24}$/.test(value);

export function differences(settings, original = baseline) {
    const sorted = (s) => {
        const copy = structuredClone(s);
        for (const list of [copy.adminOnlyPages, copy.approvalSettings?.approvalRoles,
            copy.expenseApprovalSettings?.approvalRoles, copy.workingDays]) {
            if (Array.isArray(list)) list.sort();
        }
        return copy;
    };
    const left = sorted(settings), right = sorted(original);
    return [...new Set([...Object.keys(left), ...Object.keys(right)])]
        .filter((key) => !isDeepStrictEqual(left[key], right[key])).sort();
}

// A wider recording alone cannot make a profile independent. Require at
// least three changes to common settings and count mirrored switches once.
export function settingsDistance(settings, original) {
    const changed = new Set(differences(settings, original).filter((key) =>
        Object.hasOwn(settings, key) && Object.hasOwn(original, key)));
    if (["onlyAdminsCreateProject", "onlyAdminsCreateTask", "onlyAdminsCreateTag"].some((k) => changed.has(k))) {
        changed.delete("entityCreationPermissions");
    }
    // All users, public projects and own entries are choices on one
    // selector. Changing the dashboard is a separate decision.
    if (changed.has("onlyAdminsSeeAllTimeEntries")) changed.delete("onlyAdminsSeePublicProjectsEntries");
    if (changed.has("timeApprovalEnabled")) changed.delete("approvalSettings");
    if (changed.has("schedulingEnabled")) changed.delete("schedulingSettings");
    if (changed.has("durationFormat")) {
        changed.delete("decimalFormat");
        changed.delete("trackTimeDownToSecond");
    }
    if (changed.has("lockTimeEntries")) {
        changed.delete("automaticLock");
        changed.delete("lockTimeZone");
    }
    return changed.size;
}

// Some role controls are projected differently for callers and the owner.
// Reject an accidental training profile before provisioning the first fixture.
// Use the same read label as the supplements so later reads must agree.
export async function preflightCallers({ workspaceId, clients, mark, project, last }, training, managersSeeAll = false) {
    const verification = managersSeeAll && await import("./capability-validation.mjs");
    for (const role of roleNames) {
        if (role === "owner") continue;
        mark("manager-settings-read");
        const current = await clients[role].workspace(workspaceId).workspaces.get();
        if (current.id !== workspaceId || current.featureSubscriptionType !== "TRIAL" || !current.workspaceSettings) {
            throw new Error("unconfirmed_actor_workspace");
        }
        const settings = project(current.workspaceSettings);
        if (JSON.stringify(settings).includes('"redacted"') || !Object.keys(baseline).every(key => Object.hasOwn(settings, key)) ||
            !training.length || training.some(p => settingsDistance(settings, p.settings) < 3)) {
            throw new Error("unconfirmed_actor_distance");
        }
        if (managersSeeAll && role.endsWith("_manager")) {
            const row = last();
            if (row.role !== role || row.status !== 200 || row.case !== "manager-settings-read" ||
                !verification.unrestrictedVisibility(settings)) throw new Error("unconfirmed_manager_visibility");
            row.observed = verification.managerVisibilityReceipt;
        }
    }
}

// A synthetic entry makes the roster comparison independent of the order of
// users and does not need an account-wide lookup. Use all required fields even
// in the control so the same identity check works under each requirement.
export async function identifyAll(ctx, owner) {
    const { clients, mark, last, prefix, workspaceId, workspace } = ctx;
    mark("sweep-roster");
    const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
    if (!Array.isArray(users) || users.length >= 200 || last().lastPage === false) throw new Error("incomplete_roster");
    const ids = {};
    const name = prefix + "identify";
    const now = Math.floor(Date.now() / 1000) * 1000;
    const stopwatch = workspace.workspaceSettings.timeTrackingMode === "STOPWATCH_ONLY";
    if (stopwatch) {
        mark("sweep-timer-check");
        const timers = await owner.timeEntries.listInProgress({ "page-size": 200 });
        if (!Array.isArray(timers) || timers.length || last().lastPage === false) throw new Error("active_timers");
    }
    let projectId, tagId;
    function fresh(record) {
        if (!id(record?.id) || record.workspaceId !== workspaceId || record.name !== name ||
            record.archived !== false) throw new Error("identity_fixture_not_confirmed");
        return record.id;
    }
    try {
        mark("sweep-identity-setup");
        const project = await owner.projects.create({ name, isPublic: true });
        projectId = fresh(project);
        if (!project.public) throw new Error("identity_project_not_public");
        // A just-created project may not be visible to the task service.
        // Require a confirmed owner read, without retrying the task POST.
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            let current;
            try {
                current = await owner.projects.get({ projectId });
            } catch (error) {
                if ([400, 404].includes(error?.statusCode) && last().code === 501 && delay < 3000) continue;
                throw error;
            }
            if (fresh(current) !== projectId || current.public !== true) throw new Error("changed_identity_project");
            break;
        }
        const task = await owner.tasks.create({ name, projectId });
        if (!id(task?.id) || task.projectId !== projectId || task.status !== "ACTIVE") throw new Error("identity_task_failed");
        tagId = fresh(await owner.tags.create({ name }));
        for (const role of roleNames) {
            const description = name + "-" + role.replace("_", "-");
            mark("identity-entry");
            const entry = await clients[role].workspace(workspaceId).timeEntries.create({
                description, projectId, taskId: task.id, tagIds: [tagId],
                start: new Date(now - 60_000).toISOString(), ...(!stopwatch && { end: new Date(now).toISOString() }),
            });
            if (!id(entry?.id) || entry.workspaceId !== workspaceId || entry.description !== description ||
                entry.projectId !== projectId) throw new Error("identity_entry_unconfirmed");
            try {
                const actor = users.find((user) => user.id === entry.userId);
                const expected = role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase();
                if (!id(actor?.id) || Object.values(ids).includes(actor.id) || !Array.isArray(actor.roles) ||
                    (role === "member" ? actor.roles.length : !actor.roles.some((r) => r.role === expected))) {
                    throw new Error("incorrect_role_assignment");
                }
                ids[role] = actor.id;
            } finally {
                // The owner's replica can lag a just-created member entry.
                // Confirm the exact ID and marker before the single delete.
                for (const delay of [0, 500, 1500, 3000]) {
                    if (delay) await wait(delay);
                    mark("sweep-identity-readback");
                    let found;
                    try {
                        found = await owner.timeEntries.get({ timeEntryId: entry.id });
                    } catch (error) {
                        if ((error?.statusCode === 404 || (error?.statusCode === 400 && last().code === 501)) && delay < 3000) continue;
                        throw error;
                    }
                    if (found?.id !== entry.id || found.userId !== entry.userId || found.workspaceId !== workspaceId ||
                        found.description !== description || found.projectId !== projectId) throw new Error("changed_identity_entry");
                    break;
                }
                mark("sweep-identity-cleanup");
                await owner.timeEntries.delete({ timeEntryId: entry.id });
            }
        }
    } finally {
        mark("sweep-identity-cleanup");
        if (tagId) await owner.tags.delete({ tagId });
        if (projectId) {
            const archived = await owner.projects.update({ projectId, name, archived: true, isPublic: true });
            if (archived.id !== projectId || !archived.archived || !archived.public) throw new Error("identity_archive_failed");
            await owner.projects.delete({ projectId });
        }
    }
    return { users, ids };
}

export function createProbe(ctx, verify = false) {
    return async (role, name, entity, request) => {
        const operation = operations().get(name);
        if (!operation || !roleNames.includes(role)) throw new Error("invalid_sweep_operation");
        const start = ctx.calls();
        // The second manager roster confirms these targets. A transport
        // failure before the dispatcher returns must leave a retry target,
        // never a completed write with the second roster missing.
        const pending = verify && entity?.managedUser !== undefined;
        ctx.mark(pending ? "managed-attempt" : "probe", { entity });
        let data, refusal;
        try {
            data = await request();
        } catch (error) {
            if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
            refusal = error.statusCode;
        }
        const row = ctx.last();
        if (ctx.calls() !== start + 1 || row.operationId !== operation.operationId || row.role !== role ||
            (refusal ? row.status !== refusal : row.status < 200 || row.status >= 300)) throw new Error("operation_mismatch");
        // These probes only establish access. Avoid retaining user record content.
        if (!refusal && ["memberProfiles.get", "users.list", "users.filterWorkspaceUsers", "users.findUserTeamManagers",
            "webhooks.list"].includes(name)) row.response = null;
        return data;
    };
}

export async function probeProfileFields(ctx, actors, verify) {
    // The transport already annotates manager requests in a visibility
    // supplement or when the owner has restricted access to other entries.
    const managerControls = verify && !ctx.explicitManagers && !ctx.managersSeeAll &&
        ctx.workspace.workspaceSettings.onlyAdminsSeeAllTimeEntries === false;
    const fields = createProfileFieldProbe({ managerControls });
    ctx.setGuard(fields.beforeRequest);
    try {
        await fields.execute(ctx, actors);
    } finally {
        ctx.setGuard(undefined);
    }
}

async function otherActions(ctx, actors, receiver, verify = false, hooksOnly = false) {
    const { mark, last, clients, workspaceId, probe, setGuard } = ctx;
    if (!hooksOnly && !ctx.explicitManagers) {
        const { probeAddonFilter } = await import("./capability-addon.mjs");
        await probeAddonFilter(ctx);
        for (const role of roleNames) {
            const ws = clients[role].workspace(workspaceId);
            await probe(role, "customFields.listForWorkspace", {}, () => ws.customFields.listForWorkspace());
            await probe(role, "webhooks.list", {}, () => ws.webhooks.list());
        }
        for (const mode of ["fields", "project-fields"]) await probeCrud(ctx, mode, actors);
    }
    if (!hooksOnly) await probeProfileFields(ctx, actors, verify);
    // Register the existing test receiver only after all tag creation is over.
    // No events are triggered. Never change or adopt a pre-existing webhook.
    mark("sweep-hook-inventory");
    const owner = clients.owner.workspace(workspaceId);
    if (checkedHookInventory(await owner.webhooks.list(), workspaceId).length) throw new Error("nonempty_hook_inventory");
    last().observed = "no-active-listeners";
    if (receiver === false) return;
    const listener = await receiver;
    if (listener.error) throw listener.error;
    const receive = async (scope) => {
        if (scope !== workspaceId) throw new Error("unexpected_workspace");
        return { url: listener.url, close: async () => {} };
    };
    async function registrations(batch) {
        try {
            await probeHookAccess(batch, receive);
            const rotation = createHookRotationProbe(receive);
            setGuard(rotation.beforeRequest);
            await rotation.execute(batch);
        } finally {
            setGuard(undefined);
        }
    }
    await registrations(ctx);
    // The panel includes manager reads of the owner's registrations both
    // with and without an explicit visibility annotation. Use new targets,
    // after the first inventory has been restored, on the same live lock.
    if (verify && !ctx.managersSeeAll && !ctx.workspace.workspaceSettings.onlyAdminsSeeAllTimeEntries) {
        const prefix = "zz-sdk-test-" + new Date().toISOString().replace(/\D/g, "") + "-";
        if (ctx.observations().feature !== "capabilities-validation" || ctx.managerEntryVisibility !== "all" ||
            ctx.explicitManagers || prefix.slice(0, 27) === ctx.prefix.slice(0, 27)) throw new Error("invalid_manager_control");
        await registrations({ ...ctx, prefix, explicitManagers: true });
    }
}

// Each part owns its fixtures. Never share an ID, role check or response
// with another run. The primary still owns the history and creation controls.
const domainParts = ["finance", "administration"];
export const holdoutParts = Object.freeze(["core-entries", ...domainParts, "fields", "hooks", "managed"]);

function managedProfile(settings) {
    return !settings.lockTimeEntries && !settings.automaticLock &&
        settings.timeTrackingMode === "DEFAULT" && settings.expensesEnabled;
}

export function requiredHoldoutParts(settings) {
    return holdoutParts.filter(name => name !== "managed" || managedProfile(settings));
}

export async function measureHoldoutPart(batch, name) {
    if (batch.observations().feature !== "capabilities-validation" || batch.explicitManagers ||
        !requiredHoldoutParts(batch.workspace.workspaceSettings).includes(name)) throw new Error("invalid_holdout_part");
    if (name === "core-entries") {
        const { probeCore } = await import("./capability-core.mjs");
        const { probeTimerStarts } = await import("./capability-timer-mode.mjs");
        await probeCore(batch, { holdout: name });
        return probeTimerStarts(batch);
    }
    if (domainParts.includes(name)) {
        const { probeDomains } = await import("./capability-domains.mjs");
        return probeDomains(batch, { part: name });
    }
    if (name === "managed") {
        const { probeManagedWrites } = await import("./capability-managed.mjs");
        return probeManagedWrites(batch, { includeUnmanaged: true, twoUnmanaged: batch.twoUnmanaged });
    }
    const actors = new Map(Object.entries(batch.ids));
    if (name === "fields") {
        for (const mode of ["scoped-project-field", "project-override"]) await probeCrud(batch, mode, actors);
        return otherActions(batch, actors, false, true);
    }
    // Only this section requires the relay. Confirm its public route before
    // checking the inventory and registering disposable listeners.
    if (name !== "hooks" || batch.quickRelay !== true) throw new Error("explicit_quick_relay_required");
    const receiver = await openReceiver(batch.workspaceId);
    try {
        await otherActions(batch, actors, receiver, true, true);
    } finally {
        await receiver.close();
    }
}

// The disabled-module campaign keeps its targets alive during the same
// serial sweep. Both paths take one confirmed workspace snapshot per stage.
export async function measureProfile(batch, { verify = false, additionalOnly = false, supplement = false, permissions = false } = {}) {
    if (permissions && (verify || batch.observations().feature !== "capabilities")) {
        throw new Error("targeted_training_only");
    }
    const { probeCore } = await import("./capability-core.mjs");
    if (verify) {
        if (supplement || additionalOnly) throw new Error("invalid_holdout_primary");
        await probeCore(batch, { holdout: "primary", projectDefaults: "include" });
        const { probeVariants } = await import("./capability-variants.mjs");
        console.info("History and profile controls", await probeVariants(batch));
        return;
    }
    const { probeDomains } = await import("./capability-domains.mjs");
    // HTTPS DNS propagation can take minutes. Warm up the listener in
    // this run. Nothing subscribes to an event during fixture creation.
    // All API requests continue to share the single serial request lane.
    // A targeted permission comparison includes inventory and add-on
    // filtering. Only the full sweep sets up disposable webhook targets.
    const receiver = !permissions && !supplement && !additionalOnly &&
        openReceiver(batch.workspaceId).catch((error) => ({ error }));
    try {
        await probeCore(batch, { repair: supplement, additionalOnly });
        batch.setGuard(undefined);
        // For the member creation switches, cover entry, project, client,
        // tag and task writes plus the scoped reads across other modules.
        // Other writes stay untested. A holdout always runs all sections.
        if (permissions && ["onlyAdminsCreateProject", "onlyAdminsCreateTask", "onlyAdminsCreateTag"]
            .some((key) => batch.workspace.workspaceSettings[key] === true)) {
            await probeDomains(batch, { readsOnly: true });
            return;
        }
        const actors = new Map(Object.entries(batch.ids));
        if (!additionalOnly) {
            for (const mode of ["scoped-project-field", "project-override"]) await probeCrud(batch, mode, actors);
        }
        if (!supplement && !additionalOnly) {
            await probeDomains(batch);
            batch.setGuard(undefined);
            await otherActions(batch, actors, receiver);
        }
    } finally {
        if (receiver) await (await receiver).close?.();
    }
}

export async function sweep(label, keys, verify, additionalOnly = false, visibility, sections = [], auditOnly = false,
    permissions = false, teamCreationOff = false, managersSeeAll = false, part, quickRelay = false, twoUnmanaged = false) {
    if (typeof twoUnmanaged !== "boolean" || (twoUnmanaged && (!verify || !managersSeeAll ||
        (sections.length && !sections.includes("managed"))))) throw new Error("invalid_two_member_validation");
    if (part !== undefined && (verify || permissions || additionalOnly || visibility || sections.length || auditOnly ||
        teamCreationOff || managersSeeAll ||
        !["core", "domains", ...domainParts, "drafts", "extras", "fields", "hooks", "timers"].includes(part) ||
        !label.endsWith("-" + part) || !keys.length || keys.some((key) => ![
            "durationFormat", "trackTimeDownToSecond", "decimalFormat", "round", "timeRoundingInReports",
            "defaultBillableProjects", "kioskEnabled", "canManagerLaunchKiosk", "kioskProjectsAndTasksEnabled",
        ].includes(key)))) throw new Error("invalid_training_part");
    if (managersSeeAll && (managersSeeAll !== true || !verify || !/^holdout-[a-z0-9]+$/.test(label) ||
        additionalOnly || visibility || sections.some(name => !holdoutParts.includes(name)) ||
        auditOnly || permissions || teamCreationOff)) {
        throw new Error("confirm_manager_visibility_primary");
    }
    const defaults = { "visibility-default": [], "visibility-private": ["isProjectPublicByDefault"] }[label];
    if (defaults && (!permissions || !isDeepStrictEqual(keys, defaults))) throw new Error("unexpected_visibility_control");
    const bulkProject = label === "timesheet-project-edit";
    if (bulkProject && (!permissions || !isDeepStrictEqual([...keys].sort(), ["canSeeTimeSheet", "forceProjects"]))) {
        throw new Error("unexpected_bulk_project_profile");
    }
    const dashboardCategories = label === "dashboard-categories";
    if (dashboardCategories && (!permissions || !isDeepStrictEqual([...keys].sort(),
        ["onlyAdminsSeeAllTimeEntries", "onlyAdminsSeeDashboard"]))) throw new Error("unexpected_category_profile");
    const ratesExpenses = label === "rates-expenses";
    if (ratesExpenses && (!permissions || !isDeepStrictEqual(keys, ["onlyAdminsSeeBillableRates"]))) {
        throw new Error("unexpected_expense_control");
    }
    if (permissions && (verify || additionalOnly || visibility || auditOnly || sections.length || (!keys.length && !defaults))) {
        throw new Error("targeted_training_only");
    }
    if (/^holdout(?:-|$)/.test(label) !== verify) throw new Error("confirm_holdout_mode");
    if (auditOnly && (!verify || visibility || additionalOnly || sections.length)) throw new Error("invalid_audit_resume");
    if (verify && visibility && /^holdout-[a-z0-9]+-manager-(all|own|public)$/.exec(label)?.[1] !== visibility) {
        throw new Error("confirm_manager_supplement");
    }
    const linkedCreation = { "team-projects-off": "projects", "team-tasks-off": "tasks" }[label];
    const managerSection = sections.find((name) => name === "team-projects" || name === "team-tasks");
    const flag = (managerSection?.slice(5) ?? linkedCreation) === "projects" ? "onlyAdminsCreateProject" : "onlyAdminsCreateTask";
    if (Boolean(linkedCreation || managerSection) !== teamCreationOff ||
        (linkedCreation && (!permissions || !isDeepStrictEqual([...keys].sort(), ["entityCreationPermissions", flag]))) ||
        (managerSection && (!verify || sections.length !== 1 || !keys.includes(flag) || !keys.includes("entityCreationPermissions")))) {
        throw new Error("confirm_team_creation_control");
    }
    if (sections.length && (!verify || visibility || additionalOnly)) throw new Error("unexpected_holdout_sections");
    const kiosk = keys.includes("kioskEnabled");
    if (kiosk && (verify || additionalOnly || visibility || keys.some((key) =>
        !["kioskEnabled", "canManagerLaunchKiosk", "kioskProjectsAndTasksEnabled"].includes(key)))) {
        throw new Error("unexpected_kiosk_profile");
    }
    if (verify && !visibility && !auditOnly && (!sections.length || sections.includes("hooks")) &&
        quickRelay !== true) throw new Error("explicit_quick_relay_required");
    // A manager's explicit "all" and an omitted flag are distinct public
    // queries. Exercise both with fresh targets, even where the role editor
    // has no effect on the workspace DTO.
    const explicitManagers = verify && visibility === "all";
    const { probeCore } = await import("./capability-core.mjs");
    const { probeDomains } = await import("./capability-domains.mjs");
    const { actorSettings, confirmedManagerVisibility, validateSweep } = await import("./capability-validation.mjs");
    if (verify && !auditOnly) {
        const { preflightAudit } = await import("./capability-audit.mjs");
        preflightAudit();
        if (!visibility && !sections.length) {
            const { assertNewPrimary } = await import("./capability-holdout.mjs");
            assertNewPrimary(label);
        }
    }
    // Check against every compiled profile before the first fixture.
    // A switch combination one step away from a non-baseline run is
    // unsuitable for independent validation even if the baseline is far away.
    const data = verify && (await import("../generate-capabilities.mjs")).registeredCapabilities();
    const training = verify ? data.profiles : [];
    const panel = managersSeeAll ? questions(data, roleNames) : undefined;
    if (auditOnly) {
        const { resumeAudit } = await import("./capability-audit.mjs");
        return resumeAudit(label, [...keys].sort(), training);
    }
    if (sections.length) {
        const { holdoutSections } = await import("./capability-holdout.mjs");
        return holdoutSections(label, [...keys].sort(), sections, training, { managersSeeAll, panel, quickRelay, twoUnmanaged });
    }
    const checkManagerStart = verify && visibility
        ? (await import("./capability-holdout.mjs")).managerPrimary(label, [...keys].sort(), training) : undefined;
    let guard, audit;
    function beforeRequest(wire) {
        if (wire.dataSent?.notifyUsers === true || wire.dataSent?.sendEmail === true) throw new Error("notification_forbidden");
        guard?.(wire);
    }
    await runElevation(verify ? "capabilities-validation" : "capabilities", "sweep-" + label, async (ctx) => {
        checkManagerStart?.(ctx.observations());
        const { clients, workspaceId, workspace, mark, last, project } = ctx;
        const owner = clients.owner.workspace(workspaceId);
        const settings = project(workspace.workspaceSettings);
        const delta = differences(settings);
        console.info("Changed settings", delta.join(",") || "none");
        if (settings.kioskEnabled !== kiosk || !isDeepStrictEqual(delta, [...keys].sort()) || JSON.stringify(settings).includes('"redacted"') ||
            !Object.keys(baseline).every((key) => Object.hasOwn(settings, key)) ||
            (verify && (delta.length < 3 || training.some((p) => settingsDistance(settings, p.settings) < 3)))) throw new Error("unconfirmed_settings_delta");
        last().observed = kiosk ? "ui-kiosk-on" : "ui-kiosk-off";
        if (verify) await preflightCallers(ctx, training, managersSeeAll);
        mark("sweep-hook-inventory");
        if (checkedHookInventory(await owner.webhooks.list(), workspaceId).length) throw new Error("nonempty_hook_inventory");
        const { ids, users } = await identifyAll(ctx, owner);
        if (managersSeeAll && !confirmedManagerVisibility(ctx.observations())) throw new Error("unconfirmed_manager_visibility");
        const batch = {
            ...ctx, users, ids, explicitManagers, managersSeeAll, setGuard(fn) { guard = fn; }, probe: createProbe(ctx, verify),
            // Confirmed in the role editor. Keep manager switches fixed when
            // changing member permissions. Record on applicable entities only.
            kiosk, teamManagerCreation: !teamCreationOff, managerEntryVisibility: visibility ?? "all", managerBillableEdit: true,
        };
        if (visibility) {
            const { probeManagerVisibility } = await import("./capability-manager.mjs");
            // The response can describe this manager's visibility rather
            // than the member defaults in the owner's workspace read.
            for (const role of ["team_manager", "project_manager"]) {
                mark("manager-settings-read");
                const current = await clients[role].workspace(workspaceId).workspaces.get();
                if (current.id !== workspaceId || current.featureSubscriptionType !== "TRIAL" ||
                    !current.workspaceSettings || JSON.stringify(project(current.workspaceSettings)).includes('"redacted"')) {
                    throw new Error("unconfirmed_manager_workspace");
                }
            }
            console.info("Manager visibility controls", await probeManagerVisibility(batch, visibility));
            if (explicitManagers) {
                const receiver = openReceiver(workspaceId).catch((error) => ({ error }));
                try {
                    await probeCore(batch);
                    await probeDomains(batch);
                    await otherActions(batch, new Map(Object.entries(ids)), receiver);
                } finally {
                    await (await receiver).close?.();
                }
                mark("sweep-settings-check");
                confirmSettings(ctx, await owner.workspaces.get());
            }
            const results = validateSweep(ctx.observations(), verify);
            console.info("Manager comparisons", results);
            if (results.mismatches.length) throw new Error("prediction_mismatch");
            return;
        }
        const supplement = label === "weekly-control" && !keys.length && !verify;
        if (!verify && !additionalOnly && settings.lockTimeEntries !== null) {
            // The ordinary sweep keeps fixtures after the effective cutoff.
            // Also measure the exact boundary and both sides of it before
            // treating matching unlocked outcomes as a controlled comparison.
            const { probeRequired } = await import("./elevation-required.mjs");
            mark("sweep-lock-control");
            confirmSettings(ctx, await owner.workspaces.get());
            const count = ctx.calls();
            await probeRequired(batch, settings.automaticLock ? "automatic" : "locked");
            const samples = ctx.observations().rows.slice(count).filter((r) => r.case === "settings-probe");
            if (!roleNames.every((role) => samples.filter((r) => r.role === role).length === 6)) {
                throw new Error("unconfirmed_lock_boundary");
            }
        }
        if (defaults) await probeCore(batch, { projectDefaults: "only" });
        else if (bulkProject) await probeCore(batch, { bulkProject });
        else if (dashboardCategories) {
            const { confirmCategoryAccess } = await import("./elevation-finance.mjs");
            await confirmCategoryAccess(batch);
        }
        else if (ratesExpenses) {
            const { confirmExpenseAccess } = await import("./elevation-finance.mjs");
            await confirmExpenseAccess(batch);
        }
        else if (linkedCreation) await probeCore(batch, { linkedCreation });
        else if (part === "core") await probeCore(batch);
        else if (part) {
            // Independent training receipts keep a completed batch usable
            // when a later fixture fails. Re-read every caller's settings.
            for (const role of roleNames) {
                await batch.probe(role, "workspaces.get", {}, () => clients[role].workspace(workspaceId).workspaces.get());
            }
            if (part === "domains") await probeDomains(batch);
            else if (domainParts.includes(part)) await probeDomains(batch, { part });
            else if (part === "timers") await probeCore(batch, { repair: true, timersOnly: true });
            else if (part === "drafts") {
                const { confirmDraftAccess } = await import("./elevation-finance.mjs");
                await confirmDraftAccess(batch);
            } else {
                const actors = new Map(Object.entries(batch.ids));
                const receiver = part !== "fields" && openReceiver(workspaceId).catch((error) => ({ error }));
                try {
                    if (part !== "hooks") {
                        for (const mode of ["scoped-project-field", "project-override"]) await probeCrud(batch, mode, actors);
                    }
                    await otherActions(batch, actors, receiver, false, part === "hooks");
                } finally {
                    if (receiver) await (await receiver).close?.();
                }
            }
        }
        else await measureProfile(batch, { verify, additionalOnly, supplement, permissions });
        if (!verify && settings.canManagerEditUsersTime && !additionalOnly && managedProfile(settings)) {
            const { probeManagedWrites } = await import("./capability-managed.mjs");
            console.info("Manager edit comparisons", await probeManagedWrites(batch, { includeUnmanaged: true }));
        }
        if (!verify && !additionalOnly && settings.onlyAdminsCanChangeBillableStatus) {
            // Creation and editing are separate decisions. Finish with the
            // guarded edit section's owner settings read so the compiler can
            // verify the refusal, unchanged entry and cleanup together.
            const { createBillableProbe, probeBillableStart } = await import("./elevation-billable.mjs");
            await probeBillableStart(batch);
            const edit = createBillableProbe({ adminsOnly: true, managersEnabled: batch.managerBillableEdit });
            batch.setGuard(edit.beforeRequest);
            try {
                await edit.execute(batch);
                if (last().case !== "billable-settings") throw new Error("missing_billable_settings");
            } finally {
                batch.setGuard(undefined);
            }
        } else {
            mark("sweep-settings-check");
            confirmSettings(ctx, await owner.workspaces.get());
        }
        last().observed = "settings-unchanged";
        const captured = ctx.observations();
        if (managersSeeAll && !confirmedManagerVisibility(captured)) throw new Error("unconfirmed_manager_visibility");
        const comparison = validateSweep(captured, verify, undefined, panel);
        console.info("Sweep", comparison);
        if (comparison.mismatches.length) throw new Error("prediction_mismatch");
        if (verify) audit = { workspace, ids, actors: actorSettings(captured) };
    }, { beforeRequest, explicitManagers });
    if (verify && !visibility) {
        const { validateAudit } = await import("./capability-audit.mjs");
        const { holdoutSections } = await import("./capability-holdout.mjs");
        await validateAudit(label, audit);
        await holdoutSections(label, [...keys].sort(), requiredHoldoutParts(audit.workspace.workspaceSettings), training,
            { managersSeeAll, panel, quickRelay, twoUnmanaged });
        await holdoutSections(label, [...keys].sort(), undefined, training);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [label, ...args] = process.argv.slice(2);
    const verify = args.includes("--verify");
    const extra = args.includes("--additional-only");
    const auditOnly = args.includes("--audit-only");
    const permissions = args.includes("--permissions");
    const teamCreationOff = args.includes("--team-creation-off");
    const managersSeeAll = args.includes("--managers-see-all");
    const twoUnmanaged = args.includes("--two-unmanaged");
    const part = args.find((flag) => flag.startsWith("--train-"))?.slice(8);
    const keys = args.filter((flag) => !flag.startsWith("--"));
    const sections = args.filter((arg) => arg.startsWith("--section-")).map((arg) => arg.slice(10));
    const visibility = ["all", "public", "own"].find((value) => args.includes("--visibility-" + value));
    const required = visibility ? ["--kiosk-off", "--visibility-" + visibility,
        ...(verify && visibility === "all" ? ["--quick-relay"] : [])] :
        [keys.includes("kioskEnabled") ? "--kiosk-on" : "--kiosk-off",
            ...((sections.length && !sections.includes("hooks")) || auditOnly ||
                ["core", "domains", ...domainParts, "fields", "drafts", "timers"].includes(part) ?
                [] : [permissions ? "--permissions" : "--quick-relay"]),
            teamCreationOff ? "--team-creation-off" : "--managers-unchanged"];
    if (!/^[a-z][a-z0-9-]*$/.test(label ?? "") || !required.every((flag) => args.includes(flag)) ||
        keys.some((key) => !Object.hasOwn(baseline, key)) || (extra && (verify || visibility)) ||
        args.length !== keys.length + required.length + sections.length + Number(auditOnly) + Number(managersSeeAll) +
            Number(twoUnmanaged) + Number(part !== undefined) + (verify || extra ? 1 : 0)) {
        failRun(new Error("confirm_sweep_profile"));
    } else {
        // The imported controls also use helpers from this module. Finish
        // module initialization before their dynamic imports resolve.
        sweep(label, keys, verify, extra, visibility, sections, auditOnly, permissions, teamCreationOff, managersSeeAll, part,
            args.includes("--quick-relay"), twoUnmanaged).catch(failRun);
    }
}
