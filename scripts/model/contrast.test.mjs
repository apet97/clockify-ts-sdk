import {settings} from "./context.mjs";
import {recordings} from "./recordings.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { contrast,contrasts,subject } from "./contrast.mjs";

function make(variant,forced,status=forced?403:201,second=false) {
    const record={feature:"testkit",pool:"derive",cassette:variant+".json",workspaceIdSha256:"test"};
    const row={settings:"config",operationId:"createProject",path:"/projects",role:"member",
        tokenType:"apiKey",plan:"TRIAL",region:"global",method:"POST",status,
        request:{path:"/projects",query:{},body:{archived:false}}};
    const run={recordedAt:"2026-12-17T00:00:00Z",settings:{config:{onlyAdminsCreateProject:forced,forceTasks:second}},rows:[row]};
    return {record,row,run};
}
const corpus=(...items)=>({*runs(pools){
    assert.deepEqual(pools,["derive","timing"]);
    yield* items;
}});
test("a named condition requires a different HTTP outcome with all other retained controls fixed",()=>{
    const base=make("a",false),changed=make("b",true);
    assert.equal(contrast(base,changed),"onlyAdminsCreateProject");
    assert.equal(contrast(base,make("c",true,201)),undefined);
    assert.equal(contrast(base,make("c",true,403,true)),undefined);
    assert.equal(contrast(base,make("c",false,403)),undefined);
    for(const mutate of [
        x=>x.row.role="owner",x=>x.row.entity={archived:true},x=>x.row.operationId="other",
        x=>x.row.status=null,x=>x.row.request.body.archived=true,x=>x.row.request.query.tags=["one"],
        x=>x.record.pool="interrupted",x=>x.record.workspaceIdSha256="elsewhere",x=>delete x.row.request,
        x=>x.row.observed="owner-created-target",x=>delete x.run.settings.config.forceTasks,
        x=>x.run.settings.config.onlyAdminsCreateProject=["ADMINS"],
    ]) {
        const other=make("x",true);mutate(other);
        assert.equal(contrast(base,other),undefined);
    }
});
test("a monotone order, an unchanged response and a noisy control cannot become a setting witness",()=>{
    const a=make("a",false),b=make("b",true);
    const key=subject(a);
    const index=contrasts(corpus(a,b,make("c",false)));
    const values=index.get(key).get("onlyAdminsCreateProject");
    assert.deepEqual(values.get(false),["a.json#rows/0","b.json#rows/0"]);
    assert.deepEqual(values.get(true),["b.json#rows/0","a.json#rows/0"]);
    for(const group of [[a],[a,make("c",true,201)],[a,b,make("c",true,500)],[a,make("c",true,403,true)]]) {
        assert.equal(contrasts(corpus(...group)).size,0);
    }
});
test("pinned recordings reproduce every isolated switch and contain no profile keys",()=>{
    const corpus=recordings(),pairs=contrasts(corpus);
    const switches=new Set();
    let n=0;
    for(const group of pairs.values())for(const [name,conditions] of group)for (const [value,rows] of conditions){
        const [a,b]=rows.map(ref=>corpus.cite(ref,"sequence"));
        assert.equal(contrast(a,b),name);
        assert.equal(settings(a)[name],value);
        switches.add(name);
        n++;
    }
    assert.deepEqual([pairs.size,n,switches.size],[87,194,17]);
});

test("a projected setting cannot be the named cause of a different status",()=>{
    const base=make("a",false),other=make("b","redacted",403);
    assert.equal(contrast(base,other),undefined);
    assert.equal(contrast(other,base),undefined);
    assert.equal(contrasts(corpus(base,other)).size,0);
});
