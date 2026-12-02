#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import {
    OFFICIAL_OPENAPI_URL,
    buildOfficialDriftReport,
    renderReportLines,
    indexOperations,
    parseSpec,
} from "./official-openapi-report.mjs";

const args = new Set(process.argv.slice(2));
const wantReport = args.has("--report");
const wantFetch = args.has("--fetch");

function printReport() {
    const report = buildOfficialDriftReport();
    const lines = renderReportLines(report.diff);
    const s = report.diff.summary;
    console.log(
        `# official-openapi drift (official=${s.officialOps} custom=${s.correctedOps} new-official=${s.newOfficial} custom-only=${s.customBetter} conflicts=${s.conflicts})`,
    );
    for (const line of lines) console.log(line);
}

export async function fetchLiveAndCompare({ fetchImpl } = {}) {
    const fetcher = fetchImpl ?? globalThis.fetch;
    let text;
    try {
        const res = await fetcher(OFFICIAL_OPENAPI_URL, { headers: { accept: "application/json" } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        text = await res.text();
    } catch (error) {
        console.error(`--fetch failed: could not retrieve ${OFFICIAL_OPENAPI_URL} (${error.message}).`);
        console.error("This is a hard failure for this explicit networked target, not a skip.");
        throw error instanceof Error ? error : new Error(String(error));
    }
    const liveDoc = parseSpec(text, ".json");
    const { corrected } = buildOfficialDriftReport();
    const live = indexOperations(liveDoc);
    const correctedKeys = new Set(corrected.keys());
    const newOfficial = [...live.values()].filter((op) => !correctedKeys.has(op.key)).sort((a, b) => a.key.localeCompare(b.key));
    console.log(`# FETCHED_DELTA live official=${live.size} vs custom=${corrected.size}`);
    if (newOfficial.length === 0) {
        console.log("No live official endpoints are missing from the custom spec.");
        return;
    }
    for (const op of newOfficial) {
        console.log(`NEW_OFFICIAL_ENDPOINT: ${op.method} ${op.rawPath.replace(/^\/v1(?=\/)/, "")}  (operationId=${op.operationId ?? "n/a"})`);
    }
    console.log(
        `\n${newOfficial.length} live official operation(s) are not yet imported into the custom spec.`,
        "Spec-shape changes are made in spec/corrected.",
    );
}

async function main() {
    if (wantFetch) {
        try {
            await fetchLiveAndCompare({});
        } catch {
            process.exitCode = 1;
        }
        return;
    }
    if (wantReport) {
        printReport();
        return;
    }
    console.error("usage: official-openapi-drift.mjs [--report|--fetch]");
    process.exit(2);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main();
}
