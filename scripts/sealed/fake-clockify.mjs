// Test only: replaces fetch with a small workspace in a file, so that a test can end a live script in the middle of a
// run and count the records that stay. Load it with --import. FAKE_FILE names the file. FAKE_SIGNALS is a JSON object:
// the number of a request, counted from 1, and the signals that the process gets when it sends that request.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

const timers = createRequire(import.meta.url)("node:timers/promises");
timers.setTimeout = async () => {};
syncBuiltinESMExports();

const file = process.env.FAKE_FILE, signals = JSON.parse(process.env.FAKE_SIGNALS ?? "{}");
const records = new Map(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : []);
const user = "b".repeat(24);
let calls = 0, deleting = false;

function send(name) {
    if (name === "SIGKILL") process.kill(process.pid, name);
    process.emit(name) || process.kill(process.pid, name);
}
globalThis.fetch = async (url, { method, body }) => {
    const { pathname, searchParams } = new URL(url), [, workspace, tail] = /\/workspaces\/([0-9a-f]+)(.*)$/.exec(pathname);
    for (const name of signals[++calls] ?? []) send(name);
    if (method === "DELETE" && !deleting) {
        deleting = true;
        for (const name of signals.cleanup ?? []) send(name);
    }
    if (tail === "") return Response.json({ id: workspace, featureSubscriptionType: "TRIAL", workspaceSettings: {} });
    if (tail === "/users") return Response.json([{ id: user, roles: [{ role: "WORKSPACE_OWN" }] }]);
    const list = tail.replace(/^\/user\/[0-9a-f]+/, ""), sent = typeof body === "string" ? JSON.parse(body) : {};
    let answer = null;
    if (method === "POST") {
        answer = { ...sent, id: (records.size + calls).toString(16).padStart(24, "a"), userId: user, list };
        records.set(answer.id, answer);
    } else if (method === "GET") {
        answer = records.get(tail.split("/").pop()) ?? [...records.values()].filter((record) => record.list === list && (record.name ?? "").includes(searchParams.get("name") ?? ""));
    } else if (method === "DELETE") {
        // A project takes its tasks with it.
        for (const [id, record] of records) if (tail.endsWith("/" + id) || record.list.startsWith(tail + "/")) records.delete(id);
    }
    writeFileSync(file, JSON.stringify([...records]));
    return Response.json(answer);
};
