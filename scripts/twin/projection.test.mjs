import test from "node:test";
import assert from "node:assert/strict";
import { asRecorded, projection, project, checkRetained } from "./projection.mjs";
import { compare, projectedReply, shapeDifference } from "./score.mjs";
import { baselineSources } from "./sources.mjs";

test("modes are chosen before seeing the reply and do not take field names from it", () => {
    const context = { feature: "lists", cassette: "lists-readonly-20261218021147869.json" };
    const op = { operationId: "getWorkspaceProjects", request: { query: {} } };
    assert.deepEqual(project([{}, {}], 200, projection(context, op)).body, { length: 2 });
    const params = projection(context, { ...op, response: { start: null } });
    assert.deepEqual(params, projection(context, op));
    const invalid = project({ length: 2 }, 200, params);
    assert.equal(compare({status:200,response:{length:2}},
        {status:200,provenance:"observed",...invalid}).reason, "type");
    assert.equal(compare({status:200,response:"foo"},
        {status:200,provenance:"observed",body:"bar4"}).result, "matched");
    assert.equal(compare({status:200,response:{length:1}},
        {status:200,provenance:"observed",body:{length:2}}).reason, "array-length");
    assert.deepEqual(projectedReply({ totals: [{ entriesCount: 3 }] }, 200, {reports:true}).body,
        { totals: [{entriesCount:3}] });
    const workspaceSettings = { forceProjects: false, auditLogSettings: { auditEnabled: true } };
    assert.deepEqual(projectedReply({ workspaceSettings }, 200, {fullWorkspace:true}).body, {workspaceSettings});
});

test("probe fields come from actual data and a missing retained key remains a difference", () => {
    const mode = projection({feature:"capabilities",cassette:"capabilities-templates-001.json"},
        {operationId:"getTemplate",request:{query:{}}});
    const raw = { entries: [], privateNote: "remove" };
    const { body, dropped } = project(raw, 200, mode);
    assert.deepEqual(body, { entries: [] });
    assert.equal(dropped, 1);
    assert.equal(shapeDifference(body, project({}, 200, mode).body), "missing-key");
    assert.deepEqual(project([{timeInterval:{start:"a"}}], 200, {list:true,starts:true}).body, {starts:["a"]});
});

test("the recorder vocabulary retains every recorded shape, including probe-specific fields", () => {
    const inputs = baselineSources();
    for (const record of inputs.records.values()) {
        if (record.feature === "matrix") continue;
        const run = inputs.load(record);
        for (const row of run.rows) {
            checkRetained(record.cassette, row, projection(record, row, run.settings));
        }
    }
});

test("uncertain probe fixtures cannot earn credit or hide a status mismatch", () => {
    const run = {feature:"capabilities",cassette:"capabilities-profile-field-001.json"};
    const row = {operationId:"getMemberProfile",request:{query:{}},status:200,response:{id:"x"}};
    const mode = projection(run,row);
    assert.equal(mode.withhold,true);
    const reply={status:200,provenance:"observed",...project({id:"x"},200,mode)};
    assert.equal(compare(row,reply).reason,"body-written-by-probe");
    assert.equal(compare(row,{...reply,status:403}).reason,"status");
    const plain = projection({...run,cassette:"capabilities-control-001.json"},row);
    assert.equal(plain.withhold,false);
    for(const response of [{},{billable:true},[],null])assert.deepEqual(projection(run,{...row,response}),mode);
});

test("a malformed list and a new retained key are detected independently", async () => {
    assert.equal(project([null],200,{list:true,starts:true}).invalidList,true);
    const row={status:200,operationId:"getMemberProfile",response:{missingFromVocabulary:42}};
    assert.throws(()=>checkRetained("file.json",row,{}),/file.json.*getMemberProfile/);
    const body=project({id:"x",billable:true,color:"unretained"},200,{});
    assert.equal(body.dropped,1);
    assert.equal(compare({status:200,response:{id:"x"}},{status:200,provenance:"observed",...body}).reason,"extra-key");
});

test("summary labels are exact and malformed summaries fail the soundness check",()=>{
    const op = {operationId:"generateSummaryReport",request:{query:{}}};
    const context = {feature:"reports",cassette:"reports-measures-amounts-readonly-new-001.json"};
    assert.equal(projection(context,op).amounts,false);
    for(const [mode,response] of [[{order:true},{groupOne:[{rank:"wrong"}]}],
        [{amounts:true},{totals:[{totalAmount:"1"}]}],[{order:true},{}],[{amounts:true},{}]]){
        assert.throws(()=>checkRetained("audit", {...op,status:200,response},mode),/audit/);
    }
});

test("every 2xx summary validates its values even if their projected types are unchanged",()=>{
    const group={rank:1,nameRank:1,idRank:1,amount:null,duration:null};
    const order={order:true}, amounts={amounts:true,reports:true};
    for(const status of [200,201,202]){
        const row={status,operationId:"generateSummaryReport"};
        checkRetained("order",{...row,response:{groupOne:[group]}},order);
        checkRetained("amounts",{...row,response:{totals:[{totalTime:1,entriesCount:1,totalAmount:2,
            amounts:[{type:"EARNED",value:3}]}]}},amounts);
        for(const [mode,response] of [
            [order,{groupOne:[{...group,rank:1.5}]}],
            [order,{groupOne:[{...group,children:[{...group,idRank:1.5}]}]}],
            [order,{}], [amounts,{totals:[{totalAmount:"1"}]}], [amounts,{}]
        ]){
            assert.equal(shapeDifference(response,project(response,status,mode).body),undefined);
            assert.throws(()=>checkRetained("malformed",{...row,response},mode),/malformed/);
        }
        assert.throws(()=>checkRetained("malformed",{...row,response:{length:"wrong"}},{list:true}),/malformed/);
        checkRetained("valid",{...row,response:{length:3}},{list:true});
    }
    checkRetained("error",{status:400,response:{code:501}},{...order,...amounts});
});

test("a reply reduced as recorded keeps its own IDs, and a reply that a probe reduced stays whole",()=>{
    const record={feature:"capabilities",cassette:"capabilities-sweep-baseline-001.json"};
    const id=n=>String(n).padStart(24,"0"), row={operationId:"getWorkspaceProjects",request:{query:{}}};
    const data=[{id:id(9),clientId:id(4),color:"#000000",memberships:[{userId:id(7),targetId:id(9)}]}];
    assert.deepEqual(asRecorded(record,row,{recordedAt:"2026-12-14T00:00:00Z"})(data),
        [{id:id(9),clientId:id(4),memberships:[{userId:id(7)}]}]);
    // The recorder kept no memberships before 05:39 on 2026-12-13.
    assert.deepEqual(asRecorded(record,row,{recordedAt:"2026-12-13T05:00:00Z"})(data),[{id:id(9),clientId:id(4)}]);
    const profile={userCustomFieldValues:[{customFieldId:id(3),value:"x"}]};
    assert.deepEqual(asRecorded(record,{operationId:"getMemberProfile",request:{query:{}}},{recordedAt:"2026-12-14T00:00:00Z"})(profile),profile);
});
