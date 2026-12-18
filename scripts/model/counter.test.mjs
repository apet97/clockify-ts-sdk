import test from "node:test";
import assert from "node:assert/strict";
import {aggregate,sealedAudit} from "./recordings.mjs";
import {counter} from "./counter.mjs";
import {families} from "./schema.mjs";

const op="hiddenRead";
const record={pool:"heldOut",feature:"testkit",cassette:"secret/path.json"};
const row={operationId:op,status:200,role:"owner",method:"GET",response:[{name:"Example"}]};
const run={rows:[row],recordedAt:"2026-12-16T00:00:00Z"};
const base={context:{role:"owner",environment:"production"},family:"errors",subject:"outcome",label:"observed"};
const claims=[{...base,id:"privateStatus",value:{status:200}},
    {...base,id:"privateKey",family:"nullability",label:"inferred",subject:"presence",field:"response[].name",
        value:{presence:"always",field:"response[].name"}}];
const score=(run,which=claims,source=record)=>aggregate([{run,record:source}],"audit",counter(new Map([[op,which]])));
test("sealed differences cannot add a path, decision, operation, key or row to public evidence",()=>{
    const publicResult={claims,data:["unchanged"]},before=JSON.stringify(publicResult);
    const positive=score(run);
    assert.equal(positive.heldOut.errors.supports,1);
    assert.equal(positive.heldOut.nullability.supports,1);
    const contradiction=score({rows:[{...row,status:404}]});
    assert.equal(contradiction.heldOut.errors.contradicts,1);
    const missing=score({...run,rows:[{...row,response:[{name:"Example"},{}]}]},claims,{...record,pool:"other"});
    assert.equal(missing.other.nullability.contradicts,1);
    const early=score({rows:[{...row,response:[{}]}]});
    assert.equal(early.heldOut.nullability.unsupported,1);
    const unavailable=score({rows:[{...row,status:null}]});
    for(const result of [positive,contradiction,missing,early,unavailable]) {
        assert.deepEqual(Object.keys(result),["heldOut","other"]);
        for(const pool of Object.values(result)) {
            assert.deepEqual(Object.keys(pool),families);
            for(const counts of Object.values(pool)) {
                assert.deepEqual(Object.keys(counts),["supports","contradicts","unsupported"]);
                assert.ok(Object.values(counts).every(Number.isSafeInteger));
            }
        }
        assert.doesNotMatch(JSON.stringify(result),/hidden|private|secret|name|404/);
    }
    for(const counts of Object.values(unavailable.heldOut))assert.equal(counts.unsupported,1);
    assert.throws(()=>score({rows:[{...row,status:"hiddenRead"}]}),{message:"Invalid sealed input (heldOut)"});
    assert.equal(JSON.stringify(publicResult),before);
});
test("a conflict or another role cannot decide an answer",()=>{
    const unresolved={...base,conflict:[{value:{status:200}},{value:{status:403}}]};
    assert.equal(score(run,[unresolved]).heldOut.errors.unsupported,1);
    assert.equal(score({rows:[{...row,role:"member"}]}).heldOut.errors.unsupported,1);
});
test("the real counter classifies every reserved record once per family without releasing it",()=>{
    const data=sealedAudit(()=>assert.fail("A caller received sealed data"));
    for(const [pool,rows] of [["heldOut",61829],["other",2068]]) {
        assert.deepEqual(Object.keys(data[pool]),families);
        for(const c of Object.values(data[pool]))assert.equal(c.supports+c.contradicts+c.unsupported,rows);
    }
    assert.ok(data.heldOut.errors.supports>0);
});
test("reserved write transitions require a real read and report only aggregate family results",()=>{
    const id="000000000000000000000005";
    const add={operationId:"add",method:"POST",request:{path:"/projects",body:{name:"zz-sdk-test-name"}},
        response:{id,name:"zz-sdk-test-name"},status:201};
    const read={operationId:"get",method:"GET",request:{path:"/projects/"+id},response:{...add.response},status:200};
    const update={operationId:"edit",method:"PUT",request:{path:"/projects/"+id,body:{name:"zz-sdk-test-name"}},
        response:{id,billable:false},status:200};
    const resource={operations:{create:"add",update:"edit",get:"get"},rates:[]};
    const claims=new Map([
        ["add",[{label:"observed",family:"effect",context:{},value:{rule:"echo",from:"body.name",to:"name"}}]],
        ["edit",[{label:"observed",family:"clears",context:{},value:{field:"billable",onOmit:"reset",to:false}}]],
    ]);
    const check=rows=>aggregate([{record,run:{...run,rows}}],"audit",counter(claims,[resource])).heldOut;
    assert.equal(check([add]).effect.unsupported,1);
    assert.equal(check([add,read]).effect.supports,1);
    assert.equal(check([add,{...read,response:{id,name:"another"}}]).effect.contradicts,1);
    const before={...read,response:{id,billable:true}};
    assert.equal(check([before,update,before]).clears.contradicts,1);
    assert.equal(check([before,update,{...read,response:{id,billable:false}}]).clears.supports,1);
    assert.equal(check([before,update]).clears.supports,0);
    assert.deepEqual(add.response,{id,name:"zz-sdk-test-name"});
});
