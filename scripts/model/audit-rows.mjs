import {isDeepStrictEqual as equal} from "node:util";
import {canonical} from "../spec/schema.mjs";
import {derivationPools} from "./recordings.mjs";
import {support} from "./outcomes.mjs";

function table() {
    const items=[],index=new Map();
    function add(value) {
        const key=canonical(value);
        if(!index.has(key)) {
            index.set(key,items.length);
            items.push(value);
        }
        return index.get(key);
    }
    return {items,add};
}

// An observation measured outside the recordings cites a dated report and no rows (rate.*.applied).
const reported=c=>/^rate\.(apiKey|addon)\.applied$/.test(c.id) && c.evidence.length>0 && c.evidence.every(e=>e.kind==="report");

// A claim can have a scan without having a conclusion. Count those
// observations separately from the evidence for a value.
function scope(c,scan,files,contexts) {
    const pools={};
    let rows=0;
    for(const pool of Object.keys(scan.pools).sort()) {
        const n=scan.pools[pool];
        // A measured recording is open too, but only the claims that cite it read it.
        if(![...derivationPools,"measured"].includes(pool) || !Number.isSafeInteger(n) || n<1)throw new Error("Invalid audit pool");
        rows+=n;
        pools[pool]=c.label==="unknown"?{supports:0,contradicts:0,unresolved:n}:{supports:n,contradicts:0,unresolved:0};
    }
    if(rows!==scan.rows || scan.files.size>rows || scan.days.size>scan.files.size ||
        rows>0 && (!scan.files.size || !scan.contexts.size) || !rows && c.label==="observed" && !reported(c)) {
        throw new Error("Inconsistent audit row count "+c.id);
    }
    return {rows,pools,fileCount:scan.files.size,dayCount:scan.days.size,
        files:[...scan.files].sort().map(files.add),
        contexts:[...scan.contexts.keys()].sort().map(key=>contexts.add(scan.contexts.get(key)))};
}

function checks(c,proof) {
    const witnesses=[];
    for(const [alternative,variant] of (c.conflict??[c]).entries()) {
        for(const item of variant.evidence) {
            if(item.kind!=="recording")continue;
            const result=item.rows.length>1?"sequence":"matches";
            for(const row of item.rows)witnesses.push({...(c.conflict?{alternative}:{}),row,result});
        }
    }
    // The pair verifies the setting on every part. Only the observed
    // HTTP outcome can cite it as evidence for its value.
    if(c.subject==="outcome" && c.label==="observed") {
        for(const row of proof.proof??[])witnesses.push({row,result:"contrast"});
    }
    return witnesses;
}

// Input is the result of verify(). Dictionary indexes are local to this
// receipt. No path, context or witness comes from the sealed scan.
export function summarize(index,proofs) {
    const files=table(),contexts=table(),scans=table(),claims=Object.create(null);
    if(proofs.size!==index.size)throw new Error("Missing or extra proof");
    for(const id of [...index.keys()].sort()) {
        const {claim:c}=index.get(id),proof=proofs.get(id);
        if(!proof || !equal(c,proof.claim))throw new Error("Wrong audit proof "+id);
        if(proof.counts?.contradictions)throw new Error("Unresolved contradiction "+id);
        const scan=scans.add(scope(c,proof.scan??support(),files,contexts));
        const result=c.label==="unknown"?"unresolved":c.conflict?"conflict":"verified";
        const rule=c.rule??(c.label==="documented"?"quotation":c.label==="owner-stated"?"owner-report":c.label==="unknown"?"unknown":
            c.subject??c.value?.rule??c.family);
        claims[id]={label:c.label,family:c.family,rule,result,scan,witnesses:checks(c,proof),
            ...(c.derivedFrom?{parents:c.derivedFrom}:{}),...(proof.counts?{counts:proof.counts}:{})};
    }
    return {files:files.items,contexts:contexts.items,scans:scans.items,claims};
}
