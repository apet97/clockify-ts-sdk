// The hand-over package for Clockify: the proposed contract, the machine
// list of decisions and the same decisions for a reader. Pure: takes
// checked inputs, returns file contents; nothing here writes or reads the
// previous output.
import { HTTP_METHODS } from "../official-openapi-report.mjs";
import { sha256Hex } from "../live/live-evidence-attestation.mjs";
import { formatPointer, get, parsePointer } from "./patch.mjs";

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
    return field+": <"+facet+">";
}

function excerpts(entry,index,corpus) {
    const out=[];
    for (const evidence of (entry.evidence ?? []).filter(e=>e.kind==="recording")) {
        for (const location of evidence.rows ?? []) {
            if (out.length===3) return out;
            const {record,row}=corpus.cite(location,/^\/responses\/\d{3}$/.test(evidence.wire)?"outcome":"presence");
            out.push({method:row.method ?? "",path:index.get(evidence.official)?.path ?? "",status:row.status,
                field:fieldExcerpt(evidence,row),recorded:day(record.cassette),context:contextOf(row)});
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
        "Recordings can loosen the official schema. They cannot tighten it. The "+f.regularities+
            " regularities in list D are narrower forms that held in every retained reply; none is offered as a correction.",
        "Of the "+f.rows+" citable rows, "+f.elevationRows+" form the original Trial elevation corpus, recorded with one API key on a Trial "+
            "workspace in the global region, and "+f.developerRows+" come from developer-workspace sessions, recorded with one API key on an "+
            "Enterprise workspace in the global region. The other "+(f.rows-f.elevationRows-f.developerRows)+" are historical status-only, "+
            "interrupted and timing rows from the Trial setup. Supplemental add-on scope recordings are not cited here.",
        "The recorder keeps a fixed list of field names written from the earlier SDK spec. A field Clockify returns that is not on the list cannot be found in these recordings.",
        "Recorded requests were built by the SDK's own client. They show what Clockify accepted ("+f.accepted+" accepted requests), "+
            "not what else it accepts or refuses. The recording check is strong for replies and weak for requests.",
        "No REST recording of the original corpus keeps an error message, so no correction here rests on one. This does not apply to the supplemental add-on scope recordings, which do keep message templates.",
        f.emptySuccess+" of "+f.success+" successful replies in the citable rows store no body. They show a status and nothing else.",
        "How far the SDK's own corrected file differed from the official document was unknown before Sprint 1.1 measured it. "+
            "Measured: "+f.oldDistance.routes+" of "+f.operations+" routes differ (parameter sets "+f.oldDistance.parameters+
            ", response sets "+f.oldDistance.responses+", request bodies "+f.oldDistance.requestBody+", security "+
            f.oldDistance.security+"; groups overlap). Nothing is offered because the old file had it.",
        "The official document moves. The "+f.capture.captured+" capture changed the resolved responses of "+f.delta.routes+
            " operations and "+f.delta.schemas+" schemas against the "+f.previous+" capture. Every correction tests the exact "+
            f.capture.captured+" bytes (SHA-256 "+f.capture.raw.sha256+") and fails by itself when that text changes.",
    ];
}

export function handoverFiles({input,capture,proposal,exported,byEntry,facts,corpus}) {
    const index=operationIndex(capture.doc);
    const proposalText=JSON.stringify(proposal,null,2)+"\n";
    const sdkToOfficial=facts.sdkToOfficial;
    const corrections=input.corrections.map(entry=>{
        const uses=byEntry.get(entry.id) ?? [];
        const recordingsCited=(entry.evidence ?? []).filter(e=>e.kind==="recording").map(e=>({...e,official:sdkToOfficial.get(e.operation)}));
        const withOfficial={...entry,evidence:[...recordingsCited,...(entry.evidence ?? []).filter(e=>e.kind!=="recording")]};
        return {
            id:entry.id,title:entry.title,label:LABEL(entry),rationale:entry.reason,
            operations:entry.operations.map(id=>({operationId:id,method:index.get(id)?.method,path:index.get(id)?.path})),
            changes:beforeAfter(entry,proposal),
            witnesses:recordingsCited.reduce((n,e)=>n+(e.count ?? e.rows.length),0),
            witnessFiles:recordingsCited.reduce((n,e)=>n+(e.files ?? 0),0),
            documents:(entry.evidence ?? []).filter(e=>e.kind==="document").map(({pointer,quote})=>({pointer,quote})),
            context:[...new Set(excerpts(withOfficial,index,corpus).map(x=>x.context))],
            excerpts:excerpts(withOfficial,index,corpus),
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
const show=v=>v.absent?"absent":v.sha256?"(value of "+v.bytes+" bytes, SHA-256 "+v.sha256.slice(0,12)+"…)":code(JSON.stringify(v.value));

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
        "`corrections.json` holds the same decisions and the complete patch in application order. Each entry's patch starts with "+
        "`test` operations that state what the document says today, so it fails by itself if that text has changed.","");
    out.push("## Corrections","");
    for (const e of m.corrections) {
        out.push("### "+e.title,"");
        out.push("- ID: "+code(e.id)+". Label: "+e.label+". Witness rows: "+e.witnesses+".");
        out.push("- Operations: "+e.operations.map(o=>code(o.operationId)+" ("+o.method+" "+o.path+")").join(", ")+".");
        out.push("- Why: "+e.rationale);
        for (const ch of e.changes) out.push("- "+code(ch.pointer)+": "+show(ch.before)+" → "+show(ch.after)+".");
        if (e.documents.length) for (const d of e.documents) out.push("- The document says at "+code(d.pointer)+": "+code(d.quote.length>160?d.quote.slice(0,157)+"…":d.quote)+".");
        if (e.context.length) out.push("- Recorded context: "+e.context.join("; ")+".");
        for (const x of e.excerpts) out.push("- Excerpt: "+x.method+" "+x.path+" → "+x.status+", "+code(x.field)+", recorded "+x.recorded+".");
        if (e.carried.length) out.push("- Also reaches "+e.carried.length+" operation uses of the same definition without their own witness; the change only loosens them.");
        out.push("- Check: "+e.reproduce,"");
    }
    out.push("## A. Local deviations the SDK keeps, not offered","");
    if (!m.deviations.length) out.push("None.");
    for (const d of m.deviations) out.push("- **"+d.title+"** ("+code(d.id)+"). "+d.reason+" Wanted probe: "+d.wanted);
    out.push("","## B. Earlier corrections Clockify has since made","");
    if (!m.upstream.length) out.push("None. No difference measured against the 29 November capture was resolved by the "+m.capture.captured+" capture.");
    for (const u of m.upstream) out.push("- **"+u.title+"** ("+code(u.id)+"). "+u.reason);
    out.push("","## C. Prose that disagrees with the schemas, outside OpenAPI","");
    if (!m.prose.length) out.push("None.");
    for (const p of m.prose) {
        out.push("- **"+p.title+"** ("+code(p.id)+"). "+p.reason);
        for (const d of p.documents) out.push("  - At "+code(d.pointer)+": "+code(d.quote.length>160?d.quote.slice(0,157)+"…":d.quote));
    }
    out.push("","## D. Regularities seen, not offered","");
    out.push("Each held in every retained reply of the stated scan. Recordings cannot show that Clockify never sends another form.","");
    for (const r of m.regularities) out.push("- **"+r.title+"** ("+code(r.id)+"). "+code(r.pointer)+": "+show(r.before)+" → "+show(r.after)+
        ". Scan: "+r.scan.consistentRows+" rows over "+r.scan.uses+" operation uses; "+r.scan.context+".");
    out.push("");
    return out.join("\n");
}
