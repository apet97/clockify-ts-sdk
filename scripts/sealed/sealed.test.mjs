import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { operationIndex } from "../emulator-agreement-recordings.mjs";
import { observe } from "../twin/seed.mjs";
import { cleanWalk, requestFor, runWalk } from "./live-walk.mjs";
import { replayWalk } from "./replay-walk.mjs";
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

test("the first half of a walk is the walk that recorded set 1", () => {
    // The digest comes from the generator that recorded set 1 (seed "one", 150 steps). A change here, or in the OpenAPI
    // file for these families, means that the subtotal of a new set no longer compares with set 1.
    const { steps } = generateWalk({ seed: "one", steps: 300 });
    assert.equal(createHash("sha256").update(JSON.stringify(steps.slice(0, 150))).digest("hex"),
        "b9c4569f195c84b8d6302c976d7a87dab04ddd9d183d00cd3646164a7f0e28d9");
    const core = /^\/workspaces\/\{workspaceId\}\/(clients|projects|tags|time-entries|user\/\{userId\}\/time-entries)(\/|$)/;
    assert.ok(steps.slice(0, 150).every((step) => core.test(step.path)));
});

test("a walk is, in its whole length, the walk that recorded set 2", () => {
    // The digests come from the generator and the OpenAPI file of set 2 (seed "one"). A field that a body gains, loses or
    // moves in that file changes every random value after it.
    for (const [steps, digest] of [[300, "6b1646d5faaafa82697ff4e501c76517197e31e0f878e62edd1aac1532596f09"],
        [1200, "e2a622465311cd986f80fac390af0807c44bfa8cd761fd54bacd068a3030f9eb"]]) {
        const walk = generateWalk({ seed: "one", steps });
        assert.ok(walk.steps.some((step) => step.body && step.path.includes("/shared-reports")));
        assert.equal(createHash("sha256").update(JSON.stringify(walk.steps)).digest("hex"), digest, steps + " steps");
    }
});

