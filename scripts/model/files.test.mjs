import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {readSet,writeDerived,writeJSON} from "./files.mjs";

const template={operationId:"op",claims:[]};
const data=new Map([["op",template]]);
test("regenerating derived data leaves authored decisions intact, including an empty observation set",t=>{
    const folder=mkdtempSync(join(tmpdir(),"model-"));
    t.after(()=>rmSync(folder,{force:true,recursive:true}));
    const path=join(folder,"derived","op.json");
    const source=join(folder,"operations","op.json");
    writeJSON(source,{authored:true});
    const read=()=>readSet("derived",["op"],folder);
    writeDerived(data,folder);
    const bytes=readFileSync(path);
    assert.deepEqual(read(),data);
    writeDerived(data,folder);
    assert.deepEqual(readFileSync(path),bytes);
    assert.deepEqual(JSON.parse(readFileSync(source)),{authored:true});
    assert.deepEqual(readdirSync(join(folder,"derived")),["op.json"]);
    writeFileSync(path,JSON.stringify({...template,operationId:"other"}));
    assert.throws(read,/identity.*op/);
    writeFileSync(path,"{}");
    assert.throws(read,/Invalid derived/);
    rmSync(path);
    symlinkSync(source,path);
    assert.throws(read,/regular file/);
    rmSync(path);
    assert.throws(read,/Missing derived.*op/);
    writeDerived(data,folder);
    writeFileSync(join(folder,"derived","extra.json"),"{}");
    assert.throws(read,/Unexpected.*extra/);
});
test("preflight rejects an unexpected filename or mismatched data before updating any file",t=>{
    const folder=mkdtempSync(join(tmpdir(),"model-"));
    t.after(()=>rmSync(folder,{force:true,recursive:true}));
    for(const [id,value] of [["second",template],["../stray",{operationId:"../stray",claims:[]}],["second",{}]]) {
        assert.throws(()=>writeDerived(new Map([...data,[id,value]]),folder),/Invalid|identity/);
        assert.deepEqual(readdirSync(folder),[]);
    }
});
