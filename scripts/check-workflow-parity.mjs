import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { loadWorkspaceCaller } from "@apet97/clockify115-sdk/workspace-access";
import { createClockifyEmulator } from "@apet97/clockify115-testkit/emulator";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = promisify(execFile);
const cliFile = join(root, "cli/dist/index.js");
const serverFile = join(root, "mcp/dist/index.js");
const work = await mkdtemp(join(tmpdir(), "clockify-workflows-"));

/** The built CLI and the built MCP server on one emulator. `close` ends both. */
async function connect(local) {
    const mcp = new Client({ name: "clockify-workflow-test", version: "1.0.0" });
    const close = async () => {
        try {
            await mcp.close();
        } finally {
            await local.close();
        }
    };
    try {
        const base = await local.listen();
        assert.match(base, /^http:\/\/127\.0\.0\.1:\d+\/api\/v1$/);
        const env = {
            HOME: work, USERPROFILE: work, XDG_CONFIG_HOME: work, PATH: process.env.PATH,
            CLOCKIFY_API_KEY: "local-fixture", CLOCKIFY_WORKSPACE_ID: local.workspaceId,
            CLOCKIFY_BASE_URL: base, CLOCKIFY_MCP_TOOLS: "full",
        };
        const cli = async (...args) => {
            const result = await run(process.execPath, [cliFile, "--json", ...args], {
                cwd: work, env, timeout: 20_000, maxBuffer: 2_000_000,
            });
            return JSON.parse(result.stdout);
        };
        const call = async (name, args) => {
            const reply = await mcp.callTool({ name, arguments: args });
            const value = reply.structuredContent;
            assert.equal(value?.ok, true, name + " failed: " + JSON.stringify(reply.content));
            return value;
        };
        await mcp.connect(new StdioClientTransport({
            command: process.execPath, args: [serverFile], cwd: work, env, stderr: "ignore",
        }));
        return { cli, call, close };
    } catch (error) {
        await close();
        throw error;
    }
}

