import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";

import type { ClockifyClient } from "../src/client.js";
import { registerClientsCommand } from "../src/commands/clients.js";
import { registerExpensesCommand } from "../src/commands/expenses.js";
import { registerProjectsCommand } from "../src/commands/projects.js";
import { registerSharedReportsCommand } from "../src/commands/sharedReports.js";
import { registerTagsCommand } from "../src/commands/tags.js";
import { registerTasksCommand } from "../src/commands/tasks.js";
import { registerUsersCommand } from "../src/commands/users.js";
import { UsageError } from "../src/failure.js";

import { lastJson, makeProgram } from "./read-commands.helpers.js";
import { clientRecord, taskRecord } from "./records.js";

interface Calls {
    updates: Record<string, unknown>[];
    deletes: Record<string, unknown>[];
    creates: Record<string, unknown>[];
}

function lastPayload(): Record<string, unknown> {
    return lastJson() as Record<string, unknown>;
}

describe("projects CRUD", () => {
    function makeClient(): { client: ClockifyClient; calls: Calls } {
        const calls: Calls = { updates: [], deletes: [], creates: [] };
        const client = {
            projects: {
                get: async () => ({ id: "0000000000000000000000b1", name: "Acme", archived: false, billable: true, public: true }),
                update: async (body: Record<string, unknown>) => {
                    calls.updates.push(body);
                    return { id: "0000000000000000000000b1", name: body.name ?? "Acme" };
                },
                delete: async (body: Record<string, unknown>) => {
                    calls.deletes.push(body);
                    return undefined;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, calls };
    }

    it("update emits an updated receipt", async () => {
        const { client } = makeClient();
        await makeProgram(registerProjectsCommand, client).parseAsync([
            "node", "clk115", "--json", "projects", "update", "0000000000000000000000b1", "--name", "Renamed",
        ]);
        const payload = lastPayload();
        expect(payload.action).toBe("projects.update");
        expect(payload.ids).toMatchObject({ projectId: "0000000000000000000000b1" });
    });

    it("delete archives first, then deletes, with deleted:true receipt", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerProjectsCommand, client).parseAsync([
            "node", "clk115", "--json", "projects", "delete", "0000000000000000000000b1",
        ]);
        expect(calls.updates[calls.updates.length - 1]).toMatchObject({
            body: { archived: true, name: "Acme", billable: true, isPublic: true },
        });
        expect(calls.deletes).toHaveLength(1);
        const payload = lastPayload();
        expect(payload.deleted).toBe(true);
        expect((payload.changed as { deleted: unknown[] }).deleted).toHaveLength(1);
    });
});

describe("projects on a Free workspace (updateProject.free-plan-public, owner-stated)", () => {
    it("update and delete's archive send isPublic: true for a project that reads as private", async () => {
        const updates: Record<string, unknown>[] = [];
        const client = {
            workspaces: { get: async () => ({ id: "ws", featureSubscriptionType: "FREE", workspaceSettings: {} }) },
            projects: {
                get: async () => ({ id: "0000000000000000000000b1", name: "Acme", archived: false, billable: true, public: false }),
                update: async (req: Record<string, unknown>) => {
                    updates.push(req);
                    return { id: "0000000000000000000000b1", name: "Acme" };
                },
                delete: async () => undefined,
            },
        } as unknown as ClockifyClient;
        await makeProgram(registerProjectsCommand, client).parseAsync(["node", "clk115", "--json", "projects", "update", "0000000000000000000000b1", "--name", "Renamed"]);
        await makeProgram(registerProjectsCommand, client).parseAsync(["node", "clk115", "--json", "projects", "delete", "0000000000000000000000b1"]);
        expect(updates.map((req) => (req.body as Record<string, unknown>).isPublic)).toEqual([true, true]);
    });
});

