import assert from "node:assert/strict";
import test from "node:test";
import {validate} from "./schema.mjs";
import {checkPolicies,checkPolicyLinks,sourceHash} from "./policies.mjs";

function fixture(){
    const source=[{repo:"C",file:"wrapper/errors.ts",line:2,hash:sourceHash("  const LIMIT = 100; ")}];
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
    const replay={...base,unit:"methods",value:"reads-only",stage:"target",migration:"Remove write retries."};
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
        p=>p[0].source[0].line=1,p=>p[0].source[0].file="../private",
        p=>p[0].source[0].hash="a".repeat(64),p=>delete p[0].migration,p=>delete p[0].stage,p=>p[2].stage="target",
    ]) {
        const x=fixture();
        change(x.policies);
        assert.throws(()=>check(x),/policy|policies/i,String(change));
    }
});

import data from "../../spec/model/policies.json" with {type:"json"};
import shared from "../../spec/model/shared.json" with {type:"json"};

test("the published retry policies rest on unresolved write outcomes and preserve distinct matcher inputs",()=>{
    const ids=new Set(shared.claims.filter(c=>c.label==="unknown" && c.subject==="applied").map(c=>c.id));
    const find=id=>data.policies.find(p=>p.id===id);
    for(const id of ["retry.after429","addon.replayAfter429"]) {
        assert.ok(find(id).respondsTo.every(key=>ids.has(key)));
        assert.equal(find(id).value,"reads-only");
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
    for(const [id,file,line] of [
        ["retry.mcpInitial","mcp/src/rate-limit-budget.ts",79],
        ["addon.csvAttempts","examples/csv-time-import/src/handlers/jobs.import.ts",150],
        ["addon.csvTicks","examples/csv-time-import/src/handlers/jobs.import.ts",196],
        ["addon.jobRenewal","addon-sdk/src/jobs/runner.ts",164],
    ]) {
        assert.ok(find(id).source.some(s=>s.file===file && s.line===line),id);
    }
    assert.ok(find("retry.composedCap").source.some(s=>s.file==="wrapper/composed-fetch.ts" &&
        s.hash===sourceHash(": Math.min(hint * (1 + offset), maxDelayMs);")));
});

test("method eligibility distinguishes live clients, migration targets and explicit single sends",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    for(const id of ["retry.after429","addon.replayAfter429"])assert.equal(find(id).stage,"target");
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
    const index=new Map(shared.claims.map(claim=>[claim.id,{claim}]));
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
    assert.equal(find("paging.deliveryStart").value,0);
    assert.ok(!find("deadlines.read").usedBy.includes("CLI API"));
    assert.ok(find("paging.lookupSize").source.some(s=>s.file==="wrapper/internal/intent-lookup.ts"));
    assert.equal(find("addon.auditPrecedence").source.filter(s=>s.line===12).length,2);
});

test("the migration inventory cannot lose decisions, change their meaning or swap unrelated anchors",()=>{
    const index=new Map(shared.claims.map(claim=>[claim.id,{claim}]));
    const check=file=>checkPolicies(file,index);
    check(data);
    for(const change of [
        (p,all)=>all.splice(all.findIndex(x=>x.id==="deadlines.write"),1),
        p=>p("deadlines.read").unit="seconds",
        p=>p("addon.attempts").value=200,
        p=>p("deadlines.write").source=p("paging.cap").source,
        p=>p("paging.cap").value=0,
        p=>p("addon.jobLease").respondsTo=["rate.apiKey.message"],
        p=>p("errors.match").value.splice(2),
        p=>p("errors.match").value[0].pattern="^(?:Too many requests!|Rate exceeded)$",
        p=>p("errors.match").value[2].pattern=".+",
        p=>p("errors.match").value.reverse(),
        p=>p("retry.after429").migration="Leave it as is.",
    ]) {
        const copy=structuredClone(data);
        change(id=>copy.policies.find(p=>p.id===id),copy.policies);
        assert.throws(()=>check(copy),/policy|policies/i,String(change));
    }
    const followed=structuredClone(data);
    followed.policies.find(p=>p.id==="lag.notFoundPause").value=1234;
    assert.deepEqual(check(followed).changed,["lag.notFoundPause"],"every caller reads the generated policy");
});

import {readFileSync,existsSync} from "node:fs";

