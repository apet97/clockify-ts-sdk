import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { resolveMutation, type ApplyResult, type WorkspaceChange, type WorkspacePlan } from "@apet97/clockify115-sdk/plan";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { main } from "../src/index.js";
import { planJournal } from "../src/plan-journal.js";
import * as stdin from "../src/stdin.js";

import { clientRecord, taskRecord } from "./records.js";

const workspaceId = "1".repeat(24);
const userId = "2".repeat(24);
const projectId = "3".repeat(24);
const target = "4".repeat(24);
const removed = "5".repeat(24);
const created = "6".repeat(24);
const start = "2026-01-06T10:00:00Z";
const end = "2026-01-06T11:00:00Z";
const create = (key: string) => ({ key, action: "tags.create", body: { name: key + "-private-name" } }) as const;
const rename = { key: "rename", action: "tags.update", path: { tagId: target }, patch: { name: "Revised" } } as const;
const settings = { automaticLock: null, lockTimeEntries: null };

let root: string;
let journal: string;
let stdout: string[];
let stderr: string[];

const realTimeout = globalThis.setTimeout;

beforeEach(() => {
    // The pauses before the search for an uncertain creation (5 s) and before a refused write goes out again (1 s) end at once.
    // The time limits of the requests are longer and stay.
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => realTimeout(run, ms > 5_000 ? ms : 0)) as typeof setTimeout);
    root = mkdtempSync(join(tmpdir(), "clk115-plan-"));
    journal = join(root, "changes.sqlite");
    vi.spyOn(console, "log").mockImplementation((line: string) => { stdout.push(line); });
    vi.spyOn(console, "error").mockImplementation((line: string) => { stderr.push(line); });
});
afterEach(() => {
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
});

function file(value: unknown, name = "input.json") {
    const path = join(root, name);
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    return "@" + path;
}

function session() {
    const reads: string[] = [];
    const writes: Array<{ method: string; path: string; body: unknown }> = [];
    const failures = new Map<number, Response>();
    const uncertain = new Set<string>();
    const state = {
        userId, workspaceId, plan: "PRO", settings: { ...settings } as Record<string, unknown>,
        hidden: false, owner: false, tagName: "Existing", invalidateAfterWrite: false, damageClaim: false,
    };
    function read(path: string) {
        reads.push(path);
        const workspaceId = state.workspaceId;
        if (path === "/user") return Response.json({ id: state.userId });
        if (path === "/workspaces/" + workspaceId) return Response.json({
            id: workspaceId, workspaceSettings: state.settings, featureSubscriptionType: state.plan,
        });
        if (path === "/workspaces/" + workspaceId + "/users") return state.hidden ? Response.json({}, { status: 403 })
            : Response.json([{ id: state.userId, roles: state.owner ? [{ role: "WORKSPACE_OWN" }] : [], status: "ACTIVE" }]);
        const parts = path.split("/");
        const id = parts.at(-1);
        const base = { id, workspaceId };
        switch (parts.at(-2)) {
            case "tags": return Response.json({ ...base, name: state.tagName, archived: id === removed });
            case "clients": return Response.json(clientRecord({ ...base, archived: id === removed }));
            case "projects": return Response.json({
                ...base, name: "Original", billable: true, public: true, archived: id === removed,
                color: "#aabbcc", note: "", clientId: "",
            });
            case "tasks": return Response.json(taskRecord({ ...base, projectId, status: id === removed ? "DONE" : "ACTIVE" }));
            case "time-entries": return Response.json({
                ...base, userId, timeInterval: { start, end }, description: "Original", billable: false,
                type: "REGULAR", isLocked: false, taskId: null, tagIds: null, projectId: null, customFieldValues: [],
            });
            default: throw new Error("Unexpected read " + path);
        }
    }
    const transport: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname.replace(/^\/api\/v1/, "");
        const { method } = request;
        // Searches for records that match a create. None match, and the search cannot tell whether
        // a create that got a failure reply landed, so that create stays unresolved.
        if (method === "GET" && /\/(?:tags|clients|projects|tasks|time-entries)$/u.test(path)) {
            const name = new URL(request.url).searchParams.get("name");
            return name !== null && uncertain.has(name) ? Response.json({}, { status: 400 }) : Response.json([]);
        }
        if (method === "GET") return read(path);
        const body = await request.text();
        writes.push({ method, path, body: body ? JSON.parse(body) : null });
        const name = (writes.at(-1)!.body as { name?: unknown } | null)?.name;
        if (method === "POST" && failures.has(writes.length) && typeof name === "string") uncertain.add(name);
        if (state.invalidateAfterWrite) state.tagName = "Changed concurrently";
        if (state.damageClaim) {
            const db = new DatabaseSync(journal);
            try {
                db.exec("UPDATE journal SET revision = revision + 1");
            } finally {
                db.close();
            }
        }
        return failures.get(writes.length) ?? (method === "DELETE" ? new Response(null, { status: 204 })
            : Response.json({ id: method === "POST" ? created : path.split("/").at(-1), workspaceId: state.workspaceId }));
    };
    const services = {
        loadConfig: () => ({ workspaceId: state.workspaceId }),
        buildClient: () => createClockifyClient({ apiKey: "offline", fetch: transport }),
    };
    async function run(...args: string[]) {
        stdout = [];
        stderr = [];
        const code = await main(["node", "clk115", ...args], services);
        return { code, out: stdout.join("\n"), err: stderr.join("\n") };
    }
    async function plan(changes: readonly WorkspaceChange[]): Promise<WorkspacePlan> {
        const { code, out, err } = await run("plan", file(changes));
        expect(code, err).toBe(0);
        return JSON.parse(out);
    }
    async function apply(plan: WorkspacePlan, budget = plan.counts.mutations, ...extra: string[]) {
        return run("--json", "apply", file(plan), "--budget", String(budget), "--journal", journal, ...extra);
    }
    return { state, reads, writes, failures, run, plan, apply };
}

