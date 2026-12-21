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

// The runtime view of a claim carries exactly these fields, the Claim interface of wrapper/behavior.ts.
// The bundle's other claim fields are evidence and stay in spec/model/behavior-model.json; a claim
// field in neither list fails the generate step, so new evidence cannot leak into the entry unseen.
export const RUNTIME_CLAIM_FIELDS=Object.freeze(["id","label","subject","field","of","value","conflict","context","seen"]);
export const EVIDENCE_CLAIM_FIELDS=Object.freeze(["family","statement","evidence","derivedFrom","rule","wanted"]);
// The fields of a claim context and of a seen context, the ClaimContext interface.
export const RUNTIME_CONTEXT_FIELDS=Object.freeze(["role","plan","tokenType","environment","region","callerTimeZone","settings","state","request"]);
const LABELS=["observed","documented","owner-stated","inferred","unknown"];

/**
 * Whether the runtime view keeps a claim. It keeps every claim that holds without a role or for the
 * owner's API key (the SDK's own context), and of the other roles their verdicts and what an
 * omitted field does: each role's repeat-safety, whether the role's call was answered
 * (`<operationId>.answered.<role>`) and its observed clears rows (the developer workspace has no
 * owner key, so some clears are measured only as admin). The other per-role rows (probe outcomes,
 * messages, nullability, lag, page sizes and echoes measured for admin, team manager, project
 * manager and member keys) stay in the JSON bundle.
 */
export function runtimeClaim(family,claim) {
    const role=claim.context?.role;
    if(role===undefined || role==="owner" || family==="repeatSafe")return true;
    if(family==="clears" && claim.label==="observed")return true;
    return family==="errors" && claim.subject==="outcome" && claim.id.endsWith(".answered."+role);
}

function checkFields(where,object,allowed,evidence) {
    for(const key of Object.keys(object??{})) {
        if(allowed.includes(key) || evidence?.includes(key))continue;
        throw new Error(where+" has field "+key+", outside the runtime allowlist: "+(evidence
            ?"add it to RUNTIME_CLAIM_FIELDS (and the Claim type) or to EVIDENCE_CLAIM_FIELDS"
            :"add it to RUNTIME_CONTEXT_FIELDS (and the ClaimContext type)")+" in scripts/generate/stages/runtime.mjs");
    }
}

/** The runtime view of one bundle claim: its allowlisted fields, in the order the entry has always listed them. */
export function runtimeItem(bundle,claim) {
    checkFields("Claim "+claim.id,claim,RUNTIME_CLAIM_FIELDS,EVIDENCE_CLAIM_FIELDS);
    checkFields("The context of claim "+claim.id,claim.context,RUNTIME_CONTEXT_FIELDS);
    const item={id:claim.id,label:claim.conflict?"unknown":claim.label};
    for(const key of ["subject","field","of"])if(claim[key]!==undefined)item[key]=claim[key];
    if(claim.value!==undefined && !claim.conflict)item.value=claim.value;
    if(claim.conflict)item.conflict=true;
    if(Object.keys(claim.context??{}).length)item.context=claim.context;
    const seen=bundle.seen[claim.id];
    if(seen)item.seen=seen.map(index=>{
        checkFields("Seen context "+index,bundle.contexts[index],RUNTIME_CONTEXT_FIELDS);
        return bundle.contexts[index];
    });
    for(const key of Object.keys(item))if(!RUNTIME_CLAIM_FIELDS.includes(key))throw new Error("Runtime item "+claim.id+" has field "+key);
    return item;
}

/** The runtime view of every operation: each family's kept claims, in bundle order. `keep` defaults to runtimeClaim. */
export function runtimeView(bundle,keep=runtimeClaim) {
    const view={};
    for(const {operation} of bundle.operations) {
        const entry={operationId:operation.operationId};
        for(const family of FAMILIES)entry[family]=operation.claims[family].filter(claim=>keep(family,claim)).map(claim=>runtimeItem(bundle,claim));
        view[operation.action]=entry;
    }
    return view;
}

