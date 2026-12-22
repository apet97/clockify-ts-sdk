// Test only: replaces fetch with a small workspace in a file, so that a test can end a live script in the middle of a
// run and count the records that stay. Load it with --import. FAKE_FILE names the file. FAKE_SIGNALS is a JSON object:
// the number of a request, counted from 1, and the signals that the process gets when it sends that request. The key
// "after /tags" stands for the request that follows a new record in that list.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

const timers = createRequire(import.meta.url)("node:timers/promises");
timers.setTimeout = async () => {};
syncBuiltinESMExports();

const file = process.env.FAKE_FILE, signals = JSON.parse(process.env.FAKE_SIGNALS ?? "{}");
const records = new Map(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
const user = "b".repeat(24);
let calls = 0, deleting = false, made = "";
// Clockify refuses a new record without this field. In the other lists it is the name.
const REQUIRED = { "/time-entries": "start", "/expenses": "amount", "/invoices": "number", "/scheduling/assignments/all": "projectId" };
// Requests that make no record.
const READS_BY_POST = /^\/(reports\/|invoices\/info$|time-off\/requests$|scheduling\/assignments\/.*totals$)/;

function send(name) {
    if (name === "SIGKILL") process.kill(process.pid, name);
    process.emit(name) || process.kill(process.pid, name);
}
globalThis.fetch = async (url, { method, body }) => {
    const { pathname, searchParams } = new URL(url), [, workspace, tail] = /\/workspaces\/([0-9a-f]+)(.*)$/.exec(pathname);
    for (const name of [...signals[++calls] ?? [], ...signals["after " + made] ?? []]) send(name);
    made = "";
    if (method === "DELETE" && !deleting) {
        deleting = true;
        for (const name of signals.cleanup ?? []) send(name);
    }
    if (tail === "") return Response.json({ id: workspace, featureSubscriptionType: "TRIAL", workspaceSettings: {} });
    if (tail === "/users") return Response.json([{ id: user, roles: [{ role: "WORKSPACE_OWN" }] }]);
    // The path that lists the records which this path makes, for example of /scheduling/assignments/{id}/copy.
    const list = tail.replace(/^\/user\/[0-9a-f]+/, "").replace(/(\/scheduling\/assignments\/).*$/, "$1all");
    const sent = { ...records.get(/([0-9a-f]{24})\/copy$/.exec(tail)?.[1]), ...typeof body === "string" ? JSON.parse(body) : Object.fromEntries(body ?? []) };
    let answer = null;
    if (method === "POST" && READS_BY_POST.test(tail)) {
        answer = {};
    } else if (method === "POST") {
        const named = [/\/([0-9a-f]{24})\//.exec(list)?.[1], sent.projectId, sent.clientId, sent.categoryId].filter(Boolean);
        if (sent[REQUIRED[list] ?? "name"] === undefined || named.some((id) => !records.has(id))) return Response.json({ message: "refused" }, { status: 400 });
        answer = { ...sent, id: (records.size + calls).toString(16).padStart(24, "a"), userId: user, projectName: records.get(sent.projectId)?.name, list };
        records.set(answer.id, answer);
        made = list;
    } else if (method === "GET") {
        answer = records.get(tail.split("/").pop()) ?? [...records.values()].filter((record) => record.list === list && (record.name ?? "").includes(searchParams.get("name") ?? ""));
    } else if (method === "DELETE") {
        // A project takes its tasks with it.
        for (const [id, record] of records) if (tail.endsWith("/" + id) || record.list.startsWith(tail + "/")) records.delete(id);
    }
    writeFileSync(file, JSON.stringify([...records]));
    return Response.json(answer);
};
