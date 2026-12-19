import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {existsSync,readFileSync,readdirSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {build,compare,drift,replace,checkGraph,GenerationError} from "./pipeline.mjs";
import {stages} from "./stages.mjs";
import {scratchCopy,ROOT} from "./scratch.mjs";
import {outputs,reserved,planted,snapshot,generatedPaths} from "./pipeline-test-helpers.mjs";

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
