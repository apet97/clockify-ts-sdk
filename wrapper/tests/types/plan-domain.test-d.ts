import { expectTypeOf, test } from "vitest";

import type { Workspace } from "@apet97/clockify115-sdk";
import {
    clientId, currencyId, customFieldId, durationSeconds, majorUnits, minorUnits, projectId, tagId,
    taskId, timeEntryId, userId, workspaceId,
} from "@apet97/clockify115-sdk/domain";
import {
    type ChangeDiff, type JournalRecord, type PlanJournal, type PlanProgress, resolveMutation,
    type WorkspaceChange, type WorkspacePlan,
} from "@apet97/clockify115-sdk/plan";
import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";

type Change<A extends WorkspaceChange["action"]> = Extract<WorkspaceChange, { action: A }>;
declare const ws: Workspace;
declare const journal: PlanJournal;
declare const plan: WorkspacePlan;
const raw = "a".repeat(24);
const project = projectId(raw), task = taskId(raw), tag = tagId(raw), entry = timeEntryId(raw);
const client = clientId(raw), user = userId(raw), workspace = workspaceId(raw);
const cents = minorUnits(1250), major = majorUnits(12.50), seconds = durationSeconds(60);
const interval = { start: "2026-01-01T00:00:00Z", end: "2026-01-01T00:01:00Z" };

