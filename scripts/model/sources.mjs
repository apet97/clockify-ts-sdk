import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { ROOT, SPEC_PATHS, parseSpec, OFFICIAL_OPENAPI_URL } from "../official-openapi-report.mjs";
import { validate } from "./schema.mjs";
import { readDocument } from "./files.mjs";

// The external capture is the only document currently admitted. Neither
// corrected prose nor SDK documentation can corroborate the SDK itself.
export function documents(data=readDocument(resolve(ROOT,"spec/model/sources.json")),read=readFileSync) {
    const provenance=readDocument(resolve(ROOT,"spec/corrected/local-spec-provenance.json"));
    const {sources}=validate("sources",data);
    const source=sources[0],pinned=provenance.officialSnapshot;
    if(sources.length!==1 || source.file!==SPEC_PATHS.official || source.url!==OFFICIAL_OPENAPI_URL ||
        source.file!==pinned.path || source.captured!==pinned.fetchedOn || source.sha256!==pinned.sha256) {
        throw new Error("Unregistered external source or capture mismatch");
    }
    const bytes=read(resolve(ROOT,source.file));
    if(createHash("sha256").update(bytes).digest("hex")!==source.sha256)throw new Error("External source hash changed");
    return new Map([[source.id,parseSpec(bytes.toString("utf8"),source.file)]]);
}

export function dereference(value,pointer) {
    if(typeof pointer!=="string" || !pointer.startsWith("/") || /~(?![01])/.test(pointer)) {
        throw new Error("Invalid JSON pointer");
    }
    for(const part of pointer.slice(1).split("/")) {
        const key=part.replaceAll("~1","/").replaceAll("~0","~");
        if(!value || typeof value!=="object" || !Object.hasOwn(value,key) ||
            (Array.isArray(value) && !/^(0|[1-9]\d*)$/.test(key)))throw new Error("Missing pointer "+pointer);
        value=value[key];
    }
    return value;
}

export function quotation(docs,{source,pointer,quote}) {
    if(!docs.has(source))throw new Error("Unknown external source "+source);
    const value=dereference(docs.get(source),pointer);
    const prose=typeof value==="string" && pointer.endsWith("/description");
    if(typeof quote!=="string" || !quote.trim() || !(prose?value.includes(quote):
        quote===(typeof value==="string"?value:JSON.stringify(value)))) {
        throw new Error("Quote mismatch at "+pointer);
    }
    return value;
}
