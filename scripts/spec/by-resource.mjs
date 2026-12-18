// W1-D1 §5.5 and the Sprint 1.1 contract: above 1,000 undecided differences the classification is
// split by resource for independent source inspection. The split only regroups the report's own
// dispositions; it never decides anything, so the per-difference rule cannot change.
export const SPLIT_THRESHOLD=1000;
const undecided=new Set(["deviation","provisional-drop"]);

// The first literal path segment after the version and workspace prefix, e.g. "projects".
export function resourceOf(officialPointer) {
    const path=officialPointer.split("/")[2]?.replaceAll("~1","/").replaceAll("~0","~");
    if(!path)throw new Error("No official path in "+officialPointer);
    const segment=path.split("/").find(s=>s && s!=="v1" && s!=="workspaces" && !s.startsWith("{"));
    return segment??"workspace";
}

export function splitByResource(data,threshold=SPLIT_THRESHOLD) {
    if(!(data.undecided>threshold))return null;
    const resourceByOperation=new Map(data.operations.map(op=>[op.operation,resourceOf(op.official)]));
    const resources={};
    let total=0;
    for(const change of data.differences) {
        if(!undecided.has(change.action))continue;
        total++;
        const byResource=new Map();
        for(const use of change.uses) {
            const resource=resourceByOperation.get(use.operation);
            if(!resource)throw new Error("Unmatched operation "+use.operation+" at "+change.pointer);
            if(!byResource.has(resource))byResource.set(resource,[]);
            byResource.get(resource).push({operation:use.operation,wire:use.wire,action:use.action});
        }
        const names=[...byResource.keys()].sort();
        for(const name of names) {
            const group=resources[name]??={counts:{deviation:0,"provisional-drop":0},differences:[]};
            group.counts[change.action]++;
            group.differences.push({pointer:change.pointer,action:change.action,uses:byResource.get(name),
                ...(names.length>1 && {sharedWith:names.filter(n=>n!==name)})});
        }
    }
    if(total!==data.undecided)throw new Error("Undecided count "+data.undecided+" but "+total+" undecided differences");
    const sorted=Object.fromEntries(Object.keys(resources).sort().map(name=>[name,resources[name]]));
    return {threshold,undecided:total,resources:sorted};
}
