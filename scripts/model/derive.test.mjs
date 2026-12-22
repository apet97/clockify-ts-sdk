import {test} from "node:test";
import assert from "node:assert/strict";
import {derive,compareDerived} from "./derive.mjs";

const routes=[{operationId:"list"},{operationId:"unseen"}];
function fixture() {
    const rows=[
        {operationId:"list",role:"admin",status:200,response:[{data:{name:null}}]},
        {operationId:"list",role:"admin",status:403,code:501,response:{code:501}},
    ];
    const inputs=[
        {record:{pool:"derive",cassette:"spec/evidence/c.json",feature:"testkit"},run:{rows,recordedAt:"2026-12-16T00:00:00Z"}},
        {record:{pool:"supplemental",cassette:"spec/evidence/d.json",feature:"scopes"},run:{rows:[
            {operationId:"list",environment:"developer",tokenType:"addon",mode:"withoutScopes",status:403,message:"Denied"},
        ]}},
    ];
    return {*runs(pools){for(const x of inputs)if(!pools || pools.includes(x.record.pool))yield x;},
        cite(location,purpose) {
            const [file,row]=location.split("#rows/");
            const x=inputs.find(x=>x.record.cassette===file);
            if(x.record.pool==="supplemental")assert.equal(purpose,"addon-outcome");
            return {...x,row:x.run.rows[+row],location};
        }};
}
test("all routes have data files, even without observations, and refusing a request alone cannot prove its effect",()=>{
    const {files,facts,shared}=derive(routes,fixture());
    assert.deepEqual(files.get("unseen"),{operationId:"unseen",claims:[]});
    assert.deepEqual(shared.value,{bodyCode:"number"});
    const {claims}=files.get("list");
    const one=claims.find(x=>x.conflict);
    assert.deepEqual(one.conflict.map(x=>x.value.status).sort(),[200,403]);
    assert.equal(facts.get(one.id).scan.rows,2);
    const message=claims.find(x=>x.value?.template==="Denied");
    assert.equal(facts.get(message.id).scan.rows,1);
    assert.equal(facts.get(message.of+".applied").scan.rows,0);
    assert.equal(facts.get(one.id+".message").scan.rows,0);
    const nullable=facts.get("list.nullable.response:item.data.name");
    assert.equal(nullable.counts.nulls,1);
    assert.equal(nullable.scan.rows,1);
    compareDerived(files,files);
    assert.throws(()=>derive(routes.slice(1),fixture()),/Unknown recorded operation list/);
});
test("a null in one reply leaves the field unresolved in every other reply with the same documented record",()=>{
    const data={pool:"derive",cassette:"spec/evidence/c.json",feature:"testkit"},rows=[
        {operationId:"list",role:"admin",status:200,response:[{id:"Example",name:null}]},
        {operationId:"remove",role:"admin",status:200,response:{id:"Example",name:"Example"}},
        {operationId:"other",role:"admin",status:200,response:{name:"Example"}},
    ];
    const run={rows,recordedAt:"2026-12-16T00:00:00Z"},corpus={*runs(pools){if(!pools || pools.includes("derive"))yield {record:data,run};},
        cite:location=>({record:data,run,row:rows[+location.split("#rows/")[1]],location})};
    const records={"list response[]":"Project","remove response":"Project","other response":"Client"};
    const {facts}=derive(["list","remove","other"].map(operationId=>({operationId})),corpus,(operation,path)=>records[operation+" "+path]);
    const claim=id=>facts.get(id).claim;
    assert.equal(claim("list.nullable.response:item.name").value.nullable,"yes");
    const {label,value,statement,wanted}=claim("remove.nullable.response.name");
    assert.deepEqual([label,value],["unknown",undefined]);
    assert.match(statement,/^Whether response\.name can be null is unresolved: list returned null in response\[\]\.name/);
    assert.match(wanted,/list/);
    // Another field of the record, and the field of another record, keep their inference.
    for(const id of ["remove.nullable.response.id","other.nullable.response.name"])assert.equal(claim(id).value.nullable,"no",id);
});
test("a missing nested field, fabricated evidence, context, value, conflict or file must fail against a new derivation",()=>{
    const {files}=derive(routes,fixture());
    const key="list.presence.response:item.data.name";
    for(const [change,error] of [
        [(f,c)=>c.splice(c.findIndex(x=>x.id===key),1),/list.*response\[\]\.data\.name/],
        [(f,c)=>c.find(x=>x.conflict).conflict.pop(),/disagrees/],
        [(f,c)=>c.find(x=>x.value?.template).value.template="Other",/disagrees/],
        [(f,c)=>c.find(x=>x.value?.nullable).evidence[0].rows[0]="spec/evidence/missing.json#rows\/0",/disagrees/],
        [(f,c)=>c[0].context.settings={disabled:true},/disagrees/],
        [f=>f.delete("unseen"),/Missing derived file unseen/],
        [(f,c)=>c.push({...c[0],id:"extra"}),/Unexpected/],
    ]) {
        const copy=structuredClone(files);
        change(copy,copy.get("list").claims);
        assert.throws(()=>compareDerived(copy,files),error);
    }
});
