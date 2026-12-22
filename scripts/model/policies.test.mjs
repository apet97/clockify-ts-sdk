import assert from "node:assert/strict";
import test from "node:test";
import {validate} from "./schema.mjs";
import {checkPolicies,checkPolicyLinks,handKept,locateSources,readsGenerated,source,sourceHash} from "./policies.mjs";

function fixture(){
    const source=[{repo:"C",file:"wrapper/errors.ts",hash:sourceHash("  const LIMIT = 100; ")}];
    const read=()=>"// first line\nconst LIMIT = 100;\n";
    const claims=[
        {id:"rate.apiKey.applied",label:"unknown",subject:"applied"},
        {id:"rate.addon.applied",label:"unknown",subject:"applied"},
        {id:"rate.apiKey.status",label:"unknown",subject:"status"},
        {id:"rate.addon.status",label:"unknown",subject:"status"},
        {id:"rate.apiKey.message",label:"unknown",subject:"message"},
        {id:"rate.addon.message",label:"documented",subject:"message"},
    ];
    const index=new Map(claims.map(claim=>[claim.id,{claim}]));
    const base={source,usedBy:["client"],reason:"Bound waiting."};
    const replay={...base,unit:"methods",value:"reads-only"};
    const value=["apiKey","addon"].map((token,n)=>({pattern:"^Too many requests"+(n?"":"!") + "$",sample:"Too many requests"+(n?"":"!"),
        flags:"",id:"limit."+token,input:"ownMessage",source:0,statuses:[429],claim:"rate."+token+".message"}));
    const policies=[{...replay,id:"retry.after429",respondsTo:["rate.apiKey.applied"]},
        {...replay,id:"addon.replayAfter429",respondsTo:["rate.addon.applied"]},
        {...base,id:"errors.rateStatus",value:[429],unit:"statuses",respondsTo:["rate.addon.status","rate.apiKey.status"]},
        {...base,id:"errors.match",value,unit:"matches",respondsTo:value.map(item=>item.claim)}];
    return {policies,index,read};
}
test("policy units cannot turn a fraction, date or page choice into an arbitrary value",()=>{
    const {policies}=fixture();
    const make=(unit,value)=>validate("policy",{...policies[0],id:"custom",unit,value});
    for(const [unit,v] of [["percent",20],["multiplier",2],["days",31],["page-number",0]])make(unit,v);
    for(const [unit,v] of [["percent",101],["seconds",0.2],["rows",-1],["days",true]]) {
        assert.throws(()=>make(unit,v),/Invalid policy/);
    }
});
test("policy references resolve to exact source lines and message samples, including both 429 spellings",()=>{
    const check=({policies,index,read})=>checkPolicyLinks({policies},index,read);
    assert.deepEqual(check(fixture()).unknownOnly,["addon.replayAfter429","errors.rateStatus","retry.after429"]);
    for(const change of [
        p=>p.pop(),p=>p.push(p[0]),p=>p[0].value="all",p=>p[2].value=[409],
        p=>p[0].respondsTo=["missing"],p=>p[1].respondsTo=["rate.apiKey.applied"],
        p=>p[3].value[0].pattern="wrong",p=>p[3].value[0].sample="Too many requests",
        p=>p[3].value[0].claim="rate.addon.applied",p=>p[3].value[0].pattern="(",
        p=>p[3].value[1].id=p[3].value[0].id,p=>p[3].value[0].source=2,
        p=>p[3].value[0].input="message",p=>p[3].value[1].pattern=".*",
        p=>p[3].value[0].input="other",p=>p[3].value[1].statuses=[400],
        p=>p[3].value[0].pattern="^(?:Too many requests!|Rate exceeded)$",
        p=>p[3].value[1].flags="m",
        p=>p[0].source[0].line=2,p=>p[0].source[0].file="../private",p=>p[0].source.push(p[0].source[0]),
        p=>p[0].source[0].hash="a".repeat(64),p=>p[0].stage="target",p=>p[0].migration="Remove write retries.",p=>p[2].stage="target",
        p=>p[2].migration="In 1.2 do not reopen an ambiguous write.",p=>p[3].reason="In 1.2 the callers will be generated.",
        p=>p[2].reason="A planned change.",
    ]) {
        const x=fixture();
        change(x.policies);
        assert.throws(()=>check(x),/policy|policies/i,String(change));
    }
});

