import {isDeepStrictEqual as equal} from "node:util";
import {contextOf} from "./context.mjs";
import {observe,outcome,support} from "./outcomes.mjs";
import {members} from "./observed.mjs";
import {malformedIds} from "./recorded-path.mjs";

// Observed claims decided by rows of a measured recording (pool "measured")
// other than the invoice scales:
//   outcomes    one row answers an operation in a stated state, for example
//               a well-formed ID that names no record, a malformed ID, or a
//               replace update whose body omits the field it needs, an
//               empty body, a body without a needed field or naming an
//               unknown, malformed or archived record, a name already taken,
//               a delete of a record that is not archived, a timer stop
//               with no timer running, one workspace setting changed from
//               the recorded baseline, or a write input at or past a limit
//               (state input names the case).
//   redelivery  Clockify's own delivery log for webhooks whose receiver
//               refused every attempt.

const MISSING_ID_STATEMENT="A well-formed ID that names no record was answered with this status and code.";
const MISSING_ID_MESSAGE="A well-formed ID that names no record was answered with this message.";
const MALFORMED_ID_STATEMENT="An ID that is not 24 hexadecimal characters was answered with this status and code.";
const MALFORMED_ID_MESSAGE="An ID that is not 24 hexadecimal characters was answered with this message.";
const OMITTED_STATEMENT="A replace update whose body omits the named field was answered with this status and code.";
const OMITTED_MESSAGE="A replace update whose body omits the named field was answered with this message.";
const INVALID_STATEMENT="A request whose body sends an invalid value for the named field was answered with this status and code.";
const INVALID_MESSAGE="A request whose body sends an invalid value for the named field was answered with this message.";
const SETTING_STATEMENT="With the named workspace settings changed from the baseline, the request was answered with this status and code.";
const SETTING_MESSAGE="With the named workspace settings changed from the baseline, the request was answered with this message.";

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
const INPUT_STATEMENT="A write whose input is the named limit case was answered with this status and code.";
const INPUT_MESSAGE="A write whose input is the named limit case was answered with this message.";

// Write refusals measured by scripts/live/write-errors-probe.mjs name their case in state.probe (and the field or path
// parameter in state.field). Each case has one fixed sentence for the outcome and one for the message.
const PROBES={
    "empty-body":"A write whose body is an empty JSON object",
    "omitted-field":"A write whose body leaves out the named field",
    "missing-id":"A write whose named path ID is well-formed but names no record",
    "malformed-id":"A write whose named path ID is not 24 hexadecimal characters",
    "unknown-reference":"A write whose body names, in the named field, a well-formed ID of no record",
    "archived-reference":"A write that names an archived record in the named field",
    "duplicate":"A write that repeats another record's value in the named field",
    "role":"The owner's valid write sent with this role's API key",
    "role-missing-id":"A write sent with this role's API key for a well-formed path ID that names no record",
    "active-record":"A delete of a record that is still active",
};
export const probeStatements=Object.freeze(Object.fromEntries(Object.entries(PROBES).map(([k,v])=>[k,
    [v+" was answered with this status and code.",v+" was answered with this message."]])));

export function cited(corpus,c,purpose,many=false) {
    const fail=reason=>{throw new Error(c.id+": "+reason);};
    if(c.label!=="observed" || c.conflict || c.evidence.length!==1 || c.evidence[0].kind!=="recording")fail("unsupported measured evidence");
    const rows=c.evidence[0].rows.map(location=>({...corpus.cite(location,purpose),location}));
    if(rows.some(o=>o.record.pool!=="measured") || (!many && new Set(rows.map(o=>o.record)).size!==1))fail("rows from more than one measured recording");
    return {rows,fail};
}

