// RFC 6902 JSON Patch and RFC 6901 pointers, strict. Errors carry the rule
// that failed so a caller can tell a stale test from an invalid pointer.
import { isDeepStrictEqual } from "node:util";
import { segment, unsegment } from "./schema.mjs";

export class PatchError extends Error {
    constructor(rule,message,detail={}) {
        super(message);
        this.name="PatchError";
        this.rule=rule;
        Object.assign(this,detail);
    }
}

const container=v=>v!==null && typeof v==="object";

export function parsePointer(pointer) {
    if (typeof pointer!=="string" || (pointer!=="" && !pointer.startsWith("/")) || /~(?![01])/.test(pointer)) {
        throw new PatchError("invalid-pointer","Invalid JSON pointer "+JSON.stringify(pointer),{pointer});
    }
    return pointer==="" ? [] : pointer.slice(1).split("/").map(unsegment);
}

export const formatPointer=parts=>parts.map(p=>"/"+segment(p)).join("");

// `path` is `ancestor` or lies below it; two pointers overlap when either holds the other.
export const within=(path,ancestor)=>path===ancestor || path.startsWith(ancestor+"/");
export const overlaps=(a,b)=>within(a,b) || within(b,a);

const index=(array,token,pointer,{append=false}={})=>{
    if (append && token==="-") return array.length;
    if (!/^(?:0|[1-9]\d*)$/.test(token)) throw new PatchError("invalid-pointer","Not an array index in "+pointer,{pointer});
    const i=Number(token);
    if (i>(append?array.length:array.length-1)) throw new PatchError("missing","Index out of range in "+pointer,{pointer});
    return i;
};

// Returns the value at a pointer, or throws "missing".
export function get(doc,pointer) {
    let node=doc;
    for (const token of parsePointer(pointer)) {
        if (Array.isArray(node)) node=node[index(node,token,pointer)];
        else if (container(node) && Object.hasOwn(node,token)) node=node[token];
        else throw new PatchError("missing","Nothing at "+pointer,{pointer});
    }
    return node;
}

export function has(doc,pointer) {
    try { get(doc,pointer); return true; } catch (error) {
        if (error.rule==="missing") return false;
        throw error;
    }
}

function parentOf(doc,pointer) {
    const parts=parsePointer(pointer);
    if (!parts.length) throw new PatchError("invalid-pointer","The whole document cannot be the target",{pointer});
    const last=parts.pop();
    const parent=get(doc,formatPointer(parts));
    if (!container(parent)) throw new PatchError("missing","The parent of "+pointer+" is not a container",{pointer});
    return {parent,last};
}

function add(doc,pointer,value) {
    const {parent,last}=parentOf(doc,pointer);
    if (Array.isArray(parent)) parent.splice(index(parent,last,pointer,{append:true}),0,value);
    else parent[last]=value;
}

function remove(doc,pointer) {
    const {parent,last}=parentOf(doc,pointer);
    if (Array.isArray(parent)) return parent.splice(index(parent,last,pointer),1)[0];
    if (!Object.hasOwn(parent,last)) throw new PatchError("missing","Nothing to remove at "+pointer,{pointer});
    const value=parent[last];
    delete parent[last];
    return value;
}

export function applyOperation(doc,op,at=0) {
    if (!container(op) || typeof op.op!=="string") throw new PatchError("invalid-operation","Operation "+at+" is malformed");
    const {path}=op;
    parsePointer(path);
    switch (op.op) {
    case "test": {
        if (!Object.hasOwn(op,"value")) throw new PatchError("invalid-operation","A test needs a value",{pointer:path});
        let actual;
        try { actual=get(doc,path); } catch (error) {
            if (error.rule==="missing") throw new PatchError("stale-test","Expected a value at "+path+" and found none",{pointer:path});
            throw error;
        }
        if (!isDeepStrictEqual(actual,op.value)) {
            throw new PatchError("stale-test","The value at "+path+" no longer matches its test",{pointer:path,actual});
        }
        return;
    }
    case "add":
        if (!Object.hasOwn(op,"value")) throw new PatchError("invalid-operation","An add needs a value",{pointer:path});
        return add(doc,path,structuredClone(op.value));
    case "remove":
        remove(doc,path);
        return;
    case "replace":
        if (!Object.hasOwn(op,"value")) throw new PatchError("invalid-operation","A replace needs a value",{pointer:path});
    {
        get(doc,path);
        const {parent,last}=parentOf(doc,path);
        // Keep the member's position so the proposal reads like the original.
        if (Array.isArray(parent)) parent[index(parent,last,path)]=structuredClone(op.value);
        else parent[last]=structuredClone(op.value);
        return;
    }
    case "move": {
        parsePointer(op.from);
        if (path===op.from) return;
        if (path.startsWith(op.from+"/")) throw new PatchError("invalid-operation","Cannot move "+op.from+" into itself");
        return add(doc,path,remove(doc,op.from));
    }
    case "copy":
        parsePointer(op.from);
        return add(doc,path,structuredClone(get(doc,op.from)));
    default:
        throw new PatchError("invalid-operation","Unknown operation "+op.op,{pointer:path});
    }
}

// Applies a whole patch to a copy; the input is never changed.
export function applyPatch(doc,ops) {
    if (!Array.isArray(ops)) throw new PatchError("invalid-operation","A patch is an array");
    const copy=structuredClone(doc);
    ops.forEach((op,i)=>applyOperation(copy,op,i));
    return copy;
}
