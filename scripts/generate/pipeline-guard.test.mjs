import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {build,compare,drift,replace,checkGraph,GenerationError} from "./pipeline.mjs";
import {stages} from "./stages.mjs";
import {scratchCopy,ROOT} from "./scratch.mjs";
import {outputs,reserved,planted,snapshot,generatedPaths} from "./pipeline-test-helpers.mjs";

test("each planted read, import or write fails in the offending stage at every boundary",()=>{
    const root=scratchCopy();
    try {
        const heldOut=reserved();
        const cases=[
            ["its own prior output (fs)","fs.readFileSync(root+'/output/planted.txt')",/read of output\/planted\.txt is refused \(its own prior output\)/],
            ["a sibling's output (fs)","fs.readFileSync(root+'/wrapper/generated/behavior-data.ts')",/read of wrapper\/generated\/behavior-data\.ts is refused \(the output of stage runtime\)/],
            ["a sibling's output (ESM)","await import(root+'/testkit/emulator-behavior.generated.mjs')",/import of testkit\/emulator-behavior\.generated\.mjs is refused \(the output of stage twin\)/],
            ["the compiled capability file (fs)","fs.readFileSync(root+'/wrapper/internal/capability-data.ts')",/capability-data\.ts is refused \(an undeclared input\)/],
            ["the compiled capability coverage (JSON module)","await import(root+'/spec/evidence/capability-coverage.json',{with:{type:'json'}})",/capability-coverage\.json is refused/],
            ["the emulator (ESM)","await import(root+'/testkit/emulator.mjs')",/import of testkit\/emulator\.mjs is refused/],
            ["the emulator (CommonJS)","require(root+'/testkit/emulator-model.mjs')",/testkit\/emulator-model\.mjs is refused/],
            ["generated docs (fs promises)","await fs.promises.readFile(root+'/docs/api-behavior.md')",/read of docs\/api-behavior\.md is refused \(the output of stage docs\)/],
            ["a reserved record (fs)","fs.readFileSync(root+'/"+heldOut+"')",/is refused \(an undeclared input\)/],
            ["a reserved record (subprocess)","const r=spawnSync(process.execPath,['-e','require(\"fs\").readFileSync('+JSON.stringify(root+'/"+heldOut+"')+')'],{encoding:'utf8'}); if(r.status!==0)throw new Error(r.stderr.match(/Violation: (stage [^\\n]*)/)[1]);",/stage planted: read of spec\/evidence\/.* is refused/],
            ["another program (subprocess)","spawnSync('cat',[root+'/docs/api-behavior.md'])",/child process cat is refused/],
            ["a source-layer write (fs)","fs.writeFileSync(root+'/spec/model/policies.json','{}')",/write to spec\/model\/policies\.json is refused/],
            ["a source-layer write (rename)","fs.renameSync(root+'/spec/model/sources.json',root+'/spec/model/sources.old')",/spec\/model\/sources\.(json|old) is refused/],
        ];
        for(const [label,body,expected] of cases) {
            const list=[...stages(root),planted(root,body)];
            const error=(()=>{try {build(root,{list,only:["planted"]});} catch(e) {return e;}})();
            assert.ok(error instanceof GenerationError,label+": "+error);
            assert.equal(error.stage,"planted",label);
            assert.match(error.message,expected,label);
        }
        // Positive control: the same stage without the planted access succeeds.
        const ok=build(root,{list:[planted(root,"fs.readFileSync(root+'/spec/model/sources.json')",{read:["spec/model/sources.json"]})]});
        assert.equal(ok.files.get("output/planted.txt"),"ok\n");
        assert.equal(readFileSync(join(root,"spec/model/sources.json"),"utf8"),readFileSync(join(ROOT,"spec/model/sources.json"),"utf8"));
    } finally {rmSync(root,{recursive:true,force:true});}
});
