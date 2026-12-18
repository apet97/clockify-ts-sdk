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
    for (const $ref of ["#/not-found","#/a~2b","#/a~","#/toString","external.json#/T","#/a"]) {
        assert.throws(()=>reader.schema({$ref}),/reference/);
    }
    assert.throws(()=>reader.schema({contains:{type:"number"}}),/Unsupported.*contains/);
    assert.throws(()=>reader.schema({$ref:"#/b",type:"string"}),/reference/);
    assert.throws(()=>reader.schema({items:7}),/schema/);
});

test("a chained property reference retains its nullable flag and the location that set it",()=>{
    const doc={inner:{type:"number"},outer:{$ref:"#/inner",nullable:true}};
    const reader=new WireReader(doc);
    const value=reader.schema({$ref:"#/outer"});
    assert.deepEqual(value,{type:"number",nullable:true});
    assert.equal(reader.origin(value,"nullable"),"/outer/nullable");
    assert.deepEqual(reader.schema({$ref:"#/outer",nullable:false}),{type:"number"});
    doc.outer.nullable="true";
    assert.throws(()=>reader.schema({$ref:"#/outer"}),/nullable/);
});
test("reject malformed facets and composition lists",()=>{
    const reader=new WireReader({});
    for (const broken of [{type:["string","null"]},{type:"null"},{type:7},{minimum:"x"},{pattern:false},
        {minLength:-1},{maxItems:1.5},{multipleOf:0},{enum:[]},{allOf:[]},{required:[true]}]) {
        assert.throws(()=>reader.schema(broken),/schema/);
    }
});
test("sorting moves the pointer with each literal and alternative",()=>{
    const doc={oneOf:[{type:"string"},{type:"integer"}],enum:["b","a"],required:["z","a"]};
    const reader=new WireReader(doc);
    const value=reader.schema(doc);
    for(const key of ["oneOf","enum","required"]) {
        assert.equal(reader.origin(value[key],0),"/"+key+"/1");
        assert.equal(reader.origin(value[key],1),"/"+key+"/0");
    }
});
test("normalize every component in both captured contracts",async()=>{
    const {loadSpecFile,SPEC_PATHS}=await import("../official-openapi-report.mjs");
    for (const file of Object.values(SPEC_PATHS)) {
        const doc=loadSpecFile(file), reader=new WireReader(doc);
        assert.ok(Object.keys(doc.components.schemas).length>0);
        const project=doc.components.schemas.ProjectDtoV1 ?? doc.components.schemas.Project;
        assert.equal(reader.schema(project).properties.name.type,"string");
        for(const schema of Object.values(doc.components.schemas)) {
            assert.doesNotThrow(()=>JSON.stringify(reader.schema(schema)));
        }
    }
});

test("an explicit alias flag takes precedence, with a useful error for a malformed fragment",()=>{
    const reader=new WireReader({value:{type:"integer",nullable:true}});
    assert.deepEqual(reader.schema({$ref:"#/value",nullable:false}),{type:"integer"});
    assert.throws(()=>reader.schema({$ref:"#/bad%zz"}),/reference/);
});
