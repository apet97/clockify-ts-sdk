import {isDeepStrictEqual as equal} from "node:util";
import {contextOf,applies,checkContext,settings} from "./context.mjs";
import {contrast} from "./contrast.mjs";
import {outcome} from "./outcomes.mjs";
import {retained,customList} from "./retained.mjs";

export function members(row,field) {
    let items=[row.response];
    for(const part of field.slice("response".length).match(/\[\]|\.[^.\[]+/g)??[]) {
        if(part==="[]")items=items.flatMap(x=>Array.isArray(x)?x:[]);
        else items=items.filter(x=>x && typeof x==="object" && !Array.isArray(x) &&
            Object.hasOwn(x,part.slice(1))).map(x=>x[part.slice(1)]);
    }
    return items;
}

export function single(operation,c,obs,value) {
    const {row,record}=obs;
    if(!applies(c.context,obs) || row.status==null)return false;
    if(c.id==="rest.error.numeric-code") {
        return !operation && row.status>=400 && Number.isInteger(row.response?.code) &&
            !Array.isArray(row.response) && equal(value,{bodyCode:"number"});
    }
    if(operation!==row.operationId)return false;
    if(c.subject==="nullable") {
        return row.status>=200 && row.status<300 && retained(obs).responseBody==="retained" &&
            !customList(c.field.split(".").at(-1)) && equal(value,{field:c.field,nullable:"yes"}) &&
            members(row,c.field).includes(null);
    }
    const {settings:conditions,...context}=c.context;
    if(!equal(context,contextOf(obs)))return false;
    if(c.subject==="outcome")return equal(value,outcome(row));
    if(c.subject==="message")return record.feature==="scopes" && row.status>=400 &&
        typeof row.message==="string" && equal(value,{template:row.message});
    return false;
}

export function constrained(c,value,accept) {
    if(!accept(value))throw new Error(c.id+" disagrees with observation");
    let alternative;
    if(value.status)alternative={...value,status:value.status===200?201:200};
    else if(value.bodyCode)alternative={code:501};
    else if(value.template)alternative={template:value.template+" other"};
    else if(value.nullable)alternative={...value,nullable:"no"};
    else if(value.onOmit)alternative={field:value.field,onOmit:value.onOmit==="kept"?"cleared":"kept"};
    else if(value.rule==="filter")alternative={...value,match:value.match==="equal"?"contains":"equal"};
    else if(value.to)alternative={...value,to:value.to==="name"?"id":"name"};
    if(!alternative || accept(alternative))throw new Error("Evidence does not constrain "+c.id);
    if(Object.hasOwn(value,"code") && accept({...value,code:value.code===501?502:501})) {
        throw new Error("Evidence does not constrain code for "+c.id);
    }
}

export function checkScan(c,{scan,counts}) {
    if(!scan.rows)throw new Error("Empty scan "+c.id);
    const {presence,nullable,applied}=c.value;
    if(presence==="always" && counts.retained>0 && counts.present>0 && counts.incomplete===0 && counts.absent===0)return;
    if(nullable==="no" && counts.retained>0 && counts.present>0 && counts.nulls===0 && counts.projectedNulls===0)return;
    if(applied==="no" && counts.absent===scan.rows && counts.eligible===counts.absent+counts.incomplete &&
        counts.contradictions===0)return;
    throw new Error(c.id+" incomplete scan or counterexample");
}

export function verifyFact(c,expected,model) {
    const {corpus,names}=model;
    if(c.context.settings) {
        const [left,right]=(expected.proof??[]).map(loc=>corpus.cite(loc,"sequence"));
        const key=left && right && contrast(left,right);
        if(!key || left.row.operationId!==expected.operation ||
            !equal(c.context.settings,{[key]:settings(left)[key]}) || !applies(c.context,left)) {
            throw new Error("No matching contrast for "+c.id);
        }
    }
    if(c.rule==="no-counter-example")checkScan(c,expected);
    if(c.label==="observed")for(const alternative of c.conflict??[c]) {
        const refs=alternative.evidence.filter(e=>e.kind==="recording").flatMap(e=>e.rows);
        if(refs.length!==1)throw new Error("Expected one deciding row for "+c.id);
        // Developer-workspace add-on outcomes come from the scope recording; developer matrix rows are API-key outcomes.
        const purpose=c.context.environment==="developer" && c.context.tokenType==="addon"?"addon-outcome":c.subject==="outcome"?"outcome":
            c.subject==="nullable"?"presence":"single";
        const obs=corpus.cite(refs[0],purpose);
        checkContext(c.context,names,obs);
        constrained(c,alternative.value,v=>single(expected.operation,c,obs,v));
        if(c.subject==="message") {
            const changed={...obs,row:{...obs.row,message:obs.row.message+" (changed)"}};
            if(single(expected.operation,c,changed,alternative.value))throw new Error("Message not constrained "+c.id);
        }
    }
    if(!equal(c,expected.claim))throw new Error(c.id+" disagrees with the independent scan");
    return expected;
}