/** A tool and a command each rename a task and delete it while it is active, so that they finish it first. */
async function deleteTasks(role, assigned) {
    const [projectId, member, boss] = ["c", "d", "e"].map(digit => digit.repeat(24)), taskIds = ["1", "2"].map(digit => digit.repeat(24)), assigneeIds = assigned ? [member] : [];
    const admin = { role: "WORKSPACE_ADMIN" }, owner = [admin, { role: "OWNER" }], held = { owner, admin: [admin], project_manager: [{ role: "PROJECT_MANAGER", entities: [{ id: projectId }] }] };
    const { workspaceId, userId } = createClockifyEmulator({ role });
    const person = (id, name, roles = []) => ({
        id, name, email: name + "@example.invalid", status: "ACTIVE", settings: { timeZone: "UTC", weekStart: "MONDAY" }, roles,
        memberships: [{ userId: id, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE" }],
    });
    const local = createClockifyEmulator({
        role, workspaceId, userId, rateLimit: false, seed: {
            users: [person(userId, "caller", held[role]), person(member, "member"), ...(role === "owner" ? [] : [person(boss, "boss", owner)])],
            projects: [{ id: projectId, name: "Roadmap", public: true, archived: false, billable: true, memberships: [userId, member].map(id => ({ userId: id, membershipStatus: "ACTIVE" })) }],
            tasks: taskIds.map(id => ({ id, projectId, name: "Draft " + id[0], status: "ACTIVE", billable: true, assigneeIds })),
        },
    });
    const { cli, call, close } = await connect(local);
    try {
        const remove = args => call("clockify_tasks_delete", args);
        const ways = {
            tool: [args => call("clockify_tasks_update", args), async args => remove({ ...args, confirm_token: (await remove({ ...args, dry_run: true })).data.confirm_token })],
            command: [args => cli("tasks", "update", args.projectId, args.taskId, "--name", args.name), args => cli("tasks", "delete", args.projectId, args.taskId)],
        };
        for (const [index, [way, [rename, end]]] of Object.entries(ways).entries()) {
            const taskId = taskIds[index], target = { projectId, taskId }, name = way + " " + role, task = () => local.state.tasks.find(row => row.id === taskId);
            const before = local.requests.length;
            await rename({ ...target, name });
            assert.deepEqual([task().name, task().status, task().assigneeIds], [name, "ACTIVE", assigneeIds]);
            await end(target);
            assert.equal(task(), undefined, name);
            assert.deepEqual(local.requests.slice(before).filter(row => row.method !== "GET").map(row => [row.action, row.status]),
                [["tasks.update", 200], ["tasks.update", 200], ["tasks.delete", 200]], name);
        }
    } finally {
        await close();
    }
}

try {
    // A project manager deletes a task with an assignee in no recording.
    for (const [role, assigned] of [["owner", false], ["owner", true], ["admin", false], ["admin", true], ["project_manager", false]]) await deleteTasks(role, assigned);
    const local = createClockifyEmulator({ role: "member", rateLimit: false }), { cli, call, close } = await connect(local);
    try {
        const client = createClockifyClient({ apiKey: "local-fixture", fetch: local.fetch, retryPolicy: false });
        const caller = await loadWorkspaceCaller(client, local.workspaceId);
        assert.equal(caller.context.role, "member");
        const ws = client.workspace(local.workspaceId).withContext(caller.context);
        for (const [action, status, evidence] of [
            ["projects.create", "supported", "observed"],
            ["invoices.list", "restricted", "observed"],
            ["tasks.delete", "restricted", "inferred"],
            ["auditLogReport.search", "restricted", "documented"],
            ["projects.get", "unknown", "none"],
        ]) {
            const sdk = ws.can(action);
            assert.equal(sdk.status, status, action);
            assert.equal(sdk.evidence, evidence, action);
            const terminal = await cli("can", action);
            const tool = (await call("clockify_can", { action })).data;
            assert.deepEqual(terminal, { action, ...sdk });
            assert.deepEqual(tool, sdk);
        }

        const project = { key: "public", action: "projects.create", body: { name: "Roadmap", isPublic: true } };
        const reordered = { ...project, body: { isPublic: true, name: "Roadmap" } };
        const direct = await ws.plan([project]);
        await writeFile(join(work, "project.json"), JSON.stringify([reordered]));
        assert.deepEqual(await cli("plan", "@project.json"), direct);
        const proposal = await call("clockify_plan_change", { changes: [project] });
        assert.equal(proposal.data.plan_id, direct.id);
        assert.deepEqual(await ws.plan([reordered]), direct);

        const changes = [{ key: "review", action: "tags.create", body: { name: "Review" } }];
        await writeFile(join(work, "changes.json"), JSON.stringify(changes));
        const planned = await ws.plan(changes);
        const terminal = await cli("plan", "@changes.json");
        const review = await call("clockify_plan_change", { changes });
        assert.deepEqual(terminal, planned);
        assert.equal(review.data.plan_id, planned.id);
        assert.deepEqual(review.data.counts, planned.counts);
        assert.equal(review.data.items[0].capability.status, "supported");
        const ready = await call("clockify_apply_plan", review.next[0].args);
        assert.ok(local.requests.every(r => r.method === "GET"));
        const result = await call("clockify_apply_plan", ready.next[0].args);
        assert.equal(result.data.complete, true);
        assert.equal(result.data.applied, 1);
        assert.equal(result.data.plan_id, planned.id);
        assert.equal(local.state.tags.filter(t => t.name === "Review").length, 1);

        const followup = await ws.plan([{ key: "archive", action: "tags.create", body: { name: "Archive" } }]);
        await writeFile(join(work, "reviewed.json"), JSON.stringify(followup));
        const apply = () => cli("apply", "@reviewed.json", "--budget", "1", "--journal", "review.sqlite");
        const saved = await apply();
        assert.equal(saved.planId, followup.id);
        assert.equal(saved.applied, 1);
        assert.equal(saved.complete, true);
        const resumed = await apply();
        assert.equal(resumed.complete, true);
        assert.equal(resumed.applied, 0);
        assert.equal(resumed.skipped, 1);
        assert.equal(local.state.tags.filter(t => t.name === "Archive").length, 1);
        assert.deepEqual(local.requests.filter(r => r.method !== "GET").map(r => [r.action, r.status]),
            [["tags.create", 201], ["tags.create", 201]]);
        console.info("SDK, CLI and MCP agreed on five complete decisions and two plans. Two local writes, no replayed mutation.\n" +
            "A tool and a command renamed, finished and deleted ten tasks.");
    } finally {
        await close();
    }
} finally {
    await rm(work, { recursive: true, force: true });
}
