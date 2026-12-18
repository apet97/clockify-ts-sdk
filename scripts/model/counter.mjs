import {isDeepStrictEqual as equal} from "node:util";
import {families} from "./schema.mjs";
import {canonical} from "../spec/schema.mjs";
import {contextOf,applies} from "./context.mjs";
import {retained,absence} from "./retained.mjs";
import {members} from "./observed.mjs";
import {outcome} from "./outcomes.mjs";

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
            if(item[key]===null) {
                if(["customFields","customFieldValues"].includes(key))continue;
                if(c.value.nullable==="no")return false;
                supported=true;
            } else if(c.value.nullable==="no")supported=true;
        }
    }
    return supported;
}

function comparisons(claims) {
    const outcomes=new Map(),fields=[];
    for(const c of claims) {
        if(!c.value || c.label==="unknown")continue;
        if(c.subject==="outcome") {
            const {settings,...context}=c.context,key=canonical(context);
            if(!outcomes.has(key))outcomes.set(key,[]);
            outcomes.get(key).push(c);
        } else if(c.value.presence==="always" || c.value.nullable)fields.push(c);
    }
    return {outcomes,fields};
}

export function counter(byOperation) {
    const index=new Map([...byOperation].map(([op,claims])=>[op,comparisons(claims)]));
    return (obs,count)=>{
        const {row}=obs,rules=index.get(row.operationId);
        const results=new Map();
        function add(family,decision) {
            if(decision!==undefined && results.get(family)!==false)results.set(family,decision);
        }
        if(row.status!==null && (!Number.isInteger(row.status) || row.status<100 || row.status>599))throw new Error("Invalid HTTP status");
        if(rules && row.status!==null) {
            const scope=canonical(contextOf(obs));
            for(const c of rules.outcomes.get(scope)??[]) {
                if(applies(c.context,obs))add("errors",equal(outcome(row),c.value));
            }
            if(row.status>=200 && row.status<300) {
                const view=retained(obs);
                if(view.responseBody==="retained")for(const c of rules.fields) {
                    if(applies(c.context,obs))add("nullability",fieldResult(obs,view,c));
                }
            }
        }
        for(const family of families) {
            const decision=results.get(family);
            count(decision===undefined?"unsupported":decision?"supports":"contradicts",family);
        }
    };
}
