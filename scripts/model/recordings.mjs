import {tally} from "./counter.mjs";
import {resourceNames} from "./resources.mjs";
import {modelRoot,readDocument,readSet} from "./files.mjs";
import { pairs } from "../spec/decompose.mjs";
import { wireForm } from "../spec/wire-form.mjs";
import { operationKey } from "../official-openapi-report.mjs";
import { pairedFacts } from "../spec/facts.mjs";
import { families } from "./schema.mjs";
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import pinned from "../twin/baseline-inputs.json" with {type:"json"};
import catalog from "../../spec/surface/operation-parity.json" with {type:"json"};
import { verifyPools } from "./pools.mjs";
import { holdsMalformedId, matchesOwn, matchesPath, matchesSharedView } from "./recorded-path.mjs";
import { settingValues } from "../lib/capability-settings.mjs";

const root=new URL("../../",import.meta.url);
const read=path=>readFileSync(new URL(path,root));
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const path="spec/evidence/live-probe-ledger.json";
const elevationFolder="spec/evidence/cassettes/elevation/";
const routes=new Map(catalog.operations.map(op=>[op.method+" "+op.path,op]));
const route=row=>{
    const op=routes.get(row.method+" "+(row.route??row.path).split("?")[0]);
    if(!op || (row.operation && row.operation!==op.sdk.slice(7))) throw new Error("Invalid recorded route");
    return op.operationId;
};

// The measured time windows of the entry list (feature "windows").
const WINDOW_RECORDINGS=["spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json",
    "spec/evidence/drift/time-entry-list-bound-edges-2026-12-21.json"];

export function checkLedger(bytes) {
    if(digest(bytes)!==pinned[path]) throw new Error("Unexpected recording ledger digest: "+path+" is not the file that scripts/twin/baseline-inputs.json pins. "+
        "Review the change of the ledger, then run "+registrar);
}

export function registry(bytes=read(path)) {
    checkLedger(bytes);
    const {elevation,additional}=JSON.parse(bytes);
    verifyPools(elevation);
    return checkMembership([...elevation.runs,...additional],evidenceFiles());
}

// Every file that needs an entry in the ledger.
export function evidenceFiles() {
    const files=new Set();
    for(const folder of [elevationFolder,"spec/evidence/recordings/","spec/evidence/cassettes/",
        "spec/evidence/fixtures/","spec/evidence/samples/","wrapper/tests/fixtures/webhook-events/"]) {
        for(const item of readdirSync(new URL(folder,root),{withFileTypes:true})) {
            // Tool and OS dotfiles (.DS_Store, .claude) are not evidence.
            if(item.name.startsWith("."))continue;
            if(folder+item.name==="spec/evidence/cassettes/elevation" && item.isDirectory()) continue;
            if(!item.isFile()) throw new Error("Unexpected entry in recording folder: "+folder+item.name);
            files.add(folder+item.name);
        }
    }
    files.add("spec/evidence/role-access-matrix.json");
    files.add("spec/evidence/role-access-matrix-developer.json");
    for(const file of WINDOW_RECORDINGS)files.add(file);
    return files;
}

// The next step for each finding. A registered capture of the sandbox is frozen, and who registers a new one chooses its pool.
const registrar="npm run evidence:register";
const restore=(file,otherwise)=>"Restore it"+(file.startsWith(elevationFolder)?"":". "+otherwise+", run "+registrar);
const unregistered=files=>files.slice(0,5).join(", ")+(files.length>5?" and "+(files.length-5)+" more":"")+". Run "+
    (files.some(file=>file.startsWith(elevationFolder))?"node scripts/live/elevation-evidence.mjs --register <pool>, then ":"")+registrar;

export function checkMembership(records,paths) {
    const all=new Map(),files=new Set(paths);
    for (const record of records) {
        if(all.has(record.cassette)) throw new Error("Duplicate ledger source: "+record.cassette+" has two entries in "+path+". Delete one");
        if(!files.delete(record.cassette)) throw new Error("Missing ledger source: "+path+" names "+record.cassette+", and there is no such file. "+
            restore(record.cassette,"If it is gone on purpose"));
        all.set(record.cassette,Object.freeze({...record}));
    }
    if(files.size) throw new Error("Unregistered source outside ledger: "+unregistered([...files]));
    return all;
}

