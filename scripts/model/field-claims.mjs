import { contextOf } from "./context.mjs";
import { observations } from "./contrast.mjs";
import { observe,support,outcomeId,recording } from "./outcomes.mjs";

// A null is positive evidence. Neither universal is observable from one
// example. Require a nonempty applicable scan, including at least one
// retained positive member under the current projection. sibling is the scan
// of the same field of the same documented record that found a null.
export function fieldClaims(item,corpus,sibling) {
    const {operation,field,parents,present,absent,incomplete,retained,nulls,projectedNulls}=item;
    const counts={parents,present,absent,incomplete,retained,nulls,projectedNulls};
    const scan={kind:"scan",operation,field};
    function base(subject) {
        return {id:operation+"."+subject+"."+field.replaceAll("[]",":item"),
            family:"nullability",subject,field,context:{},evidence:[scan]};
    }
    function infer(claim,value,statement) {
        const witness=corpus.cite(item.comparable.first,"presence");
        const parent=outcomeId(operation,contextOf(witness));
        return {...claim,label:"inferred",statement,value,rule:"no-counter-example",derivedFrom:[parent]};
    }
    const qualified=item.comparable.rows>0;
    const presence=qualified && !absent && !incomplete?
        infer(base("presence"),{field,presence:"always"},field+" was present on each checked parent."):
        {...base("presence"),label:"unknown",statement:"The conditions for returning "+field+" are unresolved.",
            wanted:"Compare parents with and without this key under one controlled change."};
    let nullable;
    if(nulls) {
        nullable={...base("nullable"),label:"observed",statement:field+" can be null.",
            value:{field,nullable:"yes"},evidence:[recording(item.nullable.first),scan]};
    } else if(sibling) {
        nullable={...base("nullable"),label:"unknown",statement:"Whether "+field+" can be null is unresolved: "+sibling.operation+
            " returned null in "+sibling.field+", the same field of the same documented record.",
            wanted:"Repeat the state in which "+sibling.operation+" returned null, and inspect this reply."};
    } else if(qualified && !projectedNulls && !item.mayHideNull) {
        nullable=infer(base("nullable"),{field,nullable:"no"},field+" was non-null wherever a value was retained.");
    } else {
        nullable={...base("nullable"),label:"unknown",statement:"Whether "+field+" can be null is unresolved.",
            wanted:"Capture this key with the input cleared and inspect its original JSON kind."};
    }
    return [
        {operation,claim:presence,counts,scan:item.presence},
        {operation,claim:nullable,counts,scan:nulls?item.nullable:item.seen},
    ];
}

// An isolated matrix code, a developer outcome and a timeout cannot
// establish the structure of a production REST response body.
export function sharedError(corpus) {
    const scan=support();
    for(const obs of observations(corpus,["derive","interrupted","timing"])) {
        const {row}=obs;
        if(!(row.status>=400) || !row.response || Array.isArray(row.response) ||
            !Number.isInteger(row.response.code))continue;
        observe(scan,obs);
    }
    const common={id:"rest.error.numeric-code",family:"errors",subject:"code",context:{environment:"production"}};
    const claim=scan.first?
        {...common,statement:"A REST refusal can return a JSON object with a numeric code.",
            label:"observed",value:{bodyCode:"number"},evidence:[recording(scan.first)]}:
        {...common,statement:"The type of the error code is unresolved.",label:"unknown",evidence:[],
            wanted:"Capture the JSON kind of code on a refused REST call."};
    return {claim,scan};
}
