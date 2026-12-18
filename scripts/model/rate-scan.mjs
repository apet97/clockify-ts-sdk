import {isDeepStrictEqual as equal} from "node:util";
import {observations} from "./contrast.mjs";
import {applies,conflictingBaseline} from "./context.mjs";
import {retained} from "./retained.mjs";
import {observe,support,recording} from "./outcomes.mjs";

function holder(read,user,field) {
    const response=read.response;
    if(!response)return;
    const matches=user?response.memberships?.filter(x=>x?.userId===user):[response];
    if(matches?.length!==1)return;
    const rate=matches[0][field];
    if(rate===null)return null;
    if(Number.isSafeInteger(rate?.amount))return rate.amount;
}

function nearby(event,dir,get,path,user,field) {
    const {index,run,row}=event;
    for(let i=index+dir;i>=0 && i<run.rows.length;i+=dir) {
        const r=run.rows[i];
        if(r.request?.path===row.request.path)return;
        // The bulk membership endpoint can change the same rate or replace
        // its holder without touching the per-user rate endpoint.
        if(user && r.method!=="GET" && r.request?.path===path+"/memberships")return;
        if(r.request?.path!==path)continue;
        if(r.method!=="GET") {
            const view=retained({...event,row:r,index:i});
            if(!user || !["PUT","PATCH"].includes(r.method) || view.requestBody!=="retained" ||
                r.request.body?.memberships!==undefined)return;
            continue;
        }
        if(r.status!==200 || r.operationId!==get.operationId ||
            !["role","settings","plan","tokenType","region"].every(k=>r[k]===row[k]))continue;
        if(r.response?.id!==row.response.id || retained({...event,row:r,index:i}).responseBody!=="retained")return;
        const amount=holder(r,user,field);
        if(amount!==undefined)return {amount,index:i};
        // Keep the nearest baseline. A later partial GET may lack the
        // holder, so continue forward until a read exposes the amount.
        if(dir<0)return;
    }
}

function witness(event,get,field,member,independent) {
    const {row,record,index}=event,view=retained(event);
    if(view.requestBody!=="retained" || view.responseBody!=="retained" ||
        row.method!=="PUT" || row.status!==200 || !row.response?.id)return;
    const path=row.request.path.split("/");
    const suffix=path.pop();
    if(suffix!==(field==="hourlyRate"?"hourly-rate":"cost-rate"))return;
    const user=member?path.pop():undefined;
    if(member && (!user || path.pop()!=="users") || path.at(-1)!==row.response.id)return;
    const amount=row.request.body?.amount;
    if(!Number.isSafeInteger(amount) || amount<=0)return;
    const before=nearby(event,-1,get,path.join("/"),user,field);
    if(!before || before.amount===amount)return;
    if(conflictingBaseline(member?"project":"task",event.run.rows[before.index].response,row.entity))return;
    const after=independent?nearby(event,1,get,path.join("/"),user,field):undefined;
    if(independent && !after)return;
    const reply=holder(row,user,field);
    if(reply===undefined)return;
    if(reply!==amount || after && after.amount!==amount)return false;
    const indices=after?[before.index,index,after.index]:[before.index,index];
    return recording(...indices.map(i=>record.cassette+"#rows/"+i));
}

export function rateDecision(event,resource,claim) {
    const field=claim.value.to.includes("hourlyRate")?"hourlyRate":"costRate";
    const proof=witness(event,{operationId:resource.operations.get},field,
        claim.value.to.startsWith("memberships"),claim.subject==="identity");
    return proof===undefined?undefined:Boolean(proof);
}

export function rateCheck(corpus,op,get,claim) {
    const member=op.action.startsWith("projects.");
    const field=op.action.endsWith("CostRate")?"costRate":"hourlyRate";
    const value={rule:"echo",from:"body.amount",to:(member?"memberships[].":"")+field+".amount"};
    const independent=claim.subject==="identity";
    const allowed=["projects.updateUserHourlyRate","projects.updateUserCostRate","tasks.updateBillableRate","tasks.updateCostRate"];
    if(!allowed.includes(op.action) || !equal(value,claim.value) || claim.label!=="observed" || claim.family!=="effect" ||
        !independent && claim.subject!=="echo" || !equal(claim.context.request?.body?.since,{$exists:false}) ||
        get.action!==(member?"projects.get":"tasks.get"))throw new Error("Invalid rate rule "+claim.id);
    const scan=support(),counts={checked:0,incomplete:0,contradictions:0};
    let cited=false;
    for(const event of observations(corpus,["derive","timing"])) {
        if(event.row.operationId!==op.operationId || !applies(claim.context,event))continue;
        const proof=witness(event,get,field,member,independent);
        if(proof===undefined){counts.incomplete++;continue;}
        counts.checked++;
        if(!proof){counts.contradictions++;continue;}
        observe(scan,event);
        if(equal(claim.evidence,[proof]))cited=true;
    }
    if(!cited || counts.contradictions)throw new Error("Unsupported rate claim "+claim.id);
    return {claim,operation:op.operationId,scan,counts};
}