export function scanned(c,rows) {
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
    // Repeated sends of one request that got more than one answer: the claim lists every answer seen and cites every send,
    // which may span the area recording and its repeat samples (m-errors2). m-errors: an outcome claim lists one-of variants.
    const sampled=c.subject==="message" && Array.isArray(c.value?.oneOf);
    const variants=sampled?undefined:c.value?.oneOf;
    const {rows,fail}=cited(corpus,c,"outcomes",sampled);
    if(sampled) {
        const sent=({method,path,request,role})=>JSON.stringify([method,path,request?.body,role]);
        const answers=rows.map(({row})=>JSON.stringify({status:row.status,code:row.response?.code??null,message:row.response?.message??null}));
        const listed=c.value.oneOf.map(a=>JSON.stringify({status:a.status,code:a.code??null,message:a.message??null}));
        if(rows.length<2 || c.value.samples!==rows.length)fail("the sample count disagrees with the cited rows");
        if(rows.some(o=>sent(o.row)!==sent(rows[0].row) || !equal(contextOf(o),c.context)))fail("the cited rows are not repeats of one request");
        if(new Set(listed).size!==listed.length || !equal([...new Set(answers)].sort(),[...listed].sort()))fail("disagrees with the cited rows");
    } else if(variants ? rows.length<2 || rows.length!==c.value.samples : rows.length!==1)fail("expected one deciding row, or every sample of a one-of answer");
    const [obs]=rows;
    if(!op || rows.some(o=>o.row.operationId!==op.operationId))fail("row of another operation");
    if(rows.some(o=>!equal(contextOf(o),c.context)))fail("unverified context");
    if(!sampled && rows.some(o=>!sameRequest(o.row,obs.row)))fail("the samples are not one request sent again");
    const state=c.context.state ?? {};
    if(typeof state.probe==="string") {
        if(!Object.hasOwn(probeStatements,state.probe))fail("unknown probe");
        const body=obs.row.request?.body;
        if(state.probe==="omitted-field" && (typeof state.field!=="string" || Object.hasOwn(body ?? {},state.field)))fail("the cited request sends the omitted field");
        if(state.probe==="empty-body" && !equal(body,{}))fail("the cited request body is not empty");
        if(state.probe.startsWith("role") && obs.row.role==="owner")fail("an owner row cannot decide a role probe");
    }
    const write=typeof state.probe==="string"?undefined:writeState(state);
    if(write && !write[3](obs.row,state))fail("the cited request does not have the stated cause");
    const [statement,message]=typeof state.probe==="string"?probeStatements[state.probe]:c.context.settings?[SETTING_STATEMENT,SETTING_MESSAGE]:
        typeof state.input==="string"?[INPUT_STATEMENT,INPUT_MESSAGE]:
        typeof state.invalid==="string"?[INVALID_STATEMENT,INVALID_MESSAGE]:
        write?write.slice(1,3):typeof state.omitted==="string"?[OMITTED_STATEMENT,OMITTED_MESSAGE]:
        state.malformedId===true?[MALFORMED_ID_STATEMENT,MALFORMED_ID_MESSAGE]:[MISSING_ID_STATEMENT,MISSING_ID_MESSAGE];
    if(typeof state.omitted==="string" && Object.hasOwn(obs.row.request?.body ?? {},state.omitted))fail("the cited request sends the omitted field");
    if(typeof state.invalid==="string" && !Object.hasOwn(obs.row.request?.body ?? {},state.invalid))fail("the cited request does not send the named field");
    const matching=fitsVariant;
    if(variants) {
        // Every sample fits a listed answer, and every listed answer was seen.
        if(c.subject!=="outcome" || c.statement!==statement)fail("disagrees with the cited rows");
        if(rows.some(o=>!variants.some(v=>matching(v,o.row))) || variants.some(v=>!rows.some(o=>matching(v,o.row))))fail("disagrees with the cited rows");
    } else if(c.subject==="outcome") {
        if(c.statement!==statement || !equal(c.value,outcome(obs.row)))fail("disagrees with the cited row");
    } else if(c.subject==="message") {
        if(c.statement!==message || (!sampled && !fits(c.value?.template,obs.row.response?.message)))fail("disagrees with the cited row");
    } else fail("unsupported measured subject");
    return scanned(c,rows);
}

