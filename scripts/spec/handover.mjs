// The hand-over package for Clockify: the proposed contract, the machine
// list of decisions and the same decisions for a reader. Pure: takes
// checked inputs, returns file contents; nothing here writes or reads the
// previous output.
import { HTTP_METHODS } from "../official-openapi-report.mjs";
import { sha256Hex } from "../live/live-evidence-attestation.mjs";
import { formatPointer, get, parsePointer } from "./patch.mjs";
import { purposeOf } from "./offer.mjs";

export const HANDOVER={
    markdown:"spec/handover/CORRECTIONS.md",
    json:"spec/handover/corrections.json",
    proposal:"spec/handover/clockify.proposed.openapi.json",
};

const operationIndex=doc=>{
    const map=new Map();
    for (const [path,item] of Object.entries(doc.paths)) for (const m of HTTP_METHODS) {
        if (item[m]) map.set(item[m].operationId,{method:m.toUpperCase(),path,pointer:formatPointer(["paths",path,m])});
    }
    return map;
};

const day=cassette=>{
    const m=/(20\d{2})(\d{2})(\d{2})\d{6,}/.exec(cassette);
    return m?m[1]+"-"+m[2]+"-"+m[3]:"undated";
};

const tokenName={apiKey:"API key",addon:"add-on token"};
const contextOf=row=>[tokenName[row.tokenType]??row.tokenType,row.plan,row.region].filter(Boolean).join(", ") || "context not recorded";

// The one field a witness concerns, without names, identifiers or bodies.
function fieldExcerpt(evidence,row) {
    if (/^\/responses\/\d{3}$/.test(evidence.wire)) return "status "+row.status+" (body not quoted)";
    const t=parsePointer(evidence.wire);
    const facet=t.at(-1);
    const names=[];
    for (let i=t.indexOf("schema")+1;i<t.length-1;i++) {
        if (t[i]==="properties") names.push(t[++i]);
        else if (t[i]==="items") names.push("[]");
    }
    const field=names.join(".").replaceAll(".[]","[]") || "(body)";
    if (facet==="nullable") return field+": null";
    if (facet==="type") return field+": <a value of another JSON type>";
    if (facet==="enum") return field+": <a value outside the published enum>";
    if (facet==="oneOf") return field+": <a value that no published form allows>";
    return field+": <"+facet+">";
}

function excerpts(entry,index,corpus) {
    const out=[];
    for (const evidence of (entry.evidence ?? []).filter(e=>e.kind==="recording")) {
        for (const location of evidence.rows ?? []) {
            if (out.length===3) return out;
            const {record,run,row}=corpus.cite(location,purposeOf(evidence));
            out.push({method:row.method ?? "",path:index.get(evidence.official)?.path ?? "",status:row.status,
                field:fieldExcerpt(evidence,row),recorded:record.pool==="measured"?run.recordedAt.slice(0,10):day(record.cassette),context:contextOf(row)});
        }
    }
    return out;
}

const LABEL=entry=>(entry.evidence ?? []).some(e=>e.kind==="recording")?"observed":"documented";

// Before and after values, read from the tests and the proposal.
function beforeAfter(entry,proposal) {
    const tests=entry.patch.filter(op=>op.op==="test");
    const changed=[...new Set(entry.patch.filter(op=>op.op!=="test").flatMap(op=>[op.path,op.from].filter(Boolean)))];
    return changed.map(pointer=>{
        const at=pointer.replace(/\/-$/,"");
        let after;
        try { after=get(proposal,at); } catch { after=undefined; }
        const test=tests.find(t=>pointer===t.path || pointer.startsWith(t.path+"/"));
        let before;
        if (test) {
            const rest=pointer.slice(test.path.length);
            try { before=rest?get(test.value,rest.replace(/\/-$/,"")):test.value; } catch { before=undefined; }
        }
        return {pointer,before:summarize(before),after:summarize(after)};
    });
}

function summarize(value) {
    if (value===undefined) return {absent:true};
    const text=JSON.stringify(value);
    return text.length>300?{sha256:sha256Hex(text),bytes:Buffer.byteLength(text)}:{value};
}

