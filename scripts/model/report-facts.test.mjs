import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {FACTS,REPORT_RECORDING,internals,verifyReportFact} from "./report-facts.mjs";

const recording=JSON.parse(readFileSync(new URL("../../"+REPORT_RECORDING,import.meta.url)));
const record={cassette:REPORT_RECORDING,pool:"measured",feature:"reports"};
const plan=recording.context.plan;
const base=recording.rows.map(row=>({...row,plan,tokenType:"apiKey",environment:"developer",workspace:recording.settings.before}));
const corpus=(rows=base)=>({cite(location) {
    const index=Number(location.split("#rows/")[1]);
    return {record,index,run:{recordedAt:recording.recordedAt,rows},row:rows[index]};
}});
const shared=JSON.parse(readFileSync(new URL("../../spec/model/shared.json",import.meta.url))).claims;
const claim=id=>shared.find(c=>c.id===id);

test("each modeled report fact is decided by the recording alone",()=>{
    for(const id of ["data.range-bounds","data.range-crossing","data.entry-rounding","data.earned-time","data.report-amounts",
        "data.multi-tag","data.lag"]) {
        assert.ok(FACTS[id],id);
        assert.equal(verifyReportFact(corpus(),claim(id)).claim.id,id);
    }
});

test("one reading of the range fits every bound case: request-zone wall clock, inclusive, by start, whole",()=>{
    const s=internals.seed(base);
    assert.deepEqual(internals.rangeReading(s),
        {bounds:"request-zone-wall-clock",start:"inclusive",end:"inclusive",by:"start",counted:"whole"});
    // Without the Belgrade read, UTC instants and wall clock are indistinguishable for UTC bodies only.
    assert.equal(internals.wallClock("2022-03-15T00:00:00.000Z","Europe/Belgrade"),Date.parse("2022-03-14T23:00:00Z"));
});

test("rounding is per entry with halves up, and the amount follows the rounded time",()=>{
    const s=internals.seed(base);
    assert.deepEqual(internals.roundingReading(s),{step:"15",perEntry:true,ties:"up",amountFrom:"rounded"});
});

test("a changed value, statement, citation or row is refused",()=>{
    const c=claim("data.range-bounds");
    assert.throws(()=>verifyReportFact(corpus(),{...c,value:{kind:"note",pattern:{...c.value.pattern,end:"exclusive"}}}),/disagrees/);
    assert.throws(()=>verifyReportFact(corpus(),{...c,statement:c.statement+" "}),/statement/);
    assert.throws(()=>verifyReportFact(corpus(),{...c,evidence:[{kind:"recording",rows:c.evidence[0].rows.slice(1)}]}),/deciding rows/);
    assert.throws(()=>verifyReportFact(corpus(),{...c,context:{...c.context,role:"member"}}),/context/);
    // Move the two-tag entry's group so the counts no longer add up.
    const at=base.findIndex(r=>r.case==="summary.group-tag");
    const rows=base.map((r,i)=>i!==at?r:{...r,response:{...r.response,groupOne:r.response.groupOne.map(g=>({...g,duration:g.duration+1}))}});
    assert.throws(()=>verifyReportFact(corpus(rows),claim("data.multi-tag")),/disagrees/);
    // A report that lagged would move seenUpToMs.
    const lag=base.findIndex(r=>r.case==="lag.create.detailed");
    const stale=[...base.slice(0,lag),{...base[lag],afterMs:0,response:{...base[lag].response,timeentries:[]}},
        {...base[lag],afterMs:700},...base.slice(lag+1)];
    assert.throws(()=>verifyReportFact(corpus(stale),claim("data.lag")),/disagrees|deciding/);
});
