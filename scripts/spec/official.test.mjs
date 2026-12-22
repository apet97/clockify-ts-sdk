import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT } from "../official-openapi-report.mjs";
import { CAPTURES, CaptureError, delta, loadCapture, refreshOfficial, registry, validateResponse } from "./official.mjs";

const current=registry().captures.find(c=>c.id==="rest-2026-12-18");
const original=readFileSync(resolve(ROOT,current.file.path));

function scratch() {
    const root=mkdtempSync(join(tmpdir(),"capture-"));
    mkdirSync(join(root,"spec/official"),{recursive:true});
    cpSync(resolve(ROOT,CAPTURES),join(root,CAPTURES));
    cpSync(resolve(ROOT,current.file.path),join(root,current.file.path));
    return root;
}
const snapshot=root=>{
    const files=readdirSync(join(root,"spec"),{recursive:true}).sort();
    return files.map(f=>f+":"+(f.endsWith(".json")?readFileSync(join(root,"spec",f)).length:"dir")).join("\n")+
        readFileSync(join(root,CAPTURES),"utf8");
};
const reply=(body,{status=200,headers={}}={})=>async()=>new Response(body,{status,
    headers:{"content-type":"application/json",...headers}});

test("the pinned capture loads only with its exact bytes", ()=>{
    const {capture,doc,bytes}=loadCapture();
    assert.equal(capture.id,"rest-2026-12-18");
    assert.equal(bytes.length,1328545);
    assert.equal(Object.keys(doc.paths).length,116);
    const root=scratch();
    try {
        const file=join(root,current.file.path);
        const changed=Buffer.from(original);
        changed[100]^=1;
        writeFileSync(file,changed);
        assert.throws(()=>loadCapture(undefined,root),e=>e instanceof CaptureError && e.rule==="hash");
    } finally { rmSync(root,{recursive:true,force:true}); }
});


test("no script and no test names a dated capture: each reads the current one through captures.json", ()=>{
    const files=execFileSync("git",["ls-files","--cached","--others","--exclude-standard","*.mjs","*.ts"],{cwd:ROOT,encoding:"utf8"}).split("\n").filter(file=>file && existsSync(resolve(ROOT,file)));
    assert.ok(files.length>500);
    assert.deepEqual(files.filter(file=>/clockify\.official\.\d/.test(readFileSync(resolve(ROOT,file),"utf8"))),[]);
});

test("an identical live document writes nothing", async()=>{
    const root=scratch();
    try {
        const before=snapshot(root);
        const result=await refreshOfficial({root,fetchImpl:reply(original),today:"2026-12-19"});
        assert.equal(result.changed,false);
        assert.equal(snapshot(root),before);
    } finally { rmSync(root,{recursive:true,force:true}); }
});

const doc=JSON.parse(original);
const variants={
    "truncated body":[reply(original.subarray(0,original.length-200)),"truncated"],
    "short against content-length":[reply(original.subarray(0,1000),{headers:{"content-length":String(original.length)}}),"truncated"],
    "partial content":[reply(original,{status:206,headers:{"content-range":"bytes 0-10/20"}}),"status"],
    "server error":[reply("oops",{status:503}),"status"],
    "malformed JSON":[reply("{\"openapi\": \"3.0.1\", \"paths\": {,}}"),"malformed"],
    "invalid UTF-8":[reply(Buffer.from([0x7b,0xff,0xfe,0x7d])),"malformed"],
    "HTML page":[reply("<html>maintenance</html>",{headers:{"content-type":"text/html"}}),"unexpected"],
    "OpenAPI 3.1":[reply(JSON.stringify({...doc,openapi:"3.1.0"})),"unexpected"],
    "Swagger 2":[reply(JSON.stringify({swagger:"2.0",paths:{}})),"unexpected"],
    "empty paths":[reply(JSON.stringify({...doc,paths:{}})),"unexpected"],
    "unsupported schema":[reply(JSON.stringify({...doc,components:{...doc.components,schemas:{...doc.components.schemas,
        Feature:{...doc.components.schemas.Feature,if:{}}}}})),"unexpected"],
    "network failure":[async()=>{ throw new Error("offline"); },"network"],
};

