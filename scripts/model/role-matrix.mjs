// Builds the one role x setting table (spec/model/roles.json) from measured rows only,
// and writes everything generated from it: docs/roles-and-permissions.md, the twin's
// role answers and the SDK's role pre-check data. `--check` fails on a cell with
// neither a source nor `unknown`, and on a stale generated file.
import {readFileSync,writeFileSync,readdirSync} from "node:fs";
import {join,dirname} from "node:path";
import {fileURLToPath} from "node:url";

const root=join(dirname(fileURLToPath(import.meta.url)),"../..");
export const ROLES=["owner","admin","project_manager","team_manager","member"];
const RATE_FIELDS=["hourlyRate","costRate"];
const OUT={
    table:"spec/model/roles.json",
    docs:"docs/roles-and-permissions.md",
    twin:"testkit/emulator-roles.generated.mjs",
    sdk:"wrapper/internal/role-matrix.generated.ts",
};
const read=file=>JSON.parse(readFileSync(join(root,file),"utf8"));

// Recorded files whose rows carry a role (row.role or context.role).
const ROLE_ACCESS="spec/evidence/role-access-matrix.json";
const ROW_DIR="spec/evidence/role-rows";
const RECORDINGS="spec/evidence/recordings";

const OFFICIAL="spec/official/clockify.official.2026-12-18.openapi.json";
const shape=(method,path)=>method.toUpperCase()+" "+path.replace(/^\/v1(?=\/)/,"").replace(/\{[^}]+\}/g,"{}");

