// Generates llms.txt from the behaviour model, the scope table, the SDK public API, the agent skills and the examples.
// node scripts/generate-llms.mjs --write | --check. Exit 0 pass, 1 drift, 2 could not run.
import {existsSync,readFileSync,readdirSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {isDirectInvocation} from "./lib/script-files.mjs";

const ROOT=fileURLToPath(new URL("../",import.meta.url)).replace(/\/$/,"");
const OUTPUT="llms.txt";
const RAW="https://raw.githubusercontent.com/apet97/clockify-ts-sdk/main/";

// Hand-written pages the index links to. Each must exist; the description is the one line an agent reads.
const REFERENCE=[
    ["Work by name","docs/intents.md","log time, run timers and create missing records by name (ws.work, ensure)"],
    ["Plan and apply","docs/plan.md","review a list of changes, write it and resume an import (ws.plan, ws.apply)"],
    ["Report queries","docs/report-query.md","query, stream and reconcile reports"],
    ["Examples by job","examples/README.md","each common job as an SDK script, a CLI command and an MCP tool"],
    ["Operations","docs/openapi-operations.md","every operation with its method and path"],
    ["API behavior","docs/api-behavior.md","what the live API does that its documentation does not say (generated from the model)"],
    ["Behaviour model","docs/behavior-model.md","the model's claim families, evidence labels and how to query them"],
    ["Roles and permissions","docs/roles-and-permissions.md","each role's measured answer per operation and workspace setting, or unknown (generated)"],
    ["Error codes","docs/error-codes.md","the shared codes, their meaning and their recovery"],
    ["Recipes","docs/recipes.md","webhooks, nightly export, bulk import, agent setup"],
    ["Testkit","docs/testkit.md","the offline twin and recorded fixtures for tests without a live workspace"],
    ["SDK README","wrapper/README.md","install, clients and entry points"],
    ["CLI README","cli/README.md","the clk115 command line"],
    ["MCP README","mcp/README.md","the MCP server, tools and confirmation"],
];
const OPTIONAL=[
    ["MCP host compatibility","docs/mcp-host-compatibility.md","which hosts were tested and how"],
    ["Remote MCP operations","docs/mcp-remote-operations.md","running the MCP server remotely"],
];

const json=(read,path)=>JSON.parse(read(path));

function frontMatter(text,path) {
    const head=/^---\n([\s\S]*?)\n---/.exec(text)?.[1];
    const field=name=>new RegExp("^"+name+":\\s*(.+)$","m").exec(head??"")?.[1]?.trim();
    const name=field("name"),description=field("description");
    if(!name || !description)throw new Error(path+" needs name and description front matter");
    return {name,description};
}

// One line: the first sentence of a skill description.
const firstSentence=text=>(/^(.+?[.!?])(\s|$)/.exec(text)?.[1] ?? text).replace(/\s+/g," ");

// A lookup by id that names what the model is missing.
function index(items,what) {
    const byId=new Map(items.map(item=>[item.id,item]));
    return id=>{
        const found=byId.get(id);
        if(!found)throw new Error("behaviour model has no "+what+" "+id);
        return found;
    };
}

export function render({read=path=>readFileSync(join(ROOT,path),"utf8"),list=path=>readdirSync(join(ROOT,path)).sort(),
    exists=path=>existsSync(join(ROOT,path))}={}) {
    const model=json(read,"spec/model/behavior-model.json");
    const api=json(read,"spec/surface/sdk-public-api.json");
    const scopes=json(read,"spec/surface/addon-scopes.json");
    const policy=index(model.policies.policies,"policy"),claim=index(model.shared.claims,"shared claim");
    const value=id=>policy(id).value;

    const statuses={};
    for(const {addonScope} of scopes.operations)statuses[addonScope.status]=(statuses[addonScope.status]??0)+1;
    const operations=model.operations.length;
    if(operations!==scopes.operations.length)throw new Error("model has "+operations+" operations, the scope table "+scopes.operations.length);

    const skills=list("cli/plugin/skills").map(dir=>"cli/plugin/skills/"+dir+"/SKILL.md").filter(exists)
        .concat(list(".claude/skills").map(dir=>".claude/skills/"+dir+"/SKILL.md").filter(exists))
        .map(path=>({path,...frontMatter(read(path),path)}));

    for(const [,path] of [...REFERENCE,...OPTIONAL])if(!exists(path))throw new Error("llms.txt links to missing "+path);

    // Examples, with the purpose in their row of examples/README.md and the SDK entry points they import.
    const purposes=new Map([...read("examples/README.md").matchAll(/^\| \[?`node examples\/([\w-]+\.mjs)`(?:\]\([^)]*\))? \| (.+) \|$/gm)]
        .map(([,name,purpose])=>[name,firstSentence(purpose)]));
    const subpaths=Object.keys(api.subpaths);
    const examples=list("examples").filter(name=>/\.mjs$/.test(name) && !/\.test\.mjs$/.test(name)).map(name=>{
        const text=read("examples/"+name);
        const used=[...text.matchAll(/from "@apet97\/clockify115-sdk(\/[\w.-]+)?"/g)].map(m=>"."+(m[1]??""));
        for(const entry of used)if(!subpaths.includes(entry))throw new Error("examples/"+name+" imports "+entry+", which the SDK does not export");
        return {name,used:[...new Set(used)].sort()};
    }).filter(e=>e.used.length).map(e=>{
        const purpose=purposes.get(e.name);
        if(!purpose)throw new Error("examples/README.md has no row for "+e.name);
        return {...e,purpose};
    });

    const addonLimit=claim("rate.addon.limit").value;
    const ms=n=>n>=1000 && n%1000===0?n/1000+" s":n+" ms";
    const link=(title,path,description)=>"- ["+title+"]("+RAW+path+"): "+description;

    return [
        "# Clockify TypeScript SDK, CLI and MCP server",
        "",
        "> Unofficial tooling for the Clockify public API: a typed SDK, the `clk115` command line and an MCP server over the same",
        "> "+operations+" operations. Not affiliated with CAKE.com or Clockify.",
        "",
        "Pick the surface by the job: code uses `@apet97/clockify115-sdk`, scripts and terminals use `@apet97/clockify115-cli`, and",
        "MCP hosts use `@apet97/clockify115-mcp`. Keys come from the environment or the OS keychain, never from arguments.",
        "For a page inside Clockify, a feed for Excel or Power BI, or an import from another tracker, start from the add-ons that",
        "you host yourself in the add-on kit: https://github.com/apet97/addon-ts-sdk",
        "",
        "## Skills",
        "",
        ...skills.map(s=>link(s.name,s.path,firstSentence(s.description))),
        "",
        "## Reference",
        "",
        ...REFERENCE.map(([t,p,d])=>link(t,p,d)),
        "",
        "## SDK entry points",
        "",
        "`@apet97/clockify115-sdk` exports "+api.rootSymbols.length+" root names and "+(subpaths.length-1)+" subpaths. Import from the subpath:",
        "",
        "- "+subpaths.filter(s=>s!==".").map(s=>"`"+s.slice(2)+"`").join(", "),
        "",
        "## Examples",
        "",
        ...examples.map(e=>link(e.name,"examples/"+e.name,e.purpose+" Uses "+e.used.map(u=>u==="."?"the root":"`"+u.slice(2)+"`").join(", "))),
        "",
        "## Rules an agent must follow",
        "",
        "These values come from the behaviour model (`spec/model/behavior-model.json`); the SDK applies them at runtime.",
        "",
        "- Never send a write again after Clockify answered it (AM-4), with one exception: Clockify's own 429 (`message` \"Too many requests!\" or",
        "  \"Too many requests\") refuses a write before applying it, and `runWrite` sends it again after `Retry-After` or "+
            ms(value("retry.refusedWritePause"))+" doubling to "+ms(value("retry.refusedWritePause")*value("retry.refusedWriteCap"))+
            " with jitter, at most "+value("retry.refusedWrites")+" times,",
        "  running `beforeResend` (check a job's lease there) before each resend. Timeouts and 5xx are never resent.",
        "  Transport repeats after a 429 are "+value("retry.after429")+"; `retryMutationMethods` repeats a PUT or DELETE only if `behavior(op).repeatSafe` was measured `safe`, never after a 429.",
        "  Any other answered write is `possibly-committed`: read it back (`runWrite` with `readBack`, from `write-outcome`) before deciding to send it again.",
        "- Reads retry at most "+value("retry.transport")+" times on HTTP "+value("retry.statuses").join(", ")+", backing off from "+
            ms(value("retry.initial"))+" up to "+ms(value("retry.cap"))+" and honouring a server hint.",
        "  Add-on workspace calls use "+value("addon.peerRetries")+" retries. Add-on limit: "+addonLimit.limit+" requests per "+
            addonLimit.seconds+" s per workspace.",
        "- Paginate with `iterAll` or `iterPages` (from `iter`), never one page. Walks start at page "+value("paging.start")+
            ", request "+value("paging.default")+" rows (cap "+value("paging.cap")+") and stop after "+value("paging.walk")+" pages.",
        "  Every list that was measured counts its pages from "+value("paging.start")+". The delivery log of a webhook and the entity changes take",
        "  page 0 as page 1, so a walk from 0 reads the first rows twice.",
        "- Keep every amount with its currency. Rates, invoice and report amounts are in minor units: 5000 is 50.00.",
        "  The `amount` of an expense that you write is in major units; in a category with a unit price, it is the number of units.",
        "  Totals across currencies and the precision of minor units are "+claim("data.currency-scalar").label+" in the model.",
        "  Convert with `toMinor`/`toMajor` and the wire helpers in `money`, and never add amounts in different currencies.",
        "- Request only the scopes an add-on uses: `scopesForOperations` (from `addon-scopes`). Of "+operations+" operations, "+
            (statuses.recorded??0)+" have a recorded add-on scope,",
        "  "+(statuses.unverified??0)+" are unverified and "+(statuses.unreachable??0)+" are unreachable with an add-on token.",
        "- Update with the builders in `updates` (`projectUpdate`, `timeEntryUpdate`, `expenseUpdate`, `sharedReportUpdate`, ...): a PUT or",
        "  PATCH resets fields it leaves out. `projectMembershipsBody` keeps existing members unless `{ replace: true }`. On the Free plan",
        "  pass `{ plan }`: a project update must send `isPublic: true` (`FreePlanProjectError` otherwise).",
        "- Check the plan, settings and role before a write: `planGuard(client, workspaceId)` throws `PlanUnavailableError` or",
        "  `SettingsConflictError`, and returns a warning for a timer without a required field (it starts and cannot be stopped);",
        "  `checkRole(operation, role, settings)` gives the measured role answer. Plans: `spec/model/plans.json`; roles: `spec/model/roles.json`.",
        "- An error claim with `oneOf` lists every answer repeated sends got: Clockify names one violation of several, which varies. Match any.",
        "- A value marked `unknown` in the model is not a server guarantee: check it, don't assume it.",
        "",
        "## Optional",
        "",
        ...OPTIONAL.map(([t,p,d])=>link(t,p,d)),
        "",
        "Generated by `npm run docs:llms` from the model, the spec and the public API; `npm run docs:llms:check` fails on drift.",
        "",
    ].join("\n");
}

export function check(expected,actual) {
    return expected===actual?[]:["llms.txt differs from a fresh build. Run npm run docs:llms and review the diff."];
}

if(isDirectInvocation(process.argv[1], import.meta.filename)) {
    const mode=process.argv[2];
    try {
        if(!["--write","--check"].includes(mode) || process.argv.length>3) {
            console.error("Usage: node scripts/generate-llms.mjs --write | --check");
            process.exitCode=2;
        } else {
            const text=render();
            if(mode==="--write") {
                writeFileSync(join(ROOT,OUTPUT),text);
                console.log("docs:llms — wrote "+OUTPUT);
            } else {
                const current=existsSync(join(ROOT,OUTPUT))?readFileSync(join(ROOT,OUTPUT),"utf8"):"";
                const problems=check(text,current);
                for(const problem of problems)console.error("docs:llms — "+problem);
                if(problems.length)process.exitCode=1;
                else console.log("docs:llms — "+OUTPUT+" matches the model, spec and public API.");
            }
        }
    } catch(error) {
        console.error("docs:llms — could not run: "+error.message);
        process.exitCode=2;
    }
}
