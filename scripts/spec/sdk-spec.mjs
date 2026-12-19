// The SDK spec: the proposed contract under the SDK's names. Only names
// change here: path prefix, positional path variable names, operation IDs,
// tags, group and method names, schema and security scheme aliases. S3
// checks that the wire form is unchanged; a name map that alters the
// contract fails there, not here.
import { HTTP_METHODS, canonicalizePath } from "../official-openapi-report.mjs";
import { object } from "./schema.mjs";

const NAME=/^[A-Za-z_][A-Za-z0-9_.-]*$/;
const OPERATION_KEYS=new Set(["route","operationId","pathVariables","tags","group","method"]);

const CONSTANT=/^[A-Z][A-Z0-9_]*$/;

// Structural rules of sdk-names.json. Returns messages, empty when valid.
export function namesProblems(names,proposal) {
    const out=[];
    if (!object(names) || typeof names.pathPrefix!=="string" || !object(names.operations) || !object(names.schemas) ||
        !object(names.securitySchemes)) return ["sdk-names.json needs pathPrefix, operations, schemas and securitySchemes"];
    const routes=new Map();
    for (const [path,item] of Object.entries(proposal.paths)) for (const m of HTTP_METHODS) {
        if (item[m]) routes.set(item[m].operationId,{route:m.toUpperCase()+" "+canonicalizePath(path),path});
    }
    const sdkIds=new Set();
    for (const [official,entry] of Object.entries(names.operations)) {
        const known=routes.get(official);
        if (!known) { out.push("Unknown official operation "+official); continue; }
        for (const key of Object.keys(entry)) if (!OPERATION_KEYS.has(key)) out.push(official+": unknown key "+key);
        if (entry.route!==known.route) out.push(official+": route "+entry.route+" is not "+known.route);
        if (typeof entry.operationId!=="string" || !NAME.test(entry.operationId)) out.push(official+": invalid operationId");
        else if (sdkIds.has(entry.operationId)) out.push(official+": repeated SDK operationId "+entry.operationId);
        else sdkIds.add(entry.operationId);
        const slots=[...known.path.matchAll(/\{([^}]+)\}/g)].length;
        if (entry.pathVariables && (!Array.isArray(entry.pathVariables) || entry.pathVariables.length!==slots ||
            !entry.pathVariables.every(v=>NAME.test(v)) || new Set(entry.pathVariables).size!==slots)) {
            out.push(official+": pathVariables must name each of the "+slots+" path slots once");
        }
        if (entry.tags && (!Array.isArray(entry.tags) || !entry.tags.every(t=>typeof t==="string" && t))) out.push(official+": invalid tags");
        if (("group" in entry)!==("method" in entry)) out.push(official+": group and method are set together");
    }
    for (const official of routes.keys()) if (!names.operations[official]) out.push("No SDK name for "+official);
    for (const [kind,map] of [["schemas",names.schemas],["securitySchemes",names.securitySchemes]]) {
        for (const [from,to] of Object.entries(map)) if (!NAME.test(from) || typeof to!=="string" || !NAME.test(to)) {
            out.push(kind+": invalid alias "+from);
        }
    }
    if (names.constants!==undefined) {
        if (!object(names.constants)) out.push("constants must map schema names to constant names");
        else for (const [schema,constant] of Object.entries(names.constants)) {
            if (!NAME.test(schema) || typeof constant!=="string" || !CONSTANT.test(constant)) out.push("constants: invalid entry "+schema);
        }
    }
    return out;
}

const escapeRef=name=>name.replaceAll("~","~0").replaceAll("/","~1");

function renameRefs(node,schemas) {
    if (Array.isArray(node)) return node.map(n=>renameRefs(n,schemas));
    if (!object(node)) return node;
    const out={};
    for (const [k,v] of Object.entries(node)) {
        if (k==="$ref" && typeof v==="string" && v.startsWith("#/components/schemas/")) {
            const name=v.slice("#/components/schemas/".length);
            const plain=name.replaceAll("~1","/").replaceAll("~0","~");
            out[k]=Object.hasOwn(schemas,plain)?"#/components/schemas/"+escapeRef(schemas[plain]):v;
        } else out[k]=renameRefs(v,schemas);
    }
    return out;
}

function renameKeys(map,aliases) {
    const out={};
    for (const [k,v] of Object.entries(map)) out[Object.hasOwn(aliases,k)?aliases[k]:k]=v;
    return out;
}

