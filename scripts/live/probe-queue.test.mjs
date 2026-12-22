import assert from "node:assert/strict";
import test from "node:test";

import { askTwin, compared, queueAnswer, recordedForms, recordedRow } from "./probe-queue.mjs";
import { parseQuestions, patient, runQuestions } from "./probe-run.mjs";

const lines = (...questions) => questions.map((question) => JSON.stringify(question)).join("\n");
const id = (n) => String(n).padStart(24, "a");
const users = { owner: id(1), member: id(2) };

/** A transport that keeps records by path, as Clockify does: a create answers with an ID, a read of a deleted record 400. */
function workspace(refuse = () => undefined) {
    const held = new Map(), sent = [];
    let next = 100;
    const send = async (role, method, tail, body) => {
        sent.push([role, method, tail].join(" "));
        const refusal = refuse(role, method, tail, body);
        if (refusal) return refusal();
        const answer = (status, data) => ({ status, data, headers: new Headers() });
        if (method === "POST") {
            const record = { id: id(next++), ...body };
            held.set(tail + "/" + record.id, record);
            return answer(201, record);
        }
        if (method === "DELETE") return held.delete(tail) ? answer(204, null) : answer(400, { code: 501 });
        return held.has(tail) ? answer(200, held.get(tail)) : answer(400, { code: 501 });
    };
    return { send, held, sent };
}

