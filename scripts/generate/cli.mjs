// npm run model:generate | model:drift. Exit 0 pass, 1 a rule failed, 2 could not run.
import {build,drift,replace,GenerationError} from "./pipeline.mjs";
import {fileURLToPath} from "node:url";

const root=fileURLToPath(new URL("../../",import.meta.url)).replace(/\/$/,"");
const [command,...args]=process.argv.slice(2);

function check() {
    const {files,unstable,problems}=drift(root);
    for(const path of unstable)console.error("model:drift — "+path+": two builds from identical inputs differ. Make the generator deterministic.");
    const fix={missing:"is not committed",differs:"differs from a fresh build (hand edit or stale output)",
        orphan:"is no longer produced by the current inputs"};
    for(const {path,problem} of problems)console.error("model:drift — "+path+" "+fix[problem]+". Run npm run model:generate and review the diff.");
    if(unstable.length || problems.length)return 1;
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