// The eight limits of W1-deep §3.3, scoped to the populations they count.
export function limits(f) {
    return [
        "Recordings can loosen the official schema but cannot tighten it. The "+f.regularities+
            " regularities in list D are narrower forms that held in every retained reply, and none is a correction.",
        "Of the "+f.rows+" citable rows, "+f.elevationRows+" are the original Trial elevation corpus (one API key, Trial workspace, global region), "+
            "and "+f.developerRows+" come from developer-workspace sessions (one API key, Enterprise workspace, global region). The other "+
            (f.rows-f.elevationRows-f.developerRows)+" are historical status-only, interrupted and timing rows from the Trial setup. "+
            "Supplemental add-on scope recordings are not cited here. The corrections also cite "+f.liveRows+
            " rows of live recordings from the developer workspace, which these counts leave out.",
        "The recorder keeps a fixed list of field names from the earlier SDK spec. These recordings cannot show a field that is not on the list.",
        "The SDK's own client built the recorded requests. They show what Clockify accepted ("+f.accepted+" accepted requests), "+
            "not what else it accepts or refuses. So the recording check is strong for replies and weak for requests.",
        "No REST recording of the original corpus keeps an error message, so no correction here rests on one. The supplemental add-on scope recordings do keep message templates.",
        f.emptySuccess+" of "+f.success+" successful replies in the citable rows store no body. They show a status and nothing else.",
        "The SDK's earlier corrected file differed from the official document on "+f.oldDistance.routes+" of "+f.operations+
            " routes (parameter sets "+f.oldDistance.parameters+", response sets "+f.oldDistance.responses+", request bodies "+
            f.oldDistance.requestBody+", security "+f.oldDistance.security+"; groups overlap). Nothing is offered because that file had it.",
        "The official document changes. The "+f.capture.captured+" capture changed the resolved responses of "+f.delta.routes+
            " operations and "+f.delta.schemas+" schemas against the "+f.previous+" capture. Every correction tests the exact "+
            f.capture.captured+" bytes (SHA-256 "+f.capture.raw.sha256+") and fails by itself when that text changes.",
    ];
}

export function handoverFiles({input,capture,proposal,exported,byEntry,facts,corpus}) {
    const index=operationIndex(capture.doc);
    const proposalText=JSON.stringify(proposal,null,2)+"\n";
    const corrections=input.corrections.map(entry=>{
        const uses=byEntry.get(entry.id) ?? [];
        const recordingsCited=(entry.evidence ?? []).filter(e=>e.kind==="recording").map(e=>({...e,official:facts.sdkToOfficial.get(e.operation)}));
        const withOfficial={...entry,evidence:[...recordingsCited,...(entry.evidence ?? []).filter(e=>e.kind!=="recording")]};
        const rows=excerpts(withOfficial,index,corpus);
        return {
            id:entry.id,title:entry.title,label:LABEL(entry),rationale:entry.reason,
            operations:entry.operations.map(id=>({operationId:id,method:index.get(id)?.method,path:index.get(id)?.path})),
            changes:beforeAfter(entry,proposal),
            witnesses:recordingsCited.reduce((n,e)=>n+(e.count ?? e.rows.length),0),
            witnessFiles:recordingsCited.reduce((n,e)=>n+(e.files ?? 0),0),
            documents:(entry.evidence ?? []).filter(e=>e.kind==="document").map(({pointer,quote})=>({pointer,quote})),
            context:[...new Set(rows.map(x=>x.context))],
            excerpts:rows,
            carried:(entry.accounted ?? []).map(({operation,wire})=>({operation,wire})),
            patch:entry.patch,
            reproduce:"Apply this patch to the capture with any RFC 6902 tool; every test must hold. Then validate the cited reply field against the result.",
        };
    });
    const list=(name,map)=>input[name].map(map);
    const machine={
        capture:{id:capture.capture.id,url:capture.capture.url,captured:capture.capture.captured,sha256:capture.capture.raw.sha256,bytes:capture.capture.raw.bytes},
        proposal:{file:HANDOVER.proposal,sha256:sha256Hex(proposalText)},
        counts:{corrections:corrections.length,patchOperations:exported.length,
            operations:new Set(corrections.flatMap(c=>c.operations.map(o=>o.operationId))).size,
            observed:corrections.filter(c=>c.label==="observed").length,documented:corrections.filter(c=>c.label==="documented").length,
            deviations:input.deviations.length,upstream:input.upstream.length,prose:input.prose.length,regularities:input.regularities.length},
        limits:limits(facts),
        reserved:facts.reserved?{contradicts:{heldOut:facts.reserved.heldOut.contradicts,other:facts.reserved.other.contradicts},
            note:"Facet checks in the reserved recording pools that still contradict the proposal, counted once per side. Aggregate only; no row or path is disclosed."}:undefined,
        corrections,
        deviations:list("deviations",d=>({id:d.id,title:d.title,reason:d.reason,operations:d.operations,targets:d.targets,wanted:d.wanted})),
        upstream:list("upstream",u=>({id:u.id,title:u.title,reason:u.reason,operations:u.operations})),
        prose:list("prose",p=>({id:p.id,title:p.title,reason:p.reason,operations:p.operations,
            documents:(p.evidence ?? []).filter(e=>e.kind==="document").map(({pointer,quote})=>({pointer,quote}))})),
        regularities:list("regularities",r=>({id:r.id,title:r.title,operations:r.operations,pointer:r.pointer,before:r.before,after:r.after,scan:r.scan})),
        patch:exported,
    };
    const files=new Map([[HANDOVER.proposal,proposalText],[HANDOVER.json,JSON.stringify(machine,null,2)+"\n"],
        [HANDOVER.markdown,markdown(machine)]]);
    return files;
}