test("a question makes the records it needs, asks with its role and removes them", async () => {
    const { send, held, sent } = workspace();
    const questions = parseQuestions(lines({ id: "tag", operation: "tags.get", role: "member", needs: { t: "tag" }, params: { tagId: { ref: "t" } } }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual(run.rows.map(({ part, answer }) => [part, answer.status, answer.data.name]), [["need", 201, "zz-probe-x-tag"], ["ask", 200, "zz-probe-x-tag"]]);
    assert.equal(sent[1], "member GET /tags/" + run.rows[0].answer.data.id);
    assert.deepEqual([held.size, run.left, run.removed], [0, [], 1]);
});

test("an entry template that a question makes is removed", async () => {
    const { send, held, sent } = workspace();
    const questions = parseQuestions(lines({ id: "plan", operation: "templateDeprecated.createMany", body: [{ name: { name: "plan" } }] }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual(sent.map((line) => line.replace(/a{5,}\d+/, "<id>")), ["owner POST /templates", "owner DELETE /templates/<id>", "owner GET /templates/<id>"]);
    assert.deepEqual([held.size, run.left, run.removed], [0, [], 1]);
});

test("a question that fails still removes its records and runs its after steps", async () => {
    const { send, held, sent } = workspace((role, method, tail) => method === "GET" && tail.startsWith("/clients/") && sent.length < 3 &&
        (() => { throw new Error("fetch failed"); }));
    const questions = parseQuestions(lines({ id: "client", operation: "clients.get", needs: { c: "client" }, params: { clientId: { ref: "c" } },
        after: [{ operation: "tags.list" }] }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual(run.failed.map((item) => item.reason), ["fetch failed"]);
    assert.ok(sent.includes("owner GET /tags"));
    assert.deepEqual([held.size, run.left], [0, []]);
});

test("a second record of a kind gets a name of its own", () => {
    const [one, two] = parseQuestions(lines({ id: "one", operation: "tags.list", needs: { t: "tag" } }, { id: "two", operation: "tags.list", needs: { t: "tag" } }));
    assert.deepEqual([one, two].map((question) => question.needs[0].body.name), [{ name: "tag" }, { name: "tag-2" }]);
});

test("a question of a role that no user holds is not asked, and the others are", async () => {
    const { send, sent } = workspace();
    const questions = parseQuestions(lines({ id: "manager", operation: "tags.list", role: "project_manager" }, { id: "owner", operation: "tags.list" }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual(run.failed, [{ question: "manager", reason: "no user holds the role project_manager" }]);
    assert.deepEqual(sent, ["owner GET /tags"]);
});

test("a record whose create lost its reply is found by its name and removed", async () => {
    const made = new Map();
    const send = async (role, method, tail) => {
        const answer = (status, data) => ({ status, data, headers: new Headers() });
        if (method === "POST") { made.set(id(7), "zz-probe-x-tag"); throw new Error("fetch failed"); }
        if (method === "DELETE") return made.delete(tail.split("/").at(-1)) ? answer(204, null) : answer(400, null);
        if (tail.startsWith("/tags?")) return answer(200, [{ id: id(6), name: "a real tag" }, ...[...made].map(([key, name]) => ({ id: key, name }))]);
        return answer(400, null);
    };
    const questions = parseQuestions(lines({ id: "lost", operation: "tags.create", body: { name: { name: "tag" } } }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual([made.size, run.removed, run.left], [0, 1, []]);
});

test("a change of a record that the run did not make is not sent", async () => {
    const { send, sent } = workspace((role, method, tail) => tail === "/tags" && method === "GET" &&
        (() => ({ status: 200, data: [{ id: id(9) }], headers: new Headers() })));
    const questions = parseQuestions(lines({ id: "foreign", operation: "tags.delete", params: { tagId: { ref: "all.0.id" } },
        before: [{ operation: "tags.list", bind: "all" }] }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.match(run.failed[0].reason, /did not make/);
    assert.deepEqual(sent, ["owner GET /tags"]);
});

test("records that a read by POST shows are not records of the run", async () => {
    const foreign = id(9), project = id(8), entries = [{ id: foreign, projectId: project }];
    const { send, sent } = workspace((role, method, tail) => (tail === "/time-entries/batch" || (method === "GET" && tail.startsWith("/user/"))) &&
        (() => ({ status: 200, data: entries, headers: new Headers() })));
    const list = { operation: "timeEntries.listForUser", params: { userId: { user: "owner" } }, bind: "all" };
    const questions = parseQuestions(lines(
        { id: "batch", operation: "timeEntries.delete", params: { timeEntryId: { ref: "all.0.id" } }, before: [list,
            { operation: "timeEntries.getMultipleTimeEntries", body: { timeEntryIds: [{ ref: "all.0.id" }] } }] },
        { id: "members", operation: "projects.setMembers", params: { projectId: { ref: "all.0.projectId" } }, body: { userIds: [{ user: "member" }], remove: true } },
        { id: "task", operation: "tasks.create", params: { projectId: { ref: "all.0.projectId" } }, body: { name: { name: "task" } } },
        { id: "body", operation: "tags.create", body: { name: { name: "tag" }, projectId: { ref: "all.0.projectId" } } }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual(run.failed.map((item) => item.question), ["batch", "members", "task", "body"]);
    for (const { reason } of run.failed) assert.match(reason, /did not make/);
    assert.deepEqual(sent, ["owner GET /user/" + users.owner + "/time-entries", "owner POST /time-entries/batch"]);
});

test("a write to a record of the run, and to its task, is sent", async () => {
    const { send, held } = workspace();
    const questions = parseQuestions(lines({ id: "task", operation: "tasks.delete", needs: { task: "task" },
        params: { projectId: { ref: "project" }, taskId: { ref: "task" } },
        before: [{ operation: "projects.setMembers", params: { projectId: { ref: "project" } }, body: { userIds: [{ user: "member" }] } }] }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual([run.failed, run.rows.at(-1).answer.status, run.left], [[], 204, []]);
    assert.equal([...held.keys()].filter((tail) => /^\/projects\/[^/]+$/.test(tail)).length, 0);
});

test("a timer that the run did not start is not stopped", async () => {
    const { send, sent } = workspace((role, method, tail, body) => method === "POST" && tail === "/time-entries" &&
        (() => ({ status: 201, data: { id: id(7), userId: users[role], timeInterval: { start: body.start, end: null } }, headers: new Headers() })));
    const stop = (name, more) => ({ id: name, operation: "timeEntries.updateForUser", params: { userId: { user: "owner" } }, body: { end: "2024-03-04T10:00:00Z" }, ...more });
    const questions = parseQuestions(lines(stop("foreign"),
        stop("own", { needs: { timer: { kind: "entry", body: { end: null } } } })));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual(run.failed, [{ question: "foreign", reason: "this write stops a timer that the run did not make" }]);
    assert.equal(sent.filter((line) => line.includes("PATCH")).length, 1);
});

test("a create without a zz- name is not sent", async () => {
    const { send, sent } = workspace();
    const questions = parseQuestions(lines({ id: "plain", operation: "tags.create", body: { name: "Holiday" } }, { id: "empty", operation: "tags.create", body: { name: " " } }));
    const run = await runQuestions({ questions, send, users, prefix: "zz-probe-x-" });
    assert.deepEqual(run.failed.map((item) => item.question), ["plain"]);
    assert.match(run.failed[0].reason, /starts with zz-/);
    // An empty name is a question about the refusal, so it is sent.
    assert.deepEqual(sent.filter((line) => line.includes("POST")), ["owner POST /tags"]);
});

test("a create that answers without an ID is found by its name, or counts as left", async () => {
    const answer = (status, data) => ({ status, data, headers: new Headers() });
    const ask = (question, shown) => {
        const held = new Map();
        const send = async (role, method, tail, body) => {
            if (method === "POST") { held.set(id(7), body); return answer(201, null); }
            if (method === "DELETE") return held.delete(tail.split("/").at(-1)) ? answer(204, null) : answer(400, null);
            return shown && tail.includes("?") ? answer(200, [...held].map(([key, record]) => ({ id: key, ...record }))) : answer(400, null);
        };
        return runQuestions({ questions: parseQuestions(lines({ id: "a", ...question })), send, users, prefix: "zz-probe-x-" });
    };
    const tag = { operation: "tags.create", body: { name: { name: "tag" } } };
    const outcome = ({ removed, left }) => [removed, left];
    assert.deepEqual(outcome(await ask(tag, true)), [1, []]);
    assert.deepEqual(outcome(await ask(tag, false)), [0, [{ kind: "tags", id: "unknown" }]]);
    // No list shows a time-off request or an assignment, and an entry without a description has no name of this run.
    assert.deepEqual(outcome(await ask({ operation: "scheduling.createRecurring", body: { userId: { user: "owner" } } }, true)), [0, [{ kind: "assignments", id: "unknown" }]]);
    assert.deepEqual(outcome(await ask({ operation: "timeEntries.create", body: { start: "2024-03-04T08:00:00Z" } }, true)), [0, [{ kind: "entries", id: "unknown" }]]);
});

test("a request over the rate limit is sent again, six times at most", async () => {
    const asked = [];
    const limited = (times) => patient(async (...args) => { asked.push(args); return { status: asked.length <= times ? 429 : 200 }; }, 0);
    assert.deepEqual(await limited(2)("owner", "GET", "/tags"), { status: 200 });
    assert.deepEqual(asked, Array(3).fill(["owner", "GET", "/tags"]));
    asked.length = 0;
    assert.deepEqual(await limited(99)("owner", "GET", "/tags"), { status: 429 });
    assert.equal(asked.length, 6);
});

test("the file is refused before any request when a line is wrong", () => {
    const wrong = {
        "unknown operation": { id: "a", operation: "tags.read" },
        "holds no ID": { id: "a", operation: "tags.get", params: { tagId: id(1) } },
        "live rules forbid": { id: "a", operation: "workspaces.addUser", body: {} },
        "live rules forbid this write": { id: "a", operation: "scheduling.publish", body: {} },
        "cannot remove a record that POST /scheduling": { id: "a", operation: "scheduling.copy", params: { assignmentId: { missing: 1 } }, body: {} },
        "cannot remove a record that POST /time-off": { id: "a", operation: "balanceAssignment.createBalanceAssignment", body: {} },
        "params.tagId is missing": { id: "a", operation: "tags.get" },
        "nothing binds t": { id: "a", operation: "tags.get", params: { tagId: { ref: "t" } } },
        "unknown key": { id: "a", operation: "tags.list", quer: {} },
        "unknown kind": { id: "a", operation: "tags.list", needs: { t: "tags" } },
    };
    for (const [message, question] of Object.entries(wrong)) assert.throws(() => parseQuestions(lines(question)), new RegExp(message));
    assert.throws(() => parseQuestions(lines({ id: "a", operation: "tags.list" }, { id: "a", operation: "tags.list" })), /two questions/);
});

test("a row keeps the question and hides free text, people and the text of other records", () => {
    const [step] = parseQuestions(lines({ id: "a", operation: "users.list", query: { status: "ALL" } }));
    const row = recordedRow({ question: "a", part: "ask", step, query: { status: "ALL" }, path: "/users",
        answer: { status: 200, headers: new Headers({ "Last-Page": "true" }), data: [{ id: id(3), name: "MARK", note: "private", status: "ACTIVE", kept: null }] } }, ["MARK"]);
    assert.deepEqual(row.response, [{ id: id(3), name: "redacted", note: "redacted", status: "ACTIVE", kept: null }]);
    assert.deepEqual([row.request.query, row.headers], [{ status: "ALL" }, { "last-page": "true" }]);
    const refused = recordedRow({ question: "a", part: "ask", step, query: {}, path: "/users",
        answer: { status: 403, headers: new Headers(), data: { code: 501, message: "User 'Mark Example' has no access" } } }, ["Mark Example"]);
    assert.deepEqual(refused.response, { code: 501, message: "User 'redacted' has no access" });
});

test("a later answer that differs after a write that the twin refused counts as unasked, and a message is compared without its run's prefix", () => {
    const questions = parseQuestions(lines({ id: "first", operation: "tags.list" }, { id: "write", operation: "tags.create", body: { name: { name: "tag" } } },
        { id: "second", operation: "tags.list" }, { id: "taken", operation: "tags.create", body: { name: { name: "tag" } } }));
    const steps = Object.fromEntries(questions.map((question) => [question.id, question]));
    const answered = (statuses, prefix) => ({ failed: [], rows: questions.map((question) => {
        const status = statuses[question.id], { method, path } = steps[question.id];
        const data = status === 501 ? { message: "not recorded" } : status === 400 ? { code: 501, message: prefix + "tag already exists." } : [];
        return { question: question.id, part: "ask", step: steps[question.id], query: {}, path, method, answer: { status, headers: new Headers(), data } };
    }) });
    const recorded = answered({ first: 200, write: 201, second: 200, taken: 400 }, "zz-probe-abc12-").rows.map((row) => recordedRow(row, []));
    const twin = (statuses) => compared(questions, recorded, answered({ first: 200, write: 201, second: 200, taken: 400, ...statuses }, "zz-probe-twin-"));
    assert.deepEqual(twin({}).map((result) => result.differs), [[], [], [], []]);
    assert.deepEqual(twin({ first: 403, second: 403 }).map((result) => result.differs.length), [1, 0, 1, 0]);
    const apart = twin({ first: 403, write: 501, second: 403 });
    assert.deepEqual(apart.map((result) => result.differs.length), [1, 1, 0, 0]);
    assert.deepEqual([apart[1].refused, apart[2].unasked], ["not recorded", "the twin refused a write before it, in the question write"]);
});

test("the twin answers the same file, and a different answer is named", async () => {
    const questions = parseQuestions(lines({ id: "mine", operation: "timeEntries.listForUser", needs: { early: "entry", late: { kind: "entry",
        body: { start: "2024-03-04T10:00:00Z", end: "2024-03-04T11:00:00Z" } } }, params: { userId: { user: "owner" } },
    query: { start: "2024-03-04T00:00:00Z", end: "2024-03-05T00:00:00Z" } }));
    const run = await askTwin(questions);
    const recorded = run.rows.map((row) => recordedRow(row));
    assert.deepEqual(compared(questions, recorded, run), [{ id: "mine", clockify: 200, differs: [] }]);
    recorded.at(-1).response.reverse();
    assert.deepEqual(compared(questions, recorded, run)[0].differs, ["lists [\"early\",\"late\"], twin [\"late\",\"early\"]"]);
    recorded.at(-1).response.reverse();
    const [late] = recorded.at(-1).response;
    late.description = null;
    delete late.timeInterval.duration;
    late.more = "a field that the twin does not send";
    assert.deepEqual(compared(questions, recorded, run)[0].differs, ["description is null only at Clockify", "Clockify sends no field timeInterval.duration"]);
});

test("a queue line names the recorded rows of its form, or gets a question to complete", () => {
    const line = { operation: "tags.update", method: "PUT", path: "/workspaces/{workspaceId}/tags/{tagId}", query: [], role: "member",
        body: { archived: "boolean", name: "string" }, parameter: "body.name", reason: "No recording." };
    const row = (role, body) => ({ method: "PUT", path: line.path, role, status: 403, request: { path: "", body } });
    const forms = recordedForms([["a.json", { rows: [row("member", { name: "x" }), row("owner", { name: "x", archived: true }), row("member", { archived: false, name: "y" })] }]]);
    assert.deepEqual(queueAnswer(line, forms), { lacks: "body.name: No recording.", rows: [{ row: "a.json#/rows/2", status: 403 }] });
    assert.deepEqual(queueAnswer({ ...line, role: "admin" }, forms).draft,
        { id: "?", operation: "tags.update", role: "admin", params: { tagId: "?" }, body: { archived: "?", name: "?" } });
});
