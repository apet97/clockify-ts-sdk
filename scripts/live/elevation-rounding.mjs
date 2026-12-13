// Change only the round rule in the UI. Pass its expected mode and interval, for example nearest-15.
// The workspace read establishes the enabled flag and any short RoundDto codes returned.
// Confirm their meaning separately in the UI. Never infer the setting from the reported totals.
import {
    majorToMinor, parseDuration, parseMajorUnits, projectId, reportedMinorUnits, roundMinorUnits,
    timeEntryId, userId, workspaceId,
} from "@apet97/clockify115-sdk/domain";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { detailedEntries, summaryGroups } from "@apet97/clockify115-sdk/reports";

import { failRun, runElevation } from "./elevation.mjs";

const period = { from: "2026-12-06", through: "2026-12-12", timeZone: "UTC" };
const rate = majorToMinor(parseMajorUnits("9.00"));
// Each second is exactly 1/4 minor unit. Straddle 22m30s and include the next half-step
// at 37m30s. The two half-cent amounts have opposite integer parity.
const samples = [
    ["2026-12-07", 1349],
    ["2026-12-08", 1350],
    ["2026-12-09", 1351],
    ["2026-12-10", 2250],
    ["2026-12-06", 60],
    ["2026-12-11", 900],
    ["2026-12-12", 1801],
];
const seconds = samples.reduce((sum, [, duration]) => sum + duration, 0);
const price = (duration) => reportedMinorUnits(rate * duration / 3600);
const total = price(seconds);
const roundedSeparately = samples.reduce((sum, [, duration]) => sum + roundMinorUnits(price(duration)), 0);
const number = (value) => Number.isFinite(value) ? value : null;

function reportDiagnostics(kind, result, ids) {
    const usd = result.amounts.byCurrency.find((row) => row.currency === "USD")?.amounts;
    const totals = {
        count: number(result.totals.entriesCount),
        seconds: number(result.totals.seconds),
        billable: number(result.totals.billableSeconds),
        total: number(usd?.TOTAL), earned: number(usd?.EARNED),
    };
    if (kind === "detailed") {
        const rows = detailedEntries(result.data);
        totals.samples = ids.map((id) => {
            const row = rows.find((entry) => (entry._id ?? entry.id ?? entry.get_id) === id);
            return [number(row?.timeInterval?.duration), number(row?.amount)];
        });
    } else if (kind === "weekly") {
        const days = result.data.groupOne?.[0]?.days ?? [];
        totals.samples = samples.map(([date]) => {
            const row = days.find((day) => day.date === date);
            return [number(row?.duration), number(row?.amount)];
        });
    } else {
        // Only numeric observations leave the report. The group order is not an API guarantee.
        totals.groups = summaryGroups(result.data).map((group) => {
            const earned = group.amounts?.find((amount) => amount.type === "EARNED");
            const value = earned?.amountByCurrency?.find((part) => part.currency === "USD")?.amount;
            return [number(group.duration), number(group.amount), number(value)];
        });
    }
    return totals;
}

