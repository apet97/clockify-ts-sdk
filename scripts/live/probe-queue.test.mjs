import assert from "node:assert/strict";
import test from "node:test";

import { askTwin, compared, queueAnswer, recordedForms, recordedRow } from "./probe-queue.mjs";
import { parseQuestions, runQuestions } from "./probe-run.mjs";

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

test("the file is refused before any request when a line is wrong", () => {
    const wrong = {
        "unknown operation": { id: "a", operation: "tags.read" },
        "holds no ID": { id: "a", operation: "tags.get", params: { tagId: id(1) } },
        "live rules forbid": { id: "a", operation: "workspaces.addUser", body: {} },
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

test("the twin answers the same file, and a different answer is named", async () => {
    const questions = parseQuestions(lines({ id: "mine", operation: "timeEntries.listForUser", needs: { early: "entry", late: { kind: "entry",
        body: { start: "2024-03-04T10:00:00Z", end: "2024-03-04T11:00:00Z" } } }, params: { userId: { user: "owner" } },
    query: { start: "2024-03-04T00:00:00Z", end: "2024-03-05T00:00:00Z" } }));
    const run = await askTwin(questions);
    const recorded = run.rows.map((row) => recordedRow(row));
    assert.deepEqual(compared(questions, recorded, run), [{ id: "mine", clockify: 200, differs: [] }]);
    recorded.at(-1).response.reverse();
    assert.deepEqual(compared(questions, recorded, run)[0].differs, ["lists [\"early\",\"late\"], twin [\"late\",\"early\"]"]);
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
