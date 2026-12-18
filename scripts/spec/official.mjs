// Dated captures of the public OpenAPI document. Loading checks the pinned
// bytes; refreshing is the only writer and runs only when asked.
import { readFileSync, renameSync, writeFileSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { ROOT, OFFICIAL_OPENAPI_URL, parseSpec } from "../official-openapi-report.mjs";
import { sha256Hex } from "../live/live-evidence-attestation.mjs";
import { canonical, object } from "./schema.mjs";
import { wireForm, paired } from "./wire-form.mjs";

export const CAPTURES = "spec/official/captures.json";

export class CaptureError extends Error {
    constructor(rule,message) {
        super(message);
        this.name="CaptureError";
        this.rule=rule;
    }
}

export function registry(root=ROOT) {
    const data=JSON.parse(readFileSync(resolve(root,CAPTURES),"utf8"));
    const ids=new Set();
    for (const c of data.captures) {
        if (ids.has(c.id)) throw new CaptureError("registry","Repeated capture "+c.id);
        ids.add(c.id);
        if (c.url!==OFFICIAL_OPENAPI_URL || !/^\d{4}-\d{2}-\d{2}$/.test(c.captured)) {
            throw new CaptureError("registry","Capture "+c.id+" has an unexpected source or day");
        }
        if (!/^[0-9a-f]{64}$/.test(c.raw.sha256) || !/^[0-9a-f]{64}$/.test(c.file.sha256)) {
            throw new CaptureError("registry","Capture "+c.id+" lacks a raw or file digest");
        }
    }
    if (!ids.has(data.current)) throw new CaptureError("registry","The current capture is not registered");
    return data;
}

// Returns the parsed document of one capture after checking its bytes.
export function loadCapture(id,root=ROOT) {
    const data=registry(root);
    const capture=data.captures.find(c=>c.id===(id??data.current));
    if (!capture) throw new CaptureError("registry","Unknown capture "+id);
    const bytes=readFileSync(resolve(root,capture.file.path));
    if (bytes.length!==capture.file.bytes || sha256Hex(bytes)!==capture.file.sha256) {
        throw new CaptureError("hash","Capture file "+capture.file.path+" no longer matches "+capture.id);
    }
    if (capture.raw.retained && sha256Hex(bytes)!==capture.raw.sha256) {
        throw new CaptureError("hash","Capture "+capture.id+" is not stored as its raw bytes");
    }
    return {capture,bytes,doc:parseSpec(bytes.toString("utf8"),capture.file.path)};
}

const header=(headers,name)=>headers?.get?.(name) ?? null;

// A complete, successful, well-formed OpenAPI 3.0 document, or an error
// that names the rule it broke. Nothing is written here.
export function validateResponse({status,headers,bytes}) {
    if (status!==200) throw new CaptureError("status","Expected HTTP 200, got "+status);
    if (header(headers,"content-range")) throw new CaptureError("truncated","Partial content");
    const type=header(headers,"content-type");
    if (type && !/^application\/(?:[\w.+-]+\+)?json\b/i.test(type)) {
        throw new CaptureError("unexpected","Unexpected content type "+type);
    }
    const length=header(headers,"content-length");
    if (length!==null && Number(length)!==bytes.length) {
        throw new CaptureError("truncated","Received "+bytes.length+" of "+length+" bytes");
    }
    let text;
    try {
        text=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
    } catch {
        throw new CaptureError("malformed","The body is not UTF-8");
    }
    let doc;
    try {
        doc=JSON.parse(text);
    } catch (error) {
        // A complete document ends its top-level object; anything else
        // stopped early.
        const end=!/[}\]]\s*$/.test(text) || /end of (?:JSON )?input|Unterminated/i.test(error.message);
        throw new CaptureError(end?"truncated":"malformed","The body is not complete JSON: "+error.message);
    }
    if (!object(doc) || typeof doc.openapi!=="string") throw new CaptureError("unexpected","Not an OpenAPI document");
    if (!/^3\.0\.\d+$/.test(doc.openapi)) throw new CaptureError("unexpected","Unsupported OpenAPI version "+doc.openapi);
    if (!object(doc.info) || !object(doc.paths) || !Object.keys(doc.paths).length || !object(doc.components)) {
        throw new CaptureError("unexpected","The document lacks info, paths or components");
    }
    let form;
    try {
        form=wireForm(doc);
    } catch (error) {
        throw new CaptureError("unexpected","The document cannot be compared: "+error.message);
    }
    if (!form.operations.size) throw new CaptureError("unexpected","The document has no operations");
    return {doc,form,text};
}

