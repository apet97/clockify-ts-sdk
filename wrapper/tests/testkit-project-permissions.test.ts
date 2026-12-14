import { readFileSync } from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { type CassetteRow, createReplay } from "../../testkit/cassettes.mjs";
import { createClockifyClient } from "../create-client.js";

type Role = NonNullable<CassetteRow["role"]>;
type Read = CassetteRow & { case: string; path: string; entity?: { archived?: boolean } };
const roles = ["owner", "team_manager", "project_manager", "member"] as const;

function capture(name: string) {
    const path = new URL("../../spec/evidence/cassettes/elevation/capabilities-" + name + ".json", import.meta.url);
    const { rows } = JSON.parse(readFileSync(path, "utf8")) as { rows: Read[] };
    return rows.filter((row) => row.method === "GET");
}

const named = capture("crud-named-20261213052700462");
const publicProjects = capture("entities-public-active-20261213050304140");
const privateProjects = capture("entities-private-active-20261213051829832");
const publicDone = capture("entities-public-done-20261213050804072");
const privateDone = capture("entities-private-done-20261213052138505");

// Replay the raw settings and only this actor's observed GETs. A plan can reread the same
// record for another change, but even an attempted mutation must fail these tests.
async function fixture(rows: Read[], role: Role, archived = false) {
    const reads = rows.filter((r) => r.case === "workspace" ||
        (r.role === role && r.case === "probe" && r.entity?.archived === archived));
    const writes: string[] = [];
    onTestFinished(() => { expect(writes).toEqual([]); });
    const sdk = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            if (request.method !== "GET") writes.push(request.method);
            const path = new URL(request.url).pathname.slice("/api/v1".length);
            const row = reads.find((r) => r.request.path === path);
            if (!row) throw new Error("Unexpected read " + path);
            return createReplay({ schemaVersion: 1, rows: [row] }).fetch(request);
        },
    });
    const id = (key: string) => reads.find((r) => r.path.endsWith("{" + key + "}"))!.request.path.split("/").at(-1)!;
    const ws = (await sdk.workspace(id("workspaceId")).withSettings(role)).withContext({ recordedSettings: "0.11" });
    return { ws, id };
}

const body = { name: "Example" };
// Redacted GETs omit contact, assignment and estimate fields. Supply explicit replacements
// so the SDK can build safe PUTs without assuming any unobserved values.
const clientPatch = { ...body, address: "", email: "", note: "", ccEmails: [] };
const taskPatch = { ...body, assigneeIds: [], userGroupIds: [], budgetEstimate: 0, estimate: "PT0S" };
const supported = { status: "supported", evidence: "observed" };
const restricted = { status: "restricted", evidence: "observed" };
const unknown = { status: "unknown", evidence: "none" };

