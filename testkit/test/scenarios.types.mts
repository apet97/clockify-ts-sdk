import { createRecorder, createReplay, type MockClockifyServer, seedWorkspace, type SeededWorkspace, type SeedWorkspaceOptions } from "../index.mjs";

// Compiled by the standalone testkit type check, with no SDK imports.
type Id<K extends string> = string & { readonly "@apet97/clockify115/id": K };
declare const workspaceId: Id<"workspace">;
declare const userId: Id<"user">;
declare const projectId: Id<"project">;
declare const clientId: Id<"client">;
declare const taskId: Id<"task">;
declare const tagId: Id<"tag">;
declare const customFieldId: Id<"customField">;
declare const timeEntryId: Id<"timeEntry">;
declare function accepts<T>(value: T): void;

const timeInterval = { start: "2026-03-08T10:00:00Z" };
const checked = seedWorkspace({
    workspaceId, userId,
    seed: {
        clients: [{ id: clientId }], tags: [{ id: tagId }], customFields: [{ id: customFieldId }],
        projects: [{ id: projectId, clientId, workspaceId }],
        tasks: [{ id: taskId, projectId, assigneeIds: [userId] }],
        entries: [{
            id: timeEntryId, timeInterval, userId, projectId, taskId, tagIds: [tagId],
            customFieldValues: [{ customFieldId, value: "Example" }],
        }],
    },
});
accepts<MockClockifyServer>(checked);
accepts<SeededWorkspace>(seedWorkspace({ reportRounding: "nearest-10" }));
accepts<SeededWorkspace>(seedWorkspace({ reportRounding: "up-15" }));
accepts<SeededWorkspace>(seedWorkspace({ scenarios: ["required-custom-fields"], customFieldType: "TXT" }));
accepts<SeededWorkspace>(seedWorkspace({ scenarios: ["required-custom-fields"], customFieldType: "NUMBER" }));
accepts<SeededWorkspace>(seedWorkspace({ scenarios: ["required-custom-fields"], customFieldType: "LINK" }));
accepts<SeededWorkspace>(seedWorkspace({ scenarios: ["required-custom-fields"], customFieldType: "DROPDOWN_SINGLE" }));
accepts<SeededWorkspace>(seedWorkspace({ scenarios: ["required-custom-fields"], customFieldType: "DROPDOWN_MULTIPLE" }));
accepts<SeededWorkspace>(seedWorkspace({ scenarios: ["required-custom-fields"], customFieldType: "CHECKBOX" }));
// @ts-expect-error Unsupported fixture types cannot select an entry field.
seedWorkspace({ scenarios: ["required-custom-fields"], customFieldType: "DATE" });
// @ts-expect-error Only workspace rounding rules with live controls are supported.
seedWorkspace({ reportRounding: "up-17" });
accepts<SeededWorkspace>(checked);
accepts<Id<"workspace">>(checked.workspaceId);
accepts<Id<"user">>(checked.userId);
accepts<Id<"workspace">>(seedWorkspace({ workspaceId }).workspace.id);
accepts<Id<"user">>(seedWorkspace({ userId }).fixtures.userId);

const custom = seedWorkspace({
    workspaceId: "demo", userId: "me",
    seed: { entries: [{ id: "example", projectId: "p", taskId: null, tagIds: ["one"], timeInterval }] },
});
accepts<"demo">(custom.workspaceId);
// @ts-expect-error An arbitrary fixture string was never validated.
accepts<Id<"workspace">>(custom.workspaceId);
// @ts-expect-error A default user does not inherit a brand from the supplied workspace.
accepts<Id<"user">>(seedWorkspace({ workspaceId }).userId);
declare const options: SeedWorkspaceOptions;
// @ts-expect-error Optional inputs might omit a workspace ID.
accepts<Id<"workspace">>(seedWorkspace(options).workspaceId);

// @ts-expect-error User IDs cannot select a workspace.
seedWorkspace({ workspaceId: userId });
// @ts-expect-error Workspace IDs cannot select a user.
seedWorkspace({ userId: workspaceId });
// @ts-expect-error Each collection has its own ID kind.
seedWorkspace({ seed: { projects: [{ id: clientId }] } });
// @ts-expect-error A task must link to a project.
seedWorkspace({ seed: { tasks: [{ projectId: taskId }] } });
// @ts-expect-error A project must link to a client.
seedWorkspace({ seed: { projects: [{ clientId: projectId }] } });
// @ts-expect-error The client's currency has a different ID kind.
seedWorkspace({ seed: { clients: [{ currencyId: projectId }] } });
// @ts-expect-error A tag is not a time entry.
seedWorkspace({ seed: { entries: [{ id: tagId, timeInterval }] } });
// @ts-expect-error Only tag IDs belong in tagIds.
seedWorkspace({ seed: { entries: [{ tagIds: [timeEntryId], timeInterval }] } });
// @ts-expect-error Nested field values must refer to custom fields.
seedWorkspace({ seed: { entries: [{ customFieldValues: [{ customFieldId: tagId }], timeInterval }] } });


// @ts-expect-error Only a workspace ID can scope a recording.
createRecorder({ workspaceId: projectId, fetch });
// @ts-expect-error A user ID cannot select a replay workspace.
createReplay({}, { workspaceId: userId });
declare const major: number & { readonly "@apet97/clockify115/unit": "major" };
declare const minor: number & { readonly "@apet97/clockify115/unit": "minor" };
seedWorkspace({ seed: { projects: [{ hourlyRate: { amount: minor, currency: "USD" } }] } });
// @ts-expect-error Hourly rates use minor units.
seedWorkspace({ seed: { projects: [{ hourlyRate: { amount: major } }] } });
