import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {ROOT} from "../official-openapi-report.mjs";
import {validate} from "./schema.mjs";
import {canonical} from "../spec/schema.mjs";
import baseline from "../../spec/evidence/policy-baseline.json" with {type:"json"};
import {exportName} from "../generate/stages/runtime.mjs";

export const sourceHash=text=>createHash("sha256").update(text.trim()).digest("hex");
// Without the paired add-on checkout an add-on file reads as undefined; a missing file reads as null.
export function source(repo,file) {
    const root=repo==="C"?ROOT:resolve(ROOT,"../addon-ts-sdk");
    if(repo==="A" && !existsSync(root))return;
    const path=resolve(root,file);
    return existsSync(path)?readFileSync(path,"utf8"):null;
}

// A citation names its caller line by the sha256 of the line's trimmed text, never by number,
// so a line that moves still passes and a merge never re-points citations. The citations of
// one text in one file match the lines with that text one to one, in order: a changed or
// deleted line fails, and so does an uncited copy of a cited line. A line without a word
// character (a closing brace) cannot be cited. Line numbers are derived output, for messages
// and model:explain. Returns one line number per citation (undefined for an unread add-on
// file) and the problems found.
export function locateSources(policy,read=source) {
    const lines=[],problems=[],groups=new Map(),texts=new Map();
    for(const [i,{repo,file,hash}] of policy.source.entries()) {
        const key=repo+"/"+file;
        if(!texts.has(key)) {
            const text=read(repo,file);
            texts.set(key,typeof text==="string"?text.split(/\r?\n/):text);
        }
        const group=key+"#"+hash;
        if(!groups.has(group))groups.set(group,{repo,file,hash,cited:[]});
        groups.get(group).cited.push(i);
    }
    for(const {repo,file,hash,cited} of groups.values()) {
        const text=texts.get(repo+"/"+file);
        // Without the kit beside this checkout its lines cannot be read. checkPolicyLinks counts them as unread.
        if(text===undefined && repo==="A")continue;
        const where=repo+"/"+file,short=hash.slice(0,12);
        if(!text) {
            problems.push("source file "+where+" is missing — cite the file that now holds the caller in spec/model/policies.json");
            continue;
        }
        const found=text.flatMap((line,n)=>/\w/.test(line) && sourceHash(line)===hash?[n+1]:[]);
        if(!found.length)problems.push("source line changed or removed in "+where+" (sha256 "+short+"…) — find the line that "+
            "now applies "+policy.id+", print its citation with npm run model:cite -- "+repo+" "+file+" <line> and replace this hash "+
            "in spec/model/policies.json");
        else if(found.length!==cited.length)problems.push("source text cited "+cited.length+"× but found "+found.length+"× in "+
            where+" (sha256 "+short+"…, lines "+found.join(", ")+") — cite each copy that applies "+policy.id+" once, or remove the extra copy");
        else cited.forEach((i,n)=>{lines[i]=found[n];});
    }
    return {lines,problems};
}

function checkMatches(policy,index,need) {
    const samples=new Map(),ids=new Set();
    for(const item of policy.value) {
        need(policy.respondsTo.includes(item.claim) && index.get(item.claim)?.claim.subject==="message","message claim");
        need(!ids.has(item.id) && item.source<policy.source.length,"matcher source or ID");
        ids.add(item.id);
        let pattern;
        try {pattern=new RegExp(item.pattern,item.flags);}
        catch {throw new Error("Invalid policy pattern for "+item.claim);}
        need(pattern.test(item.sample),"unmatched sample for "+item.claim);
        if(item.input==="ownMessage") {
            need(item.statuses.length===1 && item.statuses[0]===429,"rate gate");
            need(["rate.apiKey.message","rate.addon.message"].includes(item.claim) &&
                ["Too many requests!","Too many requests"].includes(item.sample) &&
                item.pattern==="^"+item.sample+"$" && item.flags==="","rate message must be exact");
            if(!samples.has(item.claim))samples.set(item.claim,new Set());
            samples.get(item.claim).add(item.sample);
        }
    }
    // Every caller anchor applies at least one matcher, so a removed matcher cannot leave a caller without one.
    need(policy.source.every((_,i)=>policy.value.some(item=>item.source===i)),"caller without a matcher");
    need(samples.get("rate.apiKey.message")?.has("Too many requests!") &&
        samples.get("rate.addon.message")?.has("Too many requests"),"429 punctuation");
}

