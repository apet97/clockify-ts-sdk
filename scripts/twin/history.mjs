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

export async function verifyHistory() {
    const report=await measure(baselineSources());
    checkPools(report);
    checkHistory(report);
    console.log("Overall and sealed counts match " + history.runs.at(-1).commit);
}
