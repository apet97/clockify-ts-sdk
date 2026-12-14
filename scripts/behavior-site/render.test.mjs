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
    writeSite({version:"0.11.0", settings, operations}, root);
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
