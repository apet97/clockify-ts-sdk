import {
    durationSeconds, majorToMinor, minorToMajor, parseDuration, parseId, parseMajorUnits, parseMinorUnits,
    projectId, roundDuration, roundMinorUnits, timeEntryId, userId, workspaceId,
} from "@apet97/clockify115-sdk/domain";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { failRun, runElevation } from "./elevation.mjs";

await runElevation("domain", "verify", async ({ clients, workspaceId: rawId, workspace, prefix, mark, last }) => {
    const scope = workspaceId(rawId);
    if (scope !== parseId("workspace", workspace.id)) throw new Error("wrong_workspace");
    const ws = clients.owner.workspace(scope).withContext({
        role: "owner", settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType, timeZone: "UTC",
    });
    const rate = majorToMinor(parseMajorUnits("12.34"));
    const duration = roundDuration(parseDuration("1h 7m 30s"), durationSeconds(900));
    if (rate !== 1234 || duration !== 4500) throw new Error("bad_local_units");
    let project, entry;
    try {
        mark("priced-project");
        project = await ws.projects.create({
            name: prefix + "priced", isPublic: true, billable: true, hourlyRate: { amount: rate, since: "2026-01-01T00:00:00Z" },
        });
        const id = projectId(project.id);
        if (parseMinorUnits(project.hourlyRate?.amount) !== rate) throw new Error("rate_mismatch");
        mark("rounded-duration");
        const receipt = await ws.work.log({
            date: "2026-12-07", time: "10:00", duration, description: prefix + "round", project: { id }, billable: true,
        });
        entry = receipt.returned;
        const author = userId(entry.userId);
        if (timeEntryId(entry.id) !== entry.id || projectId(entry.projectId) !== id || parseDuration(entry.timeInterval.duration) !== duration) {
            throw new Error("bad_time_entry");
        }
        mark("reconcile");
        const result = await reportQuery(ws, { from: "2026-12-07", through: "2026-12-07", timeZone: "UTC" })
            .where({ users: [author], projects: [id] }).amounts("EARNED").reconcile();
        const amounts = result.amounts.byCurrency.find((row) => row.currency === "USD")?.amounts;
        if (result.time !== "matched" || result.money !== "different" || result.computed.seconds !== duration
            || amounts?.TOTAL !== 1542.5 || amounts.EARNED !== 1543
            || result.differences[0]?.explanation !== "matches-rounded-minor-units"
            || minorToMajor(roundMinorUnits(amounts.TOTAL)) !== 15.43) throw new Error("bad_report_units");
        last().observed = "usd-1234-hourly-4500-seconds-1542-point-5-minor";
        console.info("4500 seconds at USD 1234 minor/hour. Report 1542.5 minor, explicit rounding USD 15.43.");
    } finally {
        mark("cleanup");
        try {
            if (entry?.id) await ws.timeEntries.delete({ timeEntryId: entry.id });
        } finally {
            if (project?.id) {
                await ws.projects.update({ projectId: project.id, name: project.name, archived: true });
                await ws.projects.delete({ projectId: project.id });
            }
        }
    }
}).catch(failRun);