describe("clients CRUD", () => {
    function makeClient(name = "Globex"): {
        client: ClockifyClient;
        calls: Calls & { lists: Record<string, unknown>[] };
    } {
        const calls: Calls & { lists: Record<string, unknown>[] } = {
            updates: [],
            deletes: [],
            creates: [],
            lists: [],
        };
        const client = {
            clients: {
                list: async (req: Record<string, unknown>) => {
                    calls.lists.push(req);
                    return [{ id: "c-1", name, note: "vip", archived: false }];
                },
                create: async (body: Record<string, unknown>) => {
                    calls.creates.push(body);
                    return { id: "c-1", name };
                },
                get: async () => clientRecord({ name }),
                update: async (body: Record<string, unknown>) => {
                    calls.updates.push(body);
                    return { id: "c-1", name };
                },
                delete: async (body: Record<string, unknown>) => {
                    calls.deletes.push(body);
                    return undefined;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, calls };
    }

    it("list prints rows and passes name/archived filters through", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerClientsCommand, client).parseAsync([
            "node", "clk115", "--json", "clients", "list", "--name", "Glob", "--archived",
        ]);
        expect(calls.lists[0]).toMatchObject({ name: "Glob", archived: true });
    });

    it("create emits a created receipt", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerClientsCommand, client).parseAsync([
            "node", "clk115", "--json", "clients", "create", "Globex", "--note", "vip",
        ]);
        expect(calls.creates[0]).toMatchObject({ body: { name: "Globex", note: "vip" } });
        const payload = lastPayload();
        expect(payload.action).toBe("clients.create");
        expect(payload.ids).toMatchObject({ clientId: "c-1" });
    });

    it("get prints the fetched client object", async () => {
        const { client } = makeClient();
        await makeProgram(registerClientsCommand, client).parseAsync([
            "node", "clk115", "--json", "clients", "get", "c-1",
        ]);
        expect(lastPayload()).toMatchObject({ id: "c-1", name: "Globex" });
    });

    it("update emits an updated receipt and carries fields in the body envelope", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerClientsCommand, client).parseAsync([
            "node", "clk115", "--json", "clients", "update", "c-1", "--name", "Renamed", "--note", "n", "--address",
            "addr", "--archived",
        ]);
        expect(calls.updates[0]).toMatchObject({
            body: { name: "Renamed", note: "n", address: "addr", archived: true },
        });
        const payload = lastPayload();
        expect(payload.action).toBe("clients.update");
        expect(payload.ids).toMatchObject({ clientId: "c-1" });
    });

    it("delete archives via the body envelope, then deletes (deleted:true)", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerClientsCommand, client).parseAsync([
            "node", "clk115", "--json", "clients", "delete", "c-1",
        ]);
        expect(calls.updates[calls.updates.length - 1]).toMatchObject({
            body: { name: "Globex", archived: true },
        });
        expect(calls.deletes).toHaveLength(1);
        expect(lastPayload().deleted).toBe(true);
    });

    it("delete throws when the client has no name to carry through", async () => {
        const { client } = makeClient("");
        await expect(
            makeProgram(registerClientsCommand, client).parseAsync(["node", "clk115", "clients", "delete", "c-1"]),
        ).rejects.toThrow(/no name to carry through/);
    });
});

describe("tags CRUD", () => {
    function makeClient(): { client: ClockifyClient; calls: Calls } {
        const calls: Calls = { updates: [], deletes: [], creates: [] };
        const client = {
            tags: {
                get: async () => ({ id: "t-1", name: "urgent" }),
                update: async (body: Record<string, unknown>) => {
                    calls.updates.push(body);
                    return { id: "t-1", name: body.name ?? "urgent" };
                },
                delete: async (body: Record<string, unknown>) => {
                    calls.deletes.push(body);
                    return undefined;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, calls };
    }

    it("delete is direct (no archive) and emits deleted:true", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerTagsCommand, client).parseAsync([
            "node", "clk115", "--json", "tags", "delete", "t-1",
        ]);
        expect(calls.updates).toHaveLength(0);
        expect(calls.deletes).toHaveLength(1);
        expect(lastPayload().deleted).toBe(true);
    });

    it("renaming an ARCHIVED tag preserves archived: true (replace-resets-archived)", async () => {
        const calls: Calls = { updates: [], deletes: [], creates: [] };
        const client = {
            tags: {
                get: async () => ({ id: "t-1", name: "urgent", archived: true }),
                update: async (body: Record<string, unknown>) => {
                    calls.updates.push(body);
                    return { id: "t-1", name: "urgent-renamed" };
                },
            },
        } as unknown as ClockifyClient;
        await makeProgram(registerTagsCommand, client).parseAsync([
            "node", "clk115", "--json", "tags", "update", "t-1", "--name", "urgent-renamed",
        ]);
        expect(calls.updates).toHaveLength(1);
        expect(calls.updates[0]).toMatchObject({
            body: { name: "urgent-renamed", archived: true },
        });
    });
});