// The view is written as shared tables and one row of indexes per claim, decoded once when the module
// loads: strings (S), values (V), contexts (C) and seen lists (N). An id or `of` stored with a leading
// dot is relative to the operationId.
function dataModule(bundle) {
    const view=runtimeView(bundle);
    const tables={S:new Map(),V:new Map(),C:new Map(),N:new Map()};
    const intern=(table,value)=>{
        const key=literal(value);
        if(!tables[table].has(key))tables[table].set(key,tables[table].size);
        return tables[table].get(key);
    };
    const ref=(operationId,id)=>{
        if(id.startsWith("."))throw new Error("Claim id "+id+" starts with a dot");
        return intern("S",id.startsWith(operationId+".")?id.slice(operationId.length):id);
    };
    const rows=[];
    for(const [action,entry] of Object.entries(view)) {
        const families=FAMILIES.map(family=>"["+entry[family].map(item=>{
            const row=[ref(entry.operationId,item.id),LABELS.indexOf(item.label),
                item.value===undefined?-1:intern("V",item.value),
                item.context===undefined?-1:intern("C",item.context),
                item.seen===undefined?-1:intern("N",item.seen.map(context=>intern("C",context))),
                item.subject===undefined?-1:intern("S",item.subject),
                item.field===undefined?-1:intern("S",item.field),
                item.of===undefined?-1:ref(entry.operationId,item.of),
                item.conflict?1:0];
            if(row[1]<0)throw new Error("Claim "+item.id+" has label "+item.label);
            while(row.length>2 && (row.at(-1)===-1 || (row.length===9 && row.at(-1)===0)))row.pop();
            return literal(row);
        }).join(",")+"]");
        rows.push("    "+literal(action)+": ["+literal(entry.operationId)+", "+families.join(", ")+"],");
    }
    const table=name=>"["+[...tables[name].keys()].join(",")+"]";
    return HEADER+
        'import type { Claim, ClaimContext, EvidenceLabel, OperationBehavior, OperationName } from "../behavior.js";\n'+
        'import { deepFreeze } from "../internal/deep-freeze.js";\n\n'+
        "export const MODEL_SOURCES = /* @__PURE__ */ deepFreeze({ official: "+literal(bundle.sources[0].sha256)+
        ", registry: "+literal(bundle.registry.sha256)+" });\n\n"+
        "type Row = readonly number[];\n"+
        "const L: readonly EvidenceLabel[] = "+literal(LABELS)+";\n"+
        "const S: readonly string[] = "+table("S")+";\n"+
        "const V: readonly unknown[] = "+table("V")+";\n"+
        "const C: readonly ClaimContext[] = "+table("C")+";\n"+
        "const N: readonly (readonly number[])[] = "+table("N")+";\n"+
        "const R: Record<OperationName, readonly [string, Row[], Row[], Row[], Row[], Row[], Row[], Row[]]> = {\n"+rows.join("\n")+"\n};\n\n"+
        "const name = (operationId: string, i: number): string => {\n    const part = S[i]!;\n    return part.startsWith(\".\") ? operationId + part : part;\n};\n"+
        "function claim(operationId: string, [id, label, value = -1, context = -1, seen = -1, subject = -1, field = -1, of = -1, conflict = 0]: Row): Claim {\n"+
        "    const item: { -readonly [K in keyof Claim]: Claim[K] } = { id: name(operationId, id!), label: L[label!]! };\n"+
        "    if (subject >= 0) item.subject = S[subject]!;\n"+
        "    if (field >= 0) item.field = S[field]!;\n"+
        "    if (of >= 0) item.of = name(operationId, of);\n"+
        "    if (value >= 0) item.value = V[value];\n"+
        "    if (conflict) item.conflict = true;\n"+
        "    if (context >= 0) item.context = C[context]!;\n"+
        "    if (seen >= 0) item.seen = N[seen]!.map((i) => C[i]!);\n"+
        "    return item;\n"+
        "}\n"+
        "function decode(): Record<OperationName, OperationBehavior> {\n"+
        "    const out = {} as Record<OperationName, OperationBehavior>;\n"+
        "    for (const [action, [operationId, ...rows]] of Object.entries(R) as [OperationName, (typeof R)[OperationName]][]) {\n"+
        "        const [effect, clears, lag, pageSize, errors, nullability, repeatSafe] = rows.map((list) => list.map((row) => claim(operationId, row)));\n"+
        "        out[action] = { operationId, effect: effect!, clears: clears!, lag: lag!, pageSize: pageSize!, errors: errors!, nullability: nullability!, repeatSafe: repeatSafe! };\n"+
        "    }\n"+
        "    return out;\n"+
        "}\n\n"+
        "/** One compact view per operation. Each item names its claim and label, not its evidence. */\n"+
        "export const OPERATIONS: Readonly<Record<OperationName, OperationBehavior>> = /* @__PURE__ */ deepFreeze<Record<OperationName, OperationBehavior>>(/* @__PURE__ */ decode());\n";
}

export function generate({inputs}) {
    const bundle=JSON.parse(inputs.get(BUNDLE));
    return new Map([
        ["wrapper/generated/behavior-data.ts",dataModule(bundle)],
        ["wrapper/generated/behavior-policy.ts",policyModule(bundle.policies.policies)],
    ]);
}
