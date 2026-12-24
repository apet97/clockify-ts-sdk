import {isDeepStrictEqual as equal} from "node:util";
import {quotation} from "./sources.mjs";
import {contextOf,applies} from "./context.mjs";
import {scaffold} from "./operations.mjs";
import {transitionIndex,checkTransition} from "./transition-scan.mjs";
import {checkFilter,filterScan} from "./filters.mjs";
import {rateCheck} from "./rate-scan.mjs";
import {constrained,verifyFact} from "./observed.mjs";
import {verifyScale} from "./scales.mjs";
import {verifyLag,verifyMeasuredClears,verifyMeasuredEffect,verifyMeasuredOmission,verifyMeasuredDefaultClears,verifyMeasuredNull,verifyMeasuredOutcome,verifyMeasuredPaging,verifyMeasuredRepeat,verifyRedelivery,writeState} from "./measured.mjs";
import {verifyReportFact,REPORT_RECORDING} from "./report-facts.mjs";
import {verifyWindow} from "./windows.mjs";

// A help page has no pinned copy, so its quotation is not compared with a file. The numbers must still be the quoted ones.
function checkSchedule(claim) {
    const seconds={second:1,minute:60,hour:3600};
    const quoted=[...claim.evidence[0].quote.matchAll(/Retry \d+: (\d+) (second|minute|hour)s/g)].map(([,n,unit])=>n*seconds[unit]);
    if(claim.evidence.length!==1 || claim.evidence[0].kind!=="page" || !equal(claim.value.retrySeconds,quoted)) {
        throw new Error("The quoted page does not give the schedule of "+claim.id);
    }
    return {claim};
}

function observed(model,transitions,op,claim) {
    const {corpus,resources,ops}=model;
    const resource=[...resources.values()].find(r=>
        [...r.generated,...r.match,...r.search.filters,...r.omission,...r.rates].includes(claim.id));
    const invalid=()=>{throw new Error("Unsupported observation "+claim.id);};
    if(!resource || claim.conflict || claim.evidence.length!==1 || claim.evidence[0].kind!=="recording")invalid();
    const rows=claim.evidence[0].rows.map(loc=>corpus.cite(loc,"sequence"));
    const write=claim.value.rule==="filter"?rows[1]:rows.find(x=>x.row.operationId===op.operationId);
    const {request,settings,...context}=claim.context;
    if(settings)throw new Error("Missing contrast for "+claim.id);
    if(!write || !equal(contextOf(write),context) || !applies(claim.context,write)) {
        throw new Error("Unverified observation context "+claim.id);
    }
    if(resource.rates.includes(claim.id))return rateCheck(corpus,op,ops.get(resource.operations.get),claim);
    if(claim.value.rule==="filter")return filterScan(corpus,op,claim);
    if(claim.family!=="clears" && !["generated","echo"].includes(claim.value.rule))invalid();
    return checkTransition(claim,op.operationId,resource,transitions);
}

function defaultClearsStatement(v) {
    const result={kept:"left it unchanged",cleared:"cleared it",reset:"reset it to "+JSON.stringify(v.to)};
    return "In the recorded update, omitting "+v.field+" "+result[v.onOmit]+".";
}

// Only the typed value is tested against the recording. Keep its sentence
// equally narrow, including whether a rate was checked on an independent read.
function description({family,subject,value:v,context}) {
    if(family==="clears") {
        // A measured omission may leave out a parent object and read one field of it.
        const omitted=context?.state?.omitted ?? v.field;
        const it=omitted===v.field?"it":v.field;
        const result={kept:"left "+it+" unchanged",cleared:"cleared "+it,reset:"reset "+it+" to "+JSON.stringify(v.to),refused:"was refused"};
        return "In the recorded update, omitting "+omitted+" "+result[v.onOmit]+".";
    }
    if(v.rule==="filter") {
        const match=v.match==="contains"?"containing":"exactly matching";
        return "The filtered list retained "+v.field+"s "+match+" the supplied text.";
    }
    if(v.rule==="generated")return "A new identifier in the create response selected the same record on a later read.";
    if(v.rule!=="echo")throw new Error("Missing observation statement");
    if(v.from==="body.amount") {
        if(subject==="identity")return "A later read showed the submitted amount in "+v.to+".";
        return "The write response showed the submitted amount in "+v.to+".";
    }
    if(v.to.startsWith("timeInterval."))return "The supplied "+v.from.slice(5)+" instant matched the stored instant in UTC.";
    return "The unmasked test "+v.to+" matched exactly on the create and the later read.";
}

