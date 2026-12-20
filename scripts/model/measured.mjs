import {isDeepStrictEqual as equal} from "node:util";
import {contextOf} from "./context.mjs";
import {observe,outcome,support} from "./outcomes.mjs";
import {malformedIds} from "./recorded-path.mjs";

// Observed claims decided by rows of a measured recording (pool "measured")
// other than the invoice scales:
//   outcomes    one row answers an operation in a stated state, for example
//               a well-formed ID that names no record, a malformed ID, or a
//               replace update whose body omits the field it needs, an
//               empty body, a body without a needed field or naming an
//               unknown, malformed or archived record, a name already taken,
//               a delete of a record that is not archived, or a timer stop
//               with no timer running, or a write input at or past a limit
//               (state input names the case).
//   redelivery  Clockify's own delivery log for webhooks whose receiver
//               refused every attempt.

const MISSING_ID_STATEMENT="A well-formed ID that names no record was answered with this status and code.";
const MISSING_ID_MESSAGE="A well-formed ID that names no record was answered with this message.";
const MALFORMED_ID_STATEMENT="An ID that is not 24 hexadecimal characters was answered with this status and code.";
const MALFORMED_ID_MESSAGE="An ID that is not 24 hexadecimal characters was answered with this message.";
const OMITTED_STATEMENT="A replace update whose body omits the named field was answered with this status and code.";
const OMITTED_MESSAGE="A replace update whose body omits the named field was answered with this message.";
const INPUT_STATEMENT="A write whose input is the named limit case was answered with this status and code.";
const INPUT_MESSAGE="A write whose input is the named limit case was answered with this message.";

// Write refusals (scripts/live/write-errors-probe.mjs). Each state names one cause; check() proves the cited request has it.
const isId=v=>typeof v==="string" && /^0{20}\d{4}$/.test(v);
const malformedValue=v=>typeof v==="string" && malformedIds.includes(v);
const values=(row,field)=>{
    const body=row.request?.body,query=row.request?.query;
    const items=Array.isArray(body)?body:[body];
    const found=items.flatMap(item=>item && typeof item==="object" && Object.hasOwn(item,field)?[item[field]].flat():[]);
    if(query && Object.hasOwn(query,field))found.push(query[field]);
    return found.flatMap(v=>v && typeof v==="object"?Object.values(v):[v]);
};
const empty=body=>Array.isArray(body)?body.length===0:body && typeof body==="object" && Object.keys(body).length===0;
const WRITE_STATES=[
    [s=>s.emptyBody===true,"A write whose body is empty was answered with this status and code.",
        "A write whose body is empty was answered with this message.",row=>empty(row.request?.body)],
    [s=>typeof s.missingField==="string","A write whose body leaves out or blanks the named field was answered with this status and code.",
        "A write whose body leaves out or blanks the named field was answered with this message.",
        (row,s)=>[row.request?.body].flat().every(item=>!item || !Object.hasOwn(item,s.missingField) || item[s.missingField]==="")],
    [s=>typeof s.refField==="string" && s.malformedId===true,"A request field holding an ID that is not 24 hexadecimal characters was answered with this status and code.",
        "A request field holding an ID that is not 24 hexadecimal characters was answered with this message.",
        (row,s)=>values(row,s.refField).some(malformedValue)],
    [s=>typeof s.refField==="string" && s.missingId===true,"A request field holding a well-formed ID that names no record was answered with this status and code.",
        "A request field holding a well-formed ID that names no record was answered with this message.",
        (row,s)=>values(row,s.refField).some(isId)],
    [s=>typeof s.archivedRef==="string","A write naming an archived record (or a done task) in the named field was answered with this status and code.",
        "A write naming an archived record (or a done task) in the named field was answered with this message.",
        (row,s)=>values(row,s.archivedRef).some(isId) || row.path.includes("{"+s.archivedRef+"}")],
    [s=>s.duplicateName===true,"A write whose name is already taken by another record was answered with this status and code.",
        "A write whose name is already taken by another record was answered with this message.",row=>typeof row.request?.body?.name==="string"],
    [s=>s.notArchived===true,"A delete of a record that is not archived was answered with this status and code.",
        "A delete of a record that is not archived was answered with this message.",row=>row.method==="DELETE"],
    [s=>s.noTimer===true,"Stopping the timer while none is running was answered with this status and code.",
        "Stopping the timer while none is running was answered with this message.",row=>row.method==="PATCH"],
];
export const writeState=state=>WRITE_STATES.find(([test])=>test(state ?? {}));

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