// The rows of a file that is no capture of the sandbox, as the model reads them. A file that the model cannot read throws.
export function supplement(feature,data) {
    // token: add-on token claims and request-rate runs, cited by documents and report evidence, not by rows.
    if(feature==="control" || feature==="token") return [];
    if(["units","outcomes","redelivery","clears","paging","nulls","repeats","lag","omissions","effects"].includes(feature)) return measuredUnits(data,feature);
    if(feature==="reports") return measuredReports(data);
    if(feature==="windows") return measuredWindows(data);
    if(feature==="matrix") return data.rows.map(({method,route:path,code,status,role,plan})=>({
        operationId:route({method,route:path}),role,plan,code,status,
        ...(data.environment==="developer"?{environment:"developer"}:{}),
    }));
    if(feature==="delivery") return [{payload:data.payload}];
    if(feature!=="scopes" || data.environment!=="developer") throw new Error("Invalid supplemental recording");
    // partial: one installation token whose manifest declared only the recording's listed scopes.
    return data.answers.flatMap(answer=>["withoutScopes","granted","partial"].filter(mode=>answer[mode]).map(mode=>{
        const {status,code,message,text}=answer[mode];
        if(!Number.isInteger(status)) throw new Error("Invalid supplemental outcome");
        return {operationId:route(answer),mode,status,environment:"developer",tokenType:"addon",
            ...(/^\d+$/.test(String(code ?? ""))?{code:Number(code)}:{}),message:message ?? text};
    }));
}

// A measured recording keeps whole requests and projected responses from one
// API key in the developer workspace. Its rows carry that run's context.
const roles=["owner","admin","team_manager","project_manager","member"];
export function measuredUnits(data,feature) {
    const {role,plan,tokenType}=data.context??{};
    // Every feature is measured with each of the five role keys. A recording names one role in its
    // context, or (settings variation) one per row.
    if(data.environment!=="developer" || !Array.isArray(data.rows) || (role!==undefined && !roles.includes(role)) ||
        typeof plan!=="string" || tokenType!=="apiKey") throw new Error("Invalid measured recording");
    return data.rows.map(({case:name,method,path,status,request,response,entity,readAs,headers,role:caller=role,setting,snapshot,probe,read,readBack,dropped})=>{
        if(!Number.isInteger(status) || !request || typeof request.path!=="string" || !roles.includes(caller)) throw new Error("Invalid measured row");
        const operationId=route({method,route:path});
        const own=matchesOwn(path,request.path) || matchesSharedView(path,request.path);
        // The raw-effect workers kept the path template, not the concrete path.
        if(feature==="effects"?request.path!==path:!own && !matchesPath(path,request.path,operationId,entity?.malformedId===true || status>=400)) throw new Error("Invalid recorded request path");
        const state=feature!=="effects" && !own && holdsMalformedId(path,request.path,operationId)?{...entity,malformedId:true}:entity;
        // A changed setting must hold in the snapshot the row was recorded under.
        if(setting!==undefined) {
            const values=data.snapshots?.[snapshot] && settingValues(data.snapshots[snapshot]);
            if(!values || !Object.keys(setting).length || Object.entries(setting).some(([k,v])=>values[k]!==v))
                throw new Error("Measured setting disagrees with its snapshot");
        }
        return {case:name,operationId,method,path,status,request,response,role:caller,plan,tokenType,environment:"developer",
            ...(state?{entity:state}:{}),...(typeof readAs==="string"?{readAs}:{}),...(headers?{headers}:{}),...(setting?{setting}:{}),...(probe?{probe}:{}),
            // How many records of a list the recorder left out, because the run did not make them.
            ...(dropped?{dropped}:{}),
            // An omissions write names the read field that shows its effect.
            ...(typeof read==="string"?{read}:{}),
            // An effects row may carry the answer of a read made after the write.
            ...(feature==="effects" && readBack?{readBack}:{})};
    });
}