const code=v=>"`"+String(v).replaceAll("`","'")+"`";
// The markdown states these once; an entry names only what differs.
const USUAL_REASON="Recorded replies or accepted requests violate the official schema at this place. The change loosens only the failing facet.";
const USUAL_CONTEXT="API key, TRIAL, global";
const KEPT_REASON="No recording or Clockify document decides this difference, and an SDK caller depends on it.";
const statusOnly=status=>"Recorded reply status "+status+". The recordings keep the status; they establish no body, cause or permission rule.";
function show(v) {
    if (v.absent) return "absent";
    if (v.sha256) return "(value of "+v.bytes+" bytes, SHA-256 "+v.sha256.slice(0,12)+"…)";
    const d=v.value?.description;
    const status=typeof d==="string" && Object.keys(v.value).length===1 && /^Recorded reply status (\d{3})\./.exec(d)?.[1];
    return status && d===statusOnly(status)?"declared (status only)":code(JSON.stringify(v.value));
}
const quote=v=>code(v.length>160?v.slice(0,157)+"…":v);
function excerptLines(excerpts) {
    const seen=new Map();
    for (const x of excerpts) {
        const field=x.field==="status "+x.status+" (body not quoted)"?"":", "+code(x.field);
        const line=x.method+" "+x.path+" → "+x.status+field+", recorded "+x.recorded;
        seen.set(line,(seen.get(line) ?? 0)+1);
    }
    return [...seen].map(([line,n])=>"- Excerpt: "+line+(n>1?" ("+n+" rows)":"")+".");
}

