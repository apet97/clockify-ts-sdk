import {isDeepStrictEqual as equal} from "node:util";
import {applies} from "./context.mjs";
import {creation,echo,clearance} from "./transitions.mjs";
import {observe,support,recording} from "./outcomes.mjs";

// Keep the nearest read on each side of the write at this path.
// A later operation that touches the same record disqualifies the pair.
export function transitionIndex(corpus,resources) {
    const index=new Map(),creates=new Set(),updates=new Set(),gets=new Set();
    for(const {operations:o} of resources) {
        creates.add(o.create);
        updates.add(o.update);
        gets.add(o.get);
    }
    for(const {record,run} of corpus.runs(["derive","timing"])) {
        const pending=new Map(),previous=new Map();
        for(const [i,row] of run.rows.entries()) {
            let path=row.request?.path;
            if(!path)continue;
            const id=row.operationId;
            const obs={record,run,index:i,row,location:record.cassette+"#rows/"+i};
            if(gets.has(id)) {
                previous.set(path,obs);
                const pair=pending.get(path);
                if(!pair)continue;
                pending.delete(path);
                const operation=pair.write.row.operationId;
                if(!index.has(operation))index.set(operation,[]);
                index.get(operation).push({...pair,after:obs});
            } else if(creates.has(id)) {
                if(row.response?.id)pending.set(path+"/"+row.response.id,{write:obs});
            } else if(updates.has(id)) {
                if(previous.has(path))pending.set(path,{before:previous.get(path),write:obs});
                previous.delete(path);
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
        const value=claim.value;
        let result;
        if(claim.family==="clears" && before)result=clearance(before,write,after,value,resource);
        if(claim.family==="effect" && !before) {
            if(value.rule==="generated" && value.to==="id")result=creation(write,after,resource)||undefined;
            if(value.rule==="echo")result=echo(write,after,value,resource);
        }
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
