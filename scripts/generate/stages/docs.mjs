// Layer 4: the behaviour reference. Prose is authored in the template; every
// number that is an SDK choice comes from the model's policies, and a
// {{claim:<id>}} is the sentence of that observed claim.
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {BUNDLE} from "../paths.mjs";

const TEMPLATE="spec/model/templates/api-behavior.md.tmpl";
const WORDS=["zero","one","two","three","four","five","six","seven","eight","nine","ten"];
const number=n=>n.toLocaleString("en-US");
const word=n=>WORDS[n]??number(n);

function duration(ms,unit) {
    if(unit!=="milliseconds")throw new Error("not a duration");
    return ms>=1000 && ms%1000===0?number(ms/1000)+" s":number(ms)+" ms";
}
function list(values,unit) {
    const seconds=values.every(v=>v>=1000 && v%1000===0);
    const shown=values.map(v=>number(seconds?v/1000:v));
    const text=shown.length>1?shown.slice(0,-1).join(", ")+" and "+shown.at(-1):shown[0];
    if(unit!=="milliseconds")throw new Error("not a duration");
    return text+(seconds?" s":" ms");
}

export function render(template,policies,claims) {
    const byId=new Map(policies.map(p=>[p.id,p]));
    const get=id=>{
        const p=byId.get(id);
        if(!p)throw new Error("template names unknown policy "+id);
        return p;
    };
    // The page may state as measured only what the model holds as observed.
    const statement=id=>{
        const claim=claims.find(c=>c.id===id);
        if(claim?.label!=="observed" || claim.conflict)throw new Error("template names "+(claim?"a claim that is not observed: ":"unknown claim ")+id);
        return claim.statement;
    };
    const text=template.replace(/\{\{([a-z]+):([^}]+)\}\}/g,(match,kind,args)=>{
        if(kind==="claim")return statement(args);
        const [a,b]=args.split(":").map(get);
        switch(kind) {
            case "policy": return a.unit==="milliseconds"?duration(a.value,a.unit):number(a.value)+" "+a.unit;
            case "backoff": return list(Array.from({length:b.value},(_,i)=>a.value*2**i),a.unit);
            case "reads": return word(a.value+1);
            case "count": return word(a.value);
            case "times": return a.value===2?"twice":word(a.value)+" times";
            default: throw new Error("unknown template placeholder "+match);
        }
    });
    const left=text.match(/\{\{[a-z]+:[^}]*\}\}/);
    if(left)throw new Error("unresolved template placeholder "+left[0]);
    return text;
}

export function generate({root,inputs}) {
    const bundle=JSON.parse(inputs.get(BUNDLE));
    const claims=[...bundle.shared.claims,...bundle.operations.flatMap(({operation,derived})=>[...Object.values(operation.claims).flat(),...derived.claims])];
    return new Map([["docs/api-behavior.md",render(readFileSync(join(root,TEMPLATE),"utf8"),bundle.policies.policies,claims)]]);
}
