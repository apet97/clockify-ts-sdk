// Copy the generated behaviour bundle and its schema into dist, after
// checking the bundle against the draft 2020-12 schema and the digests of
// the official snapshot and recording registry it names.
import {createHash} from "node:crypto";
import {copyFileSync,mkdirSync,readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import Ajv from "ajv/dist/2020.js";

const root=new URL("../../",import.meta.url);
const dist=new URL("../dist/",import.meta.url);
const read=path=>readFileSync(new URL(path,root));
const sha=bytes=>createHash("sha256").update(bytes).digest("hex");

export function checkBundle(bundle,schema,read) {
    const ajv=new Ajv({allowUnionTypes:true,strictTypes:false,strictRequired:false});
    const valid=ajv.compile(schema);
    if(!valid(bundle))throw new Error("behavior-model.json does not match its schema: "+ajv.errorsText(valid.errors?.slice(0,3)));
    if(bundle.inputs["spec/model/model.schema.json"]!==sha(read("spec/model/model.schema.json"))) {
        throw new Error("behavior-model.json was built from another schema. Run npm run model:generate.");
    }
    for(const source of bundle.sources) {
        if(sha(read(source.file))!==source.sha256)throw new Error("behavior-model.json names a changed snapshot "+source.file);
    }
    if(sha(read(bundle.registry.file))!==bundle.registry.sha256)throw new Error("behavior-model.json names a changed recording registry");
    return bundle;
}

if(process.argv[1]===fileURLToPath(import.meta.url)) {
    const bundle=JSON.parse(read("spec/model/behavior-model.json"));
    checkBundle(bundle,JSON.parse(read("spec/model/model.schema.json")),read);
    mkdirSync(dist,{recursive:true});
    copyFileSync(new URL("spec/model/behavior-model.json",root),new URL("behavior-model.json",dist));
    copyFileSync(new URL("spec/model/model.schema.json",root),new URL("behavior-model.schema.json",dist));
    // The operations each helper calls (scripts/generate-helper-operations.mjs; its drift gate keeps the file current).
    copyFileSync(new URL("helper-operations.json",new URL("../",import.meta.url)),new URL("helper-operations.json",dist));
    console.log("Copied the checked behaviour bundle, its schema and the helper operations into dist.");
}
