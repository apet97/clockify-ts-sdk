import {test} from "node:test";
import assert from "node:assert/strict";
import {fieldScans} from "./fields.mjs";
import {fieldClaims,sharedError} from "./field-claims.mjs";
import {validate} from "./schema.mjs";
import {outcomeId} from "./outcomes.mjs";

function corpusOf(rows,day=16,pool="derive",settings={}) {
    const record={pool,feature:"testkit",cassette:"spec/evidence/test.json"};
    const run={rows,settings,recordedAt:"2026-12-"+day+"T00:00:00Z"};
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

test("presence checks count every reply with a parent once, including a reply with no key",()=>{
    const later=corpusOf([
        read([{id:"Example"},{}]),
        {...read([{id:"Example",name:null},{name:"Example"}]),role:"owner"},
        read([]),read(null),read([null]),
    ]);
    const early=corpusOf([{...read([{}]),role:"member"}],12);
    const corpus={cite:later.cite,*runs(pools){
        for(const {record,run} of early.runs(pools)) {
            yield {record:{...record,cassette:"spec/evidence/older.json"},run};
        }
        yield* later.runs(pools);
    }};
    const name=fieldScans(corpus).find(item=>item.field==="response[].name");
    const [presence,nullable]=fieldClaims(name,corpus);
    assert.equal(presence.claim.label,"unknown");
    assert.deepEqual(presence.counts,{parents:5,present:2,absent:2,incomplete:1,retained:4,nulls:1,projectedNulls:0});
    assert.equal(presence.scan.rows,3);
    assert.equal(presence.scan.files.size,2);
    assert.equal(presence.scan.days.size,2);
    assert.deepEqual([...presence.scan.contexts.values()].map(c=>c.role).sort(),["admin","member","owner"]);
    assert.equal(nullable.scan.rows,1);
    assert.equal(nullable.claim.value.nullable,"yes");
    assert.deepEqual([...nullable.scan.contexts.values()].map(c=>c.role),["owner"]);
});

test("an expanded setting can prove presence even when its original kind is unknown",()=>{
    const settings={full:{auditLogSettings:{}}};
    function classify(first) {
        const rows=[first,false].map(value=>({...read({workspaceSettings:{forceProjects:false,defaultBillableProjects:value}}),
            operationId:"getWorkspaceInfo",settings:"full"}));
        return members(corpusOf(rows,16,"derive",settings));
    }
    const key="response.workspaceSettings.defaultBillableProjects";
    const lost=classify("redacted");
    assert.equal(lost["getWorkspaceInfo.presence."+key].value.presence,"always");
    assert.equal(lost["getWorkspaceInfo.nullable."+key].label,"unknown");
    assert.equal(classify(true)["getWorkspaceInfo.nullable."+key].value.nullable,"no");
});

test("an empty-only template projection cannot rule out null on a later parent",()=>{
    const record={pool:"derive",feature:"capabilities",cassette:"capabilities-templates-001.json"};
    const rows=[{...read({entries:[],projectsAndTasks:[]}),operationId:"getTemplate",request:{query:{}}}];
    const run={rows,recordedAt:"2026-12-16T00:00:00Z"};
    const data={*runs(){yield {record,run};},cite(){return {record,run,row:rows[0]};}};
    const claims=()=>fieldScans(data).filter(i=>i.key==="entries").flatMap(i=>fieldClaims(i,data));
    assert.deepEqual(claims().map(x=>x.claim.label),["inferred","inferred"]);
    rows.push({...rows[0],response:{projectsAndTasks:[]}});
    const [presence,nullable]=claims();
    assert.equal(presence.counts.present,1);
    assert.equal(presence.counts.absent,0);
    assert.equal(presence.counts.incomplete,1);
    assert.equal(presence.claim.label,"unknown");
    assert.equal(nullable.claim.label,"unknown");
    assert.equal(members(data)["getTemplate.presence.response.projectsAndTasks"].value.presence,"always");
});

test("a workspace marker loses its kind even on a profile without the optional audit group",()=>{
    const settings={full:{auditLogSettings:{}},other:{forceProjects:false}};
    function classify(value) {
        const rows=[["full",false],["other",value]].map(([profile,setting])=>({
            ...read({workspaceSettings:{forceProjects:false,defaultBillableProjects:setting}}),
            operationId:"getWorkspaceInfo",settings:profile}));
        return members(corpusOf(rows,16,"derive",settings))["getWorkspaceInfo.nullable.response.workspaceSettings.defaultBillableProjects"];
    }
    assert.equal(classify("redacted").label,"unknown");
    assert.equal(classify(true).value.nullable,"no");
});

test("inheriting the owner profile does not expand a member reply without forceProjects",()=>{
    const settings={full:{forceProjects:false,auditLogSettings:{}}};
    const data=corpusOf([
        {...read({workspaceSettings:{forceProjects:false,defaultBillableProjects:true}}),role:"owner"},
        {...read({workspaceSettings:{}}),role:"member"},
        {...read({workspaceSettings:{forceProjects:true}}),role:"member"},
    ].map(row=>({...row,operationId:"getWorkspaceInfo",settings:"full"})),16,"derive",settings);
    const fields=fieldScans(data);
    const extra=fields.find(x=>x.key==="defaultBillableProjects");
    assert.equal(extra.present,1);
    assert.equal(extra.absent,1);
    assert.equal(extra.incomplete,1);
    const ordinary=fields.find(x=>x.key==="forceProjects");
    assert.equal(ordinary.absent,1);
    assert.equal(ordinary.incomplete,0);
});
