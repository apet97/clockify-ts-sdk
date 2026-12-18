import test from "node:test";
import assert from "node:assert/strict";
import { documents,dereference,quotation } from "../model/sources.mjs";
import { bindings } from "./bindings.mjs";
import { decideAll } from "./decisions.mjs";
import sources from "../../spec/model/sources.json" with {type:"json"};

const docs=documents();
const cite={source:"rest",pointer:"/components/schemas/ApplyTaxes/example",quote:"TAX1TAX2",
    reason:"The example is a scalar, excluded by type object."};
const dep={file:"wrapper/tests/wire-shape.test.ts",line:93,anchor:"occursAnnually",wanted:"Update with recurrence omitted."};
const pointer="/components/schemas/ApplyTaxes/type";
const fresh=()=>({differences:[{pointer,uses:["a","b"].map(operation=>({operation,counts:{},wire:"/type",
    from:{value:"object"},to:{value:"string"}}))}]});

test("admit a pinned capture and verify a literal at a resolved pointer",()=>{
    assert.equal(quotation(docs,cite),"TAX1TAX2");
    assert.equal(dereference({"a/b":[{"~":"X"}]},"/a~1b/0/~0"),"X");
    for(const p of ["/a~2b","/constructor","/a/length","/a/01"])assert.throws(()=>dereference({a:[0,1]},p),/pointer/);
    for(const change of [{source:"sdk"},{pointer:"/info/title"},{quote:"TAX"},{quote:""}]) {
        assert.throws(()=>quotation(docs,{...cite,...change}),/source|Quote/);
    }
    for(const change of [{sha256:"0".repeat(64)},{url:"https://example.org"},{file:"README.md"},{captured:"2000-01-01"}]) {
        assert.throws(()=>documents({sources:[{...sources.sources[0],...change}]}),/source|capture/);
    }
});
test("evidence applies to exactly the intended local variant and a missing dependency is fatal",()=>{
    const report=fresh();
    const a={targets:[{pointer,operation:"a"}],document:cite};
    const b={targets:[{pointer,operation:"b"}],dependency:dep};
    const results=decideAll(report,bindings(report,[a,b],docs));
    assert.equal(results.counts.deviation,1);
    assert.deepEqual(results.differences[0].uses.map(x=>x.action),["documented-correction","deviation"]);
    for(const change of [{line:0},{line:91},{file:"wrapper/tests/no-file.ts"},{file:"wrapper/../example.ts"},
        {file:"wrapper/generated/client.ts"},{wanted:""},{anchor:""},{line:1.5}]) {
        assert.throws(()=>bindings(fresh(),[{...b,dependency:{...dep,...change}}],docs),/dependency|wanted|ENOENT/);
    }
    assert.throws(()=>bindings(fresh(),[a,a],docs),/Duplicate/);
    assert.throws(()=>bindings(fresh(),[{...a,targets:[{pointer,wire:"/enum"}]}],docs),/Stale/);
    assert.throws(()=>bindings(fresh(),[{...a,document:{...cite,pointer,quote:"object"}}],docs),/Circular/);
});
