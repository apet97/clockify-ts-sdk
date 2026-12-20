import {isDeepStrictEqual as equal} from "node:util";
import {contextOf} from "./context.mjs";
import {observe,outcome,support} from "./outcomes.mjs";

// Observed claims decided by rows of a measured recording (pool "measured")
// other than the invoice scales:
//   outcomes    one row answers an operation in a stated state, for example
//               a well-formed ID that names no record, a malformed ID, or a
//               replace update whose body omits the field it needs.
//   redelivery  Clockify's own delivery log for webhooks whose receiver
//               refused every attempt.

const MISSING_ID_STATEMENT="A well-formed ID that names no record was answered with this status and code.";
const MISSING_ID_MESSAGE="A well-formed ID that names no record was answered with this message.";
const MALFORMED_ID_STATEMENT="An ID that is not 24 hexadecimal characters was answered with this status and code.";
const MALFORMED_ID_MESSAGE="An ID that is not 24 hexadecimal characters was answered with this message.";
const OMITTED_STATEMENT="A replace update whose body omits the named field was answered with this status and code.";
const OMITTED_MESSAGE="A replace update whose body omits the named field was answered with this message.";

function cited(corpus,c,purpose) {
    const fail=reason=>{throw new Error(c.id+": "+reason);};
    if(c.label!=="observed" || c.conflict || c.evidence.length!==1 || c.evidence[0].kind!=="recording")fail("unsupported measured evidence");
    const rows=c.evidence[0].rows.map(location=>({...corpus.cite(location,purpose),location}));
    if(rows.some(o=>o.record.pool!=="measured") || new Set(rows.map(o=>o.record)).size!==1)fail("rows from more than one measured recording");
    return {rows,fail};
}

function scanned(c,rows) {
    const scan=support();
    for(const obs of rows)observe(scan,obs);
    return {claim:c,scan};
}

export function verifyMeasuredOutcome(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"outcomes");
    if(rows.length!==1)fail("expected one deciding row");
    const [obs]=rows;
    if(!op || obs.row.operationId!==op.operationId)fail("row of another operation");
    if(!equal(contextOf(obs),c.context))fail("unverified context");
    const state=c.context.state ?? {};
    const [statement,message]=typeof state.omitted==="string"?[OMITTED_STATEMENT,OMITTED_MESSAGE]:
        state.malformedId===true?[MALFORMED_ID_STATEMENT,MALFORMED_ID_MESSAGE]:[MISSING_ID_STATEMENT,MISSING_ID_MESSAGE];
    if(typeof state.omitted==="string" && Object.hasOwn(obs.row.request?.body ?? {},state.omitted))fail("the cited request sends the omitted field");
    if(c.subject==="outcome") {
        if(c.statement!==statement || !equal(c.value,outcome(obs.row)))fail("disagrees with the cited row");
    } else if(c.subject==="message") {
        if(c.statement!==message || !equal(c.value,{template:obs.row.response?.message}))fail("disagrees with the cited row");
    } else fail("unsupported measured subject");
    return scanned(c,rows);
}

// One group per delivery event, its attempts in order of Clockify's log.
export function deliveryGroups(rows) {
    const groups=new Map();
    for(const {row} of rows) {
        if(row.operationId!=="getWebhookLogs" || row.status!==200 || !Array.isArray(row.response))return;
        for(const item of row.response) {
            const at=Date.parse(item?.respondedAt);
            if(!Number.isFinite(at) || !Number.isInteger(item.statusCode) || typeof item.webhookEventStatusId!=="string")return;
            const key=row.request.path+"|"+item.webhookEventStatusId;
            if(!groups.has(key))groups.set(key,[]);
            groups.get(key).push({at,statusCode:item.statusCode});
        }
    }
    return [...groups.values()].map(list=>list.sort((a,b)=>a.at-b.at));
}