describe("can", () => {
    it("shows the recorded case and trial normalization for a measured workspace profile", async () => {
        const { state, run } = session();
        const recording = new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url);
        const { rows } = JSON.parse(readFileSync(recording, "utf8")) as {
            rows: Array<{ role: string; operationId: string; response: { workspaceSettings: Record<string, unknown> } }>;
        };
        state.settings = rows.find(row => row.role === "member" && row.operationId === "getWorkspaceInfo")!.response.workspaceSettings;
        state.plan = "TRIAL";
        const result = await run("can", "projects.create", "--json");
        expect(result.code, result.err).toBe(0);
        expect(JSON.parse(result.out)).toMatchObject({
            status: "supported", evidence: "observed", source: expect.any(String),
            match: { plan: { supplied: "TRIAL", normalized: "PRO" }, recordedCase: expect.any(String) },
        });
        expect(result.out).not.toContain("workspaceSettings");
    });

    it("returns a documented feature exclusion without inventing a role when the roster is hidden", async () => {
        const { state, run, writes } = session();
        state.hidden = true;
        const response = await run("can", "auditLogReport.search", "--json");
        expect(response.code, response.err).toBe(0);
        expect(JSON.parse(response.out)).toMatchObject({
            action: "auditLogReport.search", status: "restricted", evidence: "documented",
            requiredPlan: "ENTERPRISE", reason: "plan_feature_unavailable", source: expect.any(String),
            match: { plan: { supplied: "PRO", normalized: "PRO" } },
        });
        expect(JSON.parse((await run("can", "projects.create", "--json")).out)).toMatchObject({ status: "unknown", evidence: "none" });
        expect(writes).toEqual([]);
    });

    it("accepts exact SDK entity facts from inline JSON, a file or stdin", async () => {
        const { run, writes } = session();
        const target = { subject: "other" };
        vi.spyOn(stdin, "readStdin").mockResolvedValue(JSON.stringify(target));
        for (const source of [JSON.stringify(target), file(target), "-"]) {
            const response = await run("can", "timeEntries.createForUser", "--entity", source, "--json");
            expect(response.code, response.err).toBe(0);
            expect(JSON.parse(response.out)).toMatchObject({
                status: "restricted", evidence: "inferred", reason: "role_permission_unavailable",
                source: expect.any(String), match: { corroboratingCase: expect.any(String) },
            });
        }
        expect((await run("can", "auditLogReport.search")).out).toContain("documented");
        expect(writes).toEqual([]);
    });
});

