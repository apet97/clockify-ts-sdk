import { test } from "node:test";
import assert from "node:assert/strict";
import { recordedOutcomes } from "./outcomes.mjs";
import { contrasts } from "./contrast.mjs";
import { validate } from "./schema.mjs";

function group(name,status,forced,fields={}) {
    const row={settings:"setup",role:"owner",operationId:"list",method:"GET",path:"/projects",status,
        request:{path:"/projects",query:{}},...fields};
    const run={recordedAt:"2026-12-16T00:00:00Z",settings:{setup:{forceProjects:forced,billable:true}},rows:[row]};
    return {record:{feature:"testkit",pool:"derive",cassette:"spec/evidence/"+name+".json"},run};
}
const corpus=(...files)=>({*runs(){yield* files;}});
test("keep same-context alternatives with their own evidence and add only grounded settings",()=>{
    const yes=group("y",200,false),no=group("n",403,true,{code:501});
    const data=corpus(yes,no,yes,group("missing",null,true));
    const results=recordedOutcomes(data,contrasts(data));
    assert.equal(results.length,3);
    const {claims:[claim,message,applied],scan}=results.find(x=>!x.proof);
    for(const item of results)for(const c of item.claims)validate("claim",c);
    assert.equal(scan.rows,3);
    assert.equal(scan.files.size,2);
    assert.equal(scan.days.size,1);
    assert.equal(claim.value,undefined);
    assert.deepEqual(claim.conflict.map(v=>v.value),[{code:501,status:403},{status:200}]);
    assert.equal(claim.conflict[0].evidence[0].rows[0],"spec/evidence/n.json#rows/0");
    assert.deepEqual([message.label,applied.label],["unknown","unknown"]);
    const restricted=results.find(x=>x.claims[0].context.settings?.forceProjects);
    assert.deepEqual(restricted.claims[0].value,{status:403,code:501});
    assert.deepEqual(restricted.proof,["spec/evidence/n.json#rows/0","spec/evidence/y.json#rows/0"]);
    const reversed=recordedOutcomes(corpus(no,yes),contrasts(data));
    assert.deepEqual(reversed.map(x=>x.claims),results.map(x=>x.claims));
    assert.doesNotMatch(JSON.stringify(claim),/setup|request|body/);
});
test("keep the developer error message separate from the matrix and ordinary calls",()=>{
    const dev=group("scope",403,false,{mode:"withoutScopes",environment:"developer",tokenType:"addon",message:"Missing scope."});
    dev.record={...dev.record,pool:"supplemental",feature:"scopes"};
    const historical=group("matrix",403,false,{code:null,message:"Not retained."});
    historical.record={...historical.record,pool:"historical",feature:"matrix"};
    const results=recordedOutcomes(corpus(dev,historical,group("prod",403,false,{message:"Not retained."})),new Map());
    assert.equal(results.length,3);
    const messages=results.flatMap(x=>x.claims).filter(x=>x.subject==="message" && x.label==="observed");
    assert.deepEqual(messages.map(x=>x.value),[{template:"Missing scope."}]);
    assert.equal(messages[0].context.state.mode,"withoutScopes");
    const old=results.find(x=>!x.claims[0].context.environment);
    assert.deepEqual(old.claims[0].value,{status:403});
});
test("choose citations by location, with a foreign request visible as a conflict under the same setting",()=>{
    const a=group("a",200,false),b=group("b",200,false),c=group("c",403,true);
    const other=group("d",400,false);
    other.run.rows[0].request.query.archived="false";
    function derive(...items) {
        const data=corpus(...items);
        return recordedOutcomes(data,contrasts(data)).map(({claims,proof})=>({claims,proof}));
    }
    const values=derive(b,c,a,other);
    assert.deepEqual(values,derive(other,a,b,c));
    const restricted=values.find(x=>x.claims[0].context.settings?.forceProjects===false);
    assert.deepEqual(restricted.claims[0].conflict.map(v=>v.value.status),[200,400]);
    assert.equal(restricted.proof[0],"spec/evidence/a.json#rows/0");
});
test("a conflicting status cannot borrow a developer message",()=>{
    const data=[group("a",200,false),group("b",403,false,{message:"Missing scope."})];
    for(const item of data) {
        Object.assign(item.record,{pool:"supplemental",feature:"scopes"});
        item.run.rows[0].mode="withoutScopes";
    }
    const [{claims}]=recordedOutcomes(corpus(...data),new Map());
    assert.equal(claims.find(x=>x.subject==="message").label,"unknown");
});
