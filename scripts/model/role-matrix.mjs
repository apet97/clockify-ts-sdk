// Builds the one role x setting table (spec/model/roles.json) from measured rows only,
// and writes everything generated from it: docs/roles-and-permissions.md, the twin's
// role answers and the SDK's role pre-check data. `--check` fails on a cell with
// neither a source nor `unknown`, and on a stale generated file.
import {readFileSync,writeFileSync,readdirSync} from "node:fs";
import {join,dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {transformSync} from "esbuild";
import {citableCassettes} from "./measured-refusals.mjs";
import {lackedRole} from "./lacked-roles.mjs";
import {loadCapture} from "../spec/official.mjs";

const root=join(dirname(fileURLToPath(import.meta.url)),"../..");
export const ROLES=["owner","admin","project_manager","team_manager","member"];
const RATE_FIELDS=["hourlyRate","costRate"];
const OUT={
    table:"spec/model/roles.json",
    docs:"docs/roles-and-permissions.md",
    twin:"testkit/emulator-roles.generated.mjs",
    twinLookup:"testkit/emulator-role-lookup.generated.mjs",
    sdk:"wrapper/internal/role-matrix.generated.ts",
};
const LOOKUP="wrapper/internal/role-lookup.ts";
const read=file=>JSON.parse(readFileSync(join(root,file),"utf8"));

// Recorded files whose rows carry a role (row.role or context.role).
const ROLE_ACCESS="spec/evidence/role-access-matrix.json";
const ROW_DIR="spec/evidence/role-rows";
const RECORDINGS="spec/evidence/recordings";

const shape=(method,path)=>method.toUpperCase()+" "+path.replace(/^\/v1(?=\/)/,"").replace(/\{[^}]+\}/g,"{}");

// The official 175 operations, each with the SDK action the parity catalog names for it.
export function catalog() {
    const actions=new Map(read("spec/surface/operation-parity.json").operations.map(o=>[shape(o.method,o.path),o.sdk.replace(/^client\./,"")]));
    const ops=[];
    for(const [path,item] of Object.entries(loadCapture().doc.paths))for(const [method,op] of Object.entries(item)) {
        if(!op?.operationId)continue;
        const p=path.replace(/^\/v1(?=\/)/,"");
        ops.push({method:method.toUpperCase(),path:p,operationId:op.operationId,action:actions.get(shape(method,path))??null,segments:p.split("/").filter(Boolean)});
    }
    return ops;
}

// Recorded paths come in three spellings: templated, concrete, and relative to the workspace.
export function normalPath(path) {
    let p=path.split("?")[0].replace(/^\/(?:api\/)?v1(?=\/)/,"");
    if(p.startsWith("/reports/workspaces/"))p=p.slice("/reports".length);
    else if(p.startsWith("/reports/"))p="/workspaces/{workspaceId}"+p.slice("/reports".length);
    else if(!/^\/(?:workspaces|user|file|shared-reports|addons)(?:\/|$)/.test(p)||p==="/workspaces")p=p==="/workspaces"?p:"/workspaces/{workspaceId}"+p;
    return p;
}

export function matcher(ops=catalog()) {
    return (method,path)=>{
        const segs=normalPath(path).split("/").filter(Boolean);
        let best,score=-1;
        for(const op of ops) {
            if(op.method!==method.toUpperCase()||op.segments.length!==segs.length)continue;
            let literal=0,ok=true;
            for(let i=0;i<segs.length;i++) {
                const t=op.segments[i];
                if(t.startsWith("{"))continue;
                if(t!==segs[i]){ok=false;break;}
                literal++;
            }
            if(ok&&literal>score){best=op;score=literal;}
        }
        return best;
    };
}

// Settings that the measured rows show change a role's answer. Each row's state records the
// recorded workspace's values of these, overlaid with the setting the row varied.
export const ROLE_SETTINGS=["onlyAdminsCreateProject","onlyAdminsCreateTag","onlyAdminsCreateTask","onlyAdminsSeeBillableRates","timeTrackingMode","lockTimeEntries"];
const DEVELOPER_SNAPSHOT=`${ROW_DIR}/settings-baseline.json`;

function snapshotState(settings) {
    const inner=settings?.workspaceSettings??settings;
    if(!inner||typeof inner!=="object")return undefined;
    const when={};
    for(const k of ROLE_SETTINGS)if(k in inner)when[k]=k==="lockTimeEntries"?(inner[k]===null?null:"set"):inner[k];
    return Object.keys(when).length?when:undefined;
}

// "a=b+c=d" -> {a:"b",c:"d"}; a bare word names a state with no single setting value.
export function stateOf(label) {
    if(!label||/^(?:baseline|setup|cleanup)\b/.test(label))return {};
    const when={};
    for(const part of label.split("+")) {
        const at=part.indexOf("=");
        if(at<0){when.state=when.state?when.state+"+"+part:part;continue;}
        const k=part.slice(0,at),raw=part.slice(at+1);
        when[k]=k==="lockTimeEntries"?"set":raw==="true"?true:raw==="false"?false:raw;
    }
    return when;
}

// The value of a setting by its path, such as "timeOff.active".
const settingAt=(settings,path)=>path.split(".").reduce((value,key)=>value?.[key],settings);

// The state of a recording's rows. A recording of a changed setting names in context.baseline what it changed, with the values
// from before: `before` is the state of the rows that it marks with settings "baseline". Every changed setting is a condition of
// the rows after the change, also one outside ROLE_SETTINGS. So a 403 while time off is switched off is no answer of the normal workspace.
export function recordingState({workspaceSettings,baseline={}}={},developer={}) {
    const now=snapshotState(workspaceSettings)??developer,others=Object.keys(baseline).filter(path=>!ROLE_SETTINGS.includes(path));
    return {before:{...now,...snapshotState(baseline)},now:{...now,...Object.fromEntries(others.map(path=>[path,settingAt(workspaceSettings,path)]))}};
}

// A row's state applies to a caller's settings when every recorded value agrees;
// "set" stands for any lock date, null for no lock.
export function stateApplies(when,settings={}) {
    return Object.entries(when).every(([k,v])=>{
        const have=k==="roleProfile"?(settings.roleProfile??"a"):settingAt(settings,k);
        if(v==="set")return typeof have==="string"&&have.length>0;
        if(v===null)return have===null||have===undefined;
        return have===v;
    });
}

function answerOf(status,response) {
    const body=response&&typeof response==="object"?response:{};
    if(status>=200&&status<300) {
        const item=Array.isArray(body)?body[0]:(body.first??body);
        const fields={};
        if(item&&typeof item==="object")for(const f of RATE_FIELDS)if(f in item)fields[f]=item[f]===null?"hidden":"visible";
        return Object.keys(fields).length?{status,fields}:{status};
    }
    const a={status};
    if(body.code!==undefined)a.code=body.code;
    if(typeof body.message==="string")a.message=body.message.slice(0,160);
    return a;
}

// A locked time entry and a locked expense.
const LOCK_CODES=[1003,1006];

// A refusal whose code or text names a cause other than the role: an approved entry (4005), a missing plan and a project
// that the caller cannot see. A lock and the timer-only mode (4030) are answers of the state where that setting is on.
function otherCause({code,message}={},when={}) {
    return code===4005||/^(?:wrong subscription plan$|you are not allowed to see the project with ID )/i.test(message??"")||(LOCK_CODES.includes(code)&&when.lockTimeEntries!=="set")||
        (code===4030&&when.timeTrackingMode!=="STOPWATCH_ONLY");
}

// A 2xx passed the role gate, a 401/403 is the gate (or the gate of a setting in `when`) answering;
// any other status (400 validation, 404 unknown id, 5xx) and a 401/403 with another cause do not settle the role.
export const gateOf=(status,response,when)=>status>=200&&status<300?"passed":
    (status===401||status===403)&&!otherCause(response??{},when)?"denied":"not-reached";

// A recording that changed a setting names it on the row (`setting`), under the start settings of the workspace.
function changedState(setting={}) {
    return Object.fromEntries(Object.entries(setting).filter(([k])=>!k.startsWith("approvalSettings."))
        .map(([k,v])=>[k.replace(/^entityCreationPermissions\./,""),k==="lockTimeEntries"&&v!==null?"set":v]));
}

