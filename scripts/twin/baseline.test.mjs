import test from "node:test";
import assert from "node:assert/strict";
import { checkPools, measure, rowsAccounted } from "./baseline.mjs";
import { emulatorSettings } from "../../testkit/emulator.mjs";

const stub = { role: "owner", plan: "TRIAL", region: "global", tokenType: "apiKey", settings: "first",
    operationId: "createTag", method: "POST", status: 201,
    request: { path: "/workspaces/000000000000000000000001/tags", query: {}, body: { name: "Never included" } },
    response: { id: "recorded", workspaceId: "workspace", name: "Never included", archived: false },
};
const derive = { pool:"derive", feature: "capabilities", cassette: "test.json", calls: 3 };
const historical = { pool:"historical", feature: "matrix", cassette: "spec/evidence/role-access-matrix.json", calls: 2 };
const fixture = { records: new Map([["one", derive],["two", historical]]), fingerprint: "test",
    deliveries: {}, scopes: [], synthetic: [], actionFor: () => "tags.create",
    load: source => source === historical ? {rows: [{status:200}, {status:null}]} : {
        recordedAt:"2026-12-01T00:00:00Z",settings:{first:emulatorSettings()},
        // A second success status retains the same vocabulary while testing a status mismatch.
        rows:[stub, { ...stub, status:202 }, { ...stub, status:null, response:null }],
    } };
test("every pool, family and row is counted without outputting the raw reply or request", async () => {
    const result = await measure(fixture);
    assert.equal(result.fidelityPass, false);
    assert.equal(result.totals.rows, 5);
    assert.equal(result.totals.http, 3);
    assert.equal(result.totals.matched, 1);
    assert.equal(result.totals.mismatched, 1);
    assert.equal(result.totals["not-comparable"], 3);
    assert.equal(result.pools.historical.reasons["request-withheld"], 1);
    assert.equal(result.families.tags.rows, 5);
    assert.equal(result.recordings[0].rows.length, 3);
    assert.equal(JSON.stringify(result).includes("Never included"), false);
    assert.deepEqual(result, await measure(fixture));
    assert.throws(() => rowsAccounted({...result.totals,rows: 6}), /account/);
});

test("an unexpected harness error or a changed row count fails the measurement", async () => {
    await assert.rejects(measure({...fixture, load() {throw new Error("broken");}}), /broken/);
    await assert.rejects(measure({...fixture, records:new Map([["one",{...derive,calls:4}]])}), /count/);
});

test("sealed pools reveal aggregate counts only, even when there is a mismatch", async () => {
    for (const [feature,pool] of [["validation","heldOut"],["lists","other"]]) {
        const file = { ...derive, feature, pool, cassette: "sealed-ref.json" };
        const result = await measure({ ...fixture, records: new Map([["one",file]]) });
        assert.equal(result.pools[pool].rows,3);
        assert.ok(result.pools[pool].mismatched >= 1);
        assert.equal(result.families.tags.rows,3);
        assert.equal(result.recordings.length,0);
        assert.equal(JSON.stringify(result).includes("sealed-ref"),false);
    }
});

test("count the potential ceiling, pin pool sizes and reject unknown groups", async () => {
    const result=await measure(fixture);
    assert.equal(result.totals.ceiling,2);
    assert.equal(result.pools.derive.files,1);
    assert.equal(result.pools.derive.families.tags.rows,3);
    assert.throws(()=>checkPools(result),/inventory/);
    const counts={historical:[1211,27,1],heldOut:[61984,1,446],other:[2068,1,36],timing:[783,0,3],
        derive:[115325,2,389],interrupted:[28064,3,43]};
    const pools=Object.fromEntries(Object.entries(counts).map(([p,[rows,missing,files]])=>[p,{rows,http:rows-missing,files}]));
    const report={pools,totals:{rows:209435,http:209401}};
    checkPools(report);
    assert.throws(()=>checkPools({...report,pools:{...pools,external:{rows:0}}}),/inventory/);
    pools.heldOut.rows++;
    assert.throws(()=>checkPools(report),/heldOut/);
});

test("reject invalid shapes before dispatch and flag a rewritten request in the measured report",async()=>{
    const record={...derive,cassette:"capabilities-audit-owner-001.json",calls:1};
    const sample={ ...fixture,records:new Map([["audit",record]]) };
    const rows=(row)=>({...sample,load:()=>({...fixture.load(record),rows:[row]})});
    await assert.rejects(measure(rows({...stub,response:{outsideVocabulary:42}})),/audit-owner.*createTag/);
    const result=await measure(rows({...stub,operationId:"searchAuditLogs"}));
    assert.equal(result.recordings[0].rows[0][result.columns.indexOf("requestRewrittenByProbe")],true);
});