function markdown(m) {
    const out=[];
    const c=m.counts;
    out.push("# Proposed corrections to the Clockify OpenAPI document","");
    out.push("Generated from the Clockify SDK's reviewed corrections. Do not edit by hand: change `spec/model/corrections.json` and regenerate.","");
    out.push("Document: "+m.capture.url+", captured "+m.capture.captured+", "+m.capture.bytes+" bytes, SHA-256 "+code(m.capture.sha256)+".","");
    out.push("## Counts","");
    out.push("| Item | Count |","| --- | ---: |");
    for (const [k,v] of [["Corrections offered",c.corrections],["Observed in recordings",c.observed],["Documented by Clockify's own text",c.documented],
        ["JSON Patch operations",c.patchOperations],["Official operations changed",c.operations],["Local deviations not offered",c.deviations],
        ["Upstream resolutions",c.upstream],["Prose inconsistencies",c.prose],["Regularities, not offered",c.regularities]]) out.push("| "+k+" | "+v+" |");
    if (m.reserved) out.push("","Reserved recordings, aggregate only: "+m.reserved.contradicts.heldOut+" held-out and "+
        m.reserved.contradicts.other+" other facet checks still contradict the proposal. They are reported, not used to write corrections.");
    out.push("","## Limits of this evidence","");
    m.limits.forEach((l,i)=>out.push((i+1)+". "+l));
    out.push("","## How to apply","");
    out.push("`clockify.proposed.openapi.json` is the captured document with every correction applied, in Clockify's own names. "+
        "`corrections.json` holds the same decisions and the complete patch in application order. The patch of each entry starts with "+
        "`test` operations that state what the document says today. So it fails by itself if that text has changed.","");
    out.push("To check an entry:","");
    out.push("1. Apply its patch to the capture with any RFC 6902 tool. Every `test` operation must hold.");
    out.push("2. Validate the cited reply field against the result.","");
    out.push("## How to read an entry","");
    out.push("- An entry with no \"Why\" line has the usual reason: "+USUAL_REASON);
    out.push("- An observed entry with no context line was recorded with an API key on a Trial workspace in the global region.");
    out.push("- \"Declared (status only)\" adds a response whose whole content is the description "+code(statusOnly("<status>"))+"");
    out.push("- An excerpt never quotes a reply body.","");
    out.push("## Corrections","");
    for (const e of m.corrections) {
        out.push("### "+e.title,"");
        out.push("- ID: "+code(e.id)+", "+e.label+", witness rows: "+e.witnesses+".");
        out.push("- Operations: "+e.operations.map(o=>code(o.operationId)+" ("+o.method+" "+o.path+")").join(", ")+".");
        if (e.rationale!==USUAL_REASON) out.push("- Why: "+e.rationale);
        for (const ch of e.changes) out.push("- "+code(ch.pointer)+": "+show(ch.before)+" → "+show(ch.after)+".");
        for (const d of e.documents) out.push("- The document says at "+code(d.pointer)+": "+quote(d.quote)+".");
        const context=e.context.join("; ");
        if (context && context!==USUAL_CONTEXT) out.push("- Recorded context: "+context+".");
        out.push(...excerptLines(e.excerpts));
        if (e.carried.length) out.push("- Also loosens "+e.carried.length+" operation uses of the same definition that have no witness of their own.");
        out.push("");
    }
    out.push("## A. Local deviations the SDK keeps, not offered","");
    if (!m.deviations.length) out.push("None.");
    else out.push("Unless an entry gives another reason: "+KEPT_REASON+" Each entry ends with the probe that can decide it.","");
    for (const d of m.deviations) out.push("- **"+d.title.replace(/: the SDK keeps its local form$/,"")+"** ("+code(d.id)+"). "+
        (d.reason===KEPT_REASON?"":d.reason+" ")+"Probe: "+d.wanted);
    out.push("","## B. Earlier corrections Clockify has since made","");
    if (!m.upstream.length) out.push("None. No difference measured against the 29 November capture was resolved by the "+m.capture.captured+" capture.");
    for (const u of m.upstream) out.push("- **"+u.title+"** ("+code(u.id)+"). "+u.reason);
    out.push("","## C. Prose that disagrees with the schemas, outside OpenAPI","");
    if (!m.prose.length) out.push("None.");
    for (const p of m.prose) {
        out.push("- **"+p.title+"** ("+code(p.id)+"). "+p.reason);
        for (const d of p.documents) out.push("  - At "+code(d.pointer)+": "+quote(d.quote));
    }
    out.push("","## D. Regularities seen, not offered","");
    const usualScan="API key, Trial plan, global region (the original recording context)";
    out.push("Each held in every retained reply of its scan. Recordings cannot show that Clockify never sends another form. "+
        "A scan with no context used an API key on the Trial plan in the global region.","");
    for (const r of m.regularities) out.push("- **"+r.title.replace(/: held in every retained reply$/,"")+"** ("+code(r.id)+"). "+code(r.pointer)+": "+
        show(r.before)+" → "+show(r.after)+". Scan: "+r.scan.consistentRows+" rows, "+r.scan.uses+" operation uses"+
        (r.scan.context===usualScan?"":"; "+r.scan.context)+".");
    out.push("");
    return out.join("\n");
}
