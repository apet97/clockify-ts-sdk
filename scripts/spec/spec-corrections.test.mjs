import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT } from "../official-openapi-report.mjs";
import { loadProposal } from "./corrections.mjs";
import { checkRecordings, checkNames, compareCommitted, checkDeterminism, withQuotedLines, writeHandover } from "./spec-corrections.mjs";
import { evidenceFindings, purposeOf } from "./offer.mjs";
import { checkPurpose } from "../model/recordings.mjs";

const loaded=loadProposal();
const {proposal,proposalText,input}=loaded;
const rules=findings=>findings.map(f=>f.rule);

test("S3: the names file passes; a name entry that changes the wire fails", ()=>{
    assert.deepEqual(checkNames(proposal,proposalText,input.names).findings,[]);
    // Renaming a security scheme is a name: the wire keeps the scheme itself.
    const names=structuredClone(input.names);
    const scheme=Object.keys(proposal.components.securitySchemes)[0];
    names.securitySchemes={[scheme]:scheme+"Renamed"};
    assert.deepEqual(checkNames(proposal,proposalText,names).findings,[]);
    const broken=structuredClone(input.names);
    const [id]=Object.keys(broken.operations);
    broken.operations[id].route="GET /nowhere";
    assert.deepEqual(rules(checkNames(proposal,proposalText,broken).findings),["names"]);
});

test("S3: a nullable sibling of $ref is rejected; nullable on the schema itself passes", ()=>{
    const doc=structuredClone(proposal);
    doc.components.schemas.Probe={type:"object",properties:{rate:{$ref:"#/components/schemas/CostRateDtoV1",nullable:true}}};
    const found=checkNames(doc,JSON.stringify(doc),input.names).findings;
    assert.deepEqual(rules(found),["ineffective-sibling"]);
    assert.match(found[0].toString(),/S3 failed ineffective-sibling: .*Next: /);
    doc.components.schemas.Probe.properties.rate={allOf:[{$ref:"#/components/schemas/CostRateDtoV1"}],nullable:true};
    assert.deepEqual(checkNames(doc,JSON.stringify(doc),input.names).findings,[]);
});

test("S5: a response tightening is refused as a correction", ()=>{
    const entry=structuredClone(input.corrections.corrections.find(e=>e.id==="cost-rate-dto-v1-nullable"));
    const tight={...input.corrections,corrections:[entry],deviations:[],regularities:[],prose:[]};
    const use={operation:entry.operations[0],wire:"/responses/200/content/application~1json/schema/properties/x/maxLength",
        pointer:"/components/schemas/CostRateDtoV1/maxLength",from:{absent:true},to:{value:3}};
    const out=evidenceFindings({input:tight,captureDoc:loaded.capture.doc,proposalDoc:proposal,byEntry:new Map([[entry.id,[use]]]),
        claims:new Map(),audit:{}});
    assert.ok(rules(out).includes("tightening"));
    const deviation={...input.corrections,corrections:[],deviations:[{...input.corrections.deviations[0],
        caller:{file:"wrapper/tests/x.test.ts",anchor:"x"}}],regularities:[],prose:[]};
    assert.deepEqual(rules(evidenceFindings({input:deviation,captureDoc:loaded.capture.doc,proposalDoc:proposal,byEntry:new Map(),
        claims:new Map(),audit:{},exists:()=>true,read:()=>"x"})),["deviation-caller"]);
    const real={...deviation,deviations:[input.corrections.deviations[0]]};
    assert.deepEqual(evidenceFindings({input:real,captureDoc:loaded.capture.doc,proposalDoc:proposal,byEntry:new Map(),claims:new Map(),audit:{},
        exists:file=>existsSync(resolve(ROOT,file)),read:file=>readFileSync(resolve(ROOT,file),"utf8")}),[]);
});

test("S5: a deviation names the line at which its quoted source text starts", ()=>{
    const {file,anchor}=input.corrections.deviations[0].caller;
    const found=(line,source)=>rules(evidenceFindings({input:{...input.corrections,corrections:[],regularities:[],prose:[],
        deviations:[{...input.corrections.deviations[0],caller:{file,anchor,line}}]},captureDoc:loaded.capture.doc,proposalDoc:proposal,
        byEntry:new Map(),claims:new Map(),audit:{},exists:()=>true,read:()=>source}));
    assert.deepEqual(found(3,"a\nb\n"+anchor),[]);
    assert.deepEqual(found(2,"a\nb\n"+anchor),["deviation-line"]);
    assert.deepEqual(found(1,anchor+"\n"+anchor),["deviation-anchor"]);

    const moved=withQuotedLines({deviations:[{caller:{file,line:9,anchor}},{caller:{file:"gone.ts",line:9,anchor}}]},
        name=>name===file?"a\nb\n"+anchor:"");
    assert.deepEqual(moved.deviations.map(entry=>entry.caller.line),[3,9]);
});

