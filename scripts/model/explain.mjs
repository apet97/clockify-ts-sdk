import {check,claimEntries,readModel} from "./check.mjs";
import inventory from "../../spec/model/sources.json" with {type:"json"};
import {publicAudit} from "./audit.mjs";
import {locateSources} from "./policies.mjs";

const json=JSON.stringify;
const advice={
    effect:"Check the stored result before relying on this behaviour.",
    clears:"Preserve fields whose omission effect is unknown.",
    errors:"Do not assume a cause, status or application state from this question.",
    lag:"A timeout leaves the outcome unconfirmed.",
    pageSize:"Continue paging without treating a client limit as a server guarantee.",
    nullability:"Handle missing and null values separately.",
    repeatSafe:"Do not retry automatically without separate evidence.",
};

function describe(c,audit,shown,focused) {
    const a=audit.claims[c.id],s=audit.scans[a.scan];
    const lines=["["+c.label+"] "+c.id+" ("+c.family+", "+a.rule+", "+a.result+")",
        "  "+c.statement,"  Context "+json(c.context)];
    if(c.label==="unknown")lines.push("  "+advice[c.family]);
    if(c.wanted)lines.push("  To check — "+c.wanted);
    if(c.of)lines.push("  Part of "+c.of);
    if(c.derivedFrom)lines.push("  Based on "+c.derivedFrom.join(", "));
    for(const [i,part] of (c.conflict??[c]).entries()) {
        if(part.value!==undefined)lines.push((c.conflict?"  Alternative "+(i+1)+" ":"  Value ")+json(part.value));
        for(const e of part.evidence)if(e.kind!=="recording")lines.push("  "+json(e));
    }
    for(const w of a.witnesses)lines.push("  "+(w.alternative===undefined?"":"Alternative "+(w.alternative+1)+" ")+w.result+" "+w.row);
    const count=(n,label)=>n+" "+label+(n===1?"":"s");
    lines.push("  Scan "+a.scan+" — "+[count(s.rows,"row"),count(s.fileCount,"file"),count(s.dayCount,"day"),
        count(s.contexts.length,"context"),json(s.pools)].join(", "));
    if(c.rule==="no-counter-example" || (focused && s.contexts.length)) {
        lines.push("  Scanned contexts "+s.contexts.join(", "));
        for(const i of s.contexts)if(!shown.has(i)) {
            lines.push("  Scanned context "+i+" "+json(audit.contexts[i]));
            shown.add(i);
        }
    }
    if(a.counts)lines.push("  Counts "+json(a.counts));
    return lines.join("\n");
}

function resourceSummary(file,index,ids,focus) {
    const lines=["\n"+file.resource+" — search with "+file.search.operation];
    for(const key of ["identity","match","search","generated","omission","rates","applied"]) {
        const list=(key==="search"?file.search.filters:file[key]).filter(id=>!focus || focus===id);
        if(!list.length)continue;
        lines.push(key);
        for(const id of list) {
            ids.add(id);
            const c=index.get(id).claim;
            const note=c.label==="unknown"?file.limitations[key]??file.limitations.changes:json(c.value??c.conflict);
            lines.push("  - ["+c.label+"] "+id+" "+note);
        }
    }
    return lines.length>1?lines.join("\n"):"";
}

function sources(model,audit,ids) {
    const citations=new Set(),files=new Set(),lines=[];
    for(const id of ids) {
        const c=model.index.get(id).claim;
        for(const part of c.conflict??[c])for(const item of part.evidence)if(item.kind==="document")citations.add(item.source);
        for(const w of audit.claims[id].witnesses)files.add(w.row.split("#")[0]);
    }
    for(const s of inventory.sources)if(citations.has(s.id)) {
        lines.push(s.id+" "+s.url+" captured "+s.captured+" "+s.file+" SHA-256 "+s.sha256);
    }
    if(files.size)for(const {record:r,run} of model.corpus.runs())if(files.has(r.cassette)) {
        lines.push(r.cassette+" "+(run.recordedAt??r.recordedAt??"undated")+" SHA-256 "+r.sha256);
    }
    return lines.length?["\nSources for quotations and witnesses",...lines]:[];
}

