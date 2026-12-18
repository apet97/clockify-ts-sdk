import { isDeepStrictEqual } from "node:util";

// Order is contractual. One undecided use keeps a shared pointer undecided.
export const actions=["deviation","provisional-drop","local-repair","regularity","documented-correction","observed-relaxation"];
const subset=(a,b)=>a.every(x=>b.some(y=>isDeepStrictEqual(x,y)));
const removedField=({wire,to})=>to.absent && /\/properties(?:\/[^/]+)?$/.test(wire);

// True includes constraints for which containment has not been established.
// A changed pattern or representation cannot justify dropping earlier values.
export function tighter({wire,from,to}) {
    const key=wire.split("/").at(-1);
    const a=from.value,b=to.value;
    if(!wire.includes("/schema/"))return /^(?:\/requestBody|\/parameters\/[^/]+)\/required$/.test(wire) && b===true;
    // Removing a declared key leaves the object open by default. The
    // separate additionalProperties constraint decides closedness.
    if(/\/properties\/[^/]+$/.test(wire) || to.absent && key!=="nullable")return false;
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
    return ["pattern","multipleOf","allOf","oneOf","anyOf","not"].includes(key);
}

export function decide(use,{document,dependency}={}) {
    const c=use.counts;
    if(c.both || c.local)return "local-repair";
    if(tighter(use)) {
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
