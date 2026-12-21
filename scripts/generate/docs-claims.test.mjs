// The behaviour reference states a measured rule in the words of the model's claim.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { render } from "./stages/docs.mjs";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

test("a claim placeholder gives the sentence of an observed claim and refuses any other claim", () => {
    const claims = [{ id: "a.filter.start", label: "observed", statement: "The list keeps X." },
        { id: "a.filter.end", label: "unknown", statement: "No decisive control." },
        { id: "a.split", label: "observed", statement: "Either.", conflict: [{}, {}] }];
    assert.equal(render("- `start`: {{claim:a.filter.start}}\n", [], claims), "- `start`: The list keeps X.\n");
    assert.throws(() => render("{{claim:a.filter.end}}", [], claims), /template names a claim that is not observed: a\.filter\.end/);
    assert.throws(() => render("{{claim:a.split}}", [], claims), /not observed: a\.split/);
    assert.throws(() => render("{{claim:a.missing}}", [], claims), /template names unknown claim a\.missing/);
});

test("the page states the time-window rule of the entry list with the model's two sentences", () => {
    const op = JSON.parse(read("spec/model/operations/getWorkspacesWorkspaceIdUserUserIdTimeEntries.json"));
    const page = read("docs/api-behavior.md"), template = read("spec/model/templates/api-behavior.md.tmpl");
    for (const option of ["start", "end"]) {
        const claim = op.claims.effect.find(c => c.id === op.operationId + ".filter." + option);
        assert.equal(claim.label, "observed");
        assert.ok(template.includes("- `" + option + "`: {{claim:" + claim.id + "}}"), "the template takes the sentence from the model");
        assert.ok(page.includes("- `" + option + "`: " + claim.statement + "\n"), "the page shows the claim's sentence for " + option);
    }
});
