import {fileURLToPath} from "node:url";
import {join,resolve} from "node:path";
import {existsSync,readFileSync} from "node:fs";
import {check} from "./check.mjs";
import {verify} from "./evidence.mjs";
import {summarize} from "./audit-rows.mjs";
import {reviewList} from "./audit-list.mjs";
import {modelRoot} from "./files.mjs";
import {families} from "./schema.mjs";
import {sealedAudit} from "./recordings.mjs";
import {writeFileAtomic} from "../live/live-evidence-attestation.mjs";

export function publicAudit(model) {
    const proofs=verify(model);
    return {version:1,refusalScan:model.refusals,...reviewList(model),...summarize(model.index,proofs)};
}

function exact(group,keys) {
    if(!group || typeof group!=="object" || Array.isArray(group) ||
        Object.keys(group).length!==keys.length || keys.some(k=>!Object.hasOwn(group,k))) {
        throw new Error("Invalid sealed totals");
    }
}

function validate(sealed,totals) {
    exact(sealed,["heldOut","other"]);
    for(const groups of Object.values(sealed)) {
        exact(groups,families);
        for(const [family,counts] of Object.entries(groups)) {
            exact(counts,["supports","contradicts","unsupported"]);
            const values=Object.values(counts);
            if(!values.every(n=>Number.isSafeInteger(n) && n>=0) ||
                values.reduce((a,b)=>a+b,0)!==totals.families[family])throw new Error("Invalid sealed totals");
        }
    }
}

// Keep one line per claim so reviews can address a single decision.
export function publish(path,audit,sealed,checkOnly=false) {
    validate(sealed,audit.totals);
    const {claims,scans,contexts,...rest}=audit;
    const list=values=>values.map(x=>"    "+JSON.stringify(x)).join(",\n");
    const lines=Object.entries(claims).map(([key,value])=>"    "+JSON.stringify(key)+":"+JSON.stringify(value));
    const bytes=JSON.stringify(rest,null,2).slice(0,-2)+',\n  "contexts": [\n'+list(contexts)+
        '\n  ],\n  "scans": [\n'+list(scans)+'\n  ],\n  "claims": {\n'+lines.join(",\n")+
        '\n  },\n  "sealed":'+JSON.stringify(sealed)+"\n}\n";
    if(checkOnly) {
        if(!existsSync(path) || readFileSync(path,"utf8")!==bytes)throw new Error("Stale audit. Run npm run model:evidence");
    } else writeFileAtomic(path,bytes);
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
    const args=process.argv.slice(2);
    if(args.length && (args.length!==1 || args[0]!=="--check"))throw new Error("Usage: npm run model:evidence [-- --check]");
    const audit=publicAudit(check());
    const sealed=sealedAudit();
    publish(join(modelRoot,"audit.json"),audit,sealed,args[0]==="--check");
    console.log("Claims",audit.totals.labels);
    console.log("By family",audit.totals.families);
    console.log(audit.conflicts.length,"conflicts,",audit.unknownOnlyPolicies.length,
        "policies with only unknown claims,",audit.judge.reports.length,"reports awaiting a probe");
    console.log("Reserved claims by pool and family",JSON.stringify(sealed));
}