const PLANNED=/\b(?:in|from|until|by) \d+\.\d+\b|\bplanned\b|\bwill\b/i;
export function checkPolicyLinks(file,index,read=source) {
    const {policies}=validate("policies",file);
    const ids=new Set(),unknownOnly=[],localOnly=[],files=new Map();
    const cached=(repo,file)=>{
        const key=repo+"/"+file;
        if(!files.has(key))files.set(key,read(repo,file));
        return files.get(key);
    };
    for(const policy of policies) {
        const {id,respondsTo}=policy;
        const need=(ok,reason)=>{if(!ok)throw new Error("Invalid policy "+id+" — "+reason);};
        need(!ids.has(id),"duplicate ID");
        ids.add(id);
        for(const key of respondsTo)need(index.has(key),"missing claim "+key);
        if(policy.localOnly)localOnly.push(id);
        else if(respondsTo.every(key=>index.get(key).claim.label==="unknown"))unknownOnly.push(id);
        for(const {file} of policy.source)need(/^(?:[\w-]+\/)+[\w.-]+\.(?:ts|mjs)$/.test(file),"source path");
        const {problems}=locateSources(policy,cached);
        need(!problems.length,problems.join("; "));
        if(id==="errors.match")checkMatches(policy,index,need);
        // A money scale is the factor of the observed claims it answers, so a re-recorded change reaches the SDK.
        if(id.startsWith("money."))need(policy.unit==="multiplier" && respondsTo.length>0 && respondsTo.every(key=>{
            const claim=index.get(key).claim;
            return claim.label==="observed" && claim.value?.rule==="scale" && claim.value.factor===policy.value;
        }),"money scale must equal the factor of each observed scale claim it answers");
        // A page size the SDK sends to a list must be one that list was measured to accept.
        for(const key of respondsTo) {
            const claim=index.get(key).claim;
            if(claim.family!=="pageSize" || claim.label!=="observed" || policy.unit!=="rows")continue;
            const limit=claim.value.serverMax ?? claim.value.largestAccepted;
            need(limit===undefined || policy.value<=limit,"page size "+policy.value+" above the measured maximum of "+key);
        }
        if(id==="errors.rateStatus")need(policy.unit==="statuses" && policy.value.length===1 &&
            policy.value[0]===429 && ["apiKey","addon"].every(t=>respondsTo.includes("rate."+t+".status")),"status");
        // A target policy is a planned change and says how to get there. AM-4 shipped the two 429 rules:
        // they are current, each answers whether its token's rate response applied the write.
        need(policy.stage!=="target" || policy.migration?.trim(),"migration text");
        // A current policy describes what the code does now: a migration line, or a reason that
        // names a planned release, would tell readers the code still behaves the old way.
        need(policy.stage==="target" || (policy.migration===undefined && !PLANNED.test(policy.reason)),
            "current policy carries migration text");
        if(["retry.after429","addon.replayAfter429"].includes(id)) {
            const token=id==="retry.after429"?"apiKey":"addon";
            need(policy.stage===undefined && policy.migration===undefined && policy.value==="reads-only" &&
                respondsTo.includes("rate."+token+".applied"),"429 rule shipped as current");
        }
    }
    for(const id of ["errors.match","errors.rateStatus","retry.after429","addon.replayAfter429"]) {
        if(!ids.has(id))throw new Error("Missing policy "+id);
    }
    const unread=policies.flatMap(p=>p.source).filter(({repo,file})=>repo==="A" && cached(repo,file)===undefined).length;
    return {unknownOnly:unknownOnly.sort(),localOnly:localOnly.sort(),unread};
}

// The caller inventory frozen before Sprint 1.2 is comparison data. Its
// full digests include each anchor's file and line text, which move when a
// caller migrates to the generated module. The meaning of a decision (value,
// unit, users, claims, reason) is compared separately and may not change
// without a new inventory. Generation never consults this comparison, so a
// deliberate perturbation in a scratch copy reaches every consumer.
function policyDigest(policy) {
    const source=policy.source.map(({repo,file,hash})=>({repo,file,hash}));
    return sourceHash(canonical({...policy,source}));
}
function meaningDigest(policy) {
    const {source,...meaning}=policy;
    return sourceHash(canonical(meaning));
}

