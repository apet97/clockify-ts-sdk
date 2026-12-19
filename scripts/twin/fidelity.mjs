// npm run twin:fidelity — replay every recorded exchange through the twin and
// print one fidelity score. Exit 0 when measured, 2 when it could not run.
import { mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkPools, measure } from "./baseline.mjs";
import { baselineSources } from "./sources.mjs";

const pct = (part, whole) => whole ? (100 * part / whole).toFixed(2) + "%" : "n/a";
const unavailableReasons = ["no-http", "request-withheld", "body-not-retained", "body-written-by-probe", "binary",
    "request-rewritten-by-probe", "context-from-own-reply"];

/** Aggregate counts only: held-out and unclassified pools never contribute a row. */
export function fidelity(report, top = 10) {
    const { totals, pools, families } = report;
    const reasons = totals.reasons;
    const compared = totals.matched + totals.mismatched;
    const abstained = reasons.unknown ?? 0;
    const unrepresentable = reasons["context-not-representable"] ?? 0;
    const dispatched = totals.http - pools.historical.http;
    const unavailable = Object.fromEntries(unavailableReasons.filter(key => reasons[key]).map(key => [key, reasons[key]]));
    const mismatches = Object.fromEntries(Object.entries(reasons)
        .filter(([key]) => key !== "same" && !unavailableReasons.includes(key)).sort(([, a], [, b]) => b - a));
    const familyRows = Object.entries(families).map(([name, f]) => ({
        family: name, mismatched: f.mismatched, matched: f.matched, compared: f.matched + f.mismatched,
        sameStatus: f.status.same ?? 0, http: f.http,
        reasons: Object.entries(f.reasons).filter(([key]) => key !== "same" && !unavailableReasons.includes(key))
            .sort(([, a], [, b]) => b - a).slice(0, 3),
    })).sort((a, b) => b.mismatched - a.mismatched);
    return {
        score: compared ? totals.matched / compared : null,
        exchanges: { recorded: totals.rows, http: totals.http, dispatched, compared, matched: totals.matched,
            mismatched: totals.mismatched, unavailable: totals["not-comparable"] },
        status: { same: totals.status.same ?? 0, of: dispatched, rate: dispatched ? (totals.status.same ?? 0) / dispatched : null },
        coverage: { compared, answered: dispatched - abstained - unrepresentable, abstained, unrepresentable },
        unavailable, mismatches,
        pools: Object.fromEntries(Object.entries(pools).map(([name, p]) => [name, {
            rows: p.rows, matched: p.matched, mismatched: p.mismatched, unavailable: p["not-comparable"], sameStatus: p.status.same ?? 0,
            sealed: p.sealed }])),
        topFamilies: familyRows.slice(0, top),
        fingerprint: report.fingerprint,
    };
}

export function render(f) {
    const { exchanges: x } = f;
    return [
        "# Twin fidelity", "",
        `Fidelity score: ${pct(x.matched, x.compared)} — ${x.matched} of ${x.compared} comparable recorded exchanges match status and recursive response shape.`,
        `Status alone matches on ${f.status.same} of ${f.status.of} replayed requests (${pct(f.status.same, f.status.of)}).`,
        `Coverage: ${x.compared} of ${x.http} recorded HTTP replies have comparable evidence (${pct(x.compared, x.http)}); ` +
            `the twin answered ${f.coverage.answered} of ${f.status.of} replayed requests (${pct(f.coverage.answered, f.status.of)}), abstained on ${f.coverage.abstained} ` +
            `and could not represent the recorded context of ${f.coverage.unrepresentable}.`,
        `Unavailable evidence (outside the score): ${x.unavailable} rows.`, "",
        "A local abstention (501 unknown) counts as a mismatch. Held-out and unclassified pools contribute counts only.", "",
        "## Unavailable evidence", "", ...Object.entries(f.unavailable).map(([k, v]) => `- ${k} — ${v}`), "",
        "## Mismatch reasons", "", ...Object.entries(f.mismatches).map(([k, v]) => `- ${k} — ${v}`), "",
        "## Pools", "", "| Pool | Rows | Matched | Mismatched | Unavailable | Same status |", "| --- | ---: | ---: | ---: | ---: | ---: |",
        ...Object.entries(f.pools).sort(([a], [b]) => a.localeCompare(b, "en")).map(([name, p]) =>
            `| ${name}${p.sealed ? " (sealed)" : ""} | ${p.rows} | ${p.matched} | ${p.mismatched} | ${p.unavailable} | ${p.sameStatus} |`), "",
        "## Top mismatch families", "", "| Family | Mismatched | Matched | Score | Same status | Top reasons |", "| --- | ---: | ---: | ---: | ---: | --- |",
        ...f.topFamilies.map(r => `| ${r.family} | ${r.mismatched} | ${r.matched} | ${pct(r.matched, r.compared)} | ${r.sameStatus} | ` +
            r.reasons.map(([k, v]) => k + " " + v).join(", ") + " |"), "",
        `Input SHA-256 is ${f.fingerprint}.`, "",
    ].join("\n");
}

function write(file, data) {
    const temporary = file + "." + process.pid;
    try {
        writeFileSync(temporary, data, { flag: "wx" });
        renameSync(temporary, file);
    } finally {
        rmSync(temporary, { force: true });
    }
}

function invoked() {
    try {
        return !!process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
    } catch {
        return false;
    }
}

if (invoked()) {
    try {
        const report = await measure(baselineSources());
        checkPools(report);
        const result = fidelity(report);
        const markdown = render(result);
        const out = fileURLToPath(new URL("../../output/", import.meta.url));
        mkdirSync(out, { recursive: true });
        write(out + "twin-fidelity.json", JSON.stringify(result, null, 2) + "\n");
        write(out + "twin-fidelity.md", markdown);
        console.log(markdown.split("\n").slice(2, 7).join("\n"));
        console.log("\nTop mismatch families:");
        for (const r of result.topFamilies) {
            console.log(`  ${r.family}: ${r.mismatched} mismatched (${r.reasons.map(([k, v]) => k + " " + v).join(", ")})`);
        }
        console.log("\nFull report: output/twin-fidelity.md");
    } catch (error) {
        console.error("twin:fidelity — could not run: " + error.message);
        process.exitCode = 2;
    }
}