// The official 175 operations, each with the SDK action the parity catalog names for it.
export function catalog() {
    const actions=new Map(read("spec/surface/operation-parity.json").operations.map(o=>[shape(o.method,o.path),o.sdk.replace(/^client\./,"")]));
    const ops=[];
    for(const [path,item] of Object.entries(read(OFFICIAL).paths))for(const [method,op] of Object.entries(item)) {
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

function* measuredRows() {
    const ra=read(ROLE_ACCESS);
    for(const [i,r] of ra.rows.entries())
        yield {method:r.method,path:r.route,role:r.role,status:r.status,response:r.code==null?{}:{code:r.code},
            when:{roleProfile:r.profile},plan:r.plan??ra.plan,case:r.case,source:`${ROLE_ACCESS}#/rows/${i}`};
    const developer=snapshotState(read(DEVELOPER_SNAPSHOT).snapshot.settings);
    for(const name of readdirSync(join(root,ROW_DIR)).filter(f=>f.endsWith(".json")).sort()) {
        const file=`${ROW_DIR}/${name}`,doc=read(file);
        const base=snapshotState(doc.snapshot?.settings??doc.settings?.before??doc.workspaceSettings??doc.context?.workspaceSettings??doc.settings)??developer;
        for(const [i,r] of (doc.rows??[]).entries()) {
            const role=r.role??doc.context?.role;
            if(!ROLES.includes(role)||typeof r.status!=="number")continue;
            yield {method:r.method,path:r.path,operationId:r.operationId,role,status:r.status,response:r.response,body:r.request?.body,
                when:{...base,...stateOf(r.label??doc.label)},plan:r.plan??doc.context?.plan,case:r.case,source:`${file}#/rows/${i}`};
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
                when:state,plan:doc.context?.plan,case:r.case,source:`${file}#/rows/${i}`};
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
// ADMINS -20261213063218389 rows 15, 27, 28 and 37). Where the policy lets project managers create, one got 201 for a client, a tag and
// a project (-20261213062936918 rows 34, 37 and 49) and 403 in the developer workspace (role-rows/settings-one.json rows 147 and 149).
// Such a refusal settles the workspace, not the role.
const CREATION_POLICY={createClient:"whoCanCreateProjectsAndClients",createNewProject:"whoCanCreateProjectsAndClients",createNewTag:"whoCanCreateTags",addTaskOnProject:"whoCanCreateTasks"};
const byGrant=({operationId},{role,when})=>operationId in CREATION_POLICY&&(role==="team_manager"||
    role==="project_manager"&&operationId!=="addTaskOnProject"&&when[CREATION_POLICY[operationId]]==="ADMINS_AND_PROJECT_MANAGERS");

// Where only administrators change the billable flag, recordings/live-settings-billable.json has one request of each role for these two.
// A member's expense was refused because the request changed the flag (row 45), and a team manager's entry because its person is not in
// the team (row 61). In the default settings the same refusals stand beside accepted requests, so they settle the request, not the role.
const FLAG_REQUESTS=["updateExpense","createForOthers"];
const byRequest=({operationId},{when})=>when.onlyAdminsCanChangeBillableStatus===true&&FLAG_REQUESTS.includes(operationId);

const key=(op,role,when)=>op+"\u0000"+role+"\u0000"+JSON.stringify(Object.entries(when).sort());

export function build() {
    const ops=catalog(),match=matcher(ops),byId=new Map(ops.map(o=>[o.operationId,o]));
    const cells=new Map(),unmatched=[];
    for(const row of measuredRows()) {
        const op=byId.get(row.operationId)??match(row.method,row.path);
        if(!op){unmatched.push(row.source);continue;}
        const k=key(op.operationId,row.role,row.when);
        let cell=cells.get(k);
        if(!cell)cells.set(k,cell={operation:op.operationId,action:op.action,role:row.role,when:row.when,answers:[]});
        const answer={...answerOf(row.status,row.response),gate:gateOf(row.status,row.response,row.when)};
        if(answer.gate==="denied"&&refusesAmounts(op,row))answer.refused="amounts";
        // A lock date refuses the records before it and no later ones (recordings/live-settings-lock.json). Such a refusal
        // settles the record, not the role. The SDK's write guard compares the date.
        if(answer.gate==="denied"&&LOCK_CODES.includes(answer.code))answer.refused="locked";
        else if(answer.gate==="denied"&&byGrant(op,row))answer.refused="grant";
        else if(answer.gate==="denied"&&byRequest(op,row))answer.refused="request";
        if(row.plan)answer.plan=row.plan;
        if(row.case)answer.case=row.case;
        answer.source=row.source;
        cell.answers.push(answer);
    }
    const {conflicts,filled}=ownerStated(cells);
    const rows=[];
    for(const op of ops)for(const role of ROLES) {
        const measured=[...cells.values()].filter(c=>c.operation===op.operationId&&c.role===role)
            .sort((a,b)=>JSON.stringify(a.when).localeCompare(JSON.stringify(b.when)));
        if(!measured.length)
            rows.push({operation:op.operationId,action:op.action,role,when:{},answer:"unknown"});
        for(const c of measured)rows.push({operation:c.operation,action:c.action,role,when:c.when,
            decision:decide(c.answers),answers:c.answers});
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
// (`refused`: the amounts of a report, a locked record, a missing grant, or the flag or the person of the request).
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
        catalog:OFFICIAL,
        actions:"spec/surface/operation-parity.json",
        generatedBy:"scripts/model/role-matrix.mjs",
        scope:"Role x workspace-setting answers of the public API, built only from measured rows. Every row cites the recording row behind each answer, or is `unknown`. The plan check (spec/model/plans.json) runs first; this table answers only after the plan allows the operation.",
        roles:ROLES,
        roleProfiles:profiles,
        roleSettings:ROLE_SETTINGS,
        decisions:{allow:"some measured request passed the role gate",deny:"every measured request that reached the gate was refused",varies:"answers depend on the request (a report with or without amounts) or the entity (own vs others', managed vs not); see the answers",unknown:"no measured request reached the gate: the SDK warns and the twin answers unknown"},
        ownerStated:{rule:"Owner and admin behave the same, except that an admin cannot deactivate other admins or the owner (owner-stated). Where only one of the two was measured for an operation, its answers stand for the other with evidence owner-stated.",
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

const cellText=r=>{
    if(r.answer==="unknown")return "unknown";
    const seen=new Map();
    for(const a of r.answers) {
        const label=[a.evidence==="owner-stated"?`owner-stated from ${a.measuredAs}:`:"",a.status,a.code!==undefined?`code ${a.code}`:"",a.fields?Object.entries(a.fields).map(([f,v])=>`${f} ${v}`).join(", "):""].filter(Boolean).join(" ");
        if(!seen.has(label))seen.set(label,a.source);
    }
    return [...seen].map(([label,src])=>`${label} \`${src.replace(/^spec\/evidence\//,"").replace(/\.json#/,"#")}\``).join("; ");
};
const whenText=w=>Object.keys(w).length?Object.entries(w).map(([k,v])=>`${k}=${v}`).join(", "):"any";

export function renderDocs(t) {
    const c=counts(t);
    const lines=[
        "# What each role can do",
        "",
        "<!-- Generated by scripts/model/role-matrix.mjs from spec/model/roles.json. Do not edit by hand. -->",
        "",
        "Each answer below was measured on the public API with one API key per role and cites the recording row it came from",
        "(in backticks: the file under `spec/evidence/` and its row). A cell with no measured request is `unknown`: the SDK warns instead of blocking,",
        "and the twin answers `unknown`. The plan check ([plans](../spec/model/plans.json)) runs first; this table answers only",
        "once the plan allows the operation.",
        "",
        `Coverage: ${c.cited} of ${c.cells} operation x role cells cite at least one recorded row (${c.measured} measured for that role, ${c.ownerStated} owner-stated from the other of owner and admin;`+
        ` ${c.citedDecided} where a request reached the role gate,`+
        ` ${c.citedGateNotReached} where every request stopped before it); ${c.unknown} are unknown. ${c.operationsWithAnyCitation} of ${c.operations} operations have a measured row.`,
        "",
        "Decisions: `allow` some request passed the role gate; `deny` every request that reached the gate was refused;",
        "`varies` the answer depends on the request (a report with or without amounts) or the entity (own or another user's, managed or not, before or after a lock date), or on a grant in Roles & permissions that no request shows; `unknown` no request reached the gate",
        "(a 400 validation or 404 answer comes before the role gate, and a 403 for a lock, an approval, the timer-only mode,",
        "the plan or a project that the caller cannot see has another cause than the role; these do not settle it).",
        "",
        "Owner and admin behave the same, except that an admin cannot deactivate other admins or the owner (owner-stated).",
        "Where only one of the two was measured for an operation, its answers stand for the other, marked `owner-stated from <role>`",
        "and citing the measured row; `"+OWNER_ADMIN_EXCEPTIONS.join("`, `")+"` are not filled. "+
        (t.ownerStated.conflicts.length?`${t.ownerStated.conflicts.length} measured cells where owner and admin differ contradict the rule: `+
            t.ownerStated.conflicts.map(x=>`\`${x.operation}\` (${x.owner} vs ${x.admin})`).join(", ")+".":"No measured cell in the same settings state shows owner and admin answering differently."),
        "",
        "## Setting states",
        "",
        "Each row's state lists the recorded workspace's values of the settings that change a role's answer",
        "("+ROLE_SETTINGS.map(k=>"`"+k+"`").join(", ")+"; `lockTimeEntries=set` means a lock date is set),",
        "overlaid with the setting the measurement varied. `roleProfile` states come from the role-test workspace, whose",
        "role-permission switches were set in the web app (`a` is its starting state):",
        "",
        ...Object.entries(t.roleProfiles).map(([k,v])=>`- \`roleProfile=${k}\`: ${v}`),
        "",
        "## Measured answers",
        "",
        "| Operation | Setting state | "+ROLES.join(" | ")+" |",
        "|---|---|"+ROLES.map(()=>"---").join("|")+"|",
    ];
    const byOp=new Map();
    for(const r of t.rows) {
        const k=r.operation+"\u0000"+JSON.stringify(r.when);
        if(!byOp.has(k))byOp.set(k,{operation:r.operation,when:r.when,cells:{}});
        byOp.get(k).cells[r.role]=r;
    }
    const unknownOps=[];
    for(const g of byOp.values()) {
        if(ROLES.every(role=>g.cells[role]?.answer==="unknown")){unknownOps.push(g.operation);continue;}
        lines.push(`| \`${g.operation}\` | ${whenText(g.when)} | `+ROLES.map(role=>{
            const r=g.cells[role];
            if(!r)return "not measured";
            return r.answer==="unknown"?"unknown":`${r.decision}: ${cellText(r)}`;
        }).join(" | ")+" |");
    }
    lines.push("","## Operations with no measured role answer","",
        `These ${unknownOps.length} operations are \`unknown\` for every role:`,"",unknownOps.map(o=>`\`${o}\``).join(", "),"");
    return lines.join("\n");
}

// Compact data for the twin and the SDK: strings live once in tables, rows are small integers.
// A row is [operation, role, state, decision, denial (-1 none), source file, source row, fields (-1 none)]. The source is the
// request that Clockify refused with this denial, or an accepted request where there is none.
const DECISIONS=["allow","deny","varies"];
export function compact(t) {
    const tables={operations:[],actions:[],states:[],denials:[],files:[],fields:[]},index=new Map();
    const at=(name,value)=>{const k=name+JSON.stringify(value);if(!index.has(k)){index.set(k,tables[name].length);tables[name].push(value);}return index.get(k);};
    const rows=[];
    for(const r of t.rows) {
        if(!r.answers||!DECISIONS.includes(r.decision))continue;
        const op=at("operations",r.operation);
        if(tables.actions.length<=op)tables.actions[op]=r.action;
        // The refusal of a lock comes first: the SDK's write guard looks for it.
        const denied=r.answers.find(a=>a.refused==="locked")??r.answers.find(a=>a.gate==="denied"),passed=r.answers.find(a=>a.gate==="passed");
        const cite=(denied??passed).source.split("#/rows/");
        const fields=r.answers.find(a=>a.fields)?.fields;
        rows.push([op,ROLES.indexOf(r.role),at("states",r.when),DECISIONS.indexOf(r.decision),
            denied?at("denials",[denied.status,denied.code??null,denied.message??null]):-1,at("files",cite[0]),Number(cite[1]),fields?at("fields",fields):-1]);
    }
    return {...tables,rows};
}

const LOOKUP=ts=>`
const applies = (when${ts?": Readonly<Record<string, unknown>>":""}, settings${ts?": Readonly<Record<string, unknown>>":""}) => Object.entries(when).every(([k, v]) => {
    const have = k === "roleProfile" ? (settings.roleProfile ?? "a") : k.split(".").reduce${ts?"<unknown>":""}((value, key) => (value${ts?" as Readonly<Record<string, unknown>> | undefined":""})?.[key], settings);
    if (v === "set") return typeof have === "string" && have.length > 0;
    if (v === null) return have === null || have === undefined;
    return have === v;
});
const DECISIONS = ["allow", "deny", "varies"]${ts?" as const":""};

/** The official operationId the parity catalog names for an SDK action, or the input unchanged. */
export function roleOperationId(operation${ts?": string":""})${ts?": string":""} {
    const i = ROLE_DATA.actions.indexOf(operation);
    return i < 0 ? operation : ROLE_DATA.operations[i]${ts?"!":""};
}

/**
 * The measured role answer for an operation under the caller's settings. Rows whose recorded
 * state agrees with the given settings are candidates and the most specific state wins. Returns
 * {decision: "allow" | "deny" | "varies", denial?, fields?, source} (everyState when no state matched but
 * every recorded state agrees) or {decision: "unknown"} when
 * no measured request reached the role gate. Run the plan check first.
 */
export function measuredRoleAnswer(operationId${ts?": string":""}, role${ts?": string":""}, settings${ts?": Readonly<Record<string, unknown>>":""} = {})${ts?": MeasuredRoleAnswer":""} {
    const op = ROLE_DATA.operations.indexOf(operationId);
    const roles = ${ts?"role":"String(role)"}.split("+").map((name) => ROLE_MATRIX_ROLES.indexOf(name${ts?" as never":""}));
    let size = -1;
    let hits${ts?": (typeof ROLE_DATA.rows)[number][]":""} = [];
    for (const row of ROLE_DATA.rows) {
        if (row[0] !== op || !roles.includes(row[1])) continue;
        const when = ROLE_DATA.states[row[2]]${ts?"!":""};
        if (!applies(when, settings)) continue;
        const n = Object.keys(when).length;
        if (n > size) { size = n; hits = [row]; } else if (n === size) hits.push(row);
    }
    // No measured state matches: answer only when every measured state of this role agrees.
    let everyState = false;
    if (!hits.length) {
        hits = ROLE_DATA.rows.filter((row) => row[0] === op && roles.includes(row[1]));
        if (!hits.length || new Set(hits.map((row) => row[3])).size !== 1) return { decision: "unknown", operationId, role };
        everyState = true;
    }
    const decisions = new Set(hits.map((row) => DECISIONS[row[3]]${ts?"!":""}));
    const decision = decisions.size === 1 ? [...decisions][0]${ts?"!":""} : "varies";
    const row = hits.find((r) => DECISIONS[r[3]] === (decision === "varies" ? "deny" : decision)) ?? hits[0]${ts?"!":""};
    const denied = hits.find((r) => r[4] >= 0);
    const fieldsRow = hits.find((r) => r[7] >= 0);
    const source = \`\${ROLE_DATA.files[row[5]]${ts?"!":""}}#/rows/\${row[6]}\`;
    const denial = decision !== "allow" && denied ? (() => {
        const [status, code, message] = ROLE_DATA.denials[denied[4]]${ts?"!":""};
        return { status, ...(code === null ? {} : { code }), ...(message === null ? {} : { message }), source: \`\${ROLE_DATA.files[denied[5]]${ts?"!":""}}#/rows/\${denied[6]}\` };
    })() : undefined;
    return { decision, operationId, role, source, ...(everyState ? { everyState } : {}), ...(denial ? { denial } : {}),
        ...(decision === "allow" && fieldsRow ? { fields: ROLE_DATA.fields[fieldsRow[7]]${ts?"!":""} } : {}) };
}
`;

export function renderTwin(t) {
    return `// Generated by scripts/model/role-matrix.mjs from spec/model/roles.json. Do not edit by hand.
export const ROLE_MATRIX_ROLES = ${JSON.stringify(ROLES)};
const ROLE_DATA = ${JSON.stringify(compact(t))};
${LOOKUP(false)}`;
}

export function renderSdk(t) {
    return `// Generated by scripts/model/role-matrix.mjs from spec/model/roles.json. Do not edit by hand.
export interface MeasuredRoleAnswer {
    readonly decision: "allow" | "deny" | "varies" | "unknown";
    readonly operationId: string;
    readonly role: string;
    readonly denial?: { readonly status: number; readonly code?: number; readonly message?: string; readonly source: string };
    readonly source?: string;
    readonly fields?: Readonly<Record<string, string>>;
    /** No recorded state matched the settings; every recorded state of this role gave this answer. */
    readonly everyState?: boolean;
}
export const ROLE_MATRIX_ROLES = ${JSON.stringify(ROLES)} as const;
const ROLE_DATA: {
    readonly operations: readonly string[]; readonly actions: readonly (string | null)[];
    readonly states: readonly Readonly<Record<string, unknown>>[];
    readonly denials: readonly (readonly [number, number | null, string | null])[];
    readonly files: readonly string[]; readonly fields: readonly Readonly<Record<string, string>>[];
    readonly rows: readonly (readonly [number, number, number, number, number, number, number, number])[];
} = ${JSON.stringify(compact(t))};
${LOOKUP(true)}`;
}

export function outputs(t=table()) {
    return {[OUT.table]:JSON.stringify(t,null,1)+"\n",[OUT.docs]:renderDocs(t),[OUT.twin]:renderTwin(t),[OUT.sdk]:renderSdk(t)};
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
