// Reviewed corrections to Clockify's public document, and the proposed
// contract they produce. Generators call these functions with checked
// inputs and receive file contents in memory; nothing here writes files.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../official-openapi-report.mjs";
import { sha256Hex } from "../live/live-evidence-attestation.mjs";
import { loadCapture } from "./official.mjs";
import { PatchError, applyOperation, formatPointer, get, parsePointer } from "./patch.mjs";
import { reapply } from "./patch-oracle.mjs";
import { canonical } from "./schema.mjs";

export const INPUTS={
    corrections:"spec/model/corrections.json",
    names:"spec/model/sdk-names.json",
    exemptions:"spec/model/exemptions.json",
};

export const LISTS=["corrections","deviations","regularities","upstream","prose"];
const DISPOSITION={corrections:"correction",deviations:"deviation",regularities:"regularity",upstream:"upstream",prose:"prose"};

// One failed rule. `ran:false` marks a check that could not run, which is
// reported apart from a check that ran and found a fault.
export class Finding {
    constructor({check,id,rule,source,pointer,message,next,ran=true}) {
        Object.assign(this,{check,id,rule,source,pointer,message,next,ran});
    }
    toString() {
        return [this.check,this.ran?"failed":"could not run",this.id?"["+this.id+"]":"",this.rule+":",this.message,
            this.pointer?"at "+this.pointer:"","in "+this.source+".","Next: "+this.next].filter(Boolean).join(" ");
    }
}

export function readInputs(root=ROOT) {
    const read=name=>JSON.parse(readFileSync(resolve(root,INPUTS[name]),"utf8"));
    return {corrections:read("corrections"),names:read("names"),exemptions:read("exemptions")};
}

const ID=/^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isText=v=>typeof v==="string" && v.trim().length>0;

// Structural rules every entry meets before any patch is applied.
export function entryFindings(input,source=INPUTS.corrections) {
    const out=[];
    const fail=(id,rule,message,next,pointer)=>out.push(new Finding({check:"S1",id,rule,source,pointer,message,next}));
    const seen=new Set();
    for (const list of LISTS) {
        const entries=input[list];
        if (!Array.isArray(entries)) { fail(undefined,"schema","Missing list "+list,"Add the list, even when empty."); continue; }
        const ids=entries.map(e=>e?.id);
        if (canonical(ids)!==canonical([...ids].sort())) fail(undefined,"order","Entries of "+list+" are not sorted by id",
            "Sort the entries by id; that order is the application order.");
        for (const entry of entries) {
            const id=entry?.id;
            if (!isText(id) || !ID.test(id)) { fail(id,"schema","An entry needs a stable kebab-case id","Give the entry an id."); continue; }
            if (seen.has(id)) fail(id,"schema","Repeated id","Make every id unique across all lists.");
            seen.add(id);
            if (entry.disposition!==DISPOSITION[list]) fail(id,"schema","Disposition "+entry.disposition+" does not belong in "+list,
                "Move the entry or correct its disposition.");
            for (const key of ["title","reason"]) if (!isText(entry[key])) fail(id,"schema","Missing "+key,"Write the "+key+".");
            if (!Array.isArray(entry.claims)) fail(id,"schema","Missing claims list","List the claim IDs, or [] with evidence.");
            if (!Array.isArray(entry.operations) || !entry.operations.length || !entry.operations.every(isText)) {
                fail(id,"schema","Missing official operations","Name every official operation ID the entry concerns.");
            }
            if (list==="corrections" && (!Array.isArray(entry.patch) || !entry.patch.length)) {
                fail(id,"schema","A correction needs a patch","Write the RFC 6902 patch with its tests.");
            }
            if (entry.patch!==undefined && !Array.isArray(entry.patch)) fail(id,"schema","A patch is an array","Fix the patch.");
        }
    }
    return out;
}

const within=(path,ancestor)=>path===ancestor || path.startsWith(ancestor+"/");
const parent=pointer=>formatPointer(parsePointer(pointer).slice(0,-1));
const last=pointer=>parsePointer(pointer).at(-1);

