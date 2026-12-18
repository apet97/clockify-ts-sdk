import test from "node:test";
import assert from "node:assert/strict";
import { projection, project } from "./projection.mjs";
import { compare, projectedReply, shapeDifference } from "./score.mjs";
import { baselineSources } from "./sources.mjs";

test("modes are chosen before seeing the reply and do not take field names from it", () => {
    const context = { feature: "lists", cassette: "lists-readonly-20261218021147869.json" };
    const op = { operationId: "getWorkspaceProjects", request: { query: {} } };
    assert.deepEqual(project([{}, {}], 200, projection(context, op)).body, { length: 2 });
    const params = projection(context, { ...op, response: { start: null } });
    assert.deepEqual(params, projection(context, op));
    const invalid = project({ length: 2 }, 200, params);
    assert.equal(compare({status:200,response:{length:2}},
        {status:200,provenance:"observed",...invalid}).reason, "type");
    assert.equal(compare({status:200,response:"foo"},
        {status:200,provenance:"observed",body:"bar4"}).result, "matched");
    assert.equal(compare({status:200,response:{length:1}},
        {status:200,provenance:"observed",body:{length:2}}).reason, "array-length");
    assert.deepEqual(projectedReply({ totals: [{ entriesCount: 3 }] }, 200, {reports:true}).body,
        { totals: [{entriesCount:3}] });
    const workspaceSettings = { forceProjects: false, auditLogSettings: { auditEnabled: true } };
    assert.deepEqual(projectedReply({ workspaceSettings }, 200, {fullWorkspace:true}).body, {workspaceSettings});
});

test("probe fields come from actual data and a missing retained key remains a difference", () => {
    const mode = {operationId:"getInvoiceById"};
    const raw = { items: [{ order: 1, quantity: 2, unitPrice: 30, privateNote: "remove" }] };
    const { body, dropped } = project(raw, 200, mode);
    assert.deepEqual(body, { items: [{ order: 1, quantity: 2, unitPrice: 30 }] });
    assert.equal(dropped, 1);
    delete raw.items[0].unitPrice;
    assert.equal(shapeDifference(body, project(raw, 200, mode).body), "missing-key");
    assert.deepEqual(project([{timeInterval:{start:"a"}}], 200, {list:true,starts:true}).body, {starts:["a"]});
});

test("the recorder vocabulary retains every recorded shape, including probe-specific fields", () => {
    const inputs = baselineSources();
    for (const record of inputs.records.values()) {
        if (record.feature === "matrix") continue;
        const run = inputs.load(record);
        for (const [index, row] of run.rows.entries()) {
            const mode = projection(record, row, run.settings);
            if (row.response == null) continue;
            let raw = row.response;
            if (mode.list && row.status === 200) {
                raw = mode.starts ? raw.starts.map(start => ({ timeInterval: {start} }))
                    : Array.from({length:raw.length}, () => ({}));
            }
            const again = project(raw, row.status, mode);
            assert.equal(shapeDifference(row.response, again.body), undefined, record.cassette + "#" + index);
        }
    }
});
