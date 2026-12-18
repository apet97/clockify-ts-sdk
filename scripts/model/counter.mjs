import {isDeepStrictEqual as equal} from "node:util";
import {families} from "./schema.mjs";
import {canonical} from "../spec/schema.mjs";
import {contextOf,applies} from "./context.mjs";
import {retained,absence,customList,redactedSetting} from "./retained.mjs";
import {members} from "./observed.mjs";
import {outcome} from "./outcomes.mjs";
import {transitionRuns,firstDecision} from "./transition-scan.mjs";
import {rateDecision} from "./rate-scan.mjs";
import {refusalDecision} from "./refusals.mjs";
import {filterControl} from "./filters.mjs";

// A contradiction takes precedence over a supporting observation. Do not
// count a missing key when the projection could have removed it.
function fieldResult(obs,view,c) {
    const p=c.field.lastIndexOf("."),key=c.field.slice(p+1),parent=c.field.slice(0,p);
    const path=c.field.slice("response".length).match(/\[\]|\.[^.\[]+/g).map(x=>x==="[]"?0:x.slice(1));
    let supported;
    for(const item of members(obs.row,parent)) {
        if(!item || typeof item!=="object" || Array.isArray(item))continue;
        if(c.subject==="presence") {
            if(Object.hasOwn(item,key))supported=true;
            else if(absence(view,"response",path,item))return false;
        } else if(Object.hasOwn(item,key)) {
            if(redactedSetting(view,path,item[key]))continue;
            if(item[key]===null) {
                if(customList(key))continue;
                if(c.value.nullable==="no")return false;
                supported=true;
            } else if(c.value.nullable==="no")supported=true;
        }
    }
    return supported;
}

function comparisons(claims) {
    const outcomes=new Map(),fields=[],writes=[];
    for(const c of claims) {
        if(!c.value || c.label==="unknown")continue;
        if(c.subject==="outcome" || c.value.applied==="no") {
            const {settings,...context}=c.context,key=canonical(context);
            if(!outcomes.has(key))outcomes.set(key,[]);
            outcomes.get(key).push(c);
        } else if(c.value.presence==="always" || c.value.nullable)fields.push(c);
        else if(c.label==="observed" && ["effect","clears"].includes(c.family))writes.push(c);
    }
    return {outcomes,fields,writes};
}

export function counter(byOperation,resources=[],mark,shared=[]) {
    const index=new Map([...byOperation].map(([op,claims])=>[op,comparisons(claims)]));
    const entries=resources.find(r=>r.resource==="timeEntry")?.operations;
    const numeric=shared.find(c=>c.id==="rest.error.numeric-code" && c.value?.bodyCode==="number");
    const cache=new WeakMap();
    function writeDecision(c,obs) {
        const {record,run,row}=obs;
        if(c.value.rule==="filter" && obs.index>0) {
            const first={record,run,row:run.rows[obs.index-1],index:obs.index-1};
            return filterControl(first,obs,row,c.value,true);
        }
        const rate=resources.find(r=>r.rates.includes(c.id));
        if(rate)return rateDecision(obs,rate,c);
        const resource=resources.find(({operations:o})=>o.create===row.operationId || o.update===row.operationId);
        if(!resource)return;
        if(!cache.has(run)) {
            const pairs=new Map();
            for(const group of transitionRuns([{record,run}],resources).values()) {
                for(const pair of group)pairs.set(pair.write.index,pair);
            }
            cache.set(run,pairs);
        }
        const pair=cache.get(run).get(obs.index);
        if(pair)return firstDecision(c,pair,resource,true)?.result;
    }
    return (obs,count)=>{
        const {row}=obs,rules=index.get(row.operationId);
        const results=new Map();
        function add(c,decision) {
            if(decision===undefined)return;
            mark?.(obs.record.pool,c,decision);
            if(results.get(c.family)!==false)results.set(c.family,decision);
        }
        if(!rules)throw new Error("Unknown recorded operation");
        if(row.status!==null && (!Number.isInteger(row.status) || row.status<100 || row.status>599))throw new Error("Invalid HTTP status");
        if(numeric && row.status>=400 && Number.isInteger(row.response?.code) && applies(numeric.context,obs))add(numeric,true);
        if(row.status!==null) {
            const scope=canonical(contextOf(obs));
            for(const c of rules.outcomes.get(scope)??[]) {
                if(!applies(c.context,obs))continue;
                if(c.subject==="outcome")add(c,equal(outcome(row),c.value));
                else if(entries)add(c,refusalDecision(obs,{...entries,other:row.operationId}));
            }
            if(row.status>=200 && row.status<300) {
                for(const c of rules.writes)if(applies(c.context,obs))add(c,writeDecision(c,obs));
                const view=retained(obs);
                if(view.responseBody==="retained")for(const c of rules.fields) {
                    if(applies(c.context,obs))add(c,fieldResult(obs,view,c));
                }
            }
        }
        for(const family of families) {
            const decision=results.get(family);
            count(decision===undefined?"unsupported":decision?"supports":"contradicts",family);
        }
    };
}

// Count each model claim once per pool. Only return family totals. A
// contradiction cannot be erased by a subsequent successful observation.
export function tally(byOperation,resources,shared=[]) {
    const results={heldOut:new Map(),other:new Map()};
    const claims=[...shared,...[...byOperation.values()].flat()];
    const compare=counter(byOperation,resources,(pool,c,value)=>{
        const seen=results[pool];
        if(seen.get(c)!==false)seen.set(c,value);
    },shared);
    function totals() {
        const output={};
        for(const [pool,seen] of Object.entries(results)) {
            const counts=output[pool]=Object.fromEntries(families.map(f=>[f,{supports:0,contradicts:0,unsupported:0}]));
            for(const c of claims) {
                const result=seen.get(c);
                counts[c.family][result===undefined?"unsupported":result?"supports":"contradicts"]++;
            }
        }
        return output;
    }
    return {compare,totals};
}
