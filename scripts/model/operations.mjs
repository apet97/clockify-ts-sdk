import { isDeepStrictEqual as equal } from "node:util";
import parity from "../../spec/surface/operation-parity.json" with {type:"json"};
import {operationKey} from "../official-openapi-report.mjs";
import {wireForm} from "../spec/wire-form.mjs";
import {dereference,quotation} from "./sources.mjs";
import {families,validate} from "./schema.mjs";

export function routes(docs) {
    const {operations}=wireForm(docs.get("rest"));
    const ids=new Set(),actions=new Set();
    const result=parity.operations.map(({operationId,sdk,method,path})=>{
        const key=operationKey(method,path),op=operations.get(key);
        const action=sdk.replace(/^client\./,"");
        if(!op || ids.has(operationId) || actions.has(action))throw new Error("Unmatched model operation "+key);
        ids.add(operationId);
        actions.add(action);
        operations.delete(key);
        const official={method:op.wire.method,path:op.path,operationId:op.operationId,pointer:op.pointer};
        return {operationId,official,action};
    });
    if(result.length!==175 || operations.size)throw new Error("Incomplete official operation list");
    return result;
}

// The name of the documented record at each place of a reply, such as
// MembershipDtoV1 at response.memberships[]. A place without one has no name.
export function replyRecords(docs) {
    const rest=docs.get("rest");
    const open=(schema,name)=>schema?.$ref?open(dereference(rest,schema.$ref.slice(1)),schema.$ref.split("/").at(-1)):{schema,name};
    const replies=new Map(routes(docs).map(({operationId,official})=>{
        const {responses}=dereference(rest,official.pointer),success=Object.keys(responses).find(status=>status.startsWith("2"));
        return [operationId,Object.values(responses[success]?.content??{})[0]?.schema];
    }));
    return (operation,path)=>path.match(/\[\]|[^.[\]]+/g).slice(1).reduce(({schema},step)=>
        open(step==="[]"?schema?.items:schema?.properties?.[step]),open(replies.get(operation))).name;
}

// This is the documented purpose, not a claim that a particular call
// changed stored state or that a write is safe to repeat.
export function documentedEffect(method,summary) {
    const verb=summary.split(" ")[0];
    const kinds={
        GET:{read:"Get Find Download Export Generate Created Updated Deleted"},
        POST:{read:"Generate Filter Get",create:"Create Creates Add Duplicate Copy",action:"Submit Re-submit Import Assign/remove Give"},
        DELETE:{delete:"Delete Deletes Remove"},
        PUT:{update:"Update Updates Change Bulk",action:"Publish"},
        PATCH:{update:"Update Change Archive Mark Stop",action:"Generate"},
    };
    if(method==="POST" && /^Add (limited )?users?\b/i.test(summary))return "action";
    for(const [kind,verbs] of Object.entries(kinds[method]??{}))if(verbs.split(" ").includes(verb))return kind;
    throw new Error("Unclassified documented effect "+method+" "+verb);
}

export function unknown(id,family,statement,wanted) {
    return {id,family,statement,context:{},label:"unknown",evidence:[],...(wanted?{wanted}:{})};
}

const open={
    clears:"The effect of omitting fields has not been established.",
    lag:"Visibility delay after this operation is unresolved.",
    pageSize:"The server page-size limit has not been established.",
    errors:"The complete set of refusal causes is unresolved.",
    nullability:"Fields outside the recorded projections remain unknown.",
    repeatSafe:"There is no basis for an automatic repeat.",
};

export function scaffold(route,docs) {
    const {operationId,official}=route;
    const pointer=official.pointer+"/summary",quote=dereference(docs.get("rest"),pointer);
    const kind=documentedEffect(official.method,quote);
    const effect={id:operationId+".effect",family:"effect",statement:quote,value:{kind},context:{},
        label:"documented",evidence:[{kind:"document",source:"rest",pointer,quote}]};
    function claim(family) {
        if(family==="effect")return effect;
        const id=operationId+"."+family;
        const inference={id,family,context:{},label:"inferred",derivedFrom:[effect.id],evidence:[]};
        if(kind==="read" && ["clears","lag"].includes(family)) {
            return {...inference,rule:"not-applicable",value:{applicable:false},
                statement:family==="clears"?"A read has no update omissions.":"A read does not initiate a write."};
        }
        if(kind==="read" && official.method==="GET" && family==="repeatSafe") {
            return {...inference,rule:"http-method",value:{repeat:"safe"},statement:"The documented GET reads data."};
        }
        return unknown(id,family,open[family]);
    }
    return {...route,official:{...official},claims:Object.fromEntries(families.map(f=>[f,[claim(f)]]))};
}

export function checkOperation(op,route,docs) {
    validate("operation",op);
    const {claims,...identity}=op;
    if(!equal(identity,route))throw new Error("Mismatched operation "+op.operationId);
    const effect=claims.effect.find(c=>c.id===op.operationId+".effect");
    if(!effect || effect.label!=="documented" || effect.evidence.length!==1)throw new Error("Missing documented effect");
    const doc=effect.evidence[0];
    const quote=quotation(docs,doc);
    if(doc.pointer!==op.official.pointer+"/summary" || !equal(effect.value,{kind:documentedEffect(op.official.method,quote)})) {
        throw new Error("Unsupported effect for "+op.operationId);
    }
}
