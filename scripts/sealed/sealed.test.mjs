import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { operationIndex } from "../emulator-agreement-recordings.mjs";
import { requestFor, runWalk } from "./live-walk.mjs";
import { scoreSet } from "./score.mjs";
import { ROLES, generateWalk } from "./walk.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const ROOT = "/workspaces/{workspaceId}";

// The generator.

test("a seed gives the same walk again, and another seed gives another walk", () => {
    const walk = generateWalk({ seed: "one", steps: 300 });
    assert.equal(walk.steps.length, 300);
    assert.deepEqual(generateWalk({ seed: "one", steps: 300 }), walk);
    assert.notDeepEqual(generateWalk({ seed: "two", steps: 300 }).steps, walk.steps);
});

test("the generator runs when it may read only itself, the YAML parser and the OpenAPI file", () => {
    // Node's permission model refuses every other file, so a read of testkit/, spec/model/ or spec/evidence/ fails here.
    const allow = ["scripts/sealed/walk.mjs", "node_modules/yaml/*", "spec/corrected/clockify.corrected.openapi.yaml"];
    const out = execFileSync(process.execPath, ["--permission", ...allow.map((path) => "--allow-fs-read=" + join(root, path)),
        "--input-type=module", "-e",
        'import { generateWalk } from "./scripts/sealed/walk.mjs"; console.log(generateWalk({ seed: "one", steps: 40 }).steps.length);'],
    { cwd: root, encoding: "utf8" });
    assert.equal(out.trim(), "40");
    const imports = [...readFileSync(join(root, "scripts/sealed/walk.mjs"), "utf8").matchAll(/^import .* from "([^"]+)";$/gm)].map((match) => match[1]);
    assert.deepEqual(imports, ["node:crypto", "node:fs", "yaml"]);
});

test("a walk stays inside its limits: five resources, five roles, the zz- prefix and dates in 2033", () => {
    const walk = generateWalk({ seed: "limits", steps: 1500 });
    const routes = new Set(["/clients", "/clients/{clientId}", "/projects", "/projects/{projectId}", "/projects/{projectId}/tasks",
        "/projects/{projectId}/tasks/{taskId}", "/tags", "/tags/{tagId}", "/time-entries", "/time-entries/{timeEntryId}", "/user/{userId}/time-entries"]);
    const seen = { roles: new Set(), methods: new Set(), refusals: 0 };
    const check = (value, key) => {
        if (Array.isArray(value)) return value.forEach((item) => check(item, key));
        if (value && typeof value === "object") {
            assert.ok(!["memberships", "userIds", "assigneeIds", "userGroupIds", "email", "ccEmails"].includes(key), "no field names a person");
            return Object.entries(value).forEach(([name, item]) => check(item, name));
        }
        if (["name", "description"].includes(key)) assert.ok(value.startsWith(walk.prefix), key + " carries the prefix");
        if (["start", "end"].includes(key)) assert.match(value, /^2033-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    };
    assert.match(walk.prefix, /^zz-sdk-test-[a-z0-9]+-$/);
    for (const step of walk.steps) {
        assert.ok(step.path.startsWith(ROOT) && routes.has(step.path.slice(ROOT.length)), step.path);
        assert.ok(ROLES.includes(step.role));
        check(step.body, "");
        check(step.query, "");
        // An entry is never made without a start: Clockify would start a timer at the present time.
        if (step.method === "POST" && step.path.endsWith("/time-entries")) assert.ok(step.body.start && step.body.description);
        // A list shows the walk's own records only.
        if (step.method === "GET" && /\/(clients|projects|tags|time-entries)$/.test(step.path)) assert.ok(step.scope.length > 0);
        seen.roles.add(step.role);
        seen.methods.add(step.method);
        if (step.intent.startsWith("refuse")) seen.refusals++;
    }
    assert.deepEqual([...seen.roles].sort(), [...ROLES].sort());
    assert.deepEqual([...seen.methods].sort(), ["DELETE", "GET", "PATCH", "POST", "PUT"]);
    assert.ok(seen.refusals > 50);
    for (const name of ["start", "end", "project", "task", "tags", "description", "in-progress", "page", "page-size"]) {
        assert.ok(walk.steps.some((step) => step.path.endsWith("/user/{userId}/time-entries") && Object.hasOwn(step.query, name)), name);
    }
});

// The recorder. A small workspace in memory stands in for Clockify.

const hex = (number) => number.toString(16).padStart(24, "a");
const USERS = { owner: hex(1), member: hex(2), admin: hex(3) };
const ROSTER = [{ id: USERS.owner, roles: [{ role: "WORKSPACE_OWN" }] }, { id: USERS.member, roles: [] },
    // The key named "admin" belongs to a user without that role.
    { id: USERS.admin, roles: [] }];

function workspace({ failAt } = {}) {
    const records = new Map(), sent = [];
    let ids = 100, recorded = 0;
    const answer = (status, data) => ({ status, data });
    function open() {
        const rows = [];
        const session = { recording: recorded++ === 0 };
        const call = (role) => async (method, tail, body) => {
            const [path, search = ""] = tail.split("?");
            const query = new URLSearchParams(search), parts = path.split("/").filter(Boolean);
            if (session.recording) {
                sent.push({ role, method, tail, body });
                if (sent.length === failAt) throw new Error("boom");
                rows.push({ role, method });
            }
            if (path === "") return answer(200, { id: hex(0) });
            if (path === "/users") return answer(200, ROSTER);
            if (path === "/custom-fields") return answer(200, []);
            const kind = parts[0] === "user" ? "time-entries" : parts[0], id = parts[0] === "user" ? undefined : parts[1];
            if (method === "POST") {
                const record = { ...body, id: hex(ids++), kind, ...(kind === "time-entries" && { userId: USERS[role] }) };
                records.set(record.id, record);
                return answer(201, record);
            }
            if (!id) {
                const text = query.get("name") ?? "";
                return answer(200, [...records.values()].filter((record) => record.kind === kind &&
                    (kind === "time-entries" ? record.userId === parts[1] : record.name.includes(text) && String(Boolean(record.archived)) === (query.get("archived") ?? "false"))));
            }
            if (!records.has(id)) return answer(404, { code: 404 });
            if (method === "GET") return answer(200, records.get(id));
            if (method === "PUT") return answer(200, Object.assign(records.get(id), body));
            if (kind === "projects" && !records.get(id).archived) return answer(400, { code: 501 });
            records.delete(id);
            return answer(204, null);
        };
        const as = (role) => ({ get: (tail) => call(role)("GET", tail), send: call(role) });
        return { ...as("owner"), as, mark() {}, cassette: () => ({ rows }) };
    }
    return { open, records, sent };
}
const step = (role, method, path, extra = {}) => ({ role, method, path: ROOT + path, params: {}, query: {}, intent: "test", ...extra });
const entry = (prefix, label) => ({ start: "2033-03-01T10:00:00Z", end: "2033-03-01T10:10:00Z", description: prefix + label });
const walkOf = (steps) => ({ prefix: "zz-sdk-test-fake-", window: { start: "2033-03-01T00:00:00Z", end: "2033-03-02T00:00:00Z" }, steps });
const KEYS = { owner: "k1", member: "k2" };

test("a walk names a record by the answer that made it, and skips a step whose record was never made", async () => {
    const live = workspace();
    const walk = walkOf([
        step("owner", "POST", "/tags", { body: { name: "zz-sdk-test-fake-tag" }, bind: "tag" }),
        step("member", "GET", "/tags/{tagId}", { params: { tagId: { ref: "tag" } } }),
        step("member", "GET", "/tags/{tagId}", { params: { tagId: { ref: "never-made" } } }),
        step("member", "PUT", "/time-entries/{timeEntryId}", { params: { timeEntryId: { ref: "never-made" } }, body: {} }),
    ]);
    const result = await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: live.open });
    const walked = live.sent.filter((call) => call.tail.startsWith("/tags"));
    assert.deepEqual(walked.map((call) => [call.role, call.method]), [["owner", "POST"], ["member", "GET"]]);
    assert.match(walked[1].tail, /^\/tags\/a+64$/);
    assert.equal(result.skipped.unbound, 2);
});

