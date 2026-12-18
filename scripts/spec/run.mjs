import { readFileSync,rmSync,mkdirSync } from "node:fs";
import { receipt,verifyReceipt } from "./receipt.mjs";
import { decideAll } from "./decisions.mjs";
import { sealedDecomposition } from "../model/recordings.mjs";
import { resolve } from "node:path";
import { comparison } from "./decompose.mjs";
import { ROOT } from "../official-openapi-report.mjs";
import { writeFileAtomic } from "../live/live-evidence-attestation.mjs";
import { measure } from "./measure.mjs";
import { bindings } from "./bindings.mjs";
import { splitByResource } from "./by-resource.mjs";
import sources from "../../spec/evidence/wire-sources.json" with {type:"json"};

export function report() {
    const result=measure(comparison());
    const evidence=bindings(result,sources);
    return {stage:"classified",...decideAll(result,evidence),sealed:sealedDecomposition()};
}

function checkTargets(counts,targets) {
    if(counts.citations!==targets)throw new Error("Unmatched comparison citation");
    return counts;
}

export function publish(data,targets,path=resolve(ROOT,"output/spec-decompose.json")) {
    const counts=checkTargets(receipt(data),targets);
    writeFileAtomic(path,JSON.stringify(data)+"\n");
    return counts;
}

export function run(flag) {
    const data=report();
    const rows=data.operations.reduce((n,item)=>n+item.coverage.rows,0);
    console.log(rows+" citable REST rows");
    console.log(data.counts,data.undecided+" undecided");
    const check=flag==="--check";
    const targets=sources.reduce((n,basis)=>n+basis.targets.length,0);
    const counts=check?checkTargets(verifyReceipt(data,JSON.parse(readFileSync(
        new URL("../../spec/evidence/wire-counts.json",import.meta.url),"utf8"))),targets):publish(data,targets);
    console.log(counts.citations+" cited source targets");
    console.log(counts.operations+" operations, "+counts.pointers+" distinct official pointers");
    console.log(check?"Verified report SHA-256":"Report SHA-256",counts.reportSHA256);
    const split=splitByResource(data);
    if(split) {
        const files=Object.entries(split.resources).map(([name,group])=>[name,JSON.stringify({resource:name,...group})+"\n"]);
        if(!check) {
            const dir=resolve(ROOT,"output/spec-decompose-by-resource");
            rmSync(dir,{recursive:true,force:true});
            mkdirSync(dir,{recursive:true});
            for(const [name,text] of files)writeFileAtomic(resolve(dir,name+".json"),text);
            writeFileAtomic(resolve(dir,"index.json"),JSON.stringify({threshold:split.threshold,undecided:split.undecided,
                resources:Object.fromEntries(Object.entries(split.resources).map(([n,g])=>[n,g.counts]))})+"\n");
        }
        console.log(split.undecided+" undecided differences above "+split.threshold+": split over "+files.length+
            " resources"+(check?"":" in output/spec-decompose-by-resource/"));
    }
}