test("the ceiling excludes owner reads and null bodies and includes a recorded 204", async () => {
    const record={...derive, calls:4};
    const source={...fixture, records:new Map([["run",record]]), load() {
        return {...fixture.load(record),rows:[stub,
            {...stub,operationId:"getWorkspaceInfo",method:"GET",status:200,request:{path:"/workspaces/000000000000000000000001",query:{}}},
            {...stub,response:null,status:200}, {...stub,response:null,status:204}]};
    }};
    const result=await measure(source);
    assert.equal(result.totals.ceiling,2);
    assert.throws(()=>rowsAccounted({...result.totals,ceiling:0}),/ceiling/);
});

test("the ceiling excludes a body with a lost field, by the field list of the recorder at that time", async () => {
    const batch={...stub,operationId:"getMultipleTimeEntries",status:200,response:[],
        request:{path:"/workspaces/000000000000000000000001/time-entries/batch",query:{},body:{}}};
    const period={...stub,operationId:"createTimeOffRequest",status:200,
        request:{path:"/workspaces/000000000000000000000001/time-off/policies/000000000000000000000005/requests",query:{},body:{}}};
    // The recorder keeps timeEntryIds from 13 December 2026, 09:27:51Z.
    for (const [recordedAt,ceiling] of [["2026-12-13T09:27:50Z",0],["2026-12-13T09:27:51Z",1]]) {
        const source={...fixture,records:new Map([["run",{...derive,calls:2}]]),
            load:()=>({...fixture.load(derive),recordedAt,rows:[batch,period]})};
        assert.equal((await measure(source)).totals.ceiling,ceiling);
    }
});

