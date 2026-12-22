import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync,rmSync,writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as loader from "../model/recordings.mjs";
import { receipt,verifyReceipt } from "./receipt.mjs";
import { decideAll } from "./decisions.mjs";

function sample() {
    const use={wire:"/schema/enum",operation:"one",from:{absent:true},to:{value:["x"]},
        counts:{both:0,official:0,local:0,consistent:1,indeterminate:0},unseen:1,
        witnesses:{consistent:[{row:"test.json#rows/0"}]}};
    const sealed={supports:1,contradicts:0,unsupported:0};
    return decideAll({inputs:{},operations:[{operation:"one",coverage:{rows:2}}],differences:[{pointer:"/a",uses:[use]}],
        sealed:{heldOut:{...sealed},other:{...sealed}}});
}
test("reject changed totals, an unaccounted row, a missing witness and malformed sealed counts",()=>{
    for(const [cause,corrupt] of [
        [/operations/,d=>delete d.operations],
        [/operations/,d=>d.operations.push(d.operations[0])],
        [/operations/,d=>delete d.operations[0].operation],
        [/differences/,d=>delete d.differences[0].uses],
        [/coverage/,d=>delete d.operations[0].coverage],
        [/differences/,d=>delete d.differences],
        [/sealed pools/,d=>delete d.sealed],
        [/witnesses/,d=>delete d.differences[0].uses[0].witnesses],
        [/witnesses/,d=>d.differences[0].uses[0].witnesses.unrelated=[]],
        [/witnesses/,d=>d.differences[0].uses[0].witnesses.both=[]],
        [/witnesses/,d=>d.differences[0].uses[0].witnesses.consistent="x"],
        [/outcomes/,d=>delete d.differences[0].uses[0].counts.local],
        [/totals/,d=>d.counts.regularity++],
        [/one .+type|one .+enum/,d=>d.differences[0].uses[0].unseen--],
        [/witnesses/,d=>d.differences[0].uses[0].witnesses={}],
        [/sealed counts/,d=>d.sealed.other.key=1],
        [/sealed counts/,d=>d.sealed.other.supports=-1],
        [/sealed pools/,d=>d.sealed.example={}],
    ]) {
        const value=sample();
        corrupt(value);
        assert.throws(()=>receipt(value),cause);
    }
});
test("check recomputation and any retained output independently of the digest file",t=>{
    const dir=mkdtempSync(join(tmpdir(),"decompose-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const value=sample(),pin=receipt(value),path=join(dir,"output.json");
    verifyReceipt(sample(),pin,path);
    const wrong=sample();
    wrong.differences[0].uses[0].witnesses.consistent[0].row="other.json#rows/1";
    assert.throws(()=>verifyReceipt(wrong,pin,path),/digest/);
    value.sealed.heldOut.contradicts++;
    assert.equal(receipt(value).citableSHA256,pin.citableSHA256);
    assert.throws(()=>verifyReceipt(value,pin,path),/digest/);
    writeFileSync(path,JSON.stringify(value)+"\n");
    assert.throws(()=>verifyReceipt(sample(),pin,path),/Stale output/);
});
test("the private iterator is not part of the recording API",()=>{
    assert.equal(loader.sealedAudit.length,0);
    assert.deepEqual(Object.keys(loader).sort(),["aggregate","checkLedger","checkMembership","checkPurpose",
        "checkedSealed","compareSealed","decode","derivationPools","evidenceFiles","measuredUnits","measuredWindows","recordings","registry","sealedAudit","sealedDecomposition","sealedInventory","sealedProposal","supplement"]);
});
test("schema as a header name cannot turn a new header into a contract restriction",()=>{
    const use={operation:"one",wire:"/responses/200/headers/schema",from:{absent:true},to:{value:{schema:{type:"string"}}},
        counts:{consistent:1}};
    assert.equal(decideAll({differences:[{pointer:"/p",uses:[use]}]}).differences[0].action,"provisional-drop");
});
