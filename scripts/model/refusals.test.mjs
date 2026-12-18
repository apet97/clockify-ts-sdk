import assert from "node:assert/strict";
import test from "node:test";
import {refusals} from "./refusals.mjs";

const op={create:"create",other:"other",list:"list"};
const path="/workspaces/w/user/u/time-entries";
const prefix="zz-sdk-test-";
const query=description=>({path,query:{description,"page-size":"5"}});
function fixture() {
    const item={userId:"u",description:prefix+"prior-123",id:"id"};
    const read=(response,key="new")=>({operationId:"list",request:query(prefix+key),role:"owner",method:"GET",status:200,response,lastPage:true});
    const post=(description,role="member",status=403)=>({operationId:"other",role,method:"POST",request:{path,query:{},body:{description}},status});
    const rows=[
        {...post(item.description,"owner",201),response:item},read([item],"prior"),read([]),
        {...post(prefix+"new-123"),code:501,response:{code:501}},read([]),
    ].map(r=>({...r,tokenType:"apiKey",plan:"TRIAL",region:"global"}));
    const run={rows,recordedAt:"2026-12-16T01:00:00Z"};
    const record={cassette:"spec/evidence/example.json",pool:"derive",feature:"testkit"};
    return {rows,record,run,*runs(pools){if(pools.includes(record.pool))yield {record,run};}};
}
test("a complete and controlled search of the same user can support an inference for this refusal only",()=>{
    const scan=refusals(fixture(),op);
    assert.deepEqual(scan.counts,{eligible:1,incomplete:0,absent:1,contradictions:0});
    assert.equal(scan.groups.size,1);
    const [{evidence,scan:support}]=scan.groups.values();
    assert.equal(support.rows,1);
    assert.deepEqual(evidence.rows,[0,1,2,3,4].map(i=>"spec/evidence/example.json#rows/"+i));
});
test("a changed area, unverified filter, partial page, invisible target or unregistered projection never proves absence",()=>{
    for(const change of [
        r=>r[4].lastPage=false,r=>r[4].request.query.page="2",r=>r[4].request.query.start="2026-12-01",
        r=>r[4].request.path+="/other",r=>r[4].request.query.description="Example",
        r=>r[4].role="member",r=>r[4].status=404,r=>r[2].response=r[1].response,
        r=>r[3].request.body.description="redacted",r=>r[3].status=429,r=>r[3].response.code=0,
        r=>r[1].response=[],r=>r[1].request.query.description=prefix+"prior-123",
        r=>r[0].response={id:"other"},r=>r.pop(),(r,x)=>x.record.pool="interrupted",
        (r,x)=>x.run.recordedAt="2026-12-13T00:00:00Z",
    ]) {
        const x=fixture();
        change(x.rows,x);
        assert.equal(refusals(x,op).groups.size,0,String(change));
    }
});
test("even a later read after a complete empty page can block all non-application claims",()=>{
    const data=fixture();
    data.rows.push({...data.rows[4],response:[{description:prefix+"new-123",userId:"u",id:"later"}]});
    const result=refusals(data,op);
    assert.equal(result.counts.contradictions,1);
    assert.equal(result.groups.size,0);
});
