#!/usr/bin/env node
// npm run model:single-source: change the model once in a scratch checkout,
// regenerate, and show that each layer and the SDK callers follow without a
// hand edit. One policy of each family changes together: the lag waits, a
// request deadline, an error matcher, a retry delay, a page size and an
// add-on client policy. The probes run the SDK (and, when the paired add-on
// checkout is present, the add-on client) before and after. A change to a
// policy whose callers keep their own form is refused by model:check. A
// correction that changes a field's wire type reaches the generated SDK
// document and the generated TypeScript type, and model:check refuses a
// refinement that keeps the old type where the correction reaches. The
// checkout in use is not touched.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync,existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {ROOT,scratchCopy} from "./scratch.mjs";

const CHANGES=[
    {id:"lag.notFoundPause",to:1234},
    {id:"lag.notFoundRepeats",to:2},
    {id:"lag.final",to:31000},
    {id:"deadlines.write",to:25000},
    {id:"errors.match",item:"general.rate",field:"pattern",to:"(rate.?limit|too many requests|throttled)"},
    {id:"retry.initial",to:1500},
    {id:"paging.default",to:37},
    {id:"addon.attempts",to:2},
];
// A rule that callers apply in code (spec/model/hand-kept.json) cannot change alone.
const HELD={id:"deadlines.mcpBoundedRefusal",to:true};

// A planted wire type change, written as a reviewed correction would be.
const FIELD="/components/schemas/TimeEntryDtoImplV1/properties/billable/type";
const TYPE_CORRECTION={id:"time-entry-dto-impl-v1-billable-type",title:"TimeEntryDtoImplV1.billable: planted type change",
    disposition:"correction",reason:"model:single-source plants a wire type change to show the SDK type follows the model.",
    operations:["getTimeEntries"],claims:[],evidence:[],
    patch:[{op:"test",path:FIELD,value:"boolean"},{op:"replace",path:FIELD,value:"string"}]};

function plantType(root) {
    const file=join(root,"spec/model/corrections.json");
    const data=JSON.parse(readFileSync(file,"utf8"));
    data.corrections=[...data.corrections,TYPE_CORRECTION].sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
    writeFileSync(file,JSON.stringify(data,null,2)+"\n");
}

// The generated TypeScript declaration of the planted field.
function sdkType(root) {
    const out=mkdtempSync(join(tmpdir(),"model-single-source-sdk-"));
    try {
        run(root,process.execPath,["scripts/generate-sdk-from-openapi.mjs","--write","--out",join(out,"ts-sdk")]);
        const text=readFileSync(join(out,"ts-sdk/api/types/TimeEntryDtoImplV1.ts"),"utf8");
        return text.match(/^\s*billable\??: [^;]+;/m)?.[0].trim();
    } finally {
        rmSync(out,{recursive:true,force:true});
    }
}

const PROBE=`import { policy } from "./wrapper/behavior.js";
import { errorCodeForMessage } from "./wrapper/error-codes.js";
import { iterPages } from "./wrapper/iter.js";
import { createClockifyLag } from "./wrapper/lag.js";
import { ClockifyApiClient } from "./wrapper/src/index.js";
import { ClockifyApiError } from "./wrapper/src/errors/index.js";

const waits: number[] = [];
const lag = createClockifyLag({ sleep: async (ms) => { waits.push(ms); } });
let reads = 0;
await lag.retryNotFound(async () => { reads++; throw new ClockifyApiError({ statusCode: 404 }); }).catch(() => {});

// Timers the transport arms: a deadline (kept) or a retry pause (run at once).
const timers: number[] = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = ((fn: () => void, ms = 0) => { timers.push(ms); return realSetTimeout(fn, ms >= 10_000 ? ms : 0); }) as typeof setTimeout;
Math.random = () => 0.5;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const client = (replies: Response[]) => new ClockifyApiClient({ apiKey: "key", fetch: async () => replies.shift() ?? json(500, {}) });
await client([json(201, { id: "t1", name: "x" })]).tags.create({ workspaceId: "w", body: { name: "x" } });
const writeDeadline = timers.filter((ms) => ms >= 10_000);
timers.length = 0;
await client([json(503, {}), json(200, [])]).tags.list({ workspaceId: "w" }, { maxRetries: 1 });
const retryPause = timers.filter((ms) => ms < 10_000 && ms > 0);
globalThis.setTimeout = realSetTimeout;

const sizes: unknown[] = [];
const page = (data: unknown[]) => Object.assign(Promise.resolve(data), {
    withRawResponse: () => Promise.resolve({ data, rawResponse: { headers: { get: () => null } } }),
});
for await (const _ of iterPages((request: Record<string, unknown>) => { sizes.push(request["page-size"]); return page([]); }, {})) void _;

console.log(JSON.stringify({ notFoundWaits: waits, reads, final: policy.lag.final, writeDeadline, retryPause,
    throttled: errorCodeForMessage("throttled"), pageSize: sizes[0] }));
`;

