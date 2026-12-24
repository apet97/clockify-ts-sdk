import assert from "node:assert/strict";
import test from "node:test";
import { validate, families } from "./schema.mjs";
const seen={kind:"recording",rows:["spec/evidence/cassettes/elevation/sample.json#rows/4"]};
const outcome={id:"projects.errors.role",family:"errors",statement:"The member's request was refused.",
    context:{role:"member",settings:{onlyAdminsCreateProject:true}},label:"observed",
    evidence:[seen],value:{status:403,code:501}};
const valid = x=>assert.doesNotThrow(()=>validate("claim",x));
const invalid = x=>assert.throws(()=>validate("claim",x),/Invalid claim/);

test("closed evidence labels and strict claim shapes, including unknown",()=>{
    valid(outcome);
    const {value,label,...bare}=outcome;
    valid({...bare,label:"unknown",evidence:[],wanted:"Repeat on the same plan."});
    for(const broken of [bare,{...outcome,label:"reported"},{...outcome,label:"unknown"},
        {...outcome,evidence:[]},{...outcome,response:{id:5}},{...outcome,value:{status:"403"}},
        {...outcome,context:{role:"administrator"}},{...outcome,context:{settings:"unstructured"}},
        {...outcome,value:{status:403,body:{code:501}}}]) invalid(broken);
});
test("facts are typed per family, with no executable rules",()=>{
    const values={
        effect:{rule:"echo",from:"body.name",to:"name"},
        clears:{field:"billable",onOmit:"reset",to:false},
        lag:{read:"list",symptom:"missing-from-list",seenUpToMs:800},
        pageSize:{largestAccepted:200},
        errors:{status:403,code:501},
        nullability:{field:"items[].amount",nullable:"yes"},
        repeatSafe:{repeat:"unsafe"},
    };
    assert.deepEqual([...families].sort(),Object.keys(values).sort());
    for (const [family,value] of Object.entries(values)) {
        valid({...outcome,family,value});
        invalid({...outcome,family,value:{...value,script:"() => true"}});
    }
    for(const [family,value] of [["repeatSafe",{repeat:"safe-after-verified-429"}],
        ["effect",{rule:"echo",from:"body.id"}],["effect",{rule:"aggregate",formula:"eval",to:"net"}],
        ["nullability",{field:"x",presence:"sometimes"}],["clears",{field:"name",onOmit:"reset"}]]) invalid({...outcome,family,value});
});

test("claim conflicts keep both values, and an inferred claim needs a parent and a named rule",()=>{
    const {value,...bare}=outcome;
    const conflict=[{value,evidence:[seen]},{value:{status:400},evidence:[seen]}];
    valid({...bare,conflict,evidence:[]});
    invalid({...outcome,conflict});
    invalid({...bare,conflict:[...conflict,{value:{repeat:"unsafe"},evidence:[seen]}]});
    const inferred={...outcome,label:"inferred",rule:"same-route-family",derivedFrom:["projects.read"]};
    valid(inferred);
    invalid({...inferred,rule:"guess"});
    invalid({...inferred,derivedFrom:[]});
});

test("all eight fill and selection rules have distinct, closed values",()=>{
    for (const value of [
        {rule:"echo",from:"query.name",to:"name"},
        {rule:"default",to:"archived",default:false},
        {rule:"fromContext",from:"caller",field:"id",to:"userId"},
        {rule:"generated",to:"id"},
        {rule:"filter",option:"name",field:"name",match:"contains"},
        {rule:"order",field:"name",defined:false},
        {rule:"unique",field:"name",scope:"workspace"},
        {rule:"aggregate",to:"amount",formula:"sumRoundedEntries"},
    ]) {
        const claim={...outcome,family:"effect",value};
        valid(claim);
        invalid({...claim,value:{...value,other:1}});
    }
    invalid({...outcome,context:{role:"owner",state:{undocumentedSelector:true}}});
    invalid({...outcome,context:{request:{query:{name:{$eval:"script"}}}}});
});