async function probe({ clients, workspaceId: raw, workspace, prefix, mark, last }, expected) {
    const scope = workspaceId(raw);
    if (workspace.id !== scope) throw new Error("wrong_workspace");
    // RoundDto in the corrected spec has no enum. Accept only the displayed labels and decimal minutes.
    const profile = workspace.workspaceSettings?.round;
    const rule = new Map([
        ["Round to nearest", "nearest"], ["Round up to", "up"], ["Round down to", "down"],
        ["Round up", "up"], ["Round down", "down"],
    ]).get(profile?.round) ?? "unknown";
    const minutes = typeof profile?.minutes === "string" && /^\d{1,3}$/.test(profile.minutes) ? profile.minutes : "unknown";
    last().observed = "round-" + rule + "-minutes-" + minutes;
    console.info("Workspace", last().observed);
    if (rule + "-" + minutes !== expected) {
        throw new Error("unexpected_rounding_setting");
    }
    if (!workspace.currencies?.some((item) => item.isDefault && item.code === "USD")) {
        throw new Error("expected_usd_default");
    }
    const ws = clients.owner.workspace(scope);
    const name = prefix + "rounding";
    const ids = [];
    let id, author;
    try {
        mark("priced-project");
        const project = await ws.projects.create({
            name, isPublic: true, billable: true, hourlyRate: { amount: rate, since: "2026-01-01T00:00:00Z" },
        });
        if (project.workspaceId !== scope || project.name !== name) throw new Error("unexpected_rounding_project");
        id = projectId(project.id);
        if (project.hourlyRate?.currency !== "USD" || project.hourlyRate.amount !== rate) throw new Error("unexpected_rate");

        for (const [date, duration] of samples) {
            mark("seed-" + duration);
            const start = date + "T10:00:00Z";
            const description = prefix + "round-" + duration;
            const entry = await ws.timeEntries.create({
                start, end: new Date(Date.parse(start) + 1000 * duration).toISOString(),
                description, projectId: id, billable: true,
            });
            if (entry.workspaceId !== scope || entry.projectId !== id || entry.description !== description) {
                throw new Error("unexpected_rounding_entry");
            }
            ids.push(timeEntryId(entry.id));
            author ??= userId(entry.userId);
            if (entry.userId !== author || !entry.billable || parseDuration(entry.timeInterval.duration) !== duration) {
                throw new Error("changed_rounding_sample");
            }
        }
        console.info("Unrounded inputs", { seconds, total, roundedSeparately, samples: samples.map(([, s]) => [s, price(s)]) });
        const query = reportQuery(ws, period).where({ users: [author], projects: [id] }).amounts("EARNED").groupBy("DATE");
        for (const rounding of [false, true]) {
            const run = query.rounding(rounding);
            for (const kind of ["summary", "detailed", "weekly"]) {
                const label = (rounding ? "requested-" : "control-") + kind;
                mark(label);
                const result = await run[kind]();
                const values = reportDiagnostics(kind, result, ids);
                last().observed = "seconds-" + (values.seconds ?? "unknown") + "-usd-total-" + (values.total ?? "unknown")
                    + "-earned-" + (values.earned ?? "unknown");
                console.info(label, JSON.stringify(values));
                if (!rounding) {
                    const request = { ...result.request };
                    delete request.rounding;
                    mark("omitted-" + kind);
                    const omitted = await ws.reports[kind](request);
                    const matches = omitted.totals?.[0]?.totalTime === values.seconds;
                    last().observed = matches ? "same-duration-as-false" : "other-duration";
                    console.info("omitted-" + kind, number(omitted.totals?.[0]?.totalTime));
                }
            }
        }

        // The SDK reads the raw entries independently and, on a difference, reissues the summary
        // without rounding. Do not assert that a workspace or endpoint uses any specific rounding rule.
        mark("reconcile-requested-summary");
        const comparison = await query.rounding(true).reconcile("summary");
        const computed = comparison.computed;
        if (computed.entriesCount !== ids.length || computed.seconds !== seconds || computed.billableSeconds !== seconds ||
            computed.earned.length !== 1 || computed.earned[0].currency !== "USD" || computed.earned[0].amount !== total) {
            throw new Error("unexpected_independent_totals");
        }
        console.info("Reconciliation", comparison.time, comparison.money,
            comparison.differences.map(({ field, delta, explanation }) => [field, number(delta), explanation]), comparison.warnings);
    } finally {
        mark("cleanup");
        let failed = false;
        for (const key of ids) {
            try { await ws.timeEntries.delete({ timeEntryId: key }); }
            catch { failed = true; }
        }
        if (id) {
            await ws.projects.update({ projectId: id, name, archived: true });
            await ws.projects.delete({ projectId: id });
        }
        if (failed) throw new Error("rounding_entry_cleanup_failed");
    }
}

const mode = process.argv[2];
if (process.argv.length !== 3 || !/^(nearest|up|down)-[1-9]\d{0,2}$/.test(mode)) {
    throw new Error("Pass the expected mode and interval, for example nearest-15.");
}
await runElevation("reports", "rounding-" + mode, (context) => probe(context, mode)).catch(failRun);
