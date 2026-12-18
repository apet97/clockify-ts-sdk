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
test("a missing page contributes only to the denominator of its own context",()=>{
    const yes=fixture(),same=fixture(),other=fixture();
    same.rows[4].lastPage=false;
    other.rows[3].role="admin";
    const corpus={*runs(pools){for(const data of [yes,same,other])yield* data.runs(pools);}};
    const {counts,groups}=refusals(corpus,op);
    assert.deepEqual(counts,{eligible:3,incomplete:1,absent:2,contradictions:0});
    assert.equal(groups.size,2);
    const [one,two]=groups.values();
    assert.deepEqual(one.counts,{eligible:2,incomplete:1,absent:1,contradictions:0});
    assert.deepEqual(two.counts,{eligible:1,incomplete:0,absent:1,contradictions:0});
    other.rows.push({...other.rows[4],response:[{description:prefix+"new-123"}]});
    assert.equal(refusals(corpus,op).groups.size,0);
});
test("a changed area, unverified filter, partial page, invisible target or unregistered projection never proves absence",()=>{
    for(const change of [
        r=>r[4].lastPage=false,r=>r[4].request.query.page="2",r=>r[4].request.query.start="2026-12-01",
        r=>r[1].request.query.page="01",r=>delete r[1].request.query["page-size"],
        r=>r[1].request.query["page-size"]="redacted",
        r=>{r[1].request.query["page-size"]="1";r[1].response.push({...r[1].response[0],id:"second"});},
        r=>r[4].request.path+="/other",r=>r[4].request.query.description="Example",
        r=>r[4].role="member",r=>r[4].status=404,r=>r[2].response=r[1].response,
        r=>r[3].request.body.description="redacted",r=>r[3].status=429,r=>r[3].response.code=r[3].code=0,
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

import {recordings} from "./recordings.mjs";
import {readDocument,modelRoot} from "./files.mjs";
import {documents} from "./sources.mjs";
import {routes} from "./operations.mjs";
import {applyAbsence} from "./refusals.mjs";

test("the citable scan narrows just four 403/501 results and never resolves a conflicting context or 429",()=>{
    const corpus=recordings(),catalog=routes(documents());
    const get=key=>catalog.find(x=>x.action==="timeEntries."+key).operationId;
    const op={create:get("create"),other:get("createForUser"),list:get("listForUser")};
    const scan=refusals(corpus,op);
    assert.deepEqual(scan.counts,{eligible:178,incomplete:172,absent:6,contradictions:0});
    const {claims}=readDocument(modelRoot+"/derived/"+op.other+".json","derived");
    const answered=claims.filter(c=>c.subject==="applied" && c.label!=="unknown");
    assert.equal(answered.length,4);
    for(const [id,proof] of scan.groups) {
        const parent=claims.find(c=>c.id===id);
        const actual=claims.find(c=>c.id===id+".applied");
        if(parent.conflict)assert.equal(actual.label,"unknown");
        else {
            assert.equal(actual.label,"inferred");
            assert.equal(actual.rule,"no-counter-example");
            assert.deepEqual(actual.value,{applied:"no"});
            assert.deepEqual(actual.derivedFrom,[id]);
            assert.equal(actual.evidence[0].rows.length,5);
            for(const row of actual.evidence[0].rows)corpus.cite(row,"sequence");
        }
        assert.equal(applyAbsence({...parent,value:{status:429}},actual,proof),undefined);
        assert.equal(applyAbsence(parent,actual,{...proof,scan:{rows:0}}),undefined);
    }
});

import {aggregate} from "./recordings.mjs";
import {tally} from "./counter.mjs";

test("a reserved empty search needs controls, and any contrary later result overrides the search",()=>{
    const {run,rows,record}=fixture();
    record.pool="other";
    const scope={role:"member",tokenType:"apiKey",region:"global",plan:"TRIAL",environment:"production"};
    const applied={family:"errors",id:"no",subject:"applied",label:"inferred",context:scope,value:{applied:"no"}};
    const resource={resource:"timeEntry",operations:{create:"create",list:"list"},rates:[]};
    const measure=()=>{
        const {compare,totals}=tally(new Map([["other",[applied]],["list",[]]]),[resource]);
        aggregate([{record,run}],"audit",compare);
        return totals().other.errors;
    };
    assert.equal(measure().supports,1);
    rows[4].lastPage=false;
    assert.equal(measure().unsupported,1);
    rows.push({...rows[4],response:[{description:prefix+"new-123"}]});
    assert.equal(measure().contradicts,1);
    rows[3].status=429;
    assert.equal(measure().unsupported,1);
});

test("a later visible marker overrides absence even with only one copy of the error code",()=>{
    for(const key of ["code","response"]) {
        const first=fixture(),second=fixture();
        second.record.cassette="spec/evidence/second.json";
        delete second.rows[3][key];
        const description=prefix+"new-456";
        second.rows[3].request.body.description=description;
        second.rows.push({...second.rows[4],response:[{description,userId:"u",id:"found"}]});
        const corpus={*runs(pools){yield* first.runs(pools);yield* second.runs(pools);}};
        const result=refusals(corpus,op);
        assert.equal(result.groups.size,0,key);
        assert.deepEqual(result.counts,{eligible:2,incomplete:0,absent:1,contradictions:1});
    }
});
test("only a retained numeric error body supports the inference, even when metadata is missing",()=>{
    const body=fixture(),metadata=fixture();
    delete body.rows[3].code;
    delete metadata.rows[3].response;
    assert.equal(refusals(body,op).counts.absent,1);
    assert.equal(refusals(metadata,op).counts.incomplete,1);
    assert.equal(refusals(metadata,op).groups.size,0);
    const inconsistent=fixture();
    inconsistent.rows[3].response.code=0;
    assert.throws(()=>refusals(inconsistent,op),/Inconsistent recorded error code/);
});

test("a detailed report is a later read despite using POST, on both citable and reserved scans",()=>{
    const x=fixture(),description=x.rows[3].request.body.description;
    const item={_id:"entry",userId:"u",description,timeInterval:{start:"2026-01-01T00:00:00Z"}};
    const report={operationId:"generateDetailedReport",method:"POST",status:200,
        response:{timeentries:[{...item,description:"unrelated"},item]}};
    x.rows.push(report);
    const result=refusals(x,op);
    assert.equal(result.counts.contradictions,1);
    assert.equal(result.groups.size,0);
    for(const change of [
        {status:403},{operationId:"create"},{response:{timeentries:[{...item,description:"Example"}]}},
        {response:{timeentries:null}},{response:{timeentries:[]}},
    ]) {
        x.rows[5]={...report,...change};
        assert.equal(refusals(x,op).counts.absent,1);
    }
    x.rows[5]=report;
    const claim={family:"errors",id:"no",subject:"applied",label:"inferred",value:{applied:"no"},
        context:{role:"member",tokenType:"apiKey",region:"global",plan:"TRIAL",environment:"production"}};
    const resource={resource:"timeEntry",operations:{create:"create",list:"list"},rates:[]};
    const {compare,totals}=tally(new Map([["other",[claim]],["list",[]],[report.operationId,[]]]),[resource]);
    aggregate([{record:{...x.record,pool:"other"},run:x.run}],"audit",compare);
    assert.equal(totals().other.errors.contradicts,1);
});
