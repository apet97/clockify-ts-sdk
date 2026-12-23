import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import { splitOf } from "../twin/split.mjs";
import { compact, DOUBTED, sweepRefusals, table, citationFindings, checkRoleMatrix, normalPath, recordingState, renderTwin, stateApplies, stateOf, decide, gateOf, PLANNING, ROLES, renderDocs, MEMBERS } from "./role-matrix.mjs";
import { measuredRoleAnswer, presumesRefusal, roleOperationId, teamUnrecorded } from "../../testkit/emulator-role-answers.mjs";
import {createRoleLookup} from "../../testkit/emulator-role-lookup.generated.mjs";
import { loadCapture } from "../spec/official.mjs";

const official=loadCapture().doc;
const officialIds=Object.values(official.paths).flatMap(item=>Object.values(item).map(op=>op?.operationId).filter(Boolean));
// The developer workspace's recorded values of the role settings (settings-baseline.json snapshot).
const dev={onlyAdminsCreateProject:true,onlyAdminsCreateTag:false,onlyAdminsCreateTask:false,onlyAdminsSeeBillableRates:true,timeTrackingMode:"DEFAULT",lockTimeEntries:null};
const staff=["project_manager","team_manager","member"];
/** Settings that a recorded state holds for: a dotted name is a nested setting. */
const settingsOf=when=>Object.entries(when).reduce((settings,[name,value])=>{
    const path=name.split("."),last=path.pop();
    path.reduce((at,key)=>at[key]??={},settings)[last]=value==="set"?"2026-12-20T00:00:00Z":value;
    return settings;
},{});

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
    assert.equal(decide([{gate:"denied",refused:"unproven"},{gate:"not-reached"}]),"varies");
});

test("a 403 with another cause than the role does not settle the role", () => {
    const locked={message:"Can't edit locked time entry.",code:1003},timer={message:"Manual time tracking disabled on 'x' workspace.",code:4030};
    assert.equal(gateOf(403,{message:"Access Denied",code:501},dev),"denied");
    assert.equal(gateOf(403,undefined,dev),"denied");
    for(const other of [locked,timer,{message:"Can't edit approved time entry.",code:4005},{message:"Wrong subscription plan",code:403}])
        assert.equal(gateOf(403,other,dev),"not-reached",other.message);
    // The two recorded role grants that named a project the owner cannot see.
    const {rows}=JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/repeats-fixes2.json",import.meta.url),"utf8"));
    for(const row of [rows[1],rows[3]]) {
        assert.match(row.response.message,/^You are not allowed to see the project with ID /);
        assert.equal(gateOf(row.status,row.response,dev),"not-reached");
    }
    assert.equal(gateOf(403,locked,{...dev,lockTimeEntries:"set"}),"denied");
    assert.equal(gateOf(403,timer,{...dev,timeTrackingMode:"STOPWATCH_ONLY"}),"denied");
});