test("a walk stays inside its limits: the zz- prefix, dates in 2033, and nothing that reaches a person or the workspace", () => {
    const walk = generateWalk({ seed: "limits", steps: 4000 });
    const seen = { roles: new Set(), families: new Set(), refusals: 0 };
    const people = new Set(["memberships", "assigneeIds", "userGroupIds", "email", "ccEmails"]);
    const check = (value, key) => {
        if (Array.isArray(value)) return value.forEach((item) => check(item, key));
        if (value && typeof value === "object") {
            assert.ok(!people.has(key), "no field names a person");
            return Object.entries(value).forEach(([name, item]) => check(item, name));
        }
        assert.ok(!["required", "automaticTimeEntryCreation", "automaticAccrual"].includes(key), key + " acts on others");
        if (["name", "description", "number", "notes", "unit", "subject", "invoiceNumber", "allowedValues"].includes(key)) {
            assert.ok(value.startsWith(walk.prefix), key + " carries the prefix");
        }
        // Clockify adds an item of a type that the workspace has. Every workspace has these two.
        if (key === "itemType") assert.ok(["Service", "Product"].includes(value) || value.startsWith(walk.prefix));
        if (["start", "end", "date", "startDate", "endDate", "dueDate", "issuedDate", "paymentDate", "dateRangeStart", "dateRangeEnd"].includes(key)) {
            assert.match(value, /^2033-\d\d-\d\d(T\d\d:\d\d:\d\d(\.999)?Z)?$/);
        }
    };
    // The only writes outside these collections would change a user, a setting or another record.
    const writes = ["clients", "projects", "tags", "time-entries", "user/{userId}/time-entries", "custom-fields", "user-groups", "expenses",
        "invoices", "holidays", "time-off/policies", "scheduling/assignments", "shared-reports", "reports"];
    const readsByPost = new Set(["/invoices/info", "/time-off/requests"]);
    assert.match(walk.prefix, /^zz-sdk-test-[a-z0-9]+-$/);
    for (const step of walk.steps) {
        const path = step.path.slice(ROOT.length + 1);
        assert.ok(step.path.startsWith(ROOT + "/") && ROLES.includes(step.role), step.path);
        if (step.method !== "GET") assert.ok(readsByPost.has("/" + path) || writes.some((root) => path === root || path.startsWith(root + "/")), path);
        if (step.method !== "GET") assert.doesNotMatch(path, /publish|import|duplicate|-rate|requests\/|approval|groupId}\/users|memberships|template|invoiced/);
        if (path === "invoices/settings" || /^(webhooks|member-profile)/.test(path)) assert.equal(step.method, "GET");
        check(step.body, "");
        check(step.query, "");
        // An entry is never made without a start: Clockify would start a timer at the present time.
        if (step.method === "POST" && path === "time-entries") assert.ok(step.body.start && step.body.description);
        if (path.startsWith("shared-reports") && step.body) assert.equal(step.body.isPublic ?? false, false);
        if (path.startsWith("time-off/policies") && step.body?.approve) assert.equal(step.body.approve.requiresApproval, false);
        if (step.body?.users && step.body.users.ids) assert.ok(step.body.users.ids.every((item) => item.user));
        // A list shows the walk's own records only: a filter confines it, or the runner checks that the kind is empty.
        if (step.method === "GET" && /^(clients|projects|tags|user\/\{userId\}\/time-entries|custom-fields|user-groups|expenses|expenses\/categories|invoices|holidays|time-off\/policies|scheduling\/assignments\/all|shared-reports)$/.test(path)) {
            assert.ok(step.whole || step.scope.length > 0, path);
        }
        seen.roles.add(step.role);
        seen.families.add(path.split("/").slice(0, path.startsWith("expenses/categories") ? 2 : 1).join("/"));
        if (step.intent.startsWith("refuse")) seen.refusals++;
    }
    assert.deepEqual([...seen.roles].sort(), [...ROLES].sort());
    assert.deepEqual([...seen.families].sort(), ["clients", "custom-fields", "expenses", "expenses/categories", "holidays", "invoices", "member-profile",
        "projects", "reports", "scheduling", "shared-reports", "tags", "time-entries", "time-off", "user", "user-groups", "webhooks"]);
    assert.ok(seen.refusals > 100);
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

// `refuse` gives the status of a request that Clockify refuses.
// `loseAnswer` names the request that Clockify carries out, but whose answer never arrives.
function workspace({ failAt, broken, refuse, loseAnswer } = {}) {
    const records = new Map(), sent = [];
    let ids = 100, recorded = 0;
    const answer = (status, data) => ({ status, data });
    function open() {
        const rows = [];
        const session = { recording: recorded++ === 0 };
        let mark;
        const call = (role) => async (method, tail, body) => {
            const [path, search = ""] = tail.split("?");
            const query = new URLSearchParams(search), parts = path.split("/").filter(Boolean);
            if (session.recording) {
                sent.push({ role, method, tail, body, mark });
                if (sent.length === failAt) throw new Error("boom");
                rows.push({ role, method });
            }
            const refused = refuse?.(method, path);
            if (refused) return answer(refused, null);
            if (path === "") return answer(200, { id: hex(0) });
            if (path === "/users") return answer(200, ROSTER);
            const COLLECTIONS = ["expenses/categories", "time-off/policies", "scheduling/assignments/recurring", "scheduling/assignments/all"];
            // The answer of a copy is a new assignment. This one names no project, so only its ID can find it.
            const kind = parts[0] === "user" ? "time-entries" : path.endsWith("/copy") ? COLLECTIONS[2] : COLLECTIONS.find((name) => path.startsWith("/" + name))?.replace(/all$/, "recurring") ?? parts[0];
            const id = parts[0] === "user" ? undefined : path.split("/").slice(1 + kind.split("/").length)[0];
            if (broken === kind && method === "GET") return answer(500, null);
            if (kind === "expenses/categories" && path.endsWith("/status")) return answer(200, Object.assign(records.get(id), body));
            if (method === "POST") {
                const record = { ...body, id: hex(ids++), kind, ...(kind === "time-entries" && { userId: USERS[role] }),
                    ...(body.projectId && records.has(body.projectId) && { projectName: records.get(body.projectId).name }) };
                records.set(record.id, record);
                if (loseAnswer === path) throw new Error("terminated");
                return answer(201, record);
            }
            if (!id) {
                const text = kind.startsWith("scheduling") ? "" : query.get("name") ?? "";
                return answer(200, [...records.values()].filter((record) => record.kind === kind &&
                    (kind === "time-entries" ? record.userId === parts[1] : (record.name ?? "").includes(text) && String(Boolean(record.archived)) === (query.get("archived") ?? "false"))));
            }
            if (!records.has(id)) return answer(404, { code: 404 });
            if (method === "GET") return answer(200, records.get(id));
            if (method === "PUT" || method === "PATCH") return answer(200, Object.assign(records.get(id), body));
            if (["projects", "expenses/categories"].includes(kind) && !records.get(id).archived) return answer(400, { code: 501 });
            if (kind === "time-off/policies" && records.get(id).status !== "ARCHIVED") return answer(400, { code: 501 });
            records.delete(id);
            return answer(204, null);
        };
        const as = (role) => ({ get: (tail) => call(role)("GET", tail), send: call(role) });
        return { ...as("owner"), as, mark: (name) => { mark = name; }, cassette: () => ({ rows }) };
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

test("the records of the wider families are removed too, and a search that fails leaves the cleanup incomplete", async () => {
    const prefix = "zz-sdk-test-fake-", name = (label) => ({ name: prefix + label });
    const walk = walkOf([
        step("owner", "POST", "/projects", { body: name("project"), bind: "project" }),
        step("owner", "POST", "/expenses/categories", { body: name("category"), bind: "category" }),
        step("owner", "POST", "/expenses", { body: { notes: prefix + "notes", amount: 5 } }),
        step("owner", "POST", "/invoices", { body: { number: prefix + "number" } }),
        step("owner", "POST", "/holidays", { body: name("holiday") }),
        step("owner", "POST", "/time-off/policies", { body: name("policy") }),
        step("owner", "POST", "/scheduling/assignments/recurring", { body: { projectId: { ref: "project" } }, bind: "assignment" }),
        step("owner", "POST", "/scheduling/assignments/{assignmentId}/copy", { params: { assignmentId: { ref: "assignment" } }, body: { seriesUpdateOption: "THIS_ONE" } }),
        step("owner", "POST", "/shared-reports", { body: name("report") }),
        step("owner", "POST", "/user-groups", { body: name("group") }),
        step("owner", "POST", "/custom-fields", { body: name("field"), bind: "field" }),
        // This request takes the field from the project. The field itself stays, and the cleanup must remove it.
        step("owner", "DELETE", "/projects/{projectId}/custom-fields/{customFieldId}", { params: { projectId: { ref: "project" }, customFieldId: { ref: "field" } } }),
    ]);
    const live = workspace();
    const result = await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: live.open });
    assert.equal(live.records.size, 0);
    assert.equal(result.cleanup.left, 0);
    const blind = workspace({ broken: "holidays" });
    assert.ok((await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: blind.open })).cleanup.left > 0);
});