import data from "../../spec/model/policies.json" with {type:"json"};
import shared from "../../spec/model/shared.json" with {type:"json"};
import {readFileSync,readdirSync,existsSync} from "node:fs";
import addInvoiceItem from "../../spec/model/operations/addInvoiceItem.json" with {type:"json"};
import updateInvoice from "../../spec/model/operations/updateInvoice.json" with {type:"json"};

// The shared claims and the invoice scale claims the money policies answer,
// plus every operation claim a policy answers (for example lag.notFoundPause and the create lag claims).
function claimIndex() {
    const scales=[addInvoiceItem,updateInvoice].flatMap(op=>op.claims.effect.filter(c=>c.subject==="scale"));
    const wanted=new Set(data.policies.flatMap(p=>p.respondsTo));
    const dir=new URL("../../spec/model/operations/",import.meta.url);
    const answered=readdirSync(dir).filter(name=>name.endsWith(".json"))
        .flatMap(name=>Object.values(JSON.parse(readFileSync(new URL(name,dir),"utf8")).claims??{}).flat())
        .filter(claim=>wanted.has(claim.id));
    return new Map([...shared.claims,...scales,...answered].map(claim=>[claim.id,{claim}]));
}

test("a money policy is the factor of the observed scale claims it answers",()=>{
    const file=structuredClone(data),index=claimIndex();
    const find=id=>file.policies.find(p=>p.id===id);
    assert.equal(find("money.invoiceQuantity").value,index.get("addInvoiceItem.scale.quantity").claim.value.factor);
    checkPolicyLinks(file,index,sourceText);
    find("money.invoiceQuantity").value=1;
    assert.throws(()=>checkPolicyLinks(file,index,sourceText),/money scale must equal the factor/);
    find("money.invoiceQuantity").value=100;
    find("money.invoicePercent").respondsTo.push("data.amount-units");
    assert.throws(()=>checkPolicyLinks(file,index,sourceText),/money scale/,"an unknown claim cannot back a scale");
});

// The current checkout's source, as model:check reads it; A is the paired add-on checkout, when present.
function sourceText(repo,file) {
    const dir=new URL(repo==="C"?"../../":"../../../addon-ts-sdk/",import.meta.url);
    if(repo==="A" && !existsSync(dir))return;
    return readFileSync(new URL(file,dir),"utf8");
}
// Every anchor of `id` in `file` reads the generated behaviour module, and there is at least one.
function readsInFile(id,file) {
    const p=data.policies.find(x=>x.id===id);
    const anchors=p.source.filter(s=>s.file===file);
    return anchors.length>0 && anchors.every(s=>readsGenerated(p,s,sourceText));
}

