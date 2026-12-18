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
    challenge("createProject.echo.name",c=>c.context.settings={forceTags:true},/contrast/);
    challenge("createProject.echo.name",c=>c.evidence[0].rows[0]=c.evidence[0].rows[0].replace(/\d+$/,"900000"),/row/);
    challenge("createProject.effect",c=>c.evidence[0].quote="Add a new task on a project",/Quote|document/);
    challenge("createProject.echo.name",c=>c.value.to="billable",/witness/);
});
