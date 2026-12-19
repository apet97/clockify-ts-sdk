// Generate every layer in memory, validate the complete set, then replace
// the committed outputs. A failure anywhere leaves the last good set intact.
import {spawnSync} from "node:child_process";
import {existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,writeFileSync} from "node:fs";
import {dirname,join} from "node:path";
import {stages as declared} from "./stages.mjs";

export class GenerationError extends Error {
    constructor(stage,message) {
        super("model:generate — stage "+stage+": "+message);
        this.stage=stage;
    }
}

// Checks on a complete generated file before anything is replaced.
function checkOutput(path,text) {
    if(typeof text!=="string" || !text.length)throw new Error("empty output");
    if(!text.endsWith("\n"))throw new Error("missing final newline");
    if(path.endsWith(".json"))JSON.parse(text);
}

const owns=(entry,path)=>entry.endsWith("/")?path.startsWith(entry) && !path.slice(entry.length).includes("/"):path===entry;

export function checkGraph(list) {
    const byName=new Map(),owner=new Map();
    for(const stage of list) {
        if(byName.has(stage.name))throw new GenerationError(stage.name,"declared twice");
        for(const need of stage.needs) {
            const lower=byName.get(need);
            if(!lower || lower.layer>=stage.layer)throw new GenerationError(stage.name,"needs "+need+", which is not a lower layer");
        }
        for(const entry of stage.outputs) {
            for(const [other,by] of owner) {
                if(entry.startsWith(other) || other.startsWith(entry))throw new GenerationError(stage.name,"output "+entry+" overlaps stage "+by);
            }
            owner.set(entry,stage.name);
            if(stage.read.some(input=>input.startsWith(entry) || entry.startsWith(input))) {
                throw new GenerationError(stage.name,"reads its own output "+entry);
            }
        }
        byName.set(stage.name,stage);
    }
}

// Linked folders in the checkout (top level and spec/), by their real path.
function aliases(root) {
    const found={};
    for(const folder of ["","spec/"]) {
        for(const item of readdirSync(join(root,folder),{withFileTypes:true})) {
            if(item.isSymbolicLink())found[realpathSync(join(root,folder,item.name))]=folder+item.name;
        }
    }
    return found;
}

function runStage(root,stage,inputs,list) {
    const guard=join(root,"scripts/generate/guard.mjs");
    const policy={root,stage:stage.name,aliases:aliases(root),read:stage.read,list:stage.list??[],code:["scripts/",...stage.code??[]],
        outputs:Object.fromEntries(list.map(s=>[s.name,s.outputs]))};
    const child=spawnSync(process.execPath,["--import",guard,join(root,"scripts/generate/run-stage.mjs"),
        join(root,"scripts/generate",stage.module)],{cwd:root,input:JSON.stringify({root,inputs:Object.fromEntries(inputs)}),
        stdio:["pipe","inherit","pipe","pipe"],maxBuffer:1<<30,
        env:{...process.env,NODE_OPTIONS:"",MODEL_GENERATE_GUARD:JSON.stringify(policy)}});
    if(child.error)throw new GenerationError(stage.name,child.error.message);
    const stderr=String(child.stderr??"");
    if(process.env.MODEL_GENERATE_TRACE==="1")process.stderr.write(stderr);
    if(child.status!==0) {
        const reason=[...stderr.matchAll(/^\w*(?:Error|Violation)\b[^:\n]*: ([^\n]*)/gm)].at(-1)?.[1]??stderr.trim().split("\n").slice(-3).join(" ");
        throw new GenerationError(stage.name,"failed: "+reason);
    }
    const files=new Map(Object.entries(JSON.parse(String(child.output[3]))));
    for(const path of files.keys()) {
        if(!stage.outputs.some(entry=>owns(entry,path)))throw new GenerationError(stage.name,"returned undeclared file "+path);
    }
    for(const entry of stage.outputs) {
        if(!entry.endsWith("/") && !files.has(entry))throw new GenerationError(stage.name,"did not produce "+entry);
    }
    return files;
}