// A message template may stand for a run's own values: {name} for a zz-measure-* record name the probe made,
// {id} for a masked or malformed ID, {time} for an instant. Everything else must match exactly.
const SLOTS={name:"zz-measure-[a-z0-9-]+",id:"(?:0{20}\\d{4}|"+malformedIds.map(id=>id.replace(/-/g,"\\-")).join("|")+")",
    time:"\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ"};
export function fits(template,message) {
    if(typeof template!=="string" || typeof message!=="string")return template===message;
    const pattern=template.split(/(\{(?:name|id|time)\})/).map(part=>/^\{(name|id|time)\}$/.test(part)?SLOTS[part.slice(1,-1)]:
        part.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("");
    return new RegExp("^"+pattern+"$").test(message);
}
const answer=row=>({...outcome(row),message:row.response?.message ?? null});
const fitsVariant=(v,row)=>{const a=answer(row);return v.status===a.status && (v.code ?? null)===(a.code ?? null) && fits(v.message ?? null,a.message);};
// Whether a recorded row agrees with an outcome claim's value: one answer, or any listed answer of a one-of value.
export const answers=(value,row)=>Array.isArray(value?.oneOf)?value.oneOf.some(v=>fitsVariant(v,row)):equal(value,outcome(row));
const sameRequest=(a,b)=>equal(a.request,b.request) && a.operationId===b.operationId;

export function verifyMeasuredOutcome(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"outcomes");
    const variants=c.value?.oneOf;
    if(variants ? rows.length<2 || rows.length!==c.value.samples : rows.length!==1)fail("expected one deciding row, or every sample of a one-of answer");
    const [obs]=rows;
    if(!op || rows.some(o=>o.row.operationId!==op.operationId))fail("row of another operation");
    if(rows.some(o=>!equal(contextOf(o),c.context)))fail("unverified context");
    if(rows.some(o=>!sameRequest(o.row,obs.row)))fail("the samples are not one request sent again");
    const state=c.context.state ?? {};
    const write=writeState(state);
    if(write && !write[3](obs.row,state))fail("the cited request does not have the stated cause");
    const [statement,message]=typeof state.input==="string"?[INPUT_STATEMENT,INPUT_MESSAGE]:
        write?write.slice(1,3):typeof state.omitted==="string"?[OMITTED_STATEMENT,OMITTED_MESSAGE]:
        state.malformedId===true?[MALFORMED_ID_STATEMENT,MALFORMED_ID_MESSAGE]:[MISSING_ID_STATEMENT,MISSING_ID_MESSAGE];
    if(typeof state.omitted==="string" && Object.hasOwn(obs.row.request?.body ?? {},state.omitted))fail("the cited request sends the omitted field");
    const matching=fitsVariant;
    if(variants) {
        // Every sample fits a listed answer, and every listed answer was seen.
        if(c.subject!=="outcome" || c.statement!==statement)fail("disagrees with the cited rows");
        if(rows.some(o=>!variants.some(v=>matching(v,o.row))) || variants.some(v=>!rows.some(o=>matching(v,o.row))))fail("disagrees with the cited rows");
    } else if(c.subject==="outcome") {
        if(c.statement!==statement || !equal(c.value,outcome(obs.row)))fail("disagrees with the cited row");
    } else if(c.subject==="message") {
        if(c.statement!==message || !fits(c.value?.template,obs.row.response?.message))fail("disagrees with the cited row");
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
