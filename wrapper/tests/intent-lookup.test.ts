import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { IntentResolutionError, readProjectTasks, resolveIntentRef } from "../intents.js";
import type { ClockifyApiClient } from "../src/index.js";

const workspace = "workspace";
const exact = "Aa".repeat(12);
const refused = Object.assign(new Error("refused"), { statusCode: 403 });
const client = (resources: object) => resources as ClockifyApiClient;

function page(data: unknown, last: boolean, status = 200) {
    return Object.assign(Promise.resolve(data), {
        withRawResponse: async () => ({ data, rawResponse: { status, headers: new Headers({ "Last-Page": String(last) }) } }),
    });
}

/** A page before the last one is full: the lookups ask for 200 rows. */
const full = (rows: object[]) => [...rows, ...Array.from({ length: 200 - rows.length }, (_, i) => ({ id: `filler-${i}`, name: `Filler ${i}` }))];

describe("intent references from a command or assistant", () => {
    it("passes an explicit ID through without any reads and accepts the same spelling as a literal name", async () => {
        const list = vi.fn(async () => [
            { id: "a", name: exact, clientId: "other" }, { id: "b", name: exact, clientId: "client" },
        ]);
        const api = client({ projects: { list } });
        await expect(resolveIntentRef(api, workspace, { kind: "project", value: exact })).resolves.toEqual({ id: exact });
        expect(list).not.toHaveBeenCalled();
        await expect(resolveIntentRef(api, workspace, { kind: "project", name: exact, clientId: "client" }))
            .resolves.toMatchObject({ id: "b", record: { clientId: "client", name: exact } });
        expect(list).toHaveBeenCalledWith(expect.objectContaining({ name: exact, clients: ["client"] }));
    });

    it("distinguishes a scoped absence from a matching row with no client information", async () => {
        const query = { kind: "project", name: "Build", clientId: "blue" } as const;
        const lookup = (project: object) => resolveIntentRef(client({ projects: { list: async () => [project] } }), workspace, query);
        await expect(lookup({ id: "p", name: "Build", clientId: "red" })).rejects.toMatchObject({ kind: "not-found" });
        await expect(lookup({ id: "p", name: "Build" })).rejects.toMatchObject({ kind: "incomplete", reason: "scope" });
        await expect(lookup({ name: "Build", clientId: "blue" })).rejects.toMatchObject({ kind: "incomplete" });
    });

    it("names the archived records that a value matches", async () => {
        const list = async () => [{ id: "a", name: "Old Website", archived: true }];
        await expect(resolveIntentRef(client({ projects: { list } }), workspace, { kind: "project", value: "old website" }))
            .rejects.toMatchObject({ kind: "not-found", candidates: [{ id: "a", name: "Old Website" }] });
    });

    it("normalizes spelling, skips archived names by default and can include each returned archive", async () => {
        const list = async () => [{ id: "a", name: "Café", archived: true }, { id: "b", name: "Cafe\u0301" }];
        const api = client({ clients: { list } });
        await expect(resolveIntentRef(api, workspace, { kind: "client", value: " CAFÉ " })).resolves.toMatchObject({ id: "b" });
        await expect(resolveIntentRef(api, workspace, { kind: "client", value: "CAFÉ", includeArchived: true }))
            .rejects.toMatchObject({ kind: "ambiguous", candidates: [{ id: "a" }, { id: "b" }] });
    });

    it("finds equivalent spellings even when a remote filter compares code points literally", async () => {
        const tags = [{ id: "a", name: "Cafe\u0301" }, { id: "plain", name: "Work" }];
        const list = async ({ name }: { name?: string }) => tags.filter(row => !name || row.name.includes(name));
        const api = client({ tags: { list } });
        await expect(resolveIntentRef(api, workspace, { kind: "tag", value: " Work " })).resolves.toMatchObject({ id: "plain" });
        await expect(resolveIntentRef(api, workspace, { kind: "tag", name: " Café " })).resolves.toMatchObject({ id: "a" });
        tags.push({ id: "b", name: "Café" });
        await expect(resolveIntentRef(api, workspace, { kind: "tag", name: "Café" })).rejects.toMatchObject({ kind: "ambiguous" });
    });

    it("finds a record by a name with two spaces, although a remote filter with two spaces finds only a stored name that has them", async () => {
        const tags = [{ id: "one", name: "Field work" }];
        const list = async ({ name }: { name?: string }) => tags.filter(row => !name || row.name.includes(name));
        const api = client({ tags: { list } });
        const find = () => resolveIntentRef(api, workspace, { kind: "tag", name: "Field  work" });
        await expect(find()).resolves.toMatchObject({ id: "one" });
        tags.push({ id: "two", name: "Field  work" });
        await expect(find()).resolves.toMatchObject({ id: "two" });
    });

    it("preserves Last-Page through expense category envelopes and sends policy page numbers as strings", async () => {
        const categories = vi.fn(({ page: n }: { page: number }) => n === 1
            ? page({ categories: full([{ id: "old", name: "Train tickets" }]) }, false)
            : page({ categories: [{ id: "rail", name: "Train" }] }, true));
        const policies = vi.fn(async () => [{ id: "pto", name: "Vacation" }]);
        const api = client({ expenseCategories: { list: categories }, timeOffPolicies: { list: policies } });
        await expect(resolveIntentRef(api, workspace, { kind: "category", value: "train" })).resolves.toMatchObject({ id: "rail" });
        expect(categories).toHaveBeenCalledTimes(2);
        await expect(resolveIntentRef(api, workspace, { kind: "policy", value: "Vacation" })).resolves.toMatchObject({ id: "pto" });
        expect(policies).toHaveBeenCalledWith({ workspaceId: workspace, "page-size": 200, page: 1 });
    });

    it("considers both user email and display name even when the server filters names only", async () => {
        const email = "pat@example.test";
        const list = vi.fn(({ name, page: n }: { name?: string; page: number }) => {
            if (name) return page([{ id: "b", name: email }], true);
            return n === 1 ? page(full([{ id: "a", name: "Pat", email }]), false) : page([{ id: "b", name: email }], true);
        });
        await expect(resolveIntentRef(client({ users: { list } }), workspace, { kind: "user", value: email }))
            .rejects.toMatchObject({ kind: "ambiguous", candidates: [{ id: "a" }, { id: "b" }] });
        expect(list).toHaveBeenCalledTimes(2);
    });

    it("never discards a partially visible roster to accept just the caller", async () => {
        const list = vi.fn().mockReturnValueOnce(page(full([{ id: "other", name: "Pat" }]), false)).mockRejectedValue(refused);
        const getCurrentUser = vi.fn(async () => ({ id: "self", name: "Pat" }));
        const api = client({ users: { list, getCurrentUser } });
        await expect(resolveIntentRef(api, workspace, { kind: "user", value: "Pat" })).rejects.toMatchObject({ kind: "incomplete" });
        expect(getCurrentUser).not.toHaveBeenCalled();
    });

    it.each([
        { status: 206, headers: { "Last-Page": "true" } },
        { status: 200, headers: { "Content-Range": "items 0-0/5" } },
        { status: 200, headers: { "Last-Page": "ambiguous" } },
    ] as const)("does not infer uniqueness or permission to create from an incomplete response %o", async responseInit => {
        const methods: string[] = [];
        const api = createClockifyClient({ apiKey: "fake", fetch: async (input, init) => {
            const request = new Request(input, init);
            methods.push(request.method);
            const body = methods.length === 1 ? [{ id: "p", name: "Launch" }] : [];
            return Response.json(body, responseInit);
        } });
        await expect(resolveIntentRef(api, workspace, { kind: "project", name: "Launch" }))
            .rejects.toMatchObject({ kind: "incomplete", reason: "partial" });
        await expect(api.workspace(workspace).tags.ensure("Design")).rejects.toMatchObject({ kind: "incomplete" });
        expect(methods).toEqual(["GET", "GET"]);
    });

    it("rejects a contradictory empty page after an apparent match and a partial category envelope", async () => {
        const tag = { id: "t", name: "Design" };
        const list = vi.fn().mockReturnValueOnce(page(full([tag]), false)).mockReturnValueOnce(page([], false));
        const categories = () => page({ categories: [tag] }, true, 206);
        const api = client({ tags: { list }, expenseCategories: { list: categories } });
        for (const kind of ["tag", "category"] as const) {
            await expect(resolveIntentRef(api, workspace, { kind, value: tag.name }))
                .rejects.toMatchObject({ kind: "incomplete", reason: "partial" });
        }
        expect(list).toHaveBeenCalledTimes(2);
    });

    it("rejects a partial project detail or current-user fallback after the list was refused", async () => {
        const list = async () => { throw refused; };
        const row = { id: "t", name: "Design" };
        const api = client({
            users: { list, getCurrentUser: () => page(row, true, 206) }, tasks: { list },
            projects: { get: () => page({ id: "p", tasks: [row] }, true, 206) },
        });
        await expect(resolveIntentRef(api, workspace, { kind: "user", value: row.name }))
            .rejects.toMatchObject({ kind: "incomplete", reason: "partial" });
        await expect(resolveIntentRef(api, workspace, { kind: "task", projectId: "p", value: row.name }))
            .rejects.toMatchObject({ kind: "incomplete", reason: "partial" });
    });

    it("does not resolve from a short page that is not the last one", async () => {
        const list = vi.fn().mockReturnValueOnce(page([{ id: "t", name: "Review" }], false))
            .mockReturnValueOnce(page([{ id: "u", name: "Other" }], true));
        await expect(resolveIntentRef(client({ tags: { list } }), workspace, { kind: "tag", name: "Review" }))
            .rejects.toMatchObject({ kind: "incomplete", reason: "partial" });
    });

    it("does not resolve from repeated or overlapping pages", async () => {
        const only = { id: "t", name: "Review" };
        for (const next of [full([only]), [only, { id: "u", name: "Different" }]]) {
            const list = vi.fn().mockReturnValueOnce(page(full([only]), false)).mockReturnValueOnce(page(next, true));
            const result = resolveIntentRef(client({ tags: { list } }), workspace, { kind: "tag", name: "Review" });
            await expect(result).rejects.toBeInstanceOf(IntentResolutionError);
            await expect(result).rejects.toMatchObject({ kind: "incomplete" });
        }
    });

    it("declines an oversized page or conflicting identifiers instead of treating the list as complete", async () => {
        const rows = Array.from({ length: 201 }, (_, i) => ({ id: String(i), name: i === 0 ? "Build" : "Other" }));
        for (const items of [rows, [{ id: "a", _id: "b", name: "Build" }]]) {
            const api = client({ tags: { list: async () => items } });
            await expect(resolveIntentRef(api, workspace, { kind: "tag", value: "Build" }))
                .rejects.toMatchObject({ kind: "incomplete" });
        }
    });

    it("uses hydrated project pages after a denied list and an incomplete detail, checking parent and child IDs", async () => {
        const get = vi.fn(async () => ({ id: "p", name: "Launch" }));
        const list = vi.fn().mockReturnValueOnce(page(full([{ id: "other", tasks: [] }]), false)).mockReturnValueOnce(page([
            { id: "p", name: "Launch", tasks: [{ id: "good", name: "Build", projectId: "p" }] },
        ], true));
        const api = client({ projects: { get, list }, tasks: { list: vi.fn().mockRejectedValue(refused) } });
        await expect(resolveIntentRef(api, workspace, { kind: "task", projectId: "p", value: "Build" }))
            .resolves.toMatchObject({ id: "good", projectId: "p" });
        expect(list).toHaveBeenLastCalledWith(expect.objectContaining({
            name: "Launch", hydrated: true, "strict-name-search": true, page: 2,
        }));
    });

    it("rejects a different project, a task from a different project or conflicting workspace data", async () => {
        const task = { id: "t", name: "Build" };
        for (const project of [
            { id: "other", tasks: [task] },
            { id: "p", tasks: [{ ...task, projectId: "other" }] },
            { id: "p", tasks: [{ ...task, workspaceId: "other" }] },
            { id: "p", workspaceId: "other", tasks: [task] },
        ]) {
            const api = client({ projects: { get: async () => project } });
            await expect(readProjectTasks(api, workspace, "p")).rejects.toMatchObject({ kind: "incomplete", reason: "scope" });
        }
    });

    it("does not report uniqueness if any active project lacks a task collection", async () => {
        const task = { id: "x", name: "Build" };
        const first = { id: "a", name: "First", tasks: [task] };
        const next = { id: "b", name: "Next" };
        const lookup = (other: object) => resolveIntentRef(
            client({ projects: { list: async () => [first, other] } }), workspace, { kind: "task", name: "Build" },
        );
        await expect(lookup(next)).rejects.toMatchObject({ kind: "incomplete" });
        await expect(lookup({ ...next, tasks: [{ ...task, id: "y", active: false }] })).resolves.toMatchObject({ id: "x", projectId: "a" });
        await expect(lookup({ ...next, archived: true })).resolves.toMatchObject({ id: "x", projectId: "a" });
    });
});