test("a broken measurement exits 2 and prints the source fault", async t=>{
    const {spawnSync}=await import("node:child_process");
    const {mkdirSync,mkdtempSync,copyFileSync,writeFileSync,rmSync,symlinkSync}=await import("node:fs");
    const {tmpdir}=await import("node:os");
    const {join}=await import("node:path");
    const dir=mkdtempSync(join(tmpdir(),"measurement-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    const child=join(dir,"twin");
    mkdirSync(child);
    copyFileSync(new URL("baseline.mjs",import.meta.url),join(child,"baseline.mjs"));
    for(const name of ["projection.mjs","replay.mjs","sent-body.mjs"])symlinkSync(new URL(name,import.meta.url),join(child,name));
    symlinkSync(new URL("../model/",import.meta.url),join(dir,"model"),"dir");
    symlinkSync(new URL("../live/",import.meta.url),join(dir,"live"),"dir");
    writeFileSync(join(child,"sources.mjs"),'export function baselineSources(){throw new Error("invalid corpus")} export function measureDeliveries(){}');
    // Exercise the entry point through an alias, as on macOS /var.
    symlinkSync(child,join(dir,"alias"),"dir");
    const r=spawnSync(process.execPath,[join(dir,"alias","baseline.mjs")],{encoding:"utf8"});
    assert.equal(r.status,2);
    assert.match(r.stderr,/invalid corpus/);
    const { pathToFileURL }=await import("node:url");
    const { existsSync }=await import("node:fs");
    const imported=spawnSync(process.execPath,["--input-type=module","-e",
        "await import(process.argv[2])","not-a-file",pathToFileURL(join(child,"baseline.mjs")).href],
        {cwd:dir,encoding:"utf8"});
    assert.equal(imported.status,0,imported.stderr);
    assert.equal(imported.stderr,"");
    assert.equal(imported.stdout,"");
    assert.equal(existsSync(join(dir,"output")),false);
});

test("the summary renders sorted pool and family evidence including zero status agreements", async () => {
    const {summary}=await import("./baseline.mjs");
    const result=await measure(fixture);
    const lines=summary({...result,projectionHashes:{}}).split("\n");
    assert.ok(lines.includes("| Group | Rows | HTTP | Matched | Mismatched | Not comparable | Ceiling | Same status | Code differences | Last-Page differences |"));
    assert.ok(lines.includes("| derive | 3 | 2 | 1 | 1 | 1 | 2 | 1 | 0 | 0 |"));
    assert.ok(lines.includes("| historical | 2 | 1 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |"));
    assert.ok(lines.includes("| tags | 5 | 3 | 1 | 1 | 3 | 2 | 1 | 0 | 0 |"));
    assert.ok(lines.findIndex(s=>s.startsWith("- derive —")) < lines.findIndex(s=>s.startsWith("- historical —")));
});

test("a stored successful probe body contributes no possible credit across all buckets", async()=>{
    const captured={...derive,cassette:"capabilities-profile-field-001.json",calls:1};
    const data=await measure({...fixture,records:new Map([["one",captured]]),load(){
        return {...fixture.load(captured),rows:[{...stub,operationId:"updateMemberProfile"}]};
    }});
    for(const bucket of [data.totals,data.pools.derive,data.families.tags,data.pools.derive.families.tags]){
        assert.equal(bucket.ceiling,0);
        assert.equal(bucket.reasons["body-written-by-probe"],1);
    }
});

test("changing any recorded pool count fails the history check",async()=>{
    const {checkHistory}=await import("./history.mjs");
    const {default:history}=await import("../../docs/twin-baseline-history.json",{with:{type:"json"}});
    const last=history.runs.at(-1);
    const group=key=>Object.fromEntries(history.columns.map((name,i)=>[name,last[key][i]]));
    const report={fingerprint:last.input,totals:group("total"),pools:{heldOut:group("heldOut"),other:group("other")}};
    checkHistory(report);
    assert.throws(()=>checkHistory({...report,fingerprint:"changed"}),/fingerprint/);
    for(const key of ["heldOut","other","total"]){
        const wrong=structuredClone(last);
        wrong[key][2]++;
        assert.throws(()=>checkHistory(report,wrong),new RegExp(key));
    }
});

test("uncited request rewrites are dispatched but cannot earn credit or raise the ceiling",async t=>{
    const {rules}=await import("./probe-writes.mjs");
    const original=await measure(fixture);
    const dummy={file:"fixture",kind:"request",lines:[1],ops:["createTag"],matches:/^capabilities\//,predicate:()=>true};
    rules.push(dummy);
    t.after(()=>rules.splice(rules.indexOf(dummy),1));
    const result=await measure(fixture);
    assert.equal(result.totals.matched,0);
    assert.equal(result.totals.ceiling,0);
    assert.equal(result.totals.reasons["request-rewritten-by-probe"],1);
    assert.equal(result.totals.mismatched,1);
    const local=result.columns.indexOf("localStatus");
    assert.equal(result.recordings[0].rows[0][local],201);
    for(const [i,row] of result.recordings[0].rows.entries()){
        assert.equal(row[result.columns.indexOf("requestRewrittenByProbe")],true);
        assert.equal(row[local],original.recordings[0].rows[i][local]);
    }
});

test("only pure extra fields count on the appropriate side of the recorder change", async () => {
    for (const [recordedAt,expected] of [
        ["2026-12-14T12:45:15.999Z",{early:1,current:0}],
        ["2026-12-14T12:45:16.000Z",{early:0,current:1}],
    ]) {
        const rows=[{...stub,response:{id:"x"}},{...stub,status:202,response:{id:"x"}},
            {...stub,response:{id:null}},{...stub,lastPage:true,response:{id:"x"}}];
        const run={...fixture.load(derive),recordedAt,rows};
        const result=await measure({...fixture,records:new Map([["x",{...derive,calls:4}]]),load:()=>run});
        assert.deepEqual(result.totals.extraKeysOnly,expected);
        const changes = result.recordings[0].rows[0][result.columns.indexOf("differences")];
        assert.deepEqual(changes.map(([,path])=>path).sort(),["/archived","/name","/workspaceId"]);
        assert.equal(result.totals.mismatched,4);
    }
});

test("the decision run refers to the JSON artifact, independently hashed before sealing", async () => {
    const {default:history}=await import("../../docs/twin-baseline-history.json",{with:{type:"json"}});
    // Independently measured at 50ef239e, mission/runs/W1-S0-baseline-sha-01.txt line 2.
    assert.equal(history.runs[0].twinBaselineJsonSha256,"9d610e53346a3371da8f35082be3b9f584042c90a9a4a47c00b8ba6a73ad597a");
});

test("age of the recorder must be known before scoring a dispatched row", async () => {
    for (const recordedAt of ["not a time","1","2026-02-14T00:00:00+00:00","2026-02-30T12:00:00Z"]) {
        await assert.rejects(measure({...fixture,load:r=>({...fixture.load(r),recordedAt})}),/recording date/);
    }
});

test("only subsequent dispatches carry an unknown-outcome tag, including in the counts", async () => {
    const rows=[stub,{...stub,status:null,response:null},stub];
    for (const feature of ["capabilities","lists"]) {
        const data=await measure({...fixture,records:new Map([["run",{...derive,feature,pool:feature==="lists"?"other":"derive"}]]),
            load:()=>({...fixture.load(derive),rows})});
        assert.equal(data.totals.afterUnknownOutcome,1);
        assert.equal(data.totals.http,2);
        assert.equal(data.totals["not-comparable"],1);
        if (feature === "lists") assert.deepEqual(data.recordings,[]);
        else {
            const column=data.columns.indexOf("tags");
            assert.deepEqual(data.recordings[0].rows.map(r=>r[column]),[[],[],["after-unknown-outcome"]]);
        }
    }
});

test("count files without extended keys once, inspecting selected rows only", async () => {
    const names=["templates","templates-more","other"];
    const records=new Map(names.map(name=>[name,{...derive,cassette:"capabilities-"+name+"-001.json",calls:2}]));
    const row={...stub,operationId:"getTemplate",response:{id:"x"}};
    const data=await measure({...fixture,records,load:source=>({...fixture.load(source),
        rows:[row,source===records.get("templates")?{...row,response:[{entries:[]}]}:{...stub,response:{projectsAndTasks:[]}}]})});
    assert.deepEqual(data.extensions,{"elevation-templates:18":{selected:2,withoutKeys:1}});
});

test("the history digest covers every row and the final newline",async()=>{
    const {checkReportDigest}=await import("./history.mjs");
    // Independent SHA-256 of the bytes {}, LF.
    const expected={twinBaselineJsonSha256:"ca3d163bab055381827226140568f3bef7eaac187cebd76878e0b63e9e442356"};
    checkReportDigest({},expected);
    assert.throws(()=>checkReportDigest({rows:[]},expected),/report digest/);
});

test("pool migrations preserve every baseline count and identify both measurements",async()=>{
    const {checkMigration}=await import("./history.mjs");
    const old={commit:"d".repeat(40),input:"e".repeat(64),twinBaselineJsonSha256:"f".repeat(64),repeats:2,
        total:[10,9,3,5,2],heldOut:[3,2,0,1,2],other:[2,2,1,1,0]};
    const next={...old,commit:"a".repeat(40),input:"b".repeat(64),twinBaselineJsonSha256:"c".repeat(64)};
    checkMigration(old,next);
    for(const key of ["commit","input","twinBaselineJsonSha256"]) {
        assert.throws(()=>checkMigration(old,{...next,[key]:old[key]}),/distinct/);
    }
    assert.throws(()=>checkMigration({...old,input:1},next),/Invalid baseline/);
    assert.throws(()=>checkMigration({...old,repeats:1},next),/two/);
    const {checkMigrations}=await import("./history.mjs");
    checkMigrations([old,{...next,migrationFrom:old.commit}]);
    assert.throws(()=>checkMigrations([{...old,migrationFrom:old.commit}]),/predecessor/);
    assert.throws(()=>checkMigrations([old,{...next,migrationFrom:"wrong"}]),/predecessor/);
    assert.throws(()=>checkMigrations([old,next]),/predecessor/);
    checkMigrations();
    assert.throws(()=>checkMigrations([old,{...next,migrationFrom:old.commit,total:[1]}]),/counts/);
    for(const key of ["commit","input","twinBaselineJsonSha256"]) for(const value of ["?", "x".repeat(next[key].length), ""]) {
        assert.throws(()=>checkMigration(old,{...next,[key]:value}),/Invalid baseline/);
    }
    for(const key of ["total","heldOut","other"]) for(const i of [0,1,2,3,4]){
        const changed=structuredClone(next);
        changed[key][i]++;
        assert.throws(()=>checkMigration(old,changed),new RegExp("counts.*"+key));
    }
    assert.throws(()=>checkMigration(old,{...next,repeats:1}),/two/);
});
test("a null settings profile is invalid even when the label is registered",async()=>{
    const source={...fixture,load:r=>({...fixture.load(r),settings:{first:null}})};
    await assert.rejects(measure(source),/Unknown settings profile/);
});


test("baseline requires a ledger pool even for a recognizable fixture",async()=>{
    await assert.rejects(measure({...fixture,records:new Map([["one",{...derive,pool:undefined}]])}),/recording pool/);
});
