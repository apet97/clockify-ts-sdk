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
test("the add-on message is documented but the API-key response and numeric fields are unresolved",()=>{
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
        assert.equal(c.label,"unknown");
        assert.equal(c.evidence[0].date,"2026-11-19");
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
    const missing=rateClaims(docs).filter(c=>c.id!=="rate.addon.applied");
    assert.throws(()=>checkRates(missing,docs),/^Error: Missing rate claim rate\.addon\.applied$/);
});
