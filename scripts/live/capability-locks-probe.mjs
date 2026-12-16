import { pathToFileURL } from "node:url";

import {
    checkLeftovers, checkListeners, closeSettings, createAttempts, createClaims, eventually, identifyRoles,
    parseFlags, parseRoles, runProbe, slug,
} from "./capability-probe.mjs";
import { differences, referenceProfile } from "./capability-sweep.mjs";
import { failRun } from "./elevation.mjs";

const minute = 60_000, hour = 60 * minute;
const modes = ["fixed", "automatic", "timezone"];

export function locksArguments(args) {
    const [mode, ...rest] = args;
    const flags = parseFlags(rest, { values: ["roles", "timezone"] });
    if (!modes.includes(mode) || (mode === "timezone") !== (flags.timezone !== undefined)) throw new Error("invalid_probe_arguments");
    return { mode, roles: parseRoles(flags.roles), timezone: flags.timezone };
}

/** Check the lock the UI shows and choose one start on each side of it. */
export function lockWindow(settings, { mode, timezone }, now = Date.now()) {
    const { lockTimeEntries, automaticLock, lockTimeZone } = settings;
    const cutoff = typeof lockTimeEntries === "string" && /(?:Z|[+-]\d\d:\d\d)$/i.test(lockTimeEntries) ? Date.parse(lockTimeEntries) : NaN;
    if (!Number.isFinite(cutoff) || (mode === "automatic") !== (automaticLock !== null && automaticLock !== undefined)) {
        throw new Error("unexpected_lock_profile");
    }
    const changed = differences(settings);
    if (changed.some((key) => !["lockTimeEntries", "automaticLock", "lockTimeZone"].includes(key)) ||
        changed.includes("lockTimeZone") !== (mode === "timezone") || (timezone && lockTimeZone !== timezone)) {
        console.info("Changed settings", changed.join(",") || "none", "compared with", referenceProfile);
        throw new Error("unexpected_lock_profile");
    }
    const recent = Math.floor(now / 1000) * 1000 - 2 * minute;
    const after = Math.min(cutoff + 2 * hour, recent);
    if (after < cutoff + minute) throw new Error("lock_date_too_recent");
    return { cutoff, before: cutoff - 2 * hour, after };
}