export function buildSdkSpec(proposal,names) {
    let doc=renameRefs(structuredClone(proposal),names.schemas);
    if (doc.components?.schemas) doc.components.schemas=renameKeys(doc.components.schemas,names.schemas);
    if (doc.components?.securitySchemes) doc.components.securitySchemes=renameKeys(doc.components.securitySchemes,names.securitySchemes);
    const security=list=>list.map(group=>renameKeys(group,names.securitySchemes));
    if (Array.isArray(doc.security)) doc.security=security(doc.security);
    const byId=names.operations;
    const paths={};
    const prefix=names.pathPrefix;
    const moveServers=servers=>servers?.map(s=>({...s,url:s.url.replace(/\/$/,"")+prefix}));
    for (const [path,item] of Object.entries(doc.paths)) {
        const ops=HTTP_METHODS.filter(m=>item[m]);
        // All operations of a path share its variables; take the names of
        // the first and require the others to agree.
        const lists=ops.map(m=>byId[item[m].operationId]?.pathVariables).filter(Boolean);
        const slots=[...path.matchAll(/\{([^}]+)\}/g)].map(m=>m[1]);
        const variables=lists[0] ?? slots;
        if (lists.some(l=>l.join()!==variables.join())) throw new Error("Operations of "+path+" disagree on path variable names");
        const rename=new Map(slots.map((s,i)=>[s,variables[i]]));
        let next=path.startsWith(prefix+"/")?path.slice(prefix.length):path;
        next=next.replace(/\{([^}]+)\}/g,(_,v)=>"{"+(rename.get(v) ?? v)+"}");
        const out={...item};
        if (path.startsWith(prefix+"/")) {
            if (out.servers) out.servers=moveServers(out.servers);
            for (const m of ops) if (out[m].servers) out[m]={...out[m],servers:moveServers(out[m].servers)};
        }
        const params=list=>list?.map(p=>p.in==="path" && rename.has(p.name)?{...p,name:rename.get(p.name)}:p);
        if (out.parameters) out.parameters=params(out.parameters);
        for (const m of ops) {
            const op={...out[m]};
            const entry=byId[op.operationId];
            if (op.parameters) op.parameters=params(op.parameters);
            if (Array.isArray(op.security)) op.security=security(op.security);
            if (entry) {
                op["x-clockify-official-operation-id"]=op.operationId;
                op.operationId=entry.operationId;
                if (entry.tags) op.tags=entry.tags;
                if (entry.group) {
                    op["x-fern-sdk-group-name"]=entry.group;
                    op["x-fern-sdk-method-name"]=entry.method;
                }
            }
            out[m]=op;
        }
        if (Object.hasOwn(paths,next)) {
            // Two official paths differ only in variable names. Push each
            // item's shared parameters and servers into its operations,
            // then merge the operations into one path item.
            const a=lower(paths[next]),b=lower(out);
            for (const m of HTTP_METHODS) if (a[m] && b[m]) throw new Error("Two operations become "+m.toUpperCase()+" "+next);
            paths[next]={...a,...b};
        } else paths[next]=out;
    }
    doc={...doc,paths};
    if (!path0(doc)) throw new Error("The SDK spec has no paths");
    return doc;
}

// Marks the enum schemas the SDK also exports as a value list (`export
// const`), named in sdk-names.json `constants`. Runs on the finished SDK
// document, after the refinements; the generator reads the mark.
export function markConstants(doc,names) {
    for (const [schema,constant] of Object.entries(names.constants ?? {})) {
        const target=doc.components?.schemas?.[schema];
        if (!object(target)) throw new Error("sdk-names.json constants: no schema "+schema+" in the SDK document");
        target["x-clockify-sdk-constant"]=constant;
    }
    return doc;
}

const path0=doc=>Object.keys(doc.paths).length>0;

function lower(item) {
    const out={};
    for (const m of HTTP_METHODS) {
        if (!item[m]) continue;
        const op={...item[m]};
        if (item.parameters?.length) {
            const own=new Set((op.parameters ?? []).map(p=>p.in+":"+p.name));
            op.parameters=[...item.parameters.filter(p=>!own.has(p.in+":"+p.name)),...(op.parameters ?? [])];
        }
        if (item.servers && !op.servers) op.servers=item.servers;
        out[m]=op;
    }
    for (const [k,v] of Object.entries(item)) if (!HTTP_METHODS.includes(k) && !["parameters","servers"].includes(k)) out[k]=v;
    return out;
}
