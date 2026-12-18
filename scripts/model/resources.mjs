import {validate} from "./schema.mjs";

const actions={project:"projects",client:"clients",task:"tasks",tag:"tags",timeEntry:"timeEntries"};
export const resourceNames=Object.freeze(Object.keys(actions));
const rules={
    identity:["effect","generated"],generated:["effect","generated"],match:["effect","echo"],
    filters:["effect","filter"],omission:["clears"],applied:["errors","applied"],rates:["effect"],
};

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
    let unresolved=false;
    for(const [kind,[family,subject]] of Object.entries(rules)) {
        const ids=kind==="filters"?search.filters:file[kind];
        for(const id of ids) {
            const {op,claim}=index.get(id)??{};
            need(op && ops.get(op.operationId)===op && op.action.startsWith(group+".") &&
                claim.family===family && (!subject || claim.subject===subject),id);
            const unknown=claim.label==="unknown";
            if(["match","filters","applied"].includes(kind) && unknown)unresolved=true;
            if(kind==="rates") {
                need(["identity","echo"].includes(claim.subject) && (unknown ||
                    op.action.endsWith("Rate") && claim.value?.rule==="echo" && claim.value.from==="body.amount"),id);
            } else if(kind==="applied") {
                need(op.operationId===operations.create || op.action==="timeEntries.createForUser",id);
            } else if(kind==="omission")need(op.operationId===operations.update,id);
            else {
                need(op.operationId===(kind==="filters"?operations.list:operations.create),id);
                if(!unknown)need(claim.value?.rule===subject,id);
            }
        }
    }
    need(file.identity.every(id=>file.generated.includes(id)),"identity");
    need(file.match.some(id=>{
        const c=index.get(id).claim;
        return (c.value?.to??c.field)===(resource==="timeEntry"?"description":"name");
    }),"match");
    if(unresolved)need(file.limitations.length,"plan limitation");
}
