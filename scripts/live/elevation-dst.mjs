// Compare the two distinct instants at the repeated Los Angeles 01:30. The
// caller's stored timezone may differ. Never change any user's preferences.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { parseDuration } from "@apet97/clockify115-sdk/domain";

import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const zone = "America/Los_Angeles";
const samples = [
    ["spring", { date: "2026-03-08", time: "01:30", duration: "2h" }, "2026-03-08T09:30:00.000Z", "2026-03-08T11:30:00.000Z"],
    ["first", { start: "2026-11-01T01:30:00-07:00", duration: "1h" }, "2026-11-01T08:30:00.000Z", "2026-11-01T09:30:00.000Z"],
    ["second", { start: "2026-11-01T01:30:00-08:00", duration: "1h" }, "2026-11-01T09:30:00.000Z", "2026-11-01T10:30:00.000Z"],
];
const actors = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

export function createDstProbe() {
    let expected;
    function beforeRequest({ role, op, url, dataSent }) {
        if (op.method === "GET" && role === "owner" && !expected &&
            ["workspaces.get", "users.list", "webhooks.list", "timeEntries.get", "timeEntries.listForUser"].includes(op.name)) return;
        const current = expected;
        expected = undefined;
        if (!current || role !== current.role || op.name !== current.action || url.search ||
            !isDeepStrictEqual(current.data, dataSent) ||
            (current.key && !url.pathname.endsWith("/time-entries/" + current.key))) throw new Error("unexpected_dst_request");
    }
    async function execute(ctx) {
        const { clients, workspace, workspaceId, prefix, mark, calls, last } = ctx;
        const settings = workspace.workspaceSettings;
        if (!id(workspaceId) || workspaceId !== workspace.id || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
            settings.lockTimeEntries !== null || settings.automaticLock !== null ||
            [settings.forceDescription, settings.forceTags, settings.forceProjects, settings.forceTasks].some((flag) => flag !== false)) {
            throw new Error("unexpected_dst_profile");
        }
        const owner = clients.owner.workspace(workspaceId);
        mark("dst-listeners");
        const hooks = await owner.webhooks.list();
        if (hooks?.workspaceWebhookCount !== 0 || hooks.webhooks?.length !== 0) throw new Error("unexpected_dst_listener");
        mark("dst-roster");
        const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
        if (last().lastPage === false || !Array.isArray(users) || users.length >= 200) throw new Error("incomplete_dst_roster");
        const known = new Set([workspaceId, ...users.map((user) => user.id)]);
        if (known.size !== 1 + users.length || ![...known].every(id)) throw new Error("invalid_dst_roster");
        const verified = new Set();
        let refused = 0;
        let confirmed = 0;
        for (const role of roleNames) {
            const ws = clients[role].workspace(workspaceId).withContext({
                role, settings, timeZone: zone, plan: workspace.featureSubscriptionType,
            });
            // No lookup, request or write is permitted on either local time.
            const before = calls();
            for (const [date, time, reason] of [
                ["2026-03-08", "02:30", /does not exist/], ["2026-11-01", "01:30", /Ambiguous local time/],
            ]) {
                try {
                    await ws.work.log({ date, time, duration: "1h", description: prefix + "invalid-dst" });
                    throw new Error("unexpected_dst_resolution");
                } catch (error) {
                    if (!(error instanceof RangeError) || !reason.test(error.message) || calls() !== before) throw error;
                    refused++;
                }
            }
            let actor;
            for (const [sample, input, start, end] of samples) {
                const description = prefix + "dst-" + role.replace("_", "-") + "-" + sample;
                const data = { description, start, end };
                mark("dst-" + sample);
                expected = { role, action: "timeEntries.create", data };
                const { returned, sent, resolved } = await ws.work.log({ ...input, description });
                if (expected || !id(returned?.id) || known.has(returned.id) || returned.workspaceId !== workspaceId ||
                    returned.description !== description || !id(returned.userId)) throw new Error("unverified_dst_entry");
                const { id: timeEntryId, userId } = returned;
                known.add(timeEntryId);
                try {
                    const roles = users.find((user) => user.id === userId)?.roles;
                    if (!Array.isArray(roles) || (role === "member" ? roles.length : !roles.some((r) => r.role === actors[role])) ||
                        (actor && actor !== userId) || verified.has(userId)) throw new Error("incorrect_dst_actor");
                    actor = userId;
                    if (last().status !== 201 || sent.action !== "timeEntries.create" || !isDeepStrictEqual(sent.input, data) ||
                        (input.date && resolved.timeZone !== zone)) throw new Error("invalid_dst_receipt");
                    mark("dst-readback");
                    const saved = await owner.timeEntries.get({ timeEntryId });
                    for (const entry of [returned, saved]) {
                        const interval = entry.timeInterval;
                        if (entry.id !== timeEntryId || entry.userId !== userId || entry.workspaceId !== workspaceId ||
                            entry.description !== description || entry.isLocked || entry.approvalRequestId || entry.projectId || entry.taskId ||
                            Date.parse(interval?.start) !== Date.parse(start) || Date.parse(interval?.end) !== Date.parse(end) ||
                            parseDuration(interval.duration) !== (Date.parse(end) - Date.parse(start)) / 1000) {
                            throw new Error("changed_dst_interval");
                        }
                    }
                    last().observed = "interval-confirmed";
                    confirmed++;
                } finally {
                    mark("dst-cleanup");
                    expected = { role: "owner", action: "timeEntries.delete", key: timeEntryId };
                    await owner.timeEntries.delete({ timeEntryId });
                    const remaining = await owner.timeEntries.listForUser({ userId, description, "page-size": 2 });
                    if (expected || !Array.isArray(remaining) || remaining.length || last().lastPage === false) {
                        throw new Error("dst_cleanup_failed");
                    }
                }
            }
            verified.add(actor);
        }
        mark("dst-restored");
        confirmSettings(ctx, await clients.owner.workspaces.get({ workspaceId }));
        last().observed = "local-refusals-" + refused + "-zero-calls-intervals-" + confirmed;
        return { refused, confirmed, roles: verified.size };
    }
    return { beforeRequest, execute };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const probe = createDstProbe();
    await runElevation("intent", "dst", async (ctx) => {
        console.info("DST boundary checks", await probe.execute(ctx));
    }, { beforeRequest: probe.beforeRequest }).catch(failRun);
}
