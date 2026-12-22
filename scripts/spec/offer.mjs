// Checks of the proposed contract against the recordings (S2), against the
// SDK spec (S3) and against the evidence each correction cites (S5).
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT, operationKey } from "../official-openapi-report.mjs";
import { recordings } from "../model/recordings.mjs";
import { pairedFacts } from "./facts.mjs";
import { wireForm } from "./wire-form.mjs";
import { canonical, object, segment } from "./schema.mjs";
import { overlaps, within } from "./patch.mjs";
import { possiblyNarrower } from "./decisions.mjs";
import { quotation } from "../model/sources.mjs";

export const CITABLE=["derive","interrupted","timing","historical"];
// What a cited row is read for: its status, or a field in it. A row of a live
// recording is read for its outcome. Such a recording can leave out fields,
// so it is no witness that one is missing.
export const purposeOf=({purpose,wire})=>purpose==="outcomes" && !wire.endsWith("/required")?purpose:
    /^\/responses\/\d{3}$/.test(wire)?"outcome":"presence";
// Each reason the recorder or the comparison cannot decide a facet, by the
// recorder limitation it belongs to. An unnamed reason fails S2.
export const LIMITS={
    "no-http":"transport failure: the call has no HTTP reply",
    "no-schema":"absent: the contract gives no schema for this part",
    "not-retained":"projection: the recorder did not keep this part",
    "incomplete-projection":"projection: the recorder kept only some keys of this object",
    "probe":"projection: the probe shaped this request or reply, so it is not ordinary traffic",
    "rewritten":"projection: the recorder rewrote the request before keeping it",
    "uncited":"projection: the request is not citable",
    "masked":"mask: the recorder replaced the value",
    "normalized-header":"mask: the recorder normalized the header value",
    "media-type":"unsupported encoding: the reply's media type has no JSON schema to compare",
    "binary":"unsupported encoding: a binary body is not retained",
    "unresolved-alternative":"unsupported encoding: the value matches no single oneOf/anyOf branch the comparison can decide",
    "uniqueItems":"projection: a partial list cannot show uniqueness",
};

export function modelOperations(root=ROOT) {
    const dir=resolve(root,"spec/model/operations");
    return readdirSync(dir).filter(f=>f.endsWith(".json")).sort().map(f=>JSON.parse(readFileSync(resolve(dir,f),"utf8")));
}

// The wire of each recorded operation under one document, keyed by the
// SDK operation ID that rows carry.
function contractsFor(doc,operations=modelOperations()) {
    const form=wireForm(doc);
    const map=new Map();
    for (const op of operations) {
        const entry=form.operations.get(operationKey(op.official.method,op.official.path));
        if (!entry) throw new Error("No route for "+op.operationId+" in the proposed contract");
        map.set(op.operationId,{wire:entry.wire,officialId:entry.operationId,key:entry.key});
    }
    return map;
}

// Validates every citable row against one document. Counts are complete:
// every row is valid, unavailable for a named reason, or a violation.
export function recordedFacts(doc,{corpus=recordings(),operations=modelOperations(),pools=CITABLE}={}) {
    const contracts=contractsFor(doc,operations);
    const totals={rows:0,http:0,transport:0,historicalStatusOnly:0,accepted:0,rowsWithViolation:0,valid:0,unavailable:{},violations:0};
    const groups=new Map();
    for (const {record,run} of corpus.runs(pools)) {
        for (const [i,row] of run.rows.entries()) {
            const contract=contracts.get(row.operationId);
            if (!contract) throw new Error("Recorded operation absent from the proposed contract "+row.operationId);
            totals.rows++;
            if (row.status===null) totals.transport++;
            else totals.http++;
            if (record.pool==="historical") totals.historicalStatusOnly++;
            else if (row.status>=200 && row.status<300) totals.accepted++;
            const events=pairedFacts(contract.wire,contract.wire,{record,run,index:i,row}).official;
            let violated=false;
            for (const [path,{state,reason}] of events) {
                if (state==="valid") totals.valid++;
                else if (state==="indeterminate") totals.unavailable[reason]=(totals.unavailable[reason]??0)+1;
                else {
                    violated=true;
                    totals.violations++;
                    const key=row.operationId+" "+path;
                    let group=groups.get(key);
                    if (!group) groups.set(key,group={operation:row.operationId,official:contract.officialId,route:contract.key,
                        path,reason,rows:0,files:new Set(),first:[]});
                    group.rows++;
                    group.files.add(record.cassette);
                    if (group.first.length<3) group.first.push(record.cassette+"#rows/"+i);
                }
            }
            if (violated) totals.rowsWithViolation++;
        }
    }
    const violations=[...groups.values()].map(g=>({...g,files:g.files.size}))
        .sort((a,b)=>a.operation<b.operation?-1:a.operation>b.operation?1:a.path<b.path?-1:a.path>b.path?1:0);
    return {totals,violations,contracts};
}

