import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import test from "node:test";
import manifest from "../../package.json" with {type:"json"};

// Intercept only this child's input. No command in this test may write a file.
function run(command,args,mode) {
    const [node,...script]=manifest.scripts[command].split(" ");
    assert.equal(node,"node");
    const inject=String.raw`
        import fs from "node:fs";
        import {syncBuiltinESMExports} from "node:module";
        const read=fs.readFileSync;
        const mode=MODE;
        fs.writeFileSync=()=>{throw new Error("unwanted output");};
        fs.readFileSync=function(file,...args) {
            const name=String(file).replaceAll("\\","/");
            if(name.endsWith("clockify.official.openapi.yaml")) {
                if(mode==="before")throw new Error("unwanted input");
                if(mode==="missing")throw Object.assign(new Error("Missing official file"),{code:"ENOENT"});
            }
            if(name.endsWith("/operations/createProject.json")) {
                const entry=JSON.parse(read(file,...args));
                delete entry.claims.effect[0].label;
                return JSON.stringify(entry);
            }
            return read(file,...args);
        };
        syncBuiltinESMExports();
    `.replace("MODE",JSON.stringify(mode));
    return spawnSync(process.execPath,["--import","data:text/javascript,"+encodeURIComponent(inject),...script,...args],
        {cwd:fileURLToPath(new URL("../../",import.meta.url)),encoding:"utf8"});
}

for(const [command,args] of [
    ["model:check",["--rebuild"]],["model:evidence",["--chek"]],["model:explain",[]],
    ["model:explain",["projects.create","extra"]],["spec:decompose",["--chek"]],
    ["spec:decompose",["--check","--check"]],
])test(command+" rejects "+JSON.stringify(args)+" before doing work",()=>{
    const result=run(command,args,"before");
    assert.equal(result.status,2,result.stderr);
    assert.match(result.stderr,/Usage/);
    assert.ok(result.stderr.includes(command));
    assert.doesNotMatch(result.stderr,/unwanted|at file:/);
});

test("an unavailable input and a failed rule have distinct exits and actionable diagnostics",()=>{
    const missing=run("model:check",[],"missing");
    assert.equal(missing.status,2,missing.stderr);
    assert.match(missing.stderr,/Missing official file/);
    const broken=run("model:check",[],"broken");
    assert.equal(broken.status,1,broken.stderr);
    assert.match(broken.stderr,/spec\/model\/operations\/createProject.json/);
    assert.match(broken.stderr,/createProject\.effect/);
    assert.match(broken.stderr,/label/);
    assert.match(broken.stderr,/Correct|Fix/);
    assert.equal(broken.stderr.trim().split("\n").length,1);
});