test("a record whose delete fails is left, also when it does not carry the walk's prefix", async () => {
    const kinds = ["holidays", "scheduling/assignments/recurring", "shared-reports", "user-groups", "expenses/categories", "custom-fields"];
    const cleanupOf = async (path, refuse) => {
        const live = workspace({ refuse });
        const walk = walkOf([step("member", "POST", "/" + path, { body: { note: "no name" }, intent: "refuse:missing-field" })]);
        const { cleanup } = await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: live.open });
        return { cleanup, records: live.records.size };
    };
    for (const kind of kinds) {
        assert.deepEqual(await cleanupOf(kind, (method) => method === "DELETE" && 500), { cleanup: { deleted: 0, left: 1 }, records: 1 }, kind);
    }
    // A read that fails does not show that the record is gone.
    assert.deepEqual(await cleanupOf("tags", (method, path) => (method === "DELETE" || /^\/tags\/./.test(path)) && 500),
        { cleanup: { deleted: 0, left: 1 }, records: 1 });
});

test("a record that Clockify removed by itself is not left, although its delete is refused", async () => {
    const live = workspace({ refuse: (method, path) => {
        if (method !== "DELETE" || !path.startsWith("/holidays/")) return undefined;
        live.records.delete(path.split("/")[2]);
        return 400;
    } });
    const walk = walkOf([step("owner", "POST", "/holidays", { body: { note: "no name" } })]);
    const { cleanup } = await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: live.open });
    assert.equal(cleanup.left, 0);
});

