import test from "node:test";
import assert from "node:assert/strict";
import { compareSealed } from "../model/recordings.mjs";
import { inventory } from "./decompose.mjs";
import { wireForm } from "./wire-form.mjs";
import { measure } from "./measure.mjs";
import { decideAll } from "./decisions.mjs";

const doc=type=>({openapi:"3.0.0",paths:{"/get":{get:{operationId:"example",responses:{
    200:{content:{"application/json":{schema:{type:"object",properties:{billable:{type}}}}}},
}}}}});
const wire=d=>[...wireForm(d).operations.values()][0].wire;
const a=doc("boolean"),b=doc("integer");
const contracts=new Map([["example",{official:wire(a),local:wire(b)}]]);
const row={method:"GET",path:"/get",request:{path:"/get",query:{}},operationId:"example",status:200,response:{billable:1}};
const source=(pool,example)=>({record:{pool,feature:"testkit",cassette:pool+"/private.json"},
    run:{recordedAt:"2026-12-17T00:00:00Z",settings:{},rows:[example]}});
function report(planted) {
    const ordinary=measure(inventory(a,b),contracts,{*runs(){yield source("derive",row);}});
    const publicData=decideAll(ordinary);
    return {...publicData,sealed:compareSealed([source("other",planted)],contracts)};
}
test("a sealed discrepancy affects only the final block, an invalid comparison identifies only its pool",()=>{
    const original=report(row);
    const {sealed,...visible}=original;
    assert.equal(visible.counts["observed-relaxation"],1);
    assert.equal(sealed.other.contradicts,1);
    const saved=JSON.stringify(original);
    for(const [key,planted] of [["contradicts",{...row,response:{billable:"bad"}}],["unsupported",{...row,status:null}]]){
        const {sealed:now,...same}=report(planted);
        assert.ok(now.other[key]>sealed.other[key]);
        assert.equal(JSON.stringify(same),JSON.stringify(visible));
        assert.doesNotMatch(JSON.stringify(now),/example|billable|private|rows|bad/);
    }
    assert.throws(()=>report({...row,operationId:"secret"}),{message:"Invalid sealed input (other)"});
    assert.equal(JSON.stringify(report(row)),saved);
});
