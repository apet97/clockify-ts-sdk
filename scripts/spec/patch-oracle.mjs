// A second, independent RFC 6902 applier used only to re-apply the exported
// patch. It shares no code with patch.mjs: it works on JSON text, rebuilds
// each changed path immutably and compares tests by canonical text.
const decode=pointer=>{
    if (pointer==="") return [];
    if (pointer[0]!=="/") throw new Error("bad pointer "+pointer);
    return pointer.split("/").slice(1).map(t=>{
        if (/~[^01]|~$/.test(t)) throw new Error("bad pointer "+pointer);
        return t.replace(/~1/g,"/").replace(/~0/g,"~");
    });
};
const sorted=v=>Array.isArray(v)?v.map(sorted):v&&typeof v==="object"?
    Object.keys(v).sort().reduce((o,k)=>(o[k]=sorted(v[k]),o),{}):v;
const same=(a,b)=>JSON.stringify(sorted(a))===JSON.stringify(sorted(b));
const position=(arr,t,extra)=>{
    const n=t==="-"&&extra?arr.length:/^(0|[1-9][0-9]*)$/.test(t)?parseInt(t,10):NaN;
    if (!(n>=0 && n<arr.length+(extra?1:0))) throw new Error("bad index "+t);
    return n;
};
function read(node,tokens) {
    return tokens.reduce((n,t)=>{
        if (Array.isArray(n)) return n[position(n,t,false)];
        if (n && typeof n==="object" && Object.prototype.hasOwnProperty.call(n,t)) return n[t];
        throw new Error("missing "+t);
    },node);
}
// Returns a new tree in which fn transformed the parent of the last token.
function edit(node,tokens,fn) {
    if (tokens.length===1) return fn(node,tokens[0]);
    const [head,...rest]=tokens;
    if (Array.isArray(node)) {
        const i=position(node,head,false);
        return node.map((child,j)=>j===i?edit(child,rest,fn):child);
    }
    if (!node || typeof node!=="object" || !Object.prototype.hasOwnProperty.call(node,head)) throw new Error("missing "+head);
    return {...node,[head]:edit(node[head],rest,fn)};
}
const insert=(value)=>(parent,t)=>{
    if (Array.isArray(parent)) {
        const i=position(parent,t,true);
        return [...parent.slice(0,i),value,...parent.slice(i)];
    }
    if (!parent || typeof parent!=="object") throw new Error("not a container");
    return {...parent,[t]:value};
};
const drop=(parent,t)=>{
    if (Array.isArray(parent)) {
        const i=position(parent,t,false);
        return parent.filter((_,j)=>j!==i);
    }
    if (!parent || typeof parent!=="object" || !Object.prototype.hasOwnProperty.call(parent,t)) throw new Error("missing "+t);
    const {[t]:_,...rest}=parent;
    return rest;
};

export function reapply(documentText,patchText) {
    let doc=JSON.parse(documentText);
    const ops=JSON.parse(patchText);
    for (const op of ops) {
        const path=decode(op.path);
        const value=op.value===undefined?undefined:JSON.parse(JSON.stringify(op.value));
        if (op.op==="test") {
            if (!same(read(doc,path),op.value)) throw new Error("test failed at "+op.path);
        } else if (op.op==="add") doc=edit(doc,path,insert(value));
        else if (op.op==="remove") doc=edit(doc,path,drop);
        else if (op.op==="replace") {
            read(doc,path);
            doc=edit(edit(doc,path,drop),path,insert(value));
        } else if (op.op==="move") {
            const from=decode(op.from),moved=read(doc,from);
            doc=edit(edit(doc,from,drop),path,insert(moved));
        } else if (op.op==="copy") doc=edit(doc,path,insert(read(doc,decode(op.from))));
        else throw new Error("unknown op "+op.op);
    }
    return doc;
}
