import {refusals,applyAbsence} from "./refusals.mjs";
import {isDeepStrictEqual as equal} from "node:util";
import {contrasts} from "./contrast.mjs";
import {recordedOutcomes,observe,support} from "./outcomes.mjs";
import {fieldScans} from "./fields.mjs";
import {fieldClaims,sharedError} from "./field-claims.mjs";

function messages(claim,corpus) {
    const scan=support();
    if(claim.label!=="observed")return scan;
    for(const variant of claim.conflict??[claim]) {
        for(const {rows} of variant.evidence)for(const location of rows) {
            observe(scan,{...corpus.cite(location,"addon-outcome"),location});
        }
    }
    return scan;
}

// Keep the public claim separate from the support used in the audit.
// An unknown child never inherits the observed support for its parent.
export function derive(routes,corpus) {
    const files=new Map(),facts=new Map();
    for(const {operationId} of routes)files.set(operationId,{operationId,claims:[]});
    function add(fact) {
        const {operation,claim}=fact;
        const file=files.get(operation);
        if(!file)throw new Error("Unknown recorded operation "+operation);
        if(facts.has(claim.id))throw new Error("Repeated derivation "+claim.id);
        file.claims.push(claim);
        facts.set(claim.id,fact);
    }
    const ids=new Map(routes.map(route=>[route.action,route.operationId]));
    const op={create:ids.get("timeEntries.create"),other:ids.get("timeEntries.createForUser"),list:ids.get("timeEntries.listForUser")};
    const refused=op.other?refusals(corpus,op):undefined;
    for(const {operation,claims,scan,proof} of recordedOutcomes(corpus,contrasts(corpus))) {
        for(const [i,claim] of claims.entries()) {
            const group=refused?.groups.get(claim.of);
            const applied=applyAbsence(claims[0],claim,group);
            if(applied)add({operation,claim:applied,scan:group.scan,counts:refused.counts});
            else add({operation,claim,scan:i===0?scan:messages(claim,corpus),proof});
        }
    }
    for(const item of fieldScans(corpus))for(const fact of fieldClaims(item,corpus))add(fact);
    for(const {claims} of files.values())claims.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    const error=sharedError(corpus);
    facts.set(error.claim.id,error);
    return {files,facts,shared:error.claim,refusals:refused?.counts};
}

export function compareDerived(actual,expected) {
    for(const [id,file] of expected) {
        const current=actual.get(id);
        if(!current)throw new Error("Missing derived file "+id);
        const index=new Map(current.claims.map(c=>[c.id,c]));
        for(const claim of file.claims) {
            if(!index.has(claim.id))throw new Error(id+" missing "+claim.subject+" "+(claim.field??claim.id));
            if(!equal(claim,index.get(claim.id)))throw new Error(claim.id+" disagrees with recordings");
        }
        if(!equal(file,current))throw new Error("Unexpected derived content for "+id);
    }
    if(actual.size!==expected.size)throw new Error("Unexpected derived file");
}
