import test from "node:test";
import assert from "node:assert/strict";
import {contextOf,settings,checkContext,applies} from "./context.mjs";
import {recordings} from "./recordings.mjs";

const settingsKey="profile-1";
const recorded={record:{pool:"derive",feature:"testkit",cassette:"example.json"},
    run:{recordedAt:"2026-12-17T00:00:00Z",settings:{[settingsKey]:{forceProjects:false,adminOnlyPages:["REPORTS"]}}},
    row:{operationId:"create",status:201,role:"member",settings:settingsKey,entity:{project:false},
        request:{query:{archived:"false"},body:{name:"Example",archived:false,items:[1],tags:null}}}};
test("match explicit settings, record state and retained request options without exposing an identifier",()=>{
    const known={environment:"production",role:"member",state:{project:false}};
    assert.deepEqual(contextOf(recorded),known);
    assert.equal(settings(recorded)["adminOnlyPages.REPORTS"],true);
    assert.equal(settings(recorded)["adminOnlyPages.TEAM"],false);
    const context={...known,settings:{forceProjects:false},request:{body:{
        name:{$type:"string"},items:{$len:1},tags:null,archived:false,id:{$exists:false}},query:{archived:"false"}}};
    checkContext(context,new Set(Object.keys(settings(recorded))));
    assert.ok(applies(context,recorded));
    for(const changed of [{role:"owner"},{state:{project:true}},{settings:{forceProjects:true}},{tokenType:"addon"},
        {request:{body:{name:"Example"}}},{request:{body:{name:{$len:7}}}},{request:{body:{items:{$len:2}}}},
        {request:{query:{archived:false}}},{request:{body:{archived:{$exists:false}}}}]) {
        assert.equal(applies(changed,recorded),false);
    }
    assert.equal(applies(context,{...recorded,run:{...recorded.run,recordedAt:"2026-01-01T00:00:00Z"}}),false);
});
test("a claim of the developer workspace's recordings does not carry the label of the other workspace",()=>{
    const developer={...recorded,run:{...recorded.run,environment:"developer"}};
    assert.equal(contextOf(developer).environment,"developer");
    assert.equal(applies({environment:"production"},developer),false);
    assert.throws(()=>contextOf({...developer,row:{...recorded.row,environment:"production"}}),/environment disagrees/);
});
test("reject identifiers, unknown settings, full vectors and unknown pattern operators",()=>{
    const names=new Set(["a","b"]);
    for(const bad of [{region:"profile-1"},{state:{mode:"profile-2"}},{settings:{a:"0".repeat(24)}}]) {
        assert.throws(()=>checkContext(bad,names),/identifier/);
    }
    assert.throws(()=>checkContext({settings:{x:1}},names),/Unknown setting/);
    assert.throws(()=>checkContext({settings:{a:1,b:false}},names),/vector/);
    assert.throws(()=>checkContext({request:{query:{}}},names),/Invalid context/);
    assert.throws(()=>checkContext({request:{body:{$code:"call"}}},names),/Invalid context/);
    checkContext({request:{body:false}},names);
    checkContext({state:{changes:["TAGS","PROJECTS"]}},names);
    assert.throws(()=>checkContext({state:{changes:["TAGS",false]}},names),/Invalid context/);
    assert.throws(()=>checkContext({state:{mode:["TAGS"]}},names),/Invalid context/);
    assert.throws(()=>settings({...recorded,run:{settings:{}}}),/Missing named/);
});
test("every distinct source context round-trips without a profile and every setting lookup resolves",()=>{
    const seen=new Set(),names=new Set();
    for(const obs of recordings().runs())for(const row of obs.run.rows) {
        const item={...obs,row},context=contextOf(item);
        for(const key of Object.keys(settings(item)))names.add(key);
        const id=JSON.stringify(context);
        if(!seen.has(id)) {
            checkContext(context,names);
            assert.ok(applies(context,item));
            seen.add(id);
        }
    }
    assert.ok(names.has("forceProjects"));
    assert.ok(seen.size>1);
});
test("a small source profile hidden in a larger registry is still a complete vector",()=>{
    const names=new Set(["a","b","c"]);
    const obs={...recorded,run:{settings:{[settingsKey]:{a:1,b:false}}}};
    assert.throws(()=>checkContext({settings:{a:1,b:false}},names,obs),/vector/);
    checkContext({settings:{a:1}},names,obs);
    assert.throws(()=>settings({...obs,run:{}}),/Missing named/);
    assert.throws(()=>contextOf({...obs,row:{environment:"developer"}}),/environment/);
    for(const mode of ["x_"+"a".repeat(24),"6241736b-bc72-4151-850b-38257ef7141b"]) {
        assert.throws(()=>checkContext({state:{mode}},names),/identifier/);
    }
});
test("multi-type change-feed selectors are ordered",()=>{
    const obs={...recorded,row:{...recorded.row,entity:{changes:["TAGS","PROJECTS"]}}};
    assert.ok(applies({state:{changes:["TAGS","PROJECTS"]}},obs));
    assert.ok(!applies({state:{changes:["PROJECTS","TAGS"]}},obs));
    assert.ok(!applies({state:{changes:"TAGS"}},obs));
});
test("context values cannot smuggle a profile selector",()=>{
    const keys=["profileA","profileId","profile.123","profile abc","cccc11111111","profile/123","profile123","profile=7","x-cccc11111111"];
    for(const key of keys)assert.throws(()=>checkContext({state:{mode:key}},new Set()),/identifier/);
});

test("a projected custom-field null proves the key was supplied, not its value or JSON kind",async()=>{
    const {projectEvidence}=await import("../../testkit/cassettes.mjs");
    const {clean}=projectEvidence("000000000000000000000001");
    for(const key of ["customFields","customFieldValues"]) {
        function matches(original,pattern) {
            const body=clean({[key]:original});
            const context={request:{body:{[key]:pattern}}};
            checkContext(context,new Set());
            return applies(context,{...recorded,row:{...recorded.row,request:{body}}});
        }
        for(const original of [null,"text",0,false,{}]) {
            assert.deepEqual(clean({[key]:original}),{[key]:null});
            assert.equal(matches(original,{$exists:true}),true);
            assert.equal(matches(original,{$exists:false}),false);
            assert.equal(matches(original,null),false);
            assert.equal(matches(original,{$type:"null"}),false);
        }
        assert.ok(matches([],{$type:"array"}));
        assert.ok(matches([null,{}],{$len:2}));
    }
    assert.ok(applies({request:{body:{tags:null}}},recorded));
    assert.ok(applies({request:{body:{tags:{$type:"null"}}}},recorded));
});

test("a redaction marker is not a retained setting value",()=>{
    const item={...recorded,run:{settings:{[settingsKey]:{forceProjects:"redacted"}}}};
    assert.equal(applies({settings:{forceProjects:"redacted"}},item),false);
});
