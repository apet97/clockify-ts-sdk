import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {table,citationFindings,checkRoleMatrix,normalPath,recordingState,stateApplies,stateOf,decide,ROLES} from "./role-matrix.mjs";
import {measuredRoleAnswer} from "../../testkit/emulator-roles.generated.mjs";

const official=JSON.parse(readFileSync(new URL("../../spec/official/clockify.official.2026-12-18.openapi.json",import.meta.url),"utf8"));
const officialIds=Object.values(official.paths).flatMap(item=>Object.values(item).map(op=>op?.operationId).filter(Boolean));
// The developer workspace's recorded values of the role settings (settings-baseline.json snapshot).
const dev={onlyAdminsCreateProject:true,onlyAdminsCreateTag:false,onlyAdminsCreateTask:false,onlyAdminsSeeBillableRates:true,timeTrackingMode:"DEFAULT",lockTimeEntries:null};
const staff=["project_manager","team_manager","member"];

test("the table covers every official operation for every role, each row cited or unknown", () => {
    const t=table();
    assert.equal(officialIds.length,175);
    for(const id of officialIds)for(const role of ROLES)
        assert.ok(t.rows.some(r=>r.operation===id&&r.role===role),`${id}/${role} has no row`);
    assert.deepEqual(citationFindings(t),[]);
    assert.deepEqual(checkRoleMatrix().findings,[]);
});

test("a row with neither a source nor unknown fails the citation check", () => {
    const rows=[{operation:"x",role:"member",when:{},decision:"deny",answers:[{status:403}]},{operation:"y",role:"member",when:{},decision:"allow"}];
    assert.equal(citationFindings({rows},{resolve:false}).length,2);
    assert.deepEqual(citationFindings({rows:[{operation:"z",role:"admin",when:{},answer:"unknown"}]}),[]);
});

test("recorded path spellings normalise to the catalog's", () => {
    assert.equal(normalPath("/tags"),"/workspaces/{workspaceId}/tags");
    assert.equal(normalPath("/reports/reports/summary"),"/workspaces/{workspaceId}/reports/summary");
    assert.equal(normalPath("/reports/workspaces/{workspaceId}/reports/summary"),"/workspaces/{workspaceId}/reports/summary");
    assert.equal(normalPath("/v1/workspaces/w/projects?page=1"),"/workspaces/w/projects");
    assert.deepEqual(stateOf("lockTimeEntries=fixed-today"),{lockTimeEntries:"set"});
    assert.deepEqual(stateOf("baseline features"),{});
    assert.equal(decide([{gate:"not-reached"}]),"unknown");
    assert.equal(decide([{gate:"denied"},{gate:"not-reached"}]),"deny");
});

