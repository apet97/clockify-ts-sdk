import { observations } from "./contrast.mjs";
import { contextOf } from "./context.mjs";
import { observe,support } from "./outcomes.mjs";
import { absence,retained,customList,redactedSetting,emptyEntriesOnly } from "./retained.mjs";

const accepted=["derive","timing","interrupted"];

// Visit object parents, including every element of a heterogeneous list.
// A child of a missing or null parent is not itself an absent field.
function visit(value,path,trail,fn) {
    if(Array.isArray(value)) {
        for(const item of value)visit(item,path+"[]",[...trail,0],fn);
    } else if(value && typeof value==="object") {
        fn(value,path,trail);
        for(const [key,item] of Object.entries(value)) {
            if(!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) || /[0-9a-f]{12}/i.test(key)) {
                throw new Error("Unsupported response field name under "+path);
            }
            if(item && typeof item==="object")visit(item,path+"."+key,[...trail,key],fn);
        }
    }
}

function fresh(operation,path,key,presence) {
    return {operation,field:path+"."+key,key,presence,parents:0,present:0,absent:0,incomplete:0,
        retained:0,nulls:0,projectedNulls:0,mayHideNull:false,seen:support(),nullable:support(),complete:support(),comparable:support()};
}

// Counts describe occurrences. Support is counted by row, so 100 items
// in one reply never become 100 independent observations.
const previous=new WeakMap();
function include(bucket,obs,context) {
    if(previous.get(bucket)===obs.location)return;
    observe(bucket,obs,context);
    previous.set(bucket,obs.location);
}
function observeParent(item,parent,trail,obs,view,context) {
    const {key}=item;
    item.parents++;
    const present=Object.hasOwn(parent,key);
    const emptyOnly=emptyEntriesOnly(view,key);
    const comparable=emptyOnly?present && view.current && Array.isArray(parent[key]) && !parent[key].length:
        absence(view,"response",[...trail,key],present?{}:parent);
    if(comparable) {
        include(item.complete,obs,context);
        item.retained++;
    }
    if(!present) {
        if(emptyOnly)item.mayHideNull=true;
        if(comparable)item.absent++;
        else item.incomplete++;
        return;
    }
    item.present++;
    include(item.seen,obs,context);
    if(comparable)include(item.comparable,obs,context);
    if(redactedSetting(view,trail,parent[key]) || parent[key]===null && customList(key)) {
        item.projectedNulls++;
    } else if(parent[key]===null) {
        item.nulls++;
        include(item.nullable,obs,context);
    }
}

export function fieldScans(corpus) {
    const locations=new Map();
    // Discover first, so a field first seen on the last row still has an
    // absence count for every earlier comparable parent.
    for(const discovery of [true,false])for(const obs of observations(corpus,accepted)) {
        const {row}=obs;
        if(row.status<200 || row.status>=300)continue;
        const view=retained(obs);
        if(view.responseBody!=="retained")continue;
        const context=discovery?undefined:contextOf(obs);
        visit(row.response,"response",[],(parent,path,trail)=>{
            const address=row.operationId+":"+path;
            if(!locations.has(address))locations.set(address,{fields:new Map(),presence:support()});
            const {fields,presence}=locations.get(address);
            if(discovery) {
                for(const key of Object.keys(parent))if(!fields.has(key))fields.set(key,fresh(row.operationId,path,key,presence));
            } else {
                // All keys under this path share the same population of parents,
                // including replies where none of the keys survived projection.
                include(presence,obs,context);
                for(const field of fields.values())observeParent(field,parent,trail,obs,view,context);
            }
        });
    }
    return [...locations.values()].flatMap(({fields})=>[...fields.values()]);
}
