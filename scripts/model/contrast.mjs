import { isDeepStrictEqual as equal } from "node:util";
import { canonical } from "../spec/schema.mjs";
import { retained,masked } from "./retained.mjs";
import { settings,contextOf } from "./context.mjs";

export function* observations(corpus,pools) {
    for(const {record,run} of corpus.runs(pools)) {
        for (const [index,row] of run.rows.entries()) {
            yield {record,run,index,row,location:record.cassette+"#rows/"+index};
        }
    }
}
export const subject=obs=>canonical([obs.row.operationId,contextOf(obs)]);

function onlyDifference(a,b) {
    if(Object.keys(a).length!==Object.keys(b).length)return;
    let name;
    for (const key of Object.keys(a)) {
        if(!Object.hasOwn(b,key))return;
        if(equal(a[key],b[key]))continue;
        if(name || [a[key],b[key]].some(v=>masked(v) || typeof v==="object" && v!==null))return;
        name=key;
    }
    return name;
}

function control(obs) {
    const {row,record}=obs;
    if(!["derive","timing"].includes(record.pool) || !row.request || row.status==null)return;
    const {mode}=retained(obs);
    if(mode.uncited || mode.rewritten)return;
    return canonical([subject(obs),row.method,row.path,row.request,
        row.observed==="owner-created-target",record.workspaceIdSha256]);
}

// A change in more than one setting, in the request or in the recorded
// fixture cannot isolate the effect of an individual setting.
// Recheck a selected index witness. Only contrasts() has the other
// observations needed to detect noisy controls.
export function contrast(left,right) {
    const a=control(left);
    if(!a || a!==control(right) || left.row.status===right.row.status)return;
    return onlyDifference(settings(left),settings(right));
}

// Store a witness in each direction. A conflicting outcome under the
// very same controls is a poor basis for attributing it to one switch.
export function contrasts(corpus) {
    const groups=new Map(),values=new WeakMap(),index=new Map();
    for(const obs of observations(corpus,["derive","timing"])) {
        const key=control(obs);
        if(!key)continue;
        if(!groups.has(key))groups.set(key,new Map());
        const group=groups.get(key),named=settings(obs);
        if(!values.has(named))values.set(named,canonical(named));
        const signature=values.get(named);
        if(!group.has(signature))group.set(signature,obs);
        else {
            const previous=group.get(signature);
            if(!previous || previous.row.status!==obs.row.status)group.set(signature,null);
            else if(obs.location<previous.location)group.set(signature,obs);
        }
    }
    function record(key,name,left,right) {
        if(!index.has(key))index.set(key,new Map());
        const conditions=index.get(key);
        if(!conditions.has(name))conditions.set(name,new Map());
        const byValue=conditions.get(name);
        const value=settings(left)[name];
        const previous=byValue.get(value);
        if(!previous || left.location<previous[0] || left.location===previous[0] && right.location<previous[1]) {
            byValue.set(value,[left.location,right.location]);
        }
    }
    for(const group of groups.values()) {
        if(group.size<2)continue;
        const variants=[...group.values()].filter(Boolean);
        for(const [i,a] of variants.entries())for(let j=i+1;j<variants.length;j++) {
            const b=variants[j];
            if(a.row.status===b.row.status)continue;
            const name=onlyDifference(settings(a),settings(b));
            if(!name)continue;
            const key=subject(a);
            record(key,name,a,b);
            record(key,name,b,a);
        }
    }
    return index;
}