// Preconditions of one entry, judged against the document as it stands just
// before each operation: tested values before a change, identity of every
// array element passed by position, and absence before an insertion.
function preconditionFindings(entry,doc,source) {
    const out=[];
    const tests=[];
    const fail=(rule,message,next,pointer)=>out.push(new Finding({check:"S1",id:entry.id,rule,source,pointer,message,next}));
    const tested=(pointer)=>tests.some(t=>within(pointer,t.path));
    const identity=(element,mutated)=>{
        if (tests.some(t=>within(element,t.path))) return true;
        const named=["name","in"].every(k=>tests.some(t=>t.path===element+"/"+k));
        // A parameter is identified by name and location. Other array
        // elements have no such key, so their whole value must be tested.
        return /\/parameters\/\d+$/.test(element) && named && mutated;
    };
    const indexes=(pointer,mutated)=>{
        let node=doc;
        const parts=parsePointer(pointer);
        for (let i=0;i<parts.length;i++) {
            if (Array.isArray(node)) {
                const element=formatPointer(parts.slice(0,i+1));
                if (parts[i]!=="-" && !identity(element,mutated)) {
                    const param=/\/parameters\/\d+$/.test(element);
                    fail("index-identity",(param?"No test of the name and location":"No test of the element")+" at "+element+
                        " before addressing it by position",param?"Test "+element+"/name and "+element+"/in first.":
                        "Test the element or its array first.",pointer);
                    return;
                }
            }
            if (node===null || typeof node!=="object" || !Object.hasOwn(node,parts[i])) return;
            node=node[parts[i]];
        }
    };
    const removal=pointer=>{
        if (!tested(pointer)) fail("untested-change","No test of the current value before changing "+pointer,
            "Add a test of the official value at "+pointer+".",pointer);
        indexes(pointer,true);
    };
    const insertion=(pointer,value)=>{
        const at=parent(pointer);
        const covering=[...tests].reverse().find(t=>within(at,t.path));
        let list;
        try { list=get(doc,at); } catch { list=undefined; }
        // A new parameter: every existing one is identified by name and
        // location, and none has the new name in the same location.
        if (!covering && /\/parameters$/.test(at) && Array.isArray(list)) {
            const named=list.every((_,j)=>["name","in"].every(k=>tests.some(t=>t.path===at+"/"+j+"/"+k)));
            if (!named) {
                fail("untested-insertion","Not every parameter of "+at+" is identified before inserting at "+pointer,
                    "Test name and in of each existing parameter.",pointer);
            } else if (list.some(p=>p?.name===value?.name && p?.in===value?.in)) {
                fail("not-absent","A parameter "+value?.name+" in "+value?.in+" already exists at "+at,
                    "Use replace with a test of the current value.",pointer);
            }
            if (parsePointer(pointer).at(-1)!=="-") fail("index-identity","Insert a new parameter with /-, not by position",
                "Append the parameter at "+at+"/-.",pointer);
            return;
        }
        if (!covering) {
            fail("untested-insertion","No test of the enclosing value before inserting at "+pointer,
                "Test the whole value at "+at+" to fix its identity and show the key is absent.",pointer);
        } else {
            let value;
            try { value=get(doc,at); } catch { value=undefined; }
            if (value!==undefined && !Array.isArray(value) && Object.hasOwn(value,last(pointer))) {
                fail("not-absent","The key inserted at "+pointer+" already exists","Use replace with a test of the current value.",pointer);
            }
        }
        indexes(pointer,true);
    };
    for (const [i,op] of (entry.patch??[]).entries()) {
        try {
            // A test only reads. The change that follows needs the identity.
            if (op.op==="test") tests.push(op);
            else if (op.op==="replace" || op.op==="remove") removal(op.path);
            else if (op.op==="add") insertion(op.path,op.value);
            else if (op.op==="move") { removal(op.from); insertion(op.path,get(doc,op.from)); }
            else if (op.op==="copy") { indexes(op.from,false); insertion(op.path,get(doc,op.from)); }
            applyOperation(doc,op,i);
        } catch (error) {
            if (!(error instanceof PatchError)) throw error;
            const next={"stale-test":"The official document changed here: reconcile the correction with the capture.",
                "invalid-pointer":"Fix the pointer syntax.","missing":"The path does not exist in the capture; check the pointer.",
                "invalid-operation":"Fix the operation."}[error.rule] ?? "Fix the patch.";
            fail(error.rule,error.message+" (operation "+i+")",next,error.pointer ?? op.path);
            return {out,failed:true};
        }
    }
    return {out,failed:false};
}

function touched(entry) {
    const mutated=[],read=[];
    for (const op of entry.patch??[]) {
        if (op.op==="test") read.push(op.path);
        else {
            mutated.push(op.path);
            if (op.op==="move") mutated.push(op.from);
            if (op.op==="copy") read.push(op.from);
        }
    }
    return {mutated,read};
}