test("every record the walk made is removed, also when the run fails", async () => {
    for (const failAt of [undefined, 9]) {
        const live = workspace({ failAt });
        const prefix = "zz-sdk-test-fake-";
        const walk = walkOf([
            step("owner", "POST", "/clients", { body: { name: prefix + "client" } }),
            step("owner", "POST", "/projects", { body: { name: prefix + "project" } }),
            step("owner", "POST", "/tags", { body: { name: prefix + "tag" } }),
            step("owner", "POST", "/time-entries", { body: entry(prefix, "one") }),
            step("member", "POST", "/time-entries", { body: entry(prefix, "two") }),
            step("member", "GET", "/tags", { query: { name: prefix }, scope: ["name"] }),
        ]);
        const result = await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: live.open });
        assert.equal(result.stopped, failAt ? "boom" : undefined);
        assert.equal(live.records.size, 0);
        assert.equal(result.cleanup.left, 0);
        assert.equal(result.cleanup.deleted, failAt ? 4 : 5);
    }
});

test("a request is sent as the recording retains it", () => {
    const sent = requestFor(step("owner", "POST", "/projects", {
        body: { name: "zz-sdk-test-fake-project", color: "#a9673f", isPublic: true },
    }), { bound: new Map(), users: new Map() });
    assert.deepEqual(sent.body, { name: "zz-sdk-test-fake-project", isPublic: true });
    assert.deepEqual(sent.dropped, ["color"]);
    // A list that would lose the filter that confines it to the walk's records is not sent.
    const list = step("owner", "GET", "/clients", { query: { name: "not the prefix", "page-size": 5 }, scope: ["name"] });
    assert.deepEqual(requestFor(list, { bound: new Map(), users: new Map() }), { skip: "unscoped" });
});