test("a record is removed when the answer to its create was lost before the walk knew the user", async () => {
    const prefix = "zz-sdk-test-fake-";
    for (const [role, path, body] of [["member", "/time-entries", entry(prefix, "one")], ["owner", "/expenses", { notes: prefix + "notes", amount: 5 }]]) {
        const walk = walkOf([step(role, "POST", path, { body })]);
        const live = workspace({ loseAnswer: path });
        const result = await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: live.open });
        assert.equal(result.stopped, "terminated");
        assert.deepEqual([result.cleanup, live.records.size], [{ deleted: 1, left: 0 }, 0], path);
        // Without the list of users nothing shows that no record is left.
        const blind = workspace({ loseAnswer: path, refuse: (method, tail) => tail === "/users" && 500 });
        assert.ok((await runWalk({ walk, keys: KEYS, feature: "developer-walk", open: blind.open })).cleanup.left > 0, path);
    }
});

test("a list without a filter is sent only when the workspace holds no other record of that kind", async () => {
    const list = step("member", "GET", "/invoices", { whole: true });
    const empty = workspace();
    await runWalk({ walk: walkOf([list]), keys: KEYS, feature: "developer-walk", open: empty.open });
    assert.deepEqual(empty.sent.filter((call) => call.tail === "/invoices").map((call) => call.role), ["owner", "member"]);
    const crowded = workspace();
    crowded.records.set(hex(90), { id: hex(90), kind: "invoices", number: "INV-1" });
    const result = await runWalk({ walk: walkOf([list]), keys: KEYS, feature: "developer-walk", open: crowded.open });
    assert.deepEqual(crowded.sent.filter((call) => call.tail === "/invoices").map((call) => call.role), ["owner"]);
    assert.equal(result.skipped.crowded, 1);
    assert.ok(crowded.records.has(hex(90)));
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

test("the entry of a role that is left out is gone before the next step, so no later report counts it", async () => {
    const entries = [];
    const live = workspace({ refuse: (method, path) => {
        if (path === "/clients") entries.push([...live.records.values()].filter((record) => record.kind === "time-entries").map((record) => record.userId));
    } });
    const prefix = "zz-sdk-test-fake-";
    const walk = walkOf([
        step("owner", "POST", "/time-entries", { body: entry(prefix, "one") }),
        step("admin", "POST", "/time-entries", { body: entry(prefix, "two") }),
        step("member", "GET", "/clients", { query: { name: prefix }, scope: ["name"] }),
    ]);
    const result = await runWalk({ walk, keys: { ...KEYS, admin: "k3" }, feature: "developer-walk", open: live.open });
    assert.deepEqual(entries[0], [USERS.owner]);
    assert.deepEqual(result.cleanup, { deleted: 2, left: 0 });
    assert.ok(live.sent.every((call) => call.method !== "DELETE"));
});

test("the walk reads the profile of each person as context, once the first entry has named the person", async () => {
    const live = workspace();
    const prefix = "zz-sdk-test-fake-";
    const walk = walkOf([
        step("owner", "POST", "/time-entries", { body: entry(prefix, "one") }),
        step("admin", "POST", "/time-entries", { body: entry(prefix, "two") }),
        step("member", "POST", "/time-entries", { body: entry(prefix, "three") }),
        step("member", "GET", "/member-profile/{userId}", { params: { userId: { user: "owner" } } }),
    ]);
    await runWalk({ walk, keys: { ...KEYS, admin: "k3" }, feature: "developer-walk", open: live.open });
    // The key named "admin" belongs to a user without that role, so the walk has no rows of that person.
    assert.deepEqual(live.sent.filter((call) => /profile|time-entries/.test(call.tail)).map((call) => [call.role, call.method, call.tail, call.mark]), [
        ["owner", "POST", "/time-entries", "walk"], ["owner", "GET", "/member-profile/" + USERS.owner, "context"],
        ["admin", "POST", "/time-entries", "walk"],
        ["member", "POST", "/time-entries", "walk"], ["owner", "GET", "/member-profile/" + USERS.member, "context"],
        ["member", "GET", "/member-profile/" + USERS.owner, "walk"],
    ]);
});

test("the walk reads the custom fields of people beside those of time entries, because the plain list leaves them out", async () => {
    // The public walk read only the plain list: a project shows fields that this list left out, and the list of people names exactly these.
    const { rows } = JSON.parse(readFileSync(join(root, "spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json"), "utf8"));
    const ids = (items) => items.map(({ customFieldId }) => customFieldId);
    const listed = new Set(rows[4].response.map((field) => field.id)), missing = ids(rows[181].response[0].customFields).filter((id) => !listed.has(id));
    assert.equal(missing.length, 8);
    assert.deepEqual(missing.sort(), [...new Set(rows[16].response.flatMap((user) => ids(user.customFields ?? [])))].sort());

    const live = workspace();
    await runWalk({ walk: walkOf([]), keys: KEYS, feature: "developer-walk", open: live.open });
    assert.deepEqual(live.sent.filter((call) => call.tail.startsWith("/custom-fields")).map((call) => [call.role, call.tail, call.mark]),
        [["owner", "/custom-fields", "context"], ["owner", "/custom-fields?entity-type=USER", "context"]]);
});

// The scripts, ended in the middle of a run. scripts/sealed/fake-clockify.mjs stands in for the network.

function script(home, args, signals) {
    const file = join(home, "workspace.json");
    const done = spawnSync(process.execPath, ["--import", "./scripts/sealed/fake-clockify.mjs", ...args], { cwd: root, encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, CLOCKIFY_OWNER_API_KEY: "fake-key", FAKE_FILE: file, FAKE_SIGNALS: JSON.stringify(signals) } });
    return { ...done, left: JSON.parse(readFileSync(file, "utf8")).length };
}

test("a closed terminal and a second interrupt do not stop the cleanup", () => {
    const home = mkdtempSync(join(tmpdir(), "sealed-")), seed = "ended-" + process.pid;
    const note = join(root, "output/walks", generateWalk({ seed, steps: 1 }).prefix + "walk.json");
    for (const args of [["scripts/sealed/record.mjs", "--out", join(home, "set"), "--steps", "60"], ["scripts/live/differential.mjs", "--seed", seed]]) {
        for (const first of ["SIGHUP", "SIGINT"]) {
            rmSync(join(home, "set"), { recursive: true, force: true });
            const done = script(home, args, { 20: [first], cleanup: [first, "SIGINT", "SIGTERM"] });
            assert.deepEqual([done.signal, done.status, done.left], [null, 1, 0], args[0] + " " + first + "\n" + done.stderr);
            assert.match(done.stdout, /cleanup complete: [1-9]\d* records deleted, 0 left/);
            assert.match(done.stderr, /the run stopped \(interrupted\)/);
        }
    }
    assert.ok(!existsSync(note), "the note of a clean run is removed");
});

test("the records of a run that was killed are deleted from its note", () => {
    const home = mkdtempSync(join(tmpdir(), "sealed-")), seed = "killed-" + process.pid;
    const note = join(root, "output/walks", generateWalk({ seed, steps: 1 }).prefix + "walk.json");
    const record = ["scripts/sealed/record.mjs", "--out", join(home, "set"), "--steps", "60"], compare = ["scripts/live/differential.mjs", "--seed", seed];
    // The last run dies with records of nearly every kind. Its newest one, an assignment, has no name of its own.
    for (const [file, args, at] of [[join(home, "set/walk.json"), record, "20"], [note, compare, "20"], [note, compare, "after /scheduling/assignments/all"]]) {
        const killed = script(home, args, { [at]: ["SIGKILL"] });
        assert.equal(killed.signal, "SIGKILL", at);
        assert.ok(killed.left > 0);
        const cleaned = script(home, ["scripts/sealed/clean.mjs", file], {});
        assert.deepEqual([cleaned.status, cleaned.left], [0, 0], cleaned.stderr);
        assert.match(cleaned.stdout, /^cleanup complete: [1-9]\d* records deleted, 0 left\n$/);
    }
    rmSync(note);
});

test("a cleanup from a note deletes the records of that walk only", async () => {
    const live = workspace(), prefix = "zz-sdk-test-fake-";
    for (const [id, name] of [[hex(90), prefix + "tag"], [hex(91), "zz-sdk-test-other-tag"], [hex(92), "Design"]]) live.records.set(id, { id, kind: "tags", name });
    assert.deepEqual(await cleanWalk({ walk: walkOf([]), keys: KEYS, open: live.open }), { deleted: 1, left: 0 });
    assert.deepEqual([...live.records.keys()], [hex(91), hex(92)]);
    // A prefix that is not the prefix of one walk would match other records.
    for (const wide of ["", "zz-sdk-test-", "zz-", undefined]) {
        await assert.rejects(cleanWalk({ walk: { ...walkOf([]), prefix: wide }, keys: KEYS, open: live.open }), /not_a_walk/);
    }
    assert.equal(live.records.size, 2);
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
        row("owner", "GET", "/webhooks/{webhookId}", "/webhooks/" + tag, { status: 418, response: null }),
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
    assert.match(shown, /all walk rows +5 +\d\/5 +0\/1 /);
    // Each family has its counts. The families of set 1 have a subtotal of their own, so two sets can be compared.
    assert.match(shown, /^family tags: rows 4, status \d\/4, code 0\/1, /m);
    assert.match(shown, /^family webhooks: rows 1, status 0\/1, code -, /m);
    assert.match(shown, /^families of set 1 \(clients, projects, tags, tasks, timeEntries\): rows 4, status \d\/4, code 0\/1, /m);
    assert.match(shown, /^other families: rows 1, status 0\/1, code -, /m);
    for (const secret of [MARK, id, "90919"]) assert.ok(!shown.toLowerCase().includes(secret), secret);
    // A set that cannot be read shows nothing of it either. A JSON error quotes the start of the text.
    writeFileSync(join(folder, "rows.json"), "zz-marked");
    const failed = spawnSync(process.execPath, ["scripts/sealed/score.mjs", folder], { cwd: root, encoding: "utf8" });
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /could not be scored/);
    assert.ok(!(failed.stdout + failed.stderr).includes("zz-marked"));
});

