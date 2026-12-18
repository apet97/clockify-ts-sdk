import { pairs } from "./decompose.mjs";
import { eventAt,selectedPaths,pairedFacts,summarize } from "./facts.mjs";
import { recordings } from "../model/recordings.mjs";

const add=(map,key)=>map[key]=(map[key]??0)+1;
const outcomes=()=>({official:0,local:0,both:0,indeterminate:0,consistent:0});
function parts(events,result,location) {
    for(const [path,{state,reason}] of events) {
        if(state==="valid")result.valid++;
        else if(state==="indeterminate")add(result.unavailable,reason);
        else {
            add(result.violations,path);
            result.first[path]??=location;
        }
    }
}
const summary=()=>({valid:0,unavailable:{},violations:{},first:{}});
export function comparisonIndex(report,contracts) {
    const ops=new Map();
    for(const item of report.operations) {
        const op=item.operation;
        if(!contracts.has(op) || ops.has(op))throw new Error("Unmatched recording catalog entry "+op);
        item.coverage={rows:0,http:0,accepted:0,historical:0,official:summary(),local:summary()};
        ops.set(op,{item,uses:[],pair:contracts.get(op)});
    }
    for(const {uses} of report.differences)for(const use of uses) {
        use.unseen=0;
        use.counts=outcomes();
        use.witnesses={};
        ops.get(use.operation).uses.push(use);
    }
    return ops;
}

function classifyUse(use,pair,location) {
    const paths=selectedPaths(use.wire,pair);
    const state=paths?summarize(use.wire,pair,paths):"unseen";
    if(state==="unseen"){use.unseen++;return;}
    use.counts[state]++;
    if(state==="consistent")use.witnesses.consistent??=[{row:location}];
    if(!["both","official","local"].includes(state))return;
    const samples=use.witnesses[state]??=[];
    if(samples.length===3)return;
    const sample={row:location,selectors:pair.selectors};
    for(const [i,side] of ["official","local"].entries()) {
        const fact=eventAt(pair[side],paths[i]);
        if(fact?.state!=="violation")continue;
        const keys=[...fact.members??[]].filter(([,item])=>item.state==="violation").map(([key])=>key).sort();
        sample[side]={at:fact.at,reason:fact.reason,...(keys.length?{keys}:{})};
    }
    samples.push(sample);
}

export function measure(report,contracts=pairs(),corpus=recordings()) {
    const index=comparisonIndex(report,contracts);
    for (const {record,run} of corpus.runs(["derive","interrupted","timing","historical"])) {
        const historical=record.pool==="historical";
        for (const [i,row] of run.rows.entries()) {
            const op=index.get(row.operationId);
            if(!op)throw new Error("Recorded operation absent from wire comparison "+row.operationId);
            const {coverage}=op.item;
            coverage.rows++;
            if(historical)coverage.historical++;
            if(row.status!==null)coverage.http++;
            if(!historical && row.status>=200 && row.status<300)coverage.accepted++;
            const pair=pairedFacts(op.pair.official,op.pair.local,{record,run,index:i,row});
            const location=record.cassette+"#rows/"+i;
            for(const side of ["official","local"])parts(pair[side],coverage[side],location);
            for(const use of op.uses)classifyUse(use,pair,location);
        }
    }
    for(const {item,uses} of index.values())for(const use of uses) {
        if(!item.coverage.rows)use.noRows=true;
    }
    return report;
}
