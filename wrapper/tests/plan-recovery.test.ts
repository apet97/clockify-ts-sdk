import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { describe, expect, it, onTestFinished } from "vitest";

import { createClockifyEmulator, type ClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { createClockifyLag } from "../lag.js";
import { createSQLitePlanJournal, describePlan, type WorkspaceChange, type WorkspacePlan } from "../plan.js";

const lag = createClockifyLag({ scale: 0 });
const entry = (description: string, projectId: string) => ({
    action: "timeEntries.create", key: "entry-" + description,
    body: { start: "2026-02-01T10:00:00Z", end: "2026-02-01T11:00:00Z", description, projectId },
}) as const;

function twin(fetch?: (local: ClockifyEmulator) => typeof globalThis.fetch) {
    const local = createClockifyEmulator({ rateLimit: false });
    const client = createClockifyClient({ apiKey: "offline", fetch: fetch ? fetch(local) : local.fetch, retryPolicy: false });
    const ws = client.workspace(local.workspaceId).withContext({ userId: local.userId });
    const writes = () => local.requests.filter((r) => r.method !== "GET");
    return { local, ws, writes };
}

/** Let the twin commit the first matching write, then lose the answer the way a client timeout does. */
function timeoutAfterCommit(action: string) {
    return (local: ClockifyEmulator): typeof globalThis.fetch => {
        let armed = true;
        return async (input, init) => {
            const response = await local.fetch(input, init);
            if (armed && local.requests.at(-1)?.action === action) {
                armed = false;
                throw new DOMException("The write deadline passed.", "TimeoutError");
            }
            return response;
        };
    };
}

const named = (rows: readonly { name?: unknown }[], name: string) => rows.filter((row) => row.name === name).length;

describe("approval text", () => {
    it("states exact effects, counting rate changes separately", async () => {
        const { local, ws, writes } = twin();
        const creates = Array.from({ length: 40 }, (_, i) => ({ action: "projects.create", key: `p${i}`, body: { name: `Project ${i}` } }) as const);
        const rates = local.state.projects.map((project, i) => ({
            action: "projects.update", key: `rate-${i}`, path: { projectId: String(project.id) }, patch: { hourlyRate: { amount: 9000 + i } },
        }) as const);
        const plan = await ws.plan([...creates, ...rates]);
        const text = describePlan(plan);
        expect(text.headline).toBe("This will create 40 projects and change 3 rates.");
        expect(text.lines[0]).toBe('Create project "Project 0"');
        expect(text.lines[40]).toBe(`Update project "Joined Project" (${local.state.projects[0]!.id}): hourlyRate none → {"amount":9000}`);
        expect(describePlan({ items: [] }).headline).toBe("This will change nothing.");
        expect(writes()).toEqual([]);
    });
});

describe("recovering uncertain writes in the twin", () => {
    it("resolves disconnects, a 5xx after commit and a timeout after commit by reading back, without resending", async () => {
        const { local, ws, writes } = twin(timeoutAfterCommit("timeEntries.create"));
        local.inject({ kind: "disconnect-after-write", operation: "projects.create", remaining: 1 });
        local.inject({ kind: "after-write", operation: "tags.update", status: 502, remaining: 1 });
        const open = local.state.projects[2];
        const changes: WorkspaceChange[] = [
            { action: "projects.create", key: "alpha", body: { name: "Alpha" } },
            { action: "projects.create", key: "beta", body: { name: "Beta" } },
            { action: "clients.create", key: "acme", body: { name: "Acme" } },
            { action: "tags.update", key: "rename", path: { tagId: local.fixtures.tag.id }, patch: { name: "Renamed" } },
            entry("billed work", String(open!.id)),
            { action: "timeEntries.delete", key: "drop", path: { timeEntryId: local.fixtures.entries.own.id } },
        ];
        const plan = await ws.plan(changes);
        const result = await ws.apply(plan, { budget: 6, lag, report: true });
        expect(result.complete).toBe(true);
        expect(result.results.map((r) => [r.key, r.status, r.resolution])).toEqual([
            ["alpha", "applied", "read-back"], ["beta", "applied", undefined], ["acme", "applied", undefined],
            ["rename", "applied", "read-back"], ["entry-billed work", "applied", "read-back"], ["drop", "applied", undefined],
        ]);
        expect(writes()).toHaveLength(6);
        expect(named(local.state.projects, "Alpha")).toBe(1);
        expect(local.state.entries.filter((row) => row.description === "billed work")).toHaveLength(1);
        expect(result.results[0]!.entityId).toBe(local.state.projects.find((row) => row.name === "Alpha")!.id);
        expect(result.report).toMatchObject({ converged: true, counts: { match: 6, drift: 0, missing: 0, notApplied: 0, unknown: 0 } });

        // A second apply is a no-op and the report still converges.
        const again = await ws.apply(plan, { budget: 6, lag, report: true });
        expect(again).toMatchObject({ complete: true, applied: 0, skipped: 6 });
        expect(writes()).toHaveLength(6);
        expect(again.report?.converged).toBe(true);
    });

    it("sends a create once more only after a settled search confirms the first attempt is absent", async () => {
        const { local, ws, writes } = twin();
        local.inject({ kind: "before-write", operation: "clients.create", status: 503, remaining: 1 });
        const plan = await ws.plan([{ action: "clients.create", key: "acme", body: { name: "Acme" } }]);
        const result = await ws.apply(plan, { budget: 1, lag, report: true });
        expect(result.results[0]).toMatchObject({ status: "applied" });
        expect(writes()).toHaveLength(2);
        expect(named(local.state.clients, "Acme")).toBe(1);
        expect(result.report?.items[0]).toMatchObject({ verdict: "match", applied: { state: "committed" } });
    });

    it("keeps an ambiguous match unresolved and never resends it", async () => {
        const { local, ws, writes } = twin();
        const projectId = String(local.state.projects[2]!.id);
        const twinEntry = entry("duplicate", projectId);
        await ws.timeEntries.create(twinEntry.body);
        local.inject({ kind: "disconnect-after-write", operation: "timeEntries.create", remaining: 1 });
        const plan = await ws.plan([twinEntry]);
        const result = await ws.apply(plan, { budget: 1, lag, report: true });
        expect(result.complete).toBe(false);
        expect(result.results[0]).toMatchObject({ status: "reconcile", reason: "More than one record matches this create." });
        expect(writes()).toHaveLength(2);
        expect((await ws.apply(plan, { budget: 1, lag })).results[0]?.status).toBe("reconcile");
        expect(writes()).toHaveLength(2);
        expect(result.report).toMatchObject({ converged: false, counts: { unknown: 1 } });
    });

    it("reports drift when Clockify no longer shows a committed value", async () => {
        const { local, ws } = twin();
        const plan = await ws.plan([{ action: "tags.update", key: "rename", path: { tagId: local.fixtures.tag.id }, patch: { name: "Ours" } }]);
        await ws.apply(plan, { budget: 1 });
        await ws.tags.update({ tagId: local.fixtures.tag.id, name: "Theirs", archived: false });
        const report = await ws.reconcile(plan);
        expect(report).toMatchObject({ converged: false, counts: { drift: 1 } });
        expect(report.items[0]).toMatchObject({ verdict: "drift", differences: ["name"], desired: { name: "Ours" } });
    });
});

const worker = fileURLToPath(new URL("./fixtures/plan-crash-worker.ts", import.meta.url));
const tsx = fileURLToPath(new URL("../../node_modules/tsx/dist/cli.mjs", import.meta.url));

async function body(request: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
}

/** Serve the twin over HTTP and SIGKILL the worker when it sends the nth project create. */
async function serve(local: ClockifyEmulator, kill: { nth: number; commit: boolean }) {
    let child: ChildProcess | undefined;
    let seen = 0;
    const server = createServer((req, res) => {
        void (async () => {
            const payload = await body(req);
            const headers = Object.fromEntries(Object.entries(req.headers).filter(([, v]) => typeof v === "string")) as Record<string, string>;
            const request = new Request(new URL(req.url!, "https://api.clockify.me"), {
                method: req.method!, headers, ...(payload.length > 0 && { body: new Uint8Array(payload) }),
            });
            const crash = req.method === "POST" && /\/projects$/u.test(req.url!) && ++seen === kill.nth;
            // Never answer the crashing request, so the worker cannot finalize before the signal lands.
            if (crash && !kill.commit) {
                child!.kill("SIGKILL");
                return;
            }
            const response = await local.fetch(request);
            if (crash) {
                child!.kill("SIGKILL");
                return;
            }
            res.writeHead(response.status, Object.fromEntries(response.headers));
            res.end(Buffer.from(await response.arrayBuffer()));
        })().catch(() => res.destroy());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    onTestFinished(() => new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => { resolve(); });
    }));
    return {
        baseUrl: `http://127.0.0.1:${port}/api/v1`,
        run(args: string[]) {
            child = spawn(process.execPath, [tsx, worker, ...args], { stdio: ["ignore", "pipe", "pipe"] });
            let output = "";
            child.stdout!.on("data", (chunk: Buffer) => { output += String(chunk); });
            child.stderr!.on("data", (chunk: Buffer) => { output += String(chunk); });
            return new Promise<{ signal: NodeJS.Signals | null; output: string }>((resolve) => {
                child!.on("exit", (_code, signal) => { resolve({ signal, output }); });
            });
        },
    };
}

