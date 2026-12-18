import assert from "node:assert/strict";
import test from "node:test";
import { graph } from "./graph.mjs";

const record={kind:"recording",rows:["spec/evidence/sample.json#rows/1"]};
const base={id:"effect",label:"observed",family:"effect",value:{kind:"read"},statement:"Read.",context:{},evidence:[record]};
const unknown={id:"unknown",label:"unknown",family:"lag",statement:"Unmeasured.",context:{},evidence:[]};
const repeat={...base,id:"repeat",label:"inferred",family:"repeatSafe",rule:"http-method",value:{repeat:"safe"},
    derivedFrom:["effect"],evidence:[]};
const get={operationId:"get",official:{method:"GET",path:"/projects/{projectId}"}};
const check=(claims,op=get)=>graph(claims.map(claim=>({claim,op})),new Set(["forceTasks"]));

test("every parent exists, reaches evidence and terminates, including of links",()=>{
    check([repeat,base]);
    assert.throws(()=>check([repeat]),/Missing.*effect/);
    assert.throws(()=>check([base,base]),/Duplicate/);
    assert.throws(()=>check([repeat,{...unknown,id:"effect"}]),/unknown parent/);
    assert.throws(()=>check([repeat,{...repeat,id:"effect",derivedFrom:["repeat"]}]),/cycle/);
    assert.throws(()=>check([{...unknown,of:"other"},{...unknown,id:"other",of:"unknown"}]),/cycle/);
});
test("method-based repeats apply only to reads and route analogies require a common collection",()=>{
    assert.throws(()=>check([base,repeat],{...get,official:{...get.official,method:"POST"}}),/http-method/);
    assert.throws(()=>check([{...base,value:{kind:"create"}},repeat]),/http-method/);
    const same={...repeat,id:"related",rule:"same-route-family",derivedFrom:["repeat"]};
    const run=path=>graph([{op:get,claim:base},{op:get,claim:repeat},
        {op:{operationId:"list",official:{method:"GET",path}},claim:same}],new Set());
    run("/projects");
    for(const path of ["/clients","/projects/{id}/tasks"])assert.throws(()=>run(path),/route/);
    check([base,{...repeat,family:"lag",rule:"not-applicable",value:{applicable:false}}]);
});
test("inference cannot supply an unsupported message, applied state or absence",()=>{
    const cause={...repeat,family:"errors",value:{cause:"missing-scope"},rule:"message-text"};
    assert.throws(()=>check([base,cause]),/message-text/);
    const status={...base,family:"errors",value:{status:403},subject:"outcome"};
    assert.throws(()=>check([status,{...base,id:"child",family:"errors",of:"effect",value:{applied:"no"}}]),/applied/);
    assert.throws(()=>check([status,{...repeat,family:"errors",of:"effect",rule:"no-counter-example",value:{applied:"no"}}]),/scan/);
    assert.throws(()=>check([status,{...status,id:"m",subject:"message",value:{template:"busy"}}]),/of/);
    assert.throws(()=>check([{...base,evidence:[{kind:"document",source:"rest",pointer:"/a",quote:"test"}]}]),/recording/);
});
test("inconsistent subjects, conflict membership and hidden profiles fail before scoring",()=>{
    assert.throws(()=>check([{...unknown,context:{state:{subject:"profile-2"}}}]),/identifier/);
    const {value,...seen}=base;
    const conflict=[{value,evidence:[record]},{value,evidence:[record]}];
    assert.throws(()=>check([{...seen,conflict}]),/Repeated alternative/);
    assert.throws(()=>check([{...base,family:"nullability",subject:"presence",field:"x",value:{presence:"always",field:"y"}}]),/field/);
    assert.throws(()=>check([{...base,family:"nullability",value:{presence:"always",field:"x"}}]),/universal/);
});
test("a shared family cannot carry safety from a GET to a write or into another operation's scan",()=>{
    const post={operationId:"add",official:{method:"POST",path:"/projects"}};
    const related={...repeat,id:"copy",rule:"same-route-family",derivedFrom:["repeat"]};
    assert.throws(()=>graph([{claim:base,op:get},{claim:repeat,op:get},{claim:related,op:post}],new Set()),/route/);
    const negative={...repeat,family:"nullability",rule:"no-counter-example",value:{field:"id",presence:"always"},
        evidence:[{kind:"scan",operation:"add",field:"id"}]};
    assert.throws(()=>graph([{claim:base,op:get},{claim:negative,op:post}],new Set()),/scan/);
    assert.throws(()=>check([{...base,family:"errors",value:{status:403},subject:"message"}]),/subject/);
    const {value,...rest}=base;
    const actual=[{value:{kind:"read"},evidence:[record]},{value:{kind:"create"},evidence:[record]}];
    assert.throws(()=>check([{...rest,conflict:actual,evidence:[]}]),/citation/);
});

test("provenance cannot attach a field rule to an unrelated fact or an applied state to another token",()=>{
    const echo={...base,id:"mapped",subject:"echo",value:{rule:"echo",from:"body.name",to:"name"}};
    const sibling={...unknown,id:"clientId",family:"effect",field:"clientId",subject:"echo"};
    assert.throws(()=>check([{...echo,of:sibling.id},sibling]),/of reference/);
    assert.throws(()=>check([{...echo,family:"clears",value:{field:"billable",onOmit:"reset",to:false}}]),/subject/);
    assert.throws(()=>check([{...echo,subject:"filter"}]),/subject/);
    const status={...base,id:"out",family:"errors",subject:"outcome",context:{tokenType:"apiKey"},value:{status:403,code:501}};
    const applied={...repeat,family:"errors",subject:"applied",context:status.context,of:status.id,
        rule:"no-counter-example",value:{applied:"no"},derivedFrom:["out"],evidence:[record,{kind:"scan",operation:"get"}]};
    check([status,applied]);
    assert.throws(()=>check([status,{...applied,context:{tokenType:"addon"}}]),/of reference/);
    assert.throws(()=>check([base,status,{...applied,derivedFrom:["effect"]}]),/outcome/);
    assert.throws(()=>check([{...status,value:{status:200}},applied]),/outcome/);
    assert.throws(()=>graph([{claim:status},{claim:applied,op:get}],new Set()),/of reference/);
});
test("unknown metadata, not just settings, must be free of opaque profile identifiers",()=>{
    const opaque="profile-0123456789abcdef";
    for(const key of ["statement","wanted","field","id"]) {
        assert.throws(()=>check([{...unknown,[key]:opaque}]),/profile|identifier/i,key);
    }
    check([{...unknown,id:"debt.profile-404"}]);
    check([{...base,evidence:[{...record,rows:["spec/evidence/profile-field-example.json#rows/4"]}]}]);
});

test("unresolved messages and applied states still belong to an outcome",()=>{
    const outcome={...unknown,id:"refusal",family:"errors",subject:"outcome"};
    for(const subject of ["applied","message"]) {
        const part={...unknown,id:"uncertain",family:"errors",subject};
        check([outcome,{...part,of:outcome.id}]);
        assert.throws(()=>check([outcome,part]),/Missing of reference/,subject);
    }
});

test("a code subject identifies an error code or its body type, never just a status",()=>{
    const code={...base,family:"errors",subject:"code"};
    for(const value of [{code:501},{code:null},{bodyCode:"number"}])check([{...code,value}]);
    for(const value of [{status:403},{cause:"missing-scope"}]) {
        assert.throws(()=>check([{...code,value}]),/Incorrect subject/);
    }
});
