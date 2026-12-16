import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { canPerform } from "@apet97/clockify115-sdk/capabilities";
import { operations } from "@apet97/clockify115-sdk/operations";

import { roleContext } from "../lib/capability-management.mjs";
import {
    checkLeftovers, checkListeners, closeSettings, createAttempts, createClaims, createWriter, eventually, identifyRoles, isId, parseFlags, slug,
} from "./capability-probe.mjs";
import { readRoster, userFacts, withProject } from "./capability-new-actions-probe.mjs";
import { confirmedDelta, createProbe, differences, identifyAll, measureProfile } from "./capability-sweep.mjs";
import { failRun, runElevation, standardRoles, verifyActorRole, withProbeRoles } from "./elevation.mjs";

const combined = "team_manager+project_manager";
const adminExceptions = ["users.removeRole", "workspaces.updateUserStatus"];

export function adminCombinedArguments(args) {
    const flags = parseFlags(args, { values: ["mode", "actor", "label", "keys", "target-admin"],
        flags: ["verify", "quick-relay", "allow-deac-test-user", "combined-managed", "skip-unmanaged-target"] });
    const { mode, actor, label } = flags;
    const given = Object.keys(flags);
    if (flags["combined-managed"]) {
        const keys = flags.keys?.split(",") ?? [];
        if (given.some((name) => !["combined-managed", "keys", "skip-unmanaged-target"].includes(name)) ||
            (keys.length && !isDeepStrictEqual(keys, ["canManagerEditUsersTime"]))) throw new Error("invalid_probe_arguments");
        return { mode: "combined-managed", keys, label: keys.length ? "manager-edit" : "reference",
            ...(flags["skip-unmanaged-target"] && { skipUnmanaged: true }) };
    }
    if (mode === "admin-exceptions" && given.every((name) => ["mode", "target-admin", "allow-deac-test-user"].includes(name))) {
        return { mode, targetAdmin: flags["target-admin"], deactivate: flags["allow-deac-test-user"] === true };
    }
    if (mode !== "single-actor-sweep" || !["admin", combined].includes(actor) || !/^[a-z][a-z0-9-]*$/.test(label ?? "") ||
        label.includes("holdout") || flags["target-admin"] || flags["allow-deac-test-user"]) throw new Error("invalid_probe_arguments");
    if (flags["quick-relay"] !== true) throw new Error("explicit_quick_relay_required");
    return { mode, actor, label, verify: flags.verify === true, keys: flags.keys?.split(",").sort() ?? [] };
}

