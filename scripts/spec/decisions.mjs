import { isDeepStrictEqual } from "node:util";

// Order is contractual. One undecided use keeps a shared pointer undecided.
export const actions=["deviation","provisional-drop","local-repair","regularity","documented-correction","observed-relaxation"];
const subset=(a,b)=>a.every(x=>b.some(y=>isDeepStrictEqual(x,y)));

export function tighter({wire,from,to}) {
    const key=wire.split("/").at(-1);
    const a=from.value,b=to.value;
    if(/\/properties\/[^/]+$/.test(wire))return !!to.absent;
    if(key==="properties")return !!to.absent;
    if(key==="default")return false; // annotations never restrict admissible values
    if(key==="required")return Array.isArray(b)?!Array.isArray(a)||!subset(b,a):b===true;
    if(key==="enum")return Array.isArray(a) && Array.isArray(b)?!subset(a,b):!!from.absent;
    if(["minimum","minLength","minItems","minProperties"].includes(key))return from.absent||b>a;
    if(["maximum","maxLength","maxItems","maxProperties"].includes(key))return from.absent||b<a;
    if(key==="type")return from.absent || (a==="number" && b==="integer");
    if(key==="nullable")return a===true && b!==true;
    if(key==="additionalProperties")return b===false;
    if(["pattern","format","uniqueItems","multipleOf","exclusiveMaximum","exclusiveMinimum"].includes(key))return !!from.absent;
    return false;
}

export function decide(use,{document,dependency}={}) {
    const c=use.counts;
    if(c.both || c.local)return "local-repair";
    if(tighter(use))return "regularity";
    if(c.official)return "observed-relaxation";
    if(document)return "documented-correction";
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