// S3. Reparse both documents from their serialized text, then require the
// same wire for every operation.
export function wireEquality(proposalText,sdkText,parse) {
    const findings=[];
    let a,b;
    try {
        a=wireForm(parse(proposalText,"proposal.json"));
        b=wireForm(parse(sdkText,"sdk.json"));
    } catch (error) {
        return [{rule:"unreadable",message:"A document cannot be compared: "+error.message}];
    }
    for (const key of [...new Set([...a.operations.keys(),...b.operations.keys()])].sort()) {
        const x=a.operations.get(key),y=b.operations.get(key);
        if (!x || !y) { findings.push({rule:"route",route:key,message:(x?"The SDK spec drops ":"The SDK spec adds ")+key}); continue; }
        for (const facet of [...new Set([...Object.keys(x.wire),...Object.keys(y.wire)])].sort()) {
            if (canonical(x.wire[facet])!==canonical(y.wire[facet])) {
                findings.push({rule:"wire",route:key,facet,operation:x.operationId,
                    message:"The SDK spec changes "+facet+" of "+key+" ("+x.operationId+")"});
            }
        }
    }
    return findings;
}

// OpenAPI 3.0 ignores every member beside $ref. The wire reader honours a
// nullable sibling for the old SDK file, so the offer is checked here
// against the published rule.
export function ineffectiveSiblings(doc) {
    const out=[];
    const annotations=new Set(["$ref","description","summary","example","examples","title","deprecated","externalDocs"]);
    const walk=(node,at)=>{
        if (Array.isArray(node)) return node.forEach((v,i)=>walk(v,at+"/"+i));
        if (!object(node)) return;
        if (typeof node.$ref==="string") {
            const extra=Object.keys(node).filter(k=>!annotations.has(k) && !k.startsWith("x-"));
            if (extra.length) out.push({pointer:at,keys:extra});
            return;
        }
        for (const [k,v] of Object.entries(node)) walk(v,at+"/"+segment(k));
    };
    walk(doc,"");
    return out;
}

const parentPointer=p=>p.slice(0,p.lastIndexOf("/"));

function violationAt(wire,observation,path) {
    const events=pairedFacts(wire,wire,observation).official;
    for (const [at,{state}] of events) if (state==="violation" && overlaps(at,path)) return true;
    return false;
}

// The line at which a quoted text starts, or undefined when the text is not in the source exactly once.
export function quotedLine(source,anchor) {
    const at=source.indexOf(anchor);
    return at<0 || source.lastIndexOf(anchor)!==at?undefined:source.slice(0,at).split("\n").length;
}