const lookup=(value,path)=>path.split(".").reduce((node,key)=>node!==null && typeof node==="object" && Object.hasOwn(node,key)?node[key]:undefined,value);
const index=location=>Number(/#rows\/(\d+)$/.exec(location)[1]);
const sentAs=field=>({public:"isPublic","timeInterval.end":"end"})[field]??field;
// Clockify resets most fields that an update leaves out to one of these values. A field that had such a value before and
// after the update does not show whether Clockify kept it.
const fitsReset=value=>emptied(value) || value===false || value===0 || value==="";

// A clears claim cites three rows of one measured recording: the record before (a read or the
// answer of an earlier full update), the update that leaves the field out, and a read after it.
// Used for the omit-defaults recordings; verifyMeasuredClears below decides the clears-* recordings.
export function verifyMeasuredDefaultClears(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"outcomes");
    if(rows.length!==3)fail("expected the record before, the update and a read after");
    const [before,update,after]=rows;
    if(!(index(before.location)<index(update.location) && index(update.location)<index(after.location)))fail("rows out of order");
    if(!op || update.row.operationId!==op.operationId || update.row.method!=="PUT" || update.row.status<200 || update.row.status>299)fail("not a successful update of this operation");
    const path=update.row.request?.path;
    if(before.row.request?.path!==path || after.row.request?.path!==path || after.row.method!=="GET" ||
        ![before,after].every(o=>o.row.status>=200 && o.row.status<300))fail("the reads are not of the updated record");
    const {field,onOmit,to}=c.value;
    if(Object.hasOwn(update.row.request?.body ?? {},sentAs(field)))fail("the cited request sends the omitted field");
    if(!equal(contextOf(update),c.context))fail("unverified context");
    const a=lookup(before.row.response,field),b=lookup(after.row.response,field);
    if(a===undefined || b===undefined)fail("the field was not read");
    const holds=onOmit==="kept"?!fitsReset(a) && equal(a,b):onOmit==="cleared"?a!==null && b===null:
        onOmit==="reset"?!equal(a,to) && equal(b,to):false;
    if(!holds)fail("disagrees with the cited rows");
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

// Paging measured by scripts/live/reads-probe.mjs and reads-sweep.mjs: each
// row keeps the query or body, the Last-Page and Total-Count headers and a
// summary of the page (row count and first ID). Every property of the claim
// must be shown by a cited row.
const SIZE_NAMES=["page-size","pageSize","size","limit"];
const header=(obs,name)=>obs.row.headers?.[name];
const sent=(obs,name)=>{
    const value=obs.row.request?.query?.[name] ?? obs.row.request?.body?.[name];
    return value===undefined || value===null?undefined:String(value);
};
const counted=obs=>obs.row.status===200 && Number.isInteger(obs.row.response?.count);

export function pagingValue(rows) {
    const value={};
    const sizeParam=SIZE_NAMES.find(name=>rows.some(o=>sent(o,name)!==undefined));
    if(!sizeParam)return value;
    const size=o=>sent(o,sizeParam),page=o=>sent(o,"page");
    const first=rows.find(o=>o.row.status===200 && page(o)==="1" && size(o)==="1");
    const second=rows.find(o=>o.row.status===200 && page(o)==="2" && size(o)==="1");
    const bare=rows.find(o=>counted(o) && page(o)===undefined && size(o)===undefined);
    if(first) {
        value.pageParam="page";
        value.sizeParam=sizeParam;
    }
    // Page one of size one starts where the unparameterised page starts and page two does not.
    const id=o=>o && counted(o)?o.row.response.firstId:null;
    if(id(first)!==null && id(first)===id(bare) && id(second)!==null && id(second)!==id(first))value.firstPage=1;
    if(bare && header(bare,"last-page")==="false")value.defaultSize=bare.row.response.count;
    const sizes=status=>rows.filter(o=>o.row.status===status && page(o)===undefined && /^\d+$/.test(size(o) ?? "")).map(o=>Number(size(o)));
    const accepted=sizes(200),refused=sizes(400);
    if(accepted.length)value.largestAccepted=Math.max(...accepted);
    if(accepted.length && refused.includes(value.largestAccepted+1) && refused.every(n=>n>value.largestAccepted)) {
        value.serverMax=value.largestAccepted;
        value.aboveMax="refused";
        // The answer to the first refused size, verbatim.
        const answer=rows.find(o=>o.row.status===400 && page(o)===undefined && size(o)===String(value.serverMax+1)).row;
        if(typeof answer.response?.message==="string" && answer.response.message)value.refusal={status:answer.status,
            code:Number.isInteger(answer.response.code)?answer.response.code:null,message:answer.response.message};
    }
    const past=rows.find(o=>counted(o) && Number(page(o))>1 && o.row.response.count===0 && header(o,"last-page")==="true");
    const more=rows.find(o=>counted(o) && header(o,"last-page")==="false" && o.row.response.count>0);
    if(past && more)value.lastPageHeader="Last-Page";
    return value;
}

export function pagingStatement(v) {
    const parts=[];
    if(v.defaultSize!==undefined)parts.push("a request without page-size returned "+v.defaultSize+" rows");
    if(v.serverMax!==undefined)parts.push("page-size "+v.serverMax+" was accepted and "+(v.serverMax+1)+" refused"+
        (v.refusal?" ("+v.refusal.status+", "+JSON.stringify(v.refusal.message)+")":""));
    else if(v.largestAccepted!==undefined)parts.push("page-size "+v.largestAccepted+" was accepted");
    if(v.firstPage!==undefined)parts.push("page "+v.firstPage+" is the first page");
    if(v.lastPageHeader)parts.push("the "+v.lastPageHeader+" header was false on a full page and true on an empty page past the end");
    return "Measured paging: "+parts.join("; ")+".";
}

export function verifyMeasuredPaging(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"paging");
    if(!op || rows.some(o=>o.row.operationId!==op.operationId))fail("row of another operation");
    const {request,settings,state,...context}=c.context;
    if(request || settings || state || rows.some(o=>!equal(contextOf(o),context)))fail("unverified context");
    if(!equal(c.value,pagingValue(rows)))fail("disagrees with the cited rows");
    if(c.statement!==pagingStatement(c.value))fail("inconsistent statement");
    return scanned(c,rows);
}