const ADDON_PROBE=`import { ClockifyAddonClient } from "./addon-src/client/index.ts";
let sends = 0;
const pauses: number[] = [];
const client = new ClockifyAddonClient({
    token: "token", backendUrl: "https://api.clockify.me/api",
    fetch: async () => { sends++; return new Response("{}", { status: 503 }); },
    sleep: async (ms) => { pauses.push(ms); },
});
await client.getSettings("workspace").catch(() => {});
console.log(JSON.stringify({ sends, pauses }));
`;

function change(root,changes) {
    const file=join(root,"spec/model/policies.json");
    const data=JSON.parse(readFileSync(file,"utf8"));
    for(const c of changes) {
        const p=data.policies.find(x=>x.id===c.id);
        assert.ok(p,c.id);
        if(c.item)p.value.find(m=>m.id===c.item)[c.field]=c.to;
        else p.value=c.to;
    }
    writeFileSync(file,JSON.stringify(data,null,2)+"\n");
}

function run(root,command,args) {
    return execFileSync(command,args,{cwd:root,encoding:"utf8",stdio:["ignore","pipe","pipe"],maxBuffer:1<<26});
}
const describe=c=>c.id+(c.item?"["+c.item+"]."+c.field:"")+" = "+JSON.stringify(c.to);
const last=text=>JSON.parse(text.trim().split("\n").at(-1));

