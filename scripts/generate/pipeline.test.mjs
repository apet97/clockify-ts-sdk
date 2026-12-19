import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {build,compare,drift,replace,checkGraph,GenerationError} from "./pipeline.mjs";
import {stages} from "./stages.mjs";
import {scratchCopy,ROOT} from "./scratch.mjs";
import {outputs,reserved,planted,snapshot,generatedPaths} from "./pipeline-test-helpers.mjs";

test("the declared layers form a graph without a cycle, overlap or self-read",()=>{
    const list=stages(ROOT);
    checkGraph(list);
    assert.throws(()=>checkGraph([...list,{name:"late",layer:2,needs:["runtime"],read:[],outputs:["x"]}]),/not a lower layer/);
    assert.throws(()=>checkGraph([...list,{name:"twice",layer:5,needs:[],read:[],outputs:["docs/api-behavior.md"]}]),/overlaps stage docs/);
    assert.throws(()=>checkGraph([{name:"self",layer:1,needs:[],read:["spec/model/derived/"],outputs:["spec/model/derived/"]}]),/its own output/);
    // A generator may not declare a model source as its own output.
    const sources=new Set(["spec/model/policies.json","spec/model/operations/","spec/official/clockify.official.openapi.yaml"]);
    for(const entry of outputs(list))assert.ok(!sources.has(entry),entry);
});

test("two different builds from identical inputs fail drift",()=>{
    const root=scratchCopy();
    try {
        const unstable=planted(root,"",{name:"clock",layer:1});
        writeFileSync(join(root,"scripts/generate/stages/clock.mjs"),
            'export function generate(){return new Map([["output/planted.txt",process.hrtime.bigint()+"\\n"]]);}\n');
        assert.deepEqual(drift(root,{list:[unstable]}).unstable,["output/planted.txt"]);
        const stable=planted(root,"",{name:"steady",layer:1});
        assert.deepEqual(drift(root,{list:[stable]}).unstable,[]);
    } finally {rmSync(root,{recursive:true,force:true});}
});

test("the commands exit 2 on misuse and name the command",()=>{
    const run=args=>spawnSync(process.execPath,["scripts/generate/cli.mjs",...args],{cwd:ROOT,encoding:"utf8"});
    for(const args of [[],["generate","extra"],["publish"]]) {
        const child=run(args);
        assert.equal(child.status,2);
        assert.match(child.stderr,/Usage: npm run model:generate \| npm run model:drift/);
    }
});
