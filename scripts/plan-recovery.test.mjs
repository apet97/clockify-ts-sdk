import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { resolveMutation } from "@apet97/clockify115-sdk/plan";

import { openJournal } from "../examples/plan-journal.mjs";
import { createMockClockifyServer, MOCK_ROLE_FIXTURES } from "./mock-clockify-server.mjs";

const workspaceId = "000000000000000000000001";
const userId = "000000000000000000000002";
const count = 52;
const stopAt = 7;
const exitCode = { committed: 73, pending: 74 };
const changes = Array.from({ length: count }, (_, i) => {
    const key = `zz-sdk-test-recovery-${i}`;
    const time = (minute) => new Date(Date.UTC(2026, 0, 15, 8, minute)).toISOString();
    return {
        key, action: "timeEntries.create",
        body: {
            description: key, start: time(i), end: time(i + 1),
            projectId: MOCK_ROLE_FIXTURES.projects.public.id, taskId: MOCK_ROLE_FIXTURES.tasks.public.id,
        },
    };
});

function workspace(baseUrl, crash) {
    assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
    const scope = `${baseUrl}/workspaces/${workspaceId}`;
    let accepted = 0;
    const client = createClockifyClient({
        apiKey: "mock", baseUrl, maxRetries: 0,
        async fetch(input, init) {
            const request = new Request(input, init);
            assert.ok(request.url === scope || request.url.startsWith(`${scope}/`));
            const response = await fetch(request, { redirect: "error" });
            // The server has accepted the POST, but the SDK has not seen its response yet.
            if (crash === "pending" && request.method === "POST" && response.ok && ++accepted === stopAt) {
                process.exit(exitCode.pending);
            }
            return response;
        },
    });
    return client.workspace(workspaceId).withContext({ role: "owner", userId });
}

async function worker(baseUrl, dir, crash) {
    const ws = workspace(baseUrl, crash);
    const plan = await ws.plan(changes);
    await writeFile(join(dir, "plan.json"), JSON.stringify(plan), { flag: "wx", mode: 0o600 });
    const journal = openJournal(join(dir, "journal.sqlite"));
    await ws.apply(plan, {
        budget: count, journal,
        onProgress(item) {
            assert.equal(item.status, "applied");
            if (crash === "committed" && item.position === stopAt) process.exit(exitCode.committed);
        },
    });
    assert.fail("The worker should have exited without closing its database");
}

async function recover(t, crash) {
    const matrix = fileURLToPath(new URL("../spec/evidence/role-access-matrix.json", import.meta.url));
    const mock = createMockClockifyServer({ workspaceId, userId, roleProfile: { matrix, role: "owner", profile: "a" } });
    const dir = await mkdtemp(join(tmpdir(), "clockify-recovery-"));
    let journal;
    t.after(async () => {
        journal?.close();
        await mock.close();
        await rm(dir, { recursive: true, force: true });
    });
    const baseUrl = await mock.listen();
    const posts = () => mock.requests.filter(({ method }) => method === "POST").length;

    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "--worker", baseUrl, dir, crash], {
        env: {}, cwd: dir, timeout: 30_000, stdio: ["ignore", "ignore", "pipe"],
    });
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const [code] = await once(child, "close");
    assert.equal(code, exitCode[crash], stderr);
    assert.equal(posts(), stopAt);

    const ws = workspace(baseUrl);
    const plan = JSON.parse(await readFile(join(dir, "plan.json"), "utf8"));
    journal = openJournal(join(dir, "journal.sqlite"));
    const resume = () => ws.apply(plan, { budget: count, journal });
    const interrupted = plan.items[stopAt - 1];
    assert.equal((await journal.read(interrupted.journalKey)).state, crash);
    if (crash === "pending") {
        const blocked = await resume();
        assert.equal(blocked.complete, false);
        assert.equal(blocked.skipped, stopAt - 1);
        const item = blocked.results.at(-1);
        assert.equal(item.status, "reconcile");
        assert.equal(item.journalKey, interrupted.journalKey);
        assert.equal(posts(), stopAt);

        // The worker is gone. Check the unique entry against the saved change before recording a decision.
        const { description, projectId, start, end } = interrupted.change.body;
        const rows = await ws.timeEntries.listForUser({ userId, description, "page-size": 100 });
        const matches = rows.filter((row) => row.description === description && row.projectId === projectId &&
            row.timeInterval.start === start && row.timeInterval.end === end);
        assert.equal(matches.length, 1);
        await resolveMutation(journal, item.journalKey, item.record, { outcome: "applied", entityId: matches[0].id });
    }
    const result = await resume();
    assert.equal(result.complete, true);
    assert.equal(result.skipped, stopAt);
    assert.equal(result.applied, count - stopAt);
    assert.equal((await resume()).skipped, count);
    assert.equal(posts(), count);
    const entries = mock.state.entries.filter((row) => row.description.startsWith("zz-sdk-test-recovery-"));
    assert.deepEqual(entries.map((row) => row.description), changes.map((change) => change.key));
    assert.deepEqual(result.results.map((row) => row.entityId), entries.map((row) => row.id));
}

if (process.argv[2] === "--worker") {
    await worker(...process.argv.slice(3));
} else {
    test("a new process resumes after seven committed creates without duplicating entries", (t) => recover(t, "committed"));
    test("a lost POST response requires explicit reconciliation before continuing", (t) => recover(t, "pending"));
}
