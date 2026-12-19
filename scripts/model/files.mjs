import {lstatSync,readFileSync,readdirSync} from "node:fs";
import {join,relative} from "node:path";
import {ROOT} from "../official-openapi-report.mjs";
import {writeFileAtomic} from "../live/live-evidence-attestation.mjs";
import {validate} from "./schema.mjs";

export const modelRoot=join(ROOT,"spec/model");
export function writeJSON(file,data) {
    writeFileAtomic(file,JSON.stringify(data,null,2)+"\n");
}

function directory(folder) {
    const stats=lstatSync(folder,{throwIfNoEntry:false});
    if(stats && !stats.isDirectory())throw new Error("Expected model directory "+folder);
}

export function readDocument(file,kind) {
    if(!lstatSync(file).isFile())throw new Error("Expected regular file "+file);
    const text=readFileSync(file,"utf8");
    try {
        const value=JSON.parse(text);
        return kind?validate(kind,value):value;
    } catch(error) {
        const issue=error instanceof SyntaxError?"Invalid JSON":error.message;
        throw new Error(relative(ROOT,file)+" — "+issue,{cause:error});
    }
}

function identify(data,id,kind) {
    const name=kind==="resource"?data.resource:data.operationId;
    if(name!==id)throw new Error("Mismatched "+kind+" identity for "+id);
}

export function readSet(kind,ids,root=modelRoot) {
    const names={operation:"operations",resource:"resources",derived:"derived"};
    const folder=join(root,names[kind]);
    directory(folder);
    const all=new Set(readdirSync(folder)),files=new Map();
    for(const id of ids) {
        const name=id+".json";
        if(!all.delete(name))throw Object.assign(new Error("Missing "+kind+" file "+id),{code:"ENOENT"});
        const data=readDocument(join(folder,name),kind);
        identify(data,id,kind);
        files.set(id,data);
    }
    if(all.size)throw new Error("Unexpected "+kind+" files "+[...all].join(", "));
    return files;
}

// One claim per line keeps diffs local. Authored data is never a target.
export function writeDerived(files,root=modelRoot) {
    const folder=join(root,"derived");
    directory(folder);
    for(const [id,data] of files)identify(validate("derived",data),id,"derived");
    for(const [id,{claims}] of files)writeFileAtomic(join(folder,id+".json"),derivedText(id,claims));
}

export function derivedText(id,claims) {
    const lines=claims.map(c=>"    "+JSON.stringify(c)).join(",\n");
    return '{"operationId":'+JSON.stringify(id)+',"claims":[\n'+lines+"\n]}\n";
}