// A field measured as null in one cited create, read, list or update answer. The answer is of a nulls recording, or of a
// recording with whole replies (live).
export function verifyMeasuredNull(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,c.evidence[0]?.rows?.[0]?.startsWith("spec/evidence/recordings/live-")?"outcomes":"nulls");
    if(rows.length!==1)fail("expected one deciding row");
    const [obs]=rows;
    if(!op || obs.row.operationId!==op.operationId)fail("row of another operation");
    if(c.subject!=="nullable" || !equal(c.value,{field:c.field,nullable:"yes"}))fail("unsupported measured nullability");
    if(!equal(contextOf(obs),c.context))fail("unverified context");
    if(!(obs.row.status>=200 && obs.row.status<300) || !members(obs.row,c.field).includes(null))fail("the cited row has no null at "+c.field);
    if(c.statement!==c.field+" was null in the measured answer.")fail("inconsistent statement");
    return scanned(c,rows);
}

// Repeats (scripts/live/repeat-probe.mjs): the same request sent twice. Rows
// repeat.<label>.first and .second are the two requests; for a write,
// .after-first and .after-second read the affected state after each. The
// repeat is safe when the second left the state as the first left it. A
// documented read sent as POST needs no state reads: both answers succeed.
const REPEAT_PARTS=["first","after-first","second","after-second"];
const answerText=a=>a.status+(Number.isInteger(a.code)?" code "+a.code:"");
export function repeatStatement(read,value) {
    const answer=answerText(value.answer);
    if(read)return "The same read sent twice answered "+answer+" the second time.";
    return value.repeat==="safe"
        ?"Sent twice, the second request left the state as the first left it and answered "+answer+"."
        :"Sent twice, the second request changed the state again and answered "+answer+".";
}

export function repeatValue(rows,read) {
    const part=name=>rows.find(o=>o.row.case.endsWith("."+name))?.row;
    const second=part("second");
    const answer=outcome(second);
    if(read)return {repeat:"safe",answer};
    // Two successful answers naming different new records are two records, whatever the reads show.
    const first=part("first");
    const another=second.status<300 && typeof first.response?.id==="string" && typeof second.response?.id==="string" &&
        first.response.id!==second.response.id;
    // A record that is gone is gone, whatever words the refusal of the read uses.
    const state=row=>row.response?.absent===true?{absent:true}:row.response;
    return {repeat:!another && equal(state(part("after-first")),state(part("after-second")))?"safe":"unsafe",answer};
}

