import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT } from "../official-openapi-report.mjs";
import { wireForm } from "./wire-form.mjs";
import { compareManifests, manifestText } from "./migration/history.mjs";
import { sha256Hex } from "../live/live-evidence-attestation.mjs";
import { loadFixture, reproduce } from "./migration/old-wire.mjs";
import { buildOldClient, summary } from "./migration/old-client.mjs";
import frozen from "../../spec/migration/fixtures.json" with { type: "json" };

test("every frozen fixture keeps its pinned digest", ()=>{
    const pins=[[frozen.oldWire.file,frozen.oldWire.fileSha256],[frozen.oldClient.file,frozen.oldClient.manifestSha256],
        [frozen.preMigration.file,frozen.preMigration.manifestSha256],[frozen.preMigrationFull.file,frozen.preMigrationFull.manifestSha256]];
    for (const [file,digest] of pins) assert.equal(sha256Hex(readFileSync(resolve(ROOT,file))),digest,file);
    const wire=loadFixture();
    assert.equal(Object.keys(wire.routes).length,175);
    assert.ok(Object.values(wire.routes).every(r=>/^[0-9a-f]{64}$/.test(r.wire) && Object.keys(r.facets).length>=5));
    const pre=JSON.parse(readFileSync(resolve(ROOT,frozen.preMigration.file)));
    assert.equal(pre.policies,154);
    assert.equal(pre.anchors.length,303);
    assert.equal(new Set(pre.anchors.map(a=>a.repo+":"+a.file+":"+a.line)).size,280);
    const full=JSON.parse(readFileSync(resolve(ROOT,frozen.preMigrationFull.file)));
    assert.equal(full.policies,173);
    assert.equal(full.anchors.length,369);
    assert.ok(pre.anchors.every(a=>full.anchors.some(b=>JSON.stringify(b)===JSON.stringify(a))));
});

test("an edited wire fixture is refused before any comparison", ()=>{
    const dir=mkdtempSync(join(tmpdir(),"wire-"));
    try {
        const data=JSON.parse(readFileSync(resolve(ROOT,frozen.oldWire.file)));
        const key=Object.keys(data.routes)[0];
        data.routes[key].facets.security="0".repeat(64);
        writeFileSync(join(dir,"old-wire.json"),JSON.stringify(data,null,2)+"\n");
        assert.throws(()=>loadFixture(join(dir,"old-wire.json")),/was edited/);
    } finally { rmSync(dir,{recursive:true,force:true}); }
});

test("the pinned and current normalizers reproduce the frozen wire facts", async()=>{
    const result=await reproduce();
    assert.equal(result.wire,frozen.oldWire.wireSha256);
    assert.equal(result.routes,175);
});

test("a changed normalizer cannot move the frozen facts silently", async()=>{
    // Planted: a normalizer that ignores security requirements.
    const blind=doc=>{
        const form=wireForm(doc);
        for (const op of form.operations.values()) op.wire.security=[];
        return form;
    };
    await assert.rejects(reproduce({normalizer:blind}),/current normalizer changes the frozen facts of 175 routes/);
});

test("two independent base builds reproduce the frozen client manifest", ()=>{
    const built=buildOldClient();
    const expected=JSON.parse(readFileSync(resolve(ROOT,frozen.oldClient.file)));
    assert.equal(manifestText(built),readFileSync(resolve(ROOT,frozen.oldClient.file),"utf8"));
    assert.deepEqual(summary(built),{manifestSha256:frozen.oldClient.manifestSha256,generated:715,synchronized:714,
        synchronizedTypeScript:714,synchronizedBytes:721624});
    assert.equal(compareManifests(expected,built).same,true);
});

test("a stray edit, an unexpected file and a deleted file are each named", ()=>{
    const expected=JSON.parse(readFileSync(resolve(ROOT,frozen.oldClient.file)));
    const actual=structuredClone(expected);
    actual[3].sha256="f".repeat(64);
    actual.push({path:"wrapper/src/extra.ts",bytes:1,sha256:"0".repeat(64)});
    const gone=actual.splice(10,1)[0];
    const diff=compareManifests(expected,actual);
    assert.deepEqual(diff,{added:["wrapper/src/extra.ts"],removed:[gone.path],changed:[expected[3].path],same:false});
});