export async function probeAdminExceptions(ctx, writer, { targetAdmin, deactivate }) {
    const { clients, workspaceId, mark, last } = ctx;
    await checkListeners(ctx);
    const { ids } = await identifyRoles(ctx, writer, ["owner", "admin"]);
    const { attempt, promote } = createAttempts(ctx, writer);
    async function roster(role = "owner") {
        mark("admin-roster");
        const users = await clients[role].workspace(workspaceId).users
            .list({ "include-roles": true, memberships: "WORKSPACE", status: "ALL", "page-size": 200 });
        last().response = null;
        if (!Array.isArray(users) || users.length >= 200) throw new Error("incomplete_roster");
        return users;
    }
    const statusOf = (users, userId) => users.find((user) => user.id === userId)?.memberships
        ?.find((item) => item.targetId === workspaceId && item.membershipType === "WORKSPACE")?.membershipStatus;
    const isAdmin = (users, userId) => {
        try {
            return Boolean(verifyActorRole(users, userId, "admin"));
        } catch {
            return false;
        }
    };
    const users = await roster();
    const others = users.filter((user) => user.id !== ids.admin && isAdmin(users, user.id) &&
        statusOf(users, user.id) === "ACTIVE" && (targetAdmin === undefined || user.name === targetAdmin));
    if (others.length !== 1) {
        console.info("Make exactly one other test user an administrator, or name one with --target-admin. Candidates", others.length);
        throw new Error("second_admin_required");
    }
    const adminId = others[0].id;
    const surprises = [];

    async function refused(action, entity, input, holds, undo) {
        let tried;
        try {
            tried = await attempt("admin", action, entity, input);
        } finally {
            if (!tried || tried.ok || !holds(await roster(tried?.ok ? "admin" : "owner"))) {
                mark("admin-restore");
                await undo();
            }
            await eventually(roster, holds, "target_user_not_restored");
            last().observed = "target-user-unchanged";
        }
        if (tried.status !== 403) surprises.push(action + "/" + entity.targetRole + "/" + tried.status);
    }
    const grant = { userId: adminId, entityId: workspaceId, role: "WORKSPACE_ADMIN" };
    await refused("users.removeRole", { targetRole: "admin", assignedRole: "WORKSPACE_ADMIN" }, grant,
        (current) => isAdmin(current, adminId), () => writer.send(ctx, "owner", "users.giveRole", grant));
    const status = (targetRole, userId, restorer) => refused("workspaces.updateUserStatus", { targetRole }, { userId, status: "INACTIVE" },
        (current) => statusOf(current, userId) === "ACTIVE",
        () => writer.send(ctx, restorer, "workspaces.updateUserStatus", { userId, status: "ACTIVE" }));
    await status("admin", adminId, "owner");
    await status("owner", ids.owner, "admin");

    if (deactivate) {
        const found = users.filter((user) => user.name === "TEST DEAC USER" && user.id.endsWith("300e83"));
        const target = found[0];
        if (found.length !== 1 || !isId(target.id) || target.roles.length || Object.values(ids).includes(target.id) ||
            statusOf(users, target.id) !== "ACTIVE") throw new Error("unconfirmed_deactivation_target");
        const input = { userId: target.id };
        const active = (current) => statusOf(current, target.id) === "ACTIVE";
        try {
            const tried = await attempt("admin", "workspaces.updateUserStatus", { targetRole: "other" }, { ...input, status: "INACTIVE" });
            if (!tried.ok) surprises.push("workspaces.updateUserStatus/other/" + tried.status);
        } finally {
            if (!active(await roster())) {
                mark("admin-restore");
                await writer.send(ctx, "owner", "workspaces.updateUserStatus", { ...input, status: "ACTIVE" });
            }
            await eventually(roster, active, "target_user_not_restored");
            last().observed = "target-user-unchanged";
        }
    }
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    return { ...promote(), surprises };
}

const names = new Map([...operations().values()].map((op) => [op.operationId, op.name]));
const outcome = (row) => row.status === 403 ? "restricted" : row.status >= 200 && row.status < 300 ? "supported" : "unknown";
const relations = ["subject", "managed", "managedUser", "projectMember", "managerEntryVisibility", "managerBillableEdit"];
const entityKey = (entity, skip = []) => JSON.stringify(Object.keys(entity).filter((key) => !skip.includes(key)).sort().map((key) => [key, entity[key]]));

/**
 * Compare the actor with what the SDK would answer. For an administrator that
 * is the owner's own answer to the same question in this run, if there is one.
 * In a single-actor run the actor's rows carry the role "member".
 */
export function compareActor(run, actor, lookup = canPerform) {
    const rows = run.rows.filter((row) => row.case === "probe" && row.entity);
    const result = { compared: 0, uncompared: [], mismatches: [], actions: new Set() };
    const answers = (action, entity, skip) => {
        const found = new Set(rows.filter((row) => row.role === "owner" && names.get(row.operationId) === action &&
            entityKey(row.entity, skip) === entityKey(entity, skip)).map(outcome));
        return found.size === 1 ? [...found][0] : "unknown";
    };
    for (const row of rows.filter((item) => item.role === "member")) {
        const action = names.get(row.operationId);
        result.actions.add(action);
        if (actor === "admin" && adminExceptions.includes(action)) continue;
        let expected;
        if (actor === "admin") {
            expected = answers(action, row.entity, []);
            if (expected === "unknown") expected = answers(action, row.entity, relations);
        } else {
            const { plan, tokenType, region, entity } = row;
            expected = lookup(action, { ...roleContext(actor), plan, tokenType, region, settings: run.settings[row.settings], entity }).status;
        }
        const actual = outcome(row);
        const item = { action, entity: row.entity, expected, actual, status: row.status };
        if (expected === "unknown" || actual === "unknown") result.uncompared.push(item);
        else {
            result.compared++;
            if (expected !== actual) result.mismatches.push(item);
        }
    }
    return result;
}

/** The 139 measured actions, taken from the last complete four-role sweep. */
export function sweptActions() {
    const complete = new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-manager-edit-20261214023458281.json", import.meta.url);
    return new Set(JSON.parse(readFileSync(complete, "utf8")).rows.filter((row) => row.case === "probe").map((row) => names.get(row.operationId)));
}

