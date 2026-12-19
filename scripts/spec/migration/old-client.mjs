// Reproduce the generated and synchronized client at the migration base.
// The repository never tracked wrapper/src, so the frozen manifest in
// spec/migration/old-client.json is the only record of the old client.
// Usage: node scripts/spec/migration/old-client.mjs [--check]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT } from "../../official-openapi-report.mjs";
import { CouldNotRun, exportTree, manifest, manifestText } from "./history.mjs";
import { isDirectInvocation, sha256Hex } from "../../live/live-evidence-attestation.mjs";
import frozen from "../../../spec/migration/fixtures.json" with { type: "json" };

const pin=frozen.oldClient;

// The base lockfile differs from today's only where the generator does not
// load a package. Reuse the installed packages offline after checking that
// every package the generator and sync load is pinned identically.
function packagesMatch(dir) {
    const old=JSON.parse(readFileSync(join(dir,"package-lock.json"),"utf8")).packages;
    const now=JSON.parse(readFileSync(resolve(ROOT,"package-lock.json"),"utf8")).packages;
    for (const name of pin.packages) {
        const key="node_modules/"+name;
        if (!old[key] || !now[key] || old[key].integrity!==now[key].integrity) {
            throw new CouldNotRun("Installed "+name+" differs from the base lockfile. Install the base lockfile "+
                "in a separate checkout (npm ci) and rerun.");
        }
    }
    if (!existsSync(resolve(ROOT,"node_modules/yaml"))) throw new CouldNotRun("Run npm ci first.");
}

export function buildOldClient(parent) {
    const {dir,commit}=exportTree(pin.commit,ROOT,parent);
    try {
        if (commit!==pin.commit) throw new Error("Pinned commit resolved to "+commit);
        const input=readFileSync(join(dir,"spec/corrected/clockify.corrected.openapi.yaml"));
        if (sha256Hex(input)!==pin.inputSha256) throw new Error("Corrected input bytes changed at the pinned commit");
        if (sha256Hex(readFileSync(join(dir,"package-lock.json")))!==pin.lockSha256) throw new Error("Base lockfile changed");
        for (const folder of ["wrapper/src","output/ts-sdk"]) {
            if (existsSync(join(dir,folder))) throw new Error("Pinned tree already holds "+folder);
        }
        packagesMatch(dir);
        symlinkSync(resolve(ROOT,"node_modules"),join(dir,"node_modules"),"dir");
        const run=(cwd,args)=>execFileSync(process.execPath,args,{cwd,stdio:["ignore","pipe","pipe"],
            env:{...process.env,npm_config_offline:"true"}});
        run(dir,["scripts/generate-sdk-from-openapi.mjs","--write"]);
        run(join(dir,"wrapper"),["scripts/sync-sdk.mjs"]);
        return manifest(dir,["output/ts-sdk","wrapper/src"]);
    } finally {
        rmSync(dir,{recursive:true,force:true});
    }
}

export function summary(entries) {
    const tree=prefix=>entries.filter(e=>e.path.startsWith(prefix+"/"));
    const synced=tree("wrapper/src");
    return {
        manifestSha256:sha256Hex(manifestText(entries)),
        generated:tree("output/ts-sdk").length,
        synchronized:synced.length,
        synchronizedTypeScript:synced.filter(e=>e.path.endsWith(".ts")).length,
        synchronizedBytes:synced.reduce((n,e)=>n+e.bytes,0),
    };
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    try {
        const first=buildOldClient(),second=buildOldClient();
        const a=manifestText(first),b=manifestText(second);
        if (a!==b) throw new Error("Two independent builds of the base client differ");
        const result=summary(first);
        console.log(JSON.stringify(result));
        const stored=readFileSync(resolve(ROOT,pin.file));
        if (sha256Hex(stored)!==pin.manifestSha256) throw new Error("Frozen manifest "+pin.file+" was edited");
        if (stored.toString()!==a) throw new Error("Rebuilt base client differs from "+pin.file);
        console.log("Two independent base builds match the frozen manifest "+pin.manifestSha256);
    } catch (error) {
        console.error("old-client — "+error.message+(error instanceof CouldNotRun?" (could not run)":""));
        process.exitCode=error instanceof CouldNotRun?2:1;
    }
}