for (const [name,[fetchImpl,rule]] of Object.entries(variants)) {
    test("a "+name+" is rejected and the previous capture stays current", async()=>{
        const root=scratch();
        try {
            const before=snapshot(root);
            await assert.rejects(refreshOfficial({root,fetchImpl,today:"2026-12-19"}),
                e=>e instanceof CaptureError && e.rule===rule);
            assert.equal(snapshot(root),before);
            assert.equal(loadCapture(undefined,root).capture.id,"rest-2026-12-18");
        } finally { rmSync(root,{recursive:true,force:true}); }
    });
}

function changedDocument() {
    const next=structuredClone(doc);
    next.components.schemas.FeaturePlan.oneOf=[{type:"string",enum:["NEW_PLAN"]}];
    return Buffer.from(JSON.stringify(next));
}

test("a changed live document is a new dated capture with a fresh delta", async()=>{
    const root=scratch();
    try {
        const before=readFileSync(join(root,CAPTURES),"utf8");
        const result=await refreshOfficial({root,fetchImpl:reply(changedDocument()),today:"2026-12-20"});
        assert.equal(result.changed,true);
        assert.equal(result.current,"rest-2026-12-20");
        const data=registry(root);
        // The older entry is kept byte for byte, never relabelled.
        const old=JSON.parse(before);
        assert.deepEqual(data.captures.slice(0,old.captures.length),old.captures);
        assert.equal(data.current,"rest-2026-12-20");
        const added=data.captures.at(-1);
        assert.equal(added.raw.sha256,added.file.sha256);
        assert.notEqual(added.raw.sha256,current.raw.sha256);
        const change=JSON.parse(readFileSync(join(root,added.delta),"utf8"));
        assert.equal(change.from,"rest-2026-12-18");
        assert.deepEqual(change.schemas.changed,["FeaturePlan"]);
        assert.ok(change.routes.changed.length>0);
        assert.deepEqual(change.routes.added,[]);
        assert.equal(loadCapture(undefined,root).capture.id,"rest-2026-12-20");
        // The historical capture still loads under its own name.
        assert.equal(loadCapture("rest-2026-12-18",root).bytes.length,1328545);
        // A second change on the same day keeps both, under distinct names.
        const again=structuredClone(doc);
        again.info.title+=" (v2)";
        const second=await refreshOfficial({root,fetchImpl:reply(Buffer.from(JSON.stringify(again))),today:"2026-12-20"});
        assert.match(second.current,/^rest-2026-12-20-[0-9a-f]{8}$/);
        // Reverting to an older capture is not relabelled as new.
        const back=snapshot(root);
        await assert.rejects(refreshOfficial({root,fetchImpl:reply(original),today:"2026-12-21"}),
            e=>e.rule==="history");
        assert.equal(snapshot(root),back);
    } finally { rmSync(root,{recursive:true,force:true}); }
});

test("the December delta changes responses only, on 23 routes", ()=>{
    const old=loadCapture("rest-2026-11-29").doc;
    const change=delta(old,doc);
    assert.equal(change.routes.changed.length,23);
    assert.ok(change.routes.changed.every(r=>r.facets.length===1 && r.facets[0]==="responses"));
    assert.deepEqual(change.schemas.changed,["DateRangeV1Request","Feature","FeaturePlan","TimeEntryDtoImplV1","WebhookEventType"]);
    assert.deepEqual(change.changedPaths,["/v1/workspaces/{workspaceId}/clients"]);
});

test("validation accepts the pinned capture", ()=>{
    const headers=new Headers({"content-type":"application/json; charset=utf-8","content-length":String(original.length)});
    assert.equal(validateResponse({status:200,headers,bytes:original}).form.operations.size,175);
});