test("legacy numeric values are represented in the first source line or its unit conversion, until the caller reads the generated policy",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    let generated=0;
    for(const {id,source:[first],unit,value} of data.policies) {
        if(typeof value!=="number" && unit!=="statuses")continue;
        const dir=new URL(first.repo==="C"?"../../":"../../../addon-ts-sdk/",import.meta.url);
        if(first.repo==="A" && !existsSync(dir))continue;
        const text=readFileSync(new URL(first.file,dir),"utf8");
        const raw=text.split(/\r?\n/)[first.line-1];
        const key=id.slice(id.indexOf(".")+1);
        if(/generated\/behavior-policy|clockify115-sdk\/behavior["']|\/behavior\.js["']/.test(text) && new RegExp("\\b"+key+"\\b").test(raw)) {
            assert.doesNotMatch(raw,new RegExp("\\b"+value+"\\b"),id+" reads the policy and repeats no literal");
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
    const uses=(id,path,line)=>find(id)?.source.some(s=>s.file===path && s.line===line)??false;
    const emitter=readFileSync("scripts/sdk-codegen/emitter.mjs","utf8").split("\n");
    const outer=find("retry.composedInner").source.filter(s=>s.file==="scripts/sdk-codegen/emitter.mjs" &&
        emitter[s.line-1]?.includes("validateMaxRetries(requestOptions?.maxRetries ?? clientOptions.maxRetries"));
    assert.equal(outer.length,2);
    assert.ok(find("retry.optInMethods").usedBy.includes("plan transport"));
    assert.equal(find("retry.plan").value,0);
    const reapply=find("retry.planReapply429");
    assert.equal(reapply.value,false);
    assert.ok(uses(reapply.id,"wrapper/internal/plan-engine.ts",127));
    assert.ok(uses(reapply.id,"wrapper/internal/plan-journal.ts",122));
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
    for(const [policy,setting] of [[peer,"maxRetries"],[find("retry.optInMethods"),"retryMutationMethods"]]) {
        const source="scripts/sdk-codegen/emitter.mjs",lines=readFileSync(source,"utf8").split("\n");
        const cited=policy.source.filter(s=>s.repo==="C" && s.file===source &&
            lines[s.line-1]?.includes("requestOptions?."+setting+" ?? clientOptions."+setting));
        assert.equal(new Set(cited.map(s=>s.line)).size,2,policy.id);
    }
    assert.ok(guard.usedBy.includes("bridge guard"));
    assert.deepEqual(find("addon.waits").usedBy,guard.usedBy);
    assert.ok(find("addon.replayAfter429").usedBy.includes("bridge.client"));
});

test("method selection, body limits and interpretation of fractional waits have separate callers",()=>{
    const find=id=>data.policies.find(p=>p.id===id);
    assert.ok(find("retry.readMethods").source.some(s=>s.file==="mcp/src/rate-limit-budget.ts" && s.line===15));
    assert.equal(find("deadlines.refusal").value,65536);
    assert.equal(find("deadlines.mcpBoundedRefusal").value,false);
    assert.equal(find("retry.fractionalHint").value,true);
    assert.equal(find("addon.fractionalHint").value,false);
    assert.deepEqual(find("retry.fractionalHint").respondsTo,find("addon.fractionalHint").respondsTo);
});

test("running, recovery, app and entry-selection limits stay distinct from upstream page sizes",()=>{
    const check=(id,unit,value,file,line)=>{
        const p=data.policies.find(x=>x.id===id);
        assert.ok(p,id);
        assert.deepEqual([p.unit,p.value],[unit,value],id);
        assert.ok(p.source.some(s=>s.file===file && s.line===line),id);
        return p;
    };
    const timer=check("paging.running","rows",1,"wrapper/timer.ts",67);
    assert.ok(timer.source.some(s=>s.file==="cli/src/commands/status.ts" && s.line===86));
    const recover=check("paging.recoverRows","rows",100,"cli/src/commands/webhook-delivery.ts",36);
    assert.deepEqual(recover.respondsTo,[]);
    assert.equal(recover.localOnly,true);
    check("paging.reportApp","rows",50,"mcp/src/apps/report-app/paging.ts",1);
    const resolve="mcp/src/tools/workflows/resolve.ts";
    check("paging.fixSize","rows",200,resolve,417);
    check("paging.fixEntries","rows",10000,resolve,369);
    check("dates.fixOffset","milliseconds",50401000,resolve,368);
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
    for(const [id,unit,value,file,line] of [
        ["addon.weeklyBuildAttempts","attempts",24,"examples/weekly-report/src/lib/store.ts",123],
        ["addon.entryRechecks","requests",10,"examples/client-approval/src/handlers/webhooks.entries.ts",5],
        ["addon.releaseOnRetry","enabled",true,"addon-sdk/src/clockify/clockify-webhook-idempotency.ts",209],
    ]) {
        const p=data.policies.find(x=>x.id===id);
        assert.ok(p,id);
        assert.deepEqual([p.unit,p.value],[unit,value]);
        assert.ok(p.source.every(s=>s.repo==="A"));
        assert.ok(p.source.some(s=>s.file===file && s.line===line));
    }
    const release=data.policies.find(x=>x.id==="addon.releaseOnRetry");
    assert.deepEqual(release.respondsTo,["delivery.overlap"]);
    assert.ok(!release.respondsTo.includes("rate.addon.applied"));
});
