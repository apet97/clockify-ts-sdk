import { realpathSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { baselineSources, measureDeliveries } from "./sources.mjs";
import { projection, checkRetained, showsExtension } from "./projection.mjs";
import { recorderChange } from "../model/retained.mjs";
import { replayPools } from "../model/pools.mjs";
import { replay } from "./replay.mjs";

const counts = () => ({rows:0, http:0, ceiling:0, matched:0, mismatched:0, "not-comparable":0,
    afterUnknownOutcome:0, extraKeysOnly:{early:0,current:0}, reasons:{}, status:{}, shape:{}, matchesByProvenance:{}, droppedKeys:0, codeDiffers:0, lastPageDiffers:0});
const increment = (map, key) => { map[key] = (map[key] ?? 0) + 1; };
function count(group, observed, score, period) {
    if (score.reason === "extra-key" && !score.codeDiffers && !score.lastPageDiffers &&
        score.differences.every(([reason]) => reason === "extra-key")) group.extraKeysOnly[period]++;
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
    if (group.matched > group.ceiling) throw new Error("Matches exceed the independent evidence ceiling");
    if (group.rows !== group.matched + group.mismatched + group["not-comparable"] ||
        group.http > group.rows || group.matched + group.mismatched > group.http) {
        throw new Error("Unaccounted recording rows");
    }
}

export async function measure(sources) {
    const totals = counts(), pools = {}, families = {}, recordings = [], extensions = {};
    for (const record of sources.records.values()) {
        const run = sources.load(record);
        const {pool} = record;
        if (!replayPools.includes(pool)) {
            throw new Error("Missing or unsupported recording pool");
        }
        const sealed = pool === "heldOut" || pool === "other";
        const group = pools[pool] ??= { ...counts(), sealed, files:0, families:{},
            citation:sealed ? "no" : pool === "interrupted" ? "single-row" : pool === "historical" ? "status-code" : "yes" };
        group.files++;
        const rows = [], possible = [];
        const time = Date.parse(run.recordedAt);
        if (pool !== "historical" && (typeof run.recordedAt !== "string" || !Number.isFinite(time) ||
            new Date(time).toISOString() !== run.recordedAt.replace(/(:\d\d)Z$/,"$1.000Z"))) {
            throw new Error("Invalid recording date");
        }
        const period = time < recorderChange ? "early" : "current";
        let uncertain = false;
        let dispatched = 0;
        if (run.rows.length !== record.calls) throw new Error("Unexpected recording row count");
        const add = (score, localStatus = null, rewritten = false) => {
            const index = dispatched++;
            const row = run.rows[index];
            const action = sources.actionFor(row);
            const family = action.split(".")[0];
            for (const bucket of [totals, group, families[family] ??= counts(), group.families[family] ??= counts()]) {
                count(bucket, row.status, score, period);
                if (possible[index]) bucket.ceiling++;
                if (uncertain) bucket.afterUnknownOutcome++;
            }
            if (!sealed) rows.push([index, action, row.status, localStatus, score.status, score.shape,
                score.result, score.reason, score.provenance, score.dropped, score.codeDiffers ?? null, score.lastPageDiffers ?? null, rewritten, score.differences ?? [],
                uncertain ? ["after-unknown-outcome"] : []]);
            if (pool !== "historical" && row.status == null) uncertain = true;
        };
        if (pool === "historical") {
            for (const row of run.rows) {
                const reason = row.status == null ? "no-http" : "request-withheld";
                add({ result:"not-comparable", reason, status:reason, shape:"unavailable", provenance:"none", dropped:0 });
            }
        } else {
            const selected = new Map();
            for (const row of run.rows) {
                const mode = projection(record,row,run.settings);
                checkRetained(record.cassette,row,mode);
                for (const id of mode.extensions) selected.set(id,selected.get(id) || showsExtension(row.response));
                possible.push(row.status != null && !mode.uncited && !(row.operationId === "getWorkspaceInfo" && row.role === "owner") &&
                    (row.status === 204 || (row.response != null && !(mode.withhold && row.status >= 200 && row.status < 300))));
            }
            for (const [id,present] of selected) {
                const counts = extensions[id] ??= {selected:0, withoutKeys:0};
                counts.selected++;
                if (!present) counts.withoutKeys++;
            }
            // Only open pools seed the replay from their own earlier exchanges.
            await replay(record, run, ({ score, reply, rewritten }) => add(score, reply.status, rewritten),
                sealed ? undefined : sources.actionFor);
        }
        if (dispatched !== record.calls) throw new Error("Incomplete recording");
        if (!sealed) recordings.push({ file:record.cassette, sha256:record.sha256, pool, rows });
    }
    for (const group of [totals, ...Object.values(pools), ...Object.values(families)]) rowsAccounted(group);
    for (const pool of Object.values(pools)) for (const family of Object.values(pool.families)) rowsAccounted(family);
    return {
        fidelityPass:false, extensions, fingerprint:sources.fingerprint, projectionHashes:sources.projectionHashes,
        includingOwnContext:totals.matched + (totals.reasons["context-from-own-reply"] ?? 0),
        score:totals.http ? totals.matched / totals.http : null, totals, pools, families,
        supplemental:{
            scopes:{ result:"not-comparable", reason:"request-withheld", rows:sources.scopes },
            webhooks:{ result:"not-comparable", reason:"non-REST", checks:await measureDeliveries(sources.deliveries) },
            synthetic:sources.synthetic,
        },
        columns:["index","action","recordedStatus","localStatus","status","shape","result","reason","provenance","droppedKeys","codeDiffers","lastPageDiffers","requestRewrittenByProbe","differences","tags"],
        recordings,
    };
}

export function summary({ fingerprint, extensions, projectionHashes, includingOwnContext, score, totals, pools, families, supplemental }) {
    const sent = totals.http - pools.historical.http;
    const table = groups => ["| Group | Rows | HTTP | Matched | Mismatched | Not comparable | Ceiling | Same status | Code differences | Last-Page differences |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
        ...Object.entries(groups).sort(([a],[b]) => a.localeCompare(b, "en")).map(([name, data]) =>
            `| ${name} | ${data.rows} | ${data.http} | ${data.matched} | ${data.mismatched} | ${data["not-comparable"]} | ` +
            `${data.ceiling} | ${data.status.same ?? 0} | ${data.codeDiffers} | ${data.lastPageDiffers} |`)];
    return [
        "# Replay baseline", "",
        `${totals.matched} of ${totals.http} recorded HTTP replies matched status and retained shape (${(100*score).toFixed(3)}%).`,
        `There are ${totals.rows - totals.http} rows without an HTTP outcome. They stay in the inventory.`,
        String(totals.status.same ?? 0) + " statuses agree out of " + sent + " dispatched requests with a recorded status.",
        "At most " + totals.ceiling + " rows can earn credit from this evidence.",
        "This measures the baseline only. It cannot establish the twin fidelity gate.", "",
        `Counting the owner reads that supplied their own context gives ${includingOwnContext} matches.`,
        `Error code differs on ${totals.codeDiffers} rows. Last-Page differs on ${totals.lastPageDiffers}.`,
        String(totals.afterUnknownOutcome) + " dispatches follow a request with no recorded outcome.",
        ...Object.entries(extensions).map(([id,x]) => id + " selected " + x.selected + " files. " + x.withoutKeys + " lack extended keys."),
        "With matching status, code and Last-Page, extra keys were the only difference on " + totals.extraKeysOnly.early + " rows before " +
        new Date(recorderChange).toISOString() + " and " + totals.extraKeysOnly.current + " since then.",
        "The first measurement at 50ef239e was 45,157 of 209,091 (21.597%). Below 50%, split the work by family.", "",
        "An unknown local answer counts as a mismatch. A matching status alone earns no credit.",
        "A recorded 204 must be empty. Other null bodies lack comparable shape.",
        "The comparison covers the recorder vocabulary only. Held-out and unclassified pools show counts only.", "",
        `Input SHA-256 is ${fingerprint}.`, "", "## Recording pools", "", ...table({...pools, total:totals}), "",
        ...Object.entries(pools).sort(([a],[b])=>a.localeCompare(b,"en")).map(([k,v]) => "- " + k + " — " + v.files + " files, citation policy " + v.citation), "",
        "## Operation families", "", ...table(families), "",
        "## Results by reason", "", ...Object.entries(totals.reasons).sort(([a],[b]) => a.localeCompare(b,"en")).map(([k,v]) => `- ${k} — ${v}`), "",
        "## Projection files and SHA-256", "", ...Object.entries(projectionHashes).map(([name,id]) => "- " + name + " — " + id), "",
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
    const expected = { historical:[1211,27,1], heldOut:[61829,1,441], other:[2068,1,36], timing:[783,0,3],
        derive:[115170,2,384], interrupted:[28064,3,43] };
    if (Object.keys(pools).length !== Object.keys(expected).length) throw new Error("Baseline pool inventory changed");
    for (const [pool, [rows, missing, files]] of Object.entries(expected)) {
        if (pools[pool]?.rows !== rows || pools[pool].files !== files || pools[pool].http !== rows - missing) {
            throw new Error("Baseline inventory changed in " + pool);
        }
    }
    if (totals.rows !== 209125 || totals.http !== 209091) throw new Error("Baseline inventory changed");
}

function invoked() {
    try {
        return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return false; // An import may have arbitrary command-line arguments.
    }
}

if (invoked()) {
    try {
        const report = await measure(baselineSources());
        checkPools(report);
        const markdown = summary(report);
        const out = fileURLToPath(new URL("../../output/", import.meta.url));
        mkdirSync(out, {recursive:true});
        write(out + "twin-baseline.json", JSON.stringify(report) + "\n");
        write(out + "twin-baseline.md", markdown);
        console.log(markdown.split("\n").slice(2,7).join("\n"));
    } catch (error) {
        console.error(error.message);
        process.exitCode = 2;
    }
}
