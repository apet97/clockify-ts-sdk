import test from "node:test";
import assert from "node:assert/strict";
import { WireReader } from "./schema.mjs";

function family(id) {
    const link = { $ref: "#/components/schemas/"+id };
    const item = { type:"object", required:["description","type"], properties:{
        description:{type:"string",description:"Prose in "+id},
        type:{type:"string",enum:["a","b"]},
        items:{type:"array",items:link},
    } };
    const reader = new WireReader({components:{schemas:{[id]:item}}});
    return {reader,link,item};
}

test("recursive names and prose have no effect, while real properties keep source pointers",()=>{
    const a=family("Category"), b=family("Group");
    b.item.required.reverse();
    b.item.properties.type.enum.reverse();
    const shape=a.reader.schema(a.link);
    assert.deepEqual(shape,b.reader.schema(b.link));
    assert.equal(a.reader.origin(shape.properties.description,"type"),"/components/schemas/Category/properties/description/type");
    assert.deepEqual(shape.properties.items.items,{$cycle:2});
    b.item.properties.description.type="integer";
    assert.notDeepEqual(shape,b.reader.schema(b.link));
});

test("schema values, referenced property pointers and copied siblings survive normalization",()=>{
    const reader=new WireReader({components:{schemas:{"unit/size~":{type:"integer",minimum:0}}}});
    const nullable=reader.schema({$ref:"#/components/schemas/unit~1size~0",nullable:true});
    assert.deepEqual(nullable,{type:"integer",minimum:0,nullable:true});
    assert.equal(reader.origin(nullable,"minimum"),"/components/schemas/unit~1size~0/minimum");
    assert.deepEqual(reader.schema({enum:[1,"1",false],default:null}).default,null);
    assert.deepEqual(reader.schema({allOf:[{type:"object",additionalProperties:false}]}),
        {allOf:[{type:"object",additionalProperties:false}]});
});

test("refuse broken, external, unproductive references and unhandled constraints",()=>{
    const reader=new WireReader({a:{$ref:"#/b"},b:{$ref:"#/a"}});
    for (const $ref of ["#/not-found","#/toString","external.json#/T","#/a"]) {
        assert.throws(()=>reader.schema({$ref}),/reference/);
    }
    assert.throws(()=>reader.schema({contains:{type:"number"}}),/Unsupported.*contains/);
    assert.throws(()=>reader.schema({$ref:"#/b",type:"string"}),/reference/);
    assert.throws(()=>reader.schema({items:7}),/schema/);
});
