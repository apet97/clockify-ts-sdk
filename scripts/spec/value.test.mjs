import {test} from "node:test";
import assert from "node:assert/strict";
import { inspectValue } from "./value.mjs";
import { retained } from "../model/retained.mjs";

const view={mode:{},current:true,status:200,responseBody:"retained",requestBody:"retained"};
function measure(schema,value,options={}) {
    const facts=new Map();
    inspectValue(schema,value,{view,side:"response",...options},(wire,verdict,reason)=>{
        facts.set(wire,[verdict,reason]);
    });
    return facts;
}

test("a retained value distinguishes wire type from lost text",()=>{
    assert.deepEqual(measure({type:"integer"},"4").get("/type"),["violation","type"]);
    assert.equal(measure({type:"string"},"4").get("/type")[0],"valid");
    for(const value of ["Example","redacted","000000000000000000000005"]) {
        const result=measure({type:"string",enum:["a"],format:"email",minLength:21},value);
        assert.equal(result.get("/type")[0],"valid");
        for(const key of ["enum","format","minLength"]) assert.deepEqual(result.get("/"+key),["indeterminate","masked"]);
    }
    assert.equal(measure({type:"string",format:"date-time"},"2026-12-18").get("/format")[0],"violation");
    assert.equal(measure({type:"integer",format:"int64"},3).get("/format")[0],"valid");
    assert.equal(measure({type:"string",format:"mystery"},"a").get("/format")[0],"indeterminate");
});
test("required only means missing if this recording could show it",()=>{
    const schema={type:"object",required:["archived"]};
    assert.deepEqual(measure(schema,{}).get("/required"),["violation","missing-key"]);
    assert.equal(measure(schema,{}, {view:{...view,current:false}}).get("/required")[0],"indeterminate");
    assert.equal(measure({...schema,required:["dropped"]},{}).get("/required")[0],"indeterminate");
    assert.equal(measure({type:"object",additionalProperties:false},{archived:true}).get("/additionalProperties")[0],"violation");
});
test("a nested null and a recorded empty list have different meanings",()=>{
    const fields=nullable=>({type:"array",minItems:1,items:{type:"object",properties:{name:{type:"string",nullable}}}});
    assert.equal(measure(fields(false),[{name:null}]).get("/items/properties/name/nullable")[0],"violation");
    assert.equal(measure(fields(true),[{name:null}]).get("/items/properties/name/nullable")[0],"valid");
    assert.equal(measure(fields(false),[]).get("/minItems")[0],"violation");
    assert.equal(measure({uniqueItems:true},[{name:"Example"},{name:"Example"}]).get("/uniqueItems")[0],"indeterminate");
    assert.equal(measure({uniqueItems:true},[1,1]).get("/uniqueItems")[0],"violation");
});
test("compositions do not convert indeterminate alternatives into violations",()=>{
    const s={oneOf:[{enum:["yes"]},{type:"boolean"}]};
    assert.equal(measure(s,true).get("/oneOf")[0],"valid");
    assert.equal(measure(s,"redacted").get("/oneOf")[0],"indeterminate");
    assert.equal(measure(s,"no").get("/oneOf")[0],"violation");
    assert.equal(measure({allOf:[{type:"string"},{minLength:5}]},"a").get("/allOf")[0],"violation");
    const recursive={type:"object",properties:{next:{$cycle:1}}};
    assert.equal(measure(recursive,{next:{next:1}}).get("/type")[0],"violation");
});

test("a valid sibling cannot conceal a missing required key",()=>{
    const fields=[];
    inspectValue({required:["archived","name"],additionalProperties:false,properties:{name:{type:"string"}}},
        {name:"Example",billable:true},{view,side:"response"},(at,state,why,key)=>{if(key)fields.push([at,state,key])});
    assert.deepEqual(fields,[["/required","violation","archived"],["/required","valid","name"],
        ["/additionalProperties","violation","billable"]]);
});
test("recursive references count again at the original schema facet",()=>{
    const schema={type:"object",properties:{children:{type:"array",items:{$cycle:2}}}};
    const pointers=[];
    inspectValue(schema,{children:[{}]},{view,side:"response"},at=>pointers.push(at));
    assert.deepEqual(pointers,["/type","/properties/children/type","/type"]);
});
test("date-time checks the local date before applying a well-formed UTC offset",()=>{
    const check=value=>measure({type:"string",format:"date-time"},value).get("/format")[0];
    for(const time of ["2024-02-29T00:00:00.000001+05:45","2024-02-29t23:59:59.9-02:30","2024-03-01t01:00:00z"])
        assert.equal(check(time),"valid",time);
    for(const time of ["2023-02-29T01:00:00+01:00","2024-02-29T24:00:00Z","2024-02-29T00:00:00+24:00",
        "2024-02-29T00:00:00-00:60","2024-02-29T00:00:00+0100","2024-02-29T00:00:00"])
        assert.equal(check(time),"violation",time);
});

