// Shared by the pipeline test files. The heavy tests live in separate files
// so that node --test runs them in parallel processes; each uses its own
// scratch checkout.
import {existsSync,readFileSync,readdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {stages} from "./stages.mjs";
import {ROOT} from "./scratch.mjs";

export const outputs=list=>list.flatMap(stage=>stage.outputs);
export const reserved=()=>{
    const {elevation}=JSON.parse(readFileSync(join(ROOT,"spec/evidence/live-probe-ledger.json"),"utf8"));
    return elevation.runs.find(run=>run.pool==="heldOut").cassette;
};

// A planted stage at layer 3 beside the real runtime stage. Its body runs
// under the same guard as every real generator.
export function planted(root,body,{name="planted",layer=3,read=[],needs=[]}={}) {
    const file=join(root,"scripts/generate/stages/"+name+".mjs");
    writeFileSync(file,'import fs from "node:fs";\nimport {createRequire} from "node:module";\n'+
        'import {spawnSync} from "node:child_process";\nconst require=createRequire(import.meta.url);\n'+
        "export async function generate({root,inputs}) {\n"+body+"\n"+
        '    return new Map([["output/planted.txt","ok\\n"]]);\n}\n');
    return {name,layer,module:"./stages/"+name+".mjs",needs,read,outputs:["output/planted.txt"]};
}

export function snapshot(root,paths) {
    return new Map(paths.filter(path=>existsSync(join(root,path))).map(path=>[path,readFileSync(join(root,path),"utf8")]));
}
export function generatedPaths(root) {
    const list=stages(root),paths=[];
    for(const entry of outputs(list)) {
        if(!entry.endsWith("/"))paths.push(entry);
        else if(existsSync(join(root,entry)))for(const name of readdirSync(join(root,entry)))paths.push(entry+name);
    }
    return paths.sort();
}
