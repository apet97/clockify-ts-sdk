import assert from "node:assert/strict";
import { test } from "node:test";
import { applyRefinements, diffRefinements, digest } from "./refinements.mjs";
import { markConstants } from "./sdk-spec.mjs";

const base={components:{schemas:{Entry:{type:"object",properties:{billable:{type:"boolean"},id:{type:"string",default:null}}}}},
    paths:{"/a":{get:{parameters:[{name:"x",in:"query"}]}}}};
const target={paths:{"/a":{get:{parameters:[{name:"x",in:"query"},{name:"y",in:"query"}]}}},
    components:{schemas:{Entry:{type:"object",properties:{id:{type:"string",minLength:1},billable:{type:"boolean"}}},Extra:{type:"string"}}}};

test("refinements reproduce the target, key order included", () => {
    const ops=diffRefinements(base,target);
    const out=applyRefinements(base,ops);
    assert.deepEqual(out,target);
    assert.equal(JSON.stringify(out),JSON.stringify(target));
    assert.ok(ops.some(o=>o.op==="order" && o.path===""));
    assert.ok(!ops.some(o=>o.path.includes("billable")),"an unrefined field is left to the model");
    assert.deepEqual(diffRefinements(target,target),[]);
});

test("a model change under an unrefined field flows through", () => {
    const ops=diffRefinements(base,target);
    const moved=structuredClone(base);
    moved.components.schemas.Entry.properties.billable.type="string";
    assert.equal(applyRefinements(moved,ops).components.schemas.Entry.properties.billable.type,"string");
});

test("a model change under a refined value stops generation", () => {
    const ops=diffRefinements(base,target);
    const moved=structuredClone(base);
    moved.components.schemas.Entry.properties.id.default="x";
    assert.throws(()=>applyRefinements(moved,ops),/model changed the value at \/components\/schemas\/Entry\/properties\/id\/default/);
    const added=structuredClone(base);
    added.components.schemas.Extra={type:"integer"};
    assert.throws(()=>applyRefinements(added,ops),/the model now has a value there/);
});

test("malformed refinements are refused", () => {
    assert.throws(()=>applyRefinements(base,[{op:"move",path:"/paths"}]),/malformed/);
    assert.throws(()=>applyRefinements(base,[{op:"replace",path:"/nope/x",was:digest(1),value:2}]),/nothing at/);
});

test("constants mark a named enum and refuse an unknown schema", () => {
    const doc={components:{schemas:{Kind:{type:"string",enum:["A"]}}}};
    assert.equal(markConstants(doc,{constants:{Kind:"KINDS"}}).components.schemas.Kind["x-clockify-sdk-constant"],"KINDS");
    assert.throws(()=>markConstants(doc,{constants:{Missing:"MISSING"}}),/no schema Missing/);
});