test("each format in the pinned normalized schemas has an explicit disposition",async()=>{
    const {wireForm}=await import("./wire-form.mjs");
    const {loadSpecFile,SPEC_PATHS}=await import("../official-openapi-report.mjs");
    const formats=new Set();
    function visit(node) {
        if(!node || typeof node!=="object")return;
        if(typeof node.format==="string")formats.add(node.format);
        if(typeof node.pattern==="string")assert.doesNotThrow(()=>new RegExp(node.pattern));
        for(const child of Object.values(node))visit(child);
    }
    for(const path of Object.values(SPEC_PATHS)) {
        const {operations}=wireForm(loadSpecFile(path));
        for(const {wire} of operations.values())visit(wire);
    }
    const values={int32:0,int64:1,double:1.5,date:"2026-12-18","date-time":"2026-12-18T01:23:45Z",
        uri:"https://example.org",byte:"QQ==",email:"a@example.org"};
    assert.deepEqual([...formats].sort(),[...Object.keys(values),"binary"].sort());
    for(const [format,value] of Object.entries(values))assert.equal(measure({format},value).get("/format")[0],"valid",format);
    assert.deepEqual(measure({format:"binary"},"a").get("/format"),["indeterminate","unsupported-format"]);
});

test("named reasons distinguish unconfirmed email and lost integer precision from invalid values",()=>{
    assert.deepEqual(measure({format:"email"},"nope").get("/format"),["indeterminate","unconfirmed-email"]);
    assert.deepEqual(measure({format:"int64"},1.5).get("/format"),["violation","format"]);
    assert.deepEqual(measure({format:"int64"},2**53).get("/format"),["indeterminate","unsafe-integer"]);
    const pattern="^#(?:[0-9a-fA-F]{6}){1}$";
    assert.equal(measure({pattern},"#00ccFF").get("/pattern")[0],"valid");
    assert.equal(measure({pattern},"#001").get("/pattern")[0],"violation");
});

test("a recursive composition cannot validate the same value against itself",async()=>{
    const {loadSpecFile,SPEC_PATHS}=await import("../official-openapi-report.mjs");
    const {WireReader}=await import("./schema.mjs");
    const official=loadSpecFile(SPEC_PATHS.official);
    const feature=new WireReader(official).schema(official.components.schemas.FeaturePlan);
    assert.deepEqual(measure(feature,"TRIAL").get("/oneOf"),["indeterminate","unresolved-alternative"]);
    assert.equal(measure(feature,"TRIAL").get("/type")[0],"violation");
    assert.equal(measure(feature,{}).get("/oneOf")[0],"indeterminate");
    for(const key of ["allOf","oneOf","not","anyOf"]) {
        const nested={oneOf:[{[key]:key==="not"?{$cycle:2}:[{$cycle:2}]}]};
        assert.equal(measure(nested,"value").get("/oneOf")[0],"indeterminate");
    }
});

test("a projected object, a masked array member and a projected custom null cannot decide an enum",()=>{
    for(const [value,choice,extra] of [
        [{name:"Example"},{name:"Jane"}],[{archived:true},{archived:true,unretained:"more"}],
        [["redacted"],["name"]],[[{name:"Example"}],[{name:"Jane"}]],
        [null,"yes",{path:["customFields",0]}],
    ])assert.equal(measure({enum:[choice]},value,extra).get("/enum")[0],"indeterminate");
    assert.equal(measure({enum:[[1,2]]},[1,2]).get("/enum")[0],"valid");
    assert.equal(measure({enum:[[1,2]]},[1,3]).get("/enum")[0],"violation");
});

import {projectEvidence} from "../../testkit/cassettes.mjs";

