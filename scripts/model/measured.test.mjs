import assert from "node:assert/strict";
import test from "node:test";
import {answers,clearsOutcome,deliveryGroups,fits,omittedFrom,pagingStatement,pagingValue,probeStatements,readValue,redeliveryStatement,redeliverySummary,repeatStatement,repeatValue,verifyMeasuredDefaultClears,verifyMeasuredNull,verifyMeasuredOutcome,verifyMeasuredRepeat} from "./measured.mjs";

const logs=(path,items)=>({row:{operationId:"getWebhookLogs",status:200,request:{path},response:items}});
const item=(event,at,statusCode)=>({webhookEventStatusId:event,respondedAt:at,statusCode});

test("a redelivery summary follows Clockify's log, one group per event", () => {
    const rows=[
        logs("/a",[item("e1","2026-12-19T17:01:08Z",500),item("e1","2026-12-19T17:01:27Z",500),item("e1","2026-12-19T17:12:27Z",500)]),
        logs("/b",[item("e2","2026-12-19T17:01:16Z",0),item("e2","2026-12-19T17:01:35Z",0)]),
    ];
    const summary=redeliverySummary(deliveryGroups(rows));
    assert.deepEqual(summary,{rule:"redelivery",refusals:[0,500],events:2,attemptsAtLeast:2,
        firstRetrySeconds:{min:19,max:19},observedMinutes:11});
    assert.match(redeliveryStatement(summary),/at least 2 attempts/);
});

test("a log row that is not a delivery log decides nothing", () => {
    assert.equal(deliveryGroups([{row:{operationId:"getWebhookById",status:200,request:{path:"/a"},response:{}}}]),undefined);
    assert.equal(deliveryGroups([logs("/a",[{respondedAt:"x",statusCode:500,webhookEventStatusId:"e"}])]),undefined);
});

const pageRow=(status,query,response,headers={})=>({row:{operationId:"getWorkspacesWorkspaceIdTags",status,request:{path:"/t",...query?{query}:{}},headers,response}});
const summary=(count,firstId)=>({count,firstId});
const refusal={code:501,message:"Page size cannot be larger than 5,000."};
const fullWalk=[
    pageRow(200,undefined,summary(50,"a"),{"last-page":"false"}),
    pageRow(200,{page:"1","page-size":"1"},summary(1,"a"),{"last-page":"false"}),
    pageRow(200,{page:"2","page-size":"1"},summary(1,"b"),{"last-page":"false"}),
    pageRow(200,{"page-size":"5000"},summary(55,"a"),{"last-page":"true"}),
    pageRow(400,{"page-size":"5001"},refusal),
    pageRow(200,{page:"1000","page-size":"50"},summary(0,null),{"last-page":"true"}),
];

test("paging values come only from the rows that show them", () => {
    const value=pagingValue(fullWalk);
    assert.deepEqual(value,{pageParam:"page",sizeParam:"page-size",firstPage:1,defaultSize:50,largestAccepted:5000,serverMax:5000,
        aboveMax:"refused",refusal:{status:400,...refusal},lastPageHeader:"Last-Page"});
    assert.match(pagingStatement(value),/page-size 5000 was accepted and 5001 refused \(400, "Page size cannot be larger than 5,000\."\)/);
    // An unparameterised page that was the last page does not show the default size.
    assert.equal(pagingValue([pageRow(200,undefined,summary(10,"a"),{"last-page":"true"}),...fullWalk.slice(1)]).defaultSize,undefined);
    // Without the refused next size, the largest accepted size is not a maximum.
    const open=pagingValue(fullWalk.filter(o=>o.row.status!==400));
    assert.equal(open.largestAccepted,5000);
    assert.equal(open.serverMax,undefined);
    assert.equal(open.refusal,undefined);
    // An accepted size above a refused one leaves no maximum.
    assert.equal(pagingValue([...fullWalk,pageRow(200,{"page-size":"6000"},summary(55,"a"))]).serverMax,undefined);
});