test("conditions, split outcomes and alternative evidence have bounded shapes",()=>{
    for(const [family,value] of [
        ["effect",{kind:"create",returns:"new-id"}],["effect",{kind:"note",pattern:{status:200}}],
        ...["clears","lag","pageSize"].map(f=>[f,{applicable:false}]),
        ["errors",{template:"Missing {field}"}],["errors",{bodyCode:"number"}],["errors",{applied:"no"}],
        ["errors",{limit:50,seconds:1,scope:"addon-workspace"}],
        ["nullability",{field:"title",presence:"sometimes",when:{request:{query:{show:true}}}}],
    ]) {
        valid({...outcome,family,value});
        invalid({...outcome,family,value:{...value,script:"eval"}});
    }
    for(const value of [{method:"GET"},{header:"anything"},{idPattern:".*"}]) invalid({...outcome,family:"effect",value});
    invalid({...outcome,family:"nullability",value:{field:"title",presence:"sometimes",when:{request:{}}}});
    for(const item of [
        {kind:"document",source:"openapi",pointer:"/info",quote:"example"},
        {kind:"page",url:"https://clockify.me/help/administration/api-webhook-settings",date:"2026-12-24",quote:"example"},
        {kind:"scan",operation:"getProjects"},{kind:"report",source:"review",date:"2026-12-11",detail:"Not reproduced."},
        {kind:"recording",rows:["wrapper/tests/fixtures/webhook-events/new-time-entry.json#rows/0"]},
    ]) {
        valid({...outcome,evidence:[item]});
        invalid({...outcome,evidence:[{...item,body:{}}]});
    }
    for (const path of ["/foo","spec/evidence/../foo","spec/evidence//foo","files/other"]) {
        invalid({...outcome,evidence:[{kind:"recording",rows:[path+".json#rows/1"]}]});
    }
});

test("request query selectors need keys and diagnostics name the broken field",()=>{
    assert.throws(()=>validate("claim",{...outcome,context:{request:{query:42}}}),/\/context\/request\/query/);
    assert.throws(()=>validate("claim",{...outcome,value:{status:"403"}}),/\/value\/status/);
});
test("model file types constrain family placement and the resource stores references only",()=>{
    const claims=Object.fromEntries(families.map(family=>[family,[{
        id:"p."+family,family,label:"unknown",context:{},evidence:[],statement:"Awaiting evidence.",
    }]]));
    const op={operationId:"getProjects",official:{operationId:"get",method:"GET",path:"/v1/p",pointer:"/paths/~1v1~1p/get"},
        action:"projects.list",claims};
    validate("operation",op);
    assert.throws(()=>validate("operation",{...op,claims:{...claims,lag:[]}}),/lag/);
    assert.throws(()=>validate("operation",{...op,claims:{...claims,lag:[outcome]}}),/lag/);
    validate("derived",{operationId:op.operationId,claims:[]});
    validate("shared",{claims:[outcome]});
    const r={resource:"project",operations:{create:"post",get:"get",list:"list",update:"put",delete:"delete"},
        identity:["id"],match:["name"],search:{operation:"list",filters:["nameFilter"]},
        generated:["id"],omission:["billable"],rates:["unknownRates"],applied:["unknownApplied"],
        limitations:{match:"Confirm by ID.",search:"Scan every page.",applied:"Do not resend.",changes:"Check the holder."}};
    validate("resource",r);
    assert.throws(()=>validate("resource",{...r,search:{operation:"list",filters:[{field:"name"}]}}),/filters/);
});
test("policies use typed choices, with reads-only replay and message samples",()=>{
    const p={source:[{repo:"A",file:"src/guard.ts",hash:"0".repeat(64)}],value:"reads-only",unit:"methods",
        usedBy:["jobs"],respondsTo:["rate.applied"],reason:"Avoid duplicate writes."};
    for(const id of ["retry.after429","addon.replayAfter429"]) {
        validate("policies",{policies:[{id,...p}]});
        // A citation holds no line number: lines are derived from the cited text.
        assert.throws(()=>validate("policy",{id,...p,source:[{...p.source[0],line:14}]}),/additional properties/);
        for (const value of ["all","none",true]) assert.throws(()=>validate("policy",{id,...p,value}),/Invalid policy/);
    }
    const match={...p,id:"errors.match",value:[{id:"limit",input:"ownMessage",source:0,statuses:[429],pattern:"Too many requests",flags:"",sample:"Too many requests",claim:"rate.msg"}],unit:"matches"};
    validate("policy",match);
    assert.throws(()=>validate("policy",{...match,value:[{pattern:"test"}]}),/Invalid policy/);
    assert.throws(()=>validate("policy",{...p,id:"paging.limit",unit:"rows",value:-2}),/Invalid policy/);
    const source={id:"api",url:"https://docs.clockify.me/openapi.json",captured:"2026-12-18",file:"spec/official/api.yaml",sha256:"0".repeat(64)};
    validate("sources",{sources:[source]});
    assert.throws(()=>validate("sources",{sources:[{...source,file:"docs/self.md"}]}),/file/);
});
