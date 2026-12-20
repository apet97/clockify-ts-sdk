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

// Omissions: three consecutive rows of one omissions recording, a read of the record, the update whose
// body leaves out the claimed field, and the same read again. The write row names the read field that
// shows the effect. A refused update must leave that field as it was. "cleared" covers null, absent
// and an emptied list. A kept false, 0, "" or empty value could equally be a reset to that default, so
// it is not claimable.
export function omissionStatement({field,onOmit,to}) {
    if(onOmit==="kept")return "In the recorded update, omitting "+field+" left it unchanged.";
    if(onOmit==="cleared")return "In the recorded update, omitting "+field+" cleared it.";
    if(onOmit==="refused")return "In the recorded update, omitting "+field+" was refused and the record was left unchanged.";
    return "In the recorded update, omitting "+field+" reset it to "+JSON.stringify(to)+".";
}

const at=(value,path)=>path.split(".").reduce((v,k)=>(v && typeof v==="object" && !Array.isArray(v)?v[k]:undefined),value);
const empty=v=>v==null || (Array.isArray(v) && v.length===0);

export function omissionOutcome(before,write,after) {
    const path=write.row.read,field=write.row.entity?.omitted;
    if(typeof path!=="string" || typeof field!=="string")return;
    const sent=write.row.request?.body;
    const parent=field.includes(".")?at(sent,field.split(".").slice(0,-1).join(".")):sent;
    if(parent && typeof parent==="object" && Object.hasOwn(parent,field.split(".").at(-1)))return;
    const item=obs=>{
        const {row}=obs,body=Array.isArray(row.response)?(row.response.length===1?row.response[0]:undefined):row.response;
        if(row.method!=="GET" || row.status!==200 || !body || typeof body.id!=="string" ||
            !write.row.request.path.split("/").includes(body.id))return;
        return body;
    };
    const [a,b]=[item(before),item(after)];
    if(!a || !b || before.row.request.path!==after.row.request.path || !equal(before.row.request.query,after.row.request.query))return;
    const was=at(a,path),now=at(b,path);
    if(was===undefined)return;
    // A 5xx is a server failure and a 401 or 403 a missing permission, not a refusal of the omission;
    // neither decides a clears value.
    if(write.row.status>=500 || [401,403].includes(write.row.status))return;
    if(write.row.status>=400)return equal(was,now)?{field,onOmit:"refused"}:undefined;
    if(write.row.status<200 || write.row.status>=300)return;
    if(equal(was,now))return was===false || was===0 || was==="" || empty(was)?undefined:{field,onOmit:"kept"};
    if(empty(now))return {field,onOmit:"cleared"};
    if(["string","number","boolean"].includes(typeof now))return {field,onOmit:"reset",to:now};
}

export function verifyMeasuredClears(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"omissions");
    if(rows.length!==3)fail("expected a read, the update and a read");
    const [before,write,after]=rows;
    if(before.record!==write.record || write.index!==before.index+1 || after.index!==write.index+1)fail("rows are not consecutive");
    if(!op || write.row.operationId!==op.operationId)fail("row of another operation");
    if(!equal(contextOf(write),c.context) || c.context.state?.omitted!==c.value.field)fail("unverified context");
    const outcome=omissionOutcome(before,write,after);
    if(!outcome || !equal(outcome,c.value))fail("disagrees with the cited rows");
    if(c.statement!==omissionStatement(c.value))fail("inconsistent statement");
    return scanned(c,rows);
}
