import {families} from "./schema.mjs";
import {canonical} from "../spec/schema.mjs";
import schema from "../../spec/model/model.schema.json" with {type:"json"};
import bindings from "../../spec/evidence/wire-sources.json" with {type:"json"};
import receipt from "../../spec/evidence/wire-counts.json" with {type:"json"};

const blank=keys=>Object.fromEntries(keys.map(key=>[key,0]));
const labels=()=>blank(schema.$defs.claim.properties.label.enum);

// The judge chooses an additional sample independently. This list is the
// mandatory set, including every POST even when its documented purpose is
// reading a report. Targets retain their operation and wire location.
export function reviewList({index,ops,resources,unknownOnly,localOnly=[]},sources=bindings,expected=receipt.counts.deviation) {
    const deviations=sources.filter(x=>x.dependency).flatMap(x=>x.targets);
    if(new Set(deviations.map(x=>x.pointer)).size!==expected ||
        new Set(deviations.map(canonical)).size!==deviations.length)throw new Error("Inconsistent deviation list");
    const totals={labels:labels(),families:blank(families),byFamily:Object.fromEntries(families.map(f=>[f,labels()]))};
    const judge={families,observedWrites:[],match:[],applied:[],inferred:[],effectNotes:[],reports:[],deviations};
    const matches=new Set([...resources.values()].flatMap(r=>r.match));
    const unknown=[],conflicts=[],unresolved=new Set(ops.keys());
    for(const id of [...index.keys()].sort()) {
        const {op,claim:c}=index.get(id);
        totals.labels[c.label]++;
        totals.families[c.family]++;
        totals.byFamily[c.family][c.label]++;
        if(c.label==="unknown")unknown.push(id);
        else if(op)unresolved.delete(op.operationId);
        if(c.conflict)conflicts.push(id);
        if(c.label==="inferred")judge.inferred.push(id);
        if(c.label==="observed" && op && !["GET","HEAD"].includes(op.official.method))judge.observedWrites.push(id);
        if(c.subject==="applied")judge.applied.push(id);
        // Every match claim, whether the create echoes it, defaults it or takes it from the caller or path.
        if(matches.has(id))judge.match.push(id);
        if(c.family==="effect" && (c.subject==="note" || c.value?.kind==="note"))judge.effectNotes.push(id);
        if(c.evidence.some(e=>e.kind==="report" || e.kind==="page"))judge.reports.push({id,wanted:c.wanted});
    }
    return {totals,unknown,conflicts,unknownOnlyOperations:[...unresolved].sort(),
        unknownOnlyPolicies:unknownOnly,localOnlyPolicies:localOnly,judge};
}
