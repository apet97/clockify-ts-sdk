// The trap registry gate (npm run model:traps). spec/model/traps.json lists Clockify behaviours that
// make a wrong add-on look right. The gate fails when a trap has no enforcement beyond guidance and
// no dated accepted reason, when a place it cites in this repository is gone, or when a claim it
// cites is not in the model or is unknown. `node scripts/model/traps.mjs <file>` checks another
// registry file against this repository.
import Ajv from "ajv/dist/2020.js";
import {existsSync,readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";

const root=new URL("../../",import.meta.url);
const text=path=>readFileSync(new URL(path,root),"utf8");
const REGISTRY="spec/model/traps.json",BUNDLE="spec/model/behavior-model.json";
// Layers that guide a developer. The others refuse, replace or expose the wrong call.
const GUIDANCE=["docs","creator-stub"];

export const readRegistry=(file=new URL(REGISTRY,root))=>JSON.parse(readFileSync(file,"utf8"));

// Every claim of the generated bundle, with its label. A claim whose recordings disagree has no value.
export function modelClaims() {
    const bundle=JSON.parse(text(BUNDLE)),labels=new Map();
    const add=claim=>labels.set(claim.id,claim.conflict?"unknown":claim.label);
    bundle.shared.claims.forEach(add);
    for(const {operation,derived} of bundle.operations) {
        Object.values(operation.claims).flat().forEach(add);
        derived.claims.forEach(add);
    }
    return labels;
}

// Whether `source` holds `symbol` as a whole token: entryListBounds does not make entryList present.
function holds(source,symbol) {
    const word=char=>char!==undefined && /[A-Za-z0-9_$]/.test(char);
    for(let at=source.indexOf(symbol);at>=0;at=source.indexOf(symbol,at+1)) {
        const joinedBefore=word(source[at-1]) && word(symbol[0]);
        const joinedAfter=word(source[at+symbol.length]) && word(symbol.at(-1));
        if(!joinedBefore && !joinedAfter)return true;
    }
    return false;
}

const valid=new Ajv().compile(JSON.parse(text("spec/model/traps.schema.json")));

/**
 * The verdict on a registry. `claims` maps a claim id to its label; `files` reads this repository.
 * `failures` name what to fix, `accepted` the traps that nothing enforces and why that is accepted,
 * `lines` one summary for each trap.
 */
export function checkTraps(registry,claims,files) {
    if(!valid(registry))throw new Error("Invalid trap registry: "+valid.errors.slice(0,4).map(e=>e.instancePath+" "+e.message+" "+JSON.stringify(e.params)).join("; "));
    const failures=[],accepted=[],lines=[],seen=new Set();
    for(const trap of registry.traps) {
        const fail=reason=>failures.push(trap.id+": "+reason);
        if(seen.has(trap.id)) { fail("listed twice"); continue; }
        seen.add(trap.id);
        for(const id of trap.claims) {
            if(!claims.has(id))fail("the model has no claim "+id);
            else if(claims.get(id)==="unknown")fail("claim "+id+" is unknown, so it backs nothing");
        }
        if(!trap.claims.length && !trap.evidence.length)fail("no claim and no evidence backs this trap");
        for(const path of trap.evidence)if(!files.exists(path))fail("no evidence file "+path);
        const here=new Map();
        let elsewhere=0;
        for(const {layer,where} of trap.enforcement) {
            if(where.repository) { elsewhere++; continue; }
            here.set(layer,(here.get(layer)??0)+1);
            if(!files.exists(where.path))fail("no file "+where.path+" ("+layer+" "+where.symbol+")");
            else if(!holds(files.read(where.path),where.symbol))fail(where.path+" does not contain "+where.symbol+" ("+layer+")");
        }
        const enforced=trap.enforcement.some(({layer})=>!GUIDANCE.includes(layer));
        if(enforced && trap.accepted)fail("has an accepted reason and an enforcement beyond docs; remove the reason");
        else if(!enforced && !trap.accepted)fail("nothing enforces this trap beyond docs; add an enforcement or a dated accepted reason");
        else if(!enforced)accepted.push(trap.id+": docs only, accepted "+trap.accepted.date+": "+trap.accepted.reason);
        lines.push(trap.id+": "+[...here].map(([layer,count])=>layer+" "+count).join(", ")+"; "+trap.claims.length+" claims"+
            (elsewhere?"; "+elsewhere+(elsewhere===1?" place":" places")+" in addon-ts-sdk not resolved here":""));
    }
    return {failures,accepted,lines};
}

function run(file) {
    const {failures,accepted,lines}=checkTraps(readRegistry(file),modelClaims(),{exists:path=>existsSync(new URL(path,root)),read:text});
    for(const line of lines)console.log(line);
    for(const line of accepted)console.log("Accepted without enforcement — "+line);
    if(failures.length) {
        for(const line of failures)console.error("model:traps — "+line);
        process.exitCode=1;
    } else console.log(lines.length+" traps: every cited claim, file and symbol resolves; "+(lines.length-accepted.length)+" enforced beyond docs, "+accepted.length+" accepted as docs only");
}

if(process.argv[1]===fileURLToPath(import.meta.url))run(process.argv[2]);