describe("a worker killed at the commit boundary", () => {
    it.each([
        { commit: true, posts: 4 },
        { commit: false, posts: 4 },
    ])("resumes from the durable journal without duplicates or lost changes (write committed: $commit)", async ({ commit, posts }) => {
        const { local, ws, writes } = twin();
        const dir = mkdtempSync(join(tmpdir(), "plan-crash-"));
        onTestFinished(() => { rmSync(dir, { recursive: true, force: true }); });
        const changes: WorkspaceChange[] = [
            { action: "projects.create", key: "one", body: { name: "One" } },
            { action: "projects.create", key: "two", body: { name: "Two" } },
            { action: "projects.create", key: "three", body: { name: "Three" } },
            { action: "clients.create", key: "client", body: { name: "Client" } },
        ];
        const plan: WorkspacePlan = await ws.plan(changes);
        const planPath = join(dir, "plan.json");
        const journalPath = join(dir, "journal.sqlite");
        writeFileSync(planPath, JSON.stringify(plan));
        const remote = await serve(local, { nth: 2, commit });
        const exit = await remote.run([remote.baseUrl, local.workspaceId, local.userId, journalPath, planPath]);
        expect(exit.signal).toBe("SIGKILL");
        expect(named(local.state.projects, "One")).toBe(1);
        expect(named(local.state.projects, "Two")).toBe(commit ? 1 : 0);

        const db = new DatabaseSync(journalPath);
        onTestFinished(() => { db.close(); });
        const journal = createSQLitePlanJournal(db);
        const before = writes().length;
        const cautious = await ws.apply(plan, { budget: 4, journal, lag });
        expect(cautious.complete).toBe(false);
        expect(cautious.results.at(-1)).toMatchObject({ key: "two", status: "reconcile", record: { state: "pending" } });
        expect(writes()).toHaveLength(before);

        const resumed = await ws.apply(plan, { budget: 4, journal, lag, recoverPending: true, report: true });
        expect(resumed.complete).toBe(true);
        expect(resumed.results.map((r) => r.status)).toEqual(["skipped", "applied", "applied", "applied"]);
        expect(resumed.results[1]?.resolution).toBe(commit ? "read-back" : undefined);
        for (const name of ["One", "Two", "Three"]) expect(named(local.state.projects, name)).toBe(1);
        expect(named(local.state.clients, "Client")).toBe(1);
        expect(writes()).toHaveLength(posts);
        expect(resumed.report).toMatchObject({ converged: true, counts: { match: 4 } });
    });
});