describe("tasks CRUD", () => {
    function makeClient(): { client: ClockifyClient; calls: Calls } {
        const calls: Calls = { updates: [], deletes: [], creates: [] };
        const client = {
            tasks: {
                get: async () => taskRecord({ id: "000000000000000000000071", name: "QA" }),
                create: async (body: Record<string, unknown>) => {
                    calls.creates.push(body);
                    return { id: "000000000000000000000071", name: body.name };
                },
                update: async (body: Record<string, unknown>) => {
                    calls.updates.push(body);
                    return { id: "000000000000000000000071", name: body.name ?? "QA" };
                },
                delete: async (body: Record<string, unknown>) => {
                    calls.deletes.push(body);
                    return undefined;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, calls };
    }

    it("create is project-scoped and emits a created receipt", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerTasksCommand, client).parseAsync([
            "node", "clk115", "--json", "tasks", "create", "0000000000000000000000b1", "Build",
        ]);
        expect(calls.creates[0]).toMatchObject({ projectId: "0000000000000000000000b1", body: { name: "Build" } });
        expect(lastPayload().action).toBe("tasks.create");
    });

    it("delete marks DONE first, then deletes (deleted:true)", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerTasksCommand, client).parseAsync([
            "node", "clk115", "--json", "tasks", "delete", "0000000000000000000000b1", "000000000000000000000071",
        ]);
        expect(calls.updates[calls.updates.length - 1]).toMatchObject({
            projectId: "0000000000000000000000b1",
            body: { status: "DONE", name: "QA", billable: false },
        });
        expect(calls.deletes).toHaveLength(1);
        expect(lastPayload().deleted).toBe(true);
    });
});