export function verifyMeasuredRepeat(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"repeats");
    const effect=op?.claims.effect.find(e=>e.id===op.operationId+".effect");
    const read=effect?.label==="documented" && effect.value?.kind==="read";
    const parts=read?["first","second"]:REPEAT_PARTS;
    if(rows.length!==parts.length)fail("expected "+parts.length+" repeat rows");
    const label=/^repeat\.(.+)\.first$/.exec(rows[0].row.case)?.[1];
    if(!label || rows.some((o,i)=>o.row.case!=="repeat."+label+"."+parts[i]))fail("rows are not one repeat in order");
    if(rows.some((o,i)=>i>0 && o.index<=rows[i-1].index))fail("rows out of recorded order");
    const [first,second]=[rows[0].row,rows.find(o=>o.row.case.endsWith(".second")).row];
    if(!op || first.operationId!==op.operationId || second.operationId!==op.operationId)fail("row of another operation");
    if(!equal(first.request,second.request))fail("the two requests differ");
    if(first.status<200 || first.status>=300)fail("the first request did not succeed");
    if(!read) {
        const reads=rows.filter(o=>o.row.case.includes(".after-"));
        if(reads.some(o=>o.row.method!=="GET" || !equal(o.row.request,reads[0].row.request)))fail("state reads differ");
    }
    if(!equal(contextOf(rows[0]),c.context))fail("unverified context");
    if(!equal(c.value,repeatValue(rows,read)))fail("disagrees with the cited rows");
    if(c.statement!==repeatStatement(read,c.value))fail("inconsistent statement");
    return scanned(c,rows);
}

// A clears claim from a measured recording: three consecutive rows, a read, the update without the field
// context.state.omitted names, and the same read again. value.field is the read path the write row names (readAs).
// kept: the value read after equals the value read before; cleared: it reads null or is gone; reset: it reads
// another scalar, value.to; refused: the update answered 4xx and the read did not change. Except for refused,
// the value read before must be set, so the omission is not vacuous, and a kept value must not fit a reset.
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
    if(equal(a,b))return fitsReset(b)?undefined:{field,onOmit:"kept"};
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

// Read-after-write visibility (feature "lag"). A write row carries
// probe {write, change, id, field, value}; each read row carries probe {of,
// read, atMs, sentMs, receivedMs} and keeps only the probed record. A claim covers every write
// of its operation in one recording and one read path.
export const LAG_PROBES_MS=Object.freeze([0,50,100,250,500,1000,2000,5000]);
const LAG_READS={"by-id":"a single GET","list":"the list","search":"a filtered list"};

function probedItem(row,id) {
    const r=row.response;
    if(Array.isArray(r))return r.find(x=>x?.id===id) ?? null;
    return r && typeof r==="object" && r.id===id ? r : null;
}

// The owner's claim keeps the plain id; another role's names the role.
export const lagClaimId=(operationId,read,role)=>operationId+".lag."+read+(role==="owner"?"":"."+role);

export function lagShown(write,read) {
    const {change,id,field,value}=write.probe;
    if(change==="deleted")return read.status<300 ? probedItem(read,id)===null : read.status===404 || read.status===400;
    const item=read.status<300 ? probedItem(read,id) : null;
    if(!item)return false;
    if(!field)return change==="created";
    return equal(item[field],value);
}

export function lagStatement(v) {
    const ms=v.visibleByMs===0?"on the first read, sent as soon as the write answered":
        "on a read sent at most "+v.visibleByMs+" ms after the write answered";
    return "After each of "+v.writes+" writes, "+LAG_READS[v.read]+" showed the "+v.change+" record "+ms+" (probes at "+
        LAG_PROBES_MS.join(", ")+" ms); "+v.staleReads+" earlier reads did not.";
}

