import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {build,compare,drift,replace,checkGraph,GenerationError} from "./pipeline.mjs";
import {stages} from "./stages.mjs";
import {scratchCopy,ROOT} from "./scratch.mjs";
import {outputs,reserved,planted,snapshot,generatedPaths} from "./pipeline-test-helpers.mjs";

test("a failed stage, invalid output or interrupted replacement keeps the last good set",()=>{
    const root=scratchCopy();
    try {
        const paths=generatedPaths(root),before=snapshot(root,paths);
        const late=planted(root,'throw new Error("planted failure after every real stage");',{name:"late",layer:9});
        assert.throws(()=>build(root,{list:[...stages(root),late]}),/stage late: failed: planted failure/);
        const bad=planted(root,"",{name:"bad",layer:9});
        writeFileSync(join(root,"scripts/generate/stages/bad.mjs"),'export function generate(){return new Map([["output/planted.txt",""]]);}\n');
        assert.throws(()=>build(root,{list:[bad],only:["bad"]}),/stage bad: invalid output\/planted\.txt: empty output/);
        const stray=planted(root,"",{name:"stray",layer:9});
        writeFileSync(join(root,"scripts/generate/stages/stray.mjs"),'export function generate(){return new Map([["spec/model/policies.json","{}\\n"]]);}\n');
        assert.throws(()=>build(root,{list:[stray],only:["stray"]}),/returned undeclared file spec\/model\/policies\.json/);
        assert.deepEqual(snapshot(root,paths),before);

        // Interrupt the replacement after one file has moved: every file returns.
        const text=before.get("docs/api-behavior.md")+"\nchanged\n";
        const result={files:new Map([["docs/api-behavior.md",text],["spec/model/behavior-model.json","{}\n"]]),list:stages(root)};
        let moved=0;
        assert.throws(()=>replace(root,result,{fault:()=>{if(++moved===2)throw new Error("disk full");}}),/disk full/);
        assert.deepEqual(snapshot(root,paths),before);
        assert.deepEqual(readdirSync(root).filter(name=>name.startsWith(".generate-")),[]);
    } finally {rmSync(root,{recursive:true,force:true});}
});