test("the published retry policies rest on the rate-limit refusal claims and preserve distinct matcher inputs",()=>{
    // Clockify's own 429 does not apply a write: owner-stated (measured 2026-11-18/19, decided 2026-12-20).
    const refused=new Set(shared.claims.filter(c=>c.label==="owner-stated" && c.subject==="applied" && c.value?.applied==="no").map(c=>c.id));
    assert.deepEqual([...refused].sort(),["rate.addon.applied","rate.apiKey.applied"]);
    const find=id=>data.policies.find(p=>p.id===id);
    for(const id of ["retry.after429","addon.replayAfter429"]) {
        assert.ok(find(id).respondsTo.every(key=>refused.has(key)));
        assert.equal(find(id).value,"reads-only");
    }
    assert.deepEqual([find("retry.refusedWrites").value,find("retry.refusedWritePause").value,find("retry.refusedWriteCap").value],[10,1000,10]);
    for(const id of ["retry.refusedWrites","retry.refusedWritePause","retry.refusedWriteCap"]) {
        assert.deepEqual(find(id).respondsTo,["rate.apiKey.applied","rate.addon.applied"]);
        assert.ok(readsInFile(id,"wrapper/write-outcome.ts"),id);
    }
    const match=find("errors.match");
    const item=id=>match.value.find(m=>m.id===id);
    assert.deepEqual(item("lag.new-record").statuses,[400]);
    assert.equal(item("addon.permission").input,"messages");
    assert.equal(item("general.rate").input,"local");
    assert.equal(item("http.apiKey.limit").input,"ownMessage");
    assert.equal(item("http.addon.limit").sample,"Too many requests");
    assert.equal(item("http.apiKey.limit").sample,"Too many requests!");
    assert.deepEqual(find("lag.final").usedBy,["policy.lag.final"]);
    assert.deepEqual(find("lag.deletion").usedBy,["policy.lag.deletion"]);
    assert.ok(find("lag.absence").usedBy.includes("CSV import"));
    assert.ok(find("lag.uncertainCreate").usedBy.includes("write outcome"));
    for(const [id,file] of [
        ["retry.mcpInitial","mcp/src/rate-limit-budget.ts"],
        ["addon.csvAttempts","examples/csv-time-import/src/handlers/jobs.import.ts"],
        ["addon.csvTicks","examples/csv-time-import/src/handlers/jobs.import.ts"],
        ["addon.jobRenewal","addon-sdk/src/jobs/options.ts"],
        ["retry.composedCap","wrapper/composed-fetch.ts"],
    ]) {
        assert.ok(readsInFile(id,file),id);
    }
});

test("method eligibility distinguishes live clients, shipped 429 rules and explicit single sends",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    // AM-4 shipped: no transport repeats a write after a 429, so neither rule is a planned change. Only
    // runWrite resends a write, and only after Clockify's own refusal (retry.refusedWrites).
    for(const id of ["retry.after429","addon.replayAfter429"]) {
        assert.equal(find(id).stage,undefined,id);
        assert.equal(find(id).migration,undefined,id);
        assert.equal(find(id).value,"reads-only",id);
    }
    for(const id of ["retry.readMethods","addon.readMethods"]) {
        const p=find(id);
        assert.equal(p.unit,"http-methods");
        assert.deepEqual(p.value,["GET","HEAD","OPTIONS"]);
        for(const methods of [["GET","GET"],["POST"],["get"],[]]) {
            assert.throws(()=>validate("policy",{...p,value:methods}),/policy/);
        }
    }
    assert.deepEqual(find("retry.optInMethods").value,["PUT","DELETE"]);
    assert.equal(find("retry.mutationDefault").value,false);
    assert.equal(find("retry.composedDefault").value,false);
    assert.equal(find("retry.composedInner").value,0);
    assert.equal(find("retry.plan").value,0);
    assert.equal(find("retry.batchWrite429").value,false);
    assert.equal(find("addon.nonRead429").value,false);
    assert.equal(find("addon.fencedMethods").value,"reads-only");
    assert.throws(()=>validate("policy",{...find("retry.mutationDefault"),value:1}),/policy/);
});

test("a local storage or UI choice has no implicit server predicate and is outside unknown-only counts",()=>{
    const index=claimIndex();
    const file=structuredClone(data);
    const find=id=>file.policies.find(p=>p.id===id);
    const {unknownOnly}=checkPolicies(file,index);
    const local=["retry.sync","retry.changes","retry.changeInterval","paging.feed","paging.recoverRows","addon.csvRows","addon.csvBatch"];
    for(const id of local) {
        assert.equal(find(id).localOnly,true,id);
        assert.deepEqual(find(id).respondsTo,[]);
        assert.ok(!unknownOnly.includes(id));
    }
    assert.deepEqual(find("paging.deliveryStart").respondsTo,["rest.page-origin"]);
    assert.deepEqual(find("addon.webhookLease").respondsTo,["delivery.overlap"]);
    assert.deepEqual(find("addon.webhookReconcile").respondsTo,["delivery.overlap"]);
    for(const change of [
        p=>delete p("retry.sync").localOnly,p=>p("retry.sync").respondsTo=["rest.transient"],
        p=>p("retry.changeInterval").respondsTo=["rest.transient"],
        p=>delete p("retry.changeInterval").localOnly,
        p=>p("retry.transport").respondsTo=[],p=>Object.assign(p("retry.after429"),{respondsTo:[],localOnly:true}),
    ]) {
        const copy=structuredClone(file);
        change(id=>copy.policies.find(p=>p.id===id));
        assert.throws(()=>checkPolicies(copy,index),/policy|policies/i);
    }
});

