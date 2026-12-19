// Layer 2: the language-neutral bundle. It carries every authored and
// derived claim with its evidence, the policies, and the contexts in which
// the public (citable) audit saw each claim's support. Reserved pools are
// never opened; the audit's sealed totals are not part of this computation.
import {readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";
import {documents} from "../../model/sources.mjs";
import {routes} from "../../model/operations.mjs";
import {readDocument,readSet} from "../../model/files.mjs";
import {resourceNames} from "../../model/resources.mjs";
import {check} from "../../model/check.mjs";
import {publicAudit} from "../../model/audit.mjs";
import {validate} from "../../model/schema.mjs";
import {sha256Hex} from "../../live/live-evidence-attestation.mjs";
import {BUNDLE,LEDGER,MODEL_ID,MODEL_INPUTS} from "../paths.mjs";

function authoredInputs(root) {
    const files=MODEL_INPUTS.flatMap(input=>input.endsWith("/")?readdirSync(join(root,input)).sort().map(name=>input+name):[input]);
    return Object.fromEntries(files.map(file=>[file,sha256Hex(readFileSync(join(root,file)))]));
}

// Serialize one operation, claim list or policy per line so a review can
// address one decision and a diff stays local.
function bundleText(bundle) {
    const lines=Object.entries(bundle).map(([key,value])=>{
        const list=Array.isArray(value)?value:key==="policies"?value.policies:key==="shared"?value.claims:undefined;
        const items=list?"[\n"+list.map(item=>"  "+JSON.stringify(item)).join(",\n")+"\n]":JSON.stringify(value);
        const body=Array.isArray(value) || !list?items:"{"+JSON.stringify(key==="policies"?"policies":"claims")+":"+items+"}";
        return JSON.stringify(key)+":"+body;
    });
    return "{\n"+lines.join(",\n")+"\n}\n";
}

export function generate({root,inputs}) {
    const docs=documents(),catalog=routes(docs),ids=catalog.map(route=>route.operationId);
    const derived=new Map();
    for(const id of ids) {
        const text=inputs.get("spec/model/derived/"+id+".json");
        if(text===undefined)throw new Error("Missing derived input "+id);
        derived.set(id,validate("derived",JSON.parse(text)));
    }
    const model={docs,catalog,ops:readSet("operation",ids),derived,resources:readSet("resource",resourceNames),
        policies:readDocument(join(root,"spec/model/policies.json"),"policies"),
        shared:readDocument(join(root,"spec/model/shared.json"),"shared")};
    // The frozen caller inventory is comparison data for model:check only.
    const audit=publicAudit(check(model,{inventory:false}));
    const seen={};
    for(const [id,entry] of Object.entries(audit.claims)) {
        const contexts=audit.scans[entry.scan].contexts;
        if(contexts.length)seen[id]=contexts;
    }
    const sources=readDocument(join(root,"spec/model/sources.json"),"sources");
    const bundle={
        model:MODEL_ID,
        sources:sources.sources,
        registry:{file:LEDGER,sha256:sha256Hex(readFileSync(join(root,LEDGER)))},
        inputs:authoredInputs(root),
        contexts:audit.contexts,
        seen,
        operations:ids.map(id=>({operation:model.ops.get(id),derived:derived.get(id)})),
        shared:model.shared,
        resources:[...model.resources.values()],
        policies:model.policies,
    };
    return new Map([[BUNDLE,bundleText(validate("bundle",bundle))]]);
}