test("projected custom-field nulls retain array length but cannot decide equality",()=>{
    const {clean}=projectEvidence("aaaaaaaaaaaaaaaaaaaaaaaa");
    for(const field of ["customFields","customFieldValues"]) {
        const project=raw=>clean({[field]:raw})[field];
        const value=project(["a","b"]);
        assert.deepEqual(value,project(["a","a"]));
        const schema={type:"array",minItems:2,maxItems:1,uniqueItems:true,enum:[[null,null]]};
        const facts=measure(schema,value,{path:[field]});
        assert.equal(facts.get("/minItems")[0],"valid");
        assert.equal(facts.get("/maxItems")[0],"violation");
        for(const key of ["enum","uniqueItems"])assert.equal(facts.get("/"+key)[0],"indeterminate");
        const complete=measure(schema,[null,null],{path:["other"]});
        assert.equal(complete.get("/enum")[0],"valid");
        assert.equal(complete.get("/uniqueItems")[0],"violation");
    }
});

test("a new synthetic identifier remains masked past ordinal 9999",()=>{
    const {clean}=projectEvidence("aaaaaaaaaaaaaaaaaaaaaaaa");
    for(let i=2;i<=10000;i++) {
        const value=clean({id:i.toString(16).padStart(24,"0")}).id;
        if(i<9999)continue;
        assert.equal(value,String(i).padStart(24,"0"));
        const result=measure({type:"string",enum:["actual"],format:"date",pattern:"^A"},value);
        assert.equal(result.get("/type")[0],"valid");
        for(const key of ["enum","format","pattern"])assert.deepEqual(result.get("/"+key),["indeterminate","masked"]);
    }
});

test("redacted extended workspace settings lose their original JSON kind",async()=>{
    const {workspaceProjection}=await import("../live/capability-workspace.mjs");
    const {clean}=projectEvidence("aaaaaaaaaaaaaaaaaaaaaaaa");
    const options={view:{...view,mode:{fullWorkspace:true}}};
    for(const [key,type] of [["defaultBillableProjects","boolean"],["workCapacity","string"],["workingDays","array"]]) {
        const settings=workspaceProjection({forceProjects:false,[key]:null},clean);
        assert.equal(settings[key],"redacted");
        const facts=measure({type,nullable:true},settings[key],{...options,path:["workspaceSettings",key]});
        assert.deepEqual([...facts.values()],[["indeterminate","projected-setting"]]);
    }
    const regular=measure({type:"string"},"redacted",{...options,path:["name"]});
    assert.equal(regular.get("/type")[0],"valid");
    const retained=measure({type:"boolean"},false,{...options,path:["workspaceSettings","defaultBillableProjects"]});
    assert.equal(retained.get("/type")[0],"valid");
});

test("template probes retain empty entries but cannot prove that a required entries key was omitted",()=>{
    const options={view:{...view,mode:{extend:true}}};
    const schema={type:"object",required:["entries"]};
    assert.deepEqual(measure(schema,{},options).get("/required"),["indeterminate","incomplete-projection"]);
    assert.equal(measure(schema,{entries:[]},options).get("/required")[0],"valid");
    const nested={type:"array",items:schema};
    assert.equal(measure(nested,[{}],options).get("/items/required")[0],"indeterminate");
    const retained={...schema,required:["projectsAndTasks"]};
    assert.deepEqual(measure(retained,{},options).get("/required"),["violation","missing-key"]);
});

test("workspace expansion does not require audit settings to replace an invalid switch",async()=>{
    const {workspaceProjection}=await import("../live/capability-workspace.mjs");
    const {clean}=projectEvidence("aaaaaaaaaaaaaaaaaaaaaaaa");
    const project=defaultBillableProjects=>workspaceProjection({forceProjects:false,defaultBillableProjects},clean);
    assert.deepEqual(project(null),project(1));
    const path=["workspaceSettings","defaultBillableProjects"];
    const options={view:{...view,mode:{operationId:"getWorkspaceInfo",fullWorkspace:false}},path};
    const schema={type:"boolean",nullable:true};
    assert.deepEqual([...measure(schema,project(null).defaultBillableProjects,options).values()],[["indeterminate","projected-setting"]]);
    assert.equal(measure(schema,false,options).get("/type")[0],"valid");
    assert.equal(measure(schema,"redacted",{...options,side:"body"}).get("/type")[0],"violation");
    assert.equal(measure(schema,"redacted",{path}).get("/type")[0],"violation");
});