describe("plan and apply", () => {
    it("round trips every create, patch and deletion through the SDK, preserving fields and request order", async () => {
        const changes: WorkspaceChange[] = [
            create("tag"),
            { key: "client", action: "clients.create", body: { name: "Buyer" } },
            { key: "project", action: "projects.create", body: { name: "Launch" } },
            { key: "task", action: "tasks.create", path: { projectId }, body: { name: "Test" } },
            { key: "entry", action: "timeEntries.create", body: { start, end, description: "Build" } },
            rename,
            { key: "c-edit", action: "clients.update", path: { clientId: target }, patch: { name: "Client" } },
            { key: "p-edit", action: "projects.update", path: { projectId: target }, patch: { note: "Review" } },
            { key: "t-edit", action: "tasks.update", path: { projectId, taskId: target }, patch: { name: "Task" } },
            { key: "e-edit", action: "timeEntries.update", path: { timeEntryId: target }, patch: { description: "Corrected" } },
            { key: "tag-del", action: "tags.delete", path: { tagId: removed } },
            { key: "c-del", action: "clients.delete", path: { clientId: removed } },
            { key: "p-del", action: "projects.delete", path: { projectId: removed } },
            { key: "t-del", action: "tasks.delete", path: { projectId, taskId: removed } },
            { key: "e-del", action: "timeEntries.delete", path: { timeEntryId: removed } },
        ];
        const { state, plan, apply, writes } = session();
        state.owner = true;
        const reviewed = await plan(changes);
        expect(writes).toEqual([]);
        expect(reviewed).toMatchObject({
            workspaceId, userId, counts: { creates: 5, updates: 5, deletes: 5, mutations: 15, restricted: 0 },
        });
        expect(reviewed.items[7]).toMatchObject({
            before: { note: "" }, changed: ["note"], request: { body: { note: "Review", isPublic: true } },
        });
        const response = await apply(reviewed, 15);
        expect(response.code, response.err).toBe(0);
        expect(JSON.parse(response.out)).toMatchObject({ planId: reviewed.id, complete: true, applied: 15, skipped: 0 });
        expect(response.out).not.toContain("private-name");
        expect(writes.map(({ method, path }) => method + " " + path.replace("/workspaces/" + workspaceId + "/", ""))).toEqual([
            "POST tags", "POST clients", "POST projects", "POST projects/" + projectId + "/tasks", "POST time-entries",
            "PUT tags/" + target, "PUT clients/" + target, "PUT projects/" + target,
            "PUT projects/" + projectId + "/tasks/" + target, "PUT time-entries/" + target,
            "DELETE tags/" + removed, "DELETE clients/" + removed, "DELETE projects/" + removed,
            "DELETE projects/" + projectId + "/tasks/" + removed, "DELETE time-entries/" + removed,
        ]);
        expect(writes[7]?.body).toMatchObject({ note: "Review", isPublic: true, archived: false, billable: true });
        expect(writes[9]?.body).toMatchObject({ start, end, description: "Corrected", billable: false });
        expect(JSON.parse((await apply(reviewed)).out)).toMatchObject({ complete: true, applied: 0, skipped: 15 });
        expect(writes).toHaveLength(15);
    });

    it("reads changes and a reviewed plan from stdin and displays unchanged work with zero budget", async () => {
        const { run, writes } = session();
        const input = vi.spyOn(stdin, "readStdin").mockResolvedValue(JSON.stringify([{ ...rename, patch: { name: "Existing" } }]));
        const planned = await run("plan", "-");
        expect(JSON.parse(planned.out).counts).toMatchObject({ mutations: 0, unchanged: 1 });
        expect((await run("plan", "-", "--output", "table")).out).toContain("unchanged");
        input.mockResolvedValue(planned.out);
        const result = await run("apply", "-", "--budget", "0", "--journal", journal);
        expect(result.code, result.err).toBe(0);
        expect(result.out).toContain("unchanged");
        expect(writes).toEqual([]);
    });

    it("rejects the wrong actor, workspace, edited snapshot and insufficient budget before opening a journal", async () => {
        const { state, plan, apply, writes } = session();
        const reviewed = await plan([create("one")]);
        state.userId = "a".repeat(24);
        expect(JSON.parse((await apply(reviewed)).err)).toMatchObject({ code: "scope" });
        state.userId = userId;
        state.workspaceId = "b".repeat(24);
        expect(JSON.parse((await apply(reviewed)).err)).toMatchObject({ code: "scope" });
        state.workspaceId = workspaceId;
        expect(JSON.parse((await apply({ ...reviewed, id: "changed" })).err)).toMatchObject({ code: "invalid" });
        expect(JSON.parse((await apply(reviewed, 0)).err)).toMatchObject({ code: "budget" });
        expect(existsSync(journal)).toBe(false);
        expect(writes).toEqual([]);
    });

    it("blocks a known restriction even when preceded by another mutation", async () => {
        const { state, plan, apply, writes } = session();
        state.plan = "FREE";
        const reviewed = await plan([create("one"), { key: "p", action: "projects.create", body: { name: "Private", isPublic: false } }]);
        expect(reviewed.items[1]).toMatchObject({ capability: { status: "restricted", evidence: "documented" } });
        expect(JSON.parse((await apply(reviewed)).err)).toMatchObject({ code: "restricted" });
        expect(existsSync(journal)).toBe(false);
        expect(writes).toEqual([]);
    });

    it("rechecks current settings and refuses newly required descriptions", async () => {
        const { state, plan, apply, writes } = session();
        const reviewed = await plan([{ key: "entry", action: "timeEntries.create", body: { start, end } }]);
        expect(reviewed.counts.restricted).toBe(0);
        state.settings.forceDescription = true;
        expect(JSON.parse((await apply(reviewed)).err)).toMatchObject({ code: "restricted" });
        expect(writes).toEqual([]);
    });

    it("reports prior progress when a later update becomes stale during application", async () => {
        const { state, plan, apply, writes } = session();
        state.owner = true;
        const reviewed = await plan([create("first"), rename]);
        state.invalidateAfterWrite = true;
        const result = await apply(reviewed);
        expect(result.code).toBe(1);
        expect(JSON.parse(result.out)).toMatchObject({ complete: false, applied: 1, results: [{ status: "applied" }] });
        expect(JSON.parse(result.err)).toMatchObject({
            code: "stale", stage: "partially_applied", replaySafe: false, error: expect.stringContaining('"rename"'),
        });
        expect(writes).toHaveLength(1);
    });

    it("re-reads the same user's role and catches a lost grant before sending any change", async () => {
        const { state, plan, apply, writes } = session();
        state.owner = true;
        const reviewed = await plan([create("first"), rename]);
        expect(reviewed.counts.restricted).toBe(0);
        state.owner = false;
        const result = await apply(reviewed);
        expect(result.code).toBe(1);
        expect(JSON.parse(result.err)).toMatchObject({ code: "restricted" });
        expect(writes).toEqual([]);
    });
});

