// Typed local refinements: the SDK's own reading of the contract, applied
// to the SDK spec (the proposal under SDK names) to give the document the
// code generator reads. They live in the model (spec/model/sdk-refinements.json)
// beside the corrections and the names, so a type the SDK publishes changes
// only through a model edit, and `model:generate` writes the result.
//
// Each operation names the value it expects to find (`was`, a digest), so a
// correction or capture that moves a refined place fails generation instead
// of being silently overwritten. Where nothing is refined, the proposal
// flows through unchanged.
//   node scripts/spec/refinements.mjs --from <openapi.yaml|json>   rewrite the refinements so the generated SDK document equals the file
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ROOT, parseSpec } from "../official-openapi-report.mjs";
import { loadProposal } from "./corrections.mjs";
import { formatPointer, parsePointer } from "./patch.mjs";
import { canonical, object } from "./schema.mjs";
import { buildSdkSpec, markConstants } from "./sdk-spec.mjs";

export const REFINEMENTS="spec/model/sdk-refinements.json";
export const SDK_SPEC="spec/corrected/clockify.corrected.openapi.yaml";

const OPS=new Set(["add","remove","replace","order"]);
export const digest=value=>createHash("sha256").update(canonical(value)).digest("hex").slice(0,16);

export class RefinementError extends Error {
    constructor(at,message) {
        super(REFINEMENTS+" #"+at+": "+message);
        this.name="RefinementError";
    }
}

// The operations that turn `from` into `to`, key order included. Objects
// recurse; arrays of equal length recurse by index; anything else is
// replaced whole.
export function diffRefinements(from,to,path=[]) {
    const out=[];
    if (isDeepStrictEqual(from,to) && sameOrder(from,to)) return out;
    const pointer=formatPointer(path);
    if (object(from) && object(to)) {
        for (const key of Object.keys(from)) if (!Object.hasOwn(to,key)) out.push({op:"remove",path:formatPointer([...path,key]),was:digest(from[key])});
        for (const key of Object.keys(to)) {
            if (!Object.hasOwn(from,key)) out.push({op:"add",path:formatPointer([...path,key]),value:to[key]});
            else out.push(...diffRefinements(from[key],to[key],[...path,key]));
        }
        const kept=[...Object.keys(from).filter(k=>Object.hasOwn(to,k)),...Object.keys(to).filter(k=>!Object.hasOwn(from,k))];
        if (kept.join("\0")!==Object.keys(to).join("\0")) out.push({op:"order",path:pointer,keys:Object.keys(to)});
        return out;
    }
    if (Array.isArray(from) && Array.isArray(to) && from.length===to.length) {
        to.forEach((item,i)=>out.push(...diffRefinements(from[i],item,[...path,String(i)])));
        return out;
    }
    out.push({op:"replace",path:pointer,was:digest(from),value:to});
    return out;
}

function sameOrder(a,b) {
    if (Array.isArray(a)) return a.every((v,i)=>sameOrder(v,b[i]));
    if (!object(a)) return true;
    const ka=Object.keys(a);
    return ka.join("\0")===Object.keys(b).join("\0") && ka.every(k=>sameOrder(a[k],b[k]));
}

function locate(doc,pointer,at) {
    const parts=parsePointer(pointer);
    if (!parts.length) throw new RefinementError(at,"the whole document cannot be refined");
    const last=parts.pop();
    let node=doc;
    for (const token of parts) {
        if (!(Array.isArray(node) || object(node)) || !Object.hasOwn(node,token)) throw new RefinementError(at,"nothing at "+pointer);
        node=node[token];
    }
    if (!(Array.isArray(node) || object(node))) throw new RefinementError(at,"the parent of "+pointer+" is not a container");
    return {parent:node,last};
}

// Applies the refinements to a copy of the SDK spec.
export function applyRefinements(sdk,refinements) {
    if (!Array.isArray(refinements)) throw new RefinementError(0,"refinements must be an array");
    const doc=structuredClone(sdk);
    refinements.forEach((r,at)=>{
        if (!object(r) || !OPS.has(r.op) || typeof r.path!=="string") throw new RefinementError(at,"malformed operation");
        if (r.op==="order") {
            const target=r.path===""?doc:(({parent,last})=>parent[last])(locate(doc,r.path,at));
            if (!object(target) || !Array.isArray(r.keys)) throw new RefinementError(at,"order needs an object and a key list");
            const keys=Object.keys(target);
            if (keys.length!==r.keys.length || !r.keys.every(k=>Object.hasOwn(target,k))) {
                throw new RefinementError(at,"the keys at "+r.path+" are no longer "+r.keys.length+" known keys; the model moved under this refinement");
            }
            const values=Object.fromEntries(keys.map(k=>[k,target[k]]));
            for (const k of keys) delete target[k];
            for (const k of r.keys) target[k]=values[k];
            return;
        }
        const {parent,last}=locate(doc,r.path,at);
        const present=Object.hasOwn(parent,last);
        if (r.op==="add") {
            if (present) throw new RefinementError(at,"refines an addition at "+r.path+", but the model now has a value there");
            if (Array.isArray(parent)) throw new RefinementError(at,"add into an array is replaced whole");
            parent[last]=structuredClone(r.value);
            return;
        }
        if (!present) throw new RefinementError(at,"expected a value at "+r.path+" and found none");
        if (digest(parent[last])!==r.was) {
            throw new RefinementError(at,"the model changed the value at "+r.path+" that this refinement overrides; decide which reading the SDK keeps");
        }
        if (r.op==="remove") {
            if (Array.isArray(parent)) throw new RefinementError(at,"remove from an array is replaced whole");
            delete parent[last];
        } else parent[last]=structuredClone(r.value);
    });
    return doc;
}

export function readRefinements(root=ROOT) {
    return JSON.parse(readFileSync(resolve(root,REFINEMENTS),"utf8"));
}

// The proposal, under SDK names, with the refinements applied and the
// exported value lists marked: the document the code generator reads.
export function sdkDocument(root=ROOT) {
    const {input,proposal,findings}=loadProposal(root);
    if (!proposal) throw new Error("The corrections do not apply: "+(findings??[]).map(String).join("; "));
    return markConstants(applyRefinements(buildSdkSpec(proposal,input.names),readRefinements(root).refinements),input.names);
}

if (process.argv[1]===new URL(import.meta.url).pathname) {
    const at=process.argv.indexOf("--from");
    if (at<0 || !process.argv[at+1]) {
        console.error("Usage: node scripts/spec/refinements.mjs --from <openapi.yaml|json>");
        process.exit(2);
    }
    const file=resolve(process.argv[at+1]);
    const target=parseSpec(readFileSync(file,"utf8"),file);
    // The constant marks come from sdk-names.json, not from the refinements.
    for (const schema of Object.values(target.components?.schemas ?? {})) if (object(schema)) delete schema["x-clockify-sdk-constant"];
    const {input,proposal,findings}=loadProposal(ROOT);
    if (!proposal) throw new Error("The corrections do not apply: "+(findings??[]).map(String).join("; "));
    const base=buildSdkSpec(proposal,input.names);
    const current=readRefinements(ROOT);
    const refinements=diffRefinements(base,target);
    const result=applyRefinements(base,refinements);
    if (!isDeepStrictEqual(result,target) || !sameOrder(result,target)) throw new Error("The refinements do not reproduce "+file);
    writeFileSync(resolve(ROOT,REFINEMENTS),JSON.stringify({...current,refinements},null,1)+"\n");
    console.log("Wrote "+refinements.length+" refinements to "+REFINEMENTS);
}
