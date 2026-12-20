import test from "node:test";
import assert from "node:assert/strict";
import {checkRates,rateClaims} from "./rates.mjs";
import {documents} from "./sources.mjs";
import {graph} from "./graph.mjs";

import shared from "../../spec/model/shared.json" with {type:"json"};
const docs=documents();
test("all rate-limit parts in the checked-in model agree with the pinned source",()=>{
    checkRates(shared.claims,docs);
});
test("the add-on message is documented, the refusal is owner-stated, and the other API-key response fields are unresolved",()=>{
    const claims=rateClaims(docs);
    const index=graph(claims.map(claim=>({claim})),new Set());
    const find=id=>index.get("rate."+id).claim;
    assert.deepEqual(find("addon.limit").value,{limit:50,seconds:1,scope:"addon-workspace"});
    assert.equal(find("addon.cause").value.cause,"rate-limited");
    assert.equal(find("addon.message").value.template,"Too many requests");
    assert.equal(find("addon.message").label,"documented");
    assert.deepEqual(find("apiKey.FREE").value,{limit:30,seconds:3600,scope:"workspace"});
    for(const plan of ["TRIAL","PRO","BASIC","STANDARD"])assert.equal(find("apiKey."+plan).value.limit,20);
    assert.equal(find("apiKey.ENTERPRISE").value.limit,50);
    for(const token of ["apiKey","addon"])for(const part of ["status","code","applied","message","cause"]) {
        const c=find(token+"."+part);
        if(part!=="status")assert.equal(c.of,"rate."+token+".status");
        if(token==="addon" && ["message","cause"].includes(part))continue;
        if(part==="applied") {
            assert.equal(c.label,"owner-stated");
            assert.deepEqual(c.value,{applied:"no"});
            assert.equal(c.evidence[0].kind,"report");
            assert.equal(c.evidence[0].date,"2026-11-19");
            assert.match(c.evidence[0].detail,/none of the 170 refused/);
            assert.equal(c.wanted,undefined);
            continue;
        }
        assert.equal(c.label,"unknown");
        assert.equal(c.evidence[0].date,"2026-12-20");
        assert.ok(c.wanted);
    }
    checkRates(claims,docs);
});
test("a true quotation cannot document a status, value, scope or punctuation it does not contain",()=>{
    for(const change of [
        get=>Object.assign(get("addon.status"),{label:"documented",value:{status:429},evidence:get("addon.message").evidence}),
        get=>get("addon.limit").value.limit=51,
        get=>get("apiKey.TRIAL").value.seconds=3600,
        get=>get("apiKey.FREE").context.plan="STANDARD",
        get=>get("addon.message").value.template+="!",
        get=>get("addon.message").of="rate.apiKey.status",
        get=>get("addon.cause").evidence[0].quote="too many requests",
        get=>get("apiKey.applied").id="other",
    ]) {
        const claims=rateClaims(docs);
        change(key=>claims.find(c=>c.id==="rate."+key));
        assert.throws(()=>checkRates(claims,docs),/rate\./);
    }
});
test("a documented 429 is rejected because the official text has no status at that pointer",()=>{
    const claims=rateClaims(docs),get=key=>claims.find(c=>c.id==="rate."+key);
    Object.assign(get("addon.status"),{label:"documented",value:{status:429},evidence:get("addon.message").evidence});
    assert.throws(()=>checkRates(claims,docs),
        /^Error: Unsupported rate claim rate\.addon\.status: labelled documented, but the official \/info\/description has no value at this pointer, so it stays unknown$/);
    const valued=rateClaims(docs);
    valued.find(c=>c.id==="rate.apiKey.status").value={status:429};
    assert.throws(()=>checkRates(valued,docs),
        /^Error: Unsupported rate claim rate\.apiKey\.status: carries the value \{"status":429\}, but the official \/info\/description has no value at this pointer, so it stays unknown$/);
    for(const [change,reason] of [
        [get=>get("addon.limit").value.limit=51,/: value \{"limit":51,"seconds":1,"scope":"addon-workspace"\} differs from the documented \{"limit":50,/],
        [get=>get("addon.message").of="rate.apiKey.status",/: field of differs from the one derived from the official \/info\/description$/],
        [get=>Object.assign(get("addon.cause"),{label:"unknown"}),/: labelled unknown, but the official \/info\/description documents it$/],
    ]) {
        const claims=rateClaims(docs);
        change(key=>claims.find(c=>c.id==="rate."+key));
        assert.throws(()=>checkRates(claims,docs),reason);
    }
    const missing=rateClaims(docs).filter(c=>c.id!=="rate.addon.applied");
    assert.throws(()=>checkRates(missing,docs),/^Error: Missing rate claim rate\.addon\.applied$/);
});