export function createRosterView() {
    let actorId;
    const view = (users) => users.map((user) => user.id === actorId ? { ...user, roles: [] } : user);
    return {
        view,
        confirm(id) { actorId = id; },
        present: ({ op, data }) => op.name === "users.list" && actorId && Array.isArray(data) ? view(data) : undefined,
    };
}

export async function sweepActor(ctx, { actor, keys, verify, roster, setGuard, measure = measureProfile }) {
    const { clients, workspaceId, workspace, project } = ctx;
    const settings = project(workspace.workspaceSettings);
    const changed = differences(settings);
    console.info("Changed settings", changed.join(",") || "none");
    if (!isDeepStrictEqual(changed, keys) || settings.kioskEnabled !== false) throw new Error("unconfirmed_settings_delta");
    await checkListeners(ctx);
    return withProbeRoles(["owner", "member"], async () => {
        const { ids, users } = await identifyAll(ctx, clients.owner.workspace(workspaceId), {
            confirm: (all, userId, role) => verifyActorRole(all, userId, role === "member" ? actor : role),
        });
        roster.confirm(ids.member);
        const batch = { ...ctx, ids, users: roster.view(users), setGuard, probe: createProbe(ctx), kiosk: false,
            teamManagerCreation: true, managerEntryVisibility: "all", managerBillableEdit: true };
        await measure(batch);
        setGuard(undefined);
        await checkLeftovers(ctx, Object.values(ids));
        await closeSettings(ctx);
        const result = compareActor(ctx.observations(), actor);
        const missing = [...sweptActions()].filter((action) => !result.actions.has(action));
        for (const item of result.mismatches) console.info("Mismatch", JSON.stringify(item));
        for (const item of result.uncompared) console.info("Not compared", JSON.stringify(item));
        console.info("Single actor sweep", { actor, actions: result.actions.size, missing, compared: result.compared,
            uncompared: result.uncompared.length, mismatches: result.mismatches.length });
        if (verify && result.mismatches.length) throw new Error("prediction_mismatch");
        return { ...result, missing };
    });
}

async function probeManagedProject(ctx, writer, attempts, { ids, claim, projectId, name }) {
    const role = "team_manager", ref = { projectId };
    const state = { archived: false, visibility: "public", managed: true };
    const probe = (action, input, entity = state) => attempts.attempt(role, action, entity, input);
    const setup = (action, input) => {
        ctx.mark("managed-project-setup");
        return writer.send(ctx, "owner", action, input);
    };
    await probe("projects.get", ref);
    await probe("tasks.list", { ...ref, "page-size": 5 });
    await probe("tasks.create", { ...ref, name: name + "-task" });
    const target = await setup("tasks.create", { ...ref, name: name + "-target" });
    const taskId = claim({ workspaceId: ctx.workspaceId, ...target }, { projectId, status: "ACTIVE" });
    const task = { ...ref, taskId }, active = { ...state, taskStatus: "ACTIVE" };
    await probe("tasks.get", task, active);
    await probe("tasks.updateBillableRate", { ...task, amount: 110 }, active);
    await probe("tasks.updateCostRate", { ...task, amount: 100 }, active);
    await probe("tasks.update", { ...task, name: name + "-renamed", status: "ACTIVE" }, active);
    await setup("tasks.update", { ...task, name: name + "-target", status: "DONE" });
    await probe("tasks.delete", task, { ...state, taskStatus: "DONE" });
    for (const method of ["updateUserHourlyRate", "updateUserCostRate"]) {
        await probe("projects." + method, { ...ref, userId: ids.owner, amount: 125 }, { ...state, subject: "other" });
    }
    await probe("projects.updateEstimate", { ...ref, timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL", includeNonBillable: true },
        budgetEstimate: { active: false } });
    await probe("projects.update", { ...ref, name: name + "-edit", isPublic: true });
}

/**
 * The combined caller in the team manager's seat, with the owner as control.
 * The other two keys only log entries for the managed write targets.
 */
