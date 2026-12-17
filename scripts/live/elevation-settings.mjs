import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { requiredFieldsNamed } from "@apet97/clockify115-sdk/timer";

import { failRun, roleNames, runElevation } from "./elevation.mjs";

const label = process.argv[2];
if (!["baseline", "required", "locked"].includes(label)) throw new Error("choose baseline, required or locked. Run once per workspace UI setting. The script verifies the reported state before the first write.");
await runElevation("capabilities", label, async ({ clients, workspace, workspaceId, prefix, mark, last }) => {
    const settings = workspace.workspaceSettings;
    const cutoff = settings.lockTimeEntries;
    console.log("Lock", cutoff, settings.lockTimeZone, "project required", settings.forceProjects);
    if (Boolean(cutoff) !== (label === "locked") || settings.forceProjects !== (label === "required") ||
        settings.forceTags || settings.forceDescription || settings.forceTasks || settings.automaticLock) {
        throw new Error("unexpected_settings");
    }
    const owner = clients.owner.workspace(workspaceId);
    const entries = [];
    let project;
    async function check(role, start, entity, projectId) {
        mark("settings-probe", { entity });
        const ws = clients[role].workspace(workspaceId);
        try {
            const result = await ws.timeEntries.create({
                projectId, start, end: new Date(Date.parse(start) + 60000).toISOString(), description: prefix + "log",
            });
            entries.push(result.id);
        } catch (error) {
            if (error?.statusCode !== 400 && error?.statusCode !== 403) throw error;
            const detail = clockifyErrorDetail(error);
            if (requiredFieldsNamed(detail).includes("project") && !projectId) last().observed = "required-field";
            if (projectId && /archived/i.test(detail)) last().observed = "archived";
            if (/locked/i.test(detail)) last().observed = "locked";
        }
    }
    try {
        mark("setup");
        project = await owner.projects.create({ name: prefix + "entry", isPublic: true });
        const past = "2026-01-15T10:00:00Z";
        const locked = label === "locked";
        if (locked && !(Date.parse(past) < Date.parse(cutoff))) throw new Error("lock_after_test_day_required");
        for (const role of roleNames) {
            const own = { subject: "self", locked, approved: false };
            await check(role, past, { ...own, project: false });
            await check(role, past, { ...own, project: true, archived: false }, project.id);
            if (locked) {
                const after = new Date(Date.parse(cutoff) + 2 * 86400000).toISOString();
                await check(role, after, { ...own, locked: false, project: false });
            }
        }
        if (label === "baseline") {
            mark("setup");
            const closed = await owner.projects.update({ projectId: project.id, name: project.name, isPublic: true, archived: true });
            if (closed?.id !== project.id || closed.workspaceId !== workspaceId || closed.public !== true ||
                closed.archived !== true) throw new Error("unverified_public_archive");
            project.archived = true;
            for (const role of roleNames) {
                await check(role, past, { subject: "self", locked: false, approved: false, project: true, archived: true }, project.id);
            }
        }
    } finally {
        mark("cleanup");
        for (const timeEntryId of entries) await owner.timeEntries.delete({ timeEntryId });
        if (project) {
            if (!project.archived) await owner.projects.update({ projectId: project.id, name: project.name, archived: true });
            await owner.projects.delete({ projectId: project.id });
        }
    }
}).catch(failRun);