export async function probeLocks(ctx, writer, options) {
    const { clients, workspaceId, workspace, prefix, mark, last, project: projected } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const window = lockWindow(projected(workspace.workspaceSettings), options);
    const { roles } = options;
    await checkListeners(ctx);
    const { ids, users } = await identifyRoles(ctx, writer, roles);
    const claim = createClaims(ctx, users);
    const { attempt, promote } = createAttempts(ctx, writer);
    const pending = new Set(), skipped = [];
    const setup = (name, input) => {
        mark("locks-setup");
        return writer.send(ctx, "owner", name, input);
    };
    function keep(entry, userId) {
        if (!entry?.description?.startsWith(prefix)) throw new Error("unconfirmed_fixture");
        const key = claim(entry, { userId });
        pending.add(key);
        return key;
    }
    async function clear() {
        let failed = false;
        for (const timeEntryId of pending) {
            try {
                mark("locks-cleanup");
                await eventually(async () => {
                    try {
                        return await owner.timeEntries.get({ timeEntryId });
                    } catch (error) {
                        if (error?.statusCode === 404 || last().code === 501) return undefined;
                        throw error;
                    }
                }, (entry) => entry?.id === timeEntryId && entry.description?.startsWith(prefix), "entry_not_visible");
                await writer.send(ctx, "owner", "timeEntries.delete", { timeEntryId });
                pending.delete(timeEntryId);
            } catch (error) {
                console.info("Entry cleanup failed", error?.statusCode ?? error?.message);
                failed = true;
            }
        }
        if (failed) throw new Error("entry_cleanup_failed");
    }

    const name = prefix + "locks";
    let projectId, tagId;
    try {
        projectId = claim(await setup("projects.create", { name, isPublic: true, billable: false }), { name, archived: false, public: true });
        await eventually(async () => {
            mark("locks-project-read");
            return owner.projects.get({ projectId }).catch((error) => {
                if (![400, 404].includes(error?.statusCode)) throw error;
            });
        }, (current) => current?.id === projectId, "project_not_visible");
        const task = await setup("tasks.create", { projectId, name });
        if (task?.projectId !== projectId || task.status !== "ACTIVE") throw new Error("unconfirmed_fixture");
        tagId = claim(await setup("tags.create", { name }), { name, archived: false });
        const links = { projectId, taskId: task.id, tagIds: [tagId], billable: false };
        const state = { subject: "self", approved: false, project: true, visibility: "public", archived: false,
            task: true, taskStatus: "ACTIVE", tag: true };
        const iso = (instant) => new Date(instant).toISOString();

        for (const role of roles) {
            const userId = ids[role];
            for (const locked of [true, false]) {
                const start = locked ? window.before : window.after;
                const entity = { ...state, locked };
                const label = name + "-" + slug(role) + (locked ? "-before-" : "-after-");
                const body = (kind) => ({ start: iso(start), end: iso(start + minute), ...links, description: label + kind });
                const seed = async (kind) => keep(role === "owner" ? await setup("timeEntries.create", body(kind)) :
                    await setup("timeEntries.createForUser", { ...body(kind), userId }), userId);
                try {
                    const manual = await attempt(role, "timeEntries.create", { ...entity, mode: "manual" }, body("create"));
                    if (manual.ok) keep(manual.data, userId);
                    const forSelf = await attempt(role, "timeEntries.createForUser", entity, { ...body("self"), userId });
                    if (forSelf.ok) keep(forSelf.data, userId);

                    const edited = await seed("update");
                    await attempt(role, "timeEntries.update", entity, { timeEntryId: edited, ...body("update-edit") });
                    const removed = await seed("delete");
                    if ((await attempt(role, "timeEntries.delete", entity, { timeEntryId: removed })).ok) pending.delete(removed);
                    const pair = [await seed("pair-1"), await seed("pair-2")];
                    if ((await attempt(role, "timeEntries.deleteMany", entity, { userId, "time-entry-ids": pair })).ok) {
                        for (const key of pair) pending.delete(key);
                    }
                    const { tagIds: _tags, ...bulk } = body("bulk-edit");
                    await attempt(role, "timeEntries.startTimer", { ...entity, tag: false },
                        { userId, body: [{ id: await seed("bulk"), ...bulk }] });
                    const copied = await attempt(role, "timeEntries.duplicate", entity, { userId, timeEntryId: await seed("duplicate") });
                    if (copied.ok) for (const entry of [copied.data].flat()) keep(entry, userId);
                    await attempt(role, "timeEntries.markInvoiced", { ...entity, invoiced: false },
                        { timeEntryIds: [await seed("invoiced")], invoiced: false });
                    await timer(role, userId, { ...body("timer"), end: undefined }, entity);
                } finally {
                    await clear();
                }
            }
        }
    } finally {
        if (pending.size) await clear();
        if (tagId) await setup("tags.delete", { tagId });
        if (projectId) {
            await setup("projects.update", { projectId, name, isPublic: true, archived: true });
            await setup("projects.delete", { projectId });
        }
    }

    async function running(role, userId) {
        mark("locks-timer-read");
        const entries = await clients[role].workspace(workspaceId).timeEntries.listForUser({ userId, "in-progress": true, "page-size": 2 });
        if (!Array.isArray(entries) || entries.length > 1) throw new Error("ambiguous_timer");
        return entries[0];
    }
    async function timer(role, userId, { end: _end, ...body }, entity) {
        if (await running(role, userId)) throw new Error("active_timer");
        const started = await attempt(role, "timeEntries.create", { ...entity, mode: "timer" }, body);
        let key;
        if (started.ok) key = keep(started.data, userId);
        else if (entity.locked) {
            mark("locks-timer-seed");
            const now = { ...body, start: new Date(Math.floor(Date.now() / 1000) * 1000 - 5000).toISOString() };
            key = keep(await writer.send(ctx, role, "timeEntries.create", now), userId);
            try {
                await setup("timeEntries.update", { timeEntryId: key, ...body });
            } catch (error) {
                if (![400, 403, 404].includes(error?.statusCode)) throw error;
            }
        } else throw new Error("unlocked_timer_refused");
        const current = await eventually(() => running(role, userId), (entry) => entry?.id === key, "timer_not_visible");
        if (Date.parse(current.timeInterval?.start) !== Date.parse(body.start)) {
            skipped.push("timeEntries.updateForUser/" + role + "/locked");
            console.info("Skipped stopping a timer behind the lock for", role, "because the owner could not move it there");
            return;
        }
        await attempt(role, "timeEntries.updateForUser", { ...entity, running: true },
            { userId, end: new Date(Date.parse(body.start) + minute).toISOString() });
    }
    await checkLeftovers(ctx, Object.values(ids));
    await closeSettings(ctx);
    return { ...promote(), skipped };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    try {
        const options = locksArguments(process.argv.slice(2));
        await runProbe("locks-" + options.mode, probeLocks, options);
    } catch (error) {
        failRun(error);
    }
}