test("S5: a live recording is a witness for a value and for a status, and not for a missing field", ()=>{
    const at="/responses/200/content/application~1json/schema/properties/x/",live={pool:"measured",feature:"outcomes"};
    for (const wire of [at+"enum",at+"oneOf","/responses/404"]) {
        assert.doesNotThrow(()=>checkPurpose(live,purposeOf({purpose:"outcomes",wire})));
        assert.throws(()=>checkPurpose(live,purposeOf({wire})),/Invalid measured purpose/);
        assert.throws(()=>checkPurpose({pool:"derive"},purposeOf({purpose:"outcomes",wire})),/Invalid REST citation purpose/);
    }
    assert.throws(()=>checkPurpose(live,purposeOf({purpose:"outcomes",wire:at+"required"})),/Invalid measured purpose/);
    assert.equal(purposeOf({wire:at+"enum"}),"presence");
    assert.equal(purposeOf({wire:"/responses/404"}),"outcome");
});

test("S5: a regularity is narrower than the capture", ()=>{
    const wider=id=>rules(evidenceFindings({input:{...input.corrections,corrections:[],deviations:[],prose:[],regularities:id},
        captureDoc:loaded.capture.doc,proposalDoc:proposal,byEntry:new Map(),claims:new Map(),audit:{}}));
    const {regularities}=input.corrections;
    assert.deepEqual(wider(regularities),[]);
    const entry=structuredClone(regularities.find(e=>e.id==="update-custom-field-request-source-type-enum-regularity"));
    entry.after.value.push("OVERTIME");
    assert.deepEqual(wider([entry]),["regularity-wider"]);
});

test("S4: generation is compared twice and with the committed set; edits, deletions and orphans fail", ()=>{
    const root=mkdtempSync(join(tmpdir(),"handover-"));
    try {
        const files=new Map([["spec/handover/a.json","{}\n"],["spec/handover/b.md","# b\n"]]);
        mkdirSync(join(root,"spec"),{recursive:true});
        writeHandover(files,root);
        assert.deepEqual(checkDeterminism(()=>files,root).findings,[]);
        writeFileSync(join(root,"spec/handover/a.json"),"{} \n");
        rmSync(join(root,"spec/handover/b.md"));
        writeFileSync(join(root,"spec/handover/c.txt"),"stray");
        assert.deepEqual(rules(compareCommitted(files,root)).sort(),["drift","missing","orphan"]);
        let n=0;
        assert.deepEqual(rules(checkDeterminism(()=>new Map([["spec/handover/a.json",String(n++)]]),root).findings).slice(0,1),["nondeterministic"]);
        // A generation that fails leaves the last good set.
        writeHandover(files,root);
        assert.throws(()=>writeHandover(new Map([["spec/handover/../../x/a.json","x"]]),root));
        assert.equal(readFileSync(join(root,"spec/handover/a.json"),"utf8"),"{}\n");
    } finally {
        rmSync(root,{recursive:true,force:true});
    }
});

test("the committed handover matches its generation", ()=>{
    for (const file of ["CORRECTIONS.md","corrections.json","clockify.proposed.openapi.json"]) {
        assert.ok(existsSync(resolve(ROOT,"spec/handover",file)),file);
    }
    const committed=JSON.parse(readFileSync(resolve(ROOT,"spec/handover/clockify.proposed.openapi.json"),"utf8"));
    assert.deepEqual(committed,proposal);
    const machine=JSON.parse(readFileSync(resolve(ROOT,"spec/handover/corrections.json"),"utf8"));
    assert.equal(machine.corrections.length,input.corrections.corrections.length);
    assert.equal(machine.limits.length,8);
    assert.deepEqual(machine.patch,loaded.exported);
});

test("S2: a planted wrong response type fails with the operation and field; the proposal passes", ()=>{
    const sealed=()=>({heldOut:{contradicts:0},other:{contradicts:0}});
    const ok=checkRecordings(proposal,{sealed,acknowledged:{heldOut:0,other:0}});
    assert.deepEqual(ok.findings,[]);
    const doc=structuredClone(proposal);
    doc.components.schemas.CostRateDtoV1.properties.amount.type="string";
    const bad=checkRecordings(doc,{sealed,acknowledged:{heldOut:0,other:0}}).findings;
    assert.ok(bad.length>0 && bad.every(f=>f.rule==="violation"));
    assert.ok(bad.some(f=>/amount\/type/.test(f.pointer)));
    const stale=checkRecordings(proposal,{sealed,acknowledged:{heldOut:1,other:0}}).findings;
    assert.deepEqual(rules(stale),["reserved"]);
});
