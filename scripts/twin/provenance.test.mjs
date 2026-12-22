import assert from "node:assert/strict";
import test from "node:test";
import { rules } from "./probe-writes.mjs";
import { projection } from "./projection.mjs";
import { compare } from "./score.mjs";

test("a stored request cannot earn credit unless its pre-send source is cited", t=>{
    const record={feature:"capabilities",cassette:"capabilities-templates-001.json"};
    const row={operationId:"createMany",request:{query:{},body:[{projectsAndTasks:[]}]},
        status:201,response:{id:"example"}};
    const reply={status:201,body:{id:"local"},provenance:"synthetic"};
    const score=(changes={})=>compare(row,{...reply,...changes},projection(record,row));
    assert.equal(score().result,"matched");
    const rule=rules.find(r=>r.kind==="request"&&r.file==="elevation-templates");
    const citation=rule.citation;
    t.after(()=>{rule.citation=citation});
    delete rule.citation;
    assert.equal(score().reason,"request-rewritten-by-probe");
    assert.equal(score().result,"not-comparable");
    assert.equal(score({status:400}).reason,"status");
    assert.equal(score({body:{}}).reason,"missing-key");
    assert.equal(score({provenance:"unknown"}).result,"mismatched");
    rule.citation={...citation,sha256:"changed"};
    assert.equal(score().result,"not-comparable");
});

test("all eight request rewrites are traced to input fixed before the send",()=>{
    const requests=rules.filter(r=>r.kind==="request");
    assert.equal(requests.length,8);
    for(const r of requests){
        assert.ok(r.source,r.file);
        assert.equal(r.source,r.citation?.sha256,r.file);
    }
});

test("a change to the template empty-array helper removes credit from its stored request",async t=>{
    const {mkdtempSync,readFileSync,writeFileSync,rmSync,mkdirSync}=await import("node:fs");
    const {tmpdir}=await import("node:os");
    const {join}=await import("node:path");
    const {pathToFileURL}=await import("node:url");
    const dir=mkdtempSync(join(tmpdir(),"request-source-"));
    t.after(()=>rmSync(dir,{recursive:true,force:true}));
    for(const sub of ["live","twin"])mkdirSync(join(dir,sub));
    for(const rule of rules.filter(r=>r.kind==="request")){
        const file=rule.file+".mjs";
        const source=readFileSync(new URL("../live/"+file,import.meta.url),"utf8");
        const copy=rule.file==="elevation-templates"?source.replace("items.length === 0","items.length >= 0"):source;
        writeFileSync(join(dir,"live",file),copy);
    }
    const module=join(dir,"twin/probe-writes.mjs");
    writeFileSync(module,readFileSync(new URL("./probe-writes.mjs",import.meta.url)));
    const {probeKinds}=await import(pathToFileURL(module).href);
    assert.equal(probeKinds("capabilities/templates",{operationId:"createMany",request:{}}).has("uncited"),true);
    assert.equal(probeKinds("capabilities/audit-owner",{operationId:"searchAuditLogs",request:{}}).has("uncited"),false);
});

test("an accepted {} body Clockify would refuse as empty is a withheld request, outside the score", async () => {
    const { withheldBody } = await import("./replay.mjs");
    const path = "/workspaces/000000000000000000000001/time-off/policies/000000000000000000000035/requests";
    const row = { method: "POST", status: 200, request: { path, query: {}, body: {} }, response: { id: "x" } };
    assert.equal(withheldBody(row), true);
    assert.equal(withheldBody({ ...row, status: 400 }), false);
    assert.equal(withheldBody({ ...row, request: { ...row.request, body: { note: "n" } } }), false);
    assert.equal(withheldBody({ ...row, request: { ...row.request, path: "/workspaces/000000000000000000000001/tags" } }), false);
    const reply = { status: 400, body: { code: 501 }, provenance: "observed" };
    const scored = compare(row, reply, { bodyWithheld: true });
    assert.equal(scored.result, "not-comparable");
    assert.equal(scored.reason, "request-body-withheld");
});

test("a {} body that Clockify answers otherwise than it answers {} is a withheld request, also when it refuses", async () => {
    const { withheldBody } = await import("./replay.mjs");
    const path = "/workspaces/000000000000000000000001/time-off/policies/000000000000000000000035/users/000000000000000000000036/requests";
    const row = { method: "POST", role: "member", status: 403, request: { path, query: {}, body: {} }, response: { code: 501, message: "Access Denied" } };
    // Clockify answers a true {} with 400, code 501, for this role, so the recorded 403 belongs to another body.
    assert.equal(withheldBody(row), true);
    // The refusal of {} itself, and a role whose answer to {} is not measured, stay in the score.
    assert.equal(withheldBody({ ...row, status: 400, response: { code: 501, message: "must not be null" } }), false);
    assert.equal(withheldBody({ ...row, role: "team_manager+project_manager" }), false);
});

test("a body without the field that the recorder drops is a withheld request, unless Clockify refuses that body", async () => {
    const { withheldBody } = await import("./replay.mjs");
    const nobody = { contains: "CONTAINS", ids: [], status: "ACTIVE" };
    // The probe sends datePeriod (scripts/live/capability-spot-fixtures.mjs); the recording of the member's 403 has a body without it.
    const holiday = { method: "POST", role: "member", status: 403, response: { code: 501 },
        request: { path: "/workspaces/000000000000000000000001/holidays", query: {}, body: { name: "Office closed", users: nobody, userGroups: nobody } } };
    assert.equal(withheldBody(holiday), true);
    // Clockify refuses a holiday without dates with 400 for every role (omissions-holiday-<role>.json row 10).
    assert.equal(withheldBody({ ...holiday, status: 400 }), false);
    const dated = { ...holiday.request.body, datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" } };
    assert.equal(withheldBody({ ...holiday, request: { ...holiday.request, body: dated } }), false);
    const assignment = { method: "POST", role: "owner", status: 201, response: null, request: { query: {},
        path: "/workspaces/000000000000000000000001/time-off/balance/assignment",
        body: { policyId: "000000000000000000000035", userIds: ["000000000000000000000036"] } } };
    assert.equal(withheldBody(assignment), true);
    assert.equal(withheldBody({ ...assignment, request: { ...assignment.request, body: { ...assignment.request.body, balance: 1 } } }), false);
});

test("the withheld-body exclusion covers exactly the time-off and holiday writes it was measured on", async () => {
    const { withheldBody } = await import("./replay.mjs");
    const { baselineSources } = await import("./sources.mjs");
    const sources = baselineSources(), counts = {};
    for (const record of sources.records.values()) {
        if (record.pool === "historical") continue;
        for (const row of sources.load(record).rows) {
            if (row.status == null || !withheldBody(row)) continue;
            const key = record.pool + " " + sources.actionFor(row);
            counts[key] = (counts[key] ?? 0) + 1;
        }
    }
    assert.deepEqual(counts, { "derive timeOff.submit": 67, "derive timeOff.submitForUser": 233, "heldOut timeOff.submit": 23,
        "heldOut timeOff.submitForUser": 71, "interrupted timeOff.submitForUser": 2, "other timeOff.submit": 1,
        "derive holidays.create": 2, "derive holidays.update": 2, "heldOut holidays.create": 2, "heldOut holidays.update": 2,
        "other holidays.create": 3, "derive balanceAssignment.createBalanceAssignment": 7, "other balanceAssignment.createBalanceAssignment": 8 });
});
