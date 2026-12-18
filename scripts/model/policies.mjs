import {createHash} from "node:crypto";
import {existsSync,readFileSync} from "node:fs";
import {resolve} from "node:path";
import {ROOT} from "../official-openapi-report.mjs";
import {validate} from "./schema.mjs";
import {canonical} from "../spec/schema.mjs";
import baseline from "../../spec/evidence/policy-baseline.json" with {type:"json"};

export const sourceHash=text=>createHash("sha256").update(text.trim()).digest("hex");
function source(repo,file) {
    const root=repo==="C"?ROOT:resolve(ROOT,"../addon-ts-sdk");
    if(repo==="A" && !existsSync(root))return;
    return readFileSync(resolve(root,file),"utf8");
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
    need(samples.get("rate.apiKey.message")?.has("Too many requests!") &&
        samples.get("rate.addon.message")?.has("Too many requests"),"429 punctuation");
}

export function checkPolicyLinks(file,index,read=source) {
    const {policies}=validate("policies",file);
    const ids=new Set(),unknownOnly=[],localOnly=[],sources=new Map();
    for(const policy of policies) {
        const {id,respondsTo}=policy;
        const need=(ok,reason)=>{if(!ok)throw new Error("Invalid policy "+id+" — "+reason);};
        need(!ids.has(id),"duplicate ID");
        ids.add(id);
        for(const key of respondsTo)need(index.has(key),"missing claim "+key);
        if(policy.localOnly)localOnly.push(id);
        else if(respondsTo.every(key=>index.get(key).claim.label==="unknown"))unknownOnly.push(id);
        for(const {repo,file,line,hash} of policy.source) {
            need(/^(?:[\w-]+\/)+[\w.-]+\.(?:ts|mjs)$/.test(file),"source path");
            const key=repo+"/"+file;
            if(!sources.has(key))sources.set(key,read(repo,file)?.split(/\r?\n/));
            const lines=sources.get(key);
            // The add-on source check runs in the paired checkout.
            if(!lines && repo==="A")continue;
            const text=lines?.[line-1];
            need(text && /\w/.test(text) && hash===sourceHash(text),"source changed "+key+":"+line);
        }
        if(id==="errors.match")checkMatches(policy,index,need);
        if(id==="errors.rateStatus")need(policy.unit==="statuses" && policy.value.length===1 &&
            policy.value[0]===429 && ["apiKey","addon"].every(t=>respondsTo.includes("rate."+t+".status")),"status");
        const target=["retry.after429","addon.replayAfter429"].includes(id);
        need(target===(policy.stage==="target"),"migration stage");
        if(target) {
            const token=id==="retry.after429"?"apiKey":"addon";
            need(respondsTo.includes("rate."+token+".applied") && policy.migration?.trim(),"retry migration");
        }
    }
    for(const id of ["errors.match","errors.rateStatus","retry.after429","addon.replayAfter429"]) {
        if(!ids.has(id))throw new Error("Missing policy "+id);
    }
    return {unknownOnly:unknownOnly.sort(),localOnly:localOnly.sort()};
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
export function meaningDigest(policy) {
    const {source,...meaning}=policy;
    return sourceHash(canonical(meaning));
}

// An anchor outside the inventory is a moved caller, and a policy whose meaning
// differs from the inventory may change only when every caller follows the
// model. Such a caller's file imports a generated behaviour module and the
// anchored line reads the policy or a generated value it now depends on.
const GENERATED=/generated\/behavior-policy(?:\.js)?["']|@apet97\/clockify115-sdk\/behavior["']|\/behavior\.js["']/;
function readsGenerated(policy,{repo,file,line},read) {
    const text=read(repo,file);
    if(text===undefined)return repo==="A";
    const key=policy.id.slice(policy.id.indexOf(".")+1);
    const anchored=text.split(/\r?\n/)[line-1]??"";
    const item=policy.id.split(".")[0]+key.replace(/(?:^|[^A-Za-z0-9]+)(\w)/g,(_,c)=>c.toUpperCase());
    const member=new RegExp("\\b(?:"+key.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"|"+item+"\\w*|(?:addon|errors|lag|lagPolicy|paging|retry|deadlines|policy)\\.\\w+)\\b");
    return GENERATED.test(text) && member.test(anchored);
}

export function checkPolicies(file,index,{inventory=baseline,read=source}={}) {
    const checked=checkPolicyLinks(file,index,read);
    if(!inventory)return {...checked,moved:[]};
    const missing=new Set(Object.keys(inventory.decisions)),moved=[],changed=[];
    for(const policy of file.policies) {
        if(!missing.delete(policy.id))throw new Error("Changed policy since caller inventory: "+policy.id);
        const meaning=meaningDigest(policy)!==inventory.meaning[policy.id];
        if(!meaning && policyDigest(policy)===inventory.decisions[policy.id])continue;
        const known=new Set(inventory.anchors[policy.id]);
        for(const anchor of policy.source) {
            if(!meaning && known.has(anchor.repo+"/"+anchor.file+"#"+anchor.hash) || readsGenerated(policy,anchor,read))continue;
            throw new Error("Changed policy since caller inventory: "+policy.id+" — the "+(meaning?"":"moved ")+"caller "+
                anchor.file+":"+anchor.line+" does not read "+policy.id+" from the generated behaviour module");
        }
        (meaning?changed:moved).push(policy.id);
    }
    if(missing.size)throw new Error("Missing policy "+[...missing].join(", "));
    return {...checked,moved:moved.sort(),changed:changed.sort()};
}
