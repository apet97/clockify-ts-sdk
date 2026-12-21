import {test} from "node:test";
import {isDeepStrictEqual} from "node:util";
import assert from "node:assert/strict";
import {check} from "./check.mjs";
import {publicAudit} from "./audit.mjs";
import {explain} from "./explain.mjs";
import {locateSources} from "./policies.mjs";

const model=check(),audit=publicAudit(model);
const show=q=>explain(model,audit,q);

test("each named uncertainty has an explanation and a way to check it",()=>{
    const debts=`webhook-status evidence-currency approval-withdraw approval-resubmit approval-authorization
        approval-changes description-on-read missing-task receipt-404 profile-404 timeoff-policy-404 amounts
        tied-names running-other-role deleted-entries non-project-rates entry-webhook
        page-size plan-context start-optionality`.split(/\s+/);
    assert.equal(debts.length,20);
    for(const name of debts) {
        const id="debt."+name,c=model.index.get(id).claim,text=show(id);
        assert.ok(text.includes(id) && text.includes(c.statement),id);
        assert.match(text,/unknown/);
        assert.ok(text.includes(c.wanted),id);
        assert.doesNotMatch(text,/heldOut|sealed|other pool/i);
    }
    const receipt=show("debt.receipt-404");
    for(const part of ["developer","granted","404","501","#rows/"])assert.ok(receipt.includes(part),part);
    assert.throws(()=>show("projets.create"),/Unknown operation or claim.*projects.create/);
});

test("the reader names every match and filter alongside a specific limitation for all five resources",()=>{
    for(const [resource,action] of [
        ["project","projects.create"],["tag","tags.create"],["client","clients.create"],
        ["timeEntry","timeEntries.create"],["task","tasks.create"],
    ]) {
        const file=model.resources.get(resource),out=show(action);
        assert.equal(out,show(file.operations.create));
        assert.ok(out.includes(file.search.operation));
        for(const [key,ids] of [["match",file.match],["search",file.search.filters],["applied",file.applied]]) {
            for(const id of ids) {
                const c=model.index.get(id).claim;
                const row=out.split("\n").find(s=>s.includes("["+c.label+"] "+id+" "));
                assert.ok(row,id);
                if(c.label==="unknown")assert.ok(row.includes(file.limitations[key]),row);
            }
        }
    }
});

test("operation aliases retain the context of each alternative, counted scans and the policy inventory",()=>{
    const out=show("createNewProject");
    assert.equal(out,show("projects.create"));
    const ids=new Set(out.split("\n").filter(line=>line.startsWith("[")).map(line=>line.split(" ")[1]));
    for(const [id,entry] of model.index)if(entry.op?.operationId==="createProject")assert.ok(ids.has(id),id);
    const focused=show("createProject.outcome.1dba05b603506f2a6d2a");
    for(const part of ["TRIAL","project_manager","teamManagerCreation","false","403","501","201",
        "#rows/38","#rows/41","conflict","2 rows","2 files","1 day","1 context"])assert.ok(focused.includes(part),part);
    assert.doesNotMatch(focused,/retry\.transport|createProject\.echo/);
    const derived=show("createProject.nullable.response.archived");
    assert.match(derived,/2544 rows/);
    assert.match(derived,/createProject\.outcome\.1fc5f92bbea3b92eb97b/);
    assert.match(derived,/no-counter-example/);
    assert.match(show("rate.apiKey.FREE"),/30 requests per hour/);
    assert.doesNotMatch(out,/heldOut|sealed/i);
    for(const {id,source,usedBy,unit,reason,migration} of model.policies.policies) {
        assert.ok(ids.has(id),id);
        const {lines}=locateSources({id,source});
        // A line in addon-ts-sdk has no number when that checkout is absent (CI checks out this repository only).
        for(const [i,s] of source.entries())if(lines[i]!==undefined || s.repo!=="A")assert.ok(out.includes(s.repo+"/"+s.file+":"+lines[i]),id);
        for(const x of [unit,reason,...usedBy,migration].filter(Boolean))assert.ok(out.includes(x),id);
    }
});