describe("durable progress", () => {
    it("keeps a create answered with 400 unresolved across a restart and never sends it again (AM-4)", async () => {
        const { plan, apply, writes, failures } = session();
        const reviewed = await plan([create("one")]);
        failures.set(1, Response.json({ message: "rejected" }, { status: 400 }));
        const first = await apply(reviewed);
        expect(JSON.parse(first.err)).toMatchObject({ stage: "dispatched_unknown", code: "reconcile", retryable: false });
        const second = await apply(reviewed);
        expect(second.code).toBe(1);
        expect(JSON.parse(second.err)).toMatchObject({ code: "reconcile", retryable: false, replaySafe: false });
        expect(writes).toHaveLength(1);
    });

    it("never tries a pending change left by a different process", async () => {
        const { plan, apply, writes } = session();
        const reviewed = await plan([create("unfinished")]);
        const { journalKey, fingerprint } = reviewed.items[0]!;
        const store = planJournal(journal);
        try {
            await store.compareAndSet(journalKey, undefined, { revision: 1, fingerprint, state: "pending" });
        } finally {
            store.close();
        }
        const response = await apply(reviewed);
        expect(response.code).toBe(1);
        expect(JSON.parse(response.out)).toMatchObject({
            complete: false, results: [{ journalKey, status: "reconcile", record: { state: "pending", revision: 1 } }],
        });
        expect(writes).toEqual([]);
    });

    it("reports an unsafe journal location as a failure before dispatch", async () => {
        const { plan, apply, writes } = session();
        journal = root;
        const response = await apply(await plan([create("one")]));
        expect(response.code).toBe(1);
        expect(JSON.parse(response.err)).toMatchObject({
            code: "storage", stage: "before_dispatch", replaySafe: false, error: expect.stringMatching(/private regular file/),
        });
        expect(writes).toEqual([]);
    });

    it("keeps a 400 reply unresolved on resume and never sends that create again (AM-4)", async () => {
        const { plan, apply, writes, failures } = session();
        const reviewed = await plan([create("first"), create("second"), create("third")]);
        failures.set(2, Response.json({ message: "private failure body" }, { status: 400 }));
        const first = await apply(reviewed);
        expect(first.code).toBe(1);
        expect(JSON.parse(first.out)).toMatchObject({
            complete: false, applied: 1, results: [{ status: "applied" }, { status: "reconcile", error: { status: 400 } }],
        });
        expect(first.out + first.err).not.toContain("private failure body");
        expect(JSON.parse(first.err)).toMatchObject({ code: "reconcile", retryable: false, replaySafe: false });
        const resumed = await apply(reviewed);
        expect(resumed.code).toBe(1);
        expect(JSON.parse(resumed.err)).toMatchObject({ code: "reconcile", retryable: false, replaySafe: false });
        expect(writes.map(({ body }) => body)).toEqual([
            { name: "first-private-name" }, { name: "second-private-name" },
        ]);
        expect(readFileSync(journal).includes("private-name")).toBe(false);
        if (process.platform !== "win32") expect(statSync(journal).mode & 0o777).toBe(0o600);
    });

    it("says which change Clockify refused, why, and how to go on without it", async () => {
        const { plan, apply, writes, failures } = session();
        const move = { key: "approved", action: "timeEntries.update", path: { timeEntryId: target }, patch: { description: "Revised" } } as const;
        const refusal = () => Response.json({ message: "Can't edit approved time entry.", code: 4005 }, { status: 403 });
        failures.set(1, refusal()).set(2, refusal());
        const { code, out, err } = await apply(await plan([move, create("next")]));
        expect(code).toBe(1);
        expect(JSON.parse(out)).toMatchObject({ complete: false, results: [{ status: "failed", error: { code: "entry_approved", status: 403 } }] });
        const report = JSON.parse(err) as { error: string; recovery: string };
        expect(report).toMatchObject({ code: "failed", stage: "dispatched_rejected", retryable: false, status: 403 });
        expect(report.error).toBe('Change "approved" was not applied (entry_approved).');
        expect(report.recovery).toMatch(/Withdraw the approval.*new plan without this change/su);
        expect(writes).toHaveLength(2);
    });

    it("names the answer to an update that a read cannot settle, because the record looks the same without it", async () => {
        const { state, plan, apply, writes, failures } = session();
        state.owner = true;
        failures.set(1, Response.json({ message: "private failure body" }, { status: 400 }));
        const { err } = await apply(await plan([{ ...rename, patch: { name: " Existing " } }]));
        expect(JSON.parse(err)).toMatchObject({
            code: "reconcile", status: 400, error: 'Change "rename" may already have applied (invalid_request).',
            recovery: expect.stringMatching(/^A read cannot show whether Clockify applied this update \(name\)/u),
        });
        expect(writes).toHaveLength(1);
    });

    it("never resends an uncertain creation, including after restart, until explicitly reconciled", async () => {
        const { plan, apply, writes, failures } = session();
        const reviewed = await plan([create("first"), create("second")]);
        failures.set(1, Response.json({ message: "untrusted API detail" }, { status: 503 }));
        const first = await apply(reviewed);
        expect(first.code).toBe(1);
        expect(first.out + first.err).not.toContain("untrusted API detail");
        const result: ApplyResult = JSON.parse(first.out);
        expect(result).toMatchObject({ complete: false, results: [{ status: "reconcile", error: { status: 503 } }] });
        const restart = await apply(reviewed);
        expect(restart.code).toBe(1);
        expect(JSON.parse(restart.err)).toMatchObject({ code: "reconcile", retryable: false, replaySafe: false });
        expect(writes).toHaveLength(1);
        const record = result.results[0]!;
        const store = planJournal(journal);
        try {
            await resolveMutation(store, record.journalKey, record.record!, { outcome: "applied", entityId: created });
        } finally {
            store.close();
        }
        const confirmed = await apply(reviewed);
        expect(JSON.parse(confirmed.out)).toMatchObject({ complete: true, skipped: 1, applied: 1 });
        expect(writes).toHaveLength(2);
    });

    it("says how the other changes go on after a creation that stays uncertain, and that way works", async () => {
        const { plan, apply, writes, failures } = session();
        failures.set(1, Response.json({}, { status: 400 }));
        const stopped = await apply(await plan([create("first"), create("second")]));
        expect(JSON.parse(stopped.err)).toMatchObject({
            code: "reconcile", error: 'Change "first" may already have applied (invalid_request).', recovery: expect.stringMatching(/^The search did not complete\. .*new plan without this change and with the same journal/u),
        });
        expect(JSON.parse((await apply(await plan([create("second")]))).out)).toMatchObject({ complete: true, applied: 1 });
        expect(writes).toHaveLength(2);
    });

    it("refuses a new payload with a previously committed key", async () => {
        const { plan, apply, writes } = session();
        const first = await plan([create("repeat")]);
        expect((await apply(first)).code).toBe(0);
        const different = await plan([{ ...create("repeat"), body: { name: "Different" } }]);
        const conflict = await apply(different);
        expect(conflict.code).toBe(1);
        expect(JSON.parse(conflict.err)).toMatchObject({ code: "fingerprint-mismatch", stage: "before_dispatch", replaySafe: false });
        expect(writes).toHaveLength(1);
    });

    it("names each changed row of a corrected file and says how to correct what was applied", async () => {
        const { state, plan, apply, writes } = session();
        state.owner = true;
        const rows = ["row-1", "row-2", "row-3", "row-4"].map(create);
        expect((await apply(await plan(rows.slice(0, 3)))).code).toBe(0);

        const corrected = rows.map((row, index) => (index === 0 || index === 2 ? { ...row, body: { name: `Corrected ${index}` } } : row));
        const refused = JSON.parse((await apply(await plan(corrected))).err);
        expect(refused.error).toBe('The journal has other content under the key of "row-1", "row-3".');
        expect(refused.recovery).toBe(`Already applied: "row-1" (${created}), "row-3" (${created}). Keep the journal, leave this out of the plan and correct the record with an update under a new key. A create under a new key makes a second record.`);

        const without = await apply(await plan([corrected[1]!, corrected[3]!, { ...rename, key: "row-1-corrected" }]));
        expect(without.code, without.err).toBe(0);
        expect(writes).toHaveLength(5);
    });

    it.each([
        ["failed", 'Not applied: "row". Use a new key.'],
        ["pending", 'Not known to be applied: "row". Compare it with Clockify and resolve its journal record before you go on.'],
    ] as const)("tells a changed row whose first version is %s what to do", async (state, recovery) => {
        const { plan, apply, writes } = session();
        const { journalKey, fingerprint } = (await plan([create("row")])).items[0]!;
        const store = planJournal(journal);
        try {
            await store.compareAndSet(journalKey, undefined, { revision: 1, fingerprint, state });
        } finally {
            store.close();
        }
        const refused = JSON.parse((await apply(await plan([{ ...create("row"), body: { name: "Corrected" } }]))).err);
        expect(refused).toMatchObject({ error: 'The journal has other content under the key of "row".', recovery });
        expect(writes).toEqual([]);
    });
});

