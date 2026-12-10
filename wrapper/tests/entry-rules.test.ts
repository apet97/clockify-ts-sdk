import { describe, expect, it, vi } from "vitest";

import { HIDE_AMOUNT, runTimeReport } from "../reports.js";
import { BadRequestError, ForbiddenError } from "../src/api/errors/index.js";
import { entryLacks, refusedEntryFields, requiredEntryFields, requiredFieldsNamed } from "../timer.js";

describe("the fields a workspace requires on a time entry", () => {
    it("reads them from the workspace settings", () => {
        expect(requiredEntryFields({ forceProjects: true, forceTasks: false, forceTags: true, forceDescription: true })).toEqual(["project", "tag", "description"]);
        expect(requiredEntryFields(undefined)).toEqual([]);
        expect(requiredEntryFields({ forceProjects: "yes" })).toEqual([]);
    });

    it("reads the ones Clockify names when it refuses an entry", () => {
        const tags = new BadRequestError({ message: "Time entry couldn't be created. Tags are either required or one of the given tags is archived.", code: 501 });
        const description = new BadRequestError({ message: "Time entry couldn't be created. Description is required field.", code: 501 });
        expect(refusedEntryFields(tags)).toEqual(["tag"]);
        expect(refusedEntryFields(description)).toEqual(["description"]);
        expect(refusedEntryFields(new ForbiddenError({ message: "Description is required field.", code: 501 }))).toEqual([]);
        expect(requiredFieldsNamed("Project is either required field or given project is archived")).toEqual(["project"]);
    });

    it("says which of them an entry lacks", () => {
        expect(entryLacks(["project", "task", "tag", "description", "tag"], { projectId: "p", taskId: "", tagIds: [], description: "  " })).toEqual(["task", "tag", "description"]);
        expect(entryLacks(["tag"], { tagIds: ["t"] })).toEqual([]);
    });
});

describe("runTimeReport", () => {
    it("runs a report again without amounts when the role may not see them", async () => {
        const sent: Array<Record<string, unknown>> = [];
        const run = async (request: Record<string, unknown>) => {
            sent.push(request);
            if (request.amountShown === undefined) throw new ForbiddenError({ message: "Forbidden", code: 403 });
            return { rows: 1 };
        };

        const result = await runTimeReport({ workspaceId: "ws", groups: ["USER"] } as Record<string, unknown>, run);

        expect(result).toEqual({ data: { rows: 1 }, request: { workspaceId: "ws", groups: ["USER"], amountShown: HIDE_AMOUNT }, amountsHidden: true });
        expect(sent).toHaveLength(2);
    });

    it("does not repeat a report that named its amounts, or one refused for another reason", async () => {
        const forbidden = new ForbiddenError({ message: "Forbidden", code: 403 });
        await expect(runTimeReport({ amountShown: "EARNED" }, async () => Promise.reject(forbidden))).rejects.toBe(forbidden);
        const bad = new BadRequestError({ message: "bad", code: 400 });
        await expect(runTimeReport({}, async () => Promise.reject(bad))).rejects.toBe(bad);
        await expect(runTimeReport({}, async () => "ok")).resolves.toEqual({ data: "ok", request: {}, amountsHidden: false });
    });
});

describe("runTimeReport with the filter in a body", () => {
    it("keeps an amount choice made inside the body and repeats nothing", async () => {
        const run = vi.fn(async () => {
            throw new ForbiddenError({ message: "Forbidden", code: 403 });
        });
        await expect(runTimeReport({ workspaceId: "w", body: { amountShown: "EARNED" } }, run)).rejects.toBeInstanceOf(ForbiddenError);
        expect(run).toHaveBeenCalledTimes(1);
    });

    it("hides the amounts inside the body when the filter is there", async () => {
        const run = vi.fn(async (request: { body: { amountShown?: string } }) => {
            if (request.body.amountShown !== HIDE_AMOUNT) throw new ForbiddenError({ message: "Forbidden", code: 403 });
            return "rows";
        });
        const result = await runTimeReport({ workspaceId: "w", body: {} as { amountShown?: string } }, run);
        expect(result).toMatchObject({ data: "rows", amountsHidden: true, request: { body: { amountShown: HIDE_AMOUNT } } });
    });
});
