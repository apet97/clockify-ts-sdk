#!/usr/bin/env node
// npm run model:single-source: change the model once in a scratch checkout,
// regenerate, and show that each layer and the SDK callers follow without a
// hand edit. A change to a policy that a hand-kept caller still copies is
// refused by model:check. A correction that changes a field's wire type
// reaches the generated SDK document and the generated TypeScript type.
// The checkout in use is not touched.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdtempSync,readFileSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ROOT,scratchCopy} from "./scratch.mjs";

const CHANGES=[
    {id:"lag.notFoundPause",to:1234},
    {id:"lag.notFoundRepeats",to:2},
    {id:"lag.final",to:31000},
];
const HELD={id:"errors.match",item:"lag.new-record",field:"pattern",to:"doesn't belong to Workspace|is not in this workspace"};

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
import { createClockifyLag } from "./wrapper/lag.js";
import { ClockifyApiError } from "./wrapper/src/errors/index.js";
const waits: number[] = [];
const lag = createClockifyLag({ sleep: async (ms) => { waits.push(ms); } });
let reads = 0;
await lag.retryNotFound(async () => { reads++; throw new ClockifyApiError({ statusCode: 404 }); }).catch(() => {});
console.log(JSON.stringify({ notFoundWaits: waits, reads, final: policy.lag.final }));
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

const root=scratchCopy("model-single-source-");
try {
    // The generated HTTP client and version are build output, not model output.
    symlinkSync(join(ROOT,"wrapper/src"),join(root,"wrapper/src"));
    copyFileSync(join(ROOT,"wrapper/generated/version.ts"),join(root,"wrapper/generated/version.ts"));
    writeFileSync(join(root,"single-source-probe.mts"),PROBE);
    const probe=()=>JSON.parse(run(root,join(root,"node_modules/.bin/tsx"),["single-source-probe.mts"]).trim().split("\n").at(-1));
    const before=probe();
    console.log("Callers before: "+JSON.stringify(before));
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
    console.log(run(root,process.execPath,["scripts/check-behavior.mjs","model:check"]).trim().split("\n").at(-1));
    const seen=probe();
    console.log("Callers after:  "+JSON.stringify(seen));
    assert.deepEqual(before.notFoundWaits,[1000,2000,4000,8000]);
    assert.deepEqual(seen.notFoundWaits,[1234,2468],"createClockifyLag waits the new pause, doubled, for the new repeat count");
    assert.equal(seen.reads,3);
    assert.equal(seen.final,31000);
    change(root,[HELD]);
    let refused="";
    try {run(root,process.execPath,["scripts/check-behavior.mjs","model:check"]);}
    catch(error) {refused=String(error.stderr);}
    assert.match(refused,/does not read errors\.match from the generated behaviour module/,"a policy with hand-kept callers cannot change alone");
    console.log("Refused "+describe(HELD)+": "+refused.trim());
    console.log("model:single-source passed: one model edit reached the bundle, the runtime policy, the guide, the SDK callers and the SDK types.");
} finally {
    rmSync(root,{recursive:true,force:true});
}
