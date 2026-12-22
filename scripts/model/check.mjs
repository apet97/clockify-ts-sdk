import {isDeepStrictEqual as equal} from "node:util";
import {join} from "node:path";
import {documents} from "./sources.mjs";
import {recordings} from "./recordings.mjs";
import {checkOperation,replyRecords,routes} from "./operations.mjs";
import {modelRoot,readSet,readDocument} from "./files.mjs";
import {derive,compareDerived} from "./derive.mjs";
import {graph} from "./graph.mjs";
import {observations} from "./contrast.mjs";
import {settings} from "./context.mjs";
import {checkResource,resourceNames} from "./resources.mjs";
import {checkPolicies} from "./policies.mjs";
import {checkDebts} from "./debts.mjs";
import {checkRates} from "./rates.mjs";
import {readRefinements,refinementFindings} from "../spec/refinements.mjs";
import {checkRoleMatrix} from "./role-matrix.mjs";

export function readModel() {
    const docs=documents(),catalog=routes(docs),ids=catalog.map(route=>route.operationId);
    return {docs,catalog,ops:readSet("operation",ids),derived:readSet("derived",ids),
        resources:readSet("resource",resourceNames),
        policies:readDocument(join(modelRoot,"policies.json"),"policies"),
        shared:readDocument(join(modelRoot,"shared.json"),"shared")};
}

export function claimEntries({catalog,ops,derived,shared}) {
    const entries=shared.claims.map(claim=>({claim}));
    for(const route of catalog) {
        const op=ops.get(route.operationId);
        for(const claim of Object.values(op.claims).flat())entries.push({op,claim});
        for(const claim of derived.get(op.operationId).claims)entries.push({op,claim});
    }
    return entries;
}

export function structure(model,names,options) {
    const {docs,catalog,ops,resources,policies,shared}=model;
    for(const route of catalog)checkOperation(ops.get(route.operationId),route,docs);
    const index=graph(claimEntries(model),names);
    for(const resource of resources.values())checkResource(resource,ops,index);
    checkDebts(index);
    checkRates(shared.claims,docs);
    return {index,...checkPolicies(policies,index,options)};
}

// Recompute from the authored operation inventory and registered inputs.
// Comparing before graph resolution names a lost nested field even when
// the deletion also breaks a later inference.
export function check(model=readModel(),options) {
    const corpus=recordings(),names=new Set();
    for(const obs of observations(corpus))for(const key of Object.keys(settings(obs)))names.add(key);
    const {files,shared,facts,refusals}=derive([...model.ops.values()],corpus,replyRecords(model.docs));
    compareDerived(model.derived,files);
    if(!equal(model.shared.claims.find(c=>c.id===shared.id),shared))throw new Error("Shared error shape disagrees with recordings");
    const resolved=structure(model,names,options);
    return {...model,corpus,names,facts,refusals,...resolved};
}

export function run() {
    const {ops,resources,derived,index,policies,unknownOnly,moved,changed,handKept,unread}=check();
    console.log(ops.size,"operations,",derived.size,"derived files,",resources.size,"resources,",index.size,"claims");
    console.log(policies.policies.length,"policies,",unknownOnly.length,"linked only to unresolved claims,",
        moved.length,"with callers moved since the inventory,",changed.length,"changed with every caller reading the model");
    const total=policies.policies.length;
    console.log((total-handKept.length)+" of "+total+" policies generated from the model, every caller reading the generated module;",
        handKept.length,"hand-kept"+(handKept.length?" (structural, justified in spec/model/hand-kept.json): "+handKept.join(", "):""));
    if(changed.length)console.log("Changed since the inventory:",changed.join(", "));
    if(unread)console.log("Not checked:",unread,"cited lines of addon-ts-sdk, because that checkout is not beside this one");
    // The SDK's types follow the corrections unless a refinement says why not.
    const overriding=refinementFindings();
    if(overriding.length)throw new Error("spec/model/sdk-refinements.json: "+overriding.length+" correction override(s) without a reason and evidence. "+
        overriding.slice(0,10).join("; ")+(overriding.length>10?"; …":""));
    const kept=readRefinements().refinements.filter(r=>r.overrides);
    console.log("SDK refinements follow every correction on the wire;",kept.length,"kept override(s) with reason and evidence"+
        (kept.length?": "+kept.map(r=>r.overrides.join("+")+" at "+r.path).join(", "):""));
    // Every role x setting cell cites a measured row or says unknown; generated files are current.
    const roles=checkRoleMatrix();
    if(roles.findings.length)throw new Error("spec/model/roles.json: "+roles.findings.slice(0,10).join("; "));
    const c=roles.counts;
    console.log("Role matrix:",c.cited,"of",c.cells,"operation x role cells cited,",c.unknown,"unknown,",c.stateRows,"measured rows");
}
