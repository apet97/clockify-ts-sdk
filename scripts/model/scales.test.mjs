import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {scaleStatement,supportsScale,verifyScale} from "./scales.mjs";

const recording=JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/invoice-units.json",import.meta.url)));
const record={cassette:"spec/evidence/recordings/invoice-units.json",pool:"measured",feature:"units"};
const context={role:"owner",plan:"ENTERPRISE",tokenType:"apiKey",environment:"developer"};
const rows=recording.rows.map(row=>({...row,...context}));
const corpus=(source=rows)=>({cite(location) {
    const index=Number(location.split("#rows/")[1]);
    return {record,index,run:{recordedAt:recording.recordedAt,rows:source},row:source[index]};
}});
const pick=(...indexes)=>indexes.map(i=>({record,row:rows[i]}));
const claim=(op,value,indexes)=>({id:op+".scale."+value.field,family:"effect",subject:"scale",field:value.field,
    statement:scaleStatement(value),context,label:"observed",
    evidence:[{kind:"recording",rows:indexes.map(i=>record.cassette+"#rows/"+i)}],value:{rule:"scale",...value}});

test("the import fixes which invoice item field carries the ×100",()=>{
    const evidence=pick(1,2,4,5);
    assert.ok(supportsScale("addInvoiceItem",evidence,{field:"quantity",base:"hours",factor:100}));
    assert.ok(supportsScale("addInvoiceItem",evidence,{field:"unitPrice",base:"rate",factor:1}));
    // amount = quantity × unitPrice / 100 alone would also fit the swapped reading; the import refuses it.
    assert.ok(!supportsScale("addInvoiceItem",evidence,{field:"quantity",base:"hours",factor:1}));
    assert.ok(!supportsScale("addInvoiceItem",evidence,{field:"unitPrice",base:"rate",factor:100}));
    assert.ok(!supportsScale("addInvoiceItem",pick(1,4,5),{field:"quantity",base:"hours",factor:100}),"no entry, no hours");
});

test("a replacement reads the percents back ×100 and applies discountPercent as a plain percent",()=>{
    assert.ok(supportsScale("updateInvoice",pick(6),{field:"tax",base:"percent",factor:100}));
    assert.ok(supportsScale("updateInvoice",pick(7),{field:"tax2",base:"percent",factor:100}));
    assert.ok(supportsScale("updateInvoice",pick(8),{field:"discount",base:"percent",factor:100}));
    assert.ok(supportsScale("updateInvoice",pick(8),{field:"discountPercent",base:"percent",factor:1}));
    assert.ok(!supportsScale("updateInvoice",pick(8),{field:"discount",base:"percent",factor:1}));
    assert.ok(!supportsScale("updateInvoice",pick(6),{field:"discount",base:"percent",factor:100}),"discount was not sent there");
});

test("verifyScale accepts the model's claims and refuses a changed recording or factor",()=>{
    const quantity=claim("addInvoiceItem",{field:"quantity",base:"hours",factor:100},[1,2,4,5]);
    const {scan}=verifyScale(corpus(),{operationId:"addInvoiceItem"},quantity);
    assert.equal(scan.rows,4);
    assert.deepEqual(Object.keys(scan.pools),["measured"]);
    assert.throws(()=>verifyScale(corpus(),{operationId:"addInvoiceItem"},
        claim("addInvoiceItem",{field:"quantity",base:"hours",factor:1},[1,2,4,5])),/disagrees with the cited rows/);
    // A re-recording where Clockify stopped scaling the quantity breaks the claim.
    const drifted=structuredClone(rows);
    drifted[4].response.items[0].quantity=1.5;
    assert.throws(()=>verifyScale(corpus(drifted),{operationId:"addInvoiceItem"},quantity),/disagrees with the cited rows/);
    assert.throws(()=>verifyScale(corpus(),{operationId:"addInvoiceItem"},{...quantity,statement:"Changed."}),/inconsistent scale statement/);
    assert.throws(()=>verifyScale(corpus(),{operationId:"addInvoiceItem"},{...quantity,context:{...context,plan:"FREE"}}),
        /unverified scale context/);
});
