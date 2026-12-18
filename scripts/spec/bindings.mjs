import { existsSync,readFileSync,realpathSync } from "node:fs";
import { resolve } from "node:path";
import { ROOT } from "../official-openapi-report.mjs";
import { documents,quotation } from "../model/sources.mjs";
import { decide } from "./decisions.mjs";

const text=value=>typeof value==="string" && !!value.trim();
function exact(item,required,optional=[]) {
    if(!item || typeof item!=="object" || !required.every(k=>Object.hasOwn(item,k)) ||
        Object.keys(item).some(k=>![...required,...optional].includes(k)))throw new Error("Invalid citation fields");
}
function verifyHelper({file,line,anchor,wanted}) {
    if(!text(file) || !/^(?:wrapper|(?:cli|mcp)\/(?:src|tests)|scripts\/(?:sdk-codegen|live))\/[a-zA-Z0-9_./-]+\.(ts|mjs)$/.test(file)
        || file.split("/").some(s=>!s||[".","..","generated"].includes(s)) || !Number.isSafeInteger(line) ||
        line<1 || !text(anchor) || !text(wanted))throw new Error("Invalid dependency or missing wanted probe");
    if(!/[a-zA-Z_]{3}/.test(anchor))throw new Error("Missing dependency anchor");
    const path=resolve(ROOT,file);
    const error="Changed dependency "+file+" line "+line;
    if(!existsSync(path) || realpathSync(path)!==path)throw new Error(error);
    requireAnchor(readFileSync(path,"utf8").replaceAll("\r\n","\n"),{file,line,anchor});
}

export function requireAnchor(body,{file,line,anchor}) {
    const error="Changed dependency "+file+" line "+line;
    const at=body.indexOf(anchor);
    if(at<0)throw new Error(error);
    if(body.lastIndexOf(anchor)!==at)throw new Error("Ambiguous dependency "+file+" line "+line);
    if(body.slice(0,at).split("\n").length!==line)throw new Error(error);
}

// Each citation addresses an actual difference, optionally restricted to
// individual variants. Never apply it to every operation with the same name.
export function bindings(report,entries,docs=documents()) {
    const index=new Map(report.differences.map(row=>[row.pointer,row.uses]));
    const key=(pointer,use)=>JSON.stringify([pointer,use.operation,use.wire]);
    const assigned=new Map();
    for(const entry of entries) {
        const {targets,dependency,document}=entry;
        if(!Array.isArray(targets)||!targets.length || !!dependency===!!document)throw new Error("Invalid evidence entry");
        exact(entry,["targets",dependency?"dependency":"document"]);
        if(dependency) {
            exact(dependency,["file","line","anchor","wanted"]);
            verifyHelper(dependency);
        }
        else {
            exact(document,["source","pointer","quote","reason"]);
            if(!text(document.reason))throw new Error("Missing contradiction");
            quotation(docs,document);
        }
        for(const target of targets) {
            exact(target,["pointer"],["operation","wire"]);
            const {pointer,operation,wire}=target;
            if(document && (document.pointer===pointer || document.pointer.startsWith(pointer+"/") ||
                pointer.startsWith(document.pointer+"/")))throw new Error("Circular documentation at "+pointer);
            const uses=(index.get(pointer)??[]).filter(use=>(operation===undefined||use.operation===operation)
                && (wire===undefined||use.wire===wire) && decide(use)==="provisional-drop");
            if(!uses.length)throw new Error("Stale evidence target "+pointer+" "+(operation??""));
            if(uses.length!==1)throw new Error("Ambiguous evidence at "+pointer);
            const [use]=uses;
            if(document && decide(use,{document})!=="documented-correction")throw new Error("Unsupported correction "+pointer);
            const id=key(pointer,use);
            if(assigned.has(id))throw new Error("Duplicate evidence at "+pointer);
            assigned.set(id,dependency?{dependency}:{document});
        }
    }
    return (pointer,use)=>assigned.get(key(pointer,use))??{};
}