test("sorted workspace lists retain length and uniqueness but lose evidence of original order",()=>{
    const workspace={...view,mode:{operationId:"getWorkspaceInfo",fullWorkspace:false}};
    const paths=[["workingDays"],["adminOnlyPages"],["approvalSettings","approvalRoles"],["expenseApprovalSettings","approvalRoles"]];
    for(const suffix of paths) {
        const path=["workspaceSettings",...suffix];
        const schema={type:"array",enum:[["B","A"]],minItems:2,uniqueItems:true};
        const values=["A","B"];
        const result=measure(schema,values,{path,view:workspace});
        assert.equal(result.get("/enum")[0],"indeterminate");
        assert.equal(result.get("/minItems")[0],"valid");
        assert.equal(result.get("/uniqueItems")[0],"valid");
        const duplicate=measure(schema,["A","A"],{path,view:workspace});
        assert.equal(duplicate.get("/uniqueItems")[0],"violation");
        assert.equal(duplicate.get("/enum")[0],"violation");
        assert.equal(measure(schema,values,{path,view:workspace,side:"body"}).get("/enum")[0],"violation");
        assert.equal(measure(schema,values,{path}).get("/enum")[0],"violation");
        assert.equal(measure(schema,values,{path:["other",...suffix],view:workspace}).get("/enum")[0],"violation");
    }
});

test("a rounded expense cannot settle the published bound or exact-value facets",()=>{
    const cap=92233720368547760n;
    const parsed=x=>JSON.parse(String(x));
    const maximum=parsed(cap),rounded=parsed(cap+1n);
    assert.equal(BigInt(maximum),cap);
    assert.equal(rounded,maximum);
    assert.equal(parsed(cap-1n),maximum);
    const schema={type:"number",format:"double",maximum,minimum:0,multipleOf:16,enum:[maximum]};
    const facts=measure(schema,rounded,{side:"body"});
    for(const key of ["maximum","multipleOf","enum"])assert.deepEqual(facts.get("/"+key),["indeterminate","unsafe-integer"]);
    for(const key of ["type","format","minimum"])assert.equal(facts.get("/"+key)[0],"valid");
    assert.equal(measure(schema,parsed(cap-16n)).get("/maximum")[0],"valid");
    assert.equal(measure(schema,parsed(cap+16n)).get("/maximum")[0],"violation");
    assert.equal(measure(schema,parsed(cap+16n)).get("/enum")[0],"violation");
    const strict={type:"integer",maximum,exclusiveMaximum:true,minimum:maximum,exclusiveMinimum:true};
    for(const key of ["type","minimum","maximum","exclusiveMinimum","exclusiveMaximum"]) {
        assert.deepEqual(measure(strict,rounded).get("/"+key),["indeterminate","unsafe-integer"]);
    }
    const safe=Number.MAX_SAFE_INTEGER;
    assert.equal(measure({type:"integer",maximum:safe},safe).get("/maximum")[0],"valid");
    assert.equal(measure({type:"integer",maximum:safe},safe+1).get("/maximum")[0],"violation");
    assert.equal(measure({type:"integer",minimum:-maximum},-rounded).get("/minimum")[0],"indeterminate");
});

test("a repeated wide number cannot prove two wire values equal",()=>{
    const wide=Number.MAX_SAFE_INTEGER+1;
    const schema={type:"array",enum:[[wide,wide]],uniqueItems:true,minItems:2};
    const result=measure(schema,[wide,wide]);
    assert.equal(result.get("/enum")[0],"indeterminate");
    assert.equal(result.get("/uniqueItems")[0],"indeterminate");
    assert.equal(result.get("/minItems")[0],"valid");
    assert.equal(measure(schema,[wide,wide+2]).get("/uniqueItems")[0],"valid");
    assert.equal(measure(schema,[1,1,wide]).get("/uniqueItems")[0],"violation");
});

test("a required workspace extension needs the switch in the actual reply",()=>{
    function missing(workspaceSettings,key) {
        const record={feature:"capabilities",cassette:"capabilities-sweep-settings-123.json"};
        const run={recordedAt:"2026-12-16T00:00:00Z",settings:{full:{auditLogSettings:{},forceProjects:false}}};
        const row={status:200,role:"member",operationId:"getWorkspaceInfo",settings:"full",response:{workspaceSettings}};
        return measure({required:[key]},workspaceSettings,
            {view:retained({record,run,row}),path:["workspaceSettings"]}).get("/required");
    }
    assert.deepEqual(missing({},"defaultBillableProjects"),["indeterminate","incomplete-projection"]);
    assert.deepEqual(missing({forceProjects:false},"defaultBillableProjects"),["violation","missing-key"]);
    assert.deepEqual(missing({forceProjects:false,defaultBillableProjects:false},"defaultBillableProjects"),["valid","required"]);
    assert.deepEqual(missing({},"forceTags"),["violation","missing-key"]);
});