export async function probeCombinedManaged(ctx, writer, { keys, setGuard, managedWrites, skipUnmanaged = false }) {
    const { workspace, prefix, project } = ctx;
    const settings = project(workspace.workspaceSettings);
    console.info("Changed settings", differences(settings).join(",") || "none");
    if (!confirmedDelta(settings, keys)) throw new Error("unconfirmed_settings_delta");
    await checkListeners(ctx);
    const { ids, users } = await identifyRoles(ctx, writer, standardRoles, (all, userId, role) => {
        if (role !== "team_manager") return verifyActorRole(all, userId, role);
        try {
            return verifyActorRole(all, userId, combined);
        } catch {
            return verifyActorRole(all, userId, role);
        }
    });
    const userId = ids.team_manager;
    const claim = createClaims(ctx, users);
    const attempts = createAttempts(ctx, writer);
    const people = async () => (await readRoster(ctx)).map(userFacts).sort((a, b) => a.id < b.id ? -1 : 1);
    const original = await people();
    const name = prefix + "combined-managed";
    let managed;
    await withProject({ ctx, writer, claim }, name, async (projectId) => {
        const grant = { userId, role: "PROJECT_MANAGER", entityId: projectId };
        ctx.mark("combined-grant");
        let given = false;
        try {
            await writer.send(ctx, "owner", "users.giveRole", grant);
            given = true;
            await eventually(() => readRoster(ctx), (all) => {
                try {
                    return Boolean(verifyActorRole(all, userId, combined));
                } catch {
                    return false;
                }
            }, "combined_role_unconfirmed");
            await probeManagedProject(ctx, writer, attempts, { ids, claim, projectId, name });
            const run = managedWrites ?? (await import("./capability-managed.mjs")).probeManagedWrites;
            managed = await withProbeRoles(["owner", "team_manager"], async () => {
                try {
                    return await run({ ...ctx, ids, users, setGuard, probe: createProbe(ctx), kiosk: false, teamManagerCreation: true,
                        managerEntryVisibility: "all", managerBillableEdit: true }, { includeUnmanaged: !skipUnmanaged });
                } finally {
                    setGuard(undefined);
                }
            });
        } finally {
            ctx.mark("combined-revoke");
            try {
                await writer.send(ctx, "owner", "users.removeRole", grant);
            } catch (error) {
                if (given || ![400, 404].includes(error?.statusCode)) throw error;
            }
        }
    });
    await eventually(people, (now) => isDeepStrictEqual(now, original), "combined_roles_not_restored");
    ctx.last().observed = "all-roles-unchanged";
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    if (!managed.probes) {
        console.info("The combined user manages none of the three other test users. Let it manage the regular member in the UI, then run again.");
        throw new Error("combined_manages_no_test_user");
    }
    return { ...attempts.promote(), managed };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const options = adminCombinedArguments(process.argv.slice(2));
        if (options.mode === "combined-managed") {
            const writer = createWriter();
            let guard;
            await runElevation("capabilities", "sweep-combined-managed-" + options.label, async (ctx) => {
                console.info("Combined managed observations", await probeCombinedManaged(ctx, writer, { ...options, setGuard(fn) { guard = fn; } }));
            }, { beforeRequest: (wire) => guard ? guard(wire) : writer.beforeRequest(wire), actor: combined, seat: "team_manager",
                roles: ["owner", combined, "project_manager", "member"], allowNonTagWebhooks: true });
        } else if (options.mode === "admin-exceptions") {
            const writer = createWriter();
            await runElevation("capabilities", "sweep-admin-exceptions", async (ctx) => {
                const result = await probeAdminExceptions(ctx, writer, options);
                console.info("Administrator limits", result);
                if (result.surprises.length) process.exitCode = 1;
            }, { beforeRequest: writer.beforeRequest, roles: ["owner", "admin"], allowNonTagWebhooks: true });
        } else {
            const { actor, label, verify } = options;
            const roster = createRosterView();
            let guard;
            await runElevation(verify ? "capabilities-validation" : "capabilities",
                "sweep-" + (actor === "admin" ? "admin" : slug(actor)) + "-" + label, async (ctx) => {
                    const { missing } = await sweepActor(ctx, { ...options, roster, setGuard(fn) { guard = fn; } });
                    if (missing.length) process.exitCode = 1;
                }, {
                    beforeRequest(wire) {
                        if (wire.dataSent?.notifyUsers === true || wire.dataSent?.sendEmail === true) throw new Error("notification_forbidden");
                        guard?.(wire);
                    },
                    roles: ["owner", actor], actor, allowNonTagWebhooks: true, present: roster.present,
                });
        }
    } catch (error) {
        failRun(error);
    }
}