test("the raw CLI, MCP tools and add-on applications make distinct paging and response choices",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    const expected={
        "deadlines.cliBody":["milliseconds",180_000],
        "paging.cliStart":["page-number",1],"paging.cliShortPage":["rows",200],
        "paging.toolCollect":["rows",200],"paging.toolPayments":["rows",200],"paging.toolPaymentPages":["pages",25],
        "paging.toolPublish":["pages",5],"paging.toolRoles":["rows",50],
        "addon.approverPages":["pages",4],"addon.auditPrecedence":["milliseconds",60_000],
    };
    for(const [id,pair] of Object.entries(expected)) {
        const item=find(id);assert.ok(item,id);
        assert.deepEqual([item.unit,item.value],pair);
    }
    assert.equal(find("paging.toolDefault").value,50);
    assert.equal(find("addon.approvalPages").value,20);
    assert.equal(find("paging.deliveryStart").value,1);
    assert.ok(!find("deadlines.read").usedBy.includes("CLI API"));
    assert.ok(find("paging.lookupSize").source.some(s=>s.file==="wrapper/internal/intent-lookup.ts"));
    const precedence=find("addon.auditPrecedence").source;
    assert.deepEqual([precedence.length,new Set(precedence.map(s=>s.file)).size],[2,2],"one anchor in each audit example");
});

test("the migration inventory cannot lose decisions, change their meaning or swap unrelated anchors",()=>{
    const index=claimIndex();
    const check=file=>checkPolicies(file,index);
    // Policies already changed since the caller inventory, every caller reading the generated policy (model:check lists them).
    const before=check(data).changed;
    // Refused: a lost decision, an anchor swapped to another policy's callers, a broken
    // matcher or a structural rule (spec/model/hand-kept.json) whose callers keep their own form.
    for(const change of [
        (p,all)=>all.splice(all.findIndex(x=>x.id==="deadlines.write"),1),
        p=>p("deadlines.write").source=p("paging.cap").source,
        p=>p("errors.match").value.splice(2),
        p=>p("errors.match").value[0].pattern="^(?:Too many requests!|Rate exceeded)$",
        p=>p("retry.after429").stage="target",
        p=>p("addon.fencedMethods").value="all",
    ]) {
        const copy=structuredClone(data);
        change(id=>copy.policies.find(p=>p.id===id),copy.policies);
        assert.throws(()=>check(copy),/policy|policies/i,String(change));
    }
    // Accepted: every caller of these reads the generated policy, so the model may change them.
    for(const [id,edit] of [
        ["lag.notFoundPause",p=>p.value=1234],
        ["deadlines.read",p=>p.unit="seconds"],
        ["paging.cap",p=>p.value=100],
        ["retry.initial",p=>p.value=1500],
        ["errors.match",p=>p.value.find(m=>m.id==="general.rate").pattern="(rate.?limit|too many requests|throttled)"],
        ["addon.jobLease",p=>p.respondsTo=["rate.apiKey.message"]],
    ]) {
        const followed=structuredClone(data);
        edit(followed.policies.find(p=>p.id===id));
        assert.deepEqual(check(followed).changed,[...new Set([...before,id])].sort(),id+": every caller reads the generated policy");
    }
});

