import {isDeepStrictEqual as equal} from "node:util";
import {applies} from "./context.mjs";
import {decision} from "./transitions.mjs";
import {observe,support,recording} from "./outcomes.mjs";

// Keep the nearest successful read on each side of the write in its scope.
// A later operation that touches the same record disqualifies the pair.
export function transitionIndex(corpus,resources) {
    return transitionRuns(corpus.runs(["derive","timing"]),resources);
}

export function transitionRuns(runs,resources) {
    const index=new Map(),creates=new Set(),updates=new Set(),gets=new Set();
    for(const {operations:o} of resources) {
        creates.add(o.create);
        updates.add(o.update);
        gets.add(o.get);
    }
    for(const {record,run} of runs) {
        const pending=new Map(),previous=new Map();
        for(const [i,row] of run.rows.entries()) {
            const path=row.request?.path;
            const id=row.operationId;
            if(!gets.has(id) && !creates.has(id) && !updates.has(id))continue;
            const key=target=>JSON.stringify([target,row.role,row.settings,row.plan,row.tokenType,row.region]);
            const slot=path && key(path);
            const obs={record,run,index:i,row,location:record.cassette+"#rows/"+i};
            if(gets.has(id)) {
                // A miss during propagation cannot settle a pending write
                // or replace the last successful pre-update observation.
                if(!slot || row.status<200 || row.status>=300)continue;
                previous.set(slot,obs);
                const pair=pending.get(slot);
                if(!pair)continue;
                pending.delete(slot);
                pair.after=obs;
            } else {
                // Index the write now, including writes never followed by
                // a qualifying read. Count those as incomplete.
                const pair={write:obs};
                if(!index.has(id))index.set(id,[]);
                index.get(id).push(pair);
                if(!slot)continue;
                if(creates.has(id)) {
                    if(row.response?.id)pending.set(key(path+"/"+row.response.id),pair);
                } else {
                    pair.before=previous.get(slot);
                    previous.delete(slot);
                    pending.set(slot,pair);
                }
            }
        }
    }
    return index;
}

export function checkTransition(claim,operation,resource,index) {
    const scan=support(),counts={checked:0,incomplete:0,contradictions:0};
    let cited=false;
    for(const {before,write,after} of index.get(operation)??[]) {
        if(!applies(claim.context,write))continue;
        const result=decision(claim,{before,write,after},resource);
        if(result===undefined) {
            counts.incomplete++;
            continue;
        }
        counts.checked++;
        if(result===false) {
            counts.contradictions++;
            continue;
        }
        const sequence=before?[before,write,after]:[write,after];
        if(equal(claim.evidence,[recording(...sequence.map(obs=>obs.location))]))cited=true;
        observe(scan,write);
    }
    if(counts.contradictions)throw new Error(claim.id+" has a citable counterexample");
    if(!cited || claim.label!=="observed")throw new Error(claim.id+" missing matching read-back witness");
    return {claim,operation,scan,counts};
}
