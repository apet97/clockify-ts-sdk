import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { partition } from "../emulator-agreement-recordings.mjs";
import { baselineSources, measureDeliveries } from "./sources.mjs";
import { replay } from "./replay.mjs";

const counts = () => ({rows:0, http:0, matched:0, mismatched:0, "not-comparable":0,
    reasons:{}, status:{}, shape:{}, matchesByProvenance:{}, droppedKeys:0});
const increment = (map, key) => { map[key] = (map[key] ?? 0) + 1; };
function count(group, observed, score) {
    group.rows++;
    if (observed != null) group.http++;
    group[score.result]++;
    increment(group.reasons, score.reason);
    increment(group.status, score.status);
    increment(group.shape, score.shape);
    if (score.result === "matched") increment(group.matchesByProvenance, score.provenance);
    group.droppedKeys += score.dropped;
}

export function rowsAccounted(group) {
    if (group.rows !== group.matched + group.mismatched + group["not-comparable"] ||
        group.http > group.rows || group.matched + group.mismatched > group.http) {
        throw new Error("Unaccounted recording rows");
    }
}

export async function measure(sources) {
    const totals = counts(), pools = {}, families = {}, recordings = [];
    for (const record of sources.records.values()) {
        const run = sources.load(record);
        const pool = partition(record);
        const rows = [];
        if (run.rows.length !== record.calls) throw new Error("Unexpected recording row count");
        const add = (score, localStatus = null) => {
            const index = rows.length;
            const row = run.rows[index];
            const action = sources.actionFor(row);
            const family = action.split(".")[0];
            for (const group of [totals, pools[pool] ??= counts(), families[family] ??= counts()]) {
                count(group, row.status, score);
            }
            rows.push([index, action, row.status, localStatus, score.status, score.shape,
                score.result, score.reason, score.provenance, score.dropped]);
        };
        if (pool === "historical") {
            for (const row of run.rows) {
                const reason = row.status == null ? "no-http" : "no-request";
                add({ result:"not-comparable", reason, status:reason, shape:"unavailable", provenance:"none", dropped:0 });
            }
        } else {
            await replay(record, run, ({ score, reply }) => add(score, reply.status));
        }
        if (rows.length !== record.calls) throw new Error("Incomplete recording");
        recordings.push({ file:record.cassette, sha256:record.sha256, pool, rows });
    }
    for (const group of [totals, ...Object.values(pools), ...Object.values(families)]) rowsAccounted(group);
    return {
        fidelityPass:false, fingerprint:sources.fingerprint,
        score:totals.http ? totals.matched / totals.http : null, totals, pools, families,
        supplemental:{
            scopes:{ result:"not-comparable", reason:"no-request", rows:sources.scopes },
            webhooks:{ result:"not-comparable", reason:"non-REST", checks:await measureDeliveries(sources.deliveries) },
            synthetic:sources.synthetic,
        },
        columns:["index","action","recordedStatus","localStatus","status","shape","result","reason","provenance","droppedKeys"],
        recordings,
    };
}

function summary({ fingerprint, score, totals, pools, families, supplemental }) {
    const table = groups => ["| Group | Rows | HTTP | Matched | Mismatched | Not comparable |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        ...Object.entries(groups).sort(([a],[b]) => a.localeCompare(b, "en")).map(([name, data]) =>
            `| ${name} | ${data.rows} | ${data.http} | ${data.matched} | ${data.mismatched} | ${data["not-comparable"]} |`)];
    return [
        "# Replay baseline", "",
        `${totals.matched} of ${totals.http} recorded HTTP replies matched status and retained shape (${(100*score).toFixed(3)}%).`,
        `There are ${totals.rows - totals.http} rows without an HTTP outcome. They stay in the inventory.`,
        "This measures the baseline only. It cannot establish the twin fidelity gate.", "",
        "An unknown local answer counts as a mismatch. A matching status alone earns no credit.",
        "A recorded 204 must be empty. Other null bodies lack comparable shape.",
        "The comparison covers the recorder vocabulary only. The JSON file lists the reason for each row.", "",
        `Input SHA-256 is ${fingerprint}.`, "", "## Recording pools", "", ...table({...pools, total:totals}), "",
        "## Operation families", "", ...table(families), "",
        "## Results by reason", "", ...Object.entries(totals.reasons).map(([k,v]) => `- ${k} — ${v}`), "",
        "## Separate evidence", "",
        `The ${supplemental.scopes.rows.length} developer scope replies have no complete requests.`,
        `The ${supplemental.synthetic.length} synthetic controls are outside the score.`,
        "Recorded webhook delivery checks are separate from REST.", "",
        ...supplemental.webhooks.checks.map(event => `- ${event.file} — ${event.matched ? "matched" : "mismatched"}`), "",
    ].join("\n");
}

function write(file, data) {
    const temporary = file + "." + process.pid;
    try {
        writeFileSync(temporary, data, { flag:"wx" });
        renameSync(temporary, file);
    } finally {
        rmSync(temporary, {force:true});
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const report = await measure(baselineSources());
    if (report.totals.rows !== 209125 || report.totals.http !== 209091) throw new Error("Baseline inventory changed");
    const markdown = summary(report);
    mkdirSync("output", {recursive:true});
    write("output/twin-baseline.json", JSON.stringify(report) + "\n");
    write("output/twin-baseline.md", markdown);
    console.log(markdown.split("\n").slice(2,5).join("\n"));
}
