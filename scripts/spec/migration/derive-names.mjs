// Draft sdk-names.json from the SDK's previous corrected spec, matched to
// the pinned capture by method and canonical path. The result is reviewed
// before it becomes an input; nothing reads the old spec afterwards.
// Usage: node scripts/spec/migration/derive-names.mjs > spec/model/sdk-names.json
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, HTTP_METHODS, operationKey, parseSpec } from "../../official-openapi-report.mjs";
import { loadCapture } from "../official.mjs";

export function deriveNames(capture,corrected) {
    const local=new Map();
    for (const [path,item] of Object.entries(corrected.paths)) for (const m of HTTP_METHODS) {
        if (item[m]) local.set(operationKey(m,path),{path,op:item[m]});
    }
    const operations={};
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
    }
    const sorted=Object.fromEntries(Object.entries(operations).sort(([a],[b])=>a<b?-1:a>b?1:0));
    return {names:{purpose:"SDK names for the proposed contract. Names only: S3 requires the SDK spec's wire form to equal the proposal's for every operation.",
        pathPrefix:"/v1",operations:sorted,schemas:{},securitySchemes:{}},
        counts:{operations:Object.keys(sorted).length,explicit,derived,renamedIds,renamedVariables}};
}

if (process.argv[1]===new URL(import.meta.url).pathname) {
    const {doc}=loadCapture();
    const file="spec/corrected/clockify.corrected.openapi.yaml";
    const corrected=parseSpec(readFileSync(resolve(ROOT,file),"utf8"),file);
    const {names,counts}=deriveNames(doc,corrected);
    console.error(JSON.stringify(counts));
    process.stdout.write(JSON.stringify(names,null,2)+"\n");
}
