import {isDeepStrictEqual as equal} from "node:util";
import catalog from "../../spec/surface/operation-parity.json" with {type:"json"};
import {observations} from "./contrast.mjs";
import {contextOf} from "./context.mjs";
import {observe,support,outcome,outcomeId,recording} from "./outcomes.mjs";
import {retained,masked} from "./retained.mjs";

const detailed=catalog.operations.find(op=>op.sdk==="client.reports.detailed").operationId;

function sameScope(a,b) {
    return ["settings","tokenType","region","plan"].every(key=>a[key]===b[key]);
}

function search(event,index,op) {
    const row=event.run.rows[index],request=row?.request,query=request?.query;
    if(!query || row.operationId!==op.list || row.method!=="GET" || row.status!==200 ||
        !sameScope(event.row,row) || row.role!=="owner" || request.path!==event.row.request.path ||
        row.lastPage!==true || !Array.isArray(row.response) || !/^zz-sdk-test-[a-z0-9-]+$/i.test(query.description) ||
        Object.keys(query).some(key=>!["description","page-size","page"].includes(key)) ||
        Number(query.page??1)!==1 || !/^[1-9]\d*$/.test(query["page-size"]) ||
        row.response.length>Number(query["page-size"]))return;
    const view=retained({...event,row,index});
    if(!view.current || view.mode.uncited || view.mode.rewritten || view.responseBody!=="retained")return;
    return row;
}

// A short list filtered by prefix is meaningful only if an earlier
// successful write with a longer marker actually appeared in such a list.
function control(event,op) {
    const {run,index}=event;
    for(let i=index-2;i>0;i--) {
        const read=search(event,i,op);
        if(!read?.response.length)continue;
        const {description:q}=read.request.query;
        for(const item of read.response) {
            if(!item?.id || !item.userId || !read.request.path.endsWith("/"+item.userId+"/time-entries") ||
                !item.description?.startsWith(q) || item.description===q)continue;
            const j=run.rows.findIndex((r,pos)=>pos<i && [op.create,op.other].includes(r.operationId) &&
                sameScope(read,r) && r.method==="POST" && r.status===201 && r.response?.id===item.id &&
                r.request?.body?.description===item.description && r.response.userId===item.userId);
            if(j>=0 && retained({...event,row:run.rows[j],index:j}).requestBody==="retained")return [j,i];
        }
    }
}

function classify(event,op) {
    const {run,row,index}=event,marker=row.request?.body?.description;
    if(!marker || masked(marker) || retained(event).requestBody!=="retained")return;
    for(let i=index+1;i<run.rows.length;i++) {
        const r=run.rows[i];
        if(!(r.status>=200 && r.status<300))continue;
        // The detailed report is a read sent by POST. A matching entry
        // can disprove absence even when the report is incomplete.
        const items=r.method==="GET"?[r.response].flat():
            r.method==="POST" && r.operationId===detailed?r.response?.timeentries:undefined;
        if(Array.isArray(items) && items.some(item=>item?.description===marker))return "contradiction";
    }
    // A metadata-only code can expose a contradiction, but cannot prove
    // that the refusal carried a Clockify error body.
    if(!Number.isInteger(row.response?.code))return;
    const before=search(event,index-1,op),after=search(event,index+1,op);
    if(!before || !after || !equal(before.request,after.request) || before.response.length ||
        after.response.length || !marker.startsWith(before.request.query.description))return;
    const controls=control(event,op);
    if(controls)return recording(...[...controls,index-1,index,index+1].map(i=>event.record.cassette+"#rows/"+i));
}

function eligible(row,op) {
    return row.operationId===op.other && row.method==="POST" && row.tokenType==="apiKey" &&
        row.status===403 && outcome(row).code===501;
}

export function refusalDecision(event,op) {
    if(!eligible(event.row,op))return;
    const result=classify(event,op);
    return result===undefined?undefined:result!=="contradiction";
}

export function refusals(corpus,op) {
    const blank=()=>({eligible:0,incomplete:0,absent:0,contradictions:0});
    const groups=new Map(),counts=blank();
    for(const event of observations(corpus,["derive","timing"])) {
        const {row}=event;
        if(!eligible(row,op))continue;
        const id=outcomeId(row.operationId,contextOf(event));
        if(!groups.has(id))groups.set(id,{operation:row.operationId,scan:support(),counts:blank()});
        const group=groups.get(id);
        const result=classify(event,op);
        const kind=!result?"incomplete":result==="contradiction"?"contradictions":"absent";
        for(const bucket of [counts,group.counts]) {
            bucket.eligible++;
            bucket[kind]++;
        }
        if(kind==="absent") {
            if(!group.scan.first || event.location<group.scan.first)group.evidence=result;
            observe(group.scan,event);
        }
    }
    for(const [id,group] of groups)if(!group.scan.rows || counts.contradictions)groups.delete(id);
    return {groups,counts};
}

export function applyAbsence(parent,child,proof) {
    if(!proof?.scan.rows || child.subject!=="applied" || child.of!==parent.id || parent.conflict ||
        parent.context.tokenType!=="apiKey" || parent.value?.status!==403 || parent.value.code!==501)return;
    const {operation}=proof;
    return {id:child.id,of:parent.id,family:"errors",subject:"applied",context:parent.context,
        statement:"No matching entry was visible after this refusal. The interval before read-back was not measured.",
        label:"inferred",value:{applied:"no"},derivedFrom:[parent.id],rule:"no-counter-example",
        evidence:[proof.evidence,{kind:"scan",operation}]};
}
