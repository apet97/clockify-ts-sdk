import { segment } from "./schema.mjs";
import { retained } from "../model/retained.mjs";
import { inspectValue } from "./value.mjs";
import { inspectWire, responseKey, jsonMedia } from "./transport.mjs";

// A schema path can occur repeatedly in an array or recursive record.
// Preserve any disagreement, then uncertainty, even when a later value fits.
const priority={valid:0,indeterminate:1,violation:2};
function facts(wire,row,view,historicalOnly) {
    const events=new Map();
    const emit=(path,state,reason,member)=>{
        let group=events.get(path);
        if(!group)events.set(path,group={state,reason,count:0});
        if(priority[group.state]<priority[state])Object.assign(group,{state,reason});
        group.count++;
        if(member!==undefined) {
            const members=group.members??=new Map();
            const prev=members.get(member);
            if(!prev || priority[prev.state]<priority[state])members.set(member,{state,reason});
        }
    };
    if(historicalOnly)historical(wire,row,view,emit);
    else inspectWire(wire,row,view,emit);
    return events;
}

export function pairedFacts(official,corrected,observation) {
    const view=retained(observation);
    const matrix=observation.record.pool==="historical";
    const {row}=observation;
    function selected(wire) {
        // Even an undeclared status emitted a violation at the numeric path.
        const status=responseKey(wire,row.status)??String(row.status);
        return {status,response:jsonMedia(wire.responses[status]),request:jsonMedia(wire.requestBody,row.operationId)};
    }
    return {official:facts(official,row,view,matrix),local:facts(corrected,row,view,matrix),view,
        selectors:{official:selected(official),local:selected(corrected)}};
}

// Matrix rows predate the recorder. An isolated numeric code is available,
// but the containing object, encoding and presence of other keys are not.
function historical(wire,row,view,emit) {
    if(row.status==null)return emit("/responses","indeterminate","no-http");
    const status=responseKey(wire,row.status);
    if(!status)return emit("/responses/"+row.status,"violation","status");
    const pointer="/responses/"+status;
    emit(pointer+"/status","valid","status");
    if(typeof row.code==="number") {
        const response=wire.responses[status];
        const key=jsonMedia(response);
        if(!key)return emit(pointer,"indeterminate",Object.keys(response.content??{}).length?"media-type":"no-schema");
        const schema=response.content[key].schema?.properties?.code;
        const at=pointer+"/content/"+segment(key)+"/schema/properties/code";
        if(schema)inspectValue(schema,row.code,{view,side:"response",wire:at},emit);
        else emit(at,"indeterminate","no-schema");
    }
}

// Inventory stops at the first missing member (for example a media
// selector). Compare that entire subtree, retaining the exact offending
// facet. Keep raw events separate so a sibling cannot taint a leaf via
// the ancestor check below.
const summaries=new WeakMap();
export function eventAt(events,at) {
    let paths=summaries.get(events);
    if(!paths) {
        paths=new Map();
        for(const [path,fact] of events) {
            let key=path;
            const evidence={...fact,at:path};
            while(key) {
                const found=paths.get(key);
                if(found && priority[found.state]>=priority[fact.state])break;
                paths.set(key,evidence);
                key=key.slice(0,key.lastIndexOf("/"));
            }
        }
        summaries.set(events,paths);
    }
    return paths.get(at);
}

// Constraints absent on one side (e.g. an added enum) are unconstrained,
// provided there is no withheld ancestor on that side.
function state(path,map) {
    const event=eventAt(map,path);
    if(event)return event.state;
    while(path.includes("/")) {
        path=path.slice(0,path.lastIndexOf("/"));
        const parent=map.get(path);
        if(parent && parent.state!=="valid")return "indeterminate";
    }
    return "unseen";
}

// A changed selector replaces a whole subtree. The common default may
// still have leaf differences, but those are reachable only on a row
// that actually used that default on both sides.
export function selectedPaths(at,pair) {
    const {official:a,local:b}=pair.selectors;
    const response=at.startsWith("/responses/");
    if(response && a.status!==b.status) {
        const left="/responses/"+a.status,right="/responses/"+b.status;
        return at===left || at===right ? [left,right] : undefined;
    }
    const root=response?"/responses/"+a.status+"/content/":"/requestBody/content/";
    if(at.startsWith(root)) {
        const key=response?"response":"request";
        const left=a[key] && root+segment(a[key]),right=b[key] && root+segment(b[key]);
        if(left && right && left!==right)return at===left || at===right?[left,right]:undefined;
        // An unretained body can be indeterminate at the parent alone.
        if(at===left || at===right)return [at,at];
    }
    return eventAt(pair.official,at) || eventAt(pair.local,at)?[at,at]:undefined;
}

export function summarize(at,pair,paths=selectedPaths(at,pair)) {
    if(!paths)return "unseen";
    const left=state(paths[0],pair.official);
    const right=state(paths[1],pair.local);
    // Repair a demonstrated local defect even if the official side cannot
    // be checked. Never propose a relaxation without a usable local side.
    if(right==="violation")return left==="violation"?"both":"local";
    if(right==="indeterminate" || left==="indeterminate")return "indeterminate";
    if(left==="violation")return "official";
    return left==="unseen" && right==="unseen"?"unseen":"consistent";
}
