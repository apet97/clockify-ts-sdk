import { canonicalizePath, HTTP_METHODS, operationKey } from "../official-openapi-report.mjs";
import { WireReader, canonical, order, object } from "./schema.mjs";
import { fields, parameters, payload } from "./parts.mjs";

function alternatives(values) {
    return [...new Map(values.map(value=>[canonical(value),value])).values()].sort(order);
}

function credentials(reader,requirements) {
    if (!Array.isArray(requirements)) throw new Error("Invalid security requirements");
    const schemes=reader.doc.components?.securitySchemes;
    // Outer array is OR, each inner array is AND. Compare the wire names,
    // so that renaming an API-key scheme has no effect.
    const groups=requirements.map(group=>{
        if (!object(group)) throw new Error("Invalid security group");
        return alternatives(Object.entries(group).map(([name,scopes])=>{
            if (!schemes || !Object.hasOwn(schemes,name)) throw new Error("Unknown security scheme "+name);
            const scheme=reader.resolve(schemes[name]);
            if (scheme.type!=="apiKey" || !["cookie","header","query"].includes(scheme.in)
                || typeof scheme.name !== "string" || !scheme.name || !Array.isArray(scopes) || scopes.length) {
                throw new Error("Unsupported security scheme "+name);
            }
            return [scheme.in,scheme.in==="header" ? scheme.name.toLowerCase() : scheme.name];
        }));
    });
    const unique=alternatives(groups);
    return unique.length===1 && !unique[0].length ? [] : unique;
}

function endpoints(reader,item,op,path) {
    for (const node of [op,item,reader.doc]) {
        if ("servers" in node && (!Array.isArray(node.servers) || !node.servers.every(object))) {
            throw new Error("Unsupported service list at "+reader.origin(node,"servers"));
        }
    }
    const explicit=op.servers ?? item.servers;
    let servers=explicit ?? reader.doc.servers ?? [];
    // The local spec lists all services at the root and selects the
    // effective one per operation. The official spec uses path servers.
    const host=op["x-clockify-host"];
    if (!explicit && host) {
        servers=servers.filter(s=>s.url===host);
        if (!servers.length) throw new Error("Unlisted service "+host);
    }
    const route=path.replace(/\{[^}]+\}/g,"{}");
    if (!servers.length) return [route];
    return alternatives(servers.map(server=>{
        if (typeof server.url !== "string" || /[{}]/.test(server.url)) {
            throw new Error("Unsupported service at "+reader.origin(server));
        }
        if (host && server.url!==host) throw new Error("Service and host disagree at "+reader.origin(op));
        return server.url.replace(/\/$/,"")+route;
    }));
}

function operation(reader,item,op,path,method) {
    fields(reader,op,["operationId","tags","parameters","requestBody","responses","servers","security","externalDocs"]);
    const key=operationKey(method,path);
    const pointer=reader.origin(op);
    const source=Object.hasOwn(op,"security") ? op : reader.doc;
    const server=op.servers ? op : item.servers ? item : reader.doc;
    const wire=reader.mark({
        method:method.toUpperCase(),
        path:canonicalizePath(path),
        endpoints:endpoints(reader,item,op,path),
        security:credentials(reader,Object.hasOwn(source,"security") ? source.security : []),
        parameters:parameters(reader,path,item.parameters,op.parameters,pointer+"/parameters"),
    },op,{endpoints:reader.origin(server,"servers"),security:reader.origin(source,"security")});
    if ("requestBody" in op) wire.requestBody=payload(reader,op.requestBody,"request");
    if (!object(op.responses) || !Object.keys(op.responses).length) throw new Error("Missing responses");
    wire.responses=reader.mark(Object.fromEntries(Object.entries(op.responses)
        .filter(([status])=>!status.startsWith("x-")).map(([status,response])=>{
            if (!/^(?:default|[1-5](?:XX|[0-9]{2}))$/.test(status)) throw new Error("Unsupported status "+status);
            return [status,payload(reader,response,"response")];
        })),op.responses);
    return { key, operationId:op.operationId, path, pointer, wire };
}

export function wireForm(doc) {
    if (!/^3\.0\.\d+$/.test(doc.openapi) || !object(doc.paths)) throw new Error("Expected an OpenAPI 3.0 document");
    const reader=new WireReader(doc), operations=new Map();
    for (const [path,raw] of Object.entries(doc.paths)) {
        if (path.startsWith("x-")) continue;
        const item=reader.resolve(raw);
        fields(reader,item,[...HTTP_METHODS,"servers","parameters"]);
        for (const method of HTTP_METHODS) {
            if (!Object.hasOwn(item,method)) continue;
            try {
                const entry=operation(reader,item,item[method],path,method);
                if (operations.has(entry.key)) throw new Error("Ambiguous route "+entry.key);
                operations.set(entry.key,entry);
            } catch (error) {
                throw new Error(method.toUpperCase()+" "+path+" — "+error.message,{cause:error});
            }
        }
    }
    return { reader,operations };
}

export function paired(official,corrected) {
    return [...new Set([...official.operations.keys(),...corrected.operations.keys()])].sort().map(key=>{
        const a=official.operations.get(key), b=corrected.operations.get(key);
        if (!a || !b) throw new Error("Unmatched route "+key);
        return [a,b];
    });
}