// A window recording keeps lists of one user's time entries: who called and in which time zone, the two
// bounds as sent, and which of the seeded entries came back. A seeded entry is named by its offset in
// hours from the instant of its case; here it becomes the instant it starts. A row carries no plan
// and no response body: the probe kept neither.
const BOUND=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/;
function timeZone(name) {
    try { return typeof name==="string" && Boolean(new Intl.DateTimeFormat("en",{timeZone:name})); }
    catch { return false; }
}
export function measuredWindows(data) {
    const {method,path,cases,entryOffsetsHours:offsets,entryMinutes}=data;
    if(data.environment!=="developer" || !Array.isArray(data.rows) || !Array.isArray(offsets) || !offsets.every(Number.isFinite) ||
        new Set(offsets).size!==offsets.length || !Number.isInteger(entryMinutes) || entryMinutes<1 ||
        !cases || !Object.values(cases).every(instant=>BOUND.test(instant))) throw new Error("Invalid measured recording");
    const operationId=route({method,route:path});
    return data.rows.map(({case:name,bound,caller,token,installedBy,callerTimeZone,listedUser,listedUserTimeZone,start,end,status,returnedOffsetsHours:returned})=>{
        // An add-on's installation token acts for the user who installed the add-on.
        const who=token==="apiKey" && installedBy===undefined && roles.includes(caller)?{role:caller,tokenType:"apiKey"}:
            token==="addonInstallation" && caller==="addon" && roles.includes(installedBy)?{tokenType:"addon",installedBy}:undefined;
        if(!who || !Object.hasOwn(cases,name) || ![undefined,"start","end"].includes(bound) || !roles.includes(listedUser) ||
            ![callerTimeZone,listedUserTimeZone].every(timeZone) || ![start,end].every(text=>BOUND.test(text)) || !Number.isInteger(status) ||
            !Array.isArray(returned) || new Set(returned).size!==returned.length || returned.some(hours=>!offsets.includes(hours))) throw new Error("Invalid measured row");
        const at=hours=>Date.parse(cases[name])+hours*3600000;
        return {case:name,operationId,method,path,status,request:{path,query:{start,end}},...who,environment:"developer",
            callerTimeZone,listedUser,listedUserTimeZone,...(bound?{bound}:{}),entryMs:entryMinutes*60000,
            entries:offsets.map(at),returned:returned.map(at)};
    });
}

// A report recording reads the same seeded entries with the owner key and
// each role key: every row names its role. The workspace settings the
// answers depend on were snapshotted before and after; they must agree.
function measuredReports(data) {
    const {plan,tokenType}=data.context??{};
    if(data.environment!=="developer" || !Array.isArray(data.rows) || typeof plan!=="string" || tokenType!=="apiKey" ||
        data.settings?.unchanged!==true || !data.settings.before) throw new Error("Invalid measured recording");
    return data.rows.map(({case:name,role,method,path,status,request,response,afterMs})=>{
        if(!Number.isInteger(status) || !request || typeof request.path!=="string" || !roles.includes(role)) throw new Error("Invalid measured row");
        const operationId=route({method,route:path});
        if(!matchesSharedView(path,request.path) && !matchesPath(path,request.path,operationId,false)) throw new Error("Invalid recorded request path");
        return {case:name,operationId,method,path,status,request,response,role,plan,tokenType,environment:"developer",
            workspace:data.settings.before,...(Number.isInteger(afterMs)?{afterMs}:{})};
    });
}

// The combined probe labels a seat for the whole run. During identification
// that seat can still hold only the team role. Join the self-entry to the
// owner's complete roster before any grant, within this recording only.
function identityRole(pool,rows,index) {
    const entry=rows[index],{userId,workspaceId}=entry.response??{};
    if(!["derive","timing","heldOut","other"].includes(pool) || entry.status!==201 ||
        entry.operationId!=="postWorkspacesWorkspaceIdTimeEntries" ||
        ![userId,workspaceId].every(id=>typeof id==="string" && /^[a-f0-9]{24}$/.test(id)) ||
        entry.request?.path!=="/workspaces/"+workspaceId+"/time-entries")return;
    for(let i=index-1;i>=0;i--) {
        const row=rows[i];
        if(row.case!=="sweep-roster") {
            if(!["sweep-timer-check","sweep-identity-setup","identity-entry","sweep-identity-readback",
                "sweep-identity-cleanup"].includes(row.case) || row.path.includes("/roles"))return;
            continue;
        }
        const query=row.request?.query;
        if(row.operationId!=="findWorkspaceUsers" || row.status!==200 || row.role!=="owner" ||
            row.request?.path!=="/workspaces/"+workspaceId+"/users" || query?.["include-roles"]!=="true" ||
            query["page-size"]!=="200" || Object.keys(query).length!==2 || row.lastPage!==true ||
            !Array.isArray(row.response) || row.response.length>=200)return;
        const matches=row.response.filter(user=>user?.id===userId);
        const held=matches[0]?.roles;
        if(matches.length!==1 || !Array.isArray(held))return;
        for(const role of ["team_manager",entry.role]) {
            const names=role.toUpperCase().split("+");
            if(names.length===held.length && names.every(name=>held.some(r=>r?.role===name)))return role;
        }
        return;
    }
}