describe("expenses CRUD", () => {
    function makeClient(): { client: ClockifyClient; calls: Calls } {
        const calls: Calls = { updates: [], deletes: [], creates: [] };
        const client = {
            users: { getCurrentUser: async () => ({ id: "u-owner" }) },
            expenses: {
                get: async () => ({ id: "ex-1", userId: "0000000000000000000000a1" }),
                create: async (body: Record<string, unknown>) => {
                    calls.creates.push(body);
                    return { id: "ex-new" };
                },
                update: async (body: Record<string, unknown>) => {
                    calls.updates.push(body);
                    return { id: "ex-1" };
                },
                delete: async (body: Record<string, unknown>) => {
                    calls.deletes.push(body);
                    return undefined;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, calls };
    }

    it("create posts a scalar body with an explicit --user", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerExpensesCommand, client).parseAsync([
            "node", "clk115", "--json", "expenses", "create",
            "--amount", "12.5", "--category", "0000000000000000000000ca", "--date", "2026-06-18", "--user", "0000000000000000000000a1",
        ]);
        expect(calls.creates).toHaveLength(1);
        expect(calls.creates[0]).toMatchObject({
            amount: 12.5,
            categoryId: "0000000000000000000000ca",
            date: "2026-06-18T00:00:00Z",
            userId: "0000000000000000000000a1",
            workspaceId: "ws-1",
        });
        expect(calls.creates[0]).not.toHaveProperty("changeFields");
        expect(lastPayload().changed).toMatchObject({ created: [{ type: "expense", id: "ex-new" }] });
    });

    it("create defaults --user to the API-key owner (getCurrentUser)", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerExpensesCommand, client).parseAsync([
            "node", "clk115", "--json", "expenses", "create",
            "--amount", "5", "--category", "0000000000000000000000ca", "--date", "2026-06-18",
        ]);
        expect(calls.creates[0]).toMatchObject({ userId: "u-owner" });
    });

    it("create forwards --project/--task/--notes into the POST body", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerExpensesCommand, client).parseAsync([
            "node", "clk115", "--json", "expenses", "create",
            "--amount", "12.5", "--category", "0000000000000000000000ca", "--date", "2026-06-18",
            "--user", "0000000000000000000000a1", "--project", "0000000000000000000000b1", "--task", "000000000000000000000071", "--notes", "receipt",
        ]);
        expect(calls.creates[0]).toMatchObject({
            projectId: "0000000000000000000000b1",
            taskId: "000000000000000000000071",
            notes: "receipt",
        });
    });

    it("update forwards --project/--task/--notes/--billable and lists them in changeFields", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerExpensesCommand, client).parseAsync([
            "node", "clk115", "--json", "expenses", "update", "ex-1",
            "--amount", "12.5", "--category", "0000000000000000000000ca", "--date", "2026-06-18",
            "--user", "0000000000000000000000a1", "--project", "0000000000000000000000b1", "--task", "000000000000000000000071",
            "--notes", "receipt", "--billable",
        ]);
        expect(calls.updates[0]).toMatchObject({
            projectId: "0000000000000000000000b1",
            taskId: "000000000000000000000071",
            notes: "receipt",
            billable: true,
            changeFields: ["AMOUNT", "DATE", "PROJECT", "TASK", "CATEGORY", "NOTES", "BILLABLE"],
        });
    });

    it("update derives changeFields from the supplied scalars", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerExpensesCommand, client).parseAsync([
            "node", "clk115", "--json", "expenses", "update", "ex-1", "--amount", "12.5", "--category", "0000000000000000000000ca",
            "--date", "2026-06-18", "--user", "0000000000000000000000a1",
        ]);
        expect(calls.updates[0]).toMatchObject({
            amount: 12.5,
            categoryId: "0000000000000000000000ca",
            date: "2026-06-18T00:00:00Z",
            userId: "0000000000000000000000a1",
            changeFields: ["AMOUNT", "DATE", "CATEGORY"],
        });
    });

    it("delete is direct and emits deleted:true", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerExpensesCommand, client).parseAsync([
            "node", "clk115", "--json", "expenses", "delete", "ex-1",
        ]);
        expect(calls.deletes).toHaveLength(1);
        expect(lastPayload().deleted).toBe(true);
    });
});

