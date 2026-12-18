import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {build,compare,drift,replace,checkGraph,GenerationError} from "./pipeline.mjs";
import {stages} from "./stages.mjs";
import {scratchCopy,ROOT} from "./scratch.mjs";

const outputs=list=>list.flatMap(stage=>stage.outputs);
const reserved=()=>{
    const {elevation}=JSON.parse(readFileSync(join(ROOT,"spec/evidence/live-probe-ledger.json"),"utf8"));
    return elevation.runs.find(run=>run.pool==="heldOut").cassette;
};

// A planted stage at layer 3 beside the real runtime stage. Its body runs
// under the same guard as every real generator.
function planted(root,body,{name="planted",layer=3,read=[],needs=[]}={}) {
    const file=join(root,"scripts/generate/stages/"+name+".mjs");
    writeFileSync(file,'import fs from "node:fs";\nimport {createRequire} from "node:module";\n'+
        'import {spawnSync} from "node:child_process";\nconst require=createRequire(import.meta.url);\n'+
        "export async function generate({root,inputs}) {\n"+body+"\n"+
        '    return new Map([["output/planted.txt","ok\\n"]]);\n}\n');
    return {name,layer,module:"./stages/"+name+".mjs",needs,read,outputs:["output/planted.txt"]};
}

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

function snapshot(root,paths) {
    return new Map(paths.filter(path=>existsSync(join(root,path))).map(path=>[path,readFileSync(join(root,path),"utf8")]));
}
function generatedPaths(root) {
    const list=stages(root),paths=[];
    for(const entry of outputs(list)) {
        if(!entry.endsWith("/"))paths.push(entry);
        else if(existsSync(join(root,entry)))for(const name of readdirSync(join(root,entry)))paths.push(entry+name);
    }
    return paths.sort();
}

test("a fresh checkout without generated files regenerates the committed set, and drift sees every kind of difference",()=>{
    const root=scratchCopy();
    try {
        const committed=snapshot(ROOT,generatedPaths(ROOT));
        assert.ok(committed.size>=180);
        for(const path of committed.keys())rmSync(join(root,path));
        assert.equal(existsSync(join(root,"wrapper/src")),false,"no generated client in the scratch checkout");
        const result=build(root);
        assert.deepEqual(compare(root,result).map(p=>p.problem).filter(p=>p!=="missing"),[]);
        replace(root,result);
        assert.deepEqual(compare(root,result),[]);
        assert.deepEqual(snapshot(root,generatedPaths(root)),committed,"the regenerated set is the committed set, byte for byte");

        // Drift leaves the checkout unchanged, and two builds agree.
        const before=snapshot(root,generatedPaths(root));
        const clean=drift(root);
        assert.deepEqual([clean.unstable,clean.problems],[[],[]]);
        assert.deepEqual(snapshot(root,generatedPaths(root)),before);

        // A hand edit, a stale output after a source change, and a leftover file.
        writeFileSync(join(root,"wrapper/generated/behavior-policy.ts"),before.get("wrapper/generated/behavior-policy.ts")+"// edited\n");
        writeFileSync(join(root,"spec/model/derived/ghostOperation.json"),'{"operationId":"ghostOperation","claims":[]}\n');
        const policies=join(root,"spec/model/policies.json");
        writeFileSync(policies,readFileSync(policies,"utf8").replace('"value": 1000,\n      "unit": "milliseconds",\n      "usedBy": [\n        "createClockifyLag"','"value": 1234,\n      "unit": "milliseconds",\n      "usedBy": [\n        "createClockifyLag"'));
        const found=compare(root,build(root));
        assert.deepEqual(found.filter(p=>p.problem==="orphan").map(p=>p.path),["spec/model/derived/ghostOperation.json"]);
        const differs=found.filter(p=>p.problem==="differs").map(p=>p.path);
        for(const path of ["spec/model/behavior-model.json","wrapper/generated/behavior-policy.ts","docs/api-behavior.md"])assert.ok(differs.includes(path),path);
        assert.ok(!differs.some(path=>path.startsWith("spec/model/derived/")),"a policy change leaves derived claims alone");
    } finally {rmSync(root,{recursive:true,force:true});}
});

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
