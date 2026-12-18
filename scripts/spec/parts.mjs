import { object } from "./schema.mjs";

const prose = ["description","summary","example","examples","deprecated"];
export function fields(reader,node,allowed) {
    if (!object(node)) throw new Error("Expected object at "+reader.origin(node));
    for (const key of Object.keys(node)) {
        if (!allowed.includes(key) && !prose.includes(key) && !key.startsWith("x-")) {
            throw new Error("Unsupported field "+reader.origin(node,key));
        }
    }
}

function mapNames(reader,node,transform,fold=false) {
    if (!object(node)) throw new Error("Expected mapping at "+reader.origin(node));
    const values = new Map(), pointers = new Map();
    for (const [name,input] of Object.entries(node)) {
        const key = fold ? name.toLowerCase() : name;
        if (values.has(key)) throw new Error("Duplicate key "+reader.origin(node,name));
        values.set(key,transform(input));
        pointers.set(key,reader.origin(node,name));
    }
    return reader.mark(Object.fromEntries(values),node,Object.fromEntries(pointers));
}

function flag(reader,node,key,fallback=false) {
    if (!Object.hasOwn(node,key)) return fallback;
    if (typeof node[key] !== "boolean") throw new Error("Invalid boolean "+reader.origin(node,key));
    return node[key];
}

function content(reader,raw) {
    return mapNames(reader,raw,media=>{
        fields(reader,media,["schema","encoding"]);
        const result=reader.mark({},media);
        if ("schema" in media) result.schema=reader.schema(media.schema);
        if ("encoding" in media) {
            result.encoding=mapNames(reader,media.encoding,part=>{
                fields(reader,part,["contentType","headers"]);
                const encoding=reader.mark({},part);
                if ("contentType" in part) {
                    if (typeof part.contentType !== "string") throw new Error("Invalid "+reader.origin(part,"contentType"));
                    encoding.contentType=part.contentType;
                }
                if ("headers" in part) encoding.headers=headers(reader,part.headers);
                return encoding;
            });
        }
        return result;
    },true);
}

const styles={query:["form","spaceDelimited","pipeDelimited","deepObject"],cookie:["form"],
    path:["simple","matrix","label"],header:["simple"]};
function parameter(reader,node,location) {
    fields(reader,node,["in","name","required","schema","style","explode","allowReserved","allowEmptyValue","content"]);
    const required=flag(reader,node,"required");
    if (location==="path" && !required) throw new Error("Expected required path parameter");
    const result=reader.mark({required},node);
    if (("content" in node) === ("schema" in node)) throw new Error("Expected one parameter schema or content at "+reader.origin(node));
    if ("content" in node) {
        if (["style","explode","allowReserved"].some(key=>key in node)) throw new Error("Unsupported content encoding");
        result.content=content(reader,node.content);
    } else {
        result.style="style" in node ? node.style : styles[location][0];
        if (!styles[location].includes(result.style)) throw new Error("Unsupported style at "+reader.origin(node,"style"));
        result.explode=flag(reader,node,"explode",result.style==="form");
        result.schema=reader.schema(node.schema);
    }
    for (const key of ["allowReserved","allowEmptyValue"]) if (flag(reader,node,key)) result[key]=true;
    return result;
}

function headers(reader,node) {
    return mapNames(reader,node,header=>parameter(reader,reader.resolve(header),"header"),true);
}

export function payload(reader,input,kind) {
    const node=reader.resolve(input),request=kind==="request";
    fields(reader,node,request ? ["content","required"] : ["content","headers"]);
    const result=reader.mark({},node);
    if (request) {
        result.required=flag(reader,node,"required");
        if (!node.content) throw new Error("Missing request body content");
    }
    if ("headers" in node) result.headers=headers(reader,node.headers);
    if ("content" in node) result.content=content(reader,node.content);
    return result;
}

export function parameters(reader,path,shared=[],local=[],missing="") {
    const slots=[...path.matchAll(/\{([^}]+)\}/g)].map(match=>match[1]);
    const params=new Map(), locations=new Map();
    for (const list of [shared,local]) {
        if (!Array.isArray(list)) throw new Error("Expected parameter array");
        const seen=new Set();
        for (const raw of list) {
            const param=reader.resolve(raw);
            const {in:location,name}=param;
            if (!Object.hasOwn(styles,location) || typeof name!=="string" || !name) {
                throw new Error("Invalid parameter at "+reader.origin(raw));
            }
            const index=location==="path" ? slots.indexOf(name) : location==="header" ? name.toLowerCase() : name;
            if (index===-1) throw new Error("Unmatched path parameter "+name);
            const key=location+":"+index;
            if (seen.has(key)) throw new Error("Duplicate parameter "+key);
            seen.add(key);
            params.set(key,parameter(reader,param,location));
            locations.set(key,reader.origin(param));
        }
    }
    slots.forEach((name,i)=>{
        if (!params.has("path:"+i)) throw new Error("Missing path parameter "+name);
    });
    return reader.mark(Object.fromEntries(params),local.length ? local : missing,Object.fromEntries(locations));
}
