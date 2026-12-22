// npm run spec:corrections — apply the reviewed corrections to the pinned
// capture and check the proposed contract. Each check runs on its own; a
// check that cannot run is reported apart from one that fails.
//   node scripts/spec/spec-corrections.mjs           check, and compare the committed handover
//   node scripts/spec/spec-corrections.mjs --write   set the line of each quoted source text, then regenerate the handover after the checks pass
// Exit 0 when every check passes, 1 when one fails, 2 when one could not run.
import { chmodSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ROOT, parseSpec } from "../official-openapi-report.mjs";
import { recordings, sealedProposal } from "../model/recordings.mjs";
import { loadProposal, effects, Finding } from "./corrections.mjs";
import { inventory } from "./decompose.mjs";
import { HANDOVER, handoverFiles } from "./handover.mjs";
import { CITABLE, LIMITS, evidenceFindings, ineffectiveSiblings, modelOperations, quotedLine, recordedFacts, wireEquality } from "./offer.mjs";
import { delta, loadCapture } from "./official.mjs";
import { buildSdkSpec, namesProblems } from "./sdk-spec.mjs";
import { createHash } from "node:crypto";
import { canonical } from "./schema.mjs";
import { wireForm } from "./wire-form.mjs";
import { isDirectInvocation } from "../lib/script-files.mjs";

const finding=(check,f)=>new Finding({check,ran:true,...f});

// S2. Every citable row against the proposal, each unavailable facet by a
// named limitation; the reserved pools in aggregate only.
export function checkRecordings(proposal,{corpus=recordings(),sealed=sealedProposal,acknowledged}={}) {
    const out=[];
    const {totals,violations}=recordedFacts(proposal,{corpus});
    for (const v of violations) out.push(finding("S2",{id:v.operation,rule:"violation",source:"recordings",pointer:v.path,
        message:v.rows+" recorded rows in "+v.files+" files violate the proposal at "+v.path+" of "+v.operation,
        next:"Add a correction that loosens this field with the cited rows, or fix the patch that narrowed it."}));
    for (const reason of Object.keys(totals.unavailable)) if (!LIMITS[reason]) {
        out.push(finding("S2",{rule:"unnamed-limit",source:"scripts/spec/offer.mjs",message:"Facets unavailable for an unnamed reason "+reason,
            next:"Name the recorder limitation in LIMITS."}));
    }
    let reserved;
    try {
        reserved=sealed(proposal);
    } catch (error) {
        out.push(new Finding({check:"S2",ran:false,rule:"reserved",source:"reserved pools",message:error.message,
            next:"Restore the reserved recordings and rerun."}));
    }
    if (reserved && acknowledged) {
        for (const pool of ["heldOut","other"]) if (reserved[pool].contradicts!==acknowledged[pool]) {
            out.push(finding("S2",{rule:"reserved",source:"reserved pools",
                message:"The reserved "+pool+" pool contradicts "+reserved[pool].contradicts+" facet checks; "+acknowledged[pool]+" are acknowledged",
                next:"Only aggregate counts are available. Review the newest corrections, then update the acknowledged counts deliberately."}));
        }
    }
    return {findings:out,totals,reserved};
}

// S3. The SDK spec renames only.
export function checkNames(proposal,proposalText,names) {
    const out=[];
    for (const message of namesProblems(names,proposal)) out.push(finding("S3",{rule:"names",source:"spec/model/sdk-names.json",message,
        next:"Fix the entry so it names one official operation."}));
    if (out.length) return {findings:out};
    let sdk;
    try { sdk=buildSdkSpec(proposal,names); } catch (error) {
        return {findings:[finding("S3",{rule:"names",source:"spec/model/sdk-names.json",message:error.message,next:"Fix the names file."})]};
    }
    for (const f of wireEquality(proposalText,JSON.stringify(sdk),parseSpec)) out.push(finding("S3",{id:f.operation,rule:f.rule,
        source:"spec/model/sdk-names.json",message:f.message,next:"A name may not change the wire. Move the change to a correction or a typed local refinement."}));
    for (const s of ineffectiveSiblings(proposal)) out.push(finding("S3",{rule:"ineffective-sibling",source:"spec/model/corrections.json",
        pointer:s.pointer,message:"OpenAPI 3.0 ignores "+s.keys.join(", ")+" beside $ref at "+s.pointer,
        next:"Correct the referenced schema or wrap the reference in allOf."}));
    return {findings:out,sdk};
}

