import {test} from "node:test";
import assert from "node:assert/strict";
import {fieldScans} from "./fields.mjs";
import {fieldClaims,sharedError} from "./field-claims.mjs";
import {validate} from "./schema.mjs";
import {outcomeId} from "./outcomes.mjs";

function corpusOf(rows,day=16,pool="derive") {
    const record={pool,feature:"testkit",cassette:"spec/evidence/test.json"};
    const run={rows,settings:{},recordedAt:"2026-12-"+day+"T00:00:00Z"};
    return {*runs(pools){if(pools.includes(record.pool))yield {record,run};},cite(ref,purpose){
        assert.equal(purpose,"presence");
        return {record,run,row:rows[Number(ref.split("/").at(-1))]};
    }};
}
const read=response=>({operationId:"list",status:200,role:"admin",response});
function members(corpus) {
    const claims=fieldScans(corpus).flatMap(item=>fieldClaims(item,corpus));
    return Object.fromEntries(claims.map(({claim})=>[claim.id,validate("claim",claim)]));
}
test("universals require a genuine scan and a resolvable parent, while a single null needs its exact citation",()=>{
    const data=members(corpusOf([read([{id:"Example",name:"Example"}]),read([{id:"Example",name:null},{}])]));
    const maybe=data["list.presence.response:item.name"];
    assert.equal(maybe.label,"unknown");
    assert.equal(maybe.value,undefined);
    const positive=data["list.nullable.response:item.name"];
    assert.equal(positive.value.nullable,"yes");
    assert.deepEqual(positive.evidence[0].rows,["spec/evidence/test.json#rows/1"]);
    const constant=members(corpusOf([read({id:"Example"})]));
    assert.deepEqual(constant["list.presence.response.id"].derivedFrom,
        [outcomeId("list",{role:"admin",environment:"production"})]);
    assert.equal(constant["list.presence.response.id"].value.presence,"always");
    assert.equal(constant["list.nullable.response.id"].value.nullable,"no");
    for(const item of Object.values(constant))assert.equal(item.rule,"no-counter-example");
});
test("an old projection or a fabricated null cannot establish nullability",()=>{
    const old=members(corpusOf([read({name:"Example"})],11));
    assert.equal(old["list.nullable.response.name"].label,"unknown");
    assert.equal(old["list.presence.response.name"].label,"unknown");
    const projected=members(corpusOf([read({customFields:null})]));
    assert.equal(projected["list.nullable.response.customFields"].label,"unknown");
});
test("only a retained HTTP error object proves the shared error shape",()=>{
    const known={status:403,code:501,response:{code:501}};
    const result=sharedError(corpusOf([known,{status:null},known]));
    assert.equal(validate("claim",result.claim).value.bodyCode,"number");
    assert.equal(result.scan.rows,2);
    assert.equal(result.scan.files.size,1);
    for(const data of [corpusOf([known],16,"historical"),corpusOf([known],16,"supplemental"),
        corpusOf([{status:404,code:501},{...known,status:201},{status:400,response:{code:"501"}}])]){
        assert.equal(sharedError(data).claim.label,"unknown");
    }
});
