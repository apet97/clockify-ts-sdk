import test from "node:test";
import assert from "node:assert/strict";
import { inventory } from "./decompose.mjs";

function document() {
    const doc={openapi:"3.0.1",components:{schemas:{Result:{type:"object",
        properties:{name:{type:"string"},id:{type:"string"}}}}},paths:{}};
    for (const id of ["a","b"]) {
        doc.paths["/"+id]={get:{operationId:id,responses:{"200":{content:{
            "application/json":{schema:{$ref:"#/components/schemas/Result"}},
        }}}}};
    }
    return doc;
}
test("a shared pointer is counted once and retains both local variants and exact use sites",()=>{
    const source=document(),local=document();
    local.components.schemas.Result.properties.name.nullable=true;
    const response=local.paths["/b"].get.responses["200"].content["application/json"];
    response.schema=structuredClone(source.components.schemas.Result);
    response.schema.properties.name.nullable=true;
    response.schema.properties.name.type="number";
    const {differences}=inventory(source,local);
    assert.deepEqual(differences.map(d=>d.pointer),[
        "/components/schemas/Result/properties/name/nullable",
        "/components/schemas/Result/properties/name/type",
    ]);
    assert.deepEqual(differences[0].uses.map(x=>x.operation),["a","b"]);
    assert.deepEqual(differences[1].uses.map(x=>x.operation),["b"]);
    assert.equal(differences[1].uses[0].corrected,"/paths/~1b/get/responses/200/content/application~1json/schema/properties/name/type");
});
test("absent parameters use appended array slots and an equal document produces no changes",()=>{
    const source=document(),local=document();
    assert.deepEqual(inventory(source,local).differences,[]);
    local.paths["/a"].get.parameters=["name","query"].map(name=>({in:"query",name,schema:{type:"string"}}));
    assert.deepEqual(inventory(source,local).differences.map(d=>d.pointer),[
        "/paths/~1a/get/parameters/0","/paths/~1a/get/parameters/1",
    ]);
});
