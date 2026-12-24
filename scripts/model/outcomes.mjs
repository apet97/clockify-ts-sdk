import { createHash } from "node:crypto";
import { canonical } from "../spec/schema.mjs";
import { contextOf,settings } from "./context.mjs";
import { observations,subject } from "./contrast.mjs";

// IDs depend on the named context, never a file, a role profile, the
// selected status or the order in which evidence arrived.
const tag=context=>createHash("sha256").update(canonical(context)).digest("hex").slice(0,20);
export const recording=(...rows)=>({kind:"recording",rows});
export function outcome(row) {
    const code=row.status>=400 && Number.isInteger(row.response?.code)?row.response.code:row.code;
    if(Number.isInteger(row.code) && code!==row.code)throw new Error("Inconsistent recorded error code");
    return {status:row.status,...(Number.isInteger(code)?{code}:{})};
}

export function support() {
    return {files:new Set(),days:new Set(),contexts:new Map(),pools:Object.create(null),rows:0,first:undefined};
}

// Every field of a row names the same context object, so its text is made once.
const texts=new WeakMap();
function textOf(context) {
    if(!texts.has(context))texts.set(context,canonical(context));
    return texts.get(context);
}

export function observe(scan,obs,context=contextOf(obs)) {
    const day=obs.run.recordedAt?.slice(0,10);
    if(day)scan.days.add(day);
    scan.files.add(obs.record.cassette);
    scan.contexts.set(textOf(context),context);
    if(!scan.first || obs.location<scan.first)scan.first=obs.location;
    const pool=obs.record.pool;
    scan.pools[pool]=(scan.pools[pool]??0)+1;
    scan.rows++;
}

function cite(map,key,value,location) {
    if(!map.has(key) || map.get(key).evidence[0].rows[0]>location)map.set(key,{value,evidence:[recording(location)]});
}

function add(index,obs,context,proof) {
    const {row,location}=obs;
    const key="["+JSON.stringify(row.operationId)+","+textOf(context)+"]";
    if(!index.has(key))index.set(key,{context,operation:row.operationId,proof,
        scan:support(),variants:new Map(),messages:new Map()});
    const group=index.get(key);
    observe(group.scan,obs,context);
    const value=outcome(row),kind=canonical(value);
    cite(group.variants,kind,value,location);
    if(obs.record.feature==="scopes" && row.status>=400 && row.message) {
        const text=row.message;
        cite(group.messages,text,{template:text},location);
    }
}

function alternatives(values) {
    const items=[...values.keys()].sort().map(key=>values.get(key));
    return items.length===1?items[0]:{conflict:items,evidence:[]};
}

export const outcomeId=(operation,context)=>operation+".outcome."+tag(context);

function facts({context,operation,proof,scan,variants,messages}) {
    const id=outcomeId(operation,context);
    const common={family:"errors",label:"observed",context};
    const claim={...common,id,subject:"outcome",statement:"Recorded HTTP outcomes for this context.",...alternatives(variants)};
    const containsRefusal=[...variants.values()].some(v=>v.value.status>=400);
    const claims=[claim];
    if(containsRefusal) {
        const child={...common,of:id,label:"unknown",evidence:[]};
        const statement="The response text for this refusal.";
        claims.push(messages.size && variants.size===1?
            {...common,of:id,id:id+".message",subject:"message",statement,...alternatives(messages)}:
            {...child,id:id+".message",subject:"message",statement,wanted:"Retain the refusal text with input values replaced."});
        claims.push({...child,id:id+".applied",subject:"applied",statement:"Whether a refused request changed stored state.",
            wanted:"Read back affected records after a refusal, including the full search area for a create."});
    }
    return {operation,claims,scan,proof};
}

export function recordedOutcomes(corpus,pairs) {
    const index=new Map();
    for(const obs of observations(corpus)) {
        const {row,record}=obs;
        if(record.feature==="delivery" || row.status==null)continue;
        const context=contextOf(obs);
        add(index,obs,context);
        // Keep all outcomes matching a public condition. A narrower
        // request selector would hide conflicts from its consumers.
        const conditions=pairs.get(subject(obs));
        if(!conditions)continue;
        for(const [name,values] of conditions) {
            const value=settings(obs)[name];
            if(!values.has(value))continue;
            add(index,obs,{...context,settings:{[name]:value}},values.get(value));
        }
    }
    return [...index.keys()].sort().map(key=>facts(index.get(key)));
}
