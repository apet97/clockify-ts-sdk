// Draft sdk-names.json from the SDK's previous corrected spec, matched to
// the pinned capture by method and canonical path. The result is reviewed
// before it becomes an input; nothing reads the old spec afterwards.
// Usage: node scripts/spec/migration/derive-names.mjs > spec/model/sdk-names.json
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, HTTP_METHODS, operationKey, parseSpec } from "../../official-openapi-report.mjs";
import { loadCapture } from "../official.mjs";
import { isDirectInvocation } from "../../live/live-evidence-attestation.mjs";

// Pair the official and SDK schema names that occupy the same place in the
// same operation. A name becomes an alias only when the pairing is
// one-to-one across every operation.
function schemaPairs(capture,corrected,routes) {
    const pairs=new Map();
    const target=(doc,ref)=>doc.components.schemas[ref.slice("#/components/schemas/".length)];
    const seen=new Set();
    const walk=(a,b)=>{
        if (!a || !b || typeof a!=="object" || typeof b!=="object") return;
        if (typeof a.$ref==="string" && typeof b.$ref==="string") {
            const x=a.$ref.slice("#/components/schemas/".length),y=b.$ref.slice("#/components/schemas/".length);
            if (!pairs.has(x)) pairs.set(x,new Set());
            pairs.get(x).add(y);
            if (seen.has(x+" "+y)) return;
            seen.add(x+" "+y);
            return walk(target(capture,a.$ref),target(corrected,b.$ref));
        }
        if (a.$ref || b.$ref) return;
        for (const k of ["items","additionalProperties","not"]) walk(a[k],b[k]);
        for (const k of ["allOf","oneOf","anyOf"]) if (Array.isArray(a[k]) && Array.isArray(b[k]) && a[k].length===b[k].length) {
            a[k].forEach((x,i)=>walk(x,b[k][i]));
        }
        if (a.properties && b.properties) for (const k of Object.keys(a.properties)) walk(a.properties[k],b.properties[k]);
    };
    const content=(a,b)=>{ if (a && b) for (const m of Object.keys(a)) walk(a[m]?.schema,b[m]?.schema); };
    for (const {official,mine,item,mineItem} of routes) {
        const params=(list,it)=>new Map([...(it.parameters??[]),...(list??[])].map(p=>[p.in+":"+p.name,p]));
        const pa=params(official.parameters,item),pb=params(mine.op.parameters,mineItem);
        const slots=(m)=>[...m.values()].filter(p=>p.in==="path");
        for (const [k,p] of pa) walk(p.schema,(pb.get(k) ?? (p.in==="path"?slots(pb)[slots(pa).indexOf(p)]:undefined))?.schema);
        content(official.requestBody?.content,mine.op.requestBody?.content);
        for (const status of Object.keys(official.responses ?? {})) content(official.responses[status]?.content,mine.op.responses?.[status]?.content);
    }
    const reverse=new Map();
    for (const [x,ys] of pairs) for (const y of ys) {
        if (!reverse.has(y)) reverse.set(y,new Set());
        reverse.get(y).add(x);
    }
    const aliases={};
    for (const [x,ys] of [...pairs].sort(([a],[b])=>a<b?-1:a>b?1:0)) {
        const [y]=ys;
        if (ys.size===1 && reverse.get(y).size===1 && x!==y && !capture.components.schemas[y]) aliases[x]=y;
    }
    return aliases;
}

export function deriveNames(capture,corrected) {
    const local=new Map();
    for (const [path,item] of Object.entries(corrected.paths)) for (const m of HTTP_METHODS) {
        if (item[m]) local.set(operationKey(m,path),{path,op:item[m]});
    }
    const operations={};
    const routes=[];
    let explicit=0,derived=0,renamedIds=0,renamedVariables=0;
    for (const [path,item] of Object.entries(capture.paths)) for (const m of HTTP_METHODS) {
        if (!item[m]) continue;
        const route=operationKey(m,path);
        const mine=local.get(route);
        if (!mine) throw new Error("No SDK operation for "+route);
        const entry={route,operationId:mine.op.operationId};
        const official=[...path.matchAll(/\{([^}]+)\}/g)].map(x=>x[1]);
        const sdk=[...mine.path.matchAll(/\{([^}]+)\}/g)].map(x=>x[1]);
        if (official.join()!==sdk.join()) { entry.pathVariables=sdk; renamedVariables++; }
        if (mine.op.operationId!==item[m].operationId) renamedIds++;
        if (Array.isArray(mine.op.tags)) entry.tags=mine.op.tags;
        if (mine.op["x-fern-sdk-group-name"]) {
            entry.group=mine.op["x-fern-sdk-group-name"];
            entry.method=mine.op["x-fern-sdk-method-name"];
            explicit++;
        } else derived++;
        operations[item[m].operationId]=entry;
        routes.push({official:item[m],mine,item,mineItem:corrected.paths[mine.path]});
    }
    const schemas=schemaPairs(capture,corrected,routes);
    const sorted=Object.fromEntries(Object.entries(operations).sort(([a],[b])=>a<b?-1:a>b?1:0));
    return {names:{purpose:"SDK names for the proposed contract. Names only: S3 requires the SDK spec's wire form to equal the proposal's for every operation.",
        pathPrefix:"/v1",operations:sorted,schemas,securitySchemes:{}},
        counts:{operations:Object.keys(sorted).length,explicit,derived,renamedIds,renamedVariables,schemaAliases:Object.keys(schemas).length}};
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    const {doc}=loadCapture();
    const file="spec/corrected/clockify.corrected.openapi.yaml";
    const corrected=parseSpec(readFileSync(resolve(ROOT,file),"utf8"),file);
    const {names,counts}=deriveNames(doc,corrected);
    console.error(JSON.stringify(counts));
    process.stdout.write(JSON.stringify(names,null,2)+"\n");
}
