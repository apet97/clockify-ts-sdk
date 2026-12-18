import { readFileSync,realpathSync } from "node:fs";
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
    const path=resolve(ROOT,file);
    if(realpathSync(path)!==path || !readFileSync(path,"utf8").split("\n")[line-1]?.includes(anchor)) {
        throw new Error("Changed dependency "+file+" line "+line);
    }
}

// Each citation addresses an actual difference, optionally restricted to
// individual variants. Never apply it to every operation with the same name.
export function bindings(report,entries,docs=documents()) {
    const index=new Map(report.differences.map(row=>[row.pointer,row.uses]));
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
            if(document?.pointer===pointer)throw new Error("Circular documentation at "+pointer);
            const uses=(index.get(pointer)??[]).filter(use=>(operation===undefined||use.operation===operation)
                && (wire===undefined||use.wire===wire) && decide(use)==="provisional-drop");
            if(!uses.length)throw new Error("Stale evidence target "+pointer+" "+(operation??""));
            for(const use of uses) {
                if(document && decide(use,{document})!=="documented-correction")throw new Error("Unsupported correction "+pointer);
                if(assigned.has(use))throw new Error("Duplicate evidence at "+pointer);
                assigned.set(use,dependency?{dependency}:{document});
            }
        }
    }
    return (_,use)=>assigned.get(use)??{};
}
