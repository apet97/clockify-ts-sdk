// npm run model:generate | model:drift. Exit 0 pass, 1 a rule failed, 2 could not run.
import {build,drift,replace,GenerationError} from "./pipeline.mjs";
import {stages} from "./stages.mjs";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,readdirSync,statSync,writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {fileURLToPath} from "node:url";

const root=fileURLToPath(new URL("../../",import.meta.url)).replace(/\/$/,"");
const [command,...args]=process.argv.slice(2);

// VERIFY_BUILD_CACHE=1 (set by verify:full): skip the two builds when every
// file the stages may read (declared reads, listed folders, scripts/ and each
// stage's extra code), every committed output, the lockfile and the Node
// version are byte-identical to the last clean drift in this checkout. The
// pipeline guard refuses any read outside those declarations, so they are
// the complete input set.
function driftKey() {
    const hash=createHash("sha256").update(process.version+"\0");
    const files=new Set(["package-lock.json"]),walk=dir=>{
        if(!existsSync(join(root,dir)))return;
        for(const item of readdirSync(join(root,dir),{withFileTypes:true})) {
            if(item.name==="node_modules")continue;
            const path=dir+item.name;
            if(item.isDirectory())walk(path+"/");else files.add(path);
        }
    };
    walk("scripts/");
    for(const stage of stages(root)) {
        for(const entry of [...stage.read,...(stage.code??[]),...stage.outputs])entry.endsWith("/")?walk(entry):files.add(entry);
        for(const dir of stage.list??[])hash.update(dir+":"+(existsSync(join(root,dir))?readdirSync(join(root,dir)).sort().join("\0"):"")+"\0");
    }
    for(const file of [...files].sort()) {
        hash.update(file+"\0");
        if(existsSync(join(root,file)) && statSync(join(root,file)).isFile())hash.update(readFileSync(join(root,file)));
    }
    return hash.digest("hex");
}
const stamp=join(root,"node_modules/.cache/model-drift.key");

function check() {
    const cache=process.env.VERIFY_BUILD_CACHE==="1",key=cache?driftKey():"";
    if(cache && existsSync(stamp) && readFileSync(stamp,"utf8")===key) {
        console.log("model:drift — inputs, generator code and outputs are unchanged since the last clean drift; the two builds are skipped (VERIFY_BUILD_CACHE=1).");
        return 0;
    }
    const {files,unstable,problems}=drift(root);
    for(const path of unstable)console.error("model:drift — "+path+": two builds from identical inputs differ. Make the generator deterministic.");
    const fix={missing:"is not committed",differs:"differs from a fresh build (hand edit or stale output)",
        orphan:"is no longer produced by the current inputs"};
    for(const {path,problem} of problems)console.error("model:drift — "+path+" "+fix[problem]+". Run npm run model:generate and review the diff.");
    if(unstable.length || problems.length)return 1;
    if(cache) {mkdirSync(dirname(stamp),{recursive:true}); writeFileSync(stamp,key);}
    console.log("model:drift — "+files+" generated files match a fresh build.");
    return 0;
}

function generate() {
    const result=build(root);
    const {written,removed}=replace(root,result);
    console.log("model:generate — "+result.files.size+" files; "+written.length+" written, "+removed.length+" removed.");
    for(const path of [...written,...removed].sort())console.log("  "+path);
    return 0;
}

try {
    if(args.length || !["generate","drift"].includes(command)) {
        console.error("Usage: npm run model:generate | npm run model:drift");
        process.exitCode=2;
    } else process.exitCode=command==="drift"?check():generate();
} catch(error) {
    console.error(error instanceof GenerationError?error.message:"model:"+command+" — could not run: "+error.message);
    process.exitCode=error instanceof GenerationError?1:2;
}
