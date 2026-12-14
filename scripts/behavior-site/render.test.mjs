import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";

import { emulatorReference } from "../lib/emulator-reference.mjs";
import { writeSite } from "./render.mjs";

const source = { row: 12, url: "https://github.com/apet97/clockify-ts-sdk/blob/main/spec/evidence/test.json#L39" };
const settings = { "profile-a": { forceTasks: true }, "profile-b": { forceTasks: false, lockTimeZone: null } };
const project = {
    action: "projects.create", operationId: "createProject", method: "POST", path: "/workspaces/{id}/projects",
    summary: "Create <script>unsafe</script>", quirks: [{text:"The request uses isPublic.", url:source.url}],
    cases: [
        {role:"owner", plan:"TRIAL", region:"global", settingsId:"profile-a", entity:{}, http:201, status:"supported", source},
        {role:"member", plan:"TRIAL", region:"global", settingsId:"profile-b", entity:{archived:false}, http:403,
            status:"restricted", source, reason:"Requires admin."},
    ],
    historical: [{role:"member",plan:"TRIAL",profile:"a",description:"Initial",scenario:"project.create",http:201,source}],
};
const empty = {
    action:"files.uploadImage", operationId:"uploadImage", method:"POST", path:"/file/image",
    summary:"Upload an image", cases:[], historical:[], quirks:[],
};
function browse(t, route, operations = [empty,project], emulator) {
    const root = mkdtempSync(join(tmpdir(), "behavior-site-"));
    t.after(() => rmSync(root,{recursive:true,force:true}));
    writeSite({version:"0.12.0", settings, operations, emulator, recordedSettings: { "profile-a": "0.11" }}, root);
    const url = new URL(route, "https://example.test/");
    const window = new Window({url:url.href, settings:{disableJavaScriptEvaluation:true,
        disableJavaScriptFileLoading:true, disableCSSFileLoading:true}});
    t.after(() => window.close());
    const {document,location,history} = window;
    document.write(readFileSync(join(root,url.pathname,"index.html"),"utf8"));
    const enable = () => runInNewContext(readFileSync(join(root,"filter.js"),"utf8"),{document,location,history,URL});
    function set(name,value) {
        const control = document.querySelector(`[name="${name}"]`);
        control.value = value;
        control.dispatchEvent(new window.Event("input",{bubbles:true}));
    }
    const visible = () => [...document.querySelectorAll("[data-item]")].filter(node=>!node.hidden);
    return {document, location, enable, set, visible};
}
test("catalog works offline, filters on the HTTP operation ID and preserves a shareable selection",t=>{
    const ui = browse(t,"/");
    assert.equal(ui.visible().length,2);
    ui.enable();
    ui.set("q","createProject");
    assert.equal(ui.visible()[0].pathname,"/projects.create/");
    assert.equal(ui.location.search,"?q=createProject");
    ui.set("kind","missing");
    assert.equal(ui.visible().length,0);
    assert.equal(ui.document.querySelector(".empty").hidden,false);
    ui.document.querySelector("form").reset();
    assert.equal(ui.visible().length,2);
    assert.equal(ui.location.search,"");
});
test("a role decision keeps its own profile and source separate from historical outcomes",t=>{
    const ui = browse(t,"/projects.create/?role=member");
    assert.equal(ui.document.querySelectorAll("script").length,1);
    assert.ok(ui.document.body.textContent.includes("<script>unsafe</script>"));
    ui.enable();
    assert.equal(ui.visible().length,1);
    const row = ui.visible()[0];
    assert.match(row.textContent,/restricted.*HTTP 403/s);
    assert.equal(row.querySelector("a.result").href,source.url);
    assert.equal(row.querySelector("a").pathname,"/settings/profile-b/");
    assert.match(ui.document.querySelector(".history").textContent,/201/);
    ui.set("status","supported");
    assert.equal(ui.visible().length,0);
});
test("only the earlier settings projection needs explicit replay", t => {
    const earlier = browse(t, "/settings/profile-a/");
    assert.match(earlier.document.body.textContent, /recordedSettings: "0.11"/);
    const current = browse(t, "/settings/profile-b/");
    assert.doesNotMatch(current.document.body.textContent, /recordedSettings/);
});
test("a missing setting is distinct from null and from a disabled switch",t=>{
    const ui = browse(t,"/settings/profile-b/?kind=changed");
    ui.enable();
    assert.equal(ui.visible().length,2);
    assert.match(ui.visible()[0].textContent,/forceTasks.*false.*true/s);
    assert.match(ui.visible()[1].textContent,/lockTimeZone.*null.*Unrecorded/s);
    assert.equal(ui.document.querySelector(".profile-actions a").search,"?profile=profile-b");
});
test("missing evidence does not imply a permission decision",t=>{
    const ui = browse(t,"/files.uploadImage/");
    assert.match(ui.document.body.textContent,/No recorded case/);
    assert.equal(ui.document.querySelectorAll(".result").length,0);
    assert.throws(()=>browse(t,"/",[{...empty,action:"../x"}]),/page name/);
    assert.throws(()=>browse(t,"/",[{...empty,quirks:[{text:"Invalid",url:"javascript:alert()"}]}]),/public recording/);
});