test("a result names the error code of the twin's own refusal beside the recorded one", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sealed-"));
    sealedSet(folder);
    const run = JSON.parse(readFileSync(join(folder, "rows.json"), "utf8"));
    const refused = (await replayWalk(run, operationIndex(catalog.operations))).find(({ operation }) => operation === "tags.delete");
    assert.deepEqual([refused.live, refused.twin], [{ status: 418, code: 90919 }, { status: 403, code: 501 }]);
});

test("the twin knows the week start of a person whose profile the walk read as context, and of nobody else", async () => {
    const folder = mkdtempSync(join(tmpdir(), "sealed-"));
    sealedSet(folder);
    const base = JSON.parse(readFileSync(join(folder, "rows.json"), "utf8")), [context] = base.rows;
    const ws = context.request.path, admin = "000000000000000000000778", other = "000000000000000000000779";
    const row = (role, method, path, tail, extra) => ({ ...context, operationId: undefined, role, method, path: ROOT + path, case: "walk", request: { path: ws + tail, query: {} }, ...extra });
    const entryOf = (role, userId, id) => row(role, "POST", "/time-entries", "/time-entries", { status: 201, response: { id, userId },
        request: { path: ws + "/time-entries", query: {}, body: { start: "2033-03-01T10:00:00Z", end: "2033-03-01T10:10:00Z" } } });
    const read = (role, userId, extra) => row(role, "GET", "/member-profile/{userId}", "/member-profile/" + userId, { status: 200, response: { name: "Example", weekStart: "SUNDAY" }, ...extra });
    const run = { ...base, rows: [context, entryOf("admin", admin, "000000000000000000000780"), read("owner", admin, { case: "context" }),
        entryOf("member", other, "000000000000000000000781"), read("admin", admin), read("admin", other)] };
    const results = await replayWalk(run, operationIndex(catalog.operations));
    assert.deepEqual(results.filter(({ operation }) => operation === "memberProfiles.get").map(({ metrics }) => metrics), [{ status: true, fields: true }, { status: true, fields: false }]);
});

test("a recorded walk without such a row gives the seed that it always gave", () => {
    const { rows } = JSON.parse(readFileSync(join(root, "spec/evidence/cassettes/elevation/developer-walk-001-20261221210901542.json"), "utf8"));
    const actionFor = operationIndex(catalog.operations), context = rows.filter((row) => row.case === "context");
    assert.deepEqual(context.map(actionFor), [...Array(4).fill("workspaces.get"), "customFields.listForWorkspace", "users.list"]);
    const local = { state: { customFields: [], memberProfiles: [], users: [] }, workspace: {} };
    for (const row of context) observe(local, row, actionFor(row), {}, (value) => value);
    const { hourlyRate, costRate, memberships } = context[1].response;
    assert.deepEqual(local, { state: { customFields: context[4].response, memberProfiles: [], users: [] }, workspace: JSON.parse(JSON.stringify({ hourlyRate, costRate, memberships })) });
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
    assert.equal(stored.sets[0].firstContact.totals.status.compared, 5);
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
