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
import { effects, loadProposal } from "./corrections.mjs";
import { inventory } from "./decompose.mjs";
import { wireForm } from "./wire-form.mjs";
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

const within=(path,ancestor)=>path===ancestor || path.startsWith(ancestor+"/");
const overlaps=(a,b)=>within(a,b) || within(b,a);
const isText=v=>typeof v==="string" && v.trim().length>0;

// The places where the SDK publishes something other than a correction says.
// For every wire place a correction changes (spec:corrections' effects), the
// finished SDK document (`doc`) is read at the same place on the wire form and
// compared with the proposal under SDK names (`base`). Compared on the wire
// form, so a refinement that serves the place from another schema (a rewired
// $ref) is judged by what it publishes. A place whose parent the SDK does not
// publish at all (an omitted field, or a body restructured with allOf) is not
// a contradiction and is not reported. Where the SDK serves a `*/*` body as
// `application/json`, the two are read as one media type.
// Each override names the correction, the operation, the wire place, the place
// in `doc` (`target`) and in `base` (`pointer`).
export function correctionOverrides({capture,proposal,corrections,base,doc}) {
    const corrected=inventory(capture,proposal);
    const {byEntry}=effects(capture,proposal,corrections,()=>corrected);
    const routeOf=new Map(corrected.operations.map(o=>[o.operation,o.key]));
    const left=wireForm(alignMedia(base,doc)),right=wireForm(doc);
    const read=(form,key,wire)=>{
        const op=form.operations.get(key);
        if (!op) return {parent:undefined};
        for (const candidate of [wire,media(wire)]) {
            const parts=parsePointer(candidate),last=parts.pop();
            let node=op.wire;
            for (const part of parts) node=object(node) && Object.hasOwn(node,part)?node[part]:undefined;
            if (object(node)) return {parent:node,key:last,value:Object.hasOwn(node,last)?node[last]:undefined,wire:candidate,op};
        }
        return {parent:undefined};
    };
    const out=[];
    for (const [id,uses] of byEntry) for (const use of uses) {
        const route=routeOf.get(use.operation);
        const sdk=read(right,route,use.wire);
        if (!sdk.parent) continue;
        const want=read(left,route,sdk.wire);
        if (want.parent && canonical(want.value ?? null)===canonical(sdk.value ?? null) && (want.value===undefined)===(sdk.value===undefined)) continue;
        out.push({correction:id,operation:sdk.op.operationId,route,wire:sdk.wire,target:right.reader.origin(sdk.parent,sdk.key),
            pointer:want.parent?left.reader.origin(want.parent,want.key):undefined,proposal:want.value,sdk:sdk.value});
    }
    return out;
}

const ANY="*/*",JSON_MEDIA="application/json";
const media=wire=>wire.replaceAll("/content/*~1*","/content/application~1json");

// A copy of `base` in which a body the SDK serves as application/json in
// place of the proposal's */* carries the application/json key.
export function alignMedia(base,doc) {
    const out=structuredClone(base);
    const rename=(from,to)=>{
        const content=from?.content;
        if (!object(content) || !object(to?.content) || !Object.hasOwn(content,ANY) || Object.hasOwn(content,JSON_MEDIA)) return;
        if (Object.hasOwn(to.content,ANY) || !Object.hasOwn(to.content,JSON_MEDIA)) return;
        from.content=Object.fromEntries(Object.entries(content).map(([k,v])=>[k===ANY?JSON_MEDIA:k,v]));
    };
    for (const [path,item] of Object.entries(out.paths ?? {})) for (const [method,op] of Object.entries(item ?? {})) {
        const mine=doc.paths?.[path]?.[method];
        if (!object(op) || !object(mine)) continue;
        rename(op.requestBody,mine.requestBody);
        for (const [status,response] of Object.entries(op.responses ?? {})) rename(response,mine.responses?.[status]);
    }
    return out;
}

// A refinement that overrides a correction is kept only with the reason and
// evidence a correction itself needs: `overrides` (the correction ids),
// `reason`, and `evidence` in the corrections.json form (a recording with
// operation, wire and rows, or a document with source, pointer and quote).
export function justificationProblems(refinement) {
    const out=[];
    const ids=refinement.overrides;
    if (!Array.isArray(ids) || !ids.length || !ids.every(isText)) out.push("names no overridden correction in `overrides`");
    if (!isText(refinement.reason)) out.push("gives no `reason`");
    const evidence=refinement.evidence;
    if (!Array.isArray(evidence) || !evidence.length) out.push("cites no `evidence`");
    else evidence.forEach((e,i)=>{
        if (e?.kind==="recording") {
            if (!isText(e.operation) || !isText(e.wire) || !Array.isArray(e.rows) || !e.rows.length || !e.rows.every(isText)) {
                out.push("evidence "+i+" (recording) needs operation, wire and rows");
            }
        } else if (e?.kind==="document") {
            if (!isText(e.source) || !isText(e.pointer) || e.quote===undefined) out.push("evidence "+i+" (document) needs source, pointer and quote");
        } else out.push("evidence "+i+" is neither a recording nor a document");
    });
    return out;
}

// Every override must come from a refinement that carries its justification
// and names the corrections it overrides. Returns messages, empty when the
// SDK document follows every correction it does not justify departing from.
export function overrideFindings({overrides,refinements,correctionIds}) {
    const out=[];
    const seen=new Set();
    for (const o of overrides) {
        const at=[o.target,o.pointer].filter(Boolean);
        const owners=refinements.map((r,i)=>({r,i})).filter(({r})=>r.op!=="order" && at.some(p=>overlaps(r.path,p)));
        const why=o.operation+" "+o.wire+" (correction "+o.correction+")";
        if (!owners.length) {
            const key="none "+o.target;
            if (!seen.has(key)) { seen.add(key); out.push("The SDK document departs from "+why+" at "+o.target+" and no refinement there explains it"); }
            continue;
        }
        const justified=owners.filter(({r})=>!justificationProblems(r).length && r.overrides.includes(o.correction));
        if (justified.length) continue;
        for (const {r,i} of owners) {
            const key=i+" "+o.correction;
            if (seen.has(key)) continue;
            seen.add(key);
            const problems=justificationProblems(r);
            const missing=[o.correction];
            out.push("Refinement #"+i+" ("+r.op+" "+r.path+") overrides "+why+" but "+
                (problems.length?problems.join(", "):"does not name "+missing.join(", ")+" in `overrides`"));
        }
    }
    refinements.forEach((r,i)=>{
        if (r.overrides===undefined && r.reason===undefined && r.evidence===undefined) return;
        for (const p of justificationProblems(r)) out.push("Refinement #"+i+" ("+r.op+" "+r.path+") "+p);
        for (const id of r.overrides ?? []) if (!correctionIds.has(id)) out.push("Refinement #"+i+" overrides unknown correction "+id);
    });
    return out;
}

// The model:check gate over the committed files.
export function refinementFindings(root=ROOT) {
    const {input,capture,proposal,findings}=loadProposal(root);
    if (!proposal) return ["The corrections do not apply: "+(findings??[]).map(String).join("; ")];
    const corrections=input.corrections.corrections;
    const base=buildSdkSpec(proposal,input.names);
    const {refinements}=readRefinements(root);
    const doc=applyRefinements(base,refinements);
    const overrides=correctionOverrides({capture:capture.doc,proposal,corrections,base,doc});
    return overrideFindings({overrides,refinements,correctionIds:new Set(corrections.map(c=>c.id))});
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