// An anchor outside the inventory is a moved caller, and a policy whose meaning
// differs from the inventory may change only when every caller follows the
// model. Such a caller's file imports a generated behaviour module and the
// anchored line reads that policy: a member access by its key, or its
// generated item export. Every copy of a cited text is the same line, so the first one stands for all.
const GENERATED=/generated\/behavior-policy(?:\.js)?["']|@apet97\/clockify115-sdk\/behavior["']|\/behavior\.js["']/;
export function readsGenerated(policy,{repo,file,hash},read) {
    const text=read(repo,file);
    if(text===undefined)return repo==="A";
    if(text===null)return false;
    const key=policy.id.slice(policy.id.indexOf(".")+1);
    const anchored=text.split(/\r?\n/).find(line=>/\w/.test(line) && sourceHash(line)===hash)??"";
    const item=exportName(policy.id);
    const member=new RegExp("(?:\\."+key.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"|\\b"+item+"\\w*)\\b");
    return GENERATED.test(text) && member.test(anchored);
}

export function checkPolicies(file,index,{inventory=baseline,read=source,allowed=structural()}={}) {
    const checked=checkPolicyLinks(file,index,read);
    if(!inventory)return {...checked,moved:[]};
    const missing=new Set(Object.keys(inventory.decisions)),moved=[],changed=[];
    for(const policy of file.policies) {
        if(!missing.delete(policy.id))throw new Error("Changed policy since caller inventory: "+policy.id);
        const meaning=meaningDigest(policy)!==inventory.meaning[policy.id];
        if(!meaning && policyDigest(policy)===inventory.decisions[policy.id])continue;
        // A listed structural policy keeps its rule in code, so its anchors may move while its meaning holds.
        const known=new Set(inventory.anchors[policy.id]),kept=!meaning && Object.hasOwn(allowed,policy.id);
        const {lines}=locateSources(policy,read);
        for(const [i,anchor] of policy.source.entries()) {
            if(kept || !meaning && known.has(anchor.repo+"/"+anchor.file+"#"+anchor.hash) || readsGenerated(policy,anchor,read))continue;
            throw new Error("Changed policy since caller inventory: "+policy.id+" — the "+(meaning?"":"moved ")+"caller "+
                anchor.file+":"+(lines[i]??"?")+" does not read "+policy.id+" from the generated behaviour module");
        }
        (meaning?changed:moved).push(policy.id);
    }
    if(missing.size)throw new Error("Missing policy "+[...missing].join(", "));
    return {...checked,moved:moved.sort(),changed:changed.sort(),...handKept(file,read,allowed)};
}

// A policy is hand-kept while any caller anchor still holds its own copy
// rather than reading the generated behaviour module. The few that remain
// are structural (a loop shape or a type, not a number) and each one is
// listed with its reason in hand-kept.json; any other hand-kept policy, or
// a listed one whose callers have since moved, is refused.
export function handKept(file,read=source,allowed=structural()) {
    const kept=file.policies.filter(p=>p.source.some(anchor=>!readsGenerated(p,anchor,read))).map(p=>p.id).sort();
    // Without the paired add-on checkout an add-on-only policy cannot be judged stale.
    const unread=id=>file.policies.find(p=>p.id===id)?.source.every(a=>read(a.repo,a.file)===undefined);
    const unlisted=kept.filter(id=>!allowed[id]),stale=Object.keys(allowed).filter(id=>!kept.includes(id) && !unread(id));
    if(unlisted.length)throw new Error("Hand-kept policy not generated from the model: "+unlisted.join(", ")+
        " — move its callers to the generated behaviour module or justify it in spec/model/hand-kept.json");
    if(stale.length)throw new Error("Listed as hand-kept but every caller reads the model: "+stale.join(", "));
    return {handKept:kept};
}
function structural() {
    return JSON.parse(readFileSync(resolve(ROOT,"spec/model/hand-kept.json"),"utf8")).policies;
}