export function lagSummary(operationId,read,rows,all) {
    const writes=[...all.entries()].filter(([,row])=>row.probe?.write===true && row.operationId===operationId);
    if(!writes.length || writes.some(([,row])=>row.status>=300))return;
    let visibleByMs=0,staleReads=0;
    const change=writes[0][1].probe.change;
    for(const [index,write] of writes) {
        if(write.probe.change!==change)return;
        const reads=rows.filter(o=>o.row.probe?.of===index && o.row.probe.read===read).map(o=>o.row)
            .sort((a,b)=>a.probe.atMs-b.probe.atMs);
        if(!reads.length || !equal(reads.map(r=>r.probe.atMs),LAG_PROBES_MS.slice(0,reads.length)))return;
        const shown=reads.map(r=>lagShown(write,r));
        if(!shown.at(-1) || shown.slice(0,-1).some(Boolean))return;
        // The first read is sent as soon as the write answers. A later read
        // counts from when it was sent, which a slow earlier answer delays.
        const sent=reads.at(-1).probe.sentMs;
        if(reads.length>1 && !(Number.isSafeInteger(sent) && sent>=reads.at(-1).probe.atMs))return;
        visibleByMs=Math.max(visibleByMs,reads.length>1?sent:0);
        staleReads+=reads.length-1;
    }
    return {read,change,writes:writes.length,visibleByMs,staleReads};
}

export function verifyLag(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"lag");
    if(!op || c.id!==lagClaimId(op.operationId,c.value.read,c.context.role))fail("unexpected lag claim id");
    const {run}=rows[0];
    const {request,settings,state,...context}=c.context;
    if(request || settings || state || rows.some(o=>!equal(contextOf(o),context)))fail("unverified context");
    // Every write of the operation and every read of this path that follows one must be cited.
    const writes=new Set(run.rows.flatMap((row,i)=>row.probe?.write===true && row.operationId===op.operationId?[i]:[]));
    const wanted=new Set(run.rows.flatMap((row,i)=>writes.has(i) || (writes.has(row.probe?.of) && row.probe.read===c.value.read)?[i]:[]));
    const named=new Set(rows.map(o=>o.index));
    if(wanted.size!==named.size || [...wanted].some(i=>!named.has(i)))fail("cites a partial probe");
    const summary=lagSummary(op.operationId,c.value.read,rows,run.rows);
    if(!summary || !equal(c.value,summary))fail("disagrees with the cited rows");
    if(c.statement!==lagStatement(c.value))fail("inconsistent statement");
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

const readAt=(value,path)=>path.split(".").reduce((v,k)=>(v && typeof v==="object" && !Array.isArray(v)?v[k]:undefined),value);
const emptied=v=>v==null || (Array.isArray(v) && v.length===0);

export function omissionOutcome(before,write,after) {
    const path=write.row.read,field=write.row.entity?.omitted;
    if(typeof path!=="string" || typeof field!=="string")return;
    // A bulk update sends a list of records; with one record, that record is the update's body.
    const whole=write.row.request?.body,single=Array.isArray(whole) && whole.length===1?whole[0]:undefined;
    const sent=single ?? whole;
    const parent=field.includes(".")?readAt(sent,field.split(".").slice(0,-1).join(".")):sent;
    if(parent && typeof parent==="object" && Object.hasOwn(parent,field.split(".").at(-1)))return;
    const item=obs=>{
        const {row}=obs,body=Array.isArray(row.response)?(row.response.length===1?row.response[0]:undefined):row.response;
        if(row.method!=="GET" || row.status!==200 || !body || typeof body.id!=="string" ||
            !(write.row.request.path.split("/").includes(body.id) || single?.id===body.id))return;
        return body;
    };
    const [a,b]=[item(before),item(after)];
    if(!a || !b || before.row.request.path!==after.row.request.path || !equal(before.row.request.query,after.row.request.query))return;
    const was=readAt(a,path),now=readAt(b,path);
    if(was===undefined)return;
    // A 5xx is a server failure and a 401 or 403 a missing permission, not a refusal of the omission;
    // neither decides a clears value.
    if(write.row.status>=500 || [401,403].includes(write.row.status))return;
    if(write.row.status>=400)return equal(was,now)?{field,onOmit:"refused"}:undefined;
    if(write.row.status<200 || write.row.status>=300)return;
    if(equal(was,now))return fitsReset(was)?undefined:{field,onOmit:"kept"};
    if(emptied(now))return {field,onOmit:"cleared"};
    if(["string","number","boolean"].includes(typeof now))return {field,onOmit:"reset",to:now};
}