// Whose record a request was about: the caller's own ("own"), another person's ("other"), or nothing that the recording says. The person in
// the path or in the body decides where the recording names its callers, else the name of the request.
export function recordOf({case:name="",path="",body,request={}},me) {
    const sent=request.body??body??{};
    const people=[request.pathParams?.userId,sent.userId,sent.userIds,sent.assigneeIds,...[...(request.path??path).matchAll(/\/(?:users?|member-profile)\/([0-9a-f]{24})/g)].map(m=>m[1])].flat().filter(Boolean);
    if(me&&people.length)return people.includes(me)?"own":"other";
    return /other(?!-(?:task|type|case|source))|another/i.test(name)?"other":/(?:^|[._ ])own(?! fresh group)|self/i.test(name)?"own":undefined;
}

// A recording of the developer workspace that shows only a part of the role settings. The others had their start values there.
const partial=when=>when.roleProfile===undefined&&ROLE_SETTINGS.some(k=>!(k in when));
// Such a recording also answers for the whole state, so that one state has one answer. Its own shorter state still answers where a setting
// that it does not show has another value.
function* rowsByState() {
    const developer=snapshotState(read(DEVELOPER_SNAPSHOT).snapshot.settings);
    for(const row of measuredRows()) {
        yield row;
        if(partial(row.when))yield {...row,when:{...developer,...row.when}};
    }
}

const dayOf=(doc,row)=>(row.at??doc.recordedAt)?.slice(0,10);

function* measuredRows() {
    const ra=read(ROLE_ACCESS);
    for(const [i,r] of ra.rows.entries())
        yield {method:r.method,path:r.route,role:r.role,status:r.status,response:r.code==null?{}:{code:r.code},record:recordOf(r),
            when:{roleProfile:r.profile},plan:r.plan??ra.plan,case:r.case,source:`${ROLE_ACCESS}#/rows/${i}`};
    const developer=snapshotState(read(DEVELOPER_SNAPSHOT).snapshot.settings);
    for(const name of readdirSync(join(root,ROW_DIR)).filter(f=>f.endsWith(".json")).sort()) {
        const file=`${ROW_DIR}/${name}`,doc=read(file);
        const base=snapshotState(doc.snapshot?.settings??doc.settings?.before??doc.workspaceSettings??doc.context?.workspaceSettings??doc.settings)??developer;
        for(const [i,r] of (doc.rows??[]).entries()) {
            const role=r.role??doc.context?.role;
            if(!ROLES.includes(role)||typeof r.status!=="number")continue;
            yield {method:r.method,path:r.path,operationId:r.operationId,role,status:r.status,response:r.response,body:r.request?.body,
                record:recordOf(r,doc.context?.callers?.[role]),day:dayOf(doc,r),when:{...base,...stateOf(r.label??doc.label)},plan:r.plan??doc.context?.plan,case:r.case,source:`${file}#/rows/${i}`};
        }
    }
    for(const name of readdirSync(join(root,RECORDINGS)).filter(f=>f.endsWith(".json")).sort()) {
        const file=`${RECORDINGS}/${name}`,doc=read(file);
        if(!Array.isArray(doc.rows))continue;
        const {before,now}=recordingState(doc.context,developer);
        const adminReads=/an admin read, the write, an admin read/.test(doc.description??""); // such a file names the role of the write on its reads too
        for(const [i,r] of doc.rows.entries()) {
            const role=adminReads&&r.method==="GET"?"admin":r.role??r.actor??doc.context?.role; // the owner prepares and removes the records of a role recording (actor)
            if(!ROLES.includes(role)||typeof r.status!=="number"||gateOf(r.status)==="not-reached")continue;
            if(r.credential!==undefined&&r.credential!=="API key")continue; // an add-on's token has rights of its own
            const state=r.settings==="baseline"?before:r.snapshot===undefined?now:{...(snapshotState(doc.snapshots?.[r.snapshot])??now),...changedState(r.setting)};
            yield {method:r.method,path:r.path,operationId:r.operationId,role,status:r.status,response:r.response,body:r.request?.body,
                record:recordOf(r,doc.context?.callers?.[role]),day:dayOf(doc,r),when:state,plan:doc.context?.plan,case:r.case,source:`${file}#/rows/${i}`,lacked:lackedRole(file,role)};
        }
    }
}

// A role that may not see rates gets 403 for a report with amounts, and 200 for the same report with HIDE_AMOUNT
// (role-rows/reports.json row 76 and recordings/reports.json row 102, the team manager). Without amountShown a report has amounts. Such a refusal settles the
// request, not the role.
const AMOUNT_REPORTS=["generateDetailedReport","generateSummaryReport","generateWeeklyReport"];
const refusesAmounts=(op,row)=>AMOUNT_REPORTS.includes(op.operationId)&&row.body?.amountShown!=="HIDE_AMOUNT";

// The right to create clients, projects, tags and tasks can be a grant in Roles & permissions, which no request shows. Under the
// same settings a team manager got 201 (cassettes/elevation/capabilities-creation-20261213062936918.json rows 15, 29, 32 and 45,
// and with the policy ADMINS -20261213063328538 rows 15, 29, 32 and 42) and 403 (-20261213063057786 rows 15, 27, 28 and 40, and with
// ADMINS -20261213063218389 rows 15, 27, 28 and 37). A project from a template and a project that becomes one need the same right: 200 in
// -sweep-member-projects-off-20261214024724146.json rows 870 and 872, and 403 in -sweep-team-projects-off-20261214045958237.json rows 36
// and 39. Where the policy lets project managers create, one got 201 for a client, a tag and a project (-20261213062936918 rows 34, 37
// and 49) and 403 in the developer workspace (role-rows/settings-one.json rows 147 and 149).
// Such a refusal settles the workspace, not the role.
const CREATION_POLICY={createClient:"whoCanCreateProjectsAndClients",createNewProject:"whoCanCreateProjectsAndClients",createProjectFromTemplate:"whoCanCreateProjectsAndClients",
    updateIsProjectTemplate:"whoCanCreateProjectsAndClients",createNewTag:"whoCanCreateTags",createTask:"whoCanCreateTasks"};
const byGrant=({operationId},{role,when})=>operationId in CREATION_POLICY&&(role==="team_manager"||
    role==="project_manager"&&operationId!=="createTask"&&when[CREATION_POLICY[operationId]]==="ADMINS_AND_PROJECT_MANAGERS");
// The setting that refuses an operation to everybody else than an administrator. A state where it is on says what refused.
const SWITCHES={createClient:"onlyAdminsCreateProject",createNewProject:"onlyAdminsCreateProject",createProjectFromTemplate:"onlyAdminsCreateProject",
    updateIsProjectTemplate:"onlyAdminsCreateProject",createNewTag:"onlyAdminsCreateTag",createTask:"onlyAdminsCreateTask",getInProgressTimeEntries:"onlyAdminsSeeAllTimeEntries"};

// Where only administrators change the billable flag, recordings/live-settings-billable.json has one request of each role for these two.
// A member's expense was refused because the request changed the flag (row 45), and a team manager's entry because its person is not in
// the team (row 61). In the default settings the same refusals stand beside accepted requests, so they settle the request, not the role.
const FLAG_REQUESTS=["updateExpense","createForOthers"];
const byRequest=({operationId},{when})=>when.onlyAdminsCanChangeBillableStatus===true&&FLAG_REQUESTS.includes(operationId);

// The setting that says who may create assignments. It decides these operations for everybody below administrator. recordings/
// live-settings-who-plans.json and live-settings-everyone-plans.json have its two other values, and every older recording that shows it has
// ADMINS. So a refusal in a state without the setting is one with ADMINS. When the setting is not known, the SDK sends the request. The
// setting limits a state and does not make it more specific, so it cannot outweigh the accepted request of a person's other role.
const PLANNERS="schedulingSettings.whoCanCreateAssignments";
export const PLANNING=["createRecurring","editRecurring","deleteRRecurringAssignment","editRecurringPeriod","copyAssignment","publishAssignments","getAllAssignments"];
// With ANYONE a team manager got 403 for the admin's assignments and for a copy of the own one (rows 75 to 94 of the second file). Nobody in
// these requests is in the manager's team, so a refusal settles the person, not the role.
const outsideTeam=({operationId},{role,when})=>role==="team_manager"&&(MEMBERS.includes(operationId)||PLANNING.includes(operationId)&&when[PLANNERS]==="ANYONE");
// The same for the members of a user group. A team manager got 403 for somebody whom he does not manage (recordings/live-own-group.json row 17)
// and for people of whom no row says it (live-group-members.json rows 8 and 9). Nobody records a person of the team: the people of the recorded
// team are no test accounts. So the SDK sends these requests. It refuses only a team manager who leaves a group (live-own-group.json row 14).
export const MEMBERS=["addUser","deleteUser"];