export function decode(record,bytes) {
    if(digest(bytes)!==record.sha256) throw new Error("Recording digest mismatch: "+record.cassette+" changed after its registration. "+restore(record.cassette,"If it was recorded again"));
    const data=JSON.parse(bytes);
    // These formats predate elevation metadata. Their complete bytes and
    // counts are pinned, including any dates present in the original file.
    const extra=["supplemental","historical","synthetic","measured"].includes(record.pool);
    if(!extra && (data.schemaVersion!==1 ||
        ["feature","recordedAt","workspaceIdSha256"].some(k=>data[k]!==record[k]))) throw new Error("Recording metadata mismatch");
    const run=extra?{recordedAt:data.recordedAt,rows:supplement(record.feature,data)}:data;
    if(!Array.isArray(run.rows) || run.rows.length!==record.calls) throw new Error("Recording count mismatch");
    if(!extra)for(const {method,path,operationId,status,request} of run.rows) {
        const operation=routes.get(method+" "+path);
        if(!operation || operation.operationId!==operationId)throw new Error("Invalid recorded operation");
        if(request!==undefined && !matchesPath(path,request?.path,operationId))throw new Error("Invalid recorded request path");
        if(status!==null && (!Number.isInteger(status) || status<100 || status>599))throw new Error("Invalid status");
    }
    for(const [index,row] of run.rows.entries()) {
        if(row.role!=="team_manager+project_manager" || row.case!=="identity-entry")continue;
        const role=identityRole(record.pool,run.rows,index);
        if(role)row.role=role;
        else delete row.role;
    }
    return immutable(run);
}

function immutable(input) {
    if(input && typeof input==='object') {
        for(const v of Object.values(input)) immutable(v);
        Object.freeze(input);
    }
    return input;
}

const supplemental=new Map([["scopes","addon-outcome"],["delivery","webhook"]]);
const purposes=["outcome","presence","single","sequence"];
export function checkPurpose(record,purpose) {
    const {pool,feature}=record;
    if (pool==="supplemental") {
        if(!supplemental.has(feature) || purpose!==supplemental.get(feature)) throw new Error("Invalid supplemental purpose");
    } else if (pool==="measured") {
        // A refused omission is also an outcome of its own row.
        if(!["units","outcomes","redelivery","clears","paging","nulls","repeats","lag","reports","omissions","effects","windows"].includes(feature) ||
            (purpose!==feature && !(feature==="omissions" && purpose==="outcomes"))) throw new Error("Invalid measured purpose");
    } else {
        if(pool==="historical" && purpose!=="outcome") throw new Error("Only historical status/code");
        if(pool==="interrupted" && purpose==="sequence") throw new Error("No interrupted sequences");
        if(!purposes.includes(purpose)) throw new Error("Invalid REST citation purpose");
    }
}

export const derivationPools=Object.freeze(["derive","timing","interrupted","historical","supplemental"]);
// Measured recordings are open and citable, but only a claim that names one
// of their rows reads them: no derivation scans them by default.
const citablePools=Object.freeze([...derivationPools,"measured"]);
function citable(pool) {
    if(!citablePools.includes(pool)) throw new Error("Pool is not citable");
}

