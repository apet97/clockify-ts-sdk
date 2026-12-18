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