const key=(op,role,when)=>op+"\u0000"+role+"\u0000"+JSON.stringify(Object.entries(when).sort());

// The sweeps are recordings from other workspaces with requests of every role. Each row names all settings of its moment and, for many
// operations, the record that it was about: whose it is (`subject`), and whether the caller manages its project (`managed`). A held-out
// run is no source of a rule: wrapper/tests/write-guard-recordings.test.ts asks the finished guard about all runs.
const SWEEPS="spec/evidence/cassettes/elevation/";
let sweepRows;
function sweeps(match) {
    if(sweepRows)return sweepRows;
    sweepRows=[];
    const operations=new Map();
    for(const file of citableCassettes(read("spec/evidence/live-probe-ledger.json"))) {
        const doc=read(file),seen=new Set();
        for(const [i,r] of doc.rows.entries()) {
            const settings=doc.settings?.[r.settings],route=r.method+" "+r.path,gate=gateOf(r.status,{code:r.code??r.response?.code,message:r.response?.message});
            if(!settings||r.tokenType!=="apiKey"||gate==="not-reached")continue;
            if(!operations.has(route))operations.set(route,match(r.method,r.path)?.operationId);
            const operation=operations.get(route),{subject,managed}=r.entity??{};
            // One row stands for the requests of a run that differ only in what the table does not know.
            const k=[operation,r.role,r.settings,gate,subject,managed].join();
            if(!operation||seen.has(k))continue;
            seen.add(k);
            sweepRows.push({operation,role:r.role,gate,record:subject==="self"?"own":subject,managed,settings:{...settings.entityCreationPermissions,...settings},
                state:doc.recordedAt.slice(0,10)+r.settings,answer:{...answerOf(r.status,r.response),gate,plan:r.plan,case:r.case,source:`${file}#/rows/${i}`}});
        }
    }
    return sweepRows;
}

// The first refusals of a role in the sweeps, by operation and role, for each operation that the role got accepted in no sweep. Only runs count
// that show that the key had the role: the role read the plan of everybody there, and a member was refused.
export function sweepRefusals(match=matcher(catalog())) {
    const runs=Map.groupBy(sweeps(match),r=>r.answer.source.split("#")[0]),refusals=new Map(),accepted=new Set();
    for(const rows of runs.values()) {
        const plan=(role,gate)=>rows.some(r=>r.operation==="getAllAssignments"&&r.role===role&&r.gate===gate);
        for(const r of rows) {
            const k=r.operation+"\u0000"+r.role;
            if(r.gate==="passed")accepted.add(k);
            else if(r.role==="project_manager"&&plan(r.role,"passed")&&!plan(r.role,"denied")&&plan("member","denied"))refusals.set(k,[...(refusals.get(k)??[]),r]);
        }
    }
    for(const k of accepted)refusals.delete(k);
    return refusals;
}

// The cells that answer for these settings, as in the generated lookup: the most specific states that apply (`here`), or every state when
// none does.
function answering(all,settings) {
    const cells=all.filter(c=>decide(c.answers)!=="unknown"),applying=cells.filter(c=>stateApplies(c.when,settings));
    const most=Math.max(...applying.map(c=>Object.keys(c.when).length));
    return {here:applying.length>0,answers:applying.length?applying.filter(c=>Object.keys(c.when).length===most):cells};
}

// Puts an accepted request of a sweep into the cells that would refuse it: they say "varies" then. Returns what the sweeps show about
// the caller's own records and about managed projects, for each operation (`about`) and for each operation of a role (`pairs`). A refusal
// counts only beside the same request of the owner, accepted under the same settings on the same day. `refused` has the first row of every
// refusal of such a record.
function addSweeps(cells,rows) {
    const pairs=new Map(),about=new Map(),accepted=new Map(),refused=new Map();
    for(const cell of cells.values()) {
        const k=cell.operation+"\u0000"+cell.role;
        if(!pairs.has(k))pairs.set(k,{cells:[],passed:new Set(),denied:new Set()});
        pairs.get(k).cells.push(cell);
    }
    for(const {operation,role,gate,record,state,answer} of rows)if(gate==="passed"&&ADMINS.includes(role))
        for(const kind of [record,"own"])accepted.set([operation,state,kind].join(),answer.source);
    for(const {operation,role,gate,record,managed,settings,state,answer} of rows) {
        if(!about.has(operation))about.set(operation,new Set());
        if(record==="own")about.get(operation).add("own");
        if(managed!==undefined)about.get(operation).add("managed");
        const name=operation+"\u0000"+role,pair=pairs.get(name),targets=[record==="own"&&"own",managed===true&&"managed"].filter(Boolean);
        if(gate==="denied"&&targets.length)refused.set(name,{...Object.fromEntries(targets.map(target=>[target,answer.source])),...refused.get(name)});
        const owner=gate==="denied"&&accepted.get([operation,state,record].join());
        if(!pair||(gate==="denied"&&!owner))continue;
        for(const target of targets)pair[gate].add(target);
        const {here,answers}=answering(pair.cells,settings);
        if(gate==="denied"&&here)for(const cell of answers) {
            for(const target of targets)(cell.refusedFor??=new Set()).add(target);
            if(record==="own"||record===undefined&&!cell.sweepProof)cell.sweepProof={record,refused:answer.source,accepted:owner};
        }
        else if(gate==="passed"&&answers.length&&answers.every(c=>decide(c.answers)==="deny"))for(const cell of answers)cell.answers.push(answer);
    }
    return {pairs,about,refused};
}

const ADMINS=["owner","admin"];
// Of the settings that differ, the ones that refuse. Only its switch, its policy or a changed permission (state) decides a creation. Another
// setting that changed in the same run does not: a member created a tag while everybody saw the rates
// (cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json row 821).
function causeOf({operation},settings) {
    const deciding=operation in CREATION_POLICY?Object.entries(settings).filter(([k])=>[SWITCHES[operation],CREATION_POLICY[operation],"state"].includes(k)):[];
    return deciding.length?Object.fromEntries(deciding):settings;
}
const deniedOf=c=>c.answers.filter(a=>a.gate==="denied"),passedOf=c=>c?.answers?.filter(a=>a.gate==="passed")??[];
const sameRecord=(refused,passed)=>refused.record==="own"||refused.record===passed.record;