test("trial audit receipts appear under plan evidence, separate from role decisions", t => {
    const responses = ["owner", "team_manager", "project_manager", "member"].map((role, index) => ({
        role, plan: "TRIAL", http: 401, source: { url: source.url.replace("#L39", "#L" + (index + 1)) },
    }));
    const audit = {
        ...empty, action: "auditLogReport.search", operationId: "searchAuditLogs", method: "POST",
        path: "/workspaces/{id}/audit-log", summary: "Search the audit log",
        requirement: { plan: "ENTERPRISE", features: ["audit-log"], url: source.url },
        comparison: { relevant: [], irrelevant: [], untested: ["auditLogSettings.auditEnabled"], url: source.url },
        planDenial: { url: source.url, responses },
    };
    const index = browse(t, "/", [audit]);
    assert.match(index.visible()[0].textContent, /Plan limit/);
    const { document } = browse(t, "/auditLogReport.search/", [audit]);
    const rules = document.querySelector(".rules");
    assert.match(rules.textContent, /audit log requires Enterprise/);
    assert.match(rules.textContent, /Role access on Enterprise remains unverified/);
    const links = [...rules.querySelectorAll("a")].filter(a => a.textContent.includes("HTTP 401"));
    assert.deepEqual(links.map(a => a.href), responses.map(r => r.source.url));
    assert.deepEqual(links.map(a => a.textContent.split(" · ")[0]), ["Owner", "Team manager", "Project manager", "Member"]);
    assert.equal(document.querySelectorAll(".result").length, 0);
    assert.doesNotMatch(document.body.textContent, /No recorded case|documented role rule/);
});

test("an other-user restriction never reads as a blanket refusal to edit time", t => {
    const op = { ...project, action: "timeEntries.update", limits: {
        subject: "other", roles: [{ actor: "member", source }], recovery: "Ask the user.", url: source.url,
    }, comparison: { relevant: [], irrelevant: [], untested: [], url: source.url },
    requirement: { plan: "FREE", features: ["time-entries"], when: [], url: source.url } };
    const ui = browse(t, "/timeEntries.update/", [op]);
    const rules = ui.document.querySelector(".rules");
    assert.match(rules.textContent, /another person’s time only/);
    assert.match(rules.textContent, /Member · HTTP 403/);
});

test("plan conditions, role denials and untested settings remain distinct from observed cases", t => {
    const op = {
        ...project,
        requirement: { plan: "FREE", features: ["projects"], url: source.url,
            when: [{ field: "visibility", value: "private", plan: "BASIC", features: ["private-projects"] }] },
        limits: { roles: [{ actor: "member", source }], recovery: "Ask an administrator.", url: source.url },
        comparison: { relevant: ["onlyAdminsCreateProject"], irrelevant: ["forceTasks"],
            untested: ["approvalSettings.approvalPeriod"], url: source.url },
        cases: [{ ...project.cases[1], caller: source, ownerPolicy: "ADMINS_AND_PROJECT_MANAGERS" }],
    };
    const ui = browse(t,"/projects.create/",[op]);
    const rules = ui.document.querySelector(".rules");
    assert.match(rules.textContent,/No paid minimum established/);
    assert.match(rules.textContent,/visibility = "private" requires BASIC/);
    assert.match(rules.textContent,/Member · HTTP 403/);
    assert.match(rules.textContent,/no additional grants/);
    assert.match(rules.querySelector("details").textContent,/Untested\s*approvalSettings.approvalPeriod/);
    assert.deepEqual([...rules.querySelectorAll("a")].map(a => a.href), Array(4).fill(source.url));
    assert.match(ui.visible()[0].textContent,/Caller settings.*ADMINS_AND_PROJECT_MANAGERS/s);
    assert.match(ui.visible()[0].textContent,/HTTP 403 · row 12/);
    assert.throws(() => browse(t,"/",[{...op, comparison: {...op.comparison, url:"javascript:void(0)"}}]),/public recording/);
});