test("current verb gates distinguish read effects, opt-ins and the shipped 429 policy",()=>{
    const read=show("projects.get"),report=show("generateDetailedReportV1");
    assert.match(read,/GET .+projects/);
    assert.match(read,/retry.readMethods includes GET/);
    assert.match(report,/POST .+reports/);
    assert.match(report,/retry.readMethods excludes POST/);
    assert.match(report,/addon.readMethods excludes POST/);
    assert.match(report,/"kind":"read"/);
    assert.match(show("updateProject"),/retry.optInMethods includes PUT/);
    assert.match(report,/\[current\] retry.after429 .*reads-only/);
    assert.match(report,/\[current\] addon.replayAfter429 .*reads-only/);
    assert.doesNotMatch(report,/\[target\]|Migration targets|planned change/);
    assert.match(report,/\[current\] addon.nonRead429 .*false/);
    assert.match(report,/\[owner-stated\] rate.addon.applied/);
    assert.match(report,/Clockify's own 429 message was not applied/);
    assert.match(report,/application after a 429 with any other body is unknown/i);
    assert.match(report,/Do not assume/);
    assert.throws(()=>show("__proto__"),/Unknown operation or claim/);
});

test("the guard and the full client spend one budget per call",()=>{
    const output=show("timeEntries.deleteMany");
    assert.match(output,/\[current\] addon\.peerRetries = 0 retries .*bridge\.workspace.*bridge\.client default/);
    assert.match(output,/\[current\] retry\.optInMethods .*DELETE.*bridge\.client/);
    assert.match(output,/\[current\] addon\.replayAfter429 .*bridge\.client/);
    assert.match(output,/maxRetries overrides the default and fixes the budget\. A failed repeat check ends the call/);
});

test("single claims show verified prose, witness date and digest, applicable resource guidance and source capture",()=>{
    const text=show("updateProject.omit.billable");
    assert.match(text,/omitting billable reset it to false/);
    assert.match(text,/2026-12-16T04:30:26.323Z/);
    assert.match(text,/3defcd44aea4841078bafb7afa5c4acd9dc8a358def12085b801907ad0b3bd5f/);
    assert.doesNotMatch(text,/createProject.echo.name|debt.profile/);
    assert.match(show("createProject.echo.clientId"),/Use manual read-back/);
    assert.match(show("createProject.refusal.applied"),/Do not resend/);
    assert.match(show("rate.addon.message"),/https:\/\/docs\.clockify\.me\/openapi\.json.*2026-11-29/);
    assert.match(show("getWorkspaceProjects.filter.name"),/Check every relevant page/);
    const alias={...model,ops:new Map(model.ops)};
    alias.ops.set("extra",{...alias.ops.get("getProjectById"),action:"projects.create"});
    assert.throws(()=>explain(alias,audit,"projects.create"),/Ambiguous/);
});

test("the reader shows the actual roles and states behind a scan, including multiple contexts per role",()=>{
    const member={role:"member",plan:"TRIAL",tokenType:"apiKey",region:"global",environment:"production"};
    const combinations=[
        {...member,state:{usesProjectDefault:true}},
        {...member,state:{visibility:"private"}},
        member,
    ];
    for(const query of ["createProject.nullable.response.archived","projects.create"]) {
        const out=show(query);
        const contexts=out.split("\n").filter(s=>s.includes("Scanned context ") && s.includes("{"))
            .map(s=>JSON.parse(s.slice(s.indexOf("{"))));
        for(const item of combinations)assert.ok(contexts.some(c=>isDeepStrictEqual(c,item)),query+" "+JSON.stringify(item));
        assert.equal(new Set(contexts.map(c=>JSON.stringify(c))).size,contexts.length);
        assert.ok(contexts.some(c=>c.role==="team_manager+project_manager"));
        if(query.endsWith("archived"))assert.equal(contexts.length,19);
        assert.doesNotMatch(out,/heldOut|sealed|profile-[a-f0-9]{8}/i);
    }
});

test("only the HTTP outcome inherits the setting contrast",()=>{
    const parent="deleteExpenseCategory.outcome.03f0eec5922e3ac4e858";
    for(const suffix of ["message","applied"]) {
        const id=parent+"."+suffix;
        const part=audit.claims[id];
        assert.equal(part.result,"unresolved");
        assert.equal(audit.scans[part.scan].rows,0);
        assert.deepEqual(part.witnesses,[]);
        const out=show(id);
        const split=out.indexOf("[observed] "+parent+" ");
        assert.ok(split>0);
        const child=out.slice(0,split);
        assert.ok(child.includes("Part of "+parent));
        assert.doesNotMatch(child,/#rows\//);
        assert.equal(out.slice(split).match(/contrast .+#rows\//g)?.length,2);
    }
    for(const [id,c] of Object.entries(audit.claims)) {
        const pairs=c.witnesses.filter(w=>w.result==="contrast");
        if(!pairs.length)continue;
        assert.equal(c.label,"observed",id);
        assert.equal(model.index.get(id).claim.subject,"outcome",id);
        assert.equal(pairs.length,2,id);
    }
});

test("a setting contrast compares retained request shapes without assigning a cause",()=>{
    const text=show("deleteExpenseCategory.outcome.03f0eec5922e3ac4e858");
    assert.match(text,/retained request shape/i);
    assert.match(text,/mask/i);
    assert.match(text,/does not establish (?:a |the )?cause/i);
});

test("an empty selector on an observed claim shows exactly the supported contexts when requested",()=>{
    const claim="addInvoiceItem.nullable.response.paid",text=show(claim);
    const base={role:"owner",plan:"TRIAL",tokenType:"apiKey",region:"global",environment:"production"};
    const expected=[base,{...base,state:{invoiceStatus:"UNSENT"}}];
    const found=text.split("\n").filter(line=>line.includes("Scanned context ")).map(line=>JSON.parse(line.slice(line.indexOf("{"))));
    assert.equal(found.length,expected.length);
    for(const item of expected)assert.ok(found.some(c=>isDeepStrictEqual(c,item)));
    assert.doesNotMatch(text,/heldOut|sealed|profile-[a-f0-9]{8}/i);
    const shared=show("rest.error.numeric-code");
    assert.match(shared,/Scanned context \d+ .*"plan":"TRIAL"/);
    const op=show("addInvoiceItem");
    assert.match(op,/claim ID.*scanned contexts/i);
    const section=op.split("[observed] rest.error.numeric-code ")[1].split("\n[")[0];
    assert.doesNotMatch(section,/Scanned context \d+ /);
});

test("a parent claim of another operation is listed as that operation's evidence, not as shared",()=>{
    const text=show("projects.list");
    const other=text.indexOf("\nEvidence from other operations"),shared=text.indexOf("\nShared evidence");
    const parent=text.indexOf("] createProject.errors (");
    assert.ok(other>0 && parent>other && (shared<0 || parent<shared),"createProject.errors under the other-operations heading");
    for(const [id,{op}] of model.index)if(!op && text.includes("] "+id+" ")) {
        assert.ok(shared>0 && text.indexOf("] "+id+" ")>shared,id+" under the shared heading");
    }
});
