import { expectTypeOf, test } from "vitest";

import type { ChangeFeed, ClockifyApi, RecordChange, Workspace } from "@apet97/clockify115-sdk";
import type { ChangeCursor, ChangeFeedOptions, SQLiteChangeStore } from "@apet97/clockify115-sdk/changes";
import type { DurationSeconds, ProjectId, UserId, WorkspaceId } from "@apet97/clockify115-sdk/domain";

/** The known values stay in autocomplete, and a name that Clockify adds later is text. */
type Named<T extends string> = T | (string & Record<never, never>);

test("the states and names of a change stay open", () => {
    type After<K extends "tasks" | "users" | "timeEntries" | "workspace"> = NonNullable<RecordChange<K>["after"]>;
    expectTypeOf<After<"tasks">["status"]>().toEqualTypeOf<Named<"ACTIVE" | "DONE" | "ALL">>();
    expectTypeOf<"A_LATER_STATUS">().toExtend<After<"users">["status"]>();
    expectTypeOf<After<"timeEntries">["type"]>().toEqualTypeOf<Named<"REGULAR" | "BREAK" | "HOLIDAY" | "TIME_OFF">>();
    expectTypeOf<"A_LATER_FEATURE">().toExtend<NonNullable<After<"workspace">["features"]>[number]>();
    // An ID keeps its brand.
    expectTypeOf<After<"timeEntries">["userId"]>().toEqualTypeOf<ClockifyApi.TimeEntry["userId"]>();
    expectTypeOf<UserId>().not.toExtend<After<"tasks">["id"]>();
});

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
                    expectTypeOf(rule).toEqualTypeOf<Named<"ADMINS" | "ADMINS_AND_PROJECT_MANAGERS" | "EVERYONE">>();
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
            expectTypeOf(change.after.timeEstimate?.resetOption).toEqualTypeOf<Named<"WEEKLY" | "MONTHLY" | "YEARLY"> | null | undefined>();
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