describe("shared-reports CRUD", () => {
    function makeClient(): {
        client: ClockifyClient;
        calls: Calls & { views: Record<string, unknown>[] };
    } {
        const calls = { updates: [], deletes: [], creates: [], views: [] } as Calls & {
            views: Record<string, unknown>[];
        };
        const client = {
            sharedReports: {
                list: async () => ({
                    sharedReports: [],
                    reports: [{
                        id: "sr-1", name: "Weekly", type: "SUMMARY", isPublic: true, fixedDate: true,
                        visibleToUsers: [{ id: "0000000000000000000000a1", name: "U" }], visibleToUserGroups: [{ id: "g-1", name: "G" }],
                    }],
                }),
                view: async (req: Record<string, unknown>) => {
                    calls.views.push(req);
                    return {
                        arrayBuffer: async () =>
                            new TextEncoder().encode(JSON.stringify({ totals: { duration: 10 } }))
                                .buffer,
                    };
                },
                create: async (body: Record<string, unknown>) => {
                    calls.creates.push(body);
                    return { id: "sr-1", name: "Weekly" };
                },
                update: async (body: Record<string, unknown>) => {
                    calls.updates.push(body);
                    return { id: "sr-1", name: "Weekly" };
                },
                delete: async (body: Record<string, unknown>) => {
                    calls.deletes.push(body);
                    return undefined;
                },
            },
        };
        return { client: client as unknown as ClockifyClient, calls };
    }

    it("view passes only the shared-report id (no workspaceId) and parses JSON", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerSharedReportsCommand, client).parseAsync([
            "node", "clk115", "--json", "shared-reports", "view", "sr-1",
        ]);
        expect(calls.views[0]).not.toHaveProperty("workspaceId");
        expect(calls.views[0]).toMatchObject({ sharedReportId: "sr-1" });
        expect(lastPayload()).toMatchObject({ totals: { duration: 10 } });
    });

    it("create parses --filter JSON and emits a created receipt", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerSharedReportsCommand, client).parseAsync([
            "node", "clk115", "--json", "shared-reports", "create", "--name", "Weekly", "--type", "summary", "--filter",
            '{"dateRangeStart":"2026-06-01","dateRangeEnd":"2026-06-30","exportType":"JSON"}',
        ]);
        expect(calls.creates[0]).toMatchObject({
            body: {
                name: "Weekly",
                type: "SUMMARY",
                filter: {
                    dateRangeStart: "2026-06-01",
                    dateRangeEnd: "2026-06-30",
                    exportType: "JSON",
                },
            },
        });
        expect(lastPayload().action).toBe("shared-reports.create");
        expect(calls.creates[0]).toBeDefined();
        expect((calls.creates[0] as { body: Record<string, unknown> }).body).not.toHaveProperty(
            "isPublic",
        );
    });

    const stored = { name: "Weekly", isPublic: true, fixedDate: true, visibleToUsers: ["0000000000000000000000a1"], visibleToUserGroups: ["g-1"] };
    const filter = { dateRangeStart: "2026-06-01T00:00:00Z", dateRangeEnd: "2026-06-30T23:59:59Z", exportType: "JSON" };
    // The filter as the opened report shows it: Clockify keeps JSON as JSON_V1.
    const opened = async (): Promise<unknown> => ({ json: async () => ({ filters: { type: "SUMMARY", filter: { ...filter, exportType: "JSON_V1", users: null } } }) });
    async function update(view: () => Promise<unknown>, ...options: string[]) {
        const { client, calls } = makeClient();
        Object.assign(client.sharedReports, { view: async (req: Record<string, unknown>) => { calls.views.push(req); return view(); } });
        const done = makeProgram(registerSharedReportsCommand, client).parseAsync(["node", "clk115", "--json", "shared-reports", "update", "sr-1", ...options]);
        return { calls, error: await done.then(() => undefined, (error: unknown) => error as Error) };
    }

    it.each([
        ["--name", ["--name", "Renamed"], { name: "Renamed" }],
        ["--public", ["--public"], { isPublic: true }],
        ["--no-public (a public link can be turned OFF)", ["--no-public"], { isPublic: false }],
        ["--fixed-date", ["--fixed-date"], { fixedDate: true }],
        ["--no-fixed-date", ["--no-fixed-date"], { fixedDate: false }],
        ["--visible-to-users", ["--visible-to-users", "u-2, u-3"], { visibleToUsers: ["u-2", "u-3"] }],
        ["--visible-to-users for nobody", ["--visible-to-users", ""], { visibleToUsers: [] }],
        ["--visible-to-user-groups", ["--visible-to-user-groups", "g-2"], { visibleToUserGroups: ["g-2"] }],
    ])("update takes %s without a type or a filter, and sends the rest as stored", async (_label, options, changed) => {
        const { calls, error } = await update(opened, ...options);
        expect(error).toBeUndefined();
        expect(calls.updates).toEqual([{ workspaceId: "ws-1", sharedReportId: "sr-1", body: { ...stored, ...changed } }]);
        expect(calls.views).toEqual([]);
    });

    it("update takes the stored type and filter, and does not send them", async () => {
        const { calls, error } = await update(opened, "--name", "Renamed", "--type", "summary", "--filter", JSON.stringify({ ...filter, dateRangeStart: "2026-06-01T00:00:00.000Z" }));
        expect(error).toBeUndefined();
        expect(calls.views).toEqual([{ sharedReportId: "sr-1", exportType: "JSON" }]);
        expect(calls.updates).toEqual([{ workspaceId: "ws-1", sharedReportId: "sr-1", body: { ...stored, name: "Renamed" } }]);
    });

    it.each([
        ["type", ["--type", "detailed", "--filter", JSON.stringify(filter)]],
        ["filter.dateRangeStart", ["--filter", JSON.stringify({ ...filter, dateRangeStart: "2026-06-02" })]],
        ["filter.dateRangeEnd", ["--filter", JSON.stringify({ ...filter, dateRangeEnd: "2026-07-01T00:00:00Z" })]],
        ["filter.exportType", ["--filter", JSON.stringify({ ...filter, exportType: "csv" })]],
        ["filter.summaryFilter", ["--type", "SUMMARY", "--filter", JSON.stringify({ ...filter, summaryFilter: { groups: ["USER"] } })]],
    ])("update refuses another %s, which Clockify would ignore, before any write", async (part, options) => {
        const { calls, error } = await update(opened, "--name", "Renamed", ...options);
        expect(error).toBeInstanceOf(UsageError);
        expect(error?.message).toContain(`not shown to you: ${part}. Nothing was sent.`);
        expect(error?.message).toContain("clk115 shared-reports create");
        expect(calls.updates).toEqual([]);
    });

    it("update refuses a filter that it cannot compare", async () => {
        const { calls, error } = await update(async () => {
            throw new ClockifyApiError({ message: "You don't have a permission for that action", statusCode: 403 });
        }, "--name", "Renamed", "--filter", JSON.stringify(filter));
        expect(error?.message).toContain("not shown to you: filter. Nothing was sent.");
        expect(calls.updates).toEqual([]);
    });

    it("update refuses a call that changes nothing", async () => {
        for (const options of [[], ["--type", "summary", "--filter", JSON.stringify(filter)]]) {
            const { calls, error } = await update(opened, ...options);
            expect(error).toBeInstanceOf(UsageError);
            expect(error?.message).toContain("needs a change");
            expect(calls.updates).toEqual([]);
        }
    });

    it("update refuses before any write when the shared report is not found", async () => {
        const { client, calls } = makeClient();
        await expect(makeProgram(registerSharedReportsCommand, client).parseAsync([
            "node", "clk115", "--json", "shared-reports", "update", "sr-missing", "--name", "Renamed",
        ])).rejects.toThrow(/not found/);
        expect(calls.updates).toHaveLength(0);
    });

    it("delete is direct and emits deleted:true", async () => {
        const { client, calls } = makeClient();
        await makeProgram(registerSharedReportsCommand, client).parseAsync([
            "node", "clk115", "--json", "shared-reports", "delete", "sr-1",
        ]);
        expect(calls.deletes).toHaveLength(1);
        expect(lastPayload().deleted).toBe(true);
    });
});

