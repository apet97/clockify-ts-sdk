import { readFileSync } from "node:fs";

import { describe, expect, it, onTestFinished } from "vitest";

import { type CassetteRow, createReplay } from "../../testkit/cassettes.mjs";
import { seedWorkspace } from "../../testkit/index.mjs";
import type { CapabilityEntity } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";

const roles = ["owner", "team_manager", "project_manager", "member"] as const;
const file = "capabilities-project-timers-20261213065831388.json";
const source = new URL("../../spec/evidence/cassettes/elevation/" + file, import.meta.url);
type Row = CassetteRow & { case: string; operationId: string };
type Create = { start: string; end?: string; projectId: string; taskId?: string; tagIds?: string[]; description: string };
const { rows } = JSON.parse(readFileSync(source, "utf8")) as { rows: Row[] };
const workspace = rows.find((row) => row.case === "workspace")!;
const workspaceId = workspace.request.path.split("/").at(-1)!;
const setup = (operation: string) => rows.find((row) => row.case === "setup" && row.operationId === operation)!.response;
const project = setup("createProject") as { id: string };
const task = setup("addTaskOnProject") as { id: string };
const tag = setup("postWorkspacesWorkspaceIdTags") as { id: string };
const create = "timeEntries.create";
const stop = "timeEntries.updateForUser";

describe("public project timers with optional tasks and tags", () => {
    it.each(roles)("compares the %s predictions with ten recorded responses using the original request links", async (role) => {
        const probes = rows.filter((row) => row.case === "probe" && row.role === role);
        const replay = createReplay({ schemaVersion: 1, rows: [workspace, ...probes] });
        const sdk = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
        const ws = (await sdk.workspace(workspaceId).withSettings(role)).withContext({ recordedSettings: "0.11" });
        const actor = rows.find((row) => row.case === "identity-entry" && row.role === role)!.response as { userId: string };
        expect(project).toMatchObject({ public: true, archived: false });
        expect(task).toMatchObject({ projectId: project.id, status: "ACTIVE" });
        expect(tag).toMatchObject({ workspaceId, archived: false });
        const running = new Map<string, Create>();
        const cases = new Set<string>();
        for (const row of probes) {
            // PATCH supplies only an end. Recover the links from the POST for this same entry.
            // Do not use the probe's capability annotation to construct the prediction.
            const receipt = row.response as { id: string; userId: string };
            const stopping = row.method === "PATCH";
            const body = stopping ? running.get(receipt.id)! : row.request.body as Create;
            expect(body.projectId).toBe(project.id);
            if (body.taskId) expect(body.taskId).toBe(task.id);
            if (body.tagIds) expect(body.tagIds).toEqual([tag.id]);
            const action = stopping ? stop : create;
            const entity: CapabilityEntity = {
                subject: "self", project: true, visibility: "public", archived: false, locked: false, approved: false,
                ...(body.taskId && { task: true, taskStatus: "ACTIVE" }),
                ...(body.tagIds && { tag: true }),
                ...(stopping ? { running: true } : { mode: body.end ? "manual" : "timer" }),
            };
            const forecast = ws.can(action, { entity });
            expect(row.status).toBe(stopping ? 200 : 201);
            expect(forecast).toMatchObject({ status: "supported", evidence: "observed" });
            if (!body.end) {
                expect(forecast.source).toContain(file);
                expect(ws.can(action, { entity: { ...entity, visibility: "private" } }).status).toBe("unknown");
                if (body.taskId) {
                    expect(ws.can(action, { entity: { ...entity, taskStatus: "DONE" } }).status).toBe("unknown");
                }
            } else {
                expect(body.tagIds).toEqual([tag.id]);
            }
            const result = stopping
                ? await ws.timeEntries.updateForUser({ userId: actor.userId, ...row.request.body as { end: string } })
                : await ws.timeEntries.create(body);
            expect(result).toMatchObject({ id: receipt.id, userId: actor.userId, projectId: project.id });
            if (stopping) running.delete(receipt.id);
            else if (!body.end) running.set(receipt.id, body);
            cases.add(JSON.stringify(entity));
        }
        expect(probes).toHaveLength(10);
        expect(cases.size).toBe(10);
        expect(running.size).toBe(0);
        replay.assertDone();
    });

    it.each(roles)("resolves a tagged %s timer and matches the same entry when stopping", async (role) => {
        const mock = seedWorkspace({ role, scenarios: ["archived"] });
        onTestFinished(() => mock.close());
        const client = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen(), retryPolicy: false });
        const ws = (await client.workspace(mock.workspaceId).withSettings(role)).withContext({ recordedSettings: "0.11", userId: mock.userId, region: "global" });
        const input = {
            project: mock.fixtures.projects.public.name, task: mock.fixtures.tasks.public.name,
            tags: [mock.fixtures.tag.name], description: "Public tagged timer",
        };
        const links = {
            projectId: mock.fixtures.projects.public.id, taskId: mock.fixtures.tasks.public.id, tagIds: [mock.fixtures.tag.id],
        };
        const started = await ws.work.start({ ...input, start: "2026-12-13T06:58:00Z" });
        expect(started.warnings).toEqual([]);
        expect(started.sent.input).toMatchObject(links);
        expect(started.returned).toMatchObject(links);
        // The current timer supplies IDs. Bind the project and task facts known at start.
        const active = ws.withContext({ entity: { visibility: "public", archived: false, taskStatus: "ACTIVE", approved: false } });
        const stopped = await active.work.stop({ end: "2026-12-13T06:59:00Z" });
        expect(stopped.warnings).toEqual([]);
        expect(stopped.resolved.timeEntryId).toBe(started.returned.id);
        expect(stopped.returned).toMatchObject({ ...links, id: started.returned.id, timeInterval: { duration: "PT1M" } });

        for (const linked of [false, true]) {
            const logged = await ws.work.log({
                project: input.project, tags: input.tags, ...(linked && { task: input.task }),
                description: "Tagged minute", duration: 60, start: "2026-12-03T10:00:00Z",
            });
            expect(logged.warnings).toEqual([]);
            expect(logged.returned).toMatchObject({
                projectId: links.projectId, taskId: linked ? links.taskId : null, tagIds: links.tagIds,
            });
        }
    });
});