function claimSet(root,operations) {
    const claims=new Map();
    for (const op of operations) {
        const derived=JSON.parse(readFileSync(resolve(root,"spec/model/derived",op.operationId+".json"),"utf8"));
        for (const c of derived.claims) claims.set(c.id,c);
    }
    return {claims,audit:JSON.parse(readFileSync(resolve(root,"spec/model/audit.json"),"utf8")).claims};
}

// The facts the handover limits state, measured here, not copied.
function handoverFacts({capture,input,proposal,corpus,totals,operations}) {
    const previous=loadCapture("rest-2026-11-29");
    const change=delta(previous.doc,capture.doc);
    // The frozen wire digests of the old SDK file (spec/migration, A.1),
    // against the same digests of the capture it was measured with.
    const digest=value=>createHash("sha256").update(canonical(value)).digest("hex");
    const old=JSON.parse(readFileSync(resolve(ROOT,"spec/migration/old-wire.json"),"utf8")).routes;
    const now=Object.fromEntries([...wireForm(previous.doc).operations].map(([k,v])=>[k,{wire:digest(v.wire),
        facets:Object.fromEntries(Object.entries(v.wire).map(([f,x])=>[f,digest(x)]))}]));
    const differs=facet=>Object.keys(old).filter(k=>!now[k] || old[k].facets[facet]!==now[k].facets[facet]).length;
    let elevationRows=0,developerRows=0,success=0,emptySuccess=0;
    for (const {record,run} of corpus.runs(CITABLE)) for (const row of run.rows) {
        // Developer-workspace sessions share the derive pool, not the Trial setup.
        if (record.pool==="derive" && record.feature?.startsWith("developer-")) developerRows++;
        else if (record.pool==="derive") elevationRows++;
        if (record.pool!=="historical" && row.status>=200 && row.status<300) {
            success++;
            if (row.response==null) emptySuccess++;
        }
    }
    return {
        sdkToOfficial:new Map(operations.map(o=>[o.operationId,o.official.operationId])),
        regularities:input.regularities.length,rows:totals.rows,elevationRows,developerRows,accepted:totals.accepted,success,emptySuccess,
        liveRows:input.corrections.flatMap(e=>e.evidence ?? []).filter(e=>e.purpose==="outcomes").reduce((n,e)=>n+e.rows.length,0),
        operations:Object.keys(old).length,
        oldDistance:{routes:Object.keys(old).filter(k=>!now[k] || old[k].wire!==now[k].wire).length,
            parameters:differs("parameters"),responses:differs("responses"),requestBody:differs("requestBody"),security:differs("security")},
        delta:{routes:change.routes.changed.length,schemas:change.schemas.changed.length},
        previous:previous.capture.captured,capture:capture.capture,proposal,
    };
}

// S4. Two generations, compared with each other and with the committed set.
export function checkDeterminism(make,root=ROOT) {
    const out=[];
    const first=make(),second=make();
    for (const path of new Set([...first.keys(),...second.keys()])) {
        if (first.get(path)!==second.get(path)) out.push(finding("S4",{rule:"nondeterministic",source:path,message:"Two generations of "+path+" differ",
            next:"Remove the order, time or environment dependence from the generator."}));
    }
    out.push(...compareCommitted(first,root));
    return {findings:out,files:first};
}

export function compareCommitted(files,root=ROOT) {
    const out=[];
    const next="Run npm run spec:corrections -- --write and commit the result.";
    for (const [path,text] of files) {
        const at=resolve(root,path);
        if (!existsSync(at)) out.push(finding("S4",{rule:"missing",source:path,message:path+" is not committed",next}));
        else if (readFileSync(at,"utf8")!==text) out.push(finding("S4",{rule:"drift",source:path,message:path+" differs from its generation",next}));
    }
    const folder=resolve(root,"spec/handover");
    if (existsSync(folder)) {
        const expected=new Set([...files.keys()]);
        for (const name of readdirSync(folder).sort()) if (!expected.has("spec/handover/"+name)) {
            out.push(finding("S4",{rule:"orphan",source:"spec/handover/"+name,message:"spec/handover/"+name+" is not generated",
                next:"Delete the file or add it to the generator."}));
        }
    }
    return out;
}

// Write the whole set beside the target, then replace it. A failure before
// the replacement leaves the last good set in place.
export function writeHandover(files,root=ROOT) {
    const folder=resolve(root,"spec/handover");
    const staging=mkdtempSync(join(resolve(root,"spec"),".handover-"));
    try {
        chmodSync(staging,0o755);
        for (const [path,text] of files) writeFileSync(join(staging,path.slice("spec/handover/".length)),text);
        const old=folder+".old";
        rmSync(old,{recursive:true,force:true});
        if (existsSync(folder)) renameSync(folder,old);
        renameSync(staging,folder);
        rmSync(old,{recursive:true,force:true});
    } finally {
        rmSync(staging,{recursive:true,force:true});
    }
}

