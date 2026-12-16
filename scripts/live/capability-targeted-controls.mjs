import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { probeAddonFilter } from "./capability-addon.mjs";
import { probeTimeOff } from "./capability-approvals-timeoff-probe.mjs";
import { probeLocks } from "./capability-locks-probe.mjs";
import { checkLeftovers, checkListeners, closeSettings, createWriter, isId, parseFlags, parseRoles } from "./capability-probe.mjs";
import { probeRates } from "./capability-rates-probe.mjs";
import { confirmedCreation, createProbe, differences, identifyAll } from "./capability-sweep.mjs";
import { validateSweep } from "./capability-validation.mjs";
import { createAssignmentProbe } from "./elevation-assignment.mjs";
import { probeCrud } from "./elevation-crud.mjs";
import { createHookRotationProbe, probeHookAccess } from "./elevation-hook-access.mjs";
import { openReceiver } from "./elevation-receiver.mjs";
import { failRun, runElevation, standardRoles, verifyActorRole, withProbeRoles } from "./elevation.mjs";

const page = (name) => ({ key: "adminOnlyPages", matches: (value) => isDeepStrictEqual(value, [name]) });
const reference = { round: "Round to nearest", minutes: "15" };
const weekdays = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const flag = (key, expected) => ({ key, matches: (value) => value === expected });
const creation = (key) => ({ key, mirrored: "entityCreationPermissions", matches: (value, settings) => value === true && confirmedCreation(settings) });
export const controls = {
    "admin-pages-project": page("PROJECT"),
    "admin-pages-reports": page("REPORTS"),
    "admin-pages-team": page("TEAM"),
    timesheet: { key: "canSeeTimeSheet", matches: (value) => value === true, forced: { forceProjects: true } },
    dashboard: { key: "onlyAdminsSeeDashboard", matches: (value) => value === true },
    "project-status": { key: "onlyAdminsSeeProjectStatus", matches: (value) => value === true },
    "round-minutes": { key: "round", matches: (value) => value?.round === reference.round && value.minutes !== reference.minutes },
    "round-up": { key: "round", matches: (value) => value?.round !== reference.round && value?.minutes === reference.minutes },
    "default-billable": { key: "defaultBillableProjects", matches: (value) => value === false },
    "task-rate": flag("taskRateEnabled", false),
    "private-projects": flag("isProjectPublicByDefault", false),
    "task-billable": flag("taskBillableEnabled", true),
    "week-start": { key: "weekStart", matches: (value) => weekdays.includes(value) },
    "force-projects": flag("forceProjects", true),
    "manager-edit": flag("canManagerEditUsersTime", true),
    "project-creation": creation("onlyAdminsCreateProject"),
    "task-creation": creation("onlyAdminsCreateTask"),
    "tag-creation": creation("onlyAdminsCreateTag"),
};
const bundles = ["core8-hooks", "webhooks-4roles"];
const heldOutLock = "held-out-lock";

export function targetedArguments(args) {
    const flags = parseFlags(args, { values: ["setting", "control", "bundle", "roles"], flags: ["quick-relay"] });
    const setting = flags.control ?? flags.setting;
    const refuse = () => { throw new Error("invalid_probe_arguments"); };
    if (flags.control && flags.setting) refuse();
    if (setting === heldOutLock) {
        if (flags.bundle || flags.roles || flags["quick-relay"]) refuse();
        return { setting, roles: [...standardRoles] };
    }
    const roles = parseRoles(flags.roles, flags.bundle ? standardRoles : ["owner"]);
    if (!Object.hasOwn(controls, setting ?? "") || flags["quick-relay"] !== true || (flags.bundle && !bundles.includes(flags.bundle)) ||
        roles.some((role) => !standardRoles.includes(role)) || (flags.bundle && roles.length !== standardRoles.length)) refuse();
    return { setting, roles: standardRoles.filter((role) => roles.includes(role)), ...(flags.bundle && { bundle: flags.bundle }) };
}

/** Only this setting, and any it forces, differs from the reference in the expected way. */
export function checkDelta(settings, setting) {
    const { key, matches, mirrored, forced = {} } = controls[setting];
    const changed = differences(settings);
    console.info("Changed settings", changed.join(",") || "none");
    if (!isDeepStrictEqual(changed, [key, ...(mirrored ? [mirrored] : []), ...Object.keys(forced)].sort()) ||
        !matches(settings[key], settings) ||
        Object.entries(forced).some(([name, value]) => settings[name] !== value)) throw new Error("unconfirmed_settings_delta");
}