test("legacy numeric values are represented in the first source line or its unit conversion, until the caller reads the generated policy",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    let generated=0;
    for(const {id,source:[first],unit,value} of data.policies) {
        if(typeof value!=="number" && unit!=="statuses")continue;
        const text=sourceText(first.repo,first.file);
        if(text===undefined)continue;
        const raw=text.split(/\r?\n/).find(l=>/\w/.test(l) && sourceHash(l)===first.hash);
        const key=id.slice(id.indexOf(".")+1);
        if(/generated\/behavior-policy|clockify115-sdk\/behavior["']|\/behavior\.js["']/.test(text) && new RegExp("\\b"+key+"\\b").test(raw)) {
            if(Math.abs(value)>=10)assert.doesNotMatch(raw,new RegExp("\\b"+value+"\\b"),id+" reads the policy and repeats no literal");
            generated++;
            continue;
        }
        const line=raw.replaceAll("_","");
        const numbers=[...line.matchAll(/\d+(?:\.\d+)?/g)].map(m=>Number(m[0]));
        if(unit==="statuses") {
            if(id==="errors.rateStatus")assert.ok(numbers.includes(429));
            else assert.deepEqual(value,numbers,id);
        } else if(id==="deadlines.timer") {
            assert.match(line,/2 \*\* 31 - 1/);
            assert.equal(value,2**31-1);
        } else if(id==="dates.fixOffset") {
            assert.match(line,/\(14 \* 60 \* 60 \+ 1\) \* 1000/);
            assert.equal(value,14*3_600_000+1_000);
        } else if(id==="addon.weeklyRows") {
            assert.match(line,/PAGESIZE \* REPORTPAGES/);
            assert.equal(value,find("addon.directorySize").value*find("addon.weeklyPages").value);
        } else if(unit==="percent") {
            assert.ok(numbers.some(n=>n*100===value),id);
        } else if(/= \d+( \* \d+)+;$/.test(line.trim()) && unit!=="days") {
            assert.equal(value,numbers.reduce((x,y)=>x*y),id);
        } else assert.ok(numbers.includes(value),id);
    }
    assert.ok(generated>0);
});

test("the inventory separates transport defaults, outer dispatches and journal retries",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    const uses=(id,path)=>find(id)?.source.some(s=>s.file===path)??false;
    // The outer composed policy sets the inner loop's retries from the model.
    assert.ok(readsInFile("retry.composedInner","wrapper/create-client.ts"));
    assert.ok(readsInFile("retry.transport","scripts/sdk-codegen/emitter.mjs"));
    assert.ok(find("retry.optInMethods").usedBy.includes("plan transport"));
    assert.equal(find("retry.plan").value,0);
    const reapply=find("retry.planReapply429");
    assert.equal(reapply.value,false);
    assert.ok(readsInFile(reapply.id,"wrapper/internal/plan-engine.ts"));
    assert.ok(!uses(reapply.id,"wrapper/internal/plan-journal.ts"),"the journal only consumes the engine's outcome");
    assert.deepEqual(reapply.respondsTo,find("retry.after429").respondsTo);
    assert.notEqual(reapply.stage,"target");
    assert.ok(find("retry.after429").usedBy.includes("plan journal"));
});

test("the bridge forces bound retries to zero but the full client accepts per-call overrides",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    const peer=find("addon.peerRetries"),guard=find("addon.fencedMethods");
    assert.equal(peer.value,0);
    assert.ok(peer.usedBy.includes("bridge.workspace"));
    assert.ok(peer.usedBy.includes("bridge.client default"));
    assert.ok(find("retry.optInMethods").usedBy.includes("bridge.client"));
    // The bridge client is created with the model's peer retries; the transport's opt-in methods come from the model.
    assert.ok(readsInFile(peer.id,"addon-sdk/src/clockify115/index.ts") || !sourceText("A","addon-sdk/src/clockify115/index.ts"));
    assert.ok(readsInFile("retry.optInMethods","scripts/sdk-codegen/emitter.mjs"));
    assert.ok(readsInFile("retry.mutationDefault","scripts/sdk-codegen/emitter.mjs"));
    assert.ok(guard.usedBy.includes("bridge guard"));
    assert.deepEqual(find("addon.waits").usedBy,guard.usedBy);
    assert.ok(find("addon.replayAfter429").usedBy.includes("bridge.client"));
});

