import { createHash } from "node:crypto";
import { readFileSync,existsSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ROOT } from "../official-openapi-report.mjs";
import { actions,decide } from "./decisions.mjs";

const hash=value=>createHash("sha256").update(JSON.stringify(value)+"\n").digest("hex");
function assert(ok,where) {
    if(!ok)throw new Error("Contract comparison failed at "+where);
}
const total=x=>Object.values(x).reduce((n,v)=>n+v,0);
const exact=(group,keys)=>!!group && typeof group==="object" && !Array.isArray(group)
    && isDeepStrictEqual(Object.keys(group).sort(),keys);
const integer=n=>Number.isSafeInteger(n)&&n>=0;

function check(use,rows) {
    const {counts,witnesses,action}=use;
    const where=use.operation+" "+use.wire;
    const kinds=["both","consistent","local","official"];
    assert(exact(counts,["both","consistent","indeterminate","local","official"]),where+" outcomes");
    assert(exact(witnesses,kinds.filter(key=>counts[key]>0)),where+" witnesses");
    assert(Object.values(counts).every(integer) && integer(use.unseen) && total(counts)+use.unseen===rows,where);
    assert((rows===0)===!!use.noRows,where);
    for(const key of kinds) {
        const expected=Math.min(key==="consistent"?1:3,counts[key]);
        if(expected)assert(Array.isArray(witnesses[key]) && witnesses[key].length===expected,where+" witnesses "+key);
    }
    assert(action===decide(use,use),where+" decision");
    assert((action==="deviation")===!!use.dependency && (action==="documented-correction")===!!use.document,where+" source");
    if(action==="regularity")assert(counts.consistent>0 && !counts.official,where+" regularity");
    if(["documented-correction","observed-relaxation"].includes(action))assert(use.scope==="widen-only",where+" scope");
}

export function receipt(data) {
    const {sealed,...publicData}=data;
    assert(Array.isArray(data.operations),"operations");
    assert(Array.isArray(data.differences),"differences");
    const rows=new Map(data.operations.map(op=>{
        assert(typeof op?.operation==="string" && op.operation,"operations");
        assert(integer(op.coverage?.rows),"coverage");
        return [op.operation,op.coverage.rows];
    }));
    assert(rows.size===data.operations.length,"operations");
    const counts=Object.fromEntries(actions.map(key=>[key,0]));
    const seen=new Set();
    let uses=0,citations=0;
    for(const change of data.differences) {
        assert(change?.pointer && !seen.has(change.pointer) && Array.isArray(change.uses) && change.uses.length>0,"differences");
        seen.add(change.pointer);
        for(const use of change.uses) {
            check(use,rows.get(use.operation));
            if(use.dependency || use.document)citations++;
            uses++;
        }
        const key=actions.find(k=>change.uses.some(u=>u.action===k));
        assert(key===change.action,change.pointer);
        counts[key]++;
    }
    assert(isDeepStrictEqual(counts,data.counts) && counts.deviation+counts["provisional-drop"]===data.undecided,"totals");
    assert(exact(sealed,["heldOut","other"]),"sealed pools");
    for (const group of Object.values(sealed)) {
        assert(exact(group,["contradicts","supports","unsupported"])
            && Object.values(group).every(integer),"sealed counts");
    }
    return {inputs:data.inputs,operations:rows.size,pointers:seen.size,uses,citations,counts,
        citableSHA256:hash(publicData),reportSHA256:hash(data)};
}

export function verifyReceipt(data,expected,output=resolve(ROOT,"output/spec-decompose.json")) {
    const actual=receipt(data);
    if(!isDeepStrictEqual(actual,expected))throw new Error("Contract comparison differs from committed digest");
    if(existsSync(output) && readFileSync(output,"utf8")!==JSON.stringify(data)+"\n") {
        throw new Error("Stale output. Run npm run spec:decompose");
    }
    return actual;
}
