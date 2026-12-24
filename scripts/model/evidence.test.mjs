import assert from "node:assert/strict";
import test from "node:test";
import {verifyAuthored,verify} from "./evidence.mjs";
import {check} from "./check.mjs";
import {transitionIndex} from "./transition-scan.mjs";

test("every recorded or authored observation can reject an alternative on the same evidence",()=>{
    const model=check();
    const proofs=verify(model);
    assert.equal(proofs.size,model.index.size);
    assert.equal(proofs.get("updateProject.omit.billable").scan.rows,59);
    const reported=[...proofs.values()].filter(x=>x.claim.value?.applied==="no" && x.claim.id.startsWith("rate."));
    // Clockify's own 429 is owner-stated: a cited outside measurement, not recorded rows.
    assert.deepEqual(reported.map(x=>x.claim.id).sort(),["rate.addon.applied","rate.apiKey.applied"]);
    assert.ok(reported.every(x=>x.claim.label==="owner-stated" && x.claim.evidence.every(e=>e.kind==="report") && x.counts===undefined));
    const refused=[...proofs.values()].filter(x=>x.claim.value?.applied==="no" && !x.claim.id.startsWith("rate."));
    assert.deepEqual(refused.map(x=>x.counts.eligible).sort((a,b)=>a-b),[5,5,46,51]);
    for(const {counts,scan} of refused) {
        assert.equal(counts.absent,1);
        assert.equal(counts.absent,scan.rows);
        assert.equal(counts.eligible,counts.incomplete+1);
    }
    assert.ok(proofs.get("createProject.echo.name").scan.rows>0);
    const transitions=transitionIndex(model.corpus,model.resources.values());
    const challenge=(id,change,error)=>{
        const {op,claim}=model.index.get(id);
        const c=structuredClone(claim);
        change(c);
        assert.throws(()=>verifyAuthored(model,transitions,op,c),error);
    };
    challenge("updateProject.omit.billable",c=>c.value={field:"billable",onOmit:"kept"},/counterexample|witness/);
    challenge("createProject.echo.name",c=>c.value={rule:"default",to:"name",default:"invented"},/Unsupported/);
    challenge("createProject.echo.name",c=>c.context={},/context/);
    challenge("createProject.echo.name",c=>c.evidence[0].rows[1]=c.evidence[0].rows[0],/witness/);
    challenge("createProject.echo.name",c=>c.context.settings={forceTags:true},/contrast|Invalid REST citation purpose/);
    for(const index of ["9999","900000"]) {
        challenge("createProject.echo.name",c=>c.evidence[0].rows[0]=c.evidence[0].rows[0].replace(/\d+$/,index),/row/);
    }
    for(const change of [c=>c.value.retrySeconds.pop(),c=>c.value.retrySeconds[3]=86_400,c=>c.evidence[0].quote="Clockify retries for a day."]) {
        challenge("delivery.redelivery-window",change,/schedule/);
    }
    challenge("createProject.effect",c=>c.evidence[0].quote="Add a new task on a project",/Quote|document/);
    challenge("createProject.echo.name",c=>c.value.to="billable",/witness/);
    for(const [id,falseStatement] of [
        ["updateProject.omit.billable","The existing billable flag is preserved."],
        ["createProject.echo.name","The server always truncates names."],
        ["updateTaskCostRate.reply","A later read proved the submitted amount was stored."],
        ["updateProjectUserCostRate.holder","Only the reply echoed the amount."],
        ["createProject.generated.id","The caller must supply an identifier."],
        ["postWorkspacesWorkspaceIdTimeEntries.echo.end","The end is rounded to the previous day."],
    ])challenge(id,c=>c.statement=falseStatement,/statement/);
});
