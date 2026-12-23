import { expectTypeOf, test } from "vitest";

import type { ChangeFeed, RecordChange, Workspace } from "@apet97/clockify115-sdk";
import type { ChangeCursor, ChangeFeedOptions, SQLiteChangeStore } from "@apet97/clockify115-sdk/changes";
import type { DurationSeconds, ProjectId, UserId, WorkspaceId } from "@apet97/clockify115-sdk/domain";

test("change delivery narrows both the collection and transition", () => {
    expectTypeOf<ReturnType<Workspace["changes"]>>().toEqualTypeOf<ChangeFeed>();
    expectTypeOf<ChangeFeed>().toExtend<AsyncIterable<RecordChange>>();
    const consume = (change: RecordChange) => {
        if (change.kind === "timeEntries" && change.type === "updated") {
            expectTypeOf(change.before.description).toEqualTypeOf<string | null>();
            expectTypeOf(change.after.timeInterval.end).toEqualTypeOf<string | null | undefined>();
            // @ts-expect-error The received nested state cannot be edited in place.
            change.after.timeInterval.end = null;
        }
        if (change.kind === "tags" && change.type === "removed") {
            expectTypeOf(change.after).toEqualTypeOf<null>();
            expectTypeOf(change.before.archived).toEqualTypeOf<boolean>();
            expectTypeOf(change.before.name).toEqualTypeOf<string>();
            // A project property does not exist on the tag.
            expectTypeOf(change.before).not.toHaveProperty("clientId");
        }
        if (change.kind === "users" && change.type === "created") {
            expectTypeOf(change.before).toEqualTypeOf<null>();
            expectTypeOf(change.after.email).toEqualTypeOf<string | undefined>();
            // User account preferences outside this workspace are omitted.
            expectTypeOf(change.after).not.toHaveProperty("activeWorkspace");
        }
        if (change.kind === "workspace" && change.type === "created") {
            expectTypeOf(change.after.cakeOrganizationId).toEqualTypeOf<string | null | undefined>();
            expectTypeOf(change.after.subdomain?.name).toEqualTypeOf<string | null | undefined>();
            expectTypeOf<null>().toExtend<typeof change.after.costRate>();
            const settings = change.after.workspaceSettings;
            if (settings) {
                expectTypeOf(settings.lockTimeEntries).toEqualTypeOf<string | null | undefined>();
                expectTypeOf(settings.lockTimeZone).toEqualTypeOf<string | null | undefined>();
                expectTypeOf<null>().toExtend<typeof settings.automaticLock>();
                expectTypeOf(settings.forceDescription).toEqualTypeOf<boolean | undefined>();
                const rule = settings.entityCreationPermissions?.whoCanCreateTasks;
                if (typeof rule === "string") {
                    expectTypeOf(rule).toEqualTypeOf<"ADMINS" | "ADMINS_AND_PROJECT_MANAGERS" | "EVERYONE">();
                } else {
                    expectTypeOf(rule?.creators).toEqualTypeOf<readonly string[] | undefined>();
                }
            }
            const membership = change.after.memberships?.[0];
            if (membership) {
                expectTypeOf<null>().toExtend<typeof membership.hourlyRate>();
                expectTypeOf<null>().toExtend<typeof membership.costRate>();
            }
        }
        if (change.kind === "projects" && change.type === "updated") {
            expectTypeOf(change.before.color).toEqualTypeOf<string | undefined>();
            expectTypeOf(change.after.template).toEqualTypeOf<boolean | undefined>();
            expectTypeOf(change.after.duration).toEqualTypeOf<string | null | undefined>();
            expectTypeOf<null>().toExtend<typeof change.after.budgetEstimate>();
            expectTypeOf(change.after.timeEstimate?.resetOption).toEqualTypeOf<"WEEKLY" | "MONTHLY" | "YEARLY" | null | undefined>();
            expectTypeOf<null>().toExtend<typeof change.after.hourlyRate>();
            expectTypeOf<null>().toExtend<typeof change.after.costRate>();
            const member = change.after.memberships?.[0];
            if (member) {
                expectTypeOf<null>().toExtend<typeof member.hourlyRate>();
                expectTypeOf<null>().toExtend<typeof member.costRate>();
            }
        }
        if (change.kind === "tasks" && change.type === "created") {
            expectTypeOf(change.after.assigneeId).toEqualTypeOf<string | null | undefined>();
            expectTypeOf(change.after.duration).toEqualTypeOf<string | null | undefined>();
            expectTypeOf<null>().toExtend<typeof change.after.hourlyRate>();
            expectTypeOf<null>().toExtend<typeof change.after.costRate>();
        }
        if (change.kind === "customFields" && change.type === "created") {
            expectTypeOf(change.after.description).toEqualTypeOf<string | null | undefined>();
        }
    };
    expectTypeOf(consume).toExtend<(change: RecordChange<"projects">) => void>();
});

test("feed cursors and collection IDs retain unit and entity boundaries", () => {
    expectTypeOf<ProjectId>().toExtend<RecordChange<"projects">["id"]>();
    expectTypeOf<UserId>().not.toExtend<RecordChange<"projects">["id"]>();
    expectTypeOf<WorkspaceId>().toExtend<Parameters<SQLiteChangeStore["pruneThrough"]>[0]>();
    expectTypeOf<ProjectId>().not.toExtend<Parameters<SQLiteChangeStore["pruneThrough"]>[0]>();
    expectTypeOf<DurationSeconds>().not.toExtend<ChangeCursor["sequence"]>();
    expectTypeOf<DurationSeconds>().not.toExtend<ChangeFeedOptions["intervalMs"]>();
});