function policyLines(policies,unknownOnly) {
    const lines=[];
    for(const stage of ["current","target"]) {
        const group=policies.filter(p=>(p.stage??"current")===stage);
        if(group.length)lines.push(stage==="current"?"\nCurrent caller-specific policy inventory. Check the named caller before using a value.":
            "\nMigration targets. These are planned changes.");
        for(const p of group) {
            lines.push("["+stage+"] "+p.id+" = "+json(p.value)+" "+p.unit+" — "+p.usedBy.join(", "),
                "  "+p.reason,
                p.localOnly?"  Local choice":"  Responds to "+p.respondsTo.join(", ")+(unknownOnly.includes(p.id)?" (all unknown)":""),
                // Citations hold no line numbers; the lines are found by their text now.
                "  "+(({lines})=>p.source.map((s,i)=>s.repo+"/"+s.file+":"+(lines[i]??"?")).join(", "))(locateSources(p)));
            if(p.migration)lines.push("  "+p.migration);
        }
    }
    return lines;
}

function lookup(ops,query) {
    const candidates=[...ops.values()].filter(op=>[op.operationId,op.action,op.official.operationId].includes(query));
    if(candidates.length===1)return candidates[0];
    if(candidates.length>1)throw new Error("Ambiguous operation. Try "+candidates.map(op=>op.action).join(" or "));
    throw new Error("Unknown operation or claim "+query+". Try projects.create, createProject or debt.page-size.");
}

export function explain(model,audit,query) {
    const {index,ops,resources,policies:{policies}}=model;
    const lines=[],ids=new Set();
    const single=index.has(query),own=single?undefined:lookup(ops,query);
    if(single) {
        ids.add(query);
        for(const file of resources.values()) {
            const note=resourceSummary(file,index,ids,query);
            if(note)lines.push(note);
        }
    }
    else {
        const op=own,{method,path}=op.official;
        lines.push(op.action+" ("+op.operationId+") "+method+" "+path,
            "Method checks by caller. These are eligibility checks only.");
        for(const p of policies)if(p.unit==="http-methods") {
            lines.push("  "+p.id+(p.value.includes(method)?" includes ":" excludes ")+method);
        }
        if(["rate.addon.applied","rate.apiKey.applied"].every(id=>index.get(id).claim.label==="unknown")) {
            lines.push("Application after a 429 is unknown. Do not assume a failed write can be sent again.");
        } else {
            lines.push("A write refused with Clockify's own 429 message was not applied: runWrite sends it again after a pause (retry.refusedWrites).",
                "Application after a 429 with any other body is unknown. Do not assume such a write can be sent again.");
        }
        for(const [id,entry] of index)if(entry.op===op)ids.add(id);
        for(const file of resources.values())if(Object.values(file.operations).includes(op.operationId)) {
            lines.push(resourceSummary(file,index,ids));
        }
        for(const c of model.shared.claims)ids.add(c.id);
        for(const p of policies)for(const id of p.respondsTo)ids.add(id);
    }
    // Set iteration visits newly added parents, including cross-operation evidence.
    for(const id of ids) {
        const {claim}=index.get(id);
        if(claim.of)ids.add(claim.of);
        for(const parent of claim.derivedFrom??[])ids.add(parent);
    }
    const relevant=single?policies.filter(p=>p.respondsTo.some(id=>ids.has(id))):policies;
    lines.push("\nScan numbers refer to spec/model/audit.json. An empty context gives no evidence about untested settings.");
    if(!single)lines.push("Use a claim ID to see its scanned contexts.");
    if([...ids].some(id=>audit.claims[id].witnesses.some(w=>w.result==="contrast"))) {
        lines.push("A contrast compares statuses for the same retained request shape at two values of one setting.",
            "Masking can hide differences in the original requests. A contrast does not establish a cause.");
    }
    const shown=new Set();
    if(single)for(const id of ids)lines.push(describe(index.get(id).claim,audit,shown,id===query));
    else {
        // Group by owner: a parent claim of another operation is not shared evidence.
        const groups=[[],[],[]];
        for(const id of ids) {
            const {op}=index.get(id);
            groups[op===own?0:op?1:2].push(id);
        }
        const headings=[undefined,"\nEvidence from other operations that these claims depend on. Check the operation, context and scope.",
            "\nShared evidence and open questions across callers. Check the context and scope."];
        groups.forEach((group,i)=>{
            if(group.length && headings[i])lines.push(headings[i]);
            for(const id of group)lines.push(describe(index.get(id).claim,audit,shown,false));
        });
    }
    return [...lines,...policyLines(relevant,model.unknownOnly),...sources(model,audit,ids)].join("\n");
}

export function run(query) {
    const input=readModel();
    if(!claimEntries(input).some(({claim})=>claim.id===query))lookup(input.ops,query);
    const model=check(input);
    console.log(explain(model,publicAudit(model),query));
}
