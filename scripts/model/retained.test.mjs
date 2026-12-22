import assert from "node:assert/strict";
import test from "node:test";
import { retained, absence, masked, recorderChange } from "./retained.mjs";

const item={record:{feature:"capabilities",cassette:"capabilities-sweep-projects-000.json",pool:"derive"},
    run:{recordedAt:"2026-12-14T12:45:16Z",settings:{}},row:{operationId:"createProject",status:201,
        request:{path:"/workspaces/000000000000000000000001/projects",query:{}},response:{name:"Example"}}};

test("a missing key requires the right date, parent, recording mode and recorder vocabulary",()=>{
    assert.equal(recorderChange,Date.parse("2026-12-14T12:45:16Z"));
    const actual=retained(item);
    assert.equal(absence(actual,"response",["archived"],{}),true);
    assert.equal(absence(actual,"response",["archived"],{archived:false}),false);
    assert.equal(absence(actual,"response",["unknownKey"],{}),false);
    assert.equal(absence(actual,"response",["timeInterval","end"],null),false);
    assert.equal(absence(actual,"response",["timeInterval","end"],{}),true);
    assert.equal(absence(actual,"response",["customFields",0,"value"],{}),false);
    assert.equal(absence(actual,"response",["customFields",0,"name"],{}),false);
    assert.equal(absence(actual,"response",["items",0,"name"],{}),false);
    assert.equal(absence(actual,"query",["page-size"],{}),true);
    assert.equal(absence(actual,"query",["unknownKey"],{}),false);
    // The recorder enables reports on sweep-* captures (live/elevation.mjs:243–246).
    assert.equal(absence(actual,"response",["totalTime"],{}),true);
    const basic=retained({...item,record:{...item.record,cassette:"capabilities-roles-000.json"}});
    assert.equal(absence(basic,"response",["totalTime"],{}),false);
    const early=retained({...item,run:{...item.run,recordedAt:"2026-12-14T12:45:15.999Z"}});
    assert.equal(absence(early,"response",["archived"],{}),false);
    assert.equal(absence({...actual,mode:{list:true}},"response",["archived"],{}),false);
    assert.equal(absence({...actual,mode:{uncited:true}},"body",["archived"],{}),false);
    const denied=retained({...item,row:{...item.row,status:403,response:{code:501}}});
    assert.equal(absence(denied,"response",["name"],{}),false);
});

test("an omitted body, an empty body and a withheld body have distinct evidence",()=>{
    const read=changes=>retained({...item,row:{...item.row,...changes}});
    assert.equal(read({}).requestBody,"omitted");
    assert.equal(read({request:{...item.row.request,body:{}}}).requestBody,"retained");
    assert.equal(read({response:null}).responseBody,"not-retained");
    assert.equal(read({status:204,response:null}).responseBody,"empty");
    assert.equal(read({operationId:"exportInvoice",response:null}).responseBody,"binary");
    assert.equal(read({status:null,response:null}).responseBody,"no-http");
    for(const x of ["redacted","Example","000000000000000000000002"])assert.ok(masked(x));
    for(const x of [null,false,0,"zz-sdk-test-name","ACTIVE"])assert.equal(masked(x),false);
});

test("binary operations with error payloads and probes respect what was retained",()=>{
    const binary={...item.row,operationId:"exportInvoice"};
    assert.equal(retained({...item,row:{...binary,status:404,response:null}}).responseBody,"not-retained");
    assert.equal(retained({...item,row:{...binary,status:404,response:{code:501}}}).responseBody,"retained");
    assert.equal(retained({...item,row:binary}).responseBody,"retained");
    const probe=retained({...item,row:{...item.row,operationId:"updateMemberProfile"}});
    assert.equal(probe.requestBody,"probe");
    assert.equal(probe.responseBody,"probe");
});

test("a recording made before a key joined the recorder's vocabulary never proves that key absent",()=>{
    // expenses, invoices and the like: scripts/twin/projection.mjs dates each key. The developer sessions use the report vocabulary.
    const view=recordedAt=>retained({record:{feature:"developer-walk",cassette:"developer-walk-a-1.json"},
        run:{recordedAt,settings:{}},row:{operationId:"addExpenseCategory",status:201,settings:"s",
            request:{path:"/x",query:{},body:{name:"zz-sdk-test-a"}},response:{id:"000000000000000000000001"}}});
    const before=view("2026-12-21T21:09:01.542Z"), after=view("2026-12-22T01:47:00.000Z");
    for(const side of ["response","body"]) {
        assert.equal(absence(before,side,["priceInCents"],{}),false,side);
        assert.equal(absence(after,side,["priceInCents"],{}),true,side);
        assert.equal(absence(before,side,["name"],{}),true,side);
    }
});