// Route-level delta between two documents. Routes are matched by method and
// canonical path. Added and removed routes are listed, not rejected.
export function delta(before,after) {
    const a=wireForm(before),b=wireForm(after);
    const keys=[...new Set([...a.operations.keys(),...b.operations.keys()])].sort();
    const routes={added:[],removed:[],changed:[]};
    for (const key of keys) {
        const x=a.operations.get(key),y=b.operations.get(key);
        if (!x) routes.added.push(key);
        else if (!y) routes.removed.push(key);
        else {
            const facets=[...new Set([...Object.keys(x.wire),...Object.keys(y.wire)])]
                .filter(f=>canonical(x.wire[f])!==canonical(y.wire[f])).sort();
            const ids=x.operationId!==y.operationId;
            if (facets.length || ids) routes.changed.push({route:key,operationId:y.operationId,facets,
                ...(ids?{previousOperationId:x.operationId}:{})});
        }
    }
    const names=(doc,k)=>Object.keys(doc.components?.[k] ?? {});
    const members=(k)=>{
        const left=new Set(names(before,k)),right=new Set(names(after,k));
        return {added:[...right].filter(n=>!left.has(n)).sort(),removed:[...left].filter(n=>!right.has(n)).sort(),
            changed:[...right].filter(n=>left.has(n) && canonical(before.components[k][n])!==canonical(after.components[k][n])).sort()};
    };
    const paths=Object.keys(after.paths).filter(p=>p in before.paths && canonical(before.paths[p])!==canonical(after.paths[p])).sort();
    return {routes,schemas:members("schemas"),changedPaths:paths,operations:[a.operations.size,b.operations.size]};
}

function writeAtomic(path,bytes) {
    mkdirSync(dirname(path),{recursive:true});
    const temp=path+".tmp-"+process.pid;
    writeFileSync(temp,bytes);
    renameSync(temp,path);
}

// The only writer. Every check runs before the first byte is written; the
// registry is replaced last, so an interrupted refresh leaves the previous
// capture current.
export async function refreshOfficial({fetchImpl=globalThis.fetch,root=ROOT,today=new Date().toISOString().slice(0,10)}={}) {
    const data=registry(root);
    const previous=loadCapture(data.current,root);
    let response;
    try {
        response=await fetchImpl(OFFICIAL_OPENAPI_URL,{headers:{accept:"application/json"},redirect:"error"});
    } catch (error) {
        throw new CaptureError("network","Could not retrieve "+OFFICIAL_OPENAPI_URL+": "+error.message);
    }
    const bytes=Buffer.from(await response.arrayBuffer());
    const {doc,form}=validateResponse({status:response.status,headers:response.headers,bytes});
    const digest=sha256Hex(bytes);
    if (digest===previous.capture.raw.sha256) return {changed:false,current:previous.capture.id,sha256:digest};
    const known=data.captures.find(c=>c.raw.sha256===digest);
    if (known) {
        throw new CaptureError("history","The live document equals the older capture "+known.id+
            ". Record a fresh capture by hand only after reviewing why it reverted.");
    }
    let id="rest-"+today;
    if (data.captures.some(c=>c.id===id)) id+="-"+digest.slice(0,8);
    const file="spec/official/clockify.official."+id.slice(5)+".openapi.json";
    const deltaFile="spec/official/deltas/"+data.current+"--"+id+".json";
    if (existsSync(resolve(root,file)) || existsSync(resolve(root,deltaFile))) {
        throw new CaptureError("history","Refusing to overwrite "+file);
    }
    const change=delta(previous.doc,doc);
    const capture={id,url:OFFICIAL_OPENAPI_URL,captured:today,
        raw:{bytes:bytes.length,sha256:digest,retained:true},
        file:{path:file,bytes:bytes.length,sha256:digest,serialization:"raw response bytes"},
        paths:Object.keys(doc.paths).length,operations:form.operations.size,
        http:{lastModified:header(response.headers,"last-modified"),etag:header(response.headers,"etag")},
        delta:deltaFile,
        use:"Captured; corrections still apply to "+data.current+" until they are reconciled with this delta."};
    const next={...data,current:id,captures:[...data.captures,capture]};
    const written=[];
    try {
        writeAtomic(resolve(root,file),bytes);
        written.push(file);
        writeAtomic(resolve(root,deltaFile),JSON.stringify({from:data.current,to:id,...change},null,2)+"\n");
        written.push(deltaFile);
        writeAtomic(resolve(root,CAPTURES),JSON.stringify(next,null,2)+"\n");
    } catch (error) {
        for (const f of written) rmSync(resolve(root,f),{force:true});
        throw error;
    }
    return {changed:true,current:id,sha256:digest,delta:deltaFile,routes:change.routes};
}

export async function run() {
    try {
        const result=await refreshOfficial();
        if (!result.changed) console.log("Unchanged: the live document equals capture "+result.current+" ("+result.sha256+").");
        else {
            const r=result.routes;
            console.log("Captured "+result.current+" ("+result.sha256+"). Routes added "+r.added.length+", removed "+
                r.removed.length+", changed "+r.changed.length+". Delta: "+result.delta);
            console.log("Next: reconcile spec/model/corrections.json against the delta; npm run spec:corrections fails until then.");
        }
    } catch (error) {
        const rule=error instanceof CaptureError?error.rule:"error";
        console.error("spec:refresh-official — "+rule+": "+error.message+". The previous capture is unchanged.");
        process.exitCode=rule==="network"?2:1;
    }
}

if (process.argv[1]===new URL(import.meta.url).pathname) await run();
