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
