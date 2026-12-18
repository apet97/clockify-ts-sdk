import {join} from "node:path";
import {existsSync,readFileSync} from "node:fs";
import {check} from "./check.mjs";
import {verify} from "./evidence.mjs";
import {summarize} from "./audit-rows.mjs";
import {reviewList} from "./audit-list.mjs";
import {modelRoot} from "./files.mjs";
import {families} from "./schema.mjs";
import {sealedAudit} from "./recordings.mjs";
import {writeFileAtomic} from "../live/live-evidence-attestation.mjs";

// Provenance the model's own inputs cannot show. Sprint 1.1, contract review 01 (E3).
export const AUDIT_NOTES=[
    "The pre-mission capability compiler (scripts/generate-capabilities.mjs at 9440e8fd) read the capabilities-spot-check recordings, now sealed in the other pool; this model's derivation does not, and rules that relied on them are at most inferred."
];

export function publicAudit(model) {
    const proofs=verify(model);
    return {version:1,notes:AUDIT_NOTES,refusalScan:model.refusals,...reviewList(model),...summarize(model.index,proofs)};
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

export function singleFileSupport({claims,scans}) {
    const counts={observed:0,inferred:0};
    for(const {label,scan} of Object.values(claims)) {
        if(!Object.hasOwn(counts,label))continue;
        const {fileCount,pools}=scans[scan];
        if(fileCount===1 && Object.values(pools).some(p=>p.supports>0))counts[label]++;
    }
    return counts;
}

export function run(flag) {
    const audit=publicAudit(check());
    const sealed=sealedAudit();
    publish(join(modelRoot,"audit.json"),audit,sealed,flag==="--check");
    console.log("Claims",audit.totals.labels);
    const {observed,inferred}=singleFileSupport(audit);
    console.log("Claims supported by one file",observed+inferred,`(${observed} observed, ${inferred} inferred)`);
    console.log("By family",audit.totals.families);
    console.log(audit.conflicts.length,"conflicts,",audit.unknownOnlyPolicies.length,
        "policies with only unknown claims,",audit.judge.reports.length,"reports awaiting a probe");
    console.log("Reserved claims by pool and family",JSON.stringify(sealed));
}
