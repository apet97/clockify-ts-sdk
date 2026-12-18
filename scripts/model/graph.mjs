import { isDeepStrictEqual as equal } from "node:util";
import { validate } from "./schema.mjs";
import { checkContext } from "./context.mjs";
import { canonical } from "../spec/schema.mjs";

function ensure(claim,condition,reason) {
    if(!condition)throw new Error(claim.id+": "+reason);
}
const route=op=>op?.official.path.replace(/\/\{[^}]+\}$/,"").replace(/\{[^}]+\}/g,"{}");
const read=op=>["GET","HEAD"].includes(op?.official.method);
const universal=value=>value?.nullable==="no" || ["always","never"].includes(value?.presence) || value?.applied==="no";

function inference({op,claim:c},parents) {
    const {rule,value}=c;
    ensure(c,parents.some(p=>p.claim.label!=="unknown"),"Only unknown parents");
    const hasRead=parents.some(p=>p.op===op && p.claim.family==="effect" && p.claim.value?.kind==="read");
    switch(rule) {
        case "not-applicable":
            ensure(c,hasRead && value.applicable===false && ["lag","clears"].includes(c.family),rule);
            break;
        case "http-method":
            ensure(c,hasRead && read(op) && value.repeat==="safe",rule);
            break;
        case "same-route-family":
            ensure(c,op && parents.every(p=>route(p.op)===route(op) && p.op!==op &&
                op.official.method===p.op.official.method && p.claim.family===c.family && equal(value,p.claim.value)),rule);
            break;
        case "message-text":
            ensure(c,value.cause && parents.some(p=>p.claim.value?.template && p.op===op &&
                p.claim.label!=="unknown" && p.claim.of===c.of),rule);
            break;
        case "no-counter-example":
            ensure(c,universal(value) && parents.some(p=>p.op===op && p.claim.label!=="unknown") && c.evidence.some(e=>e.kind==="scan" &&
                e.operation===op?.operationId && e.field===value.field),"Missing applicable scan");
            break;
        default:throw new Error(c.id+": unsupported inference");
    }
}

function checkValues(c,names) {
    checkContext(c.context,names);
    const seen=new Set(),citations=new Set();
    if(c.label==="unknown") {
        ensure(c,c.evidence.every(e=>["scan","report"].includes(e.kind)),"Unknown claim has supporting evidence");
        return;
    }
    for(const {value,evidence} of c.conflict??[c]) {
        const key=canonical(value);
        ensure(c,!seen.has(key),"Repeated alternative");
        seen.add(key);
        if(c.label==="observed") {
            ensure(c,evidence.some(e=>e.kind==="recording"),"Missing recording");
            for(const item of evidence)if(item.kind==="recording") {
                const witness=canonical(item.rows);
                ensure(c,!citations.has(witness),"Repeated citation across outcomes");
                citations.add(witness);
            }
        }
        if(c.label==="documented")ensure(c,evidence.some(e=>e.kind==="document"),"Missing document");
        if(c.subject) {
            const field={message:"template",outcome:"status",limit:"limit"}[c.subject]??c.subject;
            if(["message","outcome","limit","applied","presence","nullable","cause","status","scope"].includes(c.subject)) {
                ensure(c,Object.hasOwn(value,field),"Incorrect subject");
            }
        }
        if(c.field)ensure(c,c.field===value.field,"Mismatched field");
        if(value.when)checkContext(value.when,names);
        if(value.applied || value.template)ensure(c,c.of,"Missing of reference");
        if(value.applied==="no")ensure(c,c.label!=="observed","An observed refusal cannot establish applied no");
        if(universal(value))ensure(c,c.label!=="observed","A universal cannot be observed");
    }
}

export function graph(entries,names) {
    const index=new Map(),active=new Set(),done=new Set();
    for(const entry of entries) {
        const c=validate("claim",entry.claim);
        ensure(c,!index.has(c.id),"Duplicate claim");
        checkValues(c,names);
        index.set(c.id,entry);
    }
    function resolve(id) {
        const node=index.get(id);
        if(!node)throw new Error("Missing claim "+id);
        if(done.has(id))return node;
        const {claim:c,op}=node;
        ensure(c,!active.has(id),"Claim cycle");
        active.add(id);
        if(c.of) {
            const parent=resolve(c.of);
            ensure(c,(!parent.op || parent.op===op) && parent.claim.family===c.family,"Invalid of reference");
        }
        if(c.derivedFrom)inference(node,c.derivedFrom.map(resolve));
        active.delete(id);
        done.add(id);
        return node;
    }
    for(const id of index.keys())resolve(id);
    return index;
}
