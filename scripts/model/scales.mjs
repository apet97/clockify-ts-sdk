import {isDeepStrictEqual as equal} from "node:util";
import {contextOf} from "./context.mjs";
import {observe,support} from "./outcomes.mjs";

// A scale claim says how a human quantity appears on the wire:
// wire = quantity × factor. Its rows come from one measured recording and
// fix the factor without assuming another unit claim.
//   hours:   an entry of known length imports as an item; the operation's
//            request sends the same wire number and gets the same amount.
//   rate:    likewise, against the entry's project hourly rate amount.
//   percent: a replacement reads <field> back from <field>Percent, or (for
//            a <field>Percent claim) applies it to the subtotal.

const units=new Set(["hours","rate","percent"]);
const role=(rows,operationId,status)=>rows.filter(o=>o.row.operationId===operationId && o.row.status===status);

export function scaleStatement({field,base,factor}) {
    const times=factor===1?"unscaled":"×"+factor;
    if(base==="hours")return "On the wire "+field+" is the quantity in hours or units, "+times+
        ": an imported entry showed it and an item sent with the same number matched its amount.";
    if(base==="rate")return "On the wire "+field+" is in the units of an hourly rate amount, "+times+
        ": an imported entry showed it and an item sent with the same number matched its amount.";
    if(field.endsWith("Percent"))return "A replacement applied "+field+" to the subtotal as a percent, "+times+".";
    return "A replacement read "+field+" back as the "+field+"Percent it sent, "+times+".";
}

function imported(rows) {
    const [entry]=role(rows,"postWorkspacesWorkspaceIdTimeEntries",201);
    const [project]=role(rows,"createProject",201);
    const [load]=role(rows,"importInvoiceItems",200);
    const items=load?.row.response?.items;
    if(!entry || !project || !Array.isArray(items))return;
    const {id,projectId,timeInterval}=entry.row.response??{};
    const item=items.find(i=>i?.importType==="TIME_ENTRY_IMPORT" && equal(i.timeEntryIds,[id]));
    const hours=(Date.parse(timeInterval?.end)-Date.parse(timeInterval?.start))/3_600_000;
    const rate=project.row.response?.hourlyRate?.amount;
    if(!item || projectId!==project.row.response?.id || !(hours>0) || !Number.isSafeInteger(rate))return;
    return {item,reference:{hours,rate}};
}

// True when the cited rows agree with this value.
export function supportsScale(operationId,rows,value) {
    const {field,base,factor}=value;
    if(!units.has(base) || !Number.isSafeInteger(factor) || factor<1)return false;
    const [op]=role(rows,operationId,200);
    if(!op)return false;
    const {body}=op.row.request??{},response=op.row.response??{};
    if(base==="percent") {
        if(operationId!=="updateInvoice")return false;
        if(field.endsWith("Percent")) {
            const sent=body?.[field],read=field.slice(0,-"Percent".length)+"Amount";
            return typeof sent==="number" && sent>0 && Number.isFinite(response.subtotal) &&
                response[read]===response.subtotal*sent/factor/100;
        }
        const sent=body?.[field+"Percent"];
        return typeof sent==="number" && sent>0 && response[field]===sent*factor;
    }
    if(operationId!=="addInvoiceItem")return false;
    const found=imported(rows);
    if(!found)return false;
    const wire=found.reference[base]*factor;
    const added=response.items?.filter(i=>i?.importType==="NOT_IMPORTED");
    return found.item[field]===wire && body?.[field]===wire && added?.length===1 &&
        added[0][field]===wire && added[0].amount===found.item.amount;
}

export function verifyScale(corpus,op,c) {
    const fail=reason=>{throw new Error(c.id+": "+reason);};
    if(c.label!=="observed" || c.conflict || c.evidence.length!==1 || c.evidence[0].kind!=="recording")fail("unsupported scale evidence");
    if(c.field!==c.value.field)fail("mismatched field");
    if(c.statement!==scaleStatement(c.value))fail("inconsistent scale statement");
    const rows=c.evidence[0].rows.map(location=>({...corpus.cite(location,"units"),location}));
    if(new Set(rows.map(o=>o.record)).size!==1)fail("rows from more than one recording");
    const deciding=rows.find(o=>o.row.operationId===op.operationId);
    const {request,settings,state,...context}=c.context;
    if(!deciding || request || settings || state || !equal(contextOf(deciding),context))fail("unverified scale context");
    if(!supportsScale(op.operationId,rows,c.value))fail("disagrees with the cited rows");
    // The rows must refuse every other factor, so they decide this one.
    for(const factor of [1,10,100,1000])if(factor!==c.value.factor && supportsScale(op.operationId,rows,{...c.value,factor})) {
        fail("evidence does not constrain the factor");
    }
    const scan=support();
    for(const obs of rows)observe(scan,obs);
    return {claim:c,scan};
}
