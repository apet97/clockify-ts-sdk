import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const MAX_GROWTH = 0.05;
const root = new URL("..", import.meta.url);
const contract = JSON.parse(readFileSync(new URL("scripts/contracts/entry-sizes.json", root), "utf8"));

if (process.versions.zlib !== contract.zlib) {
    console.error(`entry sizes: the baselines are zlib ${contract.zlib} output, and this Node uses zlib ${process.versions.zlib}, whose gzip sizes differ`);
    process.exit(2);
}

function importTarget(entry) {
    if (typeof entry === "string") return entry;
    const branch = entry.import ?? entry.default;
    return typeof branch === "string" ? branch : branch.default;
}

async function bundledGzipBytes(file) {
    const result = await build({
        entryPoints: [file], bundle: true, minify: true, format: "esm", platform: "node",
        packages: "external", write: false, logLevel: "silent",
    });
    return gzipSync(result.outputFiles[0].contents).length;
}

const failures = [];
console.log("| Package | Entry | Baseline | Bundled gzip | Change | Limit |\n| --- | --- | --- | --- | --- | --- |");
for (const [name, { baselines, exceptions = {} }] of Object.entries(contract.packages)) {
    const dir = new URL(name + "/", root);
    const entries = Object.entries(JSON.parse(readFileSync(new URL("package.json", dir), "utf8")).exports)
        .map(([entry, value]) => [entry, importTarget(value)])
        .filter(([, target]) => /\.m?js$/.test(target));
    for (const entry of Object.keys(baselines)) {
        if (!entries.some(([exported]) => exported === entry)) failures.push(`${name} ${entry}: no such export; remove its baseline`);
    }
    for (const [entry, target] of entries) {
        const bytes = await bundledGzipBytes(new URL(target, dir).pathname);
        const baseline = baselines[entry];
        if (baseline === undefined) {
            failures.push(`${name} ${entry}: ${bytes} bytes and no baseline; record one`);
            continue;
        }
        const limit = Math.floor(baseline * (1 + MAX_GROWTH)) + (exceptions[entry]?.acceptedBytes ?? 0);
        const change = ((bytes - baseline) / baseline * 100).toFixed(2);
        console.log(`| ${name} | \`${entry}\` | ${baseline} | ${bytes} | ${change} % | ${limit}${exceptions[entry] ? " (exception)" : ""} |`);
        if (bytes > limit) failures.push(`${name} ${entry}: ${bytes} bytes is over its limit of ${limit}`);
    }
}
if (failures.length > 0) {
    console.error(`\nentry sizes:\n  ${failures.join("\n  ")}`);
    process.exit(1);
}
console.log(`\nEvery public entry is within ${MAX_GROWTH * 100} % of its baseline, plus the accepted bytes of its exception.`);