test("paging values read the list's own size parameter from the query or the body", () => {
    const body=(status,sent,response)=>({row:{operationId:"filterInvoices",status,request:{path:"/i",body:sent},headers:{},response}});
    const value=pagingValue([body(200,{page:1,pageSize:1},summary(1,"a")),body(200,{pageSize:200},summary(3,"a")),
        body(400,{pageSize:201},{code:501,message:"Maximum page size is 200"})]);
    assert.equal(value.sizeParam,"pageSize");
    assert.equal(value.serverMax,200);
    assert.deepEqual(value.refusal,{status:400,code:501,message:"Maximum page size is 200"});
});

// A repeat: the same POST twice with a count of marked records read after each.
const W="/workspaces/000000000000000000000001";
const recording={pool:"measured",cassette:"f.json"};
const run={recordedAt:"2026-12-20T21:50:00Z"};
const repeatRows=(second,afterSecond,{secondId="000000000000000000000003"}={})=>[
    {case:"repeat.tag.create.first",operationId:"postWorkspacesWorkspaceIdTags",method:"POST",status:201,request:{path:W+"/tags",body:{name:"x"}},response:{id:"000000000000000000000002"}},
    {case:"repeat.tag.create.after-first",operationId:"getWorkspacesWorkspaceIdTags",method:"GET",status:200,request:{path:W+"/tags"},response:{count:1}},
    {case:"repeat.tag.create.second",operationId:"postWorkspacesWorkspaceIdTags",method:"POST",status:second.status,request:{path:W+"/tags",body:{name:"x"}},
        response:second.status<300?{id:secondId}:{code:second.code,message:"exists"}},
    {case:"repeat.tag.create.after-second",operationId:"getWorkspacesWorkspaceIdTags",method:"GET",status:200,request:{path:W+"/tags"},response:afterSecond},
].map((row,index)=>({row:{...row,role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer"},index,record:recording,run}));
const corpus=rows=>({cite:location=>{const index=Number(location.split("/").at(-1));return rows[index];}});
const op={operationId:"postWorkspacesWorkspaceIdTags",claims:{effect:[{id:"postWorkspacesWorkspaceIdTags.effect",label:"documented",value:{kind:"create"}}]}};
const claimFor=(rows,value)=>({id:"postWorkspacesWorkspaceIdTags.repeatSafe",family:"repeatSafe",label:"observed",
    context:{role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer"},
    evidence:[{kind:"recording",rows:rows.map((_,i)=>"f.json#rows/"+i)}],value,statement:repeatStatement(false,value)});

test("a repeat that is refused and leaves the count unchanged is safe, with the refusal as its answer", () => {
    const rows=repeatRows({status:400,code:501},{count:1});
    const value=repeatValue(rows,false);
    assert.deepEqual(value,{repeat:"safe",answer:{status:400,code:501}});
    assert.ok(verifyMeasuredRepeat(corpus(rows),op,claimFor(rows,value)));
});

test("a second record, by count or by a new identifier, makes the repeat unsafe", () => {
    assert.equal(repeatValue(repeatRows({status:201},{count:2}),false).repeat,"unsafe");
    assert.equal(repeatValue(repeatRows({status:201},{count:1}),false).repeat,"unsafe");
    assert.equal(repeatValue(repeatRows({status:201},{count:1},{secondId:"000000000000000000000002"}),false).repeat,"safe");
});

test("a repeat claim that disagrees with its rows, or cites rows that are not one repeat, is refused", () => {
    const rows=repeatRows({status:400,code:501},{count:1});
    assert.throws(()=>verifyMeasuredRepeat(corpus(rows),op,claimFor(rows,{repeat:"unsafe",answer:{status:400,code:501}})),/disagrees/);
    const swapped=[rows[0],rows[1],rows[3],rows[2]];
    assert.throws(()=>verifyMeasuredRepeat(corpus(swapped),op,claimFor(swapped,repeatValue(rows,false))),/one repeat in order/);
    const changed=structuredClone(rows);
    changed[2].row.request.body.name="y";
    assert.throws(()=>verifyMeasuredRepeat(corpus(changed),op,claimFor(changed,repeatValue(changed,false))),/requests differ/);
});

const read=response=>({row:{method:"GET",status:200,request:{path:"/p"},response}});
const write=(status,body={})=>({row:{method:"PATCH",status,request:{path:"/p",body}}});

test("a measured omission reads kept, cleared, reset or refused from the rows around it", () => {
    const before=read({a:{b:"MONTHLY",on:true},list:[{x:1}]});
    assert.deepEqual(clearsOutcome(before,write(200),read({a:{b:"MONTHLY",on:true}}),"a.b"),{field:"a.b",onOmit:"kept"});
    assert.deepEqual(clearsOutcome(before,write(200),read({a:{b:null}}),"a.b"),{field:"a.b",onOmit:"cleared"});
    assert.deepEqual(clearsOutcome(before,write(200),read({a:{on:false}}),"a.on"),{field:"a.on",onOmit:"reset",to:false});
    assert.deepEqual(clearsOutcome(before,write(400),before,"a.b"),{field:"a.b",onOmit:"refused"});
    // A refusal that still changed the record, a vacuous seed and an object that became another object decide nothing.
    assert.equal(clearsOutcome(before,write(400),read({a:{b:null}}),"a.b"),undefined);
    assert.equal(clearsOutcome(read({a:{b:null}}),write(200),read({a:{b:null}}),"a.b"),undefined);
    assert.equal(clearsOutcome(before,write(200),read({a:{b:{c:1}}}),"a.b"),undefined);
    // A value that a reset gives too was not shown to be kept.
    for(const same of [false,0,""])assert.equal(clearsOutcome(read({a:{b:same}}),write(200),read({a:{b:same}}),"a.b"),undefined);
    // Reads of different requests are not a before and after.
    assert.equal(clearsOutcome(before,write(200),{row:{...read({}).row,request:{path:"/q"}}},"a.b"),undefined);
});

test("a private project that stays private does not show that an update without isPublic keeps the visibility", () => {
    const context={role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer"},cassette="spec/evidence/recordings/omit-defaults.json",record={pool:"measured",cassette};
    const outcome=(before,after,value)=>{
        const rows=[["GET",undefined,before],["PUT",{name:"x"},after],["GET",undefined,after]].map(([method,body,visible])=>({record,run:{},
            row:{operationId:method==="PUT"?"updateProject":"getProjectById",method,status:200,...context,request:{path:"/p",...body && {body}},response:{public:visible}}}));
        return verifyMeasuredDefaultClears(corpus(rows),{operationId:"updateProject"},{id:"x",family:"clears",label:"observed",context,value:{field:"public",...value},
            evidence:[{kind:"recording",rows:[0,1,2].map(i=>cassette+"#rows/"+i)}]});
    };
    assert.throws(()=>outcome(false,false,{onOmit:"kept"}),/disagrees with the cited rows/);
    assert.equal(outcome(true,true,{onOmit:"kept"}).scan.rows,3);
    assert.equal(outcome(true,false,{onOmit:"reset",to:false}).scan.rows,3);
});

test("a measured omission path reaches into arrays, and a one-item list read is its record", () => {
    assert.equal(readValue([{m:[{r:{amount:5}}]}],"m[0].r.amount"),5);
    assert.equal(readValue([{x:1},{x:2}],"x"),undefined);
    assert.equal(omittedFrom({m:[{userId:"u"}]},"m[0].costRate"),true);
    assert.equal(omittedFrom({m:[{costRate:{amount:1}}]},"m[0].costRate"),false);
    assert.equal(omittedFrom({},"timeEstimate.resetOption"),true);
});

import {lagShown,lagSummary,lagStatement} from "./measured.mjs";

const lagWrite=(change,field,value)=>({operationId:"op",status:200,probe:{write:true,change,id:"a",field,value}});
const lagRead=(of,read,atMs,status,response,sentMs=atMs)=>({operationId:"get",status,response,probe:{of,read,atMs,sentMs}});
const lagRun=rows=>({rows:rows.map((row,index)=>({row,index})),all:rows});

test("a lag summary takes the slowest write and counts stale reads before each change showed", () => {
    const {rows,all}=lagRun([
        lagWrite("updated","name","new"),
        lagRead(0,"by-id",0,200,{id:"a",name:"old"}),
        lagRead(0,"by-id",50,200,{id:"a",name:"new"},770),
        lagWrite("updated","name","new"),
        lagRead(3,"by-id",0,200,{id:"a",name:"new"}),
        lagRead(3,"list",0,200,[]),
        lagRead(3,"list",50,200,[]),
        lagRead(3,"list",100,200,[{id:"a",name:"new"}]),
    ]);
    assert.deepEqual(lagSummary("op","by-id",rows,all),{read:"by-id",change:"updated",writes:2,visibleByMs:770,staleReads:1});
    // The list was probed after one write only: the other write has no probe of that path.
    assert.equal(lagSummary("op","list",rows,all),undefined);
    assert.match(lagStatement({read:"list",change:"created",writes:10,visibleByMs:0,staleReads:0}),/on the first read/);
});

test("a lag probe that keeps reading after the change showed, or skips a probe step, is refused", () => {
    const shownTwice=lagRun([lagWrite("created",null,null),lagRead(0,"by-id",0,200,{id:"a"}),lagRead(0,"by-id",50,200,{id:"a"})]);
    assert.equal(lagSummary("op","by-id",shownTwice.rows,shownTwice.all),undefined);
    const skipped=lagRun([lagWrite("created",null,null),lagRead(0,"by-id",0,404,{code:404}),lagRead(0,"by-id",100,200,{id:"a"})]);
    assert.equal(lagSummary("op","by-id",skipped.rows,skipped.all),undefined);
});

test("a deletion shows as a missing record or a refusal, a creation only as the record itself", () => {
    const deleted=lagWrite("deleted",null,null),created=lagWrite("created",null,null);
    assert.equal(lagShown(deleted,{status:400,response:{code:501}}),true);
    assert.equal(lagShown(deleted,{status:200,response:[{id:"a"}]}),false);
    assert.equal(lagShown(deleted,{status:200,response:[]}),true);
    assert.equal(lagShown(created,{status:200,response:[{id:"b"}]}),false);
    assert.equal(lagShown(created,{status:200,response:{id:"a"}}),true);
});

// One empty-body PUT sent three times; Clockify answered it two different ways.
const record={pool:"measured",cassette:"spec/evidence/recordings/write-errors-repeat-owner.json"};
const context={role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer",state:{emptyBody:true}};
const sent=(message,extra={})=>({operationId:"updateProject",case:"project.update.empty",status:400,role:"owner",plan:"ENTERPRISE",
    tokenType:"apiKey",environment:"developer",entity:{emptyBody:true},request:{method:"PUT",path:"/x",body:{}},
    response:{code:501,message},...extra});
const corpusSent=rows=>({cite:location=>({row:rows[Number(location.split("#rows/")[1])],record,run:{}})});
const claim=(value,count)=>({id:"x.empty-body.outcome",family:"errors",label:"observed",subject:"outcome",context,value,
    statement:"A write whose body is empty was answered with this status and code.",
    evidence:[{kind:"recording",rows:Array.from({length:count},(_,i)=>record.cassette+"#rows/"+i)}]});
const opSent={operationId:"updateProject"};
const twoWays=[sent("Project name is required"),sent("Template project id is required."),sent("Project name is required")];
const oneOf={oneOf:[{status:400,code:501,message:"Project name is required"},{status:400,code:501,message:"Template project id is required."}],samples:3};

test("a one-of outcome lists every answer its samples got, and only those", () => {
    assert.equal(verifyMeasuredOutcome(corpusSent(twoWays),opSent,claim(oneOf,3)).scan.rows,3);
    const missing={...oneOf,oneOf:[...oneOf.oneOf,{status:404,code:404,message:"Not found"}]};
    assert.throws(()=>verifyMeasuredOutcome(corpusSent(twoWays),opSent,claim(missing,3)),/disagrees/);
    const short={...oneOf,oneOf:[oneOf.oneOf[0],{status:400,code:501,message:"Other"}]};
    assert.throws(()=>verifyMeasuredOutcome(corpusSent(twoWays),opSent,claim(short,3)),/disagrees/);
    assert.throws(()=>verifyMeasuredOutcome(corpusSent(twoWays),opSent,claim({...oneOf,samples:4},3)),/every sample/);
    assert.throws(()=>verifyMeasuredOutcome(corpusSent(twoWays),opSent,claim({status:400,code:501},3)),/one deciding row/);
});

test("the samples of a one-of outcome must be one request sent again", () => {
    const other=[...twoWays.slice(0,2),sent("Project name is required",{request:{method:"PUT",path:"/y",body:{}}})];
    assert.throws(()=>verifyMeasuredOutcome(corpusSent(other),opSent,claim(oneOf,3)),/not one request/);
});

test("a template's placeholders stand only for the run's own names, IDs and instants", () => {
    assert.ok(fits("Tag with name '{name}' already exists","Tag with name 'zz-measure-m-errors-tag-g-x1' already exists"));
    assert.ok(!fits("Tag with name '{name}' already exists","Tag with name 'Sprint' already exists"));
    assert.ok(fits("PROJECT with ID '{id}' not found","PROJECT with ID '000000000000000000000003' not found"));
    assert.ok(fits("PROJECT with ID '{id}' not found","PROJECT with ID 'zzzzzzzzzzzzzzzzzzzzzzzz' not found"));
    assert.ok(fits("Started at {time}.","Started at 2026-12-20T21:27:21Z."));
    assert.ok(!fits("a.b","axb"));
    assert.ok(answers(oneOf,twoWays[1]) && !answers(oneOf,sent("Other")));
    assert.ok(answers({status:400,code:501},twoWays[0]));
});

test("a message claim over repeated sends lists every answer and cites every send", () => {
    const record={pool:"measured",feature:"outcomes"};
    const send=message=>({row:{operationId:"createHoliday",method:"POST",status:400,role:"admin",plan:"ENTERPRISE",tokenType:"apiKey",
        environment:"developer",entity:{probe:"empty-body"},request:{path:"/holidays",body:{}},response:{code:501,message}},record,run:{recordedAt:"2026-12-21T00:00:00Z"}});
    const rows=[send("must not be null"),send("must not be blank"),send("must not be null")];
    const corpus={cite:location=>rows[Number(location.split("/").at(-1))]};
    const claim=(value,count=rows.length)=>({id:"createHoliday.empty-body-admin.message",family:"errors",subject:"message",label:"observed",
        statement:probeStatements["empty-body"][1],context:{role:"admin",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer",state:{probe:"empty-body"}},
        value,evidence:[{kind:"recording",rows:Array.from({length:count},(_,i)=>"f.json#rows/"+i)}]});
    const answers=[{status:400,code:501,message:"must not be null"},{status:400,code:501,message:"must not be blank"}];
    assert.ok(verifyMeasuredOutcome(corpus,{operationId:"createHoliday"},claim({oneOf:answers,samples:3})));
    assert.throws(()=>verifyMeasuredOutcome(corpus,{operationId:"createHoliday"},claim({oneOf:answers,samples:5})),/sample count/);
    assert.throws(()=>verifyMeasuredOutcome(corpus,{operationId:"createHoliday"},claim({oneOf:[answers[0],{...answers[1],message:"x"}],samples:3})),/disagrees/);
    assert.throws(()=>verifyMeasuredOutcome(corpus,{operationId:"createHoliday"},claim({oneOf:[...answers,{status:400,code:501,message:"must not be empty"}],samples:3})),/disagrees/);
    rows.push({...send("must not be null"),row:{...send("must not be null").row,request:{path:"/holidays",body:{name:"a"}}}});
    assert.throws(()=>verifyMeasuredOutcome(corpus,{operationId:"createHoliday"},claim({oneOf:answers,samples:4},4)),/not repeats/);
});

test("a null claim cites a nulls recording or one with whole replies, with the context of that row", () => {
    const row={operationId:"getProjectById",status:200,response:{costRate:null,name:"x"}},role="project_manager";
    const check=(file,{pool="measured",context={role},field="response.costRate"}={})=>{
        const purposes=[],source={cite:(location,purpose)=>(purposes.push(purpose),{record:{pool,cassette:file},run:{},row:{...row,role}})};
        verifyMeasuredNull(source,{operationId:"getProjectById"},{id:"x",family:"nullability",subject:"nullable",field,label:"observed",context,
            value:{field,nullable:"yes"},statement:field+" was null in the measured answer.",evidence:[{kind:"recording",rows:["spec/evidence/recordings/"+file+"#rows/0"]}]});
        return purposes;
    };
    assert.deepEqual([check("reads-nulls.json"),check("live-project-manager.json")],[["nulls"],["outcomes"]]);
    assert.throws(()=>check("reads-nulls.json",{pool:"derive"}),/measured recording/);
    assert.throws(()=>check("live-project-manager.json",{context:{role:"member"}}),/unverified context/);
    assert.throws(()=>check("live-project-manager.json",{field:"response.name"}),/no null at/);
});
