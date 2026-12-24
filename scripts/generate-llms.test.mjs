import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {check,render} from "./generate-llms.mjs";

const ROOT=fileURLToPath(new URL("../",import.meta.url));
const committed=readFileSync(join(ROOT,"llms.txt"),"utf8");

// Reads the checkout, replacing one JSON file with an edited copy.
function perturbed(path,edit) {
    return path2=>{
        const text=readFileSync(join(ROOT,path2),"utf8");
        if(path2!==path)return text;
        const data=JSON.parse(text);
        edit(data);
        return JSON.stringify(data);
    };
}

test("the committed llms.txt matches a fresh build",()=>{
    assert.deepEqual(check(render(),committed),[]);
});

test("a changed model value makes the check fail until regenerated",()=>{
    const read=perturbed("spec/model/behavior-model.json",model=>{
        model.policies.policies.find(p=>p.id==="retry.transport").value=7;
    });
    const fresh=render({read});
    assert.match(fresh,/Reads retry at most 7 times/);
    assert.equal(check(fresh,committed).length,1);
});

test("a removed public export makes the check fail",()=>{
    const read=perturbed("spec/surface/sdk-public-api.json",api=>{delete api.subpaths["./money"];});
    const fresh=render({read});
    const subpaths=Number(/ and (\d+) subpaths/.exec(committed)[1]);
    assert.match(fresh,new RegExp(` and ${subpaths-1} subpaths`));
    assert.doesNotMatch(fresh,/`operation-receipt`, `money`/);
    assert.equal(check(fresh,committed).length,1);
});

test("an example importing an entry point the SDK does not export cannot be indexed",()=>{
    const read=perturbed("spec/surface/sdk-public-api.json",api=>{delete api.subpaths["./report-query"];});
    assert.throws(()=>render({read}),/imports \.\/report-query, which the SDK does not export/);
});

test("an example without a row in examples/README.md cannot be indexed",()=>{
    const read=path=>{
        const text=readFileSync(join(ROOT,path),"utf8");
        return path==="examples/README.md"?text.replace(/^.*`node examples\/plan\.mjs`.*\n/m,""):text;
    };
    assert.throws(()=>render({read}),/examples\/README\.md has no row for plan\.mjs/);
});

test("a policy the index needs must exist in the model",()=>{
    const read=perturbed("spec/model/behavior-model.json",model=>{
        model.policies.policies=model.policies.policies.filter(p=>p.id!=="paging.walk");
    });
    assert.throws(()=>render({read}),/no policy paging\.walk/);
});
