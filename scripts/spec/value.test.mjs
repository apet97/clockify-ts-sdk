import {test} from "node:test";
import assert from "node:assert/strict";
import { inspectValue } from "./value.mjs";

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
    assert.equal(measure(recursive,{next:{next:1}}).get("/properties/next/properties/next/type")[0],"violation");
});