test("method selection, body limits and interpretation of fractional waits have separate callers",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    assert.ok(readsInFile("retry.readMethods","mcp/src/rate-limit-budget.ts"));
    assert.equal(find("deadlines.refusal").value,65536);
    assert.equal(find("deadlines.mcpBoundedRefusal").value,false);
    assert.equal(find("retry.fractionalHint").value,true);
    assert.equal(find("addon.fractionalHint").value,false);
    assert.deepEqual(find("retry.fractionalHint").respondsTo,find("addon.fractionalHint").respondsTo);
});

test("running, recovery, app and entry-selection limits stay distinct from upstream page sizes",()=>{
    const check=(id,unit,value,file)=>{
        const p=data.policies.find(x=>x.id===id);
        assert.ok(p,id);
        assert.deepEqual([p.unit,p.value],[unit,value],id);
        assert.ok(readsInFile(id,file),id);
        return p;
    };
    check("paging.running","rows",1,"wrapper/timer.ts");
    assert.ok(readsInFile("paging.running","cli/src/commands/status.ts"));
    const recover=check("paging.recoverRows","rows",100,"cli/src/commands/webhook-delivery.ts");
    assert.deepEqual(recover.respondsTo,[]);
    assert.equal(recover.localOnly,true);
    check("paging.reportApp","rows",50,"mcp/src/apps/report-app/paging.ts");
    const resolve="mcp/src/tools/workflows/resolve.ts";
    check("paging.fixSize","rows",200,resolve);
    check("paging.fixEntries","rows",10000,resolve);
    check("dates.fixOffset","milliseconds",50401000,resolve);
});

test("a matching digest of a closing brace cannot identify a policy choice",()=>{
    const {policies,index}=fixture();
    policies[0].source[0].hash=sourceHash("};");
    assert.throws(()=>checkPolicyLinks({policies},index,()=>"// header\n};\n"),/source/);
});

test("MCP review and demo ceilings differ, and the probe bounds only the forwarded delay",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    for(const [id,value,unit,file] of [
        ["paging.reviewPages",1000,"pages","tools/workflows/review.ts"],
        ["paging.demoPages",50,"pages","tools/workflows/demo.ts"],
        ["paging.demoSize",200,"rows","tools/workflows/demo.ts"],
        ["deadlines.mcpProbe",5000,"milliseconds","http-auth.ts"],
        ["retry.mcpForwardMin",1,"seconds","http-auth.ts"],
        ["retry.mcpForwardMax",60,"seconds","http-auth.ts"],
    ]) {
        const p=find(id);
        assert.ok(p,id);
        assert.deepEqual([p.value,p.unit],[value,unit]);
        assert.ok(p.source.some(s=>s.file==="mcp/src/"+file));
    }
    assert.ok(find("paging.toolCap").usedBy.includes("MCP period review"));
    assert.equal(find("retry.mcpBudget").value,10000);
});

test("weekly work, entry rechecks and webhook redelivery have distinct add-on decisions",()=>{
    for(const [id,unit,value,file] of [
        ["addon.weeklyBuildAttempts","attempts",24,"examples/weekly-report/src/lib/store.ts"],
        ["addon.entryRechecks","requests",10,"examples/client-approval/src/handlers/webhooks.entries.ts"],
        ["addon.releaseOnRetry","enabled",true,"addon-sdk/src/clockify/clockify-webhook-idempotency.ts"],
    ]) {
        const p=data.policies.find(x=>x.id===id);
        assert.ok(p,id);
        assert.deepEqual([p.unit,p.value],[unit,value]);
        assert.ok(p.source.every(s=>s.repo==="A"));
        assert.ok(readsInFile(id,file) || !sourceText("A",file),id);
    }
    const release=data.policies.find(x=>x.id==="addon.releaseOnRetry");
    assert.deepEqual(release.respondsTo,["delivery.overlap"]);
    assert.ok(!release.respondsTo.includes("rate.addon.applied"));
});