// What a recording shows as the cause of a refusal that a cell holds (`proof`):
// - setting: the text of the refusal names the timer-only mode (4030), or the role got the same request accepted in a state that differs only
//   in settings which this cell names. The refusal holds while they have the value of this cell.
// - role: the owner or an administrator got the same request accepted, about the same kind of record and in the same state. Both requests
//   stand in one recording, or in two of the same day.
// - setting, for everybody: the owner or an administrator is refused here too, and got the request accepted with another value of a setting.
//   When the cell does not name that setting, its start value of the developer workspace is a part of the proof.
// - A changed setting beside a refusal that the role explains: the role still explains it.
// "Access Denied" alone shows no cause. A refusal about another person's record says nothing about the caller's own. In an operation about a
// person (`personal`) neither does one that does not say whose record it was, unless the role was refused its own too and never got it.
function prove(cells,{pairs},personal,days,start) {
    const file=a=>a.source.split("#")[0],together=(a,b)=>file(a)===file(b)||(days.get(a.source)!==undefined&&days.get(a.source)===days.get(b.source));
    const admin=c=>ADMINS.includes(c.role),at=(c,role)=>cells.get(key(c.operation,role,c.when)),byOperation=new Map();
    for(const c of cells.values())byOperation.set(c.operation,[...(byOperation.get(c.operation)??[]),c]);
    const value=(c,k)=>k in c.when||c.when.roleProfile!==undefined?c.when[k]:settingAt(start,k);
    // What this state has with another value than a state of the same workspace. A profile of the role-test workspace compares with its start.
    const differs=(c,d)=>{
        const keys=[...new Set([...Object.keys(c.when),...Object.keys(d.when)])].filter(k=>value(c,k)!==value(d,k));
        return keys.length&&keys.every(k=>value(c,k)!==undefined)&&[undefined,"a"].includes(d.when.roleProfile)?Object.fromEntries(keys.map(k=>[k,value(c,k)])):undefined;
    };
    const refusesOwn=c=>{
        const all=byOperation.get(c.operation).filter(d=>d.role===c.role),sweep=pairs.get(c.operation+"\u0000"+c.role),own=a=>a.record==="own";
        return (sweep.denied.has("own")||all.some(d=>deniedOf(d).some(own)))&&!sweep.passed.has("own")&&!all.some(d=>passedOf(d).some(own));
    };
    const settles=(c,record)=>admin(c)||record==="own"||record===undefined&&(!personal.has(c.operation)||refusesOwn(c));
    const pair=(c,others,fits=()=>true)=>{
        for(const a of deniedOf(c))if(settles(c,a.record))for(const d of others){const b=passedOf(d).find(b=>sameRecord(a,b)&&fits(a,b));if(b)return {d,refused:a.source,accepted:b.source};}
    };
    const near=c=>byOperation.get(c.operation).map(d=>[d,differs(c,d)]).filter(([,settings])=>settings).sort((a,b)=>Object.keys(a[1]).length-Object.keys(b[1]).length);
    const named=(c,settings)=>Object.keys(settings).every(k=>k in c.when);
    const refusing=[...cells.values()].filter(c=>decide(c.answers)==="deny").sort((a,b)=>admin(b)-admin(a));
    for(const c of refusing) {
        const states=near(c),timer=deniedOf(c).find(a=>a.code===4030),everybody=ADMINS.map(role=>at(c,role)?.proof).find(p=>p?.by==="setting");
        const explain=(rows,fits)=>{const p=pair(c,rows.map(([d])=>d),fits);return p&&{by:"setting",settings:causeOf(c,rows.find(([d])=>d===p.d)[1]),refused:p.refused,accepted:p.accepted};};
        const own=states.filter(([d,settings])=>d.role===c.role&&named(c,settings));
        // The other state can refuse some requests too. Then the two compare only by the switch of the operation, by the permission that was
        // changed, or by the name of the request in the role-test workspace.
        const compares=([d,settings])=>decide(d.answers)==="allow"||SWITCHES[c.operation] in settings||"state" in settings;
        const same=c.role!=="owner"&&pair(c,ADMINS.filter(role=>role!==c.role).map(role=>at(c,role)),together);
        const shown=same||(c.sweepProof&&settles(c,c.sweepProof.record)&&c.sweepProof),role=shown?{by:"role",refused:shown.refused,accepted:shown.accepted}:undefined;
        c.proof=timer?{by:"setting",settings:{timeTrackingMode:c.when.timeTrackingMode},refused:timer.source}:
            admin(c)?role??explain(states.filter(([d])=>admin(d))):
            everybody?{...everybody,refused:deniedOf(c)[0].source}:
            explain(own.filter(compares))??(c.when.roleProfile===undefined?undefined:explain(own,(a,b)=>a.case===b.case))??role;
    }
    for(const c of refusing)c.proof??=near(c).find(([d,settings])=>d.role===c.role&&d.proof?.by==="role"&&named(c,settings))?.[0].proof;
}

// A refusal settles its own request. A cell says "deny" only with a proof, and only when nothing shows that another record would have been
// accepted:
// - A person's own record. Without a refused request about one, the role is not refused.
// - A project that the project manager manages, in the same way.
// - The role-test workspace let the role do it at its start (roleProfile a), or with a switch of Roles & permissions that no setting
//   shows (h: a project manager sees rates; i: a project manager approves timesheets). In the same way the developer workspace against the
//   role-test workspace, unless a value of PLANNERS explains it.
// These say themselves what refused: a changed setting that explains the refusal, a permission that was changed in the web app (state), and a
// switch for administrators (but not to a project manager whom the policy names).
const HIDDEN_SWITCHES=["h","i"];
function settle(cells,{pairs,about}) {
    for(const cell of cells.values()) {
        if(decide(cell.answers)!=="deny")continue;
        const {operation,role,when,refusedFor,proof}=cell,profile=when.roleProfile,at=state=>cells.get(key(operation,role,state));
        const named=role==="project_manager"&&when[CREATION_POLICY[operation]]==="ADMINS_AND_PROJECT_MANAGERS";
        const pair=pairs.get(operation+"\u0000"+role),open=target=>about.get(operation)?.has(target)&&!refusedFor?.has(target)&&!(pair.denied.has(target)&&!pair.passed.has(target));
        const elsewhere=profile==="a"?pair.cells.some(c=>c.when.roleProfile===undefined&&!(PLANNERS in c.when)&&passedOf(c).length):profile===undefined&&passedOf(at({roleProfile:"a"})).length;
        const judged=ADMINS.includes(role)||when.state!==undefined||(!named&&(proof?.by==="setting"||when[SWITCHES[operation]]===true));
        const reason=judged?undefined:HIDDEN_SWITCHES.some(p=>passedOf(at({roleProfile:p})).length)?"switch":open("own")||(role==="project_manager"&&open("managed"))||elsewhere?"target":undefined;
        if(proof&&!reason)continue;
        delete cell.proof;
        for(const a of deniedOf(cell))a.refused??=reason??(a.record==="other"?"target":"unproven");
    }
}

export function build() {
    const ops=catalog(),match=matcher(ops),byId=new Map(ops.map(o=>[o.operationId,o]));
    const cells=new Map(),unmatched=[],days=new Map(),without=new Map(),lost=new Map();
    for(const row of rowsByState()) {
        days.set(row.source,row.day);
        const op=byId.get(row.operationId)??match(row.method,row.path);
        if(!op){unmatched.push(row.source);continue;}
        const k=key(op.operationId,row.role,row.when);
        // The key did not have the role: no answer of the role. But what it got without the role, the role does not take away (`without`).
        if(row.lacked) {
            lost.set(k,{operation:op.operationId,action:op.action,role:row.role,when:row.when,answers:[]});
            if(gateOf(row.status,row.response,row.when)==="passed"&&!without.has(k))without.set(k,row.source);
            continue;
        }
        let cell=cells.get(k);
        if(!cell)cells.set(k,cell={operation:op.operationId,action:op.action,role:row.role,when:row.when,answers:[]});
        const answer={...answerOf(row.status,row.response),gate:gateOf(row.status,row.response,row.when)};
        if(answer.gate==="denied"&&refusesAmounts(op,row))answer.refused="amounts";
        // A lock date refuses the records before it and no later ones (recordings/live-settings-lock.json). Such a refusal
        // settles the record, not the role. The SDK's write guard compares the date.
        if(answer.gate==="denied"&&LOCK_CODES.includes(answer.code))answer.refused="locked";
        else if(answer.gate==="denied"&&byGrant(op,row))answer.refused="grant";
        else if(answer.gate==="denied"&&byRequest(op,row))answer.refused="request";
        else if(answer.gate==="denied"&&outsideTeam(op,row))answer.refused="target";
        if(row.plan)answer.plan=row.plan;
        if(row.case)answer.case=row.case;
        if(row.record)answer.record=row.record;
        answer.source=row.source;
        cell.answers.push(answer);
    }
    for(const [k,source] of without)if(cells.has(k)&&!passedOf(cells.get(k)).length)cells.get(k).without=source;
    // An operation that has no other row of the role gets the refusal of a sweep under the same settings, whose key had the role.
    const answered=new Set([...cells.values()].map(c=>c.operation+"\u0000"+c.role)),refusals=sweepRefusals(match);
    for(const [k,cell] of lost) {
        const pair=cell.operation+"\u0000"+cell.role,found=!answered.has(pair)&&!without.has(k)&&refusals.get(pair)?.find(r=>stateApplies(cell.when,r.settings));
        if(found)cells.set(k,{...cell,answers:[found.answer]});
    }
    const {conflicts,filled}=ownerStated(cells);
    const shown=addSweeps(cells,sweeps(match));
    const {settings}=read(DEVELOPER_SNAPSHOT).snapshot;
    prove(cells,shown,new Set(ops.filter(o=>o.path.includes("{userId}")).map(o=>o.operationId)),days,{...settings.entityCreationPermissions,...settings});
    settle(cells,shown);
    const rows=[];
    for(const op of ops)for(const role of ROLES) {
        const measured=[...cells.values()].filter(c=>c.operation===op.operationId&&c.role===role)
            .sort((a,b)=>JSON.stringify(a.when).localeCompare(JSON.stringify(b.when)));
        if(!measured.length)
            rows.push({operation:op.operationId,action:op.action,role,when:{},answer:"unknown"});
        for(const c of measured) {
            const decision=decide(c.answers),swept=decision==="varies"&&!ADMINS.includes(role)&&shown.refused.get(c.operation+"\u0000"+role);
            rows.push({operation:c.operation,action:c.action,role,when:c.when,decision,...(c.proof&&{proof:c.proof}),...(swept&&{swept}),...(c.without&&{without:c.without}),answers:c.answers});
        }
    }
    return {rows,unmatched,conflicts,filled};
}

