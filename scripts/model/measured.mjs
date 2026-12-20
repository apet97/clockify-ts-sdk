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
