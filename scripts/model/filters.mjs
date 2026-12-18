import {isDeepStrictEqual as equal} from "node:util";
import {dereference,quotation} from "./sources.mjs";
import {absence,masked,retained} from "./retained.mjs";
import {contextOf} from "./context.mjs";

export function documentedFilters(op,docs) {
    const result=[],base=op.official.pointer;
    const params=dereference(docs.get("rest"),base+"/parameters");
    const hasName=params.some(p=>p.name==="name" && p.in==="query");
    for(const [i,p] of params.entries()) {
        if(p.in!=="query" || !p.description)continue;
        const pointer=base+"/parameters/"+i+"/description";
        function add(option,field,match,statement,query) {
            const source={kind:"document",source:"rest",pointer,quote:p.description};
            quotation(docs,source);
            result.push({id:op.operationId+".filter."+option+"."+match,family:"effect",subject:"filter",statement,
                label:"documented",context:query?{request:{query}}:{},value:{rule:"filter",option,field,match},evidence:[source]});
        }
        if(p.name==="strict-name-search" && hasName &&
            /set to true, .*name exactly matches/.test(p.description) &&
            /set to false, .*name contain the string/.test(p.description)) {
            add("name","name","equal","Strict search requests exact name matching.",{[p.name]:"true"});
            add("name","name","contains","Non-strict search includes longer matching names.",{[p.name]:"false"});
        }
        if(p.name==="archived" && /archived/.test(p.description)) {
            add(p.name,"archived","flag","The list exposes an archive filter.");
        }
        if(p.name==="is-active" && /whether task is active/.test(p.description)) {
            add(p.name,"status","flag","The list exposes a task activity filter.");
        }
    }
    return result;
}
export function checkFilter(op,claim,docs) {
    if(!documentedFilters(op,docs).some(c=>equal(c,claim)))throw new Error("Unsupported documented filter "+claim.id);
}

// An exact result or a prefix alone cannot establish containment.
// Compare two consecutive, complete lists. Demand a positive, a negative,
// and a longer name that distinguishes the two alternatives.
export function filterControl(a,b,op,rule) {
    const {option,field,match}=rule;
    if(!["contains","equal"].includes(match) || a.record!==b.record || a.run!==b.run ||
        !["derive","timing"].includes(a.record.pool) || b.index!==a.index+1 ||
        a.row.settings!==b.row.settings || !equal(contextOf(a),contextOf(b)))return false;
    for(const obs of [a,b]) {
        const {row}=obs,view=retained(obs);
        if(row.method!=="GET" || row.operationId!==op.operationId || row.status!==200 ||
            row.lastPage!==true || !Array.isArray(row.response) || !view.current || !row.request?.query ||
            view.mode.rewritten || view.mode.uncited || view.responseBody!=="retained")return false;
    }
    const {[option]:text,...rest}=b.row.request.query;
    if(typeof text!=="string" || !text || masked(text) || a.row.request.path!==b.row.request.path ||
        !absence(retained(a),"query",[option],a.row.request.query) ||
        !equal(rest,a.row.request.query) || Number(rest.page??1)!==1)return false;
    const unfiltered=a.row.response,filtered=b.row.response;
    if(!unfiltered.every(x=>x?.id && typeof x[field]==="string" && !masked(x[field])) ||
        !filtered.every(x=>x?.id && typeof x[field]==="string" && !masked(x[field])))return false;
    if(!unfiltered.some(x=>x[field]!==text && x[field].includes(text) &&
        (match==="equal" || !x[field].startsWith(text) && !x[field].endsWith(text))))return false;
    const wanted=unfiltered.filter(x=>match==="contains"?x[field].includes(text):x[field]===text);
    const signature=list=>list.map(x=>JSON.stringify([x.id,x[field]])).sort();
    return wanted.length>0 && wanted.length<unfiltered.length && equal(signature(wanted),signature(filtered));
}