const A=resolve(ROOT,"../addon-ts-sdk/addon-sdk");
const root=scratchCopy("model-single-source-");
try {
    // The generated HTTP client and package versions are build output, not
    // model output: build them in the scratch checkout, so the client imports
    // the scratch behaviour module and a fresh checkout needs no setup.
    run(root,process.execPath,["scripts/generate-package-versions.mjs"]);
    run(root,process.execPath,["scripts/generate-sdk-from-openapi.mjs","--out",join(root,"single-source-sdk")]);
    cpSync(join(root,"single-source-sdk"),join(root,"wrapper/src"),{recursive:true});
    writeFileSync(join(root,"single-source-probe.mts"),PROBE);
    const tsx=join(root,"node_modules/.bin/tsx");
    const probe=()=>last(run(root,tsx,["single-source-probe.mts"]));
    const addon=existsSync(join(A,"scripts/generate-behavior-policy.mjs"));
    const addonProbe=()=>{
        run(root,process.execPath,[join(A,"scripts/generate-behavior-policy.mjs"),"--model",join(root,"spec/model/behavior-model.json"),
            "--out",join(root,"addon-src/generated/behavior-policy.ts")]);
        return last(run(root,tsx,["single-source-addon-probe.mts"]));
    };
    if(addon) {
        cpSync(join(A,"src"),join(root,"addon-src"),{recursive:true});
        writeFileSync(join(root,"single-source-addon-probe.mts"),ADDON_PROBE);
    }
    const before=probe(),addonBefore=addon?addonProbe():undefined;
    console.log("Callers before: "+JSON.stringify(before)+(addon?" add-on "+JSON.stringify(addonBefore):""));
    const typeBefore=sdkType(root);
    console.log("SDK type before: TimeEntryDtoImplV1 "+typeBefore);
    change(root,CHANGES);
    console.log("Changed in spec/model/policies.json only: "+CHANGES.map(describe).join(", "));
    plantType(root);
    console.log("Changed in spec/model/corrections.json only: correction "+TYPE_CORRECTION.id+" sets "+FIELD+" to \"string\"");
    console.log(run(root,process.execPath,["scripts/generate/cli.mjs","generate"]).trim());
    const changed=run(root,"git",["--git-dir="+join(ROOT,".git"),"--work-tree="+root,"diff","--name-only","--","spec/model","wrapper/generated","testkit","docs","spec/corrected"])
        .split("\n").filter(Boolean).sort();
    console.log("Generated files that differ from the checkout:\n  "+changed.join("\n  "));
    for(const path of ["spec/model/behavior-model.json","wrapper/generated/behavior-policy.ts","docs/api-behavior.md",
        "spec/corrected/clockify.corrected.openapi.yaml"])assert.ok(changed.includes(path),path+" follows the model");
    assert.ok(!changed.some(path=>path.startsWith("spec/model/derived/")),"a policy change leaves derived claims alone");
    const doc=readFileSync(join(root,"docs/api-behavior.md"),"utf8");
    assert.match(doc,/31000|31,000|31 s/,"the behaviour guide shows the new final-check wait");
    const typeAfter=sdkType(root);
    console.log("SDK type after:  TimeEntryDtoImplV1 "+typeAfter);
    assert.equal(typeBefore,"billable?: boolean;");
    assert.equal(typeAfter,"billable?: string;","the generated SDK type follows the model's wire type");
    // The SDK also serves this field from its own TimeEntry schemas: model:check
    // names each refinement that now publishes something other than the correction.
    let overridden="";
    try {run(root,process.execPath,["scripts/check-behavior.mjs","model:check"]);}
    catch(error) {overridden=String(error.stderr);}
    assert.match(overridden,/overrides \S+ \S+\/billable\/type \(correction time-entry-dto-impl-v1-billable-type\) but names no overridden correction/,
        "a refinement that keeps the old type where the correction reaches is refused");
    console.log("Refused the SDK's own schemas that keep billable boolean: "+overridden.trim().slice(0,400));
    const seen=probe();
    console.log("Callers after:  "+JSON.stringify(seen));
    assert.deepEqual(before.notFoundWaits,[1000,2000,4000,8000]);
    assert.deepEqual(seen.notFoundWaits,[1234,2468],"lag: createClockifyLag waits the new pause, doubled, for the new repeat count");
    assert.equal(seen.reads,3);
    assert.equal(seen.final,31000);
    assert.deepEqual([before.writeDeadline,seen.writeDeadline],[[30000],[25000]],"deadline: a create arms the new write deadline");
    assert.deepEqual([before.retryPause,seen.retryPause],[[1000],[1500]],"retry: a 503 read waits the new first delay");
    assert.deepEqual([before.throttled,seen.throttled],["error","rate_limited"],"matcher: the error code follows the new pattern");
    assert.deepEqual([before.pageSize,seen.pageSize],[50,37],"paging: iterPages asks for the new default page size");
    if(addon) {
        const addonSeen=addonProbe();
        console.log("Add-on client after: "+JSON.stringify(addonSeen));
        assert.deepEqual([addonBefore.sends,addonSeen.sends],[3,2],"add-on: the client sends the new attempt count");
    } else console.log("The paired add-on checkout is absent; the add-on client probe was skipped.");
    change(root,[HELD]);
    let refused="";
    try {run(root,process.execPath,["scripts/check-behavior.mjs","model:check"]);}
    catch(error) {refused=String(error.stderr);}
    assert.match(refused,/does not read deadlines\.mcpBoundedRefusal from the generated behaviour module/,"a policy with hand-kept callers cannot change alone");
    console.log("Refused "+describe(HELD)+": "+refused.trim());
    console.log("model:single-source passed: one model edit reached the bundle, the runtime policy, the guide, the SDK"+(addon?" and add-on":"")+" callers and the SDK types.");
} finally {
    rmSync(root,{recursive:true,force:true});
}
