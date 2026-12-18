import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from 'node:fs';
import ledger from "../../spec/evidence/live-probe-ledger.json" with {type:"json"};
import { recordings, decode, registry } from "./recordings.mjs";

const sources=recordings();
const find=pool=>ledger.elevation.runs.find(r=>r.pool===pool);
const ref=(record,index=0)=>record.cassette+"#rows/"+index;

test("derivation refuses every sealed and non-observation source, even by path",()=>{
    for(const pool of ["heldOut","other","fresh","synthetic","reconstruction","released"]) {
        assert.throws(()=>[...sources.runs([pool])],/not citable/);
    }
    for(const r of [find("heldOut"),find("other"),ledger.additional.find(r=>r.pool==="synthetic")]) {
        assert.throws(()=>sources.cite(ref(r),"outcome"),/not citable/);
    }
    for(const location of ["output/reconstructed.json#rows/0","wrong","../bad.json#rows/1",ref(find("derive"),"01"),
        ref(find("derive"),find("derive").calls)]) assert.throws(()=>sources.cite(location,"outcome"),/reference|row/);
});
test("interrupted runs cannot prove a transition and the matrix supports only outcomes",()=>{
    const historical=ledger.additional.find(r=>r.pool==="historical");
    const one=ref(find("interrupted"));
    assert.equal(sources.cite(one,"single").index,0);
    assert.throws(()=>sources.cite(one,"sequence"),/interrupted/);
    assert.ok(sources.cite(ref(historical),"outcome").row.operationId);
    assert.throws(()=>sources.cite(ref(historical),"presence"),/historical/);
    assert.throws(()=>sources.cite(ref(historical),"single"),/historical/);
});
test("scopes and delivery shapes have different, limited citation purposes",()=>{
    const scopes=ledger.additional.find(r=>r.feature==="scopes");
    const example=sources.cite(ref(scopes),"addon-outcome");
    assert.equal(example.row.status,401);
    assert.equal(example.row.environment,"developer");
    assert.equal(example.row.tokenType,"addon");
    assert.throws(()=>sources.cite(ref(scopes),"outcome"),/purpose/);
    for(const delivery of ledger.additional.filter(r=>r.feature==="delivery")){
        assert.ok(sources.cite(ref(delivery),"webhook").row.payload);
        assert.throws(()=>sources.cite(ref(delivery),"addon-outcome"),/purpose/);
    }
});
test("check registry and bytes before using a row",()=>{
    for(const change of [x=>x.additional.pop(),x=>x.additional.push(x.additional[0]),x=>x.elevation.runs.pop(),
        x=>x.elevation.runs[0].sha256="bad", x=>x.elevation.runs[0].calls++]) {
        const broken=structuredClone(ledger);
        change(broken);
        assert.throws(()=>registry(Buffer.from(JSON.stringify(broken,null,2)+"\n")),/ledger/);
    }
    const good=find("derive");
    const bytes=readFileSync(new URL("../../"+good.cassette,import.meta.url));
    assert.throws(()=>decode({...good,calls:good.calls+1},bytes),/count/);
    assert.throws(()=>decode({...good,sha256:"a".repeat(64)},bytes),/digest/);
    const changed=Buffer.from(bytes);
    changed[changed.indexOf("schemaVersion")]^=1;
    assert.notDeepEqual(JSON.parse(changed),JSON.parse(bytes));
    assert.throws(()=>decode(good,changed),/digest/);
    assert.throws(()=>decode({...good,recordedAt:"past"},bytes),/metadata/);
});
test("the default iterator exposes exactly the citable REST and supplemental rows",()=>{
    let rows=0,supplemental=0;
    for(const {record,run} of sources.runs()) {
        if(record.pool==="supplemental") supplemental+=run.rows.length;
        else {
            assert.ok(["derive","timing","interrupted","historical"].includes(record.pool));
            rows+=run.rows.length;
        }
    }
    assert.equal(rows,115170+783+28064+1211);
    assert.equal(supplemental,313);
});

test("membership checks on their own catch missing, duplicate and unregistered paths",async()=>{
    const {checkMembership}=await import("./recordings.mjs");
    const first={cassette:"one"},second={cassette:"two"};
    assert.equal(checkMembership([first,second],["one","two"]).size,2);
    assert.throws(()=>checkMembership([first,second],["one"]),/Missing/);
    assert.throws(()=>checkMembership([first,first],["one"]),/Duplicate/);
    assert.throws(()=>checkMembership([first],["one","two"]),/Unregistered/);
});
test("a citation cannot change the row that a subsequent caller sees",()=>{
    const location=ref(find("derive"));
    const {row}=sources.cite(location,"single");
    const status=row.status;
    assert.throws(()=>{row.status=0},TypeError);
    assert.throws(()=>{row.request.path="wrong"},TypeError);
    assert.equal(sources.cite(location,"single").row.status,status);
});

test("a new supplemental kind needs its own purpose",async()=>{
    const {checkPurpose}=await import("./recordings.mjs");
    for(const purpose of ["webhook","addon-outcome",undefined]) {
        assert.throws(()=>checkPurpose({pool:"supplemental",feature:"unregistered"},purpose),/purpose/);
    }
    const original={cassette:"a"};
    const {checkMembership}=await import("./recordings.mjs");
    const record=checkMembership([original],["a"]).get("a");
    assert.equal(Object.isFrozen(original),false);
    assert.equal(Object.isFrozen(record),true);
});