test("onlyAdminsCreateProject governs project and client creation even when the UI lets project managers create", () => {
    const s={...dev,whoCanCreateProjectsAndClients:"ADMINS_AND_PROJECT_MANAGERS"};
    for(const op of ["createNewProject","createClient"])for(const role of staff) {
        const a=measuredRoleAnswer(op,role,s);
        assert.equal(a.decision,"deny",`${op}/${role}`);
        assert.deepEqual([a.denial.status,a.denial.code],[403,501]);
        assert.match(a.denial.source,/settings-one\.json#\/rows\/\d+$/);
    }
    for(const role of ["owner","admin"])assert.equal(measuredRoleAnswer("createNewProject",role,s).decision,"allow");
});

test("a locked period refuses member, team manager and project manager with 403 code 1003; admin and owner pass", () => {
    const s={...dev,lockTimeEntries:"2026-12-20T00:00:00Z"};
    for(const role of staff) {
        const a=measuredRoleAnswer("createTimeEntry",role,s);
        assert.equal(a.decision,"deny",role);
        assert.deepEqual([a.denial.status,a.denial.code],[403,1003]);
    }
    for(const role of ["owner","admin"])assert.equal(measuredRoleAnswer("createTimeEntry",role,s).decision,"allow");
    for(const op of ["updateTimeEntry","deleteTimeEntry"])
        assert.equal(measuredRoleAnswer(op,"member",s).denial.code,1003);
});

test("force timer refuses manual entries with 403 code 4030 for every measured role, owner included", () => {
    const s={...dev,timeTrackingMode:"STOPWATCH_ONLY"};
    for(const role of ["owner","admin","member"]) {
        const a=measuredRoleAnswer("createTimeEntry",role,s);
        assert.deepEqual([a.decision,a.denial.status,a.denial.code],["deny",403,4030],role);
    }
    // Not measured for project or team managers under force timer: the table says so instead of guessing.
    const t=table();
    for(const role of ["project_manager","team_manager"])
        assert.ok(!t.rows.some(r=>r.operation==="createTimeEntry"&&r.role===role&&r.when.timeTrackingMode==="STOPWATCH_ONLY"));
});

test("a disabled feature refuses every role with 403 code 501 on reads; a write answers 400 before the role gate", () => {
    const s={...dev,expensesEnabled:false,invoicingEnabled:false,isCostRateActive:false};
    for(const role of ROLES)for(const op of ["getExpenses","getInvoices"]) {
        const a=measuredRoleAnswer(op,role,s);
        assert.deepEqual([a.decision,a.denial.status,a.denial.code],["deny",403,501],`${op}/${role}`);
    }
    const t=table();
    for(const role of ROLES) {
        const row=t.rows.find(r=>r.operation==="createInvoice"&&r.role===role&&r.when.invoicingEnabled===false);
        assert.equal(row.decision,"unknown");
        assert.deepEqual(row.answers.map(a=>[a.status,a.code,a.gate]),[[400,501,"not-reached"]]);
    }
});

test("members see hourlyRate only when onlyAdminsSeeBillableRates is false", () => {
    assert.equal(measuredRoleAnswer("getProjects","member",dev).fields.hourlyRate,"hidden");
    assert.equal(measuredRoleAnswer("getProjects","member",{...dev,onlyAdminsSeeBillableRates:false,state:"whoCanCreateTags"}).fields.hourlyRate,"visible");
    assert.equal(measuredRoleAnswer("getProjects","owner",dev).fields.hourlyRate,"visible");
});

test("representative baseline cells per role in the role-test workspace", () => {
    for(const role of ROLES)assert.equal(measuredRoleAnswer("getLoggedUser",role).decision,"allow",role);
    for(const role of staff)assert.equal(measuredRoleAnswer("getWebhooks",role).decision,"deny",role);
    assert.equal(measuredRoleAnswer("getWebhooks","owner").decision,"allow");
});

test("an operation without a measured row answers unknown", () => {
    const t=table();
    const unknown=t.rows.find(r=>r.answer==="unknown");
    assert.equal(measuredRoleAnswer(unknown.operation,unknown.role).decision,"unknown");
});

test("owner-stated: owner and admin stand for each other where only one was measured, except user status and role removal", () => {
    const t=table();
    const filled=t.rows.find(r=>r.operation==="uploadImage"&&r.role==="owner");
    assert.ok(filled.answers.every(a=>a.evidence==="owner-stated"&&a.measuredAs==="admin"&&a.source.includes("#/rows/")));
    assert.equal(measuredRoleAnswer("uploadImage","owner").decision,"allow");
    for(const op of ["updateUserStatus","deleteUserRole"])
        assert.ok(!t.rows.some(r=>r.operation===op&&r.answers?.some(a=>a.evidence==="owner-stated")),op);
    // Measured cells where owner and admin differ in the same settings state. The role matrix reports them; any other fails.
    assert.deepEqual(t.ownerStated.conflicts.map(c=>[c.operation,c.owner,c.admin]),
        // deleteTimeOffRequest is not here: owner (reads-r13-owner) and admin (effects-r13-effect) each deleted their own
        // request and were each refused on one they do not own, so both answer "varies".
        // deleteSharedReportV1: an admin deletes his own report and gets 403 for the owner's (recordings/report-surface-attendance-expenses-shared.json rows 236 and 234).
        // createProjectFromTemplate: only the owner was measured on a project that is no template (probe-project-records row 27).
        // editRecurringPeriod: the owner was refused with 403 on an assignment that does not exist (admin-domain-scheduling
        // row 32). The admin was measured on existing assignments only.
        // getHolidays and getHolidaysInPeriod: only the owner asked for a user who does not exist (live-holidays rows 43 and 67).
        // createTimeOffRequestForOther: only the owner asked for a person whom the policy does not name (live-time-off row 51).
        [["getHolidays","varies","allow"],["deleteSharedReportV1","allow","varies"],["getHolidaysInPeriod","varies","allow"],
            ["createTimeOffRequestForOther","varies","allow"],
            ["editRecurringPeriod","varies","allow"],["createUserRole","varies","allow"],["createProjectFromTemplate","varies","allow"]]);
});

test("m-repeat first-call refusals answer per role: webhook create 403/501 for team manager, project manager and member", () => {
    for(const role of staff) {
        const a=measuredRoleAnswer("createWebhook",role);
        // The repeat runs answered 403 code 501; the later effects runs answered 403 with an empty body.
        assert.deepEqual([a.decision,a.denial.status],["deny",403],role);
        assert.ok(a.denial.code===501 || a.denial.code===undefined,role);
        assert.match(a.denial.source,/recordings\/(?:repeats-[a-z-]+-misc|effects-w-[a-z0-9]+)\.json#\/rows\/\d+$/);
    }
    assert.equal(measuredRoleAnswer("createWebhook","admin").decision,"allow");
});

test("a refusal of a report that asked for amounts does not refuse the report itself", () => {
    // recordings/reports.json rows 102, 113 and 124: the same roles get 200 with HIDE_AMOUNT in the same settings.
    const report=(name,settings)=>staff.map((role)=>measuredRoleAnswer(name,role,settings));
    for(const settings of [dev,{...dev,forceDescription:true}])
        for(const name of ["generateDetailedReport","generateSummaryReport","generateWeeklyReport"])
            assert.deepEqual(report(name,settings).map((a)=>[a.decision,a.denial?.status??null]),
                staff.map(()=>["varies",403]),name+" "+(settings.forceDescription??""));
});

test("a row that was sent while a setting was changed answers only for that setting", () => {
    // The owner's 403 for the list of policies while time off is switched off, and the row before the change.
    const off={workspaceSettings:{...dev,timeOff:{active:false}},baseline:{"timeOff.active":true}},{before,now}=recordingState(off,dev);
    assert.deepEqual(before,dev);
    assert.deepEqual(now,{...dev,"timeOff.active":false});
    assert.equal(stateApplies(now,{...dev,timeOff:{active:true}}),false);
    assert.equal(stateApplies(now,dev),false);
    assert.equal(stateApplies(now,off.workspaceSettings),true);
    // A setting that the table always names moves in both states; another one that changed with it is added.
    const rates=recordingState({workspaceSettings:{...dev,onlyAdminsSeeBillableRates:false,taskRateEnabled:true},baseline:{onlyAdminsSeeBillableRates:true,taskRateEnabled:false}},dev);
    assert.deepEqual(rates,{before:dev,now:{...dev,onlyAdminsSeeBillableRates:false,taskRateEnabled:true}});
    // Without a changed setting, and without any settings, nothing is new.
    assert.deepEqual(recordingState({workspaceSettings:{...dev,timeOff:{active:true}}},{}),{before:dev,now:dev});
    assert.deepEqual(recordingState(undefined,dev),{before:dev,now:dev});
});

test("a record that the owner prepared for a role recording is no answer of that role", () => {
    // repeats-member-finance.json rows 9 and 22: the owner (actor) creates and deletes the client that the member tries to change.
    const rows=table().rows.filter(r=>["createClient","deleteClient"].includes(r.operation)&&JSON.stringify(r.when)===JSON.stringify(dev));
    const cited=(role)=>rows.filter(r=>r.role===role).flatMap(r=>r.answers.map(a=>a.source)).filter(s=>/repeats-member-finance\.json#\/rows\/(?:9|22)$/.test(s));
    assert.equal(cited("owner").length,2);
    assert.equal(cited("member").length,0);
    for(const role of staff)assert.deepEqual(rows.filter(r=>r.role===role).map(r=>r.decision),["deny","deny"],role);
});

test("the reads that an administrator sent around a write are no answers of the role that wrote", () => {
    // omissions-gap3-member.json rows 19 to 24: an administrator reads the invoice before and after the member's refused import.
    const rows=table().rows.filter(r=>r.operation==="getInvoice"&&JSON.stringify(r.when)===JSON.stringify(dev));
    const cited=(role)=>rows.filter(r=>r.role===role).flatMap(r=>r.answers.map(a=>a.source)).filter(s=>/omissions-gap3-/.test(s));
    assert.equal(cited("member").length,0);
    assert.ok(cited("admin").length>0);
    for(const role of staff)assert.deepEqual(rows.filter(r=>r.role===role).map(r=>r.decision),["deny"],role);
});
