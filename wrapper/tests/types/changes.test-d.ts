import { expectTypeOf, test } from "vitest";

import type { ChangeFeed, RecordChange, Workspace } from "@apet97/clockify115-sdk";
import type { ChangeCursor, ChangeFeedOptions, SQLiteChangeStore } from "@apet97/clockify115-sdk/changes";
import type { DurationSeconds, ProjectId, UserId, WorkspaceId } from "@apet97/clockify115-sdk/domain";

test("change delivery narrows both the collection and transition", () => {
    expectTypeOf<ReturnType<Workspace["changes"]>>().toEqualTypeOf<ChangeFeed>();
    expectTypeOf<ChangeFeed>().toExtend<AsyncIterable<RecordChange>>();
    const consume = (change: RecordChange) => {
        if (change.kind === "timeEntries" && change.type === "updated") {
            expectTypeOf(change.before.description).toEqualTypeOf<string>();
            expectTypeOf(change.after.timeInterval.end).toEqualTypeOf<string | null | undefined>();
            // @ts-expect-error The received nested state cannot be edited in place.
            change.after.timeInterval.end = null;
        }
        if (change.kind === "tags" && change.type === "removed") {
            expectTypeOf(change.after).toEqualTypeOf<null>();
            expectTypeOf(change.before.archived).toEqualTypeOf<boolean>();
            // @ts-expect-error A project property does not exist on the tag.
            void change.before.clientId;
        }
        if (change.kind === "users" && change.type === "created") {
            expectTypeOf(change.before).toEqualTypeOf<null>();
            // @ts-expect-error User account preferences outside this workspace are omitted.
            void change.after.activeWorkspace;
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