test("a key whose user does not hold the role is left out with its rows", async () => {
    const live = workspace();
    const prefix = "zz-sdk-test-fake-";
    const walk = walkOf([
        step("owner", "POST", "/time-entries", { body: entry(prefix, "one") }),
        step("admin", "POST", "/time-entries", { body: entry(prefix, "two") }),
        step("admin", "GET", "/tags", { query: { name: prefix }, scope: ["name"] }),
    ]);
    const result = await runWalk({ walk, keys: { ...KEYS, admin: "k3" }, feature: "developer-walk", open: live.open });
    assert.deepEqual(result.roles, ["owner", "member"]);
    assert.match(result.excluded.admin, /does not hold/);
    assert.ok(result.run.rows.every((row) => row.role !== "admin"));
    assert.equal(result.skipped.role, 1);
    assert.equal(live.records.size, 0);
});

// The scorer.

const MARK = "zz-sdk-test-sealedmarker";
function sealedSet(folder, name = MARK + "-tag") {
    const base = JSON.parse(readFileSync(join(root, "spec/evidence/cassettes/elevation/developer-holidays-a-20261219171716553.json"), "utf8"));
    const [context] = base.rows;
    const ws = context.request.path, tag = "000000000000000000000777";
    const row = (role, method, path, tail, extra) => ({ ...context, operationId: undefined, role, method, path: ROOT + path, case: "walk",
        request: { path: ws + tail, query: {} }, response: null, ...extra });
    const run = { ...base, feature: "developer-walk", rows: [
        { ...context, case: "context" },
        row("owner", "POST", "/tags", "/tags", { request: { path: ws + "/tags", query: {}, body: { name } }, status: 201,
            response: { id: tag, name, workspaceId: ws.split("/")[2], archived: false } }),
        row("owner", "GET", "/tags/{tagId}", "/tags/" + tag, { status: 200, response: { id: tag, name, workspaceId: ws.split("/")[2], archived: false } }),
        // The answers of these two rows are invented: no twin gives this status or this code.
        row("owner", "GET", "/tags", "/tags", { request: { path: ws + "/tags", query: { name } }, status: 418, response: null }),
        row("member", "DELETE", "/tags/{tagId}", "/tags/" + tag, { status: 418, code: 90919, response: { code: 90919 } }),
    ] };
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "rows.json"), JSON.stringify(run, null, 2) + "\n");
    return tag;
}
const catalog = JSON.parse(readFileSync(join(root, "spec/surface/operation-parity.json"), "utf8"));
const agreement = JSON.parse(readFileSync(join(root, "spec/evidence/emulator-agreement.json"), "utf8"));
const scoring = (folder, scores) => scoreSet({ folder, scores, agreement, actionFor: operationIndex(catalog.operations) });

test("the scorer shows counts and no row content", async () => {
    const home = mkdtempSync(join(tmpdir(), "sealed-")), folder = join(home, "set-a"), scores = join(home, "scores.json");
    const id = sealedSet(folder);
    const shown = (await scoring(folder, scores)).join("\n") + readFileSync(scores, "utf8");
    assert.match(shown, /tags\.list +1 +0\/1 /);
    assert.match(shown, /tags\.delete +1 +0\/1 +0\/1 /);
    assert.match(shown, /all walk rows +4 +\d\/4 +0\/1 /);
    for (const secret of [MARK, id, "90919"]) assert.ok(!shown.toLowerCase().includes(secret), secret);
    // A set that cannot be read shows nothing of it either. A JSON error quotes the start of the text.
    writeFileSync(join(folder, "rows.json"), "zz-marked");
    const failed = spawnSync(process.execPath, ["scripts/sealed/score.mjs", folder], { cwd: root, encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /could not be scored/);
    assert.ok(!(failed.stdout + failed.stderr).includes("zz-marked"));
});

test("the first score of a set is its first contact, and a later score is a repeat", async () => {
    const home = mkdtempSync(join(tmpdir(), "sealed-")), folder = join(home, "set-a"), scores = join(home, "scores.json");
    sealedSet(folder);
    const first = await scoring(folder, scores);
    const stored = JSON.parse(readFileSync(scores, "utf8"));
    assert.match(first[0], /^FIRST CONTACT with set set-a/);
    assert.equal(stored.sets.length, 1);
    assert.match(stored.sets[0].sha256, /^[0-9a-f]{64}$/);
    assert.equal(stored.sets[0].repeats, 0);
    assert.equal(stored.sets[0].firstContact.totals.status.compared, 4);
    assert.deepEqual(stored.sets[0].inSample.byOperation["tags.create"].status, agreement.byAction["tags.create"].transport);

    const again = await scoring(folder, scores);
    const after = JSON.parse(readFileSync(scores, "utf8"));
    assert.match(again[0], /^REPEAT 1 of set set-a/);
    assert.deepEqual(after.sets, [{ ...stored.sets[0], repeats: 1 }]);

    // Other rows under a scored name are refused, and a retired set is not scored again.
    sealedSet(folder, MARK + "-other");
    await assert.rejects(scoring(folder, scores), /do not match/);
    sealedSet(folder);
    writeFileSync(scores, JSON.stringify({ ...after, sets: [{ ...after.sets[0], retired: true }] }));
    assert.match((await scoring(folder, scores))[0], /retired/);
    assert.equal(JSON.parse(readFileSync(scores, "utf8")).sets[0].repeats, 1);
});
