import assert from "node:assert/strict";
import test from "node:test";
import {creation,clearance,echo} from "./transitions.mjs";

const id="000000000000000000000008",collection="/workspaces/w/projects";
const resource={operations:{create:"add",get:"find",update:"change"}};
function series() {
    const rows=[
        {method:"POST",operationId:"add",status:201,request:{path:collection,body:{name:"marker",isPublic:false,clientId:id+"1"}},
            response:{id,name:"marker",public:false}},
        {method:"GET",operationId:"find",status:200,request:{path:collection+"/"+id},response:{id,name:"marker",public:false,billable:true}},
        {method:"PUT",operationId:"change",status:200,request:{path:collection+"/"+id,body:{name:"marker"}},response:{id,billable:false}},
        {method:"GET",operationId:"find",status:200,request:{path:collection+"/"+id},response:{id,billable:false}},
    ];
    const record={pool:"derive",feature:"testkit",cassette:"example"};
    const run={recordedAt:"2026-12-16T00:00:00Z",rows};
    return rows.map((row,index)=>({record,run,row,index,location:"example#rows/"+index}));
}
test("creation and independent read must identify the same new record, in order and preserved by the recorder",()=>{
    const [a,b]=series();
    assert.ok(creation(a,b,resource));
    const [again,next]=series();
    again.run.rows.unshift({method:"GET",response:[{id}]});
    again.index++;next.index++;
    assert.ok(!creation(again,next,resource));
    for(const change of [
        (a,b)=>b.row.response.id="different",(a,b)=>b.row.request.path+="/other",
        (a,b)=>b.row.status=404,(a,b)=>b.row.operationId="other",(a,b)=>b.row.method="PUT",
        (a,b)=>b.record={...b.record,cassette:"other"},(a,b)=>b.row.role="member",
        (a,b)=>a.row.request.body.clientId=id,(a,b)=>a.row.request.body.id=id,(a,b)=>a.record.pool="interrupted",
        (a,b)=>a.run.recordedAt="2026-12-11T00:00:00Z",(a,b)=>b.index=0,
    ]) {
        const [x,y]=series();
        change(x,y);
        assert.ok(!creation(x,y,resource));
    }
});
test("an echo needs a distinguishable supplied value on write and read, including aliases and instants",()=>{
    const [a,b]=series();
    const check=(key,to=key)=>echo(a,b,{from:"body."+key,to},resource);
    assert.ok(check("name"));
    assert.ok(!check("isPublic","public"));
    assert.ok(!check("missing"));
    for(const value of ["Example","redacted",id,true,0,[],null,""]) {
        a.row.request.body.name=a.row.response.name=b.row.response.name=value;
        assert.ok(!check("name"));
    }
    a.row.request.body.start="2026-12-11T12:00:00.000Z";
    a.row.response.timeInterval=b.row.response.timeInterval={start:"2026-12-11T12:00:00Z"};
    assert.ok(check("start","timeInterval.start"));
    assert.ok(!check("start","timeInterval.end"));
    b.row.response.timeInterval={start:"2026-12-11T12:00:01Z"};
    assert.ok(!check("start","timeInterval.start"));
});
test("omission requires a read, update without the key and later read, with no substitute from a write reply",()=>{
    const [create,before,update,after]=series();
    const reset={field:"billable",onOmit:"reset",to:false};
    const check=(rule=reset)=>clearance(before,update,after,rule,resource);
    assert.ok(check());
    assert.ok(!check({field:"billable",onOmit:"kept"}));
    assert.ok(!check({...reset,to:true}));
    assert.ok(!clearance(create,update,after,reset,resource));
    assert.ok(!clearance(before,update,update,reset,resource));
    update.row.request.body.billable=false;
    assert.ok(!check());
    delete update.row.request.body.billable;
    before.row.response.billable=false;
    assert.ok(!check());
    assert.ok(check({field:"billable",onOmit:"kept"}));
    before.row.response.billable=true;
    after.row.response.id="another";
    assert.ok(!check());
    after.row.response.id=id;
    before.run.recordedAt="2026-12-10T00:00:00Z";
    assert.ok(!check());
});

test("time echoes preserve significant precision and reject a normalized invalid date",()=>{
    const [a,b]=series(),check=()=>echo(a,b,{from:"body.start",to:"timeInterval.start"},resource);
    function set(sent,seen) {
        a.row.request.body.start=sent;
        a.row.response.timeInterval=b.row.response.timeInterval={start:seen};
    }
    set("2026-12-11T12:00:00.000123Z","2026-12-11T12:00:00.000987Z");
    assert.equal(check(),false);
    set("2026-12-11T12:00:00.12300Z","2026-12-11T12:00:00.123Z");
    assert.equal(check(),true);
    set("2026-02-30T12:00:00Z","2026-03-02T12:00:00Z");
    assert.notEqual(check(),true);
});