// Build every output in memory. Nothing in the checkout changes.
// `only` runs a subset (tests); ownership still covers the whole list.
export function build(root,{list=declared(root),only}={}) {
    checkGraph(list);
    const results=new Map(),all=new Map();
    for(const stage of list.toSorted((a,b)=>a.layer-b.layer)) {
        if(only && !only.includes(stage.name))continue;
        const inputs=new Map();
        for(const need of stage.needs) {
            if(!results.has(need))throw new GenerationError(stage.name,"needs "+need+", which did not run");
            for(const [path,text] of results.get(need))inputs.set(path,text);
        }
        const files=runStage(root,stage,inputs,list);
        for(const [path,text] of files) {
            try {checkOutput(path,text);}
            catch(error) {throw new GenerationError(stage.name,"invalid "+path+": "+error.message);}
            all.set(path,text);
        }
        results.set(stage.name,files);
    }
    return {files:all,list};
}

function present(root,list) {
    const found=new Set();
    for(const stage of list)for(const entry of stage.outputs) {
        if(!entry.endsWith("/")) {
            if(existsSync(join(root,entry)))found.add(entry);
            continue;
        }
        if(!existsSync(join(root,entry)))continue;
        for(const item of readdirSync(join(root,entry),{withFileTypes:true}))found.add(entry+item.name);
    }
    return found;
}

// Compare a fresh build with the checkout: stale or edited files, missing
// files and files the current inputs no longer produce.
export function compare(root,{files,list}) {
    const problems=[],existing=present(root,list);
    for(const [path,text] of files) {
        existing.delete(path);
        const target=join(root,path);
        if(!existsSync(target))problems.push({path,problem:"missing"});
        else if(!lstatSync(target).isFile() || !readFileSync(target).equals(Buffer.from(text)))problems.push({path,problem:"differs"});
    }
    for(const path of existing)problems.push({path,problem:"orphan"});
    return problems.sort((a,b)=>a.path<b.path?-1:1);
}

// Stage beside the targets, move the old set aside, then move the new set
// in. Any failure restores every file that was moved.
export function replace(root,{files,list},{fault}={}) {
    const stamp=process.pid+"-"+Date.now();
    const staging=join(root,".generate-staging-"+stamp),backup=join(root,".generate-backup-"+stamp);
    const old=[...present(root,list)].filter(path=>!files.has(path) || !readFileSync(join(root,path)).equals(Buffer.from(files.get(path))));
    const changed=[...files].filter(([path,text])=>!existsSync(join(root,path)) || !readFileSync(join(root,path)).equals(Buffer.from(text)));
    const moved=[],placed=[];
    try {
        for(const [path,text] of changed) {
            mkdirSync(dirname(join(staging,path)),{recursive:true});
            writeFileSync(join(staging,path),text);
        }
        for(const path of old) {
            mkdirSync(dirname(join(backup,path)),{recursive:true});
            renameSync(join(root,path),join(backup,path));
            moved.push(path);
        }
        for(const [path] of changed) {
            fault?.(path);
            mkdirSync(dirname(join(root,path)),{recursive:true});
            renameSync(join(staging,path),join(root,path));
            placed.push(path);
        }
    } catch(error) {
        for(const path of placed)rmSync(join(root,path),{force:true});
        for(const path of moved)renameSync(join(backup,path),join(root,path));
        throw error;
    } finally {
        rmSync(staging,{recursive:true,force:true});
        rmSync(backup,{recursive:true,force:true});
    }
    return {written:changed.map(([path])=>path),removed:old.filter(path=>!files.has(path))};
}

// Two builds from identical inputs must agree before either is compared.
export function drift(root,options={}) {
    const first=build(root,options),second=build(root,options);
    const unstable=[...new Set([...first.files.keys(),...second.files.keys()])]
        .filter(path=>first.files.get(path)!==second.files.get(path)).sort();
    return {files:first.files.size,unstable,problems:compare(root,first)};
}