describe("local validation", () => {
    it("rejects malformed input or options before looking up workspace data", async () => {
        const { run, reads, writes } = session();
        const source = file([create("test")], "valid.json");
        for (const args of [
            ["can", "not.an.operation"], ["can", "tags.create", "--entity", '{"notARealField":true}'],
            ["plan", "[]"], ["plan", file("string", "scalar.json")],
            ["plan", file([{ key: "bad", action: "users.delete" }], "bad.json")],
            ["apply", source, "--budget", "1", "--journal", journal],
            ["apply", source, "--journal", journal],
            ["apply", source, "--budget", "1"],
            ["apply", source, "--budget", "-1", "--journal", journal],
            ["apply", source, "--budget", "1e2", "--journal", journal],
            ["apply", source, "--budget", "1", "--journal", ":memory:"],
            ["apply", source, "--budget", "1", "--journal", journal, "--fields", "typo"],
        ]) {
            const result = await run(...args);
            expect(result.code, args.join(" ")).toBe(2);
        }
        expect(reads).toEqual([]);
        expect(writes).toEqual([]);
        expect(existsSync(journal)).toBe(false);
    });

    it("does not echo invalid JSON containing private details", async () => {
        const { run, reads } = session();
        vi.spyOn(stdin, "readStdin").mockResolvedValue("private details that should never appear");
        const result = await run("plan", "-");
        expect(result.code).toBe(2);
        expect(result.err).toContain("not valid JSON");
        expect(result.err).not.toContain("private details");
        expect(reads).toEqual([]);
    });
});