// S1. Applies every correction, in id order, to the exact capture.
// Returns the proposal, the exported flat patch and any findings.
export function applyCorrections(input,capture,{source=INPUTS.corrections}={}) {
    const findings=entryFindings(input,source);
    const fail=(id,rule,message,next,pointer)=>findings.push(new Finding({check:"S1",id,rule,source,pointer,message,next}));
    if (input.capture!==capture.capture.id || input.inputSha256!==capture.capture.raw.sha256 ||
        sha256Hex(capture.bytes)!==input.inputSha256) {
        fail(undefined,"input-hash","The corrections were written for "+input.capture+" ("+input.inputSha256+
            ") but the capture is "+capture.capture.id+" ("+sha256Hex(capture.bytes)+")",
            "Reconcile every correction with the new capture's delta before changing the pinned hash.");
        return {findings};
    }
    if (findings.length) return {findings};
    // Overlapping targets between entries are conflicts, whatever the order.
    const claims=new Map();
    for (const entry of input.corrections) {
        const {mutated,read}=touched(entry);
        for (const [path,kind] of [...mutated.map(p=>[p,"change"]),...read.map(p=>[p,"test"])]) {
            for (const [other,owner] of claims) {
                if (owner.id!==entry.id && (within(path,other) || within(other,path)) && (kind==="change" || owner.kind==="change")) {
                    fail(entry.id,"conflict","Overlaps "+owner.id+" at "+other,"Merge the two corrections or separate their targets.",path);
                }
            }
        }
        for (const p of mutated) if (!claims.has(p)) claims.set(p,{id:entry.id,kind:"change"});
        for (const p of read) if (!claims.has(p)) claims.set(p,{id:entry.id,kind:"test"});
    }
    if (findings.length) return {findings};
    const doc=structuredClone(capture.doc);
    const applied=[];
    for (const entry of input.corrections) {
        // Compare only the parents of the changed paths, before and after.
        let scope;
        try {
            scope=[...new Set(touched(entry).mutated.map(m=>parent(m.replace(/\/-$/,"/0"))))];
        } catch (error) {
            if (!(error instanceof PatchError)) throw error;
            fail(entry.id,error.rule,error.message,"Fix the pointer syntax.",error.pointer);
            return {findings};
        }
        const snap=()=>scope.map(p=>{ try { return canonical(get(doc,p)); } catch { return undefined; } }).join("\n");
        const before=snap();
        const {out,failed}=preconditionFindings(entry,doc,source);
        findings.push(...out);
        // A broken precondition stops before any output exists.
        if (failed || out.length) return {findings};
        if (snap()===before) fail(entry.id,"no-change","The patch changes nothing","Remove the entry or fix its patch.");
        applied.push(entry.id);
    }
    // Regularities and deviations may carry a patch for the reader. It must
    // still apply to the capture, but it never enters the proposal.
    for (const list of ["deviations","regularities"]) {
        for (const entry of input[list]) {
            if (!entry.patch) continue;
            const {out}=preconditionFindings(entry,structuredClone(capture.doc),source);
            findings.push(...out);
        }
    }
    const exported=input.corrections.flatMap(e=>e.patch);
    const proposalText=JSON.stringify(doc,null,2)+"\n";
    if (!exportedMatches(capture.bytes,exported,doc)) {
        fail(undefined,"reapply","The independent applier does not recover the proposal from the exported patch",
            "Check the applier and the export order.");
    }
    return {findings,proposal:doc,proposalText,exported,applied};
}

// Re-applies the exported patch to the raw capture with the second applier.
export function exportedMatches(captureBytes,exported,proposal) {
    try {
        return canonical(reapply(captureBytes.toString("utf8"),JSON.stringify(exported)))===canonical(proposal);
    } catch {
        return false;
    }
}

export function loadProposal(root=ROOT) {
    const input=readInputs(root);
    const capture=loadCapture(input.corrections.capture,root);
    return {input,capture,...applyCorrections(input.corrections,capture)};
}

// The wire change each correction makes, per operation use. One inventory
// over the whole proposal; each use is attributed to the correction whose
// changed paths hold it. A use no correction explains is returned apart.
export function effects(captureDoc,proposalDoc,corrections,inventory) {
    const {differences}=inventory(captureDoc,proposalDoc);
    const owners=corrections.map(entry=>({entry,paths:touched(entry).mutated.map(m=>m.replace(/\/-$/,""))}));
    const byEntry=new Map(corrections.map(e=>[e.id,[]]));
    const unexplained=[];
    for (const change of differences) {
        for (const use of change.uses) {
            const hit=owners.find(({paths})=>paths.some(m=>[use.corrected,change.pointer].some(p=>within(p,m) || within(m,p))));
            const item={operation:use.operation,wire:use.wire,pointer:change.pointer,from:use.from,to:use.to};
            if (hit) byEntry.get(hit.entry.id).push(item);
            else unexplained.push(item);
        }
    }
    return {byEntry,unexplained};
}