test("generated bodies and ordinary values remain assignable to the plan inputs", () => {
    type Complete = ClockifyRequestBody<ClockifyApi.CreateTimeEntryRequest> & typeof interval;
    expectTypeOf<Complete>().toExtend<Change<"timeEntries.create">["body"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.CreateProjectRequest>>().toExtend<Change<"projects.create">["body"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.TaskCreateRequest>>().toExtend<Change<"tasks.create">["body"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.ClientCreate>>().toExtend<Change<"clients.create">["body"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.TagCreate>>().toExtend<Change<"tags.create">["body"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.UpdateTimeEntriesRequest>>().toExtend<Change<"timeEntries.update">["patch"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.UpdateProjectsRequest>>().toExtend<Change<"projects.update">["patch"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.UpdateTasksRequest>>().toExtend<Change<"tasks.update">["patch"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.UpdateClientsRequest>>().toExtend<Change<"clients.update">["patch"]>();
    expectTypeOf<ClockifyRequestBody<ClockifyApi.UpdateTagsRequest>>().toExtend<Change<"tags.update">["patch"]>();
    expectTypeOf<WorkspaceChange["key"]>().toEqualTypeOf<string>();
    expectTypeOf<WorkspacePlan["id"]>().toEqualTypeOf<string>();
    expectTypeOf<JournalRecord["fingerprint"]>().toEqualTypeOf<string>();
});

test("scoped changes accept matching IDs, plain strings and opaque custom field values", () => {
    const changes: WorkspaceChange[] = [
        { key: "entry", action: "timeEntries.create", body: { ...interval, projectId: project, taskId: task, tagIds: [raw, tag] } },
        { key: "field", action: "timeEntries.update", path: { timeEntryId: entry }, patch: {
            customFields: [{ customFieldId: customFieldId(raw), value: { userId: project, amount: major } }],
        } },
        { key: "client", action: "clients.update", path: { clientId: client }, patch: { currencyId: currencyId(raw) } },
        { key: "project", action: "projects.create", body: {
            name: "Example", clientId: client, hourlyRate: { amount: cents }, costRate: { amount: 500 },
            memberships: [{ userId: user, hourlyRate: { amount: cents } }],
            tasks: [{ id: task, name: "Build", assigneeIds: [user], projectId: project, hourlyRate: { amount: cents } }],
        } },
        { key: "task", action: "tasks.create", path: { projectId: project }, body: { name: "Review", assigneeId: user } },
        { key: "delete", action: "tags.delete", path: { tagId: tag } },
    ];
    expectTypeOf(ws.plan(changes)).toEqualTypeOf<Promise<WorkspacePlan>>();
    ws.apply({ ...plan, workspaceId: workspace, userId: user }, { budget: 6 });
});

test("plan takes changes without never fields, so an editor offers every action before a body or a patch is there", () => {
    type Input<A extends WorkspaceChange["action"]> = Extract<Parameters<Workspace["plan"]>[0][number], { action: A }>;
    expectTypeOf<keyof Input<"tags.delete">>().toEqualTypeOf<"key" | "entity" | "action" | "path">();
    expectTypeOf<keyof Input<"tags.create">>().toEqualTypeOf<"key" | "entity" | "action" | "body">();
    expectTypeOf<keyof Input<"tags.update">>().toEqualTypeOf<"key" | "entity" | "action" | "path" | "patch">();
    // @ts-expect-error A delete has no body.
    ws.plan([{ key: "delete", action: "tags.delete", path: { tagId: tag }, body: { name: "x" } }]);
    // @ts-expect-error A create needs a body.
    ws.plan([{ key: "create", action: "tags.create" }]);
});

test("plan paths and body references cannot exchange entity kinds", () => {
    // @ts-expect-error Entry updates require a time entry ID.
    ws.plan([{ key: "entry", action: "timeEntries.update", path: { timeEntryId: project }, patch: {} }]);
    // @ts-expect-error The parent of a new task must be a project.
    ws.plan([{ key: "task", action: "tasks.create", path: { projectId: task }, body: { name: "Review" } }]);
    // @ts-expect-error Both task path IDs have a distinct kind.
    ws.plan([{ key: "delete", action: "tasks.delete", path: { projectId: project, taskId: user } }]);
    // @ts-expect-error Client updates require a client path.
    ws.plan([{ key: "client", action: "clients.update", path: { clientId: user }, patch: {} }]);
    // @ts-expect-error A project cannot be removed as a tag.
    ws.plan([{ key: "remove", action: "tags.delete", path: { tagId: project } }]);
    expectTypeOf<{ clientId: typeof project }>().not.toExtend<Change<"projects.update">["patch"]>();
    expectTypeOf<{ currencyId: typeof client }>().not.toExtend<Change<"clients.update">["patch"]>();
    expectTypeOf<{ tagIds: (typeof tag | typeof task)[] }>().not.toExtend<Change<"timeEntries.update">["patch"]>();
    expectTypeOf<{ taskId: typeof project }>().not.toExtend<Change<"timeEntries.update">["patch"]>();
    expectTypeOf<{ assigneeIds: (typeof task)[] }>().not.toExtend<Change<"tasks.update">["patch"]>();
    expectTypeOf<{ userGroupIds: (typeof user)[] }>().not.toExtend<Change<"tasks.update">["patch"]>();
    expectTypeOf<{ customFields: { customFieldId: typeof tag }[] }>().not.toExtend<Change<"timeEntries.update">["patch"]>();
    expectTypeOf<{ body: { projectId: typeof user } }>().not.toExtend<ChangeDiff["request"]>();
});

test("nested task and membership rates require minor units, including inside a project create", () => {
    type Project = Change<"projects.create">["body"];
    type Rates = { hourlyRate: { amount: typeof major } };
    expectTypeOf<{ name: string } & Rates>().not.toExtend<Project>();
    expectTypeOf<Rates>().not.toExtend<Change<"projects.update">["patch"]>();
    expectTypeOf<{ costRate: { amount: typeof seconds } }>().not.toExtend<Change<"projects.update">["patch"]>();
    expectTypeOf<{ name: string; memberships: Rates[] }>().not.toExtend<Project>();
    expectTypeOf<{ name: string; memberships: { userId: typeof client }[] }>().not.toExtend<Project>();
    expectTypeOf<{ name: string; tasks: ({ name: string } & Rates)[] }>().not.toExtend<Project>();
    expectTypeOf<{ name: string; tasks: { name: string; id: typeof project }[] }>().not.toExtend<Project>();
    expectTypeOf<{ name: string; tasks: { name: string; assigneeId: typeof tag }[] }>().not.toExtend<Project>();
});

test("workspace and journal metadata reject unrelated IDs and unit-bearing counts", () => {
    const record: JournalRecord = { revision: 1, state: "pending", fingerprint: "digest", entityId: task };
    journal.compareAndSet("key", undefined, record);
    resolveMutation(journal, "key", record, { outcome: "applied", entityId: client });
    expectTypeOf<typeof user>().not.toExtend<PlanProgress["entityId"]>();
    // @ts-expect-error A user ID cannot identify a workspace.
    ws.apply({ ...plan, workspaceId: user }, { budget: 1 });
    // @ts-expect-error A workspace ID cannot identify the bound user.
    ws.apply({ ...plan, userId: workspace }, { budget: 1 });
    // @ts-expect-error The mutation budget is a count.
    ws.apply(plan, { budget: cents });
    // @ts-expect-error A duration cannot serve as a journal revision.
    journal.compareAndSet("key", seconds, record);
    // @ts-expect-error A user cannot be the target of any supported mutation.
    journal.compareAndSet("key", 1, { ...record, entityId: user });
    // @ts-expect-error A workspace cannot be the reconciled mutation target.
    resolveMutation(journal, "key", record, { outcome: "applied", entityId: workspace });
});