export function verifyMeasuredOmission(corpus,op,c) {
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

// Effects (raw-effect workers): one write row whose request sent a distinctive value (a string of two
// or more characters, a nonzero number or true) for a top-level field. "echo" claims the write's own
// answer showed that value in the same field; "identity" that a read after the write did (the row's
// readBack holds that read's projected record).
// A field may be a dotted path (a list index is a number segment), and the answer may show it under
// another name ("to"). A claim with no subject and value {kind} states a delete (a later read no longer found the record: 404, a 400
// naming the record as not in the workspace, or a list without it) or a create without a body to echo
// (the answer carried a new id that a later read found).
export function effectStatement(subject,field,to=field) {
    if(subject===undefined)return field==="delete"?"After the recorded delete, a read no longer found the record.":
        "The recorded write answered with a new record that a later read found.";
    const where=to===field?"":" in "+to;
    return subject==="identity"?"A read after the recorded write showed the submitted "+field+where+".":
        "The recorded write's answer showed the submitted "+field+where+".";
}

const pathAt=(value,path)=>path.split(".").reduce((v,k)=>(v && typeof v==="object"?(Array.isArray(v)?(/^\d+$/.test(k)?v[Number(k)]:undefined):v[k]):undefined),value);
const gone=readBack=>readBack?.listed===false || readBack?.status===404 ||
    (readBack?.status===400 && /doesn't belong to|not found/i.test(readBack.message ?? ""));

// An errors outcome cited from an effects row claims what the recorded write with this role key was answered
// with: its status, and the error code when it was refused. Every operation a worker ran has one per role.
export function answeredStatement({status,code}) {
    return "The recorded write was answered with status "+status+(code===undefined?"":" and code "+code)+".";
}

export function verifyMeasuredEffect(corpus,op,c) {
    const {rows,fail}=cited(corpus,c,"effects");
    if(rows.length!==1)fail("expected one write row");
    const [obs]=rows,{row}=obs;
    if(!op || row.operationId!==op.operationId)fail("row of another operation");
    if(!equal(contextOf(obs),c.context))fail("unverified context");
    if(c.family==="errors") {
        if(c.subject!=="outcome" || !equal(c.value,outcome(row)))fail("disagrees with the cited row");
        if(c.statement!==answeredStatement(c.value))fail("inconsistent statement");
        return scanned(c,rows);
    }
    if(row.status<200 || row.status>=300)fail("the write was not accepted");
    // A delete or a body-less create is claimed as the operation's kind, with no subject.
    if(c.subject===undefined && c.value?.kind!==undefined) {
        const kind=c.value.kind;
        if(!equal(c.value,{kind}) || !["delete","create"].includes(kind))fail("unsupported effect value");
        const shown=kind==="delete"?row.method==="DELETE" && gone(row.readBack):
            row.method==="POST" && row.request.body===undefined && typeof row.response?.id==="string" && row.readBack?.status===200;
        if(!shown)fail("disagrees with the cited row");
        if(c.statement!==effectStatement(undefined,kind))fail("inconsistent statement");
        return scanned(c,rows);
    }
    const {rule,from,to}=c.value ?? {};
    const field=typeof from==="string" && from.startsWith("body.")?from.slice(5):undefined;
    if(rule!=="echo" || !field || typeof to!=="string")fail("unsupported effect value");
    const sent=pathAt(row.request?.body,field);
    if(!((typeof sent==="string" && sent.length>=2) || (typeof sent==="number" && sent!==0) || sent===true))fail("the submitted value is not distinctive");
    const shown=c.subject==="identity"?pathAt(row.readBack?.body,to):
        c.subject==="echo"?pathAt(row.response,to):fail("unsupported effect subject");
    if(!equal(shown,sent))fail("disagrees with the cited row");
    if(c.statement!==effectStatement(c.subject,field,to))fail("inconsistent statement");
    return scanned(c,rows);
}
