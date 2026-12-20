import assert from "node:assert/strict";
import test from "node:test";
import {readSet} from "./files.mjs";
import {checkDebts,debts} from "./debts.mjs";
import {routes} from "./operations.mjs";
import {documents} from "./sources.mjs";
import shared from "../../spec/model/shared.json" with {type:"json"};

test("all tracked uncertainties stay addressable, including supplemental refusals and report limits",()=>{
    const ids=routes(documents()).map(o=>o.operationId);
    const ops=readSet("operation",ids),files=readSet("derived",ids);
    const index=new Map(shared.claims.map(claim=>[claim.id,{claim}]));
    for(const [id,op] of ops)for(const claim of [...Object.values(op.claims).flat(),...files.get(id).claims]) {
        index.set(claim.id,{op,claim});
    }
    checkDebts(index);
    assert.equal(debts.length,22);
    const missing=new Map(index);missing.delete("debt.missing-task");
    assert.throws(()=>checkDebts(missing),/missing-task/);
    for(const key of ["receipt-404","profile-404","timeoff-policy-404","missing-task"]) {
        const {op,claim}=index.get("debt."+key);
        const parent=index.get(claim.of);
        assert.equal(parent.op,op);
        assert.equal(claim.label,"unknown");
        assert.equal(parent.claim.context.environment,"developer");
        assert.equal(parent.claim.context.tokenType,"addon");
        assert.deepEqual(parent.claim.value,{status:key==="missing-task"?400:404,code:501});
    }
    const bad=new Map(index);
    bad.set("debt.tied-names",{claim:{...index.get("debt.tied-names").claim,wanted:""}});
    assert.throws(()=>checkDebts(bad),/tied-names/);
});