// Owner-stated: owner and admin answer alike, except that an admin cannot change the status of
// (or remove the role of) another admin or the owner. Where only one of the two was measured for
// an operation, its rows stand for the other, labelled owner-stated and citing the measured row.
export const OWNER_ADMIN_EXCEPTIONS=["updateUserStatus","deleteUserRole"];
function ownerStated(cells) {
    const conflicts=[],filled=[],byOp=new Map();
    for(const cell of cells.values()) {
        if(cell.role!=="owner"&&cell.role!=="admin")continue;
        if(!byOp.has(cell.operation))byOp.set(cell.operation,{owner:[],admin:[]});
        byOp.get(cell.operation)[cell.role].push(cell);
    }
    for(const [operation,{owner,admin}] of byOp) {
        for(const o of owner) {
            const a=admin.find(c=>JSON.stringify(c.when)===JSON.stringify(o.when));
            if(!a)continue;
            const [d1,d2]=[decide(o.answers),decide(a.answers)];
            if(d1!==d2&&d1!=="unknown"&&d2!=="unknown"&&!OWNER_ADMIN_EXCEPTIONS.includes(operation))
                conflicts.push({operation,when:o.when,owner:d1,admin:d2,sources:[o.answers[0].source,a.answers[0].source]});
        }
        if(OWNER_ADMIN_EXCEPTIONS.includes(operation)||(owner.length&&admin.length))continue;
        const [from,to]=owner.length?["owner","admin"]:["admin","owner"];
        for(const c of from==="owner"?owner:admin) {
            const k=key(operation,to,c.when);
            cells.set(k,{...c,role:to,answers:c.answers.map(a=>({...a,evidence:"owner-stated",measuredAs:from}))});
            filled.push(`${operation}/${to}`);
        }
    }
    return {conflicts,filled:[...new Set(filled)]};
}

// Measured decision for a cell: allow when every request passed the gate, deny when every request that reached the
// gate was refused, unknown when none reached it, and varies when the answers differ or each refusal has a cause that is not the role
// (`refused`: the amounts of a report, a locked record, a missing grant, the flag or the person of the request, a record that is not the
// caller's own or a project that they do not manage (target), a permission that no setting shows (switch), or no recording that shows the
// cause or whose record it was (unproven)).
export function decide(answers) {
    const reached=answers.filter(a=>a.gate!=="not-reached");
    if(!reached.length)return "unknown";
    if(reached.every(a=>a.gate==="passed"))return "allow";
    return reached.some(a=>a.gate==="passed")||reached.every(a=>a.refused)?"varies":"deny";
}

export function table() {
    const {rows,unmatched,conflicts}=build();
    const profiles=read(ROLE_ACCESS).profiles;
    return {
        schemaVersion:1,
        catalog:loadCapture().capture.file.path,
        actions:"spec/surface/operation-parity.json",
        generatedBy:"scripts/model/role-matrix.mjs",
        scope:"Role x workspace-setting answers of the public API, built only from measured rows. Every row cites the recording row behind each answer, or is `unknown`. Where the recordings alone would refuse a request that a sweep (cassettes/elevation) shows accepted, the row holds that request too. `without` names a request that was accepted from a key which lacked the role: it is no answer of the role, and the twin does not take the refusals beside it for the role's. A `deny` holds its `proof`: the refused request, the accepted one beside it, and whether the role or a workspace setting is the cause. The plan check (spec/model/plans.json) runs first; this table answers only after the plan allows the operation.",
        roles:ROLES,
        roleProfiles:profiles,
        roleSettings:ROLE_SETTINGS,
        decisions:{allow:"some measured request passed the role gate",deny:"every measured request that reached the gate was refused, and a recording shows that the role or a setting is the cause (`proof`). `proof.settings` are the values that the refusal depends on",varies:"answers depend on the request (a report with or without amounts), on the entity (own vs others', managed vs not) or on a permission that no setting shows; or every request was refused and no recording shows the cause. `refused` says why a refusal does not settle the role: amounts, locked, grant, request, target (another record can be accepted), switch (a permission that no setting shows) or unproven (no recording shows the cause, or whose record it was)",unknown:"no measured request reached the gate: the SDK warns and the twin answers unknown"},
        ownerStated:{rule:"Owner and admin behave the same, except that an admin cannot remove the admin role of another admin, and cannot deactivate another admin or the owner (owner-stated). Where only one of the two was measured for an operation, its answers stand for the other with evidence owner-stated.",
            exceptions:OWNER_ADMIN_EXCEPTIONS,conflicts},
        unmatched,
        rows,
    };
}

export function counts(t) {
    const grid=new Map();
    for(const r of t.rows) {
        const k=r.operation+"/"+r.role;
        const v=r.answer==="unknown"?"unknown":r.decision==="unknown"?"cited-not-reached":"cited-decided";
        if(grid.get(k)!=="cited-decided")grid.set(k,v);
    }
    const n=s=>[...grid.values()].filter(v=>v===s).length;
    const decisions={};
    for(const r of t.rows)if(r.decision)decisions[r.decision]=(decisions[r.decision]??0)+1;
    const stated=new Set(t.rows.filter(r=>r.answers?.every(a=>a.evidence==="owner-stated")).map(r=>r.operation+"/"+r.role));
    const measuredCells=new Set(t.rows.filter(r=>r.answers?.some(a=>a.evidence!=="owner-stated")).map(r=>r.operation+"/"+r.role));
    return {cells:grid.size,measured:measuredCells.size,ownerStated:[...stated].filter(k=>!measuredCells.has(k)).length,cited:n("cited-decided")+n("cited-not-reached"),citedDecided:n("cited-decided"),
        citedGateNotReached:n("cited-not-reached"),unknown:n("unknown"),stateRows:t.rows.filter(r=>r.answers).length,
        operations:new Set(t.rows.map(r=>r.operation)).size,
        operationsWithAnyCitation:new Set(t.rows.filter(r=>r.answers).map(r=>r.operation)).size,decisions};
}

// Every row must cite (each answer has a source into an existing recording row) or say unknown.
export function citationFindings(t,{resolve=true}={}) {
    const findings=[],docs=new Map();
    for(const [i,r] of t.rows.entries()) {
        if(r.answer==="unknown"&&!r.answers)continue;
        if(!Array.isArray(r.answers)||!r.answers.length){findings.push(`rows/${i} ${r.operation}/${r.role}: neither a source nor unknown`);continue;}
        for(const a of r.answers) {
            if(typeof a.source!=="string"||!a.source.includes("#/rows/")){findings.push(`rows/${i} ${r.operation}/${r.role}: answer without a source`);continue;}
            if(!resolve)continue;
            const [file,ptr]=a.source.split("#/rows/");
            if(!docs.has(file)){try{docs.set(file,read(file));}catch{docs.set(file,null);}}
            if(!docs.get(file)?.rows?.[Number(ptr)])findings.push(`rows/${i} ${r.operation}/${r.role}: source ${a.source} does not resolve`);
        }
    }
    return findings;
}

