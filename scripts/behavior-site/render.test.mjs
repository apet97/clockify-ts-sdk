import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { Window } from "happy-dom";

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
function browse(t, route, operations = [empty,project]) {
    const root = mkdtempSync(join(tmpdir(), "behavior-site-"));
    t.after(() => rmSync(root,{recursive:true,force:true}));
    writeSite({version:"0.12.0", settings, operations, recordedSettings: { "profile-a": "0.11" }}, root);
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
