import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { lackedRole } from "./lacked-roles.mjs";
import { recorded, refusalIndex } from "./measured-refusals.mjs";

const root = new URL("../../", import.meta.url);
const read = (file) => JSON.parse(readFileSync(new URL(file, root), "utf8"));
const RECORDINGS = "spec/evidence/recordings/", OPERATIONS = "spec/model/operations/";
/** The file and the role of the row that a source such as `file.json#/rows/3` names. */
const cited = (source) => {
    const [file, row] = source.split(/#\/?rows\//), recording = read(file);
    return [file, recording.rows[Number(row)].role ?? recording.context?.role];
};
const claims = readdirSync(new URL(OPERATIONS, root)).flatMap((name) => Object.values(read(OPERATIONS + name).claims ?? {}).flat());
const rowsOf = (claim) => claim.evidence?.flatMap(({ rows = [] }) => rows) ?? [];

test("no claim about a role rests on a row whose key lacked that role", () => {
    assert.ok(claims.flatMap(rowsOf).length > 1000);
    assert.deepEqual(claims.flatMap((claim) => rowsOf(claim).filter((row) => lackedRole(row.split("#")[0], claim.context?.role)).map((row) => claim.id + " " + row)), []);
});

test("the recordings of a project manager that took the place of those rows show the role in the roster", () => {
    const files = ["live-project-manager.json", "reads-project-manager-paging.json"].map((name) => RECORDINGS + name);
    const resting = claims.filter((claim) => claim.context?.role === "project_manager" && rowsOf(claim).some((row) => files.includes(row.split("#")[0])));
    assert.ok(resting.length > 120, String(resting.length));
    for (const { context, rows } of files.map(read)) {
        const { before, during, plan, after } = context.roleProof.project_manager;
        assert.deepEqual([before, during.map(({ role, entities }) => [role, entities.length]), plan, after], [[], [["PROJECT_MANAGER", 1]], 200, []]);
        assert.ok(rows.some(({ role }) => role === "project_manager"));
    }
});

test("no module of the twin names a recording whose only key lacked its role", () => {
    const names = readdirSync(new URL(RECORDINGS, root)).filter((name) => lackedRole(RECORDINGS + name, read(RECORDINGS + name).context?.role));
    assert.ok(names.length >= 2, String(names));
    const modules = readdirSync(new URL("testkit/", root)).filter((name) => name.endsWith(".mjs"));
    assert.deepEqual(modules.filter((module) => names.some((name) => readFileSync(new URL("testkit/" + module, root), "utf8").includes(name.replace(".json", "")))), []);
});

test("no recorded refusal that the twin cites is of a key that lacked its role", () => {
    const { files, rows } = refusalIndex(recorded());
    assert.deepEqual(Object.entries(rows).filter(([, [file, row]]) => lackedRole(...cited(files[file] + "#/rows/" + row))).map(([refusal]) => refusal), []);
});

test("the twin cites no such row for the reads of a project manager", async () => {
    const twin = createClockifyEmulator({ role: "project_manager", plan: "ENTERPRISE", rateLimit: false });
    const range = "?start=2023-01-01T00:00:00Z&end=2026-12-31T23:59:59Z", { projectId, id } = twin.state.tasks[0], policy = twin.state.policies[0]?.id;
    const sources = [];
    for (const path of ["/entities/created" + range + "&type=PROJECTS", "/holidays", "/holidays/in-period" + range + "&assigned-to=" + twin.userId, "/time-off/policies",
        "/time-off/policies/" + policy, "/time-off/balance/policy/" + policy, "/time-off/balance/user/" + twin.userId, "/projects/" + projectId + "/tasks",
        "/projects/" + projectId + "/tasks/" + id, "/scheduling/assignments/all" + range]) {
        await twin.fetch("/workspaces/" + twin.workspaceId + path);
        sources.push([path, twin.requests.at(-1).source]);
    }
    await twin.close();
    assert.ok(sources.filter(([, source]) => source).length > 5, JSON.stringify(sources));
    assert.deepEqual(sources.filter(([, source]) => /#\/?rows\//.test(source ?? "") && lackedRole(...cited(source))), []);
});
