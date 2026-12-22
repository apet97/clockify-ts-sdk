import { isDeepStrictEqual } from "node:util";

// Order is contractual. One undecided use keeps a shared pointer undecided.
export const actions=["deviation","provisional-drop","local-repair","regularity","documented-correction","observed-relaxation"];
const subset=(a,b)=>a.every(x=>b.some(y=>isDeepStrictEqual(x,y)));
// The normalized schema descends through one-key facets and two-key
// properties edges. The second segment of that edge is always a name.
function facet(wire) {
    const parts=wire.split("/");
    let i=parts.indexOf("schema");
    if(i<0)return undefined;
    while(++i<parts.length) {
        if(i===parts.length-1)return parts[i];
        if(parts[i]==="properties" && ++i===parts.length-1)return "properties";
    }
}
const removedField=({wire,to})=>to.absent && facet(wire)==="properties";
// A composition of one branch is as wide as that branch. Here only more
// values of its enum count as a wider form.
const addsValues=(a,b)=>a?.length===1 && b?.length===1 && Array.isArray(a[0].enum) && Array.isArray(b[0].enum) &&
    isDeepStrictEqual({...a[0],enum:[]},{...b[0],enum:[]}) && subset(a[0].enum,b[0].enum);

// True includes constraints for which containment has not been established.
// A changed pattern or representation cannot justify dropping earlier values.
export function possiblyNarrower({wire,from,to}) {
    const key=facet(wire);
    const a=from.value,b=to.value;
    // The inventory stops at the first added member. The new obligation
    // can be a flag, a header, or part of a whole response header map.
    const header=/^\/responses\/[^/]+\/headers(?:\/([^/]+)(\/required)?)?$/.exec(wire);
    if(header) {
        if(header[2])return b===true;
        if(to.sha256)return true;
        return header[1]?b?.required===true:Object.values(b??{}).some(h=>h.required);
    }
    if(!key)return /^(?:\/requestBody|\/parameters\/[^/]+)\/required$/.test(wire) && b===true;
    // Removing a declared key leaves the object open by default. The
    // separate additionalProperties constraint decides closedness.
    if(key==="properties" || to.absent && key!=="nullable")return false;
    if(key==="required" || key==="enum") {
        if(!Array.isArray(b))return !to.absent;
        return !Array.isArray(a) || (key==="enum"?!subset(a,b):!subset(b,a));
    }
    if(["minimum","minLength","minItems","minProperties"].includes(key))return !!from.absent||b>a;
    if(["maximum","maxLength","maxItems","maxProperties"].includes(key))return !!from.absent||b<a;
    if(key==="type")return !!from.absent || (a==="number" && b==="integer");
    if(key==="nullable")return a===true && b!==true;
    if(key==="additionalProperties")return b!==true && a!==false;
    if(["uniqueItems","exclusiveMaximum","exclusiveMinimum"].includes(key))return b===true;
    if(key==="format")return !(a==="int32" && b==="int64");
    if(["allOf","oneOf","anyOf"].includes(key) && addsValues(a,b))return false;
    return ["items","pattern","multipleOf","allOf","oneOf","anyOf","not"].includes(key);
}

export function decide(use,{document,dependency}={}) {
    const c=use.counts;
    if(c.both || c.local)return "local-repair";
    if(possiblyNarrower(use)) {
        if(c.consistent && !c.official)return "regularity";
    } else if(!removedField(use)) {
        if(c.official)return "observed-relaxation";
        if(document)return "documented-correction";
    }
    return dependency?"deviation":"provisional-drop";
}

export function decideAll(report,evidence=()=>({})) {
    const counts=Object.fromEntries(actions.map(action=>[action,0]));
    for(const change of report.differences) {
        for(const use of change.uses) {
            const support=evidence(change.pointer,use);
            use.action=decide(use,support);
            // Incompatible replacements can show the official form is
            // too narrow, never that an earlier alternative is impossible.
            if(["observed-relaxation","documented-correction"].includes(use.action))use.scope="widen-only";
            if(use.action==="deviation")use.dependency=support.dependency;
            if(use.action==="documented-correction")use.document=support.document;
        }
        change.action=actions.find(action=>change.uses.some(use=>use.action===action));
        if(!change.action)throw new Error("No disposition at "+change.pointer);
        counts[change.action]++;
    }
    report.counts=counts;
    report.undecided=counts.deviation+counts["provisional-drop"];
    return report;
}