// S5. Every offered change rests on evidence for that field, direction,
// operation and context. Returns findings as plain objects.
export function evidenceFindings({input,captureDoc,proposalDoc,byEntry,corpus=recordings(),operations=modelOperations(),
    claims,audit,exists=()=>true,read=()=>""}) {
    const out=[];
    const fail=(id,rule,message,next,pointer)=>out.push({check:"S5",id,rule,message,next,pointer});
    const sdkToOfficial=new Map(operations.map(o=>[o.operationId,o.official.operationId]));
    const before=contractsFor(captureDoc,operations),after=contractsFor(proposalDoc,operations);
    const docs=new Map([[input.capture,captureDoc]]);
    const documentOk=(id,e)=>{
        try { quotation(docs,e); return true; } catch (error) {
            fail(id,"stale-document","The quoted text no longer holds: "+error.message,"Re-read the capture and update or drop the citation.",e.pointer);
            return false;
        }
    };
    for (const entry of input.corrections) {
        const uses=byEntry.get(entry.id) ?? [];
        const ops=[...new Set(uses.map(u=>u.operation))].sort();
        if (canonical(ops)!==canonical([...new Set(entry.operations)].sort())) {
            fail(entry.id,"operations","The entry lists "+entry.operations.length+" operations but changes "+ops.length,
                "List exactly the official operations the patch changes.");
        }
        if (!uses.length) fail(entry.id,"no-change","The patch changes no operation's wire form","Remove the entry or fix its patch.");
        const recordingsCited=(entry.evidence??[]).filter(e=>e.kind==="recording");
        const documents=(entry.evidence??[]).filter(e=>e.kind==="document");
        const pairs=(entry.evidence??[]).filter(e=>e.kind==="request-pair");
        if (!recordingsCited.length && !documents.length) {
            fail(entry.id,"no-evidence","A correction needs a recorded witness or a Clockify document","Cite the evidence or move the entry to deviations.");
        }
        // Items added where the same change turns a non-array type into an
        // array exclude nothing the official form accepted: it took no arrays.
        const madeArray=new Set(uses.filter(u=>u.wire.endsWith("/type") && u.to.value==="array" && u.from.value!=="array")
            .map(u=>u.operation+" "+parentPointer(u.wire)));
        const insideNewArray=u=>[...madeArray].some(k=>{
            const [op,at]=k.split(" ");
            return op===u.operation && within(u.wire,at+"/items");
        });
        for (const use of uses) {
            if (!possiblyNarrower(use) || insideNewArray(use)) continue;
            if (use.wire.startsWith("/responses")) {
                fail(entry.id,"tightening","The change narrows "+use.wire+" of "+use.operation+". A response tightening is never offered",
                    "Record it under regularities with its scan size and context.",use.pointer);
            } else if (!pairs.some(p=>p.operation && sdkToOfficial.get(p.operation)===use.operation)) {
                fail(entry.id,"request-requirement","The change narrows the request at "+use.wire+" of "+use.operation+
                    " without a refused-without and accepted-with pair","Cite comparable rows, or drop the requirement.",use.pointer);
            }
        }
        for (const pair of pairs) {
            try {
                const without=corpus.cite(pair.refusedWithout,"outcome"),withField=corpus.cite(pair.acceptedWith,"outcome");
                const same=without.row.operationId===pair.operation && withField.row.operationId===pair.operation &&
                    canonical(without.record.context ?? null)===canonical(withField.record.context ?? null);
                if (!same || !(without.row.status>=400 && without.row.status<500) || !(withField.row.status>=200 && withField.row.status<300)) {
                    fail(entry.id,"request-requirement","The cited pair is not a refusal without and an acceptance with the field in one context",
                        "Cite a 4xx without the field and a 2xx with it for the same operation and context.");
                }
            } catch (error) {
                fail(entry.id,"unknown-witness","A cited row cannot be read: "+error.message,"Cite a registered citable row.");
            }
        }
        const witnessed=new Set();
        for (const evidence of recordingsCited) {
            const official=sdkToOfficial.get(evidence.operation);
            const mine=uses.filter(u=>u.operation===official && overlaps(u.wire,evidence.wire));
            if (!mine.length) {
                fail(entry.id,"unrelated-witness","The witness at "+evidence.wire+" of "+evidence.operation+" is not a field this entry changes",
                    "Cite rows that fail at the changed field.",evidence.wire);
                continue;
            }
            for (const row of evidence.rows ?? []) {
                let observation;
                try { observation=corpus.cite(row,purposeOf(evidence)); } catch (error) {
                    fail(entry.id,"unknown-witness","Row "+row+" cannot be cited: "+error.message,"Cite a registered citable row.");
                    continue;
                }
                if (observation.row.operationId!==evidence.operation) {
                    fail(entry.id,"unrelated-witness","Row "+row+" records "+observation.row.operationId,"Cite a row of "+evidence.operation+".");
                    continue;
                }
                if (!violationAt(before.get(evidence.operation).wire,observation,evidence.wire)) {
                    fail(entry.id,"failed-witness","Row "+row+" does not violate the official schema at "+evidence.wire,
                        "Cite a row that the official form rejects at this field.",evidence.wire);
                } else if (violationAt(after.get(evidence.operation).wire,observation,evidence.wire)) {
                    fail(entry.id,"failed-witness","Row "+row+" still violates the proposal at "+evidence.wire,
                        "Correct the patch so the recorded value is accepted.",evidence.wire);
                } else for (const u of mine) witnessed.add(u.operation+" "+u.wire);
            }
        }
        const documented=new Set();
        for (const evidence of documents) {
            if (evidence.source!==input.capture) {
                fail(entry.id,"stale-document","The citation names "+evidence.source+", not the pinned capture "+input.capture,
                    "Re-quote the capture.",evidence.pointer);
                continue;
            }
            if (!documentOk(entry.id,evidence)) continue;
            const global=evidence.pointer.startsWith("/info/");
            const hits=uses.filter(u=>global || overlaps(parentPointer(u.pointer),parentPointer(evidence.pointer)) ||
                within(parentPointer(evidence.pointer),parentPointer(parentPointer(u.pointer))));
            if (!hits.length) {
                fail(entry.id,"unrelated-document","The quote at "+evidence.pointer+" does not concern a field this entry changes",
                    "Quote the document at the changed schema.",evidence.pointer);
            }
            for (const u of hits) documented.add(u.operation+" "+u.wire);
        }
        const accounted=new Map((entry.accounted??[]).map(a=>[a.operation+" "+a.wire,a]));
        for (const u of uses) {
            const key=u.operation+" "+u.wire;
            if (witnessed.has(key) || documented.has(key)) {
                if (accounted.has(key)) fail(entry.id,"stale-account","The use "+key+" is witnessed and also listed as accounted",
                    "Remove it from accounted.");
                continue;
            }
            const note=accounted.get(key);
            if (!note || typeof note.reason!=="string" || !note.reason.trim()) {
                fail(entry.id,"unaccounted-use","The shared change also reaches "+key+", which has no witness and no recorded reason",
                    "Add the use to accounted with a reason, or narrow the patch to the witnessed uses.",u.pointer);
            }
        }
        for (const key of accounted.keys()) {
            if (!uses.some(u=>u.operation+" "+u.wire===key)) fail(entry.id,"stale-account","Accounted use "+key+" is not changed by the patch",
                "Remove it from accounted.");
        }
        if (recordingsCited.length && !witnessed.size) {
            fail(entry.id,"failed-witness","No cited row supports the change","Cite rows that fail at the changed field.");
        }
        for (const id of entry.claims ?? []) {
            const claim=claims.get(id),verdict=audit[id];
            if (!claim) { fail(entry.id,"unknown-claim","Claim "+id+" is not in the model","Cite an existing claim."); continue; }
            if (claim.label==="unknown" || !verdict || verdict.result!=="verified") {
                fail(entry.id,"stale-claim","Claim "+id+" is "+(claim.label==="unknown"?"unknown":"not verified by the evidence audit"),
                    "Run npm run model:evidence and cite a verified claim.");
            }
            const operation=sdkToOfficial.get(id.split(".")[0]);
            if (!operation || !entry.operations.includes(operation)) {
                fail(entry.id,"unrelated-claim","Claim "+id+" concerns an operation this entry does not change","Cite a claim on a changed operation.");
            }
        }
    }
    for (const entry of input.deviations) {
        const c=entry.caller;
        if (!c || !exists(c.file) || /(^|\/)(tests?|__tests__)\/|\.test\.|\.spec\./.test(c.file) || !read(c.file).includes(c.anchor)) {
            fail(entry.id,"deviation-caller","The deviation has no real caller ("+(c?.file ?? "none")+")",
                "Name the production source line that needs the local form, or drop the deviation.");
        } else {
            const line=quotedLine(read(c.file),c.anchor);
            if (line===undefined) fail(entry.id,"deviation-anchor","The quoted text of the caller is in "+c.file+" more than once",
                "Quote more of the source, so that the text names one place.");
            else if (c.line!==line) fail(entry.id,"deviation-line","The quoted text of the caller starts at "+c.file+":"+line+", not at line "+c.line,
                "Run npm run spec:corrections -- --write.");
        }
        if (typeof entry.wanted!=="string" || !entry.wanted.trim()) {
            fail(entry.id,"deviation-probe","The deviation has no outstanding probe","Describe the recording that would decide it.");
        }
    }
    for (const entry of input.prose) for (const e of entry.evidence ?? []) if (e.kind==="document") documentOk(entry.id,e);
    for (const entry of input.regularities) {
        if (!entry.scan || !Number.isInteger(entry.scan.consistentRows) || !entry.scan.context) {
            fail(entry.id,"regularity-scan","A regularity needs its scan size and context","Record the denominator and the recording context.");
        }
        // A narrower enum lists only values that the capture lists too.
        if (entry.pointer?.endsWith("/enum") && Array.isArray(entry.before?.value)) {
            const added=entry.after.value.filter(value=>!entry.before.value.includes(value));
            if (added.length) fail(entry.id,"regularity-wider","A regularity lists "+added.join(", ")+", which the capture does not",
                "Keep only recorded values that the capture lists, or remove the entry.",entry.pointer);
        }
    }
    return out;
}
