import assert from "node:assert/strict";
import test from "node:test";
import {readModel,structure,check} from "./check.mjs";
import {recordings} from "./recordings.mjs";
import {observations} from "./contrast.mjs";
import {settings} from "./context.mjs";

test("the actual model checks every registered route, named setting, derived group, policy and resource",()=>{
    const result=check();
    assert.equal(result.ops.size,175);
    assert.equal(result.derived.size,175);
    assert.equal(result.resources.size,5);
    assert.equal(result.index.get("rate.addon.message").claim.label,"documented");
    assert.ok(result.facts.size>12000);
    assert.equal(result.policies.policies.length,144);
    assert.equal(result.refusals.absent,6);
});
test("a swapped action, changed context, lost link or unknown policy anchor fails on actual documents",()=>{
    const model=readModel(),names=new Set();
    for(const obs of observations(recordings()))for(const name of Object.keys(settings(obs)))names.add(name);
    for(const [change,error] of [
        [d=>d.ops.get("createProject").action="projects.update",/Mismatched operation/],
        [d=>d.shared.claims[0].context={state:{profile:"profile-4"}},/Profile|context/],
        [d=>d.ops.get("createProject").claims.effect[0].label="wrong",/Invalid operation/],
        [d=>d.resources.get("project").search.filters[0]="other",/resource/],
        [d=>d.policies.policies[0].respondsTo.push("missing"),/missing claim/],
    ]) {
        const data={...model,...structuredClone({ops:model.ops,resources:model.resources,policies:model.policies,shared:model.shared})};
        change(data);
        assert.throws(()=>structure(data,names),error);
    }
});
