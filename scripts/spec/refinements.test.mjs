import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { applyRefinements, correctionOverrides, diffRefinements, digest, keepReasons, overrideFindings, readRefinements, REFINEMENTS, refinementsFrom, SDK_SPEC } from "./refinements.mjs";
import { applyPatch } from "./patch.mjs";
import { markConstants } from "./sdk-spec.mjs";
import { ROOT } from "../official-openapi-report.mjs";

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

// A correction makes Entry.end nullable; the SDK document either follows it,
// drops it in place, or serves the place from its own schema.
const ENTRY="/components/schemas/Entry/properties/end";
const capture={openapi:"3.0.3",info:{title:"t",version:"1"},
    paths:{"/v1/e":{get:{operationId:"getE",responses:{"200":{description:"OK",
        content:{"application/json":{schema:{$ref:"#/components/schemas/Entry"}}}}}}}},
    components:{schemas:{Entry:{type:"object",properties:{end:{type:"string"},id:{type:"string"}}}}}};
const correction={id:"entry-end-nullable",patch:[{op:"test",path:ENTRY,value:{type:"string"}},{op:"add",path:ENTRY+"/nullable",value:true}]};
const proposal=applyPatch(capture,correction.patch);
const overridesOf=doc=>correctionOverrides({capture,proposal,corrections:[correction],base:proposal,doc});
const ids=new Set([correction.id]);
const justification={overrides:[correction.id],reason:"Never null for this caller.",
    evidence:[{kind:"recording",operation:"getE",wire:"/responses/200/content/application~1json/schema/properties/end",rows:["cassette.json#rows/1"]}]};

test("an SDK document that follows the correction has no override", () => {
    const refinements=diffRefinements(proposal,structuredClone(proposal));
    assert.deepEqual(overridesOf(applyRefinements(proposal,refinements)),[]);
});

test("a refinement that drops a corrected nullable is refused without reason and evidence", () => {
    const target=structuredClone(proposal);
    delete target.components.schemas.Entry.properties.end.nullable;
    const refinements=diffRefinements(proposal,target);
    const overrides=overridesOf(applyRefinements(proposal,refinements));
    assert.equal(overrides.length,1);
    assert.equal(overrides[0].correction,"entry-end-nullable");
    assert.equal(overrides[0].target,ENTRY+"/nullable");
    const refused=overrideFindings({overrides,refinements,correctionIds:ids});
    assert.equal(refused.length,1);
    assert.match(refused[0],/overrides getE .*end\/nullable \(correction entry-end-nullable\).*gives no `reason`, cites no `evidence`/);
    const kept=refinements.map(r=>({...r,...justification}));
    assert.deepEqual(overrideFindings({overrides,refinements:kept,correctionIds:ids}),[]);
    assert.match(overrideFindings({overrides,refinements:kept.map(r=>({...r,evidence:[{kind:"recording",operation:"getE"}]})),correctionIds:ids})[0],
        /needs operation, wire and rows/);
    assert.match(overrideFindings({overrides,refinements:kept,correctionIds:new Set()}).join(),/unknown correction entry-end-nullable/);
});

test("serving a corrected place from another schema is an override too", () => {
    const target=structuredClone(proposal);
    target.components.schemas.Mine={type:"object",properties:{end:{type:"string"},id:{type:"string"}}};
    target.paths["/v1/e"].get.responses["200"].content["application/json"].schema.$ref="#/components/schemas/Mine";
    const refinements=diffRefinements(proposal,target);
    const overrides=overridesOf(applyRefinements(proposal,refinements));
    assert.equal(overrides.length,1);
    assert.equal(overrides[0].target,"/components/schemas/Mine/properties/end/nullable");
    assert.equal(overrideFindings({overrides,refinements,correctionIds:ids}).length>=1,true);
});

test("a field the SDK does not publish at all is not a contradiction", () => {
    const target=structuredClone(proposal);
    delete target.components.schemas.Entry.properties.end;
    const refinements=diffRefinements(proposal,target);
    assert.deepEqual(overridesOf(applyRefinements(proposal,refinements)),[]);
});

test("written back from the generated document, the refinements are the same, with each reason", () => {
    const written = refinementsFrom(ROOT + "/" + SDK_SPEC);
    assert.deepEqual([written.dropped, written.changed], [[], []]);
    const { refinements } = readRefinements();
    assert.ok(refinements.some((r) => r.reason));
    const sorted = (list) => list.map((r) => JSON.stringify(r)).sort();
    assert.deepEqual(sorted(written.refinements), sorted(refinements));
});

test("a reason follows its place, and one without a place is named", () => {
    const why = { overrides: ["c"], reason: "because", evidence: [] };
    const old = [{ op: "replace", path: "/a", was: "1", value: 1, ...why }, { op: "order", path: "/a", keys: ["x"] }, { op: "remove", path: "/b", was: "2", ...why }];
    const next = [{ op: "add", path: "/new", value: 0 }, { op: "order", path: "/a", keys: ["y"] }, { op: "replace", path: "/a", was: "1", value: 5 }];
    const { refinements, dropped, changed } = keepReasons(old, next);
    assert.deepEqual(refinements, [next[0], next[1], { ...next[2], ...why }]);
    assert.deepEqual(dropped, [old[2]]);
    assert.deepEqual(changed, [next[2]]);
});

test("a reason inside a value that is added whole stays there, also with another value", () => {
    const why = { overrides: ["c"], reason: "because", evidence: [] };
    const add = (items) => ({ op: "add", path: "/p", value: { q: { items, name: "q" } } }), inner = (value) => ({ op: "replace", path: "/p/q/items", was: digest("string"), value, ...why });
    const old = [add("string"), inner("Type")];
    assert.deepEqual(keepReasons(old, [add("Type")]), { refinements: old, dropped: [], changed: [] });
    const other = keepReasons(old, [add("Other")]);
    assert.deepEqual([other.refinements, other.changed.length], [[add("string"), inner("Other")], 1]);
    assert.deepEqual(keepReasons(old, [add("string")]), { refinements: [add("string")], dropped: [old[1]], changed: [] });
});

test("each script that the refinements name is in the repository", () => {
    const named=new Set(readFileSync(resolve(ROOT,REFINEMENTS),"utf8").match(/\bscripts\/[\w./-]*\w/g));
    assert.deepEqual([...named].filter(file=>!existsSync(resolve(ROOT,file))),[]);
});