async function projectTotals(ctx, roles) {
    const { clients, workspaceId, prefix, mark, probe } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const name = prefix + "totals";
    mark("schedule-project");
    const created = await owner.projects.create({ name, isPublic: true });
    const projectId = created?.id;
    if (!isId(projectId) || created.workspaceId !== workspaceId || created.name !== name) throw new Error("unverified_schedule_project");
    let closed = false;
    async function close() {
        mark("schedule-project-archive");
        const result = await owner.projects.update({ projectId, name, isPublic: true, archived: true });
        if (result?.id !== projectId || result.archived !== true) throw new Error("schedule_project_archive_failed");
        closed = true;
    }
    try {
        for (const archived of [false, true]) {
            if (archived) await close();
            for (const role of roles) {
                await probe(role, "scheduling.listOnProject", { archived, visibility: "public", managed: role === "owner" }, () =>
                    clients[role].workspace(workspaceId).scheduling.listOnProject({
                        projectId, start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59Z",
                    }));
            }
        }
    } finally {
        if (!closed) await close();
        mark("schedule-project-cleanup");
        await owner.projects.delete({ projectId });
    }
}

export async function probeTargeted(ctx, { setting, roles, setGuard, bundle, writer, receive = openReceiver }) {
    const { clients, workspaceId, workspace, project } = ctx;
    checkDelta(project(workspace.workspaceSettings), setting);
    await checkListeners(ctx);
    const listener = await receive(workspaceId);
    const results = {};
    try {
        if (bundle === "core8-hooks") {
            setGuard(writer.beforeRequest);
            try {
                results.rates = await probeRates(ctx, writer, { roles, amount: 1234, target: "TEST DEAC USER" });
                results.timeOff = await probeTimeOff(ctx, writer, { roles, decisions: ["APPROVED"], restorabilityOnly: false });
            } finally {
                setGuard(undefined);
            }
        }
        await withProbeRoles(roles, async () => {
            const { ids, users } = await identifyAll(ctx, clients.owner.workspace(workspaceId), { roles, confirm: verifyActorRole });
            const batch = { ...ctx, ids, users, probe: createProbe(ctx), setGuard };
            const guarded = async (section, execute) => {
                setGuard(section.beforeRequest);
                try {
                    await execute();
                } finally {
                    setGuard(undefined);
                }
            };
            if (setting === "default-billable") {
                const actors = new Map(Object.entries(ids));
                for (const mode of ["project-fields", "scoped-project-field", "project-override"]) await probeCrud(batch, mode, actors);
                await projectTotals(batch, roles);
                const assignments = createAssignmentProbe();
                await guarded(assignments, () => assignments.execute(batch, actors));
            }
            const reuse = async () => ({ url: listener.url, close: async () => {} });
            results.hooks = await probeHookAccess(batch, reuse);
            if (bundle) results.addonFilter = await probeAddonFilter(batch);
            const rotation = createHookRotationProbe(reuse, false, { preserveBaseline: true });
            await guarded(rotation, () => rotation.execute(batch));
            await checkLeftovers(ctx, Object.values(ids));
        });
    } finally {
        await listener.close();
    }
    await closeSettings(ctx);
    console.info("Targeted observations", results);
    return results;
}

/**
 * One fixed lock on a date that no training recording has. It is recorded as a
 * validation capture, so it can contradict the compiled rules but never feed them.
 */
export async function probeHeldOutLock(ctx, writer, { roles, profiles, validate = validateSweep }) {
    const { lockTimeEntries } = ctx.project(ctx.workspace.workspaceSettings);
    const cutoff = Date.parse(lockTimeEntries ?? "");
    if (!Number.isFinite(cutoff) || !profiles.length ||
        profiles.some(({ settings }) => Date.parse(settings.lockTimeEntries ?? "") === cutoff)) throw new Error("lock_date_not_held_out");
    const observed = await probeLocks(ctx, writer, { roles, mode: "fixed" });
    const result = validate(ctx.observations(), true);
    console.info("Held-out lock", { ...observed, ...result });
    if (result.mismatches.length) throw new Error("prediction_mismatch");
    return { ...observed, ...result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const options = targetedArguments(process.argv.slice(2));
        const writer = createWriter();
        if (options.setting === heldOutLock) {
            const { profiles } = (await import("../generate-capabilities.mjs")).registeredCapabilities();
            await runElevation("capabilities-validation", "sweep-locks-heldout", async (ctx) => {
                const { skipped } = await probeHeldOutLock(ctx, writer, { ...options, profiles });
                if (skipped.length) process.exitCode = 1;
            }, { beforeRequest: writer.beforeRequest, roles: options.roles, allowNonTagWebhooks: true });
        } else {
            let guard;
            const label = "sweep-targeted-" + options.setting + (options.bundle ? "-" + options.bundle : "");
            await runElevation("capabilities", label, async (ctx) => {
                const { rates, addonFilter } = await probeTargeted(ctx, { ...options, writer, setGuard(fn) { guard = fn; } });
                if (rates?.skipped.length || addonFilter?.unconfirmed) process.exitCode = 1;
            }, { beforeRequest: (wire) => guard?.(wire), roles: options.roles, allowNonTagWebhooks: true });
        }
    } catch (error) {
        failRun(error);
    }
}
