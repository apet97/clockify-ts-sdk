import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, expectTypeOf, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as fixtures, type MockClockifyServer } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { changeDiff, validateChange, type WorkspaceChange } from "../internal/plan-diff.js";
import { parseWorkspaceChanges, previousPlanValues } from "../plan.js";
import type { ClockifyApiClient } from "../src/index.js";
import { UnsafeUpdateError } from "../updates.js";

const matrix = fileURLToPath(new URL("../../spec/evidence/role-access-matrix.json", import.meta.url));
const projectId = fixtures.projects.joined.id;
const taskId = fixtures.tasks.joined.id;
const tagId = fixtures.tag.id;
const timeEntryId = fixtures.entries.own.id;
const start = "2026-03-14T09:00:00Z";
const end = "2026-03-14T10:00:00Z";
let mock: MockClockifyServer;
let client: ClockifyApiClient;

beforeEach(async () => {
    mock = createMockClockifyServer({ roleProfile: { matrix, role: "owner", now: "2026-03-15T12:00:00Z" } });
    client = createClockifyClient({ apiKey: "mock", environment: await mock.listen(), maxRetries: 0 });
});

afterEach(async () => {
    await mock.close();
    expect(mock.requests.every(({ method }) => method === "GET")).toBe(true);
});

function diff(change: WorkspaceChange) {
    return changeDiff(client, mock.workspaceId, change);
}

