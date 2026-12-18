import {validate} from "./schema.mjs";

const actions={project:"projects",client:"clients",task:"tasks",tag:"tags",timeEntry:"timeEntries"};
export const resourceNames=Object.freeze(Object.keys(actions));
const rules={
    identity:["effect","generated"],generated:["effect","generated"],match:["effect"],
    filters:["effect","filter"],omission:["clears"],applied:["errors","applied"],rates:["effect"],
};

const matchSubjects=["echo","default","fromContext"];

export function checkResource(file,ops,index) {
    const {resource,operations,search}=validate("resource",file);
    const group=actions[resource];
    const need=(test,item)=>{if(!test)throw new Error("Invalid resource "+resource+" reference "+item);};
    need(resourceNames.includes(resource),resource);
    for(const [key,id] of Object.entries(operations)) {
        const method=key==="list" && group==="timeEntries"?"listForUser":key;
        need(ops.get(id)?.action===group+"."+method,id);
    }
    need(search.operation===operations.list,search.operation);
    for(const [kind,[family,subject]] of Object.entries(rules)) {
        const ids=kind==="filters"?search.filters:file[kind];
        for(const id of ids) {
            const {op,claim}=index.get(id)??{};
            need(op && ops.get(op.operationId)===op && op.action.startsWith(group+".") &&
                claim.family===family && (!subject || claim.subject===subject),id);
            const unknown=claim.label==="unknown";
            if(kind==="rates") {
                if(unknown) {
                    const field=op.action.endsWith("CostRate")?"costRate.amount":"hourlyRate.amount";
                    need(claim.subject==="identity" && (op.operationId===operations.create?
                        claim.field==="rateHolder":op.action.endsWith("Rate") && claim.field===field),id);
                } else {
                    need(["identity","echo"].includes(claim.subject) && op.action.endsWith("Rate") &&
                        claim.value?.rule==="echo" && claim.value.from==="body.amount",id);
                }
            } else if(kind==="applied") {
                need(op.operationId===operations.create || op.action==="timeEntries.createForUser",id);
            } else if(kind==="omission")need(op.operationId===operations.update,id);
            else {
                need(op.operationId===(kind==="filters"?operations.list:operations.create),id);
                // A create can set a match field from its body, a default, or the caller or path.
                if(kind==="match")need(matchSubjects.includes(claim.subject),id);
                if(!unknown)need(claim.value?.rule===(kind==="match"?claim.subject:subject),id);
                else if(kind==="filters" || kind==="match")need(claim.field,id);
            }
        }
    }
    need(file.identity.every(id=>file.generated.includes(id)),"identity");
    need(file.match.some(id=>{
        const c=index.get(id).claim;
        return (c.value?.to??c.field)===(resource==="timeEntry"?"description":"name");
    }),"match");
    need(file.applied.some(id=>index.get(id).op.operationId===operations.create),"applied");
}
