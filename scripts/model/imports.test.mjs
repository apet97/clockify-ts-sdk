import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {readdirSync} from "node:fs";
import {fileURLToPath} from "node:url";

// Exercise actual ESM resolution, including transitive and re-exported code.
// The child process keeps this hook out of unrelated test workers.
const hook=String.raw`
export async function resolve(name,context,next) {
    const result=await next(name,context);
    const path=decodeURIComponent(new URL(result.url).pathname);
    if(/\/(testkit\/emulator[^/]*|scripts\/(emulator-agreement[^/]*|generate-capabilities))\.mjs$/.test(path)) {
        throw new Error("Disallowed evidence source");
    }
    return result;
}
export async function load(url,context,next) {
    const result=await next(url,context);
    // Include local transitive modules, even branches not called by this test.
    if(/\/(scripts|testkit)\/.*\.mjs$/.test(url) && !url.includes("/node_modules/") &&
        /\bimport\s*\(/.test(String(result.source))) {
        throw new Error("Dynamic evidence dependency in "+url);
    }
    return result;
}`;
function run(names) {
    return spawnSync(process.execPath,["--input-type=module","-e",`
        import {register} from "node:module";
        register("data:text/javascript,"+encodeURIComponent(${JSON.stringify(hook)}));
        for (const file of process.argv.slice(1)) await import(file);
    `,...names],{encoding:"utf8",cwd:fileURLToPath(new URL("../../",import.meta.url))});
}

test("evidence code cannot import the emulator, agreement or old capability compiler, even indirectly",()=>{
    const code=["model","spec"].flatMap(folder=>readdirSync(new URL("../"+folder+"/",import.meta.url))
        .filter(file=>file.endsWith(".mjs")&&!file.endsWith(".test.mjs")).map(f=>"./scripts/"+folder+"/"+f));
    const allowed=run([...code,"./scripts/twin/projection.mjs"]);
    assert.equal(allowed.status,0,allowed.stderr);
    for (const file of ["./testkit/emulator.mjs","./scripts/emulator-agreement-recordings.mjs",
        "./scripts/generate-capabilities.mjs","./scripts/twin/sources.mjs"]) {
        const denied=run([file]);
        assert.notEqual(denied.status,0);
        assert.match(denied.stderr,file.endsWith("/sources.mjs")?/Dynamic evidence dependency/:/Disallowed evidence source/);
    }
});

test("the default offline test path includes the behaviour checks", async()=>{
    const {default:manifest}=await import("../../package.json",{with:{type:"json"}});
    assert.ok(manifest.scripts.test.split(" && ").includes("npm run model:test"));
});

// These jobs run in a fresh module graph. Block old generated JSON whether
// imported or read at runtime. The wire-only pass gets no recording access.
async function exercise(stage) {
    const {default:assert}=await import("node:assert/strict");
    const {default:fs}=await import("node:fs");
    const compiled="./spec/evidence/capability-coverage.json";
    const ledger="spec/evidence/live-probe-ledger.json";
    const wire=stage==="comparison";
    const docs=["spec/official/clockify.official.openapi.yaml","spec/corrected/clockify.corrected.openapi.yaml"];
    const metadata=["scripts/twin/baseline-inputs.json","spec/surface/operation-parity.json","spec/model/model.schema.json"];
    const allowed=new Set(wire?docs:[...metadata,ledger]);
    if(!wire) {
        allowed.add("wrapper/internal/capability-settings.ts");
        const {elevation,additional}=JSON.parse(fs.readFileSync(ledger,"utf8"));
        for(const record of [...elevation.runs,...additional]) {
            if(["derive","timing","interrupted","historical","supplemental"].includes(record.pool))allowed.add(record.cassette);
        }
    }
    const accessed=new Set();
    const {resolve,relative}=await import("node:path");
    const {fileURLToPath}=await import("node:url");
    const {register,syncBuiltinESMExports}=await import("node:module");
    const readable=file=>{
        if(typeof file==="number")return;
        const path=relative(process.cwd(),resolve(file instanceof URL?fileURLToPath(file):String(file)));
        const name=path.replaceAll("\\","/");
        if(name.includes("node_modules/") || /\.(?:[cm]?js|node)$/.test(name))return;
        if(!allowed.has(name))throw new Error("Unexpected data read during "+stage);
        accessed.add(name);
    };
    for(const [api,methods] of [[fs,["readFileSync","readFile","openSync","open","createReadStream"]],
        [fs.promises,["readFile","open"]]]) {
        for(const key of methods) {
            const original=api[key];
            api[key]=function(file,...args) {readable(file);return original.call(this,file,...args);};
        }
    }
    syncBuiltinESMExports();
    register("data:text/javascript,"+encodeURIComponent(
        'import {fileURLToPath} from "node:url"; import {resolve,relative} from "node:path";'+
        'const stage="ESM",accessed=new Set(),allowed=new Set('+JSON.stringify(wire?[]:metadata)+');'+
        'const readable='+readable.toString()+';'+
        'export async function load(url,ctx,next){if(ctx.format==="json")readable(new URL(url));return next(url,ctx);}'));
    assert.throws(()=>fs.readFileSync(compiled),/Unexpected data/);
    await assert.rejects(import(compiled,{with:{type:"json"}}),/Unexpected data/);
    if(wire) {
        assert.throws(()=>fs.readFileSync(ledger),/Unexpected data/);
        const {comparison}=await import("./scripts/spec/decompose.mjs");
        assert.equal(comparison().operations.length,175);
        assert.deepEqual(accessed,allowed);
    } else {
        assert.throws(()=>fs.readFileSync("spec/evidence/emulator-agreement.json"),/Unexpected data/);
        const {recordings}=await import("./scripts/model/recordings.mjs");
        const {derive}=await import("./scripts/model/derive.mjs");
        const {default:catalog}=await import("./spec/surface/operation-parity.json",{with:{type:"json"}});
        const routes=catalog.operations.map(({operationId,sdk})=>({operationId,action:sdk.slice(7)}));
        const result=derive(routes,recordings());
        assert.equal(result.files.size,175);
        assert.equal(result.shared.value.bodyCode,"number");
        assert.ok(accessed.has(ledger) && accessed.size>400);
    }
}

for(const stage of ["comparison","derivation"])test(stage+" reads only authorized source data",()=>{
    const child=spawnSync(process.execPath,["--input-type=module","-e",
        "await ("+exercise.toString()+")("+JSON.stringify(stage)+")"],
        {encoding:"utf8",cwd:fileURLToPath(new URL("../../",import.meta.url))});
    assert.equal(child.status,0,child.stderr);
});