describe("planning workspace changes", () => {
    it("validates detached JSON batches before reading any record", () => {
        const input = [{ key: "e", action: "tags.update", path: { tagId }, patch: { name: "Red" } }];
        const parsed = parseWorkspaceChanges(input);
        input[0]!.patch.name = "Green";
        expect(parsed[0]).toMatchObject({ action: "tags.update", patch: { name: "Red" } });
        expect(() => parseWorkspaceChanges([input[0], { key: "cross", action: "tasks.delete", path: { taskId } }])).toThrow();
        expect(() => parseWorkspaceChanges({ changes: input })).toThrow(TypeError);
        expect(mock.requests).toHaveLength(0);
    });

    it("compares public visibility, interval and custom field edits without carrying response metadata", async () => {
        const change: WorkspaceChange = { key: "public", action: "projects.update", path: { projectId }, patch: { isPublic: true } };
        expect(previousPlanValues({ ...await diff(change), change })).toEqual({ isPublic: false });
        const customFieldId = "a".repeat(24);
        mock.state.entries[0]!.customFieldValues = [{ customFieldId, value: "old", sourceType: "TIMEENTRY", name: "Internal" }];
        const edit: WorkspaceChange = {
            key: "edit", action: "timeEntries.update", path: { timeEntryId },
            patch: { end: "2026-03-14T11:00:00Z", customFields: [{ customFieldId, value: "new" }] },
        };
        const old = previousPlanValues({ ...await diff(edit), change: edit });
        expect(old).toEqual({ end, customFields: [{ customFieldId, value: "old" }] });
        const create: WorkspaceChange = { key: "new", action: "tags.create", body: { name: "Review" } };
        expect(previousPlanValues({ ...await diff(create), change: create })).toEqual({});
    });

    it("types completed entries, task parents and patch-only updates", () => {
        type Base = { key: string };
        expectTypeOf<Base & { action: "timeEntries.create"; body: { start: string } }>().not.toMatchTypeOf<WorkspaceChange>();
        expectTypeOf<Base & { action: "tasks.create"; body: { name: string } }>().not.toMatchTypeOf<WorkspaceChange>();
        expectTypeOf<Base & { action: "tasks.delete"; path: { taskId: string } }>().not.toMatchTypeOf<WorkspaceChange>();
        expectTypeOf<Base & { action: "tags.update"; path: { tagId: string }; body: { name: string } }>().not.toMatchTypeOf<WorkspaceChange>();
    });

    it("prepares detached create requests without reading any resource", async () => {
        const tagIds = [tagId];
        const entry = await diff({
            key: "entry", action: "timeEntries.create", body: { start, end, tagIds }, entity: { subject: "self", mode: "manual" },
        });
        tagIds.push("a".repeat(24));
        expect(entry).toEqual({
            kind: "create", before: null, changed: ["start", "end", "tagIds"], request: { body: { start, end, tagIds: [tagId] } },
        });
        for (const action of ["projects.create", "tags.create", "clients.create"] as const) {
            await expect(diff({ key: action, action, body: { name: "Example" } })).resolves.toEqual({
                kind: "create", before: null, changed: ["name"], request: { body: { name: "Example" } },
            });
        }
        await expect(diff({ key: "task", action: "tasks.create", path: { projectId }, body: { name: "Example" } })).resolves.toMatchObject({
            kind: "create", request: { path: { projectId }, body: { name: "Example" } },
        });
        expect(mock.requests).toHaveLength(0);
    });

    it("keeps the manager relationship in the change journal and off the wire", async () => {
        const change = {
            key: "edit", action: "timeEntries.update", path: { timeEntryId }, patch: { description: "Updated" },
            entity: { subject: "other", managedUser: false },
        } as const;
        const saved: WorkspaceChange = JSON.parse(JSON.stringify(change));
        const plan = await diff(saved);
        expect(plan.request.body).toMatchObject({ description: "Updated" });
        expect(plan.request.body).not.toHaveProperty("managedUser");
        expect(saved.entity).toEqual(change.entity);
    });

    it("reports exactly the modified fields while preserving writable data for full replacements", async () => {
        const clientId = String(mock.state.clients[0]!.id);
        const project = await diff({
            key: "project", action: "projects.update", path: { projectId }, patch: { note: "New note", isPublic: false },
        });
        expect(project).toMatchObject({
            kind: "update", before: { id: projectId, public: false, note: "" }, changed: ["note"],
            request: { path: { projectId }, body: { note: "New note", isPublic: false, archived: false, clientId, billable: false } },
        });
        expect(project.request.body).not.toHaveProperty("public");
        expect(project.request.body).not.toHaveProperty("memberships");
        await expect(diff({ key: "client", action: "clients.update", path: { clientId }, patch: { archived: true } })).resolves.toMatchObject({
            kind: "update", changed: ["archived"], request: { body: { name: mock.state.clients[0]!.name, archived: true, ccEmails: [] } },
        });
        await expect(diff({ key: "task", action: "tasks.update", path: { projectId, taskId }, patch: { status: "DONE" } })).resolves.toMatchObject({
            kind: "update", changed: ["status"], before: { status: "ACTIVE" },
            request: { path: { projectId, taskId }, body: { name: fixtures.tasks.joined.name, status: "DONE", billable: false } },
        });
        await expect(diff({ key: "tag", action: "tags.update", path: { tagId }, patch: { name: fixtures.tag.name } })).resolves.toMatchObject({
            kind: "unchanged", changed: [], before: { id: tagId }, request: { body: { name: fixtures.tag.name, archived: false } },
        });
        expect(mock.requests).toHaveLength(4);
        expect(mock.state.projects[0]!.note).toBe("");
    });

    it("keeps writable custom fields and compares equal instants independently of their UTC offsets", async () => {
        const customFieldId = "a".repeat(24);
        const value = { text: "Nested value", priority: 3 };
        mock.state.entries[0]!.customFieldValues = [{ customFieldId, value, sourceType: "TIMEENTRY", name: "Metadata" }];
        const base = { key: "entry", action: "timeEntries.update", path: { timeEntryId } } as const;
        await expect(diff({ ...base, patch: { start: "2026-03-14T10:00:00+01:00", end: "2026-03-14T10:00:00.000Z" } })).resolves.toMatchObject({
            kind: "unchanged", changed: [],
        });
        const updated = await diff({ ...base, patch: { description: "Revised", billable: false } });
        expect(updated).toMatchObject({
            kind: "update", changed: ["description"], before: { description: fixtures.entries.own.description },
            request: { body: { start, end, projectId, taskId, description: "Revised", billable: false } },
        });
        expect(updated.request.body?.customFields).toEqual([{ customFieldId, value }]);
        await expect(diff({ ...base, patch: { end: start } })).rejects.toThrow(RangeError);
        expect(mock.requests).toHaveLength(3);
    });

    it.each(["settings", "record", "project"] as const)("stops on a partial %s even if the expected fields are present", async stage => {
        const id = mock.workspaceId;
        const methods: string[] = [];
        const sdk = createClockifyClient({ apiKey: "mock", maxRetries: 0, fetch: async (input, init) => {
            const req = new Request(input, init);
            methods.push(req.method);
            const path = new URL(req.url).pathname;
            if (path.endsWith("/" + id)) return Response.json({
                id, featureSubscriptionType: "PRO", workspaceSettings: {},
            }, { status: stage === "settings" ? 206 : 200 });
            if (path.endsWith("/" + tagId)) return Response.json({
                id: tagId, workspaceId: id, name: "Current", archived: false,
            }, { status: 206 });
            if (path.endsWith("/" + projectId)) return Response.json({
                id: projectId, workspaceId: id, public: true,
            }, { headers: { "last-page": "false" } });
            throw new Error("Unexpected record");
        } });
        const ws = sdk.workspace(id);
        if (stage === "settings") await expect(ws.withSettings("owner")).rejects.toThrow(/incomplete/);
        const edit: WorkspaceChange = { key: "edit", action: "tags.update", path: { tagId }, patch: { name: "Changed" } };
        const task: WorkspaceChange = { key: "task", action: "tasks.create", path: { projectId }, body: { name: "Review" } };
        await expect(ws.plan([stage === "project" ? task : edit])).rejects.toThrow(/incomplete/);
        expect(methods).toEqual(["GET", "GET"]);
    });

    it("reads exactly one scoped record for each proposed delete", async () => {
        const clientId = String(mock.state.clients[0]!.id);
        const deletions: WorkspaceChange[] = [
            { key: "project", action: "projects.delete", path: { projectId } },
            { key: "client", action: "clients.delete", path: { clientId } },
            { key: "task", action: "tasks.delete", path: { projectId, taskId } },
            { key: "tag", action: "tags.delete", path: { tagId } },
            { key: "entry", action: "timeEntries.delete", path: { timeEntryId } },
        ];
        for (const change of deletions) {
            const planned = await diff(change);
            expect(planned.kind).toBe("delete");
            expect(planned.before?.id).toBe(Object.values(change.path!).at(-1));
            expect(planned.request).toEqual({ path: change.path });
            expect(planned.changed).toEqual([]);
        }
        expect(mock.requests).toHaveLength(deletions.length);
    });

    it("rejects unsafe values, unsupported actions, extra fields and malformed paths locally", async () => {
        const create = { key: "tag", action: "tags.create", body: { name: "Example" } } as const;
        const update = { key: "tag", action: "tags.update", path: { tagId }, patch: { archived: true } } as const;
        const invalid: unknown[] = [
            null, [], {}, { ...create, key: " " }, { ...create, key: " trailing " }, { ...create, key: "a\0b" },
            { ...create, action: "users.create" }, { ...create, action: "tags.get" }, { ...create, action: "tags.create.more" },
            { ...create, path: {} }, { ...create, body: { name: " " } }, { ...create, body: { name: "Name", extra: true } },
            { ...create, entity: { approved: "no" } }, { ...create, entity: { role: "owner" } }, { ...create, entity: null },
            { ...create, entity: { requestedVisibility: "all" } }, { ...create, entity: { budget: 1 } },
            { ...create, entity: { assignedRole: "owner" } }, { ...create, entity: { addonFilter: "installed" } },
            { ...create, entity: { managedUser: "false" } },
            { ...update, path: {} }, { ...update, path: { tagId: "" } }, { ...update, path: { tagId: "../target" } },
            { ...update, path: { tagId: tagId + " " } },
            { ...update, path: { tagId, workspaceId: mock.workspaceId } }, { ...update, patch: { archived: "yes" } },
            { ...update, patch: { id: tagId } }, { ...update, body: {} }, { ...update, action: "tags.delete" },
            { ...update, action: "tasks.update", path: { taskId } }, { ...create, action: "tasks.create" },
            { ...create, action: "projects.create", body: { name: "x".repeat(251) } },
            { ...create, action: "projects.create", body: { name: "OK", tasks: [{ name: "Task", extra: true }] } },
            { ...create, action: "projects.create", body: { name: "OK", hourlyRate: { amount: Number.MAX_SAFE_INTEGER + 1 } } },
            { ...create, action: "timeEntries.create", body: { start, end, projectId: "../target" } },
            { ...create, action: "timeEntries.create", body: { start, end, tagIds: [""] } },
            { ...update, action: "timeEntries.update", path: { timeEntryId }, patch: { customFields: [{ extra: "unsafe" }] } },
        ];
        for (const change of invalid) expect(() => validateChange(change as WorkspaceChange)).toThrow();
        await expect(changeDiff(client, "invalid", update)).rejects.toThrow(TypeError);
        await expect(diff({ ...update, path: { tagId: "bad" } })).rejects.toThrow(TypeError);
        expect(mock.requests).toHaveLength(0);
    });

    it("checks real calendar dates, timezone offsets and complete intervals before any read", async () => {
        const action = "timeEntries.create";
        for (const body of [{ start, end: start }, { start: end, end: start }, { start: "2026-02-30T08:00Z", end }, { start: "2026-03-14T08:00", end }]) {
            await expect(diff({ action, body, key: "entry" })).rejects.toThrow(RangeError);
        }
        expect(() => validateChange({ key: "timer", action, body: { start } } as WorkspaceChange)).toThrow(RangeError);
        await expect(diff({ key: "entry", action: "timeEntries.update", path: { timeEntryId }, patch: { start: end, end } })).rejects.toThrow(RangeError);
        await expect(diff({
            key: "project", action: "projects.update", path: { projectId }, patch: { hourlyRate: { amount: 10, since: "2026-09-31T12:00Z" } },
        })).rejects.toThrow(RangeError);
        expect(mock.requests).toHaveLength(0);
    });

    it("refuses a different workspace, record or task parent, and unsafe partial replacements", async () => {
        mock.state.tags[0]!.workspaceId = "a".repeat(24);
        const tag = { key: "tag", action: "tags.delete", path: { tagId } } as const;
        await expect(diff(tag)).rejects.toThrow(/different or unidentifiable/);
        delete mock.state.projects[0]!.public;
        await expect(diff({ key: "project", action: "projects.update", path: { projectId }, patch: { archived: true } })).rejects.toThrow(UnsafeUpdateError);
        const foreign = createClockifyClient({
            apiKey: "mock", maxRetries: 0, fetch: async () => Response.json({ id: taskId, workspaceId: mock.workspaceId, projectId: fixtures.projects.public.id }),
        });
        await expect(changeDiff(foreign, mock.workspaceId, tag)).rejects.toThrow(/different or unidentifiable/);
        await expect(changeDiff(foreign, mock.workspaceId, { key: "task", action: "tasks.delete", path: { projectId, taskId } })).rejects.toThrow(/different or unidentifiable/);
    });
});