describe("users P1-7 writes", () => {
    function makeClient(): {
        client: ClockifyClient;
        added: Record<string, unknown>[];
        profiles: Record<string, unknown>[];
    } {
        const added: Record<string, unknown>[] = [];
        const profiles: Record<string, unknown>[] = [];
        const client = {
            workspaces: {
                addUser: async (req: Record<string, unknown>) => {
                    added.push(req);
                    return { id: "ws-1" };
                },
            },
            memberProfiles: {
                update: async (req: Record<string, unknown>) => {
                    profiles.push(req);
                    return { id: "0000000000000000000000a1" };
                },
            },
        };
        return { client: client as unknown as ClockifyClient, added, profiles };
    }

    it("invite sends the send-email query and emits a created receipt", async () => {
        const { client, added } = makeClient();
        await makeProgram(registerUsersCommand, client).parseAsync([
            "node", "clk115", "--json", "users", "invite", "new@example.com",
        ]);
        expect(added[0]).toMatchObject({ email: "new@example.com", "send-email": "true" });
        const payload = lastPayload();
        expect(payload.action).toBe("users.invite");
        const changed = payload.changed as { created: Record<string, unknown>[] };
        expect(changed.created[0]).toEqual({
            type: "workspace_member",
            id: "",
            name: "new@example.com",
        });
    });

    it("invite honours --no-send-email", async () => {
        const { client, added } = makeClient();
        await makeProgram(registerUsersCommand, client).parseAsync([
            "node", "clk115", "users", "invite", "x@example.com", "--no-send-email",
        ]);
        expect(added[0]).toMatchObject({ "send-email": "false" });
    });

    it("update-profile patches the member profile body", async () => {
        const { client, profiles } = makeClient();
        await makeProgram(registerUsersCommand, client).parseAsync([
            "node", "clk115", "--json", "users", "update-profile", "0000000000000000000000a1", "--week-start", "MONDAY",
        ]);
        expect(profiles[0]).toMatchObject({ userId: "0000000000000000000000a1", body: { weekStart: "MONDAY" } });
        expect(lastPayload().action).toBe("users.update-profile");
    });
});