// No file path from a claim reaches the filesystem. Select a verified entry
// before reading, including when a caller supplies a list of pools.
export function recordings() {
    const all=registry(),cache=new Map();
    function load(record) {
        citable(record.pool);
        if(!cache.has(record)) cache.set(record,decode(record,read(record.cassette)));
        return cache.get(record);
    }
    function* runs(pools=derivationPools) {
        for(const pool of pools) citable(pool);
        for(const record of all.values()) if(pools.includes(record.pool)) yield {record,run:load(record)};
    }
    function cite(location,purpose) {
        const parts=/^([^#]+)#rows\/(0|[1-9]\d*)$/.exec(location);
        const record=parts && all.get(parts[1]);
        if(!record) throw new Error("Unregistered recording reference");
        citable(record.pool);
        checkPurpose(record,purpose);
        const index=Number(parts[2]);
        if(index>=record.calls) throw new Error("Invalid recording row");
        const run=load(record);
        return {record,index,run,row:run.rows[index]};
    }
    return {runs,cite};
}

// Scoring is separate from derivation. The pure reducer also accepts planted
// cases. No caller-provided function receives registered sealed evidence.
export function checkedSealed(record,bytes) {
    if(!["heldOut","other","synthetic"].includes(record.pool))throw new Error("Invalid sealed pool");
    try {
        return decode(record,bytes);
    } catch { throw new Error("Invalid sealed input ("+record.pool+")"); }
}

function* withheld(controls=false) {
    for(const record of registry().values()) {
        if(!["heldOut","other","synthetic"].includes(record.pool)) continue;
        let run;
        try { run=checkedSealed(record,read(record.cassette)); }
        catch { throw new Error("Invalid sealed input ("+record.pool+")"); }
        if(controls || record.pool!=="synthetic") yield {record,run};
    }
}

export function aggregate(inputs,mode,compare) {
    if(mode!=="audit" && mode!=="decompose") throw new Error("Unknown sealed comparison");
    const counts=()=>({supports:0,contradicts:0,unsupported:0});
    const blank=()=>mode==="audit"?Object.fromEntries(families.map(f=>[f,counts()])):counts();
    const output={heldOut:blank(),other:blank()};
    for(const {record,run} of inputs) {
        const {pool}=record;
        if(!Object.hasOwn(output,pool)) throw new Error("Invalid sealed pool");
        try {
            const count=(kind,family)=>{
                const group=mode==="audit"?output[pool][family]:output[pool];
                if((mode==="audit" && !families.includes(family)) || !Object.hasOwn(group,kind)) {
                    throw new Error("Unknown classification");
                }
                group[kind]++;
            };
            for(const [index,row] of run.rows.entries()) {
                compare({record,row,index,run},count);
            }
        } catch {
            // Never propagate a comparison error, path, key, ID or row.
            throw new Error("Invalid sealed input ("+pool+")");
        }
    }
    return output;
}

export function sealedInventory() {
    const result={heldOut:{files:0,http:0,missing:0},other:{files:0,http:0,missing:0},synthetic:{files:0}};
    for(const {record,run} of withheld(true)) {
        result[record.pool].files++;
        if(record.pool==="synthetic")continue;
        for(const {status} of run.rows) result[record.pool][status===null?"missing":"http"]++;
    }
    return result;
}

// Count each distinct retained wire facet per side and row. An accepted
// value under one schema does not cancel a violation under the other.
// This pure fixture entry point has no access to the private iterator.
export function compareSealed(inputs,contracts) {
    return aggregate(inputs,"decompose",(observation,count)=>{
        const {official,local}=contracts.get(observation.row.operationId);
        const pair=pairedFacts(official,local,observation);
        for(const side of [pair.official,pair.local])for(const {state} of side.values()) {
            count({valid:"supports",violation:"contradicts",indeterminate:"unsupported"}[state]);
        }
    });
}

export function sealedDecomposition() {
    return compareSealed(withheld(),pairs());
}

// Accept no external selectors, predicates or sinks for real reserved data.
// Tests pass only their own synthetic rows to aggregate().
export function sealedAudit() {
    const ids=catalog.operations.map(op=>op.operationId);
    const operations=readSet("operation",ids),derived=readSet("derived",ids);
    const claims=ids.map(id=>[id,[...Object.values(operations.get(id).claims).flat(),...derived.get(id).claims]]);
    const resources=readSet("resource",resourceNames);
    const shared=readDocument(modelRoot+"/shared.json","shared");
    const {compare,totals}=tally(new Map(claims),[...resources.values()],shared.claims);
    const rows=aggregate(withheld(),"audit",compare);
    const expected={heldOut:0,other:0};
    for(const {pool,calls} of registry().values())if(Object.hasOwn(expected,pool))expected[pool]+=calls;
    for(const [pool,n] of Object.entries(expected))for(const {supports,contradicts,unsupported} of Object.values(rows[pool])) {
        if(supports+contradicts+unsupported!==n)throw new Error("Incomplete sealed comparison ("+pool+")");
    }
    return totals();
}

// Aggregate verdicts of the reserved pools under one proposed contract.
// The caller passes plain JSON; the contracts are built here, so no caller
// code runs on a reserved row. Only counts leave this function.
export function sealedProposal(document) {
    const form=wireForm(JSON.parse(JSON.stringify(document)));
    const ids=catalog.operations.map(op=>op.operationId);
    const operations=readSet("operation",ids);
    const contracts=new Map();
    for (const id of ids) {
        const {method,path}=operations.get(id).official;
        const entry=form.operations.get(operationKey(method,path));
        if (!entry) throw new Error("The proposed contract lacks "+id);
        contracts.set(id,{official:entry.wire,local:entry.wire});
    }
    return compareSealed(withheld(),contracts);
}
