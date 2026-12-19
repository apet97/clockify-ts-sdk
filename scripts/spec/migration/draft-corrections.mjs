// Draft corrections for review. Not a generator and not a check: it reads
// the capture, the citable recordings and the 1.1 documentary bindings and
// prints candidate entries. A person reviews them into
// spec/model/corrections.json, which is the only input the checks read.
// Usage: node scripts/spec/migration/draft-corrections.mjs > draft.json
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, operationKey } from "../../official-openapi-report.mjs";
import { loadCapture } from "../official.mjs";
import { recordedFacts, modelOperations } from "../offer.mjs";
import { wireForm } from "../wire-form.mjs";
import { recordings } from "../../model/recordings.mjs";
import { get, parsePointer, formatPointer } from "../patch.mjs";
import { canonical } from "../schema.mjs";
import { isDirectInvocation } from "../../live/live-evidence-attestation.mjs";

// Follow a wire path to its schema node; return the official pointer of the
// failing facet and of the node that holds it.
export function locate(form,route,path) {
    const entry=form.operations.get(route);
    const status=/^\/responses\/(\d{3})$/.exec(path);
    if (status) return {kind:"status",status:status[1],node:entry.pointer+"/responses",pointer:entry.pointer+"/responses/"+status[1]};
    const tokens=parsePointer(path);
    const facet=tokens.pop();
    let node=entry.wire;
    for (const t of tokens) node=node[t];
    const pointer=form.reader.origin(node,facet);
    return {kind:facet,pointer,node:formatPointer(parsePointer(pointer).slice(0,-1)),tokens};
}

const jsonType=v=>v===null?"null":Array.isArray(v)?"array":Number.isInteger(v)?"integer":typeof v;

// Instance values at a schema path within a recorded body.
function instances(body,tokens) {
    let values=[body];
    for (let i=0;i<tokens.length;i++) {
        const t=tokens[i];
        if (t==="properties") {
            const key=tokens[++i];
            values=values.flatMap(v=>v && typeof v==="object" && !Array.isArray(v) && Object.hasOwn(v,key)?[v[key]]:[]);
        } else if (t==="items") values=values.flatMap(v=>Array.isArray(v)?v:[]);
        else if (t==="additionalProperties") values=values.flatMap(v=>v && typeof v==="object"?Object.values(v):[]);
        else return [];
    }
    return values;
}

function observe(groups) {
    const want=new Map();
    for (const g of groups.filter(g=>["type","enum"].includes(g.target.kind))) {
        if (!want.has(g.operation)) want.set(g.operation,[]);
        want.get(g.operation).push(g);
    }
    for (const {run} of recordings().runs(["derive","interrupted","timing"])) {
        for (const row of run.rows) {
            for (const g of want.get(row.operationId) ?? []) {
                const t=g.target.tokens;
                const side=t[0]==="responses"?row.response:t[0]==="requestBody"?row.request?.body:undefined;
                if (side===undefined) continue;
                if (t[0]==="responses" && String(row.status)!==t[1]) continue;
                const schemaAt=t.indexOf("schema");
                for (const v of instances(side,t.slice(schemaAt+1))) {
                    g.types.add(jsonType(v));
                    if (g.target.kind==="enum" && (typeof v==="string" || typeof v==="number")) g.values.add(v);
                }
            }
        }
    }
}

export function draft() {
    const {capture,doc}=loadCapture();
    const form=wireForm(doc);
    const ops=modelOperations();
    const routeOf=new Map(ops.map(o=>[o.operationId,operationKey(o.official.method,o.official.path)]));
    const officialId=new Map(ops.map(o=>[o.operationId,o.official.operationId]));
    const {totals,violations}=recordedFacts(doc,{operations:ops});
    const groups=violations.map(v=>({...v,target:locate(form,routeOf.get(v.operation),v.path),types:new Set(),values:new Set()}));
    observe(groups);
    // One draft per node; a node inside another node joins the outer one so
    // that no two entries test and change the same part.
    const nodes=new Map();
    for (const g of groups) {
        const key=g.target.node;
        if (!nodes.has(key)) nodes.set(key,[]);
        nodes.get(key).push(g);
    }
    const roots=[...nodes.keys()].sort();
    const owner=new Map();
    for (const key of roots) owner.set(key,roots.find(r=>key===r || key.startsWith(r+"/")));
    const merged=new Map();
    for (const [key,list] of nodes) {
        const root=owner.get(key);
        if (!merged.has(root)) merged.set(root,[]);
        merged.get(root).push(...list);
    }
    const drafts=[];
    for (const [root,list] of [...merged].sort(([a],[b])=>a<b?-1:1)) {
        const patch=[{op:"test",path:root,value:get(doc,root)}];
        const notes=[];
        const byPointer=new Map();
        for (const g of list) {
            const k=g.target.pointer;
            if (!byPointer.has(k)) byPointer.set(k,{target:g.target,groups:[]});
            byPointer.get(k).groups.push(g);
        }
        for (const [pointer,{target,groups:gs}] of [...byPointer].sort(([a],[b])=>a<b?-1:1)) {
            const types=new Set(gs.flatMap(g=>[...g.types])),values=new Set(gs.flatMap(g=>[...g.values]));
            if (target.kind==="status") {
                patch.push({op:"add",path:pointer,value:{description:"Recorded reply status "+target.status+
                    ". The recordings keep the status; they establish no body, cause or permission rule."}});
            } else if (target.kind==="nullable") {
                const current=get(doc,target.node);
                patch.push({op:Object.hasOwn(current,"nullable")?"replace":"add",path:pointer,value:true});
            } else if (target.kind==="type") {
                const nonNull=[...types].filter(t=>t!=="null");
                const declared=get(doc,pointer);
                const fits=t=>t===declared || (declared==="number" && t==="integer");
                const seen=nonNull.filter(t=>!fits(t));
                if (seen.length===1 && nonNull.every(t=>t===seen[0])) {
                    patch.push({op:"replace",path:pointer,value:seen[0]==="integer" && declared==="number"?"number":seen[0]});
                } else {
                    patch.push({op:"remove",path:pointer});
                    notes.push("Observed types "+[...types].sort().join(", ")+" at "+pointer+"; the type is removed.");
                }
            } else if (target.kind==="enum") {
                const current=get(doc,pointer);
                for (const v of [...values].filter(v=>!current.includes(v)).sort()) patch.push({op:"add",path:pointer+"/-",value:v});
                // OpenAPI 3.0.3: a nullable enum must list null itself.
                if (types.has("null") && !current.includes(null)) patch.push({op:"add",path:pointer+"/-",value:null});
            } else notes.push("Unhandled facet "+target.kind+" at "+pointer);
        }
        const operations=[...new Set(list.map(g=>officialId.get(g.operation)))].sort();
        drafts.push({node:root,operations,patch,notes,
            witnesses:list.map(g=>({operation:g.operation,path:g.path,reason:g.reason,rows:g.rows,files:g.files,first:g.first}))});
    }
    return {capture:capture.id,totals,drafts};
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    process.stdout.write(JSON.stringify(draft(),null,1)+"\n");
}