export function verifyAuthored(model,transitions,op,c) {
    const {docs}=model;
    if(c.label==="observed" && c.evidence[0]?.rows?.[0]?.startsWith(REPORT_RECORDING+"#"))return verifyReportFact(model.corpus,c);
    if(c.label==="observed" && c.value?.rule==="scale")return verifyScale(model.corpus,op,c);
    if(c.label==="observed" && c.value?.rule==="redelivery")return verifyRedelivery(model.corpus,c);
    // Window recordings: lists of entries between two bounds, with the caller's time zone and the entries returned.
    if(c.label==="observed" && c.value?.rule==="filter" && c.value.match==="range")return verifyWindow(model.corpus,op,c);
    // effects-* recordings: write rows of the raw-effect workers (echo and identity effects, and the answer as an errors outcome).
    if(c.label==="observed" && (c.family==="effect" || (c.family==="errors" && c.subject==="outcome")) && c.evidence[0]?.rows?.[0]?.startsWith("spec/evidence/recordings/effects-"))return verifyMeasuredEffect(model.corpus,op,c);
    // omissions-* recordings: a read, the update without the field and a read (scripts/live/update-omission-probe.mjs).
    if(c.label==="observed" && c.family==="clears" && c.evidence[0]?.rows?.[0]?.startsWith("spec/evidence/recordings/omissions-"))return verifyMeasuredOmission(model.corpus,op,c);
    if(c.label==="observed" && c.family==="clears" && c.evidence[0]?.rows?.[0]?.startsWith("spec/evidence/recordings/")) {
        // omit-defaults recordings are outcome rows whose state.omitted names the whole body left out (for example
        // all-but-name), so their sentence names the field read; clears-* recordings are their own feature.
        const defaults=c.evidence[0].rows[0].startsWith("spec/evidence/recordings/omit-defaults");
        const checked=(defaults?verifyMeasuredDefaultClears:verifyMeasuredClears)(model.corpus,op,c);
        if(c.statement!==(defaults?defaultClearsStatement(c.value):description(c)))throw new Error("Inconsistent observation statement "+c.id);
        return checked;
    }
    if(c.label==="observed" && c.family==="lag")return verifyLag(model.corpus,op,c);
    if(c.label==="observed" && c.family==="pageSize")return verifyMeasuredPaging(model.corpus,op,c);
    if(c.label==="observed" && c.family==="nullability" && /\.measured-null(?:-[a-z-]+)?\./.test(c.id))return verifyMeasuredNull(model.corpus,op,c);
    if(c.label==="observed" && c.family==="repeatSafe")return verifyMeasuredRepeat(model.corpus,op,c,model);
    if(c.label==="observed" && (c.context.state?.missingId===true || c.context.state?.malformedId===true || typeof c.context.state?.omitted==="string" || c.context.settings!==undefined || typeof c.context.state?.input==="string" || typeof c.context.state?.invalid==="string" || (c.context.state && writeState(c.context.state)) || typeof c.context.state?.probe==="string"))return verifyMeasuredOutcome(model.corpus,op,c);
    if(c.label==="observed") {
        const accepted=observed(model,transitions,op,c);
        if(c.statement!==description(c))throw new Error("Inconsistent observation statement "+c.id);
        constrained(c,c.value,value=>{
            if(value===c.value)return true;
            try {observed(model,transitions,op,{...c,value});}
            catch(error) {
                if(!/Unsupported rate|witness|counterexample|Invalid rate/.test(error.message))throw error;
                return false;
            }
            return true;
        });
        return accepted;
    }
    if(c.label==="documented") {
        if(!op && c.value?.rule==="redelivery-schedule")return checkSchedule(c);
        for(const citation of c.evidence)quotation(docs,citation);
        if(c.value.rule==="filter")checkFilter(op,c,docs);
        else if(!op && !c.id.startsWith("rate."))throw new Error("Unsupported document "+c.id);
        else if(op) {
            const effect=scaffold(op,docs).claims.effect[0];
            if(!equal(effect,c))throw new Error("Unverified documented purpose "+c.id);
        }
    } else if(c.label==="owner-stated") {
        // The plan-required project field, and whether Clockify's own 429 applied
        // a write (checkRates holds that one to the claim generated from the owner's production measurement).
        const planField=op?.operationId==="updateProject" && c.family==="effect" && c.value?.rule==="plan-requires-field";
        const refusal=!op && c.family==="errors" && /^rate\.(apiKey|addon)\.applied$/.test(c.id) && c.value?.applied==="no";
        if(!planField && !refusal)throw new Error("Unsupported owner statement "+c.id);
    } else if(c.label==="inferred") {
        // All recording-backed inferences were matched by exact derivation.
        // Remaining inferences must be the consequences of documented reads.
        if(!op || !scaffold(op,docs).claims[c.family].some(x=>equal(x,c))) {
            throw new Error("Unsupported authored inference "+c.id);
        }
    } else if(c.evidence.length && !c.id.startsWith("rate."))throw new Error("Unsupported report "+c.id);
    return {claim:c};
}

export function verify(model) {
    const proofs=new Map();
    const transitions=transitionIndex(model.corpus,model.resources.values());
    for(const [id,{op,claim}] of model.index) {
        const fact=model.facts.get(id);
        proofs.set(id,fact?verifyFact(claim,fact,model):verifyAuthored(model,transitions,op,claim));
    }
    return proofs;
}