// The code above a quoted text moves its line. The text names the place, so the line follows from it.
export function withQuotedLines(corrections,read) {
    return {...corrections,deviations:corrections.deviations.map(entry=>{
        const line=entry.caller && quotedLine(read(entry.caller.file),entry.caller.anchor);
        return line===undefined?entry:{...entry,caller:{...entry.caller,line}};
    })};
}

function writeQuotedLines(root) {
    const file=resolve(root,"spec/model/corrections.json"),before=readFileSync(file,"utf8");
    const read=name=>{ const at=resolve(root,name); return existsSync(at)?readFileSync(at,"utf8"):""; };
    const after=JSON.stringify(withQuotedLines(JSON.parse(before),read),null,2)+"\n";
    if (after!==before) writeFileSync(file,after);
}

export function runAll({root=ROOT,write=false}={}) {
    const results=[];
    const record=(check,fn)=>{
        try {
            const value=fn();
            results.push(...value.findings);
            return value;
        } catch (error) {
            results.push(new Finding({check,ran:false,rule:"could-not-run",source:check,message:error.message,
                next:"Fix the input or environment named in the message and rerun."}));
            return undefined;
        }
    };
    if (write) writeQuotedLines(root);
    const loaded=record("S1",()=>loadProposal(root));
    if (!loaded?.proposal) return {results,checks:{}};
    const {input,capture,proposal,proposalText,exported}=loaded;
    const corpus=recordings(),operations=modelOperations(root);
    const s2=record("S2",()=>checkRecordings(proposal,{corpus,acknowledged:input.corrections.reserved?.acknowledged}));
    record("S3",()=>checkNames(proposal,proposalText,input.names));
    const effect=record("S5",()=>{
        const {byEntry,unexplained}=effects(capture.doc,proposal,input.corrections.corrections,inventory);
        const findings=unexplained.map(u=>finding("S5",{rule:"unexplained",source:"spec/model/corrections.json",pointer:u.pointer,
            message:"The proposal changes "+u.wire+" of "+u.operation+" but no correction owns the change",next:"Give the change an entry."}));
        const {claims,audit}=claimSet(root,operations);
        for (const f of evidenceFindings({input:input.corrections,captureDoc:capture.doc,proposalDoc:proposal,byEntry,corpus,operations,claims,audit,
            exists:file=>existsSync(resolve(root,file)),read:file=>readFileSync(resolve(root,file),"utf8")})) {
            findings.push(finding("S5",{source:"spec/model/corrections.json",...f}));
        }
        return {findings,byEntry};
    });
    let files;
    if (s2 && effect) {
        const state={input:input.corrections,capture,proposal,exported,byEntry:effect.byEntry,corpus,
            facts:handoverFacts({capture,input:input.corrections,proposal,corpus,totals:s2.totals,operations})};
        state.facts.reserved=s2.reserved;
        const s4=record("S4",()=>write?{findings:[],files:handoverFiles(state)}:checkDeterminism(()=>handoverFiles(state),root));
        files=s4?.files;
    }
    const failed=results.some(r=>r.ran!==false);
    if (write && files && !failed) writeHandover(files,root);
    return {results,files,totals:s2?.totals,reserved:s2?.reserved};
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    const write=process.argv.includes("--write");
    const {results,totals,reserved}=runAll({write});
    for (const r of results) console.error(r.toString());
    if (totals) console.log("S2 citable rows "+totals.rows+", accepted "+totals.accepted+", violations "+totals.violations+
        (reserved?"; reserved pools (aggregate) contradicts heldOut "+reserved.heldOut.contradicts+", other "+reserved.other.contradicts:""));
    const notRun=results.filter(r=>r.ran===false),failed=results.filter(r=>r.ran!==false);
    for (const check of ["S1","S2","S3","S4","S5"]) {
        const mine=results.filter(r=>r.check===check);
        console.log(check+" "+(mine.some(r=>r.ran===false)?"could not run":mine.length?"failed ("+mine.length+")":"passed"));
    }
    if (!results.length && write) console.log("Wrote "+Object.values(HANDOVER).join(", "));
    process.exitCode=notRun.length?2:failed.length?1:0;
}
