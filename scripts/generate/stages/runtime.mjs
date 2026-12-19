// Layer 3: the compact runtime tables of @apet97/clockify115-sdk/behavior.
// IDs, labels, typed values, applicability and seen contexts; no evidence.
import {BUNDLE,GENERATED_HEADER as HEADER} from "../paths.mjs";

const FAMILIES=["effect","clears","lag","pageSize","errors","nullability","repeatSafe"];
const literal=value=>JSON.stringify(value);
const comment=text=>text.replaceAll("*/","*\\/").replace(/\s+/g," ").trim();
const pascal=text=>text.split(/[^A-Za-z0-9]+/).filter(Boolean).map(w=>w[0].toUpperCase()+w.slice(1)).join("");

// The generated export of item `itemId` of a policy, such as errorsMatchSdkDelete for errors.match item
// sdk.delete. Without an item it is the prefix every item export of the policy starts with.
export const exportName=(policyId,itemId="")=>policyId.split(".")[0]+pascal(policyId.slice(policyId.indexOf(".")+1))+pascal(itemId);

function policyModule(policies) {
    const groups=new Map();
    for(const p of policies) {
        const [group,...rest]=p.id.split(".");
        if(!rest.length)throw new Error("Policy "+p.id+" has no group");
        if(!groups.has(group))groups.set(group,[]);
        groups.get(group).push(p);
    }
    const out=[HEADER,'import { deepFreeze } from "../internal/deep-freeze.js";\n'];
    // A list of identified items is also exported item by item, so a caller
    // that needs one item does not bundle the whole list.
    const items=new Map();
    for(const p of policies) {
        if(!Array.isArray(p.value) || !p.value.length || !p.value.every(v=>v && typeof v==="object" && typeof v.id==="string"))continue;
        const names=p.value.map(v=>exportName(p.id,v.id));
        if(new Set(names).size!==names.length)throw new Error("Policy "+p.id+" has items whose names collide");
        items.set(p.id,names);
        p.value.forEach((v,i)=>out.push("\n/** Item `"+v.id+"` of policy `"+p.id+"`. */\nexport const "+names[i]+" = /* @__PURE__ */ deepFreeze("+literal(v)+");\n"));
    }
    for(const [group,list] of groups) {
        out.push("\nexport const "+group+" = /* @__PURE__ */ deepFreeze({\n");
        for(const p of list) {
            out.push("    /** "+comment(p.reason)+" Unit: "+p.unit+". Policy `"+p.id+"`. */\n");
            const value=items.has(p.id)?"["+items.get(p.id).join(", ")+"]":literal(p.value);
            out.push("    "+literal(p.id.slice(group.length+1))+": "+value+",\n");
        }
        out.push("});\n");
    }
    out.push("\n/** Every SDK choice, grouped by policy family. */\nexport const policy = /* @__PURE__ */ deepFreeze({ "+
        [...groups.keys()].join(", ")+" });\n");
    return out.join("");
}

// Contexts are shared by reference so a repeated context costs one entry.
function dataModule(bundle) {
    const used=new Map();
    const context=index=>{
        if(!used.has(index))used.set(index,used.size);
        return "c"+used.get(index);
    };
    const item=claim=>{
        const parts=["id: "+literal(claim.id),"label: "+literal(claim.conflict?"unknown":claim.label)];
        for(const key of ["subject","field","of"])if(claim[key]!==undefined)parts.push(key+": "+literal(claim[key]));
        if(claim.value!==undefined && !claim.conflict)parts.push("value: "+literal(claim.value));
        if(claim.conflict)parts.push("conflict: true");
        if(Object.keys(claim.context??{}).length)parts.push("context: "+literal(claim.context));
        const seen=bundle.seen[claim.id];
        if(seen)parts.push("seen: ["+seen.map(context).join(", ")+"]");
        return "{ "+parts.join(", ")+" }";
    };
    const rows=[];
    for(const {operation} of bundle.operations) {
        // Derived per-field claims stay in the JSON bundle; the runtime entry
        // carries the authored claim of each family.
        const fields=FAMILIES.map(family=>"        "+family+": ["+operation.claims[family].map(item).join(", ")+"],");
        rows.push("    "+literal(operation.action)+": {\n        operationId: "+literal(operation.operationId)+",\n"+fields.join("\n")+"\n    },");
    }
    const contexts=[...used.keys()].map((index,i)=>"const c"+i+": ClaimContext = "+literal(bundle.contexts[index])+";");
    return HEADER+
        'import type { ClaimContext, OperationBehavior, OperationName } from "../behavior.js";\n'+
        'import { deepFreeze } from "../internal/deep-freeze.js";\n\n'+
        "export const MODEL_SOURCES = /* @__PURE__ */ deepFreeze({ official: "+literal(bundle.sources[0].sha256)+
        ", registry: "+literal(bundle.registry.sha256)+" });\n\n"+
        contexts.join("\n")+"\n\n"+
        "/** One compact view per operation. Each item names its claim and label, not its evidence. */\n"+
        "export const OPERATIONS: Readonly<Record<OperationName, OperationBehavior>> = /* @__PURE__ */ deepFreeze<Record<OperationName, OperationBehavior>>({\n"+
        rows.join("\n")+"\n});\n";
}

export function generate({inputs}) {
    const bundle=JSON.parse(inputs.get(BUNDLE));
    return new Map([
        ["wrapper/generated/behavior-data.ts",dataModule(bundle)],
        ["wrapper/generated/behavior-policy.ts",policyModule(bundle.policies.policies)],
    ]);
}
