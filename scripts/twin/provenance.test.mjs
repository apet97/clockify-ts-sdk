import assert from "node:assert/strict";
import test from "node:test";
import { rules } from "./probe-writes.mjs";
import { projection } from "./projection.mjs";
import { compare } from "./score.mjs";

test("a stored request cannot earn credit unless its pre-send source is cited", t=>{
    const record={feature:"capabilities",cassette:"capabilities-templates-001.json"};
    const row={operationId:"createMany",request:{query:{},body:[{projectsAndTasks:[]}]},
        status:201,response:{id:"example"}};
    const reply={status:201,body:{id:"local"},provenance:"synthetic"};
    const score=(changes={})=>compare(row,{...reply,...changes},projection(record,row));
    assert.equal(score().result,"matched");
    const rule=rules.find(r=>r.kind==="request"&&r.file==="elevation-templates");
    const citation=rule.citation;
    t.after(()=>{rule.citation=citation});
    delete rule.citation;
    assert.equal(score().reason,"request-rewritten-by-probe");
    assert.equal(score().result,"not-comparable");
    assert.equal(score({status:400}).reason,"status");
    assert.equal(score({body:{}}).reason,"missing-key");
    assert.equal(score({provenance:"unknown"}).result,"mismatched");
    rule.citation={...citation,sha256:"changed"};
    assert.equal(score().result,"not-comparable");
});

test("all eight request rewrites are traced to input fixed before the send",()=>{
    const requests=rules.filter(r=>r.kind==="request");
    assert.equal(requests.length,8);
    for(const r of requests){
        assert.ok(r.source,r.file);
        assert.equal(r.source,r.citation?.sha256,r.file);
    }
});

test("a change to the template empty-array helper removes credit from its stored request",async t=>{
    const {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync}=await import("node:fs");
    const {tmpdir}=await import("node:os");
    const {join}=await import("node:path");
    const {pathToFileURL}=await import("node:url");
    const dir=mkdtempSync(join(tmpdir(),"request-source-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    for(const sub of ["live","twin"])mkdirSync(join(dir,sub));
    for(const rule of rules.filter(r=>r.kind==="request")){
        const file=rule.file+".mjs";
        const source=readFileSync(new URL("../live/"+file,import.meta.url),"utf8");
        const copy=rule.file==="elevation-templates"?source.replace("items.length === 0","items.length >= 0"):source;
        writeFileSync(join(dir,"live",file),copy);
    }
    const module=join(dir,"twin/probe-writes.mjs");
    writeFileSync(module,readFileSync(new URL("./probe-writes.mjs",import.meta.url)));
    const {probeKinds}=await import(pathToFileURL(module).href);
    assert.equal(probeKinds("capabilities/templates",{operationId:"createMany",request:{}}).has("uncited"),true);
    assert.equal(probeKinds("capabilities/audit-owner",{operationId:"searchAuditLogs",request:{}}).has("uncited"),false);
});
