import {isDeepStrictEqual as equal} from "node:util";
import {retained,absence,masked} from "./retained.mjs";

const success=row=>row.status>=200 && row.status<300;
const identifier=value=>typeof value==="string" && /^[a-f0-9]{24}$/i.test(value);

const mentions=(request,id)=>new RegExp("\\b"+id+"\\b").test(JSON.stringify(request));
const firstIds=new WeakMap();
function newlySeen({run,index},id) {
    if(!firstIds.has(run)) {
        const seen=new Map();
        for(const [i,row] of run.rows.entries()) {
            const text=JSON.stringify([row.request,row.response]);
            for(const [value] of text.matchAll(/\b[a-f0-9]{24}\b/ig))if(!seen.has(value))seen.set(value,i);
        }
        firstIds.set(run,seen);
    }
    return firstIds.get(run).get(id)===index;
}

// A synthetic ID relates two rows inside one file only. It cannot
// establish an echo of a particular unmasked request value.
const reserved=Symbol("counter");
function ordered(first,last,id,mode) {
    const {record,run,row,index}=first;
    const allowed=mode===reserved?["heldOut","other"]:["derive","timing"];
    if(record!==last.record || run!==last.run || !allowed.includes(record.pool) ||
        !identifier(id) || index>=last.index || run.rows[index]!==row || run.rows[last.index]!==last.row)return false;
    for(const key of ["settings","role","plan","tokenType","region"])if(row[key]!==last.row[key])return false;
    for(let i=index+1;i<last.index;i++) {
        const event=run.rows[i];
        if(event.method==="GET")continue;
        if(!event.request || mentions(event.request,id))return false;
    }
    return true;
}

function read(obs,id,path,resource) {
    const {row}=obs,view=retained(obs);
    return row.operationId===resource.operations.get && row.method==="GET" && success(row) &&
        row.request?.path===path && row.response?.id===id && view.responseBody==="retained" &&
        !view.mode.uncited && !view.mode.rewritten;
}

export function creation(add,after,resource,mode) {
    const {row}=add,id=row.response?.id,view=retained(add);
    if(row.operationId!==resource.operations.create || row.method!=="POST" || !success(row) ||
        view.responseBody!=="retained" || !absence(view,"body",["id"],row.request?.body) ||
        !ordered(add,after,id,mode) || mentions(row.request,id) || !newlySeen(add,id))return false;
    return read(after,id,row.request.path+"/"+id,resource);
}

function lookup(obj,path) {
    for(const key of path.split(".")) {
        if(!obj || !Object.hasOwn(obj,key))return;
        obj=obj[key];
    }
    return obj;
}

function instant(value) {
    if(typeof value!=="string")return;
    const parts=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d+))?Z$/.exec(value);
    if(!parts)return;
    const time=Date.parse(parts[1]+"Z");
    if(Number.isFinite(time) && new Date(time).toISOString().slice(0,19)===parts[1]) {
        return parts[1]+"."+(parts[2]??"").replace(/0+$/,"");
    }
}

export function echo(add,after,{from,to},resource,mode) {
    if(!creation(add,after,resource,mode))return;
    const sent=lookup(add.row.request,from);
    if(typeof sent!=="string" || !sent.trim() || masked(sent) || identifier(sent))return;
    const values=[add,after].map(obs=>lookup(obs.row.response,to));
    if(values.some(v=>v===undefined || masked(v)))return;
    if(["body.name","body.description"].includes(from) && from==="body."+to) {
        return values.every(v=>v===sent);
    }
    if(!["body.start","body.end"].includes(from) || to!=="timeInterval."+from.slice(5))return;
    const expected=instant(sent);
    if(expected!==undefined)return values.every(v=>instant(v)===expected);
}

export function clearance(before,update,after,rule,resource,mode) {
    const {row}=update,id=before.row.response?.id,path=row.request?.path;
    const {field,onOmit}=rule,view=retained(update);
    if(row.operationId!==resource.operations.update || row.method!=="PUT" || !success(row) ||
        !path?.endsWith("/"+id) || !ordered(before,update,id,mode) || !ordered(update,after,id,mode) ||
        !read(before,id,path,resource) || !read(after,id,path,resource) ||
        !absence(view,"body",[field],row.request.body))return;
    // Project writes use isPublic while reads return public. Check both
    // spellings against the recorder before treating visibility as omitted.
    if(field==="public" && !absence(view,"body",["isPublic"],row.request.body))return;
    // On tasks and entries these flags can describe the parent project.
    // Compare only state that directly describes the updated resource.
    const prior=before.row.response,state=row.entity;
    if(["project","client","tag"].includes(resource.resource) && typeof prior.archived==="boolean" &&
        typeof state?.archived==="boolean" && state.archived!==prior.archived)return;
    if(resource.resource==="project" && typeof prior.public==="boolean" && state?.visibility &&
        state.visibility!==(prior.public?"public":"private"))return;
    const a=before.row.response[field],b=after.row.response[field];
    if(a==null || b===undefined || masked(a) || masked(b))return;
    // The recorder projects only selected members of objects and arrays.
    // In particular it drops custom field values and maps non-arrays to null.
    if(typeof a==="object" || (b!==null && typeof b==="object"))return;
    if(onOmit==="kept")return equal(a,b);
    if(onOmit==="cleared")return b===null;
    if(onOmit!=="reset" || equal(a,b) && equal(rule.to,b))return;
    return equal(rule.to,b);
}

export function decision(claim,{before,write,after},resource,audit=false) {
    if(!after)return;
    const mode=audit?reserved:undefined,value=claim.value;
    if(claim.family==="clears" && before)return clearance(before,write,after,value,resource,mode);
    if(claim.family==="effect" && !before) {
        if(value.rule==="generated" && value.to==="id")return creation(write,after,resource,mode)||undefined;
        if(value.rule==="echo")return echo(write,after,value,resource,mode);
    }
}
