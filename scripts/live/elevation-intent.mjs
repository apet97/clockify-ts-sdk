import { IntentRefusedError, IntentResolutionError } from "@apet97/clockify115-sdk/intents";

import { failRun, runElevation } from "./elevation.mjs";

const locked = process.argv.includes("--locked");
const timeZone = "America/Los_Angeles";

await runElevation("intent", locked ? "lock" : "normal", async ({ clients, workspaceId, workspace, prefix, mark, calls, last }) => {
    if (locked) {
        if (!workspace.workspaceSettings.lockTimeEntries) throw new Error("lock_required");
        mark("load-member-lock");
        const ws = await clients.member.workspace(workspaceId).withSettings("member");
        const before = calls();
        try {
            await ws.work.log({ description: prefix + "lock", duration: "10m", date: "2026-01-15", timeZone });
            throw new Error("unexpected_write");
        } catch (error) {
            if (!(error instanceof IntentRefusedError) || !error.reason.includes("locked") || calls() !== before) throw error;
            last().observed = "locked-write-refused-locally";
            console.info("Locked entry refused locally with zero requests.");
        }
        return;
    }
    if (workspace.workspaceSettings.lockTimeEntries) throw new Error("unlock_required");
    const ws = clients.owner.workspace(workspaceId).withContext({
        role: "owner", settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType, timeZone,
    });
    const projects = new Map();
    const customers = new Map();
    const entries = new Set();
    let tagId;
    try {
        mark("intent-ensure");
        const project = await ws.projects.ensure(prefix + "work");
        if (!project.created) throw new Error("unexpected_name_collision");
        projects.set(project.resolved.id, project.resolved.name);
        const reused = await ws.projects.ensure(project.resolved.name);
        if (reused.sent || reused.resolved.id !== project.resolved.id) throw new Error("reuse_failed");
        const tag = await ws.tags.ensure(prefix + "tag");
        if (!tag.created) throw new Error("unexpected_tag_collision");
        tagId = tag.resolved.id;
        const task = await ws.tasks.create({ projectId: project.resolved.id, name: prefix + "task" });
        mark("intent-dst");
        const logged = await ws.work.log({
            date: "2026-03-08", time: "01:30", duration: "2h", project: project.resolved.name,
            task: task.name, tags: [tag.resolved.name], description: prefix + "dst", billable: false,
        });
        const entry = logged.returned;
        entries.add(entry.id);
        if (!entry.userId || !entry.id || entry.projectId !== project.resolved.id || entry.taskId !== task.id ||
            !entry.tagIds?.includes(tagId) || Date.parse(entry.timeInterval.start) !== Date.parse("2026-03-08T09:30:00Z") ||
            Date.parse(entry.timeInterval.end) !== Date.parse("2026-03-08T11:30:00Z")) throw new Error("dst_mismatch");
        mark("intent-timer");
        const caller = ws.withContext({ userId: entry.userId });
        const start = new Date(Math.floor(Date.now() / 1000) * 1000 - 65_000).toISOString();
        const started = await caller.work.start({ project: { id: project.resolved.id }, start, description: prefix + "timer" });
        entries.add(started.returned.id);
        const stopped = await caller.work.stop();
        if (!started.returned.id || stopped.resolved.timeEntryId !== started.returned.id ||
            !stopped.returned?.timeInterval?.end) throw new Error("timer_mismatch");
        mark("intent-duplicates");
        const name = prefix + "shared";
        for (const suffix of ["first", "second"]) {
            const client = await ws.clients.ensure(prefix + suffix);
            if (!client.created) throw new Error("unexpected_client_collision");
            customers.set(client.resolved.id, client.resolved.name);
            const other = await ws.projects.create({ name, clientId: client.resolved.id });
            projects.set(other.id, name);
        }
        try {
            const result = await ws.work.log({ project: name, duration: "10m", description: prefix + "ambiguous" });
            entries.add(result.returned.id);
            throw new Error("ambiguity_not_detected");
        } catch (error) {
            if (!(error instanceof IntentResolutionError) || error.kind !== "ambiguous" ||
                error.candidates.length !== 2 || !error.candidates.every((item) => customers.has(item.clientId))) throw error;
            last().observed = "ambiguous-project-two-clients";
        }
        console.info("Confirmed project reuse, DST log, timer start and stop, and ambiguity across two clients.");
    } finally {
        mark("cleanup");
        for (const timeEntryId of entries) if (timeEntryId) await ws.timeEntries.delete({ timeEntryId });
        if (tagId) await ws.tags.delete({ tagId });
        for (const [projectId, name] of projects) {
            await ws.projects.update({ projectId, name, archived: true });
            await ws.projects.delete({ projectId });
        }
        for (const [clientId, name] of customers) {
            await ws.clients.update({ clientId, name, archived: true });
            await ws.clients.delete({ clientId });
        }
    }
}).catch(failRun);