// The page answers one question: may a role call an operation, and if not, what decides it. It prints one row per operation for
// the workspace of the start settings, and one row per group of other states in which an answer differs. roles.json has every
// answer with its recording row.
const START_STATE={onlyAdminsCreateProject:true,onlyAdminsCreateTag:false,onlyAdminsCreateTask:false,onlyAdminsSeeBillableRates:true,timeTrackingMode:"DEFAULT",lockTimeEntries:null};

const settingsText=settings=>Object.entries(settings).map(([k,v])=>`${k}=${v}`).join(", ");

const answerText=r=>{
    if(r.answer==="unknown"||r.decision==="unknown")return "unknown";
    let text=r.decision;
    if(r.decision==="deny"&&r.proof?.by==="setting")text+=` (${settingsText(r.proof.settings)})`;
    if(r.decision==="varies") {
        const reasons=[...new Set(r.answers.filter(a=>a.gate==="denied"&&a.refused).map(a=>a.refused))].sort();
        if(reasons.length)text+=`: ${reasons.join(", ")}`;
    }
    const denial=r.decision==="allow"?undefined:r.answers.find(a=>a.gate==="denied"&&a.code!==undefined&&![501,a.status].includes(a.code));
    if(denial)text+=` [code ${denial.code}]`;
    const rates=new Map();
    if(r.decision==="allow")for(const a of r.answers)for(const [field,seen] of Object.entries(a.fields??{}))rates.set(field,(rates.get(field)??new Set()).add(seen));
    const hidden=[...rates].filter(([,seen])=>seen.has("hidden")).map(([field,seen])=>seen.size>1?`${field} hidden or visible`:`${field} hidden`);
    if(hidden.length)text+=` (${hidden.join(", ")})`;
    if(r.answers.every(a=>a.evidence==="owner-stated"))text+=" (owner-stated)";
    return text;
};

