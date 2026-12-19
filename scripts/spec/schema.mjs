// A normalized schema has plain JSON values. Source locations are kept
// separately so renaming a component cannot create a wire difference.
const annotations = new Set(["title","description","example","examples","deprecated","externalDocs"]);
const facets = new Set(["type","format","default","pattern","minimum","maximum","multipleOf",
    "maxItems","minItems","minLength","maxLength","minProperties","maxProperties"]);
const flags = new Set(["uniqueItems","writeOnly","readOnly","exclusiveMinimum","exclusiveMaximum","nullable"]);
const sets = new Set(["oneOf","allOf","anyOf"]);
export const object = v => !!v && typeof v === "object" && !Array.isArray(v);
export const isText = v => typeof v === "string" && v.trim().length > 0;
// One RFC 6901 reference token, escaped and unescaped.
export const segment = s => String(s).replaceAll("~","~0").replaceAll("/","~1");
export const unsegment = s => s.replaceAll("~1","/").replaceAll("~0","~");
export const canonical = value => JSON.stringify(value,(_,v)=>object(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])) : v);
export const order = (a,b) => canonical(a)<canonical(b) ? -1 : canonical(a)>canonical(b) ? 1 : 0;

function facet(key,value) {
    if (key === "default") return value;
    const valid = key === "type" ? ["array","boolean","integer","number","object","string"].includes(value)
        : ["format","pattern"].includes(key) ? typeof value === "string"
        : ["maximum","minimum"].includes(key) ? Number.isFinite(value)
        : key === "multipleOf" ? Number.isFinite(value) && value > 0
        : Number.isSafeInteger(value) && value >= 0;
    if (!valid) throw new Error("Invalid schema facet "+key);
    return value;
}

export class WireReader {
    #paths = new WeakMap();
    #overrides = new WeakMap();

    constructor(doc) {
        this.doc = doc;
        const index = (v,at) => {
            if (v === null || typeof v !== "object" || this.#paths.has(v)) return;
            this.#paths.set(v,at);
            for (const [k,child] of Object.entries(v)) index(child,at+"/"+segment(k));
        };
        index(doc,"");
    }

    mark(value,source,overrides = {}) {
        this.#paths.set(value,typeof source === "string" ? source : this.origin(source));
        this.#overrides.set(value,overrides);
        return value;
    }

    origin(node,key) {
        const path = this.#paths.get(node) ?? "";
        if (key === undefined) return path;
        const overrides = this.#overrides.get(node);
        return overrides && Object.hasOwn(overrides,key) ? overrides[key] : path+"/"+segment(key);
    }

    resolve(node,chain) {
        const visited = new Set();
        while (object(node) && Object.hasOwn(node,"$ref")) {
            const { $ref } = node;
            if (typeof $ref !== "string" || !$ref.startsWith("#/") || visited.has($ref)) {
                throw new Error("Invalid or circular reference "+$ref);
            }
            if (Object.keys(node).some(k=>k !== "$ref" && !annotations.has(k) && !k.startsWith("x-")
                && !(chain && k === "nullable"))) throw new Error("Unsupported reference sibling "+$ref);
            if (chain && Object.hasOwn(node,"nullable")) {
                if (typeof node.nullable !== "boolean") throw new Error("Invalid schema flag nullable");
                chain.nullableSource ??= node;
            }
            visited.add($ref);
            node = this.doc;
            let fragment;
            try {
                fragment=decodeURIComponent($ref.slice(2));
            } catch {
                throw new Error("Malformed reference "+$ref);
            }
            for (const name of fragment.split("/")) {
                if (/~(?![01])/.test(name)) throw new Error("Malformed reference "+$ref);
                const key = unsegment(name);
                if (node == null || !Object.hasOwn(node,key)) throw new Error("Broken reference "+$ref);
                node = node[key];
            }
            if (!object(node)) throw new Error("Expected an object reference "+$ref);
        }
        return node;
    }

    schema(input,parents = []) {
        const chain = {};
        const node = this.resolve(input,chain);
        if (!object(node)) throw new Error("Expected schema object");
        const ancestor = parents.indexOf(node);
        const overrides = {};
        const result = this.mark({},node,overrides);
        if (ancestor >= 0) {
            result.$cycle = parents.length-ancestor;
            // The ancestor may have been reached through a nullable alias.
            // This reference starts with the definition's own null rule.
            if (node.nullable) result.nullable=true;
        } else {
            const child = x => this.schema(x,[...parents,node]);
            for (const [key,value] of Object.entries(node)) {
                if (annotations.has(key) || key.startsWith("x-")) continue;
                if (facets.has(key)) result[key]=facet(key,value);
                else if (flags.has(key)) {
                    if (typeof value !== "boolean") throw new Error("Invalid schema flag "+key);
                    if (value) result[key]=true;
                } else if (key === "enum" || key === "required" || sets.has(key)) {
                    if (!Array.isArray(value) || !value.length ||
                        (key === "required" && value.some(v=>typeof v !== "string"))) {
                        throw new Error("Expected nonempty schema list "+key);
                    }
                    const items = value.map((v,i)=>({ value:sets.has(key) ? child(v) : v, at:this.origin(value,i) }));
                    items.sort((a,b)=>order(a.value,b.value));
                    result[key]=this.mark(items.map(item=>item.value),value,items.map(item=>item.at));
                } else if (key === "properties" && object(value)) {
                    const entries=Object.entries(value).map(([k,v])=>[k,child(v)]);
                    result.properties=this.mark(Object.fromEntries(entries),value);
                } else if (key === "additionalProperties" && typeof value === "boolean") {
                    if (!value) result[key]=false;
                } else if (["items","additionalProperties","not"].includes(key)) result[key]=child(value);
                else throw new Error("Unsupported schema at "+this.origin(node,key));
            }
        }
        // The existing corrected 3.0 dialect puts nullable beside references.
        if (chain.nullableSource) {
            if (chain.nullableSource.nullable) result.nullable=true;
            else delete result.nullable;
            overrides.nullable=this.origin(chain.nullableSource,"nullable");
        }
        return result;
    }
}