describe("planning against recorded client, tag, project and task permissions", () => {
    it.each(roles)("uses the %s observations for active and archived clients and tags", async (role) => {
        for (const archived of [false, true]) {
            const { ws, id } = await fixture(named, role, archived);
            const client = { clientId: id("clientId") };
            const tag = { tagId: id("tagId") };
            const edits = await ws.plan([
                { key: "new-client", action: "clients.create", body },
                { key: "new-tag", action: "tags.create", body },
                { key: "rename-client", action: "clients.update", path: client, patch: clientPatch },
                { key: "rename-tag", action: "tags.update", path: tag, patch: body },
            ]);
            const edit = role === "owner" ? supported : restricted;
            expect(edits.items.map((i) => i.capability)).toMatchObject([supported, supported, edit, edit]);
            const deletes = await ws.plan([
                { key: "new", action: "tags.create", body },
                { key: "client", action: "clients.delete", path: client },
                { key: "tag", action: "tags.delete", path: tag },
            ]);
            const allowed = role === "owner" && archived;
            expect(deletes.items.map((i) => i.capability)).toMatchObject([supported, allowed ? supported : restricted, edit]);
            if (role === "owner" && !archived) expect(deletes.items[1]?.restriction).toMatch(/active client/i);
            if (!allowed) {
                await expect(ws.apply(deletes, { budget: 3 })).rejects.toMatchObject({ code: "restricted", key: "client" });
            }
        }
    });

    it.each(roles)("uses management and the current public project and task state for %s", async (role) => {
        for (const archived of [false, true]) {
            const { ws, id } = await fixture(publicProjects, role, archived);
            const project = { projectId: id("projectId") };
            const task = { ...project, taskId: id("taskId") };
            const entity = { managed: role === "owner" };
            const edits = await ws.plan([
                { key: "new-project", action: "projects.create", body },
                { key: "public-project", action: "projects.create", body: { ...body, isPublic: true } },
                { key: "new-task", action: "tasks.create", path: project, body, entity },
                // Explicitly clear the client so a redacted clientId is never carried into the PUT.
                { key: "project", action: "projects.update", path: project, patch: { ...body, clientId: "" }, entity },
                { key: "task", action: "tasks.update", path: task, patch: taskPatch, entity },
            ]);
            expect(edits.items.map((i) => i.capability)).toMatchObject([
                unknown, supported, supported, role === "owner" ? supported : restricted, unknown,
            ]);
            // This older profile only measured explicit public creation. The
            // task GET omits estimates, so the patch also requests a budget.
            expect(edits.items[4]?.capability.reason).toMatch(/entity/);
            expect(ws.can("tasks.update", { entity: {
                ...entity, archived, visibility: "public", taskStatus: "ACTIVE",
            } })).toMatchObject(supported);

            // Stale caller hints must not override the project and task states returned by GET.
            const stale = { ...entity, archived: !archived };
            const create = { key: "new", action: "projects.create", body: { ...body, isPublic: true } } as const;
            const removeProject = { key: "project", action: "projects.delete", path: project, entity: stale } as const;
            const removeTask = { key: "task", action: "tasks.delete", path: task, entity: { ...stale, taskStatus: "DONE" } } as const;
            const deletes = await ws.plan([create, removeProject, removeTask]);
            const allowed = role === "owner" && archived;
            const projectDecision = allowed ? supported : restricted;
            expect(deletes.items.map((i) => i.capability)).toMatchObject([supported, projectDecision, unknown]);
            expect(deletes.items[2]?.restriction).toMatch(/earlier change deletes/i);
            expect(deletes.counts.restricted).toBe(allowed ? 1 : 2);
            if (role === "owner" && !archived) expect(deletes.items[1]?.restriction).toMatch(/active project/i);
            await expect(ws.apply(deletes, { budget: 3 })).rejects.toMatchObject({
                code: "restricted", key: allowed ? "task" : "project",
            });

            // With the parent still present the recorded active-task refusal applies.
            const childFirst = await ws.plan([create, removeTask, removeProject]);
            expect(childFirst.items.map((i) => i.capability)).toMatchObject([supported, restricted, projectDecision]);
            expect(childFirst.counts.restricted).toBe(allowed ? 1 : 2);
            if (role === "owner") expect(childFirst.items[1]?.restriction).toMatch(/active task/i);
            await expect(ws.apply(childFirst, { budget: 3 })).rejects.toMatchObject({ code: "restricted", key: "task" });
        }
    });

    it("does not infer management from role or private membership from management", async () => {
        for (const rows of [publicProjects, privateProjects]) {
            const { ws, id } = await fixture(rows, "owner");
            const projectId = id("projectId");
            const entity = rows === privateProjects ? { managed: true } : {};
            const plan = await ws.plan([
                { key: "project", action: "projects.delete", path: { projectId }, entity },
                { key: "task", action: "tasks.delete", path: { projectId, taskId: id("taskId") }, entity },
            ]);
            expect(plan.items.map((i) => i.capability)).toMatchObject([unknown, unknown]);
        }
    });

    it.each(["public", "private"])("distinguishes active and completed tasks on a managed %s project", async (visibility) => {
        // The DONE runs only read the task. Pair them with the corresponding active project
        // GET from the other capture, which uses the same projected owner project ID.
        const privateProject = visibility === "private";
        const active = privateProject ? privateProjects : publicProjects;
        const completed = privateProject ? privateDone : publicDone;
        const project = active.filter((r) => r.path.endsWith("/{projectId}"));
        for (const done of [false, true]) {
            const { ws, id } = await fixture(done ? [...completed, ...project] : active, "owner");
            const path = { projectId: id("projectId"), taskId: id("taskId") };
            const entity = { managed: true, ...(privateProject && { projectMember: true }) };
            const plan = await ws.plan([{ key: "remove", action: "tasks.delete", path, entity }]);
            expect(plan.items[0]?.capability).toMatchObject(done ? supported : restricted);
            expect(plan.counts.restricted).toBe(done ? 0 : 1);
        }
    });

    it.each(["member", "project_manager", "team_manager"] as const)("cannot plan past a private project read denied to %s", async (role) => {
        const { ws, id } = await fixture(privateProjects, role);
        const entity = { visibility: "private", archived: false, managed: false, projectMember: false } as const;
        expect(ws.can("projects.delete", { entity })).toMatchObject(restricted);
        const path = { projectId: id("projectId") };
        await expect(ws.plan([{ key: "delete", action: "projects.delete", path, entity }])).rejects.toMatchObject({ statusCode: 403 });
    });
});