export function redeliverySummary(groups) {
    const firstGaps=groups.map(g=>g[1] && Math.round((g[1].at-g[0].at)/1000)).filter(Number.isInteger);
    return {
        rule:"redelivery",
        refusals:[...new Set(groups.flatMap(g=>g.map(a=>a.statusCode)))].sort((a,b)=>a-b),
        events:groups.length,
        attemptsAtLeast:Math.min(...groups.map(g=>g.length)),
        firstRetrySeconds:{min:Math.min(...firstGaps),max:Math.max(...firstGaps)},
        observedMinutes:Math.floor(Math.max(...groups.map(g=>g.at(-1).at-g[0].at))/60_000),
    };
}

export function redeliveryStatement(v) {
    return "Every refused delivery ("+v.refusals.join(", ")+"; 0 is no answer) was sent again: "+v.events+" events, each with at least "+
        v.attemptsAtLeast+" attempts; the second attempt came "+v.firstRetrySeconds.min+" to "+v.firstRetrySeconds.max+
        " seconds after the first; the log spans "+v.observedMinutes+" minutes.";
}

export function verifyRedelivery(corpus,c) {
    const {rows,fail}=cited(corpus,c,"redelivery");
    const groups=deliveryGroups(rows);
    if(!groups?.length || groups.some(g=>g.some(a=>a.statusCode>=200 && a.statusCode<300)))fail("not a log of refused deliveries");
    const {request,settings,state,...context}=c.context;
    if(request || settings || state || rows.some(o=>!equal(contextOf(o),context)))fail("unverified context");
    if(!equal(c.value,redeliverySummary(groups)))fail("disagrees with the cited rows");
    if(c.statement!==redeliveryStatement(c.value))fail("inconsistent statement");
    return scanned(c,rows);
}

// A clears claim from a measured recording: three consecutive rows, a read, the update without the field
// context.state.omitted names, and the same read again. value.field is the read path the write row names (readAs).
// kept: the value read after equals the value read before; cleared: it reads null or is gone; reset: it reads
// another scalar, value.to; refused: the update answered 4xx and the read did not change. Except for refused,
// the value read before must be set, so the omission is not vacuous.
const readPath=path=>path.replace(/\[(\d+)\]/g,".$1").split(".");
export function readValue(response,path) {
    const record=Array.isArray(response)?(response.length===1?response[0]:undefined):response;
    return readPath(path).reduce((value,part)=>value!==null && typeof value==="object"?value[part]:undefined,record);
}

export function omittedFrom(body,path) {
    const parts=readPath(path),last=parts.pop();
    const holder=parts.reduce((value,part)=>value!==null && typeof value==="object"?value[part]:undefined,body);
    return holder===null || typeof holder!=="object" || !Object.hasOwn(holder,last);
}

export function clearsOutcome(before,write,after,field) {
    const read=obs=>obs.row.method==="GET" && obs.row.status>=200 && obs.row.status<300;
    if(!read(before) || !read(after) || !equal(before.row.request,after.row.request))return;
    const b=readValue(before.row.response,field),a=readValue(after.row.response,field);
    if(write.row.status>=400 && write.row.status<500)return equal(a,b)?{field,onOmit:"refused"}:undefined;
    if(write.row.status<200 || write.row.status>=300 || b===undefined || b===null)return;
    if(equal(a,b))return {field,onOmit:"kept"};
    if(a===undefined || a===null)return {field,onOmit:"cleared"};
    if(["string","number","boolean"].includes(typeof a))return {field,onOmit:"reset",to:a};
}

export function verifyMeasuredClears(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"clears");
    if(rows.length!==3 || rows[1].index!==rows[0].index+1 || rows[2].index!==rows[1].index+1)fail("expected a read, the update and a read, in a row");
    const [before,write,after]=rows;
    if(!op || write.row.operationId!==op.operationId)fail("row of another operation");
    if(!equal(contextOf(write),c.context))fail("unverified context");
    const omitted=c.context.state?.omitted;
    if(typeof omitted!=="string" || !omittedFrom(write.row.request?.body ?? {},omitted))fail("the cited request sends the omitted field");
    if((write.row.readAs ?? omitted)!==c.value?.field)fail("the claim reads another field than the recording");
    if(!equal(c.value,clearsOutcome(before,write,after,c.value.field)))fail("disagrees with the cited rows");
    return scanned(c,rows);
}
