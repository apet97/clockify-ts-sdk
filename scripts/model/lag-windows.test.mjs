import assert from "node:assert/strict";
import {readdirSync,readFileSync} from "node:fs";
import test from "node:test";

// The SDK's read-after-write waits answer measured lag: each wait covers the
// slowest observed visibility, and each names the observed claims it answers.
const root=new URL("../../",import.meta.url);
const folder=new URL("spec/model/operations/",root);
const observed=readdirSync(folder).flatMap(file=>JSON.parse(readFileSync(new URL(file,folder))).claims.lag)
    .filter(c=>c.label==="observed");
const {policies}=JSON.parse(readFileSync(new URL("spec/model/policies.json",root)));
const policy=id=>policies.find(p=>p.id===id);

// A policy answers the claims it names and the same claims for other roles
// (ids with a role suffix).
test("every SDK read-after-write wait covers the slowest visibility it answers", () => {
    assert.ok(observed.length>0);
    for(const id of ["lag.notFoundPause","lag.newEntry","lag.rateRecheck","lag.rates"]) {
        const p=policy(id);
        assert.equal(p.unit,"milliseconds",id);
        const answers=observed.filter(c=>p.respondsTo.some(name=>c.id===name || c.id.startsWith(name+".")));
        assert.ok(answers.length>0,id+" names no observed lag claim");
        const slowest=Math.max(...answers.map(c=>c.value.visibleByMs));
        assert.ok(p.value>=slowest,id+" is shorter than the measured "+slowest+" ms");
    }
});
