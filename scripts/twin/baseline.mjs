import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { partition } from "../emulator-agreement-recordings.mjs";
import { baselineSources, measureDeliveries } from "./sources.mjs";
import { projection, checkRetained } from "./projection.mjs";
import { replay } from "./replay.mjs";

const counts = () => ({rows:0, http:0, matched:0, mismatched:0, "not-comparable":0,
    reasons:{}, status:{}, shape:{}, matchesByProvenance:{}, droppedKeys:0, codeDiffers:0, lastPageDiffers:0});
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
    group.codeDiffers += score.codeDiffers ?? 0;
    group.lastPageDiffers += score.lastPageDiffers ?? 0;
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
        const sealed = pool === "heldOut" || pool === "other";
        const rows = [];
        let dispatched = 0;
        if (run.rows.length !== record.calls) throw new Error("Unexpected recording row count");
        const add = (score, localStatus = null, rewritten = false) => {
            const index = dispatched++;
            const row = run.rows[index];
            const action = sources.actionFor(row);
            const family = action.split(".")[0];
            for (const group of [totals, pools[pool] ??= { ...counts(), sealed }, families[family] ??= counts()]) {
                count(group, row.status, score);
            }
            if (!sealed) rows.push([index, action, row.status, localStatus, score.status, score.shape,
                score.result, score.reason, score.provenance, score.dropped, score.codeDiffers ?? null, score.lastPageDiffers ?? null, rewritten]);
        };
        if (pool === "historical") {
            for (const row of run.rows) {
                const reason = row.status == null ? "no-http" : "no-request";
                add({ result:"not-comparable", reason, status:reason, shape:"unavailable", provenance:"none", dropped:0 });
            }
        } else {
            for (const row of run.rows) checkRetained(record.cassette,row,projection(record,row,run.settings));
            await replay(record, run, ({ score, reply, rewritten }) => add(score, reply.status, rewritten));
        }
        if (dispatched !== record.calls) throw new Error("Incomplete recording");
        if (!sealed) recordings.push({ file:record.cassette, sha256:record.sha256, pool, rows });
    }
    for (const group of [totals, ...Object.values(pools), ...Object.values(families)]) rowsAccounted(group);
    return {
        fidelityPass:false, fingerprint:sources.fingerprint,
        includingOwnContext:totals.matched + (totals.reasons["context-from-own-reply"] ?? 0),
        score:totals.http ? totals.matched / totals.http : null, totals, pools, families,
        supplemental:{
            scopes:{ result:"not-comparable", reason:"no-request", rows:sources.scopes },
            webhooks:{ result:"not-comparable", reason:"non-REST", checks:await measureDeliveries(sources.deliveries) },
            synthetic:sources.synthetic,
        },
        columns:["index","action","recordedStatus","localStatus","status","shape","result","reason","provenance","droppedKeys","codeDiffers","lastPageDiffers","requestRewrittenByProbe"],
        recordings,
    };
}

function summary({ fingerprint, includingOwnContext, score, totals, pools, families, supplemental }) {
    const table = groups => ["| Group | Rows | HTTP | Matched | Mismatched | Not comparable |",
        "| --- | ---: | ---: | ---: | ---: | ---: |",
        ...Object.entries(groups).sort(([a],[b]) => a.localeCompare(b, "en")).map(([name, data]) =>
            `| ${name} | ${data.rows} | ${data.http} | ${data.matched} | ${data.mismatched} | ${data["not-comparable"]} |`)];
    return [
        "# Replay baseline", "",
        `${totals.matched} of ${totals.http} recorded HTTP replies matched status and retained shape (${(100*score).toFixed(3)}%).`,
        `There are ${totals.rows - totals.http} rows without an HTTP outcome. They stay in the inventory.`,
        "This measures the baseline only. It cannot establish the twin fidelity gate.", "",
        `Counting the owner reads that supplied their own context gives ${includingOwnContext} matches.`,
        `Error code differs on ${totals.codeDiffers} rows. Last-Page differs on ${totals.lastPageDiffers}.`,
        includingOwnContext * 2 < totals.http
            ? "Below the 50% threshold, split the fidelity work by operation family."
            : "At least 50% matched, keep the fidelity work together.", "",
        "An unknown local answer counts as a mismatch. A matching status alone earns no credit.",
        "A recorded 204 must be empty. Other null bodies lack comparable shape.",
        "The comparison covers the recorder vocabulary only. Held-out and unclassified pools show counts only.", "",
        `Input SHA-256 is ${fingerprint}.`, "", "## Recording pools", "", ...table({...pools, total:totals}), "",
        "## Operation families", "", ...table(families), "",
        "## Results by reason", "", ...Object.entries(totals.reasons).sort(([a],[b]) => a.localeCompare(b,"en")).map(([k,v]) => `- ${k} — ${v}`), "",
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

export function checkPools({ totals, pools }) {
    const expected = { historical:[1211,27], heldOut:[61829,1], other:[2068,1], timing:[783,0],
        training:[115170,2], interrupted:[28064,3] };
    for (const [pool, [rows, missing]] of Object.entries(expected)) {
        if (pools[pool]?.rows !== rows || pools[pool].http !== rows - missing) {
            throw new Error("Baseline inventory changed in " + pool);
        }
    }
    if (totals.rows !== 209125 || totals.http !== 209091) throw new Error("Baseline inventory changed");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const report = await measure(baselineSources());
    checkPools(report);
    const markdown = summary(report);
    const out = fileURLToPath(new URL("../../output/", import.meta.url));
    mkdirSync(out, {recursive:true});
    write(out + "twin-baseline.json", JSON.stringify(report) + "\n");
    write(out + "twin-baseline.md", markdown);
    console.log(markdown.split("\n").slice(2,5).join("\n"));
}