test("a refusal recorded with a setting changed belongs to that setting, not to the start settings", () => {
    const {rows}=table();
    const base=r=>r.when.lockTimeEntries===null&&r.when.timeTrackingMode==="DEFAULT"&&Object.keys(r.when).length===6;
    const sources=rows.filter(base).flatMap(r=>(r.answers??[]).filter(a=>a.gate==="denied").map(a=>a.source));
    assert.ok(sources.length>100);
    // Rows 15 to 19 have approvals off, 34 to 45 the timer-only mode or a lock, 46 to 73 a module off.
    assert.deepEqual(sources.filter(s=>/settings-variation\.json#\/rows\/(1[5-9]|3[4-9]|[4-6]\d|7[0-3])$/.test(s)),[]);
    const decision=(operation,role)=>rows.find(r=>base(r)&&r.operation===operation&&r.role===role).decision;
    for(const operation of ["createTimeEntry","getInvoices","getApprovalRequests"])for(const role of ["owner","admin"])
        assert.equal(decision(operation,role),"allow",operation+"/"+role);
    // The owner also asked for the expenses of a user who does not exist (money-expense-lists.json row 36), and got a 403.
    assert.deepEqual(["admin","owner"].map(role=>decision("getExpenses",role)),["allow","varies"]);
});

test("the twin's lookup reads a nested setting under its dotted name", () => {
    assert.equal(measuredRoleAnswer("findPoliciesForWorkspace","owner",dev).decision,"allow");
    assert.equal(measuredRoleAnswer("findPoliciesForWorkspace","owner",{...dev,timeOff:{active:false}}).decision,"deny");
    assert.equal(measuredRoleAnswer("getAllAssignments","owner",{...dev,schedulingEnabled:false,schedulingSettings:{enabled:false}}).decision,"deny");
    // A caller that knows nothing of the module gets the answer of the start settings.
    assert.equal(measuredRoleAnswer("findPoliciesForWorkspace","owner",{...dev,timeOff:null}).decision,"allow");
});

test("a grant that no request shows leaves a team manager's creations open, and a project manager's where the policy lets project managers create", () => {
    const cassette=(name)=>JSON.parse(readFileSync(new URL(`../../spec/evidence/cassettes/elevation/capabilities-creation-20261213${name}.json`,import.meta.url),"utf8")).rows;
    const statuses=(name,rows,role)=>rows.map(i=>{const row=cassette(name)[i];assert.equal(row.role,role);return row.status;});
    // The same settings, first with the policy ADMINS_AND_PROJECT_MANAGERS and then with ADMINS.
    assert.deepEqual(statuses("062936918",[15,29,32,45],"team_manager"),[201,201,201,201]);
    assert.deepEqual(statuses("063057786",[15,27,28,40],"team_manager"),[403,403,403,403]);
    assert.deepEqual(statuses("063328538",[15,29,32,42],"team_manager"),[201,201,201,201]);
    assert.deepEqual(statuses("063218389",[15,27,28,37],"team_manager"),[403,403,403,403]);
    assert.deepEqual(statuses("062936918",[34,37,49],"project_manager"),[201,201,201]);
    assert.deepEqual(statuses("063218389",[29,30,38],"project_manager"),[403,403,403]);
    const open={...dev,whoCanCreateProjectsAndClients:"ADMINS_AND_PROJECT_MANAGERS"};
    // A task: a team manager with and without the grant, and never a project manager (rows 18, 16, 16 and 18).
    assert.deepEqual(["062936918","063057786","063218389","063328538"].map((name,i)=>statuses(name,[[18],[16],[16],[18]][i],"project_manager")[0]),[403,403,403,403]);
    const tasks={...dev,onlyAdminsCreateTask:true,whoCanCreateTasks:"ADMINS_AND_PROJECT_MANAGERS"};
    assert.deepEqual(staff.map(role=>measuredRoleAnswer("createTask",role,tasks).decision),["deny","varies","deny"]);
    // settings-variation.json row 21, recorded while everybody sees the billable rates.
    const tags={...dev,onlyAdminsSeeBillableRates:false,onlyAdminsCreateTag:true,whoCanCreateTags:"ADMINS_AND_PROJECT_MANAGERS"};
    assert.equal(measuredRoleAnswer("createNewTag","project_manager",tags).decision,"varies");
    for(const op of ["createNewProject","createClient"]) {
        const answers=(s)=>["owner","admin",...staff].map(role=>measuredRoleAnswer(op,role,s).decision);
        assert.deepEqual(answers(dev),["allow","allow","deny","varies","deny"],op);
        assert.deepEqual(answers(open),["allow","allow","varies","varies","deny"],op);
        const {denial}=measuredRoleAnswer(op,"project_manager",open);
        assert.deepEqual([denial.status,denial.code],[403,501]);
        assert.match(denial.source,/settings-one\.json#\/rows\/14[79]$/);
    }
});

test("each refusal in the generated tables cites a request that Clockify refused with it", () => {
    const t=table(),data=compact(t),answers=new Map(t.rows.flatMap(r=>(r.answers??[]).map(a=>[[r.operation,r.role,a.source].join(" "),a])));
    let refusals=0;
    for(const [operation,role,,,denial,file,row] of data.rows) {
        const a=answers.get([data.operations[operation],ROLES[role],data.files[file]+"#/rows/"+row].join(" "));
        assert.equal(a.gate,denial<0?"passed":"denied",a.source);
        if(denial<0)continue;
        refusals++;
        assert.deepEqual([a.status,a.code??null,a.message==="redacted"?null:a.message??null],data.denials[denial],a.source);
    }
    assert.ok(refusals>500);
});

test("the twin's table names an accepted request for what a role may do and the refused one for a refusal, also for two roles at once", async () => {
    const t=table(),{ROLE_DATA}=await import("data:text/javascript,"+encodeURIComponent(renderTwin(t))),{answer}=createRoleLookup(ROLE_DATA,{source:"accepted"});
    const gates=new Map(t.rows.flatMap(r=>(r.answers??[]).map(a=>[[r.operation,r.role,a.source].join(" "),a.gate])));
    const cited=(operation,who,source)=>who.split("+").map(role=>gates.get([operation,role,source].join(" "))).find(Boolean);
    let both=0,open=0;
    for(const {operation,role,when} of t.rows)for(const who of [role,"team_manager+project_manager"]) {
        const {decision,source,denial}=answer(operation,who,settingsOf(when)),name=[operation,who,JSON.stringify(when)].join(" ");
        if(source)assert.equal(cited(operation,who,source),"passed",name);
        if(denial)assert.equal(cited(operation,who,denial.source),"denied",name);
        // "varies" without an accepted request: Clockify refused each recorded one, but not because of the role alone.
        if(decision==="varies"){if(source)both++;else open++;}
        else assert.equal(source!==undefined,decision==="allow",name);
    }
    assert.ok(both>200&&open>0,both+" "+open);
});

test("the twin knows each refusal that no recording has for the own record", () => {
    const presumed=(action,target="own")=>staff.filter(role=>presumesRefusal(roleOperationId(action),role,target));
    for(const action of ["users.giveRole","users.removeRole","workspaces.updateUserStatus","workspaces.updateUserHourlyRate","workspaces.updateUserCostRate"])assert.deepEqual(presumed(action),staff,action);
    // A member's own request is recorded.
    for(const action of ["balanceAssignment.updateBalanceAssignment","balanceAssignment.deleteBalanceAssignment","approvals.submitForUser","approvals.submitForUserWithType"]) {
        assert.deepEqual(presumed(action),["project_manager","team_manager"],action);
    }
    // A team manager who leaves a group is recorded too (recordings/live-own-group.json row 14), and a sweep has a project manager's own balance.
    assert.deepEqual(presumed("userGroups.removeMember"),["project_manager"]);
    assert.deepEqual(presumed("balanceAssignment.getBalanceAssignmentsForUserAndPolicy"),[]);
    // A permission switch decides whether a project manager changes a rate in a project, also the own one.
    assert.deepEqual(presumed("projects.updateUserCostRate"),["team_manager"]);
    // The same for a project that the caller manages.
    for(const action of ["customFields.updateForProject","customFields.removeFromProject"])assert.deepEqual(presumed(action,"managed"),["project_manager"],action);
    // The owner may do it, and two roles at once have the refusal of each.
    assert.deepEqual(["owner","member+project_manager","member+team_manager"].map(role=>presumesRefusal(roleOperationId("userGroups.removeMember"),role,"own")),[false,true,false]);
});

test("no person of the team settles what a team manager may do with the members of a group, and only the own removal is recorded", () => {
    const {rows}=table();
    for(const [operation,records] of [["addUser",["other"]],["deleteUser",["other","own"]]]) {
        const answers=rows.filter(r=>r.operation===operation&&r.role==="team_manager").flatMap(r=>r.answers);
        assert.ok(answers.every(a=>a.gate==="denied"),operation);
        assert.deepEqual([...new Set(answers.map(a=>a.record))].filter(Boolean).sort(),records,operation);
        assert.ok(teamUnrecorded(operation),operation);
        assert.equal(presumesRefusal(operation,"team_manager","own"),!records.includes("own"),operation);
    }
    assert.ok(!teamUnrecorded("createTask"));
});

test("a lock date refuses the entries before it with 403 code 1003 and settles no role below administrator; admin and owner pass", () => {
    const s={...dev,lockTimeEntries:"2026-12-20T00:00:00Z"};
    const answer=(action,role)=>{const {decision,denial}=measuredRoleAnswer(roleOperationId(action),role,s);return [decision,denial?.status,denial?.code];};
    // live-settings-lock.json: rows 50 to 58 and 224 and 225 of a member, one entry before the date and one after it.
    for(const role of staff)assert.deepEqual(answer("timeEntries.create",role),["varies",403,1003],role);
    for(const role of ["owner","admin"])assert.equal(answer("timeEntries.create",role)[0],"allow");
    // Only locked entries were stopped, duplicated or changed in bulk (rows 61, 64, 65 and 68). That refuses no later entry.
    for(const action of ["update","delete","createForUser","updateForUser","startTimer","deleteMany","duplicate"])
        for(const role of ["member","team_manager"])assert.deepEqual(answer("timeEntries."+action,role),["varies",403,1003],action+"/"+role);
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

test("the page says that a hidden rate is a null, which the owner too gets for a cost rate that is not set", () => {
    const {role,status,response:[project]}=JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-outside-projects.json",import.meta.url),"utf8")).rows[97];
    assert.deepEqual([role,status,project.costRate],["owner",200,null]);
    const page=renderDocs(table());
    assert.match(page.slice(0,page.indexOf("## Setting states")),/`hidden` with null\. The owner too gets null for a cost rate that nobody has set/);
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
        // getExpenses, getHolidays and getHolidaysInPeriod: only the owner asked for a user who does not exist (money-expense-lists
        // row 36, live-holidays rows 43 and 67).
        // createTimeOffRequestForOther: only the owner asked for a person whom the policy does not name (live-time-off row 51).
        [["getExpenses","varies","allow"],["getHolidays","varies","allow"],["deleteSharedReportV1","allow","varies"],["getHolidaysInPeriod","varies","allow"],
            ["createTimeOffRequestForOther","varies","allow"],
            ["editRecurringPeriod","varies","allow"],["createProjectFromTemplate","varies","allow"]]);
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

test("the generator and the lookup of the SDK and the twin agree on when a recorded state holds", () => {
    const lookup=state=>createRoleLookup({roles:["member"],decisions:["allow"],operations:["op"],actions:[null],states:[state],denials:[],files:["f"],fields:[],
        rows:[[0,0,0,0,-1,0,0,-1]],limitedBy:"none"},{source:"decisive"});
    const values=["set",null,true,false,"a",""],settings=[{},...[undefined,...values].flatMap(value=>[{roleProfile:value},{lock:value},{timeOff:{active:value}},{lock:value,roleProfile:"b"}])];
    for(const state of [{},...values.flatMap(value=>[{roleProfile:value},{lock:value},{"timeOff.active":value},{lock:value,"timeOff.active":true}])])for(const now of settings)
        assert.equal(!lookup(state).answer("op","member",now).everyState,stateApplies(state,now),JSON.stringify([state,now]));
});

test("a row of the page names the state of each answer that comes from another state than its own", () => {
    const page=renderDocs(table()),row=name=>page.split("\n").find(line=>line.startsWith("| `"+name+"` |"));
    for(const name of ["users.getCurrentUser","workspaces.list"])
        assert.match(row(name),/^\| `[\w.]+` \| start settings; project_manager: roleProfile=a \(and \d+ more\) \|/);
    assert.match(row("auditLogReport.search"),/^\| `[\w.]+` \| roleProfile=a \|/);
});

test("each state of an operation stands on one row of the page, so it has one answer", () => {
    const seen=new Set(),twice=[];
    let operation;
    for(const line of renderDocs(table()).split("## Measured answers")[1].split("\n").filter(line=>/^\| (?:`| ?\|)/.test(line))) {
        const [name,states]=line.slice(1).split("|").map(text=>text.trim());
        operation=name||operation;
        for(const state of states.replace(/ \(and \d+ more\)$/,"").split("; ")) {
            const k=operation+" "+state;
            if(seen.has(k))twice.push(k);
            seen.add(k);
        }
    }
    assert.ok(seen.size>300,String(seen.size));
    assert.deepEqual(twice,[]);
    // recordings/directory-client-links.json rows 13, 17 and 21: a member reads the client of a project of the own group, and no other one.
    assert.equal(measuredRoleAnswer("getClient","member",dev).decision,"varies");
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

test("where only administrators change the billable flag, one refused request settles neither a member's expense update nor a team manager's entry for others", () => {
    const flag={...dev,onlyAdminsCanChangeBillableStatus:true};
    const {rows}=table(),cell=(op,role,when)=>rows.find(r=>r.operation===op&&r.role===role&&JSON.stringify(Object.entries(r.when).sort())===JSON.stringify(Object.entries(when).sort()));
    for(const [op,role,row] of [["updateExpense","member",45],["createForOthers","team_manager",61]]) {
        const refused=cell(op,role,flag).answers.filter(a=>a.gate==="denied");
        assert.deepEqual(refused.map(a=>a.source.split("/").pop()),[String(row)],op);
        // The default settings give the same refusal for some requests and accept others.
        const usual=cell(op,role,dev).answers;
        assert.ok(usual.some(a=>a.gate==="passed")&&usual.some(a=>a.status===refused[0].status&&a.code===refused[0].code),op);
        assert.equal(measuredRoleAnswer(op,role,flag).decision,"varies",op);
    }
});

test("a record that the owner prepared for a role recording is no answer of that role", () => {
    // repeats-member-finance.json rows 9 and 22: the owner (actor) creates and deletes the client that the member tries to change.
    const rows=table().rows.filter(r=>["createClient","deleteClient"].includes(r.operation)&&JSON.stringify(r.when)===JSON.stringify(dev));
    const cited=(role)=>rows.filter(r=>r.role===role).flatMap(r=>r.answers.map(a=>a.source)).filter(s=>/repeats-member-finance\.json#\/rows\/(?:9|22)$/.test(s));
    assert.equal(cited("owner").length,2);
    assert.equal(cited("member").length,0);
    for(const role of staff) {
        const own=rows.filter(r=>r.role===role);
        assert.deepEqual(own.map(r=>r.operation),["createClient","deleteClient"],role);
        assert.ok(own.every(r=>r.answers.length>0&&r.answers.every(a=>a.gate!=="passed")),role+": no accepted answer");
        // A team manager's right to create a client can be a grant that no request shows.
        assert.deepEqual(own.map(r=>r.decision),[role==="team_manager"?"varies":"deny","deny"],role);
    }
});

test("a key that did not have the role of its label gives no answer of that role", () => {
    const lacked=JSON.parse(readFileSync(new URL("../../spec/evidence/live-agreement.json",import.meta.url),"utf8")).reasons.filter(r=>r.lacked);
    assert.deepEqual(lacked.map(r=>[r.lacked,r.recordings]),[["project_manager",["admin-domain-reads.json","reads-role-project-manager-nulls.json","reads-role-project-manager-paging.json"]]]);
    const {rows}=table(),of=(role,names)=>rows.filter(r=>r.role===role&&r.answers?.some(a=>names.some(name=>a.source.includes("/recordings/"+name+"#")))).map(r=>r.operation);
    for(const {lacked:role,recordings} of lacked)assert.deepEqual(of(role,recordings),[]);
    // The rows of the others in such a recording count.
    for(const role of ["owner","member","team_manager"])assert.ok(of(role,["admin-domain-reads.json"]).length,role);
    // A recording that shows the role in the roster has the refusal of the created records.
    const [created,...others]=rows.filter(r=>r.operation==="getCreatedEntityInfo"&&r.role==="project_manager");
    assert.deepEqual([created.decision,created.proof?.by,created.answers.map(a=>a.status),others],["deny","role",[403],[]]);
    const [file,row]=created.answers[0].source.split("#/rows/");
    assert.equal(splitOf(file),"tuning");
    const {context,rows:asked}=JSON.parse(readFileSync(new URL("../../"+file,import.meta.url),"utf8")),proof=context.roleProof.project_manager;
    assert.deepEqual([asked[row].role,asked[row].status,/entities\/created$/.test(asked[row].path)],["project_manager",403,true]);
    assert.deepEqual([proof.before,proof.during.map(r=>r.role),proof.plan,proof.after],[[],["PROJECT_MANAGER"],200,[]]);
    assert.deepEqual(rows.filter(r=>r.operation==="getProjectTotals"&&r.role==="project_manager").map(r=>r.decision),["allow","allow"]);
});

test("the page names each operation whose refusals of a project manager are from the night of the doubt, or from a key whose role no sweep shows", () => {
    const from="2026-12-20T22:43:27",to="2026-12-21T04",times=new Map();
    const time=({source})=>{const file=source.split("#")[0];if(!times.has(file))times.set(file,JSON.parse(readFileSync(new URL("../../"+file,import.meta.url),"utf8")).recordedAt??"");return times.get(file);};
    const cells=Map.groupBy(table().rows.filter(r=>r.role==="project_manager"&&r.answers),r=>r.operation);
    const doubted=[...cells].filter(([,rows])=>rows.every(r=>r.decision==="deny")&&rows.flatMap(r=>r.answers).filter(a=>a.gate!=="not-reached").every(a=>time(a)>=from&&time(a)<to)).map(([operation])=>operation);
    const shown=sweepRefusals();
    assert.ok(doubted.length>DOUBTED.length);
    assert.deepEqual([...DOUBTED].sort(),doubted.filter(operation=>!shown.has(operation+"\u0000project_manager")).sort());
});

test("a second role takes no right away: what one role may do in the role-test workspace holds beside a refusal of another role", () => {
    const lookup=createRoleLookup(compact(table()),{source:"decisive"}),answer=(operation,role,settings=dev)=>lookup.answer(operation,role,settings).decision;
    assert.equal(answer("getProjectTotals","project_manager"),"allow");
    // One role is accepted and the other is refused: the SDK sends the request.
    for(const role of ["project_manager+team_manager","project_manager+member"])assert.equal(answer("getProjectTotals",role),"varies",role);
    for(const role of ["team_manager","member","team_manager+member"])assert.equal(answer("getProjectTotals",role),"deny",role);
    // A setting refuses both roles.
    assert.equal(answer("getInProgressTimeEntries","project_manager+member",{...dev,onlyAdminsSeeAllTimeEntries:true}),"deny");
});

test("the text of a refusal is Clockify's or missing, never the mask of the recorder", () => {
    const sdk=compact(table()),message=(operation,role)=>{const r=sdk.rows.find(r=>sdk.operations[r[0]]===operation&&sdk.roles[r[1]]===role&&sdk.denials[r[4]]);return sdk.denials[r[4]];};
    for(const data of [sdk,...renderTwin(table()).split("\n").filter(line=>line.startsWith("export const ROLE_DATA")).map(line=>JSON.parse(line.slice(line.indexOf("{"),-1)))])
        assert.deepEqual(data.denials.filter(([, , text])=>text==="redacted"),[]);
    assert.deepEqual(message("getWebhooks","project_manager"),[403,501,"Access Denied"]); // another row of the cell has the text
    assert.equal(message("getDeletedEntityInfo","project_manager")[2],null);
});

test("the reads that an administrator sent around a write are no answers of the role that wrote", () => {
    // omissions-gap3-member.json rows 19 to 24: an administrator reads the invoice before and after the member's refused import.
    const rows=table().rows.filter(r=>r.operation==="getInvoice"&&JSON.stringify(r.when)===JSON.stringify(dev));
    const cited=(role)=>rows.filter(r=>r.role===role).flatMap(r=>r.answers.map(a=>a.source)).filter(s=>/omissions-gap3-/.test(s));
    assert.equal(cited("member").length,0);
    assert.ok(cited("admin").length>0);
    for(const role of staff)assert.deepEqual(rows.filter(r=>r.role===role).map(r=>r.decision),["deny"],role);
});

const cellOf=(rows,operation,role,when)=>rows.find(r=>r.operation===operation&&r.role===role&&JSON.stringify(Object.entries(r.when).sort())===JSON.stringify(Object.entries(when).sort()));

test("a refusal is a rule only with a recording that shows its cause: the role, or the value of a setting", () => {
    const docs=new Map(),at=source=>{
        const [file,row]=source.split("#/rows/");
        if(!docs.has(file))docs.set(file,JSON.parse(readFileSync(new URL("../../"+file,import.meta.url),"utf8")));
        const doc=docs.get(file),r=doc.rows[row],reads=/an admin read, the write, an admin read/.test(doc.description??"")&&r.method==="GET";
        return {status:r.status,role:reads?"admin":r.role??r.actor??doc.context?.role,file,day:(r.at??doc.recordedAt)?.slice(0,10)};
    };
    for(const r of table().rows) {
        const cell=[r.operation,r.role,JSON.stringify(r.when)].join(" ");
        assert.equal(r.proof!==undefined,r.decision==="deny",cell);
        if(!r.proof)continue;
        const {by,settings,refused,accepted}=r.proof,refusal=at(refused),passed=accepted&&at(accepted);
        assert.ok([401,403].includes(refusal.status),cell);
        assert.ok(!passed||passed.status<300,cell);
        // The same request of the owner or an administrator passed, in the same recording or on the same day.
        if(by==="role")assert.ok(["owner","admin"].includes(passed.role)&&(passed.file===refusal.file||passed.day!==undefined&&passed.day===refusal.day),cell);
        // It passed with another value of the setting, or the refusal names the timer-only mode.
        else assert.ok(Object.keys(settings).length>0&&(passed||r.answers.some(a=>a.code===4030)),cell);
    }
});

test("a refusal with another cause, or with none on record, is no rule for the SDK and stays the answer of the twin", () => {
    const {rows}=table();
    for(const [operation,roles,when,cause] of [
        // role-access-matrix.json rows 1168 and 1176: the expense of another person.
        ["createExpense",["member","project_manager"],{roleProfile:"g"},"target"],
        // role-access-matrix.json row 401: a project manager gets 200 (profile i) after a switch in the web app that no setting shows.
        ["getApprovalRequests",["project_manager"],{roleProfile:"a"},"switch"],
        // recordings/effects-w-e3.json rows 54 to 56: no recording has the removal of a member accepted for the owner or an administrator.
        ["removeMember",staff,dev,"unproven"],
        // recordings/effects-w-e1.json rows 7, 37 and 62: the owner can give a role, but the rows do not say to whom the refused person gave one.
        ["createUserRole",staff,dev,"unproven"],
        // recordings/live-group-members.json rows 8, 9 and 20 to 23: a team manager and other people. Nobody recorded one of the team.
        ...MEMBERS.map(operation=>[operation,["team_manager"],dev,"target"]),
    ])for(const role of roles) {
        const cell=cellOf(rows,operation,role,when),name=operation+"/"+role;
        assert.deepEqual([cell.decision,cell.answers.some(a=>a.gate==="passed"),[...new Set(cell.answers.filter(a=>a.gate==="denied").map(a=>a.refused))]],["varies",false,[cause]],name);
        assert.equal(measuredRoleAnswer(operation,role,when).decision,"deny",name);
    }
});

const planners="schedulingSettings.whoCanCreateAssignments";
test("each recorded refusal to plan counts for the value of the setting that its recording has", () => {
    // Only two recordings have another value than ADMINS. They name it in the header, and mark each row from before the change.
    const docs=new Map(),read=file=>docs.get(file)??docs.set(file,readFileSync(new URL("../../"+file,import.meta.url),"utf8")).get(file),counts={};
    for(const {operation,role,when,answers} of table().rows)for(const {gate,source} of answers??[]) {
        if(gate!=="denied"||!PLANNING.includes(operation)||!staff.includes(role))continue;
        const [file,row]=source.split("#/rows/"),values=[...read(file).matchAll(/"whoCanCreateAssignments":\s*"(\w+)"/g)].map(m=>m[1]).filter(value=>value!=="ADMINS"),value=when[planners]??"ADMINS";
        if(values.length) {
            const {context,rows}=JSON.parse(read(file));
            assert.equal(value,rows[row].settings==="baseline"?context.baseline[planners]:context.workspaceSettings.schedulingSettings.whoCanCreateAssignments,source);
        } else assert.equal(value,"ADMINS",source);
        counts[value]=(counts[value]??0)+1;
    }
    // recordings/live-settings-who-plans.json and live-settings-everyone-plans.json: each refused request of the two roles.
    assert.ok(counts.ADMINS>150,JSON.stringify(counts));
    assert.deepEqual([counts.ADMINS_AND_PROJECT_MANAGERS,counts.ANYONE],[38,24]);
    // The role-test workspace has ADMINS. A request that Clockify accepts with another value does not undo the refusals there.
    for(const operation of ["createRecurring","editRecurringPeriod","copyAssignment","publishAssignments"])for(const role of ["team_manager","member"]) {
        assert.equal(cellOf(table().rows,operation,role,{roleProfile:"a"}).decision,"deny",operation+"/"+role);
    }
});

test("while everyone plans, a member's requests settle the own work and nobody else's, and a team manager's refusals settle the person", () => {
    const {rows}=table(),anyone={...dev,[planners]:"ANYONE"},admins={...dev,[planners]:"ADMINS_AND_PROJECT_MANAGERS"},settings=value=>({...dev,schedulingSettings:{whoCanCreateAssignments:value}});
    for(const [operation,member,manager] of [["createRecurring","varies","varies"],["editRecurring","varies","varies"],["deleteRRecurringAssignment","varies","varies"],["editRecurringPeriod","varies","varies"],
        ["copyAssignment","deny","varies"],["publishAssignments","deny","allow"],["getAllAssignments","allow","allow"]]) {
        assert.deepEqual(["member","team_manager"].map(role=>cellOf(rows,operation,role,anyone).decision),[member,manager],operation);
        assert.deepEqual(["member","team_manager"].map(role=>cellOf(rows,operation,role,admins).decision),["deny","deny"],operation);
        // The twin keeps the refusal of a copy, and refuses nothing of a project manager for a value that no recording shows.
        for(const value of ["ANYONE","ADMINS_AND_PROJECT_MANAGERS"])assert.notEqual(measuredRoleAnswer(operation,"project_manager",settings(value)).decision,"deny",operation+" "+value);
        assert.notEqual(measuredRoleAnswer(operation,"team_manager+project_manager",settings("ADMINS_AND_PROJECT_MANAGERS")).decision,"deny",operation);
        assert.equal(measuredRoleAnswer(operation,"team_manager",settings("ADMINS_AND_PROJECT_MANAGERS")).decision,"deny",operation);
    }
    // Rows 27 to 98 of recordings/live-settings-everyone-plans.json: the reason why a team manager's refusals are no rule for the SDK.
    assert.deepEqual([...new Set(cellOf(rows,"createRecurring","team_manager",anyone).answers.filter(a=>a.gate==="denied").map(a=>a.refused))],["target"]);
    const data=compact(table()),own=data.rows.filter(([,,,decision])=>decision===3).map(([o,role,state])=>[data.operations[o],ROLES[role],data.states[state][planners]].join(" "));
    assert.deepEqual(own,["createRecurring member ANYONE"]);
});

test("the refusal of a creation names the setting of that creation, and no other one that changed in the same run", () => {
    const causes=table().rows.filter(r=>["createNewTag","createTask"].includes(r.operation)&&r.when.roleProfile===undefined&&r.proof?.by==="setting").map(r=>r.operation+" "+r.role+" "+Object.keys(r.proof.settings).sort());
    assert.deepEqual(causes.sort(),["createNewTag member onlyAdminsCreateTag,whoCanCreateTags","createNewTag member state","createNewTag project_manager state",
        "createTask member onlyAdminsCreateTask,whoCanCreateTasks","createTask member state","createTask project_manager state"]);
});

test("a refusal that a setting explains names that setting, also one that the recorded state does not show", () => {
    // recordings/live-settings-task-rates.json: with task rates off everybody is refused, and the owner's request passes with them on.
    const {rows}=table();
    for(const operation of ["setTaskCostRate","setTaskHourlyRate"])for(const role of ["owner","project_manager"]) {
        const cell=cellOf(rows,operation,role,dev);
        assert.deepEqual([cell.decision,cell.proof.by,cell.proof.settings],["deny","setting",{taskRateEnabled:false}],operation+"/"+role);
    }
    const data=compact(table()),off=data.states.findIndex(s=>s.taskRateEnabled===false&&s.onlyAdminsCreateProject===true);
    assert.ok(data.rows.some(([o,,state])=>data.operations[o]==="setTaskCostRate"&&state===off));
});