test("model:check names the hand-kept policies and refuses any that spec/model/hand-kept.json does not justify",()=>{
    const allowed=JSON.parse(readFileSync(new URL("../../spec/model/hand-kept.json",import.meta.url),"utf8")).policies;
    const {handKept:kept}=handKept(data,sourceText,allowed);
    // Without the addon-ts-sdk checkout (CI checks out this repository only), a policy cited only there cannot be read.
    const readable=id=>data.policies.find(p=>p.id===id).source.some(s=>s.repo==="C" || sourceText("A",s.file)!==undefined);
    assert.deepEqual(kept,Object.keys(allowed).filter(readable).sort());
    assert.ok(kept.length<=4,"only structural rules stay hand-kept");
    const {[kept[0]]:_,...fewer}=allowed;
    assert.throws(()=>handKept(data,sourceText,fewer),/Hand-kept policy not generated from the model: /);
    assert.throws(()=>handKept(data,sourceText,{...allowed,"paging.walk":"stale"}),/every caller reads the model: paging\.walk/);
});

test("a caller counts as moved only when its anchored line reads that policy, not a sibling of the same family",()=>{
    const p=data.policies.find(x=>x.id==="paging.walk");
    const text="import { paging } from \"./generated/behavior-policy.js\";\nconst SIZE = paging.cap;\nconst WALK = paging.walk;\n";
    const at=line=>({repo:"C",file:"x.ts",hash:sourceHash(line)});
    assert.equal(readsGenerated(p,at("const SIZE = paging.cap;"),()=>text),false);
    assert.equal(readsGenerated(p,at("const WALK = paging.walk;"),()=>text),true);
    assert.equal(readsGenerated(p,at("const WALK = paging.walk;"),()=>text.replace("./generated/behavior-policy.js","./local.js")),false);
});

test("a citation finds its line by content: a move passes, a change, deletion or uncited copy fails naming the file",()=>{
    const {policies,index}=fixture();
    const check=text=>checkPolicyLinks({policies},index,()=>text);
    const base="// first line\nconst LIMIT = 100;\n";
    check(base);
    check("// moved\n\n\n// down\n    const LIMIT = 100;\n");
    assert.deepEqual(locateSources(policies[0],()=>"\n\n\nconst LIMIT = 100;\n").lines,[4],"the line number is derived");
    for(const [text,reason] of [
        ["// first line\nconst LIMIT = 101;\n",/source line changed or removed in C\/wrapper\/errors\.ts .*npm run model:cite -- C wrapper\/errors\.ts <line>/],
        ["// first line\n",/source line changed or removed in C\/wrapper\/errors\.ts/],
        [base+"const LIMIT = 100;\n",/cited 1× but found 2× in C\/wrapper\/errors\.ts .*lines 2, 3/],
        [null,/source file C\/wrapper\/errors\.ts is missing/],
    ])assert.throws(()=>check(text),reason);
    // Two citations of one text match two copies, each to its own derived line.
    const twice={...policies[0],source:[policies[0].source[0],policies[0].source[0]]};
    assert.deepEqual(locateSources(twice,()=>"const LIMIT = 100;\n\nconst LIMIT = 100;\n"),{lines:[1,3],problems:[]});
    assert.match(locateSources(twice,()=>base).problems[0],/cited 2× but found 1×/);
});

test("a kit file that is gone fails, and a run without the kit beside it counts the lines that it did not check",()=>{
    const {policies,index,read}=fixture();
    policies[0].source=[...policies[0].source,{repo:"A",file:"examples/gone/src/jobs.ts",hash:sourceHash("const SIZE = 200;")}];
    const check=kit=>checkPolicyLinks({policies},index,(repo,file)=>repo==="A"?kit:read(repo,file)).unread;
    assert.equal(check("const SIZE = 200;\n"),0);
    assert.throws(()=>check(null),/source file A\/examples\/gone\/src\/jobs\.ts is missing/);
    assert.equal(check(undefined),1);
    // The reader tells the two cases apart.
    assert.equal(source("C","wrapper/gone.ts"),null);
    assert.equal(source("A","examples/gone.ts"),existsSync(new URL("../../../addon-ts-sdk/",import.meta.url))?null:undefined);
});