const shortSource=source=>source.replace(/^spec\/evidence\//,"").replace(/^cassettes\/elevation\//,"elevation/").replace(/\.json#\/rows\//,"#");

// One recording row for a printed row: the request that decides the answer of the lowest role that is not simply allowed.
const rowSource=cells=>{
    const byRank=[...ROLES].reverse().map(role=>cells[role]).filter(r=>r?.answers);
    const r=byRank.find(c=>c.decision==="deny"||c.decision==="varies")??byRank[0];
    if(!r)return "";
    const answer=r.answers.find(a=>a.gate===(r.decision==="allow"?"passed":"denied"))??r.answers[0];
    return "`"+shortSource(r.proof?.refused??answer.source)+"`";
};

const COLUMNS=["owner, admin","project_manager","team_manager","member"];
const columnTexts=cells=>{
    const [owner,admin]=["owner","admin"].map(role=>cells[role]&&answerText(cells[role]));
    // The two admin roles share a column. One measured role stands for both, except where the rule does not hold.
    const named=OWNER_ADMIN_EXCEPTIONS.includes((cells.owner??cells.admin)?.operation);
    const admins=owner===admin||(!named&&(owner===undefined||admin===undefined))?owner??admin:[owner&&`owner: ${owner}`,admin&&`admin: ${admin}`].filter(Boolean).join("; ")||undefined;
    return [admins,...["project_manager","team_manager","member"].map(role=>cells[role]&&answerText(cells[role]))];
};

// The rows of one operation: its base state first, then each set of differences from it with the states that show them.
function operationRows(states) {
    const distance=when=>Object.entries(START_STATE).filter(([k,v])=>!(k in when)||when[k]!==v).length+Object.keys(when).filter(k=>!(k in START_STATE)).length;
    const ordered=[...states].sort((a,b)=>distance(a.when)-distance(b.when));
    const base={},from={};
    for(const state of ordered)for(const role of ROLES) {
        const r=state.cells[role];
        if(r&&(base[role]===undefined||(base[role].answer==="unknown"&&r.answer!=="unknown"))){base[role]=r;from[role]=state;}
    }
    const first=ordered[0],baseTexts=columnTexts(base),differing=new Map();
    let same=0;
    for(const state of ordered.slice(1)) {
        const found=columnTexts(state.cells),decided=found.some(text=>text!==undefined&&text!=="unknown");
        const texts=found.map((text,i)=>text===undefined||text==="unknown"||text===baseTexts[i]?"=":text);
        if(texts.every(text=>text==="=")){if(decided)same++;continue;}
        const k=texts.join("\u0000");
        if(!differing.has(k))differing.set(k,{texts,states:[],cells:state.cells});
        differing.get(k).states.push(state.when);
    }
    // A state other than the start state is named by what differs from the start state.
    const stateName=when=>{
        if(when.roleProfile!==undefined)return settingsText(when);
        const changed=Object.entries(when).filter(([k,v])=>!(k in START_STATE)||START_STATE[k]!==v);
        return changed.length?settingsText(Object.fromEntries(changed)):"start settings";
    };
    // A role without an answer in the first state has its answer from a later one, which the row then names.
    const borrowed=ROLES.filter(role=>from[role]&&from[role]!==first&&answerText(base[role])!=="unknown").map(role=>`; ${role}: ${stateName(from[role].when)}`).join("");
    return [
        {state:stateName(first.when)+borrowed+(same?` (and ${same} more)`:""),texts:baseTexts.map(text=>text??"not measured"),source:rowSource(base)},
        ...[...differing.values()].map(d=>({state:[...new Set(d.states.map(stateName))].join("; "),texts:d.texts,source:rowSource(d.cells)})),
    ];
}

// The operations whose only answers to a project manager are refusals from the night in which the key may have lost the role, without a sweep
// that shows such a refusal of a key with the role.
export const DOUBTED=["updateInvoiceSettings"];
export function renderDocs(t) {
    const c=counts(t),sdkCall=operation=>t.rows.find(r=>r.operation===operation)?.action??operation;
    const lines=[
        "# What each role can do",
        "",
        "<!-- Generated by scripts/model/role-matrix.mjs from spec/model/roles.json. Do not edit by hand. -->",
        "",
        "Find the SDK call in [the table](#measured-answers) to see if a role can make it and what decides a refusal. Each answer was",
        "measured on the public API with one API key per role. The plan check ([plans](../spec/model/plans.json)) runs first: this",
        "table applies only once the plan allows the operation. In code, use `checkRole`.",
        "",
        "Custom roles (Enterprise) are not measured. `checkRole` and the write guard can judge a person with a custom role as a member",
        "and refuse a request that the custom role allows.",
        "",
        "Three recordings name a project manager whose key did not have the role. Their rows with that label do not count (`lacked` in",
        "[live-agreement.json](../spec/evidence/live-agreement.json)). Inferred: the key of the project manager may have lost the role in the",
        "evening of 2026-12-20, because one read of the plan turns from 200 to 403 between rows 17 and 19 of",
        "[`omissions-scheduling-project_manager.json`](../spec/evidence/recordings/omissions-scheduling-project_manager.json). For",
        `${DOUBTED.map(id=>"`"+(t.rows.find(r=>r.operation===id).action??id)+"`").join(", ")}, no recorded refusal of a project manager comes from a key that is known to have had the role.`,
        "",
        `Coverage: ${c.cited} of ${c.cells} operation x role cells have a recorded row (${c.measured} measured for that role, ${c.ownerStated} owner-stated;`+
        ` ${c.citedDecided} where a request reached the role gate, ${c.citedGateNotReached} where none did); ${c.unknown} are unknown.`+
        ` ${c.operationsWithAnyCitation} of ${c.operations} operations have a measured row.`,
        "",
        "| Answer | Meaning |",
        "|---|---|",
        "| `allow` | A request passed the role gate. |",
        "| `deny` | Every request that reached the gate was refused, and a recording shows that the role is the cause: the owner or an administrator got the same request accepted on that day. |",
        "| `deny (setting=value)` | The same, but the setting is the cause: the refusal names it, or the request was accepted with another value of it. |",
        "| `varies` | The answer depends on the request or the record. A reason can follow (next table). |",
        "| `unknown` | No request in the recordings of this table reached the gate. The SDK warns and does not block, and the twin answers `unknown`. A 400 or 404 comes before the role gate, and a 403 for a lock, an approval, the timer-only mode, the plan or an invisible project does not settle the role. |",
        "",
        "| Reason after `varies:` | Why a refusal does not settle the role |",
        "|---|---|",
        "| `amounts` | A report with amounts is refused; the same report with `amountShown: \"HIDE_AMOUNT\"` can pass. |",
        "| `locked` | The record is before the lock date. |",
        "| `grant` | A grant in Roles & permissions that no request shows. |",
        "| `request` | The request changed the billable flag, or was for a person outside the team. |",
        "| `target` | Another record can be accepted: the caller's own, one of a project that the role manages, or one of a person in the manager's team. |",
        "| `switch` | A permission switch that no setting shows. |",
        "| `unproven` | No recording shows the cause, or whose record it was. |",
        "",
        "A refusal is HTTP 401 or 403; `[code N]` gives a body code other than 501 or the status. A note such as",
        "`hourlyRate hidden` is about the accepted reply: a rate is `visible` with a value and",
        "`hidden` with null. The owner too gets null for a cost rate that nobody has set, so `hidden` alone does not show that a role may not see",
        "it. Owner and admin behave the same (owner-stated), except that an admin cannot remove the admin role of another admin, and cannot",
        "deactivate another admin or the owner ([requests](./workspace-evidence.md#admin-compared-with-the-owner)). So an admin's `users.removeRole`",
        "depends on the person. The owner can change a status: the table shows `unknown` because it does not use those recordings.",
        "Where only one of the two was measured, its answer stands for the other, marked `(owner-stated)`. Nothing is filled for `"+OWNER_ADMIN_EXCEPTIONS.map(sdkCall).join("` or `")+"`. "+
        (t.ownerStated.conflicts.length?`${t.ownerStated.conflicts.length} measured cells contradict the rule: `+
            t.ownerStated.conflicts.map(x=>`\`${sdkCall(x.operation)}\` (owner ${x.owner}, admin ${x.admin})`).join(", ")+".":"No measured cell in the same settings state shows them answering differently."),
        "",
        "## Setting states",
        "",
        "The start settings are "+Object.entries(START_STATE).map(([k,v])=>"`"+k+"="+v+"`").join(", ")+" (`lockTimeEntries=set` means a lock date).",
        "A state in the table names what differs from them. A few recordings kept only a part of the settings; the table takes the start values for the rest.",
        "`roleProfile` states come from a second workspace, whose role-permission",
        "switches were set in the web app:",
        "",
        ...Object.entries(t.roleProfiles).map(([k,v])=>`- \`roleProfile=${k}\`: ${v}`),
        "",
        "Two recordings switched a permission and kept no value: with `state=whoCanCreateTags`, members and project managers could not create",
        "tags, and with `state=whoCanCreateTasks-member-unticked` they could not create tasks.",
        "",
        "`"+PLANNERS+"` says who lists, creates, changes, deletes, repeats, copies and publishes assignments below administrator: `ADMINS`,",
        "`ADMINS_AND_PROJECT_MANAGERS` or `ANYONE`. A state without it is one with `ADMINS`. When the setting is not known, the SDK sends these",
        "requests, also where this table has `deny`. With `ANYONE` a member and a team manager plan and list their own work and copy nothing. The SDK refuses a",
        "member's new assignment for another person. It sends a team manager's, because no recording shows a person of the manager's own team. A team",
        "manager's publication gets 200 and leaves the manager's own drafts unpublished.",
        "",
        "## Measured answers",
        "",
        "The first row of an operation is its state nearest to the start settings; `(and N more)` counts the measured states with the",
        "same answers. After a semicolon it names a role whose answer comes from another state. A further row lists the states that",
        "differ; `=` means no difference or no decision. `Source` is one recording row, mostly the deciding refusal of the lowest",
        "role: the file under `spec/evidence/` without `.json`, then the row (`elevation/` is `cassettes/elevation/`). [roles.json](../spec/model/roles.json) cites every answer (`rows[].answers[].source`)",
        "and every proof (`rows[].proof`).",
        "",
        "| SDK call | State | "+COLUMNS.join(" | ")+" | Source |",
        "|---|---|"+COLUMNS.map(()=>"---").join("|")+"|---|",
    ];
    const byOp=new Map();
    for(const r of t.rows) {
        if(!byOp.has(r.operation))byOp.set(r.operation,{name:r.action??r.operation,states:new Map()});
        const states=byOp.get(r.operation).states,k=JSON.stringify(r.when);
        if(!states.has(k))states.set(k,{when:r.when,cells:{}});
        states.get(k).cells[r.role]=r;
    }
    const unknownOps=[];
    for(const {name,states} of [...byOp.values()].sort((a,b)=>a.name.localeCompare(b.name))) {
        const measured=[...states.values()].filter(state=>Object.values(state.cells).some(r=>r.answer!=="unknown")&&!partial(state.when));
        if(!measured.length){unknownOps.push(name);continue;}
        // A role that was never measured has a row with the empty state. It answers for the role in the base row only.
        const unmeasured=[...states.values()].filter(state=>Object.values(state.cells).every(r=>r.answer==="unknown"));
        for(const state of unmeasured)for(const [role,r] of Object.entries(state.cells))measured[0].cells[role]??=r;
        operationRows(measured).forEach((row,i)=>lines.push(`| ${i?"":"`"+name+"`"} | ${row.state} | ${row.texts.join(" | ")} | ${row.source} |`));
    }
    lines.push("","## Operations with no measured role answer","",
        `These ${unknownOps.length} operations are \`unknown\` for every role:`,"",unknownOps.map(o=>`\`${o}\``).join(", "),"");
    return lines.join("\n");
}

// The data for the twin and the SDK, in the form of `RoleData` in wrapper/internal/role-lookup.ts: each text stands once in a list, and a row
// holds places in these lists. `acceptedOf` gives the accepted request of a row with a denial.
const DECISIONS=["allow","deny","varies","own","others"];
// The state of a refusal to plan that an older recording shows: it has the setting at ADMINS, and does not name it.
const planned=({operation,role,when},decision)=>PLANNING.includes(operation)&&!ADMINS.includes(role)&&decision==="deny"&&!(PLANNERS in when)?{[PLANNERS]:"ADMINS"}:{};
// With ANYONE a member plans only the own work: each accepted request is about the caller, and each one for another person is refused.
const plansOwn=({operation,role,when,decision,answers})=>PLANNING.includes(operation)&&role==="member"&&when[PLANNERS]==="ANYONE"&&decision==="varies"&&
    answers.every(a=>a.gate!=="passed"||a.record==="own")&&answers.some(a=>a.gate==="denied"&&a.record==="other");
// The role is refused its own request, and one for another person is sent (MEMBERS). No row has a team manager who adds himself to a group.
const refusedOwn=({operation,role,decision})=>role==="team_manager"&&operation==="deleteUser"&&decision==="varies";
const sdkDecision=r=>plansOwn(r)?"own":refusedOwn(r)?"others":r.decision;
// The state in which the SDK refuses: also the setting that explains the refusal, when the recorded state does not name it.
const guarded=r=>({...r.when,...r.proof?.settings,...planned(r,r.decision)});
// A second role takes no right away. The lookup lets the most specific state decide for all roles of a person, and the state of the
// role-test workspace names one value only. So a role that was accepted there and has no answer of the developer workspace is accepted in each
// state of that workspace in which another role was refused for its role. A refusal by a setting stands for both.
function besideRefusals(rows) {
    const byOperation=Map.groupBy(rows.filter(r=>r.answers),r=>r.operation),added=[];
    for(const own of byOperation.values())for(const [role,cells] of Map.groupBy(own,r=>r.role)) {
        if(cells.length!==1||cells[0].decision!=="allow"||cells[0].when.roleProfile!=="a")continue;
        const states=own.filter(r=>r.role!==role&&r.decision==="deny"&&r.proof?.by==="role"&&r.when.roleProfile===undefined).map(r=>r.when);
        for(const when of new Map(states.map(state=>[JSON.stringify(state),state])).values())added.push({...cells[0],when});
    }
    return added;
}
// A recorded state names every role setting of its workspace. The refusal of a setting holds also where the other settings differ. So such a
// refusal answers a second time, for the values that explain it alone. The switch of a creation decides for everybody below administrator, and
// for a project manager the policy too. The lookup lets it outweigh each answer whose state does not name these settings.
function bySetting(rows) {
    const added=new Map();
    for(const r of rows) {
        const own=SWITCHES[r.operation],creation=r.operation in CREATION_POLICY&&!ADMINS.includes(r.role),policy=CREATION_POLICY[r.operation];
        if(!r.answers||r.when.roleProfile!==undefined||r.when.state!==undefined||!["deny","varies"].includes(r.decision))continue;
        const when=creation&&r.when[own]===true?{[own]:true,...(r.role==="project_manager"&&policy in r.when&&{[policy]:r.when[policy]})}:
            !creation&&r.proof?.by==="setting"?r.proof.settings:undefined,k=JSON.stringify([r.operation,r.role,r.decision,when]);
        if(when&&!added.has(k))added.set(k,{...r,when,proof:undefined,alone:true});
    }
    return [...added.values()];
}
// The role-test workspace has no recorded settings. Where its member created something, the switch of that creation was off.
function switchedOff(rows) {
    const off=new Set(rows.filter(r=>r.role==="member"&&r.when.roleProfile!==undefined&&r.operation in CREATION_POLICY&&passedOf(r).length).map(r=>r.operation+r.when.roleProfile));
    return rows.map(r=>off.has(r.operation+r.when.roleProfile)&&!ADMINS.includes(r.role)?{...r,when:{...r.when,[SWITCHES[r.operation]]:false}}:r);
}
// The recorder's mask is no text of Clockify.
const MASK="redacted",masked=a=>a.message===MASK;
export function compact(t,{decisionOf=sdkDecision,whenOf=guarded,acceptedOf=()=>undefined}={}) {
    const tables={operations:[],actions:[],states:[],denials:[],files:[],fields:[]},index=new Map();
    const at=(name,value)=>{const k=name+JSON.stringify(value);if(!index.has(k)){index.set(k,tables[name].length);tables[name].push(value);}return index.get(k);};
    const rows=[],bySetting=[],asked=r=>r.operation+" "+r.role,about={},refusedPerson=decision=>({own:"other",others:"own"})[decision];
    const all=[...t.rows,...besideRefusals(t.rows)];
    for(const r of t.rows)for(const a of r.answers??[])if(a.gate==="denied"&&a.record)about[asked(r)+" "+a.record]??=a;
    for(const r of all) {
        const decision=r.answers&&decisionOf(r);
        if(!DECISIONS.includes(decision))continue;
        const op=at("operations",r.operation);
        if(tables.actions.length<=op)tables.actions[op]=r.action;
        // The refusal of a lock comes first: the SDK's write guard looks for it. Then the refusal of the person whom the guard refuses,
        // also one that was recorded with other settings.
        const refusals=r.answers.filter(a=>a.gate==="denied"),passed=r.answers.find(a=>a.gate==="passed"),person=refusedPerson(decision);
        const denied=refusals.find(a=>a.refused==="locked")??(person&&(refusals.find(a=>a.record===person)??about[asked(r)+" "+person]))??
            refusals.find(a=>!masked(a)&&a.message!==undefined&&a.status===refusals[0].status&&a.code===refusals[0].code)??refusals[0];
        const cite=(denied??passed).source.split("#/rows/");
        const fields=r.answers.find(a=>a.fields)?.fields,accepted=denied&&acceptedOf(r)?.source.split("#/rows/");
        (r.alone?bySetting:rows).push([op,ROLES.indexOf(r.role),at("states",whenOf(r)),DECISIONS.indexOf(decision),
            denied?at("denials",[denied.status,denied.code??null,masked(denied)?null:denied.message??null]):-1,at("files",cite[0]),Number(cite[1]),fields?at("fields",fields):-1,
            ...(accepted?[at("files",accepted[0]),Number(accepted[1])]:[])]);
    }
    return {roles:ROLES,decisions:DECISIONS,limitedBy:PLANNERS,...tables,rows,...(bySetting.length&&{bySetting})};
}

// The twin answers a request in a recorded state, after its rule model, which knows whose record the request is about and has its rules
// from the sweeps. So the twin keeps each recorded refusal. The SDK's guard must not take every one of them for a rule.
const unswept=({answers})=>answers.filter(a=>!a.source.startsWith(SWEEPS));
const decideRecorded=r=>decide(unswept(r).map(a=>["target","switch","unproven"].includes(a.refused)?{...a,refused:undefined}:a));
// A key without the role was accepted, so the refusals of the role have another cause.
const recorded=r=>r.without&&decideRecorded(r)==="deny"?"varies":decideRecorded(r);
// For each operation, the roles whose refusal no recording has for the caller's own record (`own`), or for a project that a project manager
// manages (`managed`). The twin refuses such a request too, and marks the answer as inferred. A sweep is a recording too (`swept`). Where a
// permission switch explains the refusal, it does not depend on whose record it is.
function presumed({rows}) {
    const roles={own:{},managed:{}},seen={own:new Set(),managed:new Set()},name=r=>r.operation+"/"+r.role;
    for(const r of rows) {
        if(r.answers?.some(a=>a.gate==="denied"&&a.record==="own"))seen.own.add(name(r));
        for(const target of Object.keys(r.swept??{}))seen[target].add(name(r));
    }
    for(const r of rows)if(r.decision==="varies"&&recorded(r)==="deny"&&!ADMINS.includes(r.role)&&!r.answers.some(a=>a.refused==="switch"))for(const target of r.role==="project_manager"?["own","managed"]:["own"]) {
        if(!seen[target].has(name(r))&&!roles[target][r.operation]?.includes(r.role))(roles[target][r.operation]??=[]).push(r.role);
    }
    return roles;
}

const generatedFrom=source=>`// Generated by scripts/model/role-matrix.mjs from ${source}. Do not edit by hand.\n`;

export function renderTwin(t) {
    const data=compact(t,{decisionOf:recorded,whenOf:r=>({...r.when,...planned(r,recorded(r))}),acceptedOf:r=>unswept(r).find(a=>a.gate==="passed")});
    return generatedFrom(OUT.table)+Object.entries({ROLE_DATA:data,PRESUMED:presumed(t),TEAM_UNRECORDED:MEMBERS}).map(([name,value])=>`export const ${name} = ${JSON.stringify(value)};\n`).join("");
}

// The twin also runs from source, on a Node.js that cannot import TypeScript.
const renderTwinLookup=()=>generatedFrom(LOOKUP)+transformSync(readFileSync(join(root,LOOKUP),"utf8"),{loader:"ts",format:"esm",target:"node22",charset:"utf8"}).code;

export function renderSdk(t) {
    return generatedFrom(OUT.table)+`import type { RoleData } from "./role-lookup.js";

export const ROLE_DATA: RoleData = ${JSON.stringify(compact({...t,rows:[...switchedOff(t.rows),...bySetting(t.rows)]}))};\n`;
}

export function outputs(t=table()) {
    return {[OUT.table]:JSON.stringify(t,null,1)+"\n",[OUT.docs]:renderDocs(t),[OUT.twin]:renderTwin(t),[OUT.twinLookup]:renderTwinLookup(),[OUT.sdk]:renderSdk(t)};
}

export function checkRoleMatrix() {
    const t=read(OUT.table),findings=citationFindings(t);
    const fresh=outputs(table());
    for(const [file,text] of Object.entries(fresh)) {
        let have="";
        try{have=readFileSync(join(root,file),"utf8");}catch{/* missing */}
        if(have!==text)findings.push(`${file} is stale: run node scripts/model/role-matrix.mjs --write`);
    }
    return {findings,counts:counts(t)};
}

if(import.meta.url===`file://${process.argv[1]}`) {
    if(process.argv.includes("--write")) {
        const t=table();
        const bad=citationFindings(t,{resolve:false});
        if(bad.length){console.error(bad.join("\n"));process.exit(1);}
        for(const [file,text] of Object.entries(outputs(t)))writeFileSync(join(root,file),text);
        console.log(JSON.stringify(counts(t)));
    } else {
        const {findings,counts:c}=checkRoleMatrix();
        if(findings.length){console.error(findings.join("\n"));process.exit(1);}
        console.log("role matrix:",JSON.stringify(c));
    }
}
