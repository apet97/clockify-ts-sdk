// The behaviour reference states a measured rule in the words of the model's claim.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { render } from "./stages/docs.mjs";
import { derivationPools, recordings } from "../model/recordings.mjs";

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

test("the page says of a short page before the last only what the list recordings show", () => {
    const rows = [...recordings().runs([...derivationPools, "measured"])].flatMap(({ run }) => run.rows)
        .filter(row => row.status === 200 && Array.isArray(row.response) && Number(row.request?.query?.["page-size"]) > 0)
        .map(row => ({ last: String(row.lastPage ?? row.headers?.["last-page"]), count: row.response.length + (row.dropped ?? 0),
            size: Number(row.request.query["page-size"]) }));
    const before = rows.filter(row => row.last === "false");
    assert.ok(before.length > 20);
    assert.deepEqual(before.filter(row => row.count !== row.size), [], "every list page before the last is full");
    assert.ok(rows.some(row => row.last === "true" && row.count === row.size), "a full last page is recorded");
    const page = read("docs/api-behavior.md").replace(/\s+/g, " ");
    assert.ok(!/short middle page both occur/.test(page));
    assert.match(page, /every list page with `Last-Page: false` is full/);
    assert.match(page, /No recording shows a short page before the last one/);
});

test("no text of the testkit gives a component token a time zone claim by default", () => {
    const { claims } = JSON.parse(read("spec/evidence/recordings/addon-token.json")).componentToken;
    assert.deepEqual(Object.keys(claims).filter(name => /zone/i.test(name)), [], "the recorded token has no such claim");
    const texts = ["docs/testkit.md", "docs/api-behavior.md", "testkit/README.md",
        ...readdirSync(new URL("../../testkit/", import.meta.url)).filter(name => name.endsWith(".d.mts")).map(name => "testkit/" + name)];
    for (const path of texts) assert.doesNotMatch(read(path), /default time ?zone claim/i, path);
});
