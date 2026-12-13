import { expectTypeOf, test } from "vitest";

import type {
    DurationSeconds, MinorUnits, ProjectId, TimeEntryId, UserId, WorkspaceId,
} from "@apet97/clockify115-sdk/domain";
import type {
    ReconciliationOptions, SyncBatch, SyncKey, SyncKind, SyncOptions, SyncRecord, SyncStorage,
} from "@apet97/clockify115-sdk/sync";
import type { createPostgresAdapter } from "@apet97/clockify115-sdk/sync-postgres";
import type { createSQLiteAdapter } from "@apet97/clockify115-sdk/sync-sqlite";

test("only workspace IDs can scope either database adapter", () => {
    type SQLite = ReturnType<typeof createSQLiteAdapter>;
    type Postgres = ReturnType<typeof createPostgresAdapter>;
    expectTypeOf<SQLite>().toEqualTypeOf<SyncStorage>();
    expectTypeOf<Postgres>().toEqualTypeOf<SyncStorage>();
    expectTypeOf<WorkspaceId>().toExtend<Parameters<SQLite["load"]>[0]>();
    expectTypeOf<WorkspaceId>().toExtend<Parameters<Postgres["commit"]>[0]>();
    expectTypeOf<UserId>().not.toExtend<Parameters<SQLite["load"]>[0]>();
    expectTypeOf<ProjectId>().not.toExtend<Parameters<Postgres["commit"]>[0]>();
});

test("collection keys and batch records keep their ID kinds paired", () => {
    type Project = { kind: "projects"; id: ProjectId };
    type Wrong = { kind: "projects"; id: UserId };
    expectTypeOf<Project>().toExtend<SyncKey>();
    expectTypeOf<Wrong>().not.toExtend<SyncKey<"projects">>();
    expectTypeOf<Wrong>().not.toExtend<SyncBatch["removals"][number]>();
    expectTypeOf<Project & { data: { id: ProjectId } }>().toExtend<SyncRecord<"projects">>();
    expectTypeOf<Wrong & { data: { id: UserId } }>().not.toExtend<SyncBatch["upserts"][number]>();
    expectTypeOf<TimeEntryId>().toExtend<SyncKey<"timeEntries">["id"]>();
    expectTypeOf<TimeEntryId>().not.toExtend<SyncRecord<"users">["id"]>();
});

test("a storage implementation using plain JSON primitives remains compatible", () => {
    interface ExtendedKey extends SyncKey { source: string }
    interface ExtendedRow extends SyncRecord { at: number }
    expectTypeOf<ExtendedKey>().toExtend<SyncKey>();
    expectTypeOf<ExtendedRow>().toExtend<SyncRecord>();
    type Key = { kind: SyncKind; id: string };
    type Row = Key & { data: Record<string, unknown> };
    type Batch = { upserts: readonly Row[]; removals: readonly Key[] };
    type Storage = {
        load(workspaceId: string): Promise<{ revision: number; records: readonly Row[] }>;
        commit(workspaceId: string, revision: number, batch: Batch): Promise<boolean>;
    };
    expectTypeOf<Storage>().toExtend<SyncStorage>();
    expectTypeOf<SyncStorage>().toExtend<Storage>();
    expectTypeOf<{ pageSize: number; maxPages: number }>().toExtend<SyncOptions>();
    expectTypeOf<MinorUnits>().not.toExtend<Parameters<SyncStorage["commit"]>[1]>();
    expectTypeOf<DurationSeconds>().not.toExtend<ReconciliationOptions["intervalMs"]>();
    expectTypeOf<DurationSeconds>().not.toExtend<SyncOptions["pageSize"]>();
});