test("a setting opens a pair of directly linked observations, while untested paths remain plain text", t => {
    const second = { row: 19, url: source.url.replace("#L39", "#L68") };
    const op = { ...project,
        requirement: { plan: "FREE", features: ["projects"], url: source.url },
        comparison: { relevant: ["onlyAdminsCreateProject"], irrelevant: [], untested: ["forceTasks"],
            url: source.url, pairs: { onlyAdminsCreateProject: [{ role: "member", observations: [
                { value: false, http: 201, source }, { value: true, http: 403, source: second },
            ] }] } },
    };
    const rules = browse(t,"/projects.create/",[op]).document.querySelector(".rules");
    const pair = rules.querySelector("dd details");
    assert.equal(pair.querySelector("summary").textContent, "onlyAdminsCreateProject");
    assert.match(pair.textContent, /Member.*false.*201.*true.*403/s);
    assert.deepEqual([...pair.querySelectorAll("a")].map(a => a.href), [source.url, second.url]);
    const untested = rules.querySelector("dd:last-child");
    assert.equal(untested.textContent, "forceTasks");
    assert.equal(untested.querySelector("a"), null);
});

const origin = "https://github.com/apet97/clockify-ts-sdk/blob/revision/";
const file = "spec/evidence/cassettes/elevation/source.json";
const counts = { rows: 3, responses: 2, http: { compared: 2, matched: 1 }, support: { compared: 1, matched: 1 },
    code: { compared: 0, matched: 0 }, transport: { compared: 1, matched: 1 }, fields: { compared: 1, matched: 1 } };
const report = {
    schemaVersion: 1,
    columns: ["source", "partition", "rows", "responses", "http.compared", "http.matched", "support.compared",
        "support.matched", "code.compared", "code.matched", "transport.compared", "transport.matched",
        "fields.compared", "fields.matched"],
    recordings: [[file, "heldOut", 3, 2, 2, 1, 1, 1, 0, 0, 1, 1, 1, 1],
        ["spec/evidence/role-access-matrix.json", "historical", 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
    differences: { http: [file + "#rows/1"], support: [], code: [], transport: [], fields: [] },
    totals: { ...counts, rows: 4 }, byAction: { "projects.create": counts },
};
const recorded = () => ({ links: [null, { row: 1, url: origin + file + "#L6" }] });

test("recording comparisons distinguish coverage, a mismatch and a missing result", t => {
    const model = emulatorReference(report, origin, recorded);
    const ui = browse(t, "/emulator/?result=different", undefined, model);
    assert.equal(ui.visible().length, 2);
    ui.enable();
    assert.equal(ui.visible().length, 1);
    const [card] = ui.visible();
    assert.equal(card.querySelector(".capture").href, origin + file);
    assert.equal(card.querySelector(".differences a").href, origin + file + "#L6");
    const [coverage, http, access, code] = card.querySelectorAll("dd");
    assert.match(coverage.textContent, /66.67%.*2 \/ 3/);
    assert.match(http.textContent, /50%.*1 \/ 2/);
    assert.match(access.textContent, /100%.*1 \/ 1/);
    assert.equal(code.textContent, "—");
    ui.set("pool", "historical");
    assert.equal(ui.visible().length, 0);
    ui.set("result", "none");
    assert.equal(ui.visible().length, 1);
    assert.match(ui.visible()[0].textContent, /role-access-matrix/);
    const op = browse(t, "/projects.create/", undefined, model);
    assert.equal(op.visible().length, 2);
    assert.match(op.document.querySelector(".local-model").textContent, /66.67%.*2 \/ 3/);
    const missing = browse(t, "/files.uploadImage/", undefined, model);
    assert.match(missing.document.querySelector(".local-model").textContent, /No recorded/);
});

test("a difference must open a real row in the matching recording", () => {
    for (const corrupt of [
        item => { item.differences.http.length = 0; },
        item => { item.differences.http[0] = file + "#rows/3"; },
        item => { item.recordings[0][0] = "../unrelated.json"; },
        item => { item.totals.http.matched = 3; },
        item => { item.recordings[0][2] = 12; },
        item => { item.columns.reverse(); },
    ]) {
        const changed = structuredClone(report);
        corrupt(changed);
        assert.throws(() => emulatorReference(changed, origin, recorded));
    }
    assert.throws(() => emulatorReference(report, origin, () => ({links:[]})), /missing emulator comparison row/);
});

test("a recorded delivery is linked separately without changing the HTTP denominator", t => {
    const path = "wrapper/tests/fixtures/webhook-events/new-tag.json";
    for (const matched of [true, false]) {
        const tagDelivery = { file: path, matched, checks: { actionUrl: matched, payloadKeys: true } };
        const model = emulatorReference({ ...report, tagDelivery }, origin, recorded);
        const ui = browse(t, "/emulator/", undefined, model);
        assert.equal(ui.document.querySelector(".webhook-result a").href, origin + path);
        assert.equal(ui.document.querySelector(".webhook-result strong").textContent, matched ? "1 / 1" : "0 / 1");
        assert.match(ui.document.querySelector(".overall dd").textContent, /2 \/ 4/);
        assert.throws(() => emulatorReference({ ...report, tagDelivery: { ...tagDelivery, matched: !matched } }, origin, recorded));
    }
});
