import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, SPEC_PATHS, parseSpec } from "../official-openapi-report.mjs";
import { sha256Hex, writeFileAtomic } from "../live/live-evidence-attestation.mjs";
import { canonical, object, segment } from "./schema.mjs";
import { wireForm, paired } from "./wire-form.mjs";

const describe = value => {
    if (value === undefined) return { absent:true };
    const text=canonical(value);
    const choices=Array.isArray(value) && value.every(v=>v===null || typeof v!=="object");
    return text.length>500 && !choices ? { sha256:sha256Hex(text), bytes:Buffer.byteLength(text) } : { value:JSON.parse(text) };
};

// Missing parameters are append operations. Assign a distinct would-be
// slot to each, even if the local parameters are in a different order.
function location(reader,op,node,key,path,missing) {
    if (path === "/parameters" && !Object.hasOwn(node,key)) {
        const base=op.pointer+"/parameters";
        const params=reader.resolve(reader.doc.paths[op.path])[op.wire.method.toLowerCase()].parameters;
        return base+"/"+((params?.length ?? 0)+missing);
    }
    return reader.origin(node,key);
}

export function inventory(official,corrected) {
    const left=wireForm(official),right=wireForm(corrected);
    const operations=[],changes=new Map(),ids=[new Set(),new Set()];
    for (const [a,b] of paired(left,right)) {
        for (const [i,op] of [a,b].entries()) {
            if (!op.operationId || ids[i].has(op.operationId)) throw new Error("Missing or repeated operation ID on "+op.key);
            ids[i].add(op.operationId);
        }
        operations.push({key:a.key,operation:b.operationId,officialId:a.operationId,official:a.pointer,corrected:b.pointer});
        // Objects are compared by member. Enum, required and composition
        // arrays are single decisions, since insertions move subsequent slots.
        function walk(x,y,path) {
            let added=0,removed=0;
            for (const key of [...new Set([...Object.keys(x),...Object.keys(y)])].sort()) {
                const at=path+"/"+segment(key);
                const from=Object.hasOwn(x,key)?x[key]:undefined;
                const to=Object.hasOwn(y,key)?y[key]:undefined;
                if (object(from) && object(to)) { walk(from,to,at); continue; }
                if (from===to || canonical(from)===canonical(to)) continue;
                const pointer=location(left.reader,a,x,key,path,added);
                const target=location(right.reader,b,y,key,path,removed);
                if (from===undefined) added++;
                if (to===undefined) removed++;
                if (!changes.has(pointer)) changes.set(pointer,{pointer,uses:[]});
                changes.get(pointer).uses.push({operation:b.operationId,wire:at,corrected:target,
                    from:describe(from),to:describe(to)});
            }
        }
        walk(a.wire,b.wire,"");
    }
    return {operations,differences:[...changes.keys()].sort().map(p=>changes.get(p))};
}

export function pairs() {
    const read=name=>wireForm(parseSpec(readFileSync(resolve(ROOT,SPEC_PATHS[name]),"utf8"),SPEC_PATHS[name]));
    return new Map(paired(read("official"),read("corrected")).map(([a,b])=>[b.operationId,{official:a.wire,local:b.wire}]));
}

export function comparison() {
    const inputs={},docs={};
    for(const [name,file] of Object.entries(SPEC_PATHS)) {
        const bytes=readFileSync(resolve(ROOT,file));
        inputs[name]={file,sha256:sha256Hex(bytes)};
        docs[name]=parseSpec(bytes.toString("utf8"),file);
    }
    const report=inventory(docs.official,docs.corrected);
    if (report.operations.length!==175) throw new Error("Unexpected operation count for pinned input pair");
    return {inputs,...report};
}

export function save(report) {
    const bytes=JSON.stringify(report)+"\n";
    writeFileAtomic(resolve(ROOT,"output/spec-decompose.json"),bytes);
    console.log(report.operations.length+" operations, "+report.differences.length+" distinct official pointers");
    console.log("Report SHA-256",sha256Hex(bytes));
}
