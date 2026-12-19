import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import history from "../../docs/twin-baseline-history.json" with {type:"json"};
import { checkPools, measure } from "./baseline.mjs";
import { baselineSources } from "./sources.mjs";

export function checkHistory(report, expected=history.runs.at(-1)) {
    if (expected.input !== report.fingerprint) throw new Error("The recording fingerprint changed");
    for (const [pool, group] of Object.entries({total:report.totals,heldOut:report.pools.heldOut,other:report.pools.other})) {
        const actual = history.columns.map(key=>group[key]);
        if (!isDeepStrictEqual(actual, expected[pool])) throw new Error("Baseline changed for " + pool);
    }
}

export function checkReportDigest(report, expected=history.runs.at(-1)) {
    const actual = createHash("sha256").update(JSON.stringify(report)+"\n").digest("hex");
    if (expected.twinBaselineJsonSha256 !== actual) throw new Error("Unexpected baseline report digest "+actual);
    return actual;
}

export async function verifyHistory() {
    checkMigrations();
    const report=await measure(baselineSources());
    checkPools(report);
    checkHistory(report);
    console.log("Report SHA-256", checkReportDigest(report));
    console.log("Full report digest, overall and sealed counts match " + history.runs.at(-1).commit);
}

// Apply across a registry migration only. A later implementation change
// may improve the score and must have its own, separate history entry.
export function checkMigration(previous, next) {
    for(const entry of [previous,next]) {
        for(const [field,n] of [["commit",40],["input",64],["twinBaselineJsonSha256",64]]) {
            if (typeof entry[field]!=="string" || !new RegExp("^[a-f0-9]{"+n+"}$").test(entry[field])) {
                throw new Error("Invalid baseline "+field);
            }
        }
        if(!Number.isSafeInteger(entry.repeats) || entry.repeats<2) throw new Error("Need two identical baseline runs");
    }
    // The complete report contains its input fingerprint. Changing that
    // fingerprint must change the report digest even when all counts match.
    for (const field of ["commit","input","twinBaselineJsonSha256"]) {
        if (previous[field]===next[field]) throw new Error("Expected distinct migration "+field);
    }
    for(const pool of ["total","heldOut","other"]) {
        if (!Array.isArray(next[pool]) || next[pool].length!==history.columns.length ||
            !next[pool].every(n=>Number.isSafeInteger(n)&&n>=0) || !isDeepStrictEqual(next[pool],previous[pool])) {
            throw new Error("Baseline migration changed counts for "+pool);
        }
    }
}

// New recordings change the input and add rows. The entry names its predecessor and
// states how many rows it adds; no earlier row may disappear.
export function checkEvidenceAddition(previous, next) {
    if (previous.input === next.input) throw new Error("Expected a new input for added evidence");
    if (!Number.isSafeInteger(next.addedRows) || next.addedRows <= 0) throw new Error("Invalid added row count");
    if (next.total[0] !== previous.total[0] + next.addedRows) throw new Error("Added evidence must only add rows");
    for (const pool of ["heldOut","other"]) if (next[pool][0] < previous[pool][0]) throw new Error("Added evidence removed rows from "+pool);
}

export function checkMigrations(runs=history.runs) {
    for (const [index,entry] of runs.entries()) {
        if (entry.evidenceAddedFrom !== undefined) {
            if (!index || entry.evidenceAddedFrom !== runs[index-1].commit) throw new Error("Invalid evidence predecessor");
            checkEvidenceAddition(runs[index-1], entry);
            continue;
        }
        if (entry.migrationFrom !== undefined || (index && entry.input!==runs[index-1].input)) {
            if (!index || entry.migrationFrom!==runs[index-1].commit) throw new Error("Invalid migration predecessor");
            checkMigration(runs[index-1],entry);
        }
    }
}
