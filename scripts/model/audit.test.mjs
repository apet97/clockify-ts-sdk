import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {aggregate} from "./recordings.mjs";
import {writeDerived} from "./files.mjs";
import {derive} from "./derive.mjs";
import {tally} from "./counter.mjs";
import {publicAudit,publish,singleFileSupport} from "./audit.mjs";

function fixture() {
    const operationId="getA",op={operationId,official:{method:"GET"}};
    const row={operationId,role:"admin",status:200,method:"GET"};
    const data={record:{pool:"derive",feature:"testkit",cassette:"spec/evidence/test.json"},run:{rows:[row]}};
    const corpus={*runs(pools){if(!pools || pools.includes("derive"))yield data;},cite(){return {...data,row,index:0};}};
    const ops=new Map([[operationId,op]]),resources=new Map();
    const {files,facts,shared}=derive([...ops.values()],corpus);
    const index=new Map([...facts].map(([id,{claim,operation}])=>[id,{claim,op:ops.get(operation)}]));
    const model={ops,resources,index,unknownOnly:[],corpus,facts,names:new Set()};
    const score=status=>{
        const claimMap=new Map([[operationId,files.get(operationId).claims]]);
        const {compare,totals}=tally(claimMap,[],[shared]);
        const record={pool:"heldOut",cassette:"secret/path.json",feature:"testkit"};
        aggregate([{record,run:{rows:[{...row,status}]}}],"audit",compare);
        return totals();
    };
    return {model,files,score};
}

test("only sealed family counts can change and an invalid comparison preserves both prior files",t=>{
    const root=mkdtempSync(join(tmpdir(),"audit-"));
    t.after(()=>rmSync(root,{force:true,recursive:true}));
    const path=join(root,"audit.json"),derived=()=>readFileSync(join(root,"derived/getA.json"),"utf8");
    function save(status) {
        const {model,files,score}=fixture();
        const report=publicAudit(model),sealed=score(status);
        publish(path,report,sealed);
        writeDerived(files,root);
        const {sealed:result,...citable}=JSON.parse(readFileSync(path));
        assert.doesNotMatch(JSON.stringify(result),/secret|getA|admin|path|rows/);
        return {errors:result.heldOut.errors,citable:JSON.stringify(citable),derived:derived()};
    }
    const first=save(200);
    assert.equal(first.errors.supports,1);
    const good=readFileSync(path,"utf8");
    assert.ok(good.split("\n").some(line=>line.trim()==='"scans": ['));
    save(200);
    assert.equal(readFileSync(path,"utf8"),good);
    for(const [value,result] of [[403,"contradicts"],[null,"unsupported"]]) {
        const next=save(value);
        assert.ok(next.errors[result]>first.errors[result]);
        assert.equal(next.derived,first.derived);
        assert.equal(next.citable,first.citable);
    }
    const before=readFileSync(path,"utf8");
    assert.throws(()=>save("getA"),{message:"Invalid sealed input (heldOut)"});
    assert.equal(readFileSync(path,"utf8"),before);
    assert.equal(derived(),first.derived);
    const {model,score}=fixture(),audit=publicAudit(model);
    for(const change of [x=>x.secret=1,x=>x.other.getA={},x=>x.heldOut.errors.rows=2,
        x=>x.heldOut.errors.supports--,x=>x.other.errors.unsupported=-1,x=>x.other.errors.supports=0.1]) {
        const sealed=score(200);change(sealed);
        assert.throws(()=>publish(path,audit,sealed),{message:"Invalid sealed totals"});
        assert.equal(readFileSync(path,"utf8"),before);
    }
    writeFileSync(path,"{}");
    assert.throws(()=>publish(path,audit,score(200),true),/Stale audit/);
    assert.equal(readFileSync(path,"utf8"),"{}");
});

test("one recording can support multiple claims, but an unresolved scan does not supply evidence",()=>{
    const scope=(n,supports)=>({fileCount:n,pools:{derive:{supports}}});
    const report={scans:[scope(1,7),scope(2,3),scope(1,0),scope(0,0)],claims:{
        status:{label:"observed",scan:0},
        field:{label:"observed",scan:0},
        observedTwice:{label:"observed",scan:1},
        stored:{label:"inferred",scan:0},
        unresolved:{label:"unknown",scan:2},
        purpose:{label:"documented",scan:3},
        read:{label:"inferred",scan:3},
    }};
    assert.deepEqual(singleFileSupport(report),{observed:2,inferred:1});
});

test("the audit publishes its provenance notes",()=>{
    const {model}=fixture(),audit=publicAudit(model);
    assert.ok(Array.isArray(audit.notes) && audit.notes.length>0 && audit.notes.every(n=>typeof n==="string" && n.trim()));
    const committed=JSON.parse(readFileSync(new URL("../../spec/model/audit.json",import.meta.url),"utf8"));
    assert.deepEqual(committed.notes,audit.notes);
    assert.ok(committed.notes.some(n=>n.includes("capabilities-spot-check")),"E3: the spot-check provenance note");
});
