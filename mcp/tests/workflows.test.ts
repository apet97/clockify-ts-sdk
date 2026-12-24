import { ClockifyApiError, ClockifyApiTimeoutError } from "@apet97/clockify115-sdk";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { workspaceCalendar } from "../src/calendar.js";
import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { invoiceClientWork, recordExpense, scheduleWork } from "../src/tools/workflows/business.js";
import { createWorkPackage } from "../src/tools/workflows/resolve.js";
import { createWorkspaceAccessMemo } from "../src/workspace-diagnostics.js";

import { entryRecord } from "./records.js";

/** A failure that provably never left the SDK. Only such a failure is definite (AM-4). */
function notSent(message: string): ClockifyApiTimeoutError {
    const error = new ClockifyApiTimeoutError(message);
    Object.defineProperty(error, Symbol.for("@apet97/clockify115-sdk.notSent"), { value: true });
    return error;
}

const fakeUser = { id: "user-1", email: "alice@example.com", name: "Alice Example" };

function throwValue(value: unknown): never {
    throw value;
}

type FakeState = {
    clients: Array<{
        id: string;
        name: string;
        archived?: boolean;
        address?: string | null;
        currencyCode?: string;
        email?: string | null;
        note?: string | null;
        ccEmails?: string[] | null;
    }>;
    projects: Array<{
        id: string;
        name: string;
        clientId?: string;
        billable?: boolean;
        public?: boolean;
        archived?: boolean;
    }>;
    tasks: Array<{
        id: string;
        name: string;
        projectId: string;
        assigneeId?: string | null;
        assigneeIds?: string[] | null;
        userGroupIds?: string[] | null;
        billable?: boolean | null;
        budgetEstimate?: number | null;
        estimate?: string | null;
        status?: string;
    }>;
    tags: Array<{ id: string; name: string }>;
    entries: Array<Record<string, unknown>>;
    timeEntryListRequests: ClockifyApi.ListForUserTimeEntriesRequest[];
    timeEntryPages?: Record<number, Array<Record<string, unknown>>>;
    projectCreateRequests: Array<Record<string, unknown>>;
    clientListRequests: unknown[];
    projectListRequests: unknown[];
    taskListRequests: unknown[];
    tagListRequests: unknown[];
    cleanupRequests: unknown[];
    webhookCreates: number;
    webhookRequests: unknown[];
    schedulingCreates: number;
};

function fakeContext(seed?: Partial<FakeState>): Context & { state: FakeState } {
    const state: FakeState = {
        clients: seed?.clients ?? [],
        projects: seed?.projects ?? [],
        tasks: seed?.tasks ?? [],
        tags: seed?.tags ?? [],
        entries: seed?.entries ?? [],
        timeEntryListRequests: [],
        ...(seed?.timeEntryPages ? { timeEntryPages: seed.timeEntryPages } : {}),
        projectCreateRequests: [],
        clientListRequests: [],
        projectListRequests: [],
        taskListRequests: [],
        tagListRequests: [],
        cleanupRequests: [],
        webhookCreates: 0,
        webhookRequests: [],
        schedulingCreates: 0,
    };
    return {
        state,
        workspaceId: "ws-1",
        client: {
            users: {
                getCurrentUser: async () => fakeUser,
                list: async () => [fakeUser],
            },
            clients: {
                list: async (req: { name?: string } = {}) => {
                    state.clientListRequests.push(req);
                    return state.clients.filter(
                        (client) => !req.name || client.name.includes(req.name),
                    );
                },
                create: async (body: { name?: string; body?: { name?: string } }) => {
                    const client = {
                        id: `c${state.clients.length + 1}`,
                        name: body.name ?? body.body?.name ?? "",
                    };
                    state.clients.push(client);
                    return client;
                },
                get: async (body: { clientId: string }) => {
                    state.cleanupRequests.push({ type: "client.get", body });
                    const client = state.clients.find((item) => item.id === body.clientId);
                    if (!client)
                        throw Object.assign(new Error("client not found"), { statusCode: 404 });
                    return client;
                },
                update: async (body: {
                    clientId: string;
                    name?: string;
                    archived?: boolean;
                    body?: Record<string, unknown>;
                }) => {
                    state.cleanupRequests.push({ type: "client.update", body });
                    const client = state.clients.find((item) => item.id === body.clientId);
                    if (!client)
                        throw Object.assign(new Error("client not found"), { statusCode: 404 });
                    Object.assign(client, body.body ?? body);
                    return client;
                },
                delete: async (body: { clientId: string }) => {
                    state.cleanupRequests.push({ type: "client.delete", body });
                    state.clients = state.clients.filter((client) => client.id !== body.clientId);
                    return {};
                },
            },
            projects: {
                list: async (req: { name?: string; clients?: string[] }) => {
                    state.projectListRequests.push(req);
                    return state.projects.filter((project) => {
                        if (req.name && !project.name.includes(req.name)) return false;
                        if (req.clients?.length && !req.clients.includes(project.clientId ?? ""))
                            return false;
                        return true;
                    });
                },
                create: async (body: {
                    name: string;
                    clientId?: string;
                    billable?: boolean;
                    color?: string;
                    isPublic?: boolean;
                }) => {
                    state.projectCreateRequests.push(body);
                    const project = {
                        id: `p${state.projects.length + 1}`,
                        name: body.name,
                        ...(body.clientId !== undefined ? { clientId: body.clientId } : {}),
                        // Clockify answers with every flag, at its default when the create left it out.
                        billable: body.billable ?? false,
                        public: body.isPublic ?? false,
                        archived: false,
                    };
                    state.projects.push(project);
                    return project;
                },
                get: async (req: { projectId: string }) =>
                    state.projects.find((project) => project.id === req.projectId) ?? {
                        id: req.projectId,
                        name: "Existing",
                    },
                update: async (body: { projectId: string; name?: string; archived?: boolean; body?: Record<string, unknown> }) => {
                    state.cleanupRequests.push({ type: "project.update", body });
                    const project = state.projects.find((item) => item.id === body.projectId);
                    if (!project)
                        throw Object.assign(new Error("project not found"), { statusCode: 404 });
                    Object.assign(project, body.body ?? body);
                    return project;
                },
                delete: async (body: { projectId: string }) => {
                    state.cleanupRequests.push({ type: "project.delete", body });
                    state.projects = state.projects.filter(
                        (project) => project.id !== body.projectId,
                    );
                    return {};
                },
            },
            tasks: {
                list: async (req: { projectId: string; name?: string }) => {
                    state.taskListRequests.push(req);
                    return state.tasks.filter(
                        (task) =>
                            task.projectId === req.projectId &&
                            (!req.name || task.name.includes(req.name)),
                    );
                },
                create: async (body: { projectId: string; name: string }) => {
                    const task = {
                        id: `ta${state.tasks.length + 1}`,
                        name: body.name,
                        projectId: body.projectId,
                    };
                    state.tasks.push(task);
                    return task;
                },
                get: async (body: { projectId: string; taskId: string }) => {
                    state.cleanupRequests.push({ type: "task.get", body });
                    const task = state.tasks.find((item) => item.id === body.taskId);
                    if (!task)
                        throw Object.assign(new Error("task not found"), { statusCode: 404 });
                    return task;
                },
                update: async (body: {
                    projectId: string;
                    taskId: string;
                    name?: string;
                    status?: string;
                    body?: Record<string, unknown>;
                }) => {
                    state.cleanupRequests.push({ type: "task.update", body });
                    const task = state.tasks.find((item) => item.id === body.taskId);
                    if (!task)
                        throw Object.assign(new Error("task not found"), { statusCode: 404 });
                    Object.assign(task, body.body ?? body);
                    return task;
                },
                delete: async (body: { taskId: string }) => {
                    state.cleanupRequests.push({ type: "task.delete", body });
                    state.tasks = state.tasks.filter((task) => task.id !== body.taskId);
                    return {};
                },
            },
            tags: {
                list: async (req: { name?: string }) => {
                    state.tagListRequests.push(req);
                    return state.tags.filter((tag) => !req.name || tag.name.includes(req.name));
                },
                create: async (body: { name: string }) => {
                    const tag = { id: `tg${state.tags.length + 1}`, name: body.name };
                    state.tags.push(tag);
                    return tag;
                },
                delete: async (body: { tagId: string }) => {
                    state.cleanupRequests.push({ type: "tag.delete", body });
                    state.tags = state.tags.filter((tag) => tag.id !== body.tagId);
                    return {};
                },
            },
            timeEntries: {
                listInProgress: async () => [],
                listForUser: async (req: ClockifyApi.ListForUserTimeEntriesRequest) => {
                    state.timeEntryListRequests.push(req);
                    const page = req.page ?? 1;
                    const size = req["page-size"] ?? 50;
                    if (state.timeEntryPages) return state.timeEntryPages[page] ?? [];
                    return state.entries.slice((page - 1) * size, page * size);
                },
                create: async (body: Record<string, unknown>) => {
                    const entry = {
                        id: `e${state.entries.length + 1}`,
                        userId: fakeUser.id,
                        ...body,
                    };
                    state.entries.push(entry);
                    return entry;
                },
                get: async (req: { timeEntryId: string }) =>
                    state.entries.find((entry) => entry.id === req.timeEntryId) ?? {
                        id: req.timeEntryId,
                        description: "missing",
                    },
                update: async (body: Record<string, unknown>) => {
                    const entry = state.entries.find(
                        (candidate) => candidate.id === body.timeEntryId,
                    );
                    if (!entry)
                        throw Object.assign(new Error("entry not found"), { statusCode: 404 });
                    Object.assign(entry, body.body ?? body);
                    return entry;
                },
                delete: async (body: { timeEntryId: string }) => {
                    state.cleanupRequests.push({ type: "entry.delete", body });
                    state.entries = state.entries.filter((entry) => entry.id !== body.timeEntryId);
                    return {};
                },
            },
            invoices: {
                create: async (body: Record<string, unknown>) => ({ id: "inv-1", ...body }),
                list: async () => ({ invoices: [] }),
                filter: async () => ({ invoices: [] }),
            },
            expenses: {
                create: async (body: Record<string, unknown>) => ({ id: "ex-1", ...body }),
            },
            expenseCategories: {
                list: async () => [{ id: "cat-1", name: "Travel" }],
            },
            timeOffPolicies: {
                list: async () => [{ id: "pol-1", name: "Vacation" }],
            },
            timeOff: {
                submit: async (body: Record<string, unknown>) => ({ id: "to-1", ...body }),
            },
            scheduling: {
                create: async (body: Record<string, unknown>) => ({ id: "sch-1", ...body }),
                createRecurring: async (body: Record<string, unknown>) => {
                    state.schedulingCreates += 1;
                    return [{ id: "sch-1", ...body }];
                },
                list: async () => [],
            },
            webhooks: {
                create: async (body: Record<string, unknown>) => {
                    state.webhookCreates += 1;
                    state.webhookRequests.push(body);
                    return { id: "wh-1", ...body };
                },
                list: async () => ({ webhooks: [] }),
            },
        } as never,
    };
}

let teardown: () => Promise<void> = async () => {};

afterEach(async () => {
    await teardown();
    teardown = async () => {};
});

async function connect(ctx: Context): Promise<Client> {
    const server = buildServer(ctx, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "workflow-test", version: "0.0.0" });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

function parse(res: unknown): Record<string, unknown> {
    const text = ((res as { content: Array<{ text: string }> }).content[0] ?? { text: "{}" }).text;
    return JSON.parse(text);
}

function responseAware<T>(data: T, lastPage: boolean) {
    const promise = Promise.resolve(data) as Promise<T> & {
        withRawResponse(): Promise<{ data: T; rawResponse: { headers: Headers } }>;
    };
    promise.withRawResponse = async () => ({
        data,
        rawResponse: { headers: new Headers({ "Last-Page": String(lastPage) }) },
    });
    return promise;
}

describe("workflow tools", () => {
    it("advertises the workflow surface with annotations", async () => {
        const client = await connect(fakeContext());
        const tools = (await client.listTools()).tools;
        const names = tools.map((tool) => tool.name);
        expect(names).toEqual(
            expect.arrayContaining([
                "clockify_tools_guide",
                "clockify_create_work_package",
                "clockify_log_work",
                "clockify_start_work",
                "clockify_stop_work",
                "clockify_switch_work",
                "clockify_review_day",
                "clockify_review_week",
                "clockify_fix_entry",
                "clockify_invoice_client_work",
                "clockify_record_expense",
                "clockify_request_time_off",
                "clockify_schedule_work",
                "clockify_setup_webhook",
                "clockify_demo_seed",
                "clockify_demo_cleanup",
            ]),
        );
        expect(tools.length).toBeGreaterThanOrEqual(105);
        expect(
            tools.find((tool) => tool.name === "clockify_review_day")?.annotations,
        ).toMatchObject({
            readOnlyHint: true,
        });
        expect(
            tools.find((tool) => tool.name === "clockify_setup_webhook")?.annotations,
        ).toMatchObject({
            destructiveHint: false,
            openWorldHint: true,
        });
    });

    it("review tools do not advertise gap/overlap detection or accept inert threshold fields", async () => {
        const client = await connect(fakeContext());
        const tools = (await client.listTools()).tools;
        for (const name of ["clockify_review_day", "clockify_review_week"]) {
            const tool = tools.find((t) => t.name === name);
            expect(tool, `${name} should be registered`).toBeDefined();
            expect(tool?.description ?? "").not.toMatch(/gap|overlap/i);
            const props =
                (tool?.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
            expect(Object.keys(props)).not.toContain("workday_start");
            expect(Object.keys(props)).not.toContain("workday_end");
            expect(Object.keys(props)).not.toContain("min_gap_minutes");
        }
    });

    it("create_work_package creates missing objects and reports change sets plus next actions", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { client: "Acme", project: "Launch", task: "Build", tag: "Deep Work" },
        });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        expect(env).toMatchObject({
            ok: true,
            entity: "work_package",
            ids: { clientId: "c1", projectId: "p1", taskId: "ta1" },
            changed: {
                created: [
                    { type: "client", id: "c1", name: "Acme" },
                    { type: "project", id: "p1", name: "Launch" },
                    { type: "task", id: "ta1", name: "Build" },
                    { type: "tag", id: "tg1", name: "Deep Work" },
                ],
            },
            next: [{ tool: "clockify_log_work" }, { tool: "clockify_start_work" }],
        });
        expect(ctx.state.clients).toHaveLength(1);
        expect(ctx.state.projects).toHaveLength(1);
    });

    it("create_work_package reuses exact existing names when upsert is not false", async () => {
        const ctx = fakeContext({
            clients: [{ id: "c9", name: "Acme" }],
            projects: [{ id: "p9", name: "Launch", clientId: "c9" }],
            tasks: [{ id: "ta9", name: "Build", projectId: "p9" }],
            tags: [{ id: "tg9", name: "Deep Work" }],
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { client: "Acme", project: "Launch", task: "Build", tags: ["Deep Work"] },
        });
        const env = parse(res);
        expect(env).toMatchObject({
            ok: true,
            ids: { clientId: "c9", projectId: "p9", taskId: "ta9" },
            changed: {
                reused: [
                    { type: "client", id: "c9", name: "Acme" },
                    { type: "project", id: "p9", name: "Launch" },
                    { type: "task", id: "ta9", name: "Build" },
                    { type: "tag", id: "tg9", name: "Deep Work" },
                ],
            },
        });
        expect(ctx.state.clients).toHaveLength(1);
        expect(ctx.state.projects).toHaveLength(1);
    });

    it("reuses an active project and an equivalent Unicode tag without creating namesakes", async () => {
        const ctx = fakeContext({
            projects: [{ id: "old", name: "Roadmap", archived: true }, { id: "current", name: "Roadmap" }],
            tags: [{ id: "shared", name: "Cafe\u0301" }],
        });
        const result = parse(await createWorkPackage(ctx, { project: "Roadmap", tag: "Café" }));
        expect(result).toMatchObject({ ids: { projectId: "current" }, changed: {
            reused: [{ id: "current" }, { id: "shared" }],
        } });
        expect(ctx.state.tags).toHaveLength(1);
        expect(ctx.state.projectCreateRequests).toHaveLength(0);
    });

    it("asks for a choice when the only matching project is archived", async () => {
        const ctx = fakeContext({ projects: [{ id: "old", name: "Roadmap", archived: true }] });
        const client = await connect(ctx);
        const result = parse(await client.callTool({
            name: "clockify_create_work_package", arguments: { project: "Roadmap", task: "Follow-up" },
        }));
        expect(result.ok).toBe(false);
        expect(JSON.stringify(result)).toMatch(/archived/i);
        expect(ctx.state.tasks).toHaveLength(0);
        expect(ctx.state.projectCreateRequests).toHaveLength(0);
    });

    it("create_work_package filters clients by name before creating", async () => {
        const ctx = fakeContext({
            clients: [{ id: "c-existing", name: "Acme" }],
        });
        const client = await connect(ctx);

        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { client: "Acme", project: "Launch" },
        });

        const env = parse(res);
        expect(env).toMatchObject({
            ok: true,
            ids: { clientId: "c-existing" },
            changed: {
                reused: [{ type: "client", id: "c-existing", name: "Acme" }],
            },
        });
        expect(ctx.state.clients).toHaveLength(1);
        expect(ctx.state.clientListRequests).toContainEqual(
            expect.objectContaining({ name: "Acme" }),
        );
    });

    it("create_work_package preserves a failed create's upstream code and requires read-back", async () => {
        const ctx = fakeContext();
        (ctx.client as unknown as { projects: { create: () => Promise<never> } }).projects.create =
            async () => {
                throw Object.assign(new Error("upstream boom"), { statusCode: 500 });
            };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { project: "Launch" },
        });
        const env = parse(res);
        expect(env).toMatchObject({
            error: { code: "clockify_upstream_error" },
            recovery: { retryable: false, hint: expect.stringMatching(/read back/i) },
        });
    });

    it("create_work_package reports an invalid color as invalid_request, not the catch-all", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { project: "Launch", color: "green" },
        });
        expect(parse(res)).toMatchObject({ error: { code: "invalid_request" } });
    });

    it.each([
        ["billable", { billable: "yes" }],
        ["is_public", { is_public: 1 }],
        ["color", { color: "not-a-hex-color" }],
    ] as const)(
        "createWorkPackage rejects invalid project %s before mutation",
        async (_field, invalid) => {
            const ctx = fakeContext();

            await expect(createWorkPackage(ctx, { project: "Launch", ...invalid })).rejects.toThrow(
                /billable|is_public|color/i,
            );
            expect(ctx.state.projects).toHaveLength(0);
            expect(ctx.state.clients).toHaveLength(0);
        },
    );

    it("createWorkPackage forwards color/billable/is_public to projects.create", async () => {
        const ctx = fakeContext();
        await createWorkPackage(ctx, {
            project: "Launch",
            color: "#FF00FF",
            billable: false,
            is_public: true,
        });
        expect(ctx.state.projectCreateRequests[0]).toMatchObject({
            name: "Launch",
            color: "#FF00FF",
            billable: false,
            isPublic: true,
        });
    });

    it("log_work accepts names, resolves them, and returns entry change guidance", async () => {
        const ctx = fakeContext({
            projects: [{ id: "p9", name: "Launch" }],
            tasks: [{ id: "ta9", name: "Build", projectId: "p9" }],
            tags: [{ id: "tg9", name: "Deep Work" }],
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_log_work",
            arguments: {
                description: "Ship workflows",
                start: "2026-05-26T09:00:00.000Z",
                end: "2026-05-26T10:00:00.000Z",
                project: "Launch",
                task: "Build",
                tag: "Deep Work",
                billable: false,
            },
        });
        const env = parse(res);
        expect(env).toMatchObject({
            ok: true,
            entity: "entry",
            ids: { entryId: "e1", projectId: "p9", taskId: "ta9" },
            changed: { created: [{ type: "entry", id: "e1", name: "Ship workflows" }] },
            next: [{ tool: "clockify_review_day" }, { tool: "clockify_fix_entry" }],
        });
        expect(ctx.state.entries[0]).toMatchObject({ billable: false });
    });

    it("log_work emits a clarification receipt when a name matches more than one project", async () => {
        const client = await connect(
            fakeContext({
                projects: [
                    { id: "p1", name: "Launch" },
                    { id: "p2", name: "Launch" },
                ],
            }),
        );
        const res = await client.callTool({
            name: "clockify_log_work",
            arguments: {
                description: "Ship workflows",
                start: "2026-05-26T09:00:00.000Z",
                end: "2026-05-26T10:00:00.000Z",
                project: "Launch",
            },
        });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        expect(env).toMatchObject({
            ok: true,
            action: "clockify_log_work",
            clarification: {
                question: 'More than one project is named "Launch". Which one?',
                field: "project",
                candidates: [
                    { type: "project", id: "p1", name: "Launch" },
                    { type: "project", id: "p2", name: "Launch" },
                ],
            },
        });
        expect((res as { structuredContent?: unknown }).structuredContent).toEqual(env);
    });

    it("log_work accepts durationSeconds as a camelCase alias", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({
            name: "clockify_log_work",
            arguments: {
                description: "Duration alias",
                durationSeconds: 600,
                end: "2026-05-26T12:30:00.000Z",
            },
        });
        const env = parse(res);
        expect(env).toMatchObject({
            ok: true,
            data: {
                start: "2026-05-26T12:20:00.000Z",
                end: "2026-05-26T12:30:00.000Z",
            },
        });
    });

    it("setup_webhook dry-runs, confirms once, and rejects token replay", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const args = {
            name: "Audit",
            url: "https://example.com/clockify",
            webhook_event: "NEW_TIME_ENTRY",
        };
        const directRes = await client.callTool({
            name: "clockify_setup_webhook",
            arguments: args,
        });
        expect(directRes.isError).toBe(true);
        expect(parse(directRes)).toMatchObject({
            ok: false,
            recovery: { tool: "clockify_setup_webhook", args: { dry_run: true } },
        });

        const previewRes = await client.callTool({
            name: "clockify_setup_webhook",
            arguments: { ...args, dry_run: true },
        });
        const preview = parse(previewRes);
        expect(preview).toMatchObject({
            ok: true,
            entity: "confirmation",
            data: {
                preview: expect.objectContaining({
                    workspaceId: "ws-1",
                    body: expect.objectContaining({
                        name: "Audit",
                        triggerSourceType: "WORKSPACE_ID",
                        triggerSource: ["ws-1"],
                    }),
                }),
            },
        });
        expect(ctx.state.webhookCreates).toBe(0);

        const confirmToken = (preview.data as { confirm_token: string }).confirm_token;
        const createRes = await client.callTool({
            name: "clockify_setup_webhook",
            arguments: { ...args, confirm_token: confirmToken },
        });
        expect(parse(createRes)).toMatchObject({
            ok: true,
            entity: "webhook",
            changed: { created: [{ type: "webhook", id: "wh-1", name: "Audit" }] },
        });
        expect(ctx.state.webhookCreates).toBe(1);
        expect(ctx.state.webhookRequests).toEqual([
            {
                workspaceId: "ws-1",
                body: expect.objectContaining({
                    triggerSourceType: "WORKSPACE_ID",
                    triggerSource: ["ws-1"],
                }),
            },
        ]);

        const replayRes = await client.callTool({
            name: "clockify_setup_webhook",
            arguments: { ...args, confirm_token: confirmToken },
        });
        expect(replayRes.isError).toBe(true);
        expect(parse(replayRes)).toMatchObject({
            ok: false,
            error: { code: "invalid_request", confirmation: "unavailable" },
            recovery: { hint: expect.stringMatching(/read back/i), retryable: false },
        });
    });

    it("setup_webhook refuses an SSRF/private-host callback URL end-to-end, even on dry_run", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        for (const url of [
            "https://169.254.169.254/hook",
            "https://10.0.0.5/hook",
            "https://localhost/hook",
            "http://example.com/hook",
        ]) {
            const res = await client.callTool({
                name: "clockify_setup_webhook",
                arguments: { name: "Audit", url, webhook_event: "NEW_TIME_ENTRY", dry_run: true },
            });
            expect(res.isError).toBe(true);
            expect(parse(res)).toMatchObject({ ok: false });
        }
        expect(ctx.state.webhookCreates).toBe(0);
    });

    it("request_time_off (DAYS policy) builds period:{start,days} and omits end", async () => {
        const ctx = fakeContext();
        const submits: Array<Record<string, unknown>> = [];
        (ctx.client.timeOff as { submit: unknown }).submit = async (
            body: Record<string, unknown>,
        ) => {
            submits.push(body);
            return { id: "to-1", ...body };
        };
        const client = await connect(ctx);
        const args = { policy_id: "pol-1", start: "2026-07-01", days: 3 };
        const previewRes = await client.callTool({
            name: "clockify_request_time_off",
            arguments: { ...args, dry_run: true },
        });
        const preview = parse(previewRes);
        expect(
            (
                preview.data as {
                    preview: {
                        body: { note: string; timeOffPeriod: { period: Record<string, unknown> } };
                    };
                }
            ).preview.body,
        ).toMatchObject({ note: "" });
        expect(
            (
                preview.data as {
                    preview: { body: { timeOffPeriod: { period: Record<string, unknown> } } };
                }
            ).preview.body.timeOffPeriod.period,
        ).toEqual({ start: "2026-07-01", days: 3 });

        const confirmToken = (preview.data as { confirm_token: string }).confirm_token;
        const createRes = await client.callTool({
            name: "clockify_request_time_off",
            arguments: { ...args, confirm_token: confirmToken },
        });
        expect(createRes.isError).toBeFalsy();
        const period = (submits[0]?.body as { timeOffPeriod: { period: Record<string, unknown> } })
            .timeOffPeriod.period;
        expect((submits[0]?.body as { note?: string }).note).toBe("");
        expect(period).toEqual({ start: "2026-07-01", days: 3 });
        expect("end" in period).toBe(false);
    });

    it("request_time_off errors before any write when neither end nor days is given", async () => {
        const ctx = fakeContext();
        let submitted = 0;
        (ctx.client.timeOff as { submit: unknown }).submit = async (
            body: Record<string, unknown>,
        ) => {
            submitted += 1;
            return { id: "to-1", ...body };
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_request_time_off",
            arguments: { policy_id: "pol-1", start: "2026-07-01", dry_run: true },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect(env.ok).toBe(false);
        expect((env.error as { message: string }).message).toMatch(
            /provide either .*end.* or .*days/,
        );
        expect((env.recovery as { tool?: string }).tool).toBe("clockify_time_off_policies_list");
        expect(submitted).toBe(0);
    });

    it("request_time_off rejects end and days together before preview or write", async () => {
        const ctx = fakeContext();
        let submitted = 0;
        (ctx.client.timeOff as { submit: unknown }).submit = async () => {
            submitted += 1;
            return { id: "to-1" };
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_request_time_off",
            arguments: {
                policy_id: "pol-1",
                start: "2026-07-01",
                end: "2026-07-02",
                days: 2,
                dry_run: true,
            },
        });

        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        expect(submitted).toBe(0);
    });

    it.each([
        ["DAYS start", { start: "2026-02-30", days: 1 }],
        [
            "HOURS end",
            { start: "2026-02-28T09:00:00Z", end: "2026-02-30T17:00:00Z" },
        ],
    ])("request_time_off rejects an impossible %s date before preview or write", async (_case, period) => {
        const ctx = fakeContext();
        let submitted = 0;
        (ctx.client.timeOff as { submit: unknown }).submit = async () => {
            submitted += 1;
            return { id: "to-1" };
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_request_time_off",
            arguments: { policy_id: "pol-1", ...period, dry_run: true },
        });

        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        expect(parse(res)).not.toHaveProperty("data.confirm_token");
        expect(submitted).toBe(0);
    });

    it("invoice confirmation uses stable default dates", async () => {
        const ctx = fakeContext({ clients: [{ id: "c1", name: "Acme" }] });
        const client = await connect(ctx);
        const args = {
            client: "Acme",
            currency: "USD",
            number: "INV-1",
        };
        const previewRes = await client.callTool({
            name: "clockify_invoice_client_work",
            arguments: { ...args, dry_run: true },
        });
        const preview = parse(previewRes);
        expect(preview).toMatchObject({
            ok: true,
            data: {
                preview: expect.objectContaining({
                    issuedDate: expect.stringMatching(/T00:00:00\.000Z$/),
                    dueDate: expect.stringMatching(/T00:00:00\.000Z$/),
                }),
            },
        });

        const confirmToken = (preview.data as { confirm_token: string }).confirm_token;
        const createRes = await client.callTool({
            name: "clockify_invoice_client_work",
            arguments: { ...args, confirm_token: confirmToken },
        });
        expect(parse(createRes)).toMatchObject({
            ok: true,
            entity: "invoice",
            changed: { created: [{ type: "invoice", id: "inv-1" }] },
        });
    });

    it("invoice workflow rejects an impossible datetime prefix before preview or write", async () => {
        const ctx = fakeContext();
        let created = 0;
        (ctx.client.invoices as { create: unknown }).create = async () => {
            created += 1;
            return { id: "inv-1" };
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_invoice_client_work",
            arguments: {
                client_id: "c1",
                currency: "USD",
                number: "INV-BAD-DATE",
                issued_date: "2026-02-30T00:00:00Z",
                dry_run: true,
            },
        });

        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        expect(parse(res)).not.toHaveProperty("data.confirm_token");
        expect(created).toBe(0);
    });

    it("invoice workflow rejects an unsupported note before preview", async () => {
        const client = await connect(fakeContext());
        const tool = (await client.listTools()).tools.find(
            (item) => item.name === "clockify_invoice_client_work",
        );
        const properties = (tool?.inputSchema as { properties?: Record<string, unknown> })
            .properties;
        expect(properties).not.toHaveProperty("note");

        const previewRes = await client.callTool({
            name: "clockify_invoice_client_work",
            arguments: {
                client_id: "c1",
                currency: "USD",
                number: "INV-NOTE",
                note: "must not be silently promised",
                dry_run: true,
            },
        });
        expect(previewRes.isError).toBe(true);
    });

    it("record_expense with no date is confirmable: the default date is stable across dry_run and confirm", async () => {
        const ctx = fakeContext();
        const creates: Array<Record<string, unknown>> = [];
        (ctx.client.expenses as { create: unknown }).create = async (
            body: Record<string, unknown>,
        ) => {
            creates.push(body);
            return { id: "ex-1", ...body };
        };
        const client = await connect(ctx);
        const args = { category: "Travel", amount: 10 };

        const previewRes = await client.callTool({
            name: "clockify_record_expense",
            arguments: { ...args, dry_run: true },
        });
        const preview = parse(previewRes);
        expect(preview).toMatchObject({
            ok: true,
            data: {
                preview: expect.objectContaining({
                    date: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/),
                }),
            },
        });
        expect(creates).toHaveLength(0);

        const confirmToken = (preview.data as { confirm_token: string }).confirm_token;
        const createRes = await client.callTool({
            name: "clockify_record_expense",
            arguments: { ...args, confirm_token: confirmToken },
        });
        expect(createRes.isError).toBeFalsy();
        expect(parse(createRes)).toMatchObject({ ok: true, entity: "expense" });
        expect(creates).toHaveLength(1);
    });

    it("record_expense resolves a category after a full non-final envelope page", async () => {
        const ctx = fakeContext();
        const pages: number[] = [];
        (ctx.client.expenseCategories as { list: unknown }).list = (request: { page: number }) => {
            pages.push(request.page);
            return request.page === 1
                ? responseAware(
                      { categories: Array.from({ length: 200 }, (_, i) => ({ id: `cat-${i}`, name: `Other ${i}` })), count: 201 },
                      false,
                  )
                : responseAware(
                      { categories: [{ id: "cat-meals", name: "Meals" }], count: 201 },
                      true,
                  );
        };
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_record_expense",
            arguments: { category: "Meals", amount: 10, dry_run: true },
        });
        const preview = (parse(result).data as { preview: { categoryId: string } }).preview;

        expect(result.isError).toBeFalsy();
        expect(preview.categoryId).toBe("cat-meals");
        expect(pages).toEqual([1, 2]);
    });

    it("record_expense rejects a malformed category envelope before preview", async () => {
        const ctx = fakeContext();
        (ctx.client.expenseCategories as { list: unknown }).list = () => Promise.resolve({});
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_record_expense",
            arguments: { category: "Meals", amount: 10, dry_run: true },
        });

        expect(result.isError).toBe(true);
        expect(parse(result).error).toMatchObject({ code: "invalid_request" });
    });

    it.each(["2026-02-30", "2026-02-30T00:00:00Z"])(
        "record_expense rejects impossible calendar date %s before the wire",
        async (date) => {
            const ctx = fakeContext();
            const creates: Array<Record<string, unknown>> = [];
            (ctx.client.expenses as { create: unknown }).create = async (
                body: Record<string, unknown>,
            ) => {
                creates.push(body);
                return { id: "ex-1", ...body };
            };
            const client = await connect(ctx);

            const res = await client.callTool({
                name: "clockify_record_expense",
                arguments: { category: "Travel", amount: 10, date, dry_run: true },
            });

            expect(res.isError).toBe(true);
            expect(creates).toHaveLength(0);
        },
    );

    it.each([
        ["amount", { amount: "ten" }],
        ["billable", { amount: 10, billable: "false" }],
    ] as const)(
        "recordExpense rejects invalid %s before preview or mutation",
        async (_field, invalid) => {
            const ctx = fakeContext();
            let creates = 0;
            (ctx.client.expenses as { create: unknown }).create = async () => {
                creates += 1;
                return { id: "ex-1" };
            };

            await expect(
                recordExpense(ctx, {
                    category_id: "cat-1",
                    dry_run: true,
                    ...invalid,
                }),
            ).rejects.toThrow(/amount|billable/i);
            expect(creates).toBe(0);
        },
    );

    it.each([
        ["hours_per_day", { hours_per_day: "8" }],
        ["billable", { hours_per_day: 8, billable: "true" }],
        ["include_non_working_days", { hours_per_day: 8, include_non_working_days: "false" }],
    ] as const)(
        "scheduleWork rejects invalid %s before preview or mutation",
        async (_field, invalid) => {
            const ctx = fakeContext();

            await expect(
                scheduleWork(ctx, {
                    user_id: "user-1",
                    project_id: "project-1",
                    start: "2026-07-01T09:00:00Z",
                    end: "2026-07-01T17:00:00Z",
                    dry_run: true,
                    ...invalid,
                }),
            ).rejects.toThrow(/hours_per_day|billable|include_non_working_days/i);
            expect(ctx.state.schedulingCreates).toBe(0);
        },
    );

    it("recordExpense forwards a populated billable into the request", async () => {
        const ctx = fakeContext();
        expect(
            await recordExpense(ctx, { category_id: "cat-1", amount: 10, billable: false }),
        ).toMatchObject({ billable: false });
    });

    describe("a date that the caller leaves out", () => {
        // 20:00 on 15 December in Los Angeles. In UTC it is the 16th.
        const evening = (calendar: Partial<Pick<Context, "calendar">>) => {
            vi.useFakeTimers({ now: new Date("2026-12-16T04:00:00Z"), toFake: ["Date"] });
            return { ...fakeContext(), ...calendar };
        };
        afterEach(() => {
            vi.useRealTimers();
        });

        it("is today in the account's time zone, for an expense and for an invoice", async () => {
            const ctx = evening({ calendar: async () => ({ timeZone: "America/Los_Angeles", weekStart: "MONDAY" }) });

            expect((await recordExpense(ctx, { category_id: "cat-1", amount: 10 })).date).toMatch(/^2026-12-15/);
            const invoice = await invoiceClientWork(ctx, { client_id: "client", currency: "USD" });
            expect([invoice.issuedDate, invoice.dueDate].map((date) => date.slice(0, 10))).toEqual(["2026-12-15", "2026-12-29"]);
            expect(invoice.number).toBe("MCP-20261215-client");
        });

        it.each([
            ["no calendar", {}],
            ["the fallback calendar", { calendar: async () => workspaceCalendar() }],
        ])("is the UTC day when the account's time zone is not known: %s", async (_case, calendar) => {
            expect((await recordExpense(evening(calendar), { category_id: "cat-1", amount: 10 })).date).toMatch(/^2026-12-16/);
        });
    });

    it("scheduleWork forwards taskId/note/billable/includeNonWorkingDays into the request", async () => {
        const ctx = fakeContext();
        expect(
            await scheduleWork(ctx, {
                user_id: "u1",
                project_id: "p1",
                start: "2026-07-01T09:00:00Z",
                end: "2026-07-01T17:00:00Z",
                hours_per_day: 8,
                billable: false,
                include_non_working_days: true,
                note: "n",
                task_id: "t1",
            }),
        ).toMatchObject({
            billable: false,
            includeNonWorkingDays: true,
            note: "n",
            taskId: "t1",
        });
    });

    it("recoverable workflow errors include a concrete recovery tool", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({
            name: "clockify_log_work",
            arguments: { description: "missing dates" },
        });
        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({
            ok: false,
            error: { code: "invalid_request" },
            recovery: {
                tool: "clockify_review_day",
            },
        });
    });

    it("demo_seed creates the whole DEMO- package and points cleanup at the same prefix", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "x", date: "2026-01-02" },
        });
        expect(res.isError).toBeFalsy();
        const env = parse(res);

        expect(ctx.state.clients[0]?.name).toBe("DEMO-x-client");
        expect(ctx.state.projects[0]?.name).toBe("DEMO-x-project");
        expect(ctx.state.tasks[0]?.name).toBe("DEMO-x-task");
        expect(ctx.state.tags[0]?.name).toBe("DEMO-x-tag");
        expect(ctx.state.entries[0]?.start).toBe("2026-01-02T09:00:00.000Z");
        expect(ctx.state.entries[0]?.end).toBe("2026-01-02T09:15:00.000Z");

        const created = (env.changed as { created?: Array<Record<string, unknown>> }).created ?? [];
        expect(created).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ type: "entry", id: "e1" }),
                expect.objectContaining({ type: "project", id: "p1" }),
            ]),
        );
        expect((env.next as Array<Record<string, unknown>>)[0]).toMatchObject({
            tool: "clockify_demo_cleanup",
            args: { run_id: "x", start: "2026-01-02T00:00:00.000Z", end: "2026-01-03T00:00:00.000Z" },
        });
    });

    it("demo_seed reuses the deterministic entry after rebuilding the server and context", async () => {
        const firstContext = fakeContext();
        const firstClient = await connect(firstContext);
        const request = {
            name: "clockify_demo_seed",
            arguments: { run_id: "retry" },
        };

        const first = await firstClient.callTool(request);
        await teardown();
        teardown = async () => {};
        const secondContext = fakeContext({
            clients: firstContext.state.clients,
            projects: firstContext.state.projects,
            tasks: firstContext.state.tasks,
            tags: firstContext.state.tags,
            entries: firstContext.state.entries,
        });
        const secondClient = await connect(secondContext);
        const second = await secondClient.callTool(request);

        expect(first.isError).toBeFalsy();
        expect(second.isError).toBeFalsy();
        expect(secondContext.state.clients).toHaveLength(1);
        expect(secondContext.state.projects).toHaveLength(1);
        expect(secondContext.state.tasks).toHaveLength(1);
        expect(secondContext.state.tags).toHaveLength(1);
        expect(secondContext.state.entries).toHaveLength(1);
        const secondEnvelope = parse(second);
        expect(secondEnvelope).toMatchObject({
            changed: {
                reused: expect.arrayContaining([
                    { type: "entry", id: "e1", name: "DEMO-retry-entry" },
                ]),
            },
        });
        expect((secondEnvelope.changed as { created?: unknown[] }).created).toBeUndefined();
    });

    it("demo_seed reuses an entry when Clockify spells the same instants with an offset", async () => {
        const ctx = fakeContext({
            clients: [{ id: "c1", name: "DEMO-offset-client" }],
            projects: [{ id: "p1", name: "DEMO-offset-project", clientId: "c1" }],
            tasks: [{ id: "ta1", name: "DEMO-offset-task", projectId: "p1" }],
            tags: [{ id: "tg1", name: "DEMO-offset-tag" }],
            entries: [
                {
                    id: "e-offset",
                    userId: fakeUser.id,
                    workspaceId: "ws-1",
                    description: "DEMO-offset-entry",
                    projectId: "p1",
                    taskId: "ta1",
                    tagIds: ["tg1"],
                    start: "2026-01-02T10:00:00+01:00",
                    end: "2026-01-02T10:15:00+01:00",
                },
            ],
        });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "offset", date: "2026-01-02" },
        });

        expect(result.isError).toBeFalsy();
        expect(ctx.state.entries).toHaveLength(1);
        expect(parse(result)).toMatchObject({
            changed: {
                reused: expect.arrayContaining([
                    { type: "entry", id: "e-offset", name: "DEMO-offset-entry" },
                ]),
            },
        });
    });

    it("demo_seed rejects a conflicting owned entry before creating package objects", async () => {
        const ctx = fakeContext({
            entries: [
                {
                    id: "e-conflict",
                    userId: fakeUser.id,
                    description: "DEMO-conflict-entry",
                    start: "2026-01-02T10:00:00.000Z",
                    end: "2026-01-02T10:15:00.000Z",
                },
            ],
        });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "conflict", date: "2026-01-02" },
        });

        expect(result.isError).toBe(true);
        expect(parse(result)).toMatchObject({
            error: { code: "conflict" },
            recovery: {
                tool: "clockify_demo_cleanup",
                args: { run_id: "conflict", dry_run: true },
            },
        });
        expect(ctx.state.clients).toHaveLength(0);
        expect(ctx.state.projects).toHaveLength(0);
        expect(ctx.state.tasks).toHaveLength(0);
        expect(ctx.state.tags).toHaveLength(0);
        expect(ctx.state.entries).toHaveLength(1);
    });

    it("demo_seed rejects duplicate exact entries before creating package objects", async () => {
        const exact = {
            userId: fakeUser.id,
            workspaceId: "ws-1",
            description: "DEMO-duplicate-entry",
            start: "2026-01-02T09:00:00.000Z",
            end: "2026-01-02T09:15:00.000Z",
        };
        const ctx = fakeContext({
            entries: [
                { id: "e-duplicate-1", ...exact },
                { id: "e-duplicate-2", ...exact },
            ],
        });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "duplicate", date: "2026-01-02" },
        });

        expect(result.isError).toBe(true);
        expect(parse(result)).toMatchObject({ error: { code: "conflict" } });
        expect(ctx.state.clients).toHaveLength(0);
        expect(ctx.state.projects).toHaveLength(0);
        expect(ctx.state.entries).toHaveLength(2);
    });

    it("demo_seed rejects an exact entry attached to a different deterministic package", async () => {
        const ctx = fakeContext({
            clients: [{ id: "c1", name: "DEMO-binding-client" }],
            projects: [
                {
                    id: "p1",
                    name: "DEMO-binding-project",
                    clientId: "c1",
                },
            ],
            tasks: [{ id: "ta1", name: "DEMO-binding-task", projectId: "p1" }],
            tags: [{ id: "tg1", name: "DEMO-binding-tag" }],
            entries: [
                {
                    id: "e-binding",
                    userId: fakeUser.id,
                    workspaceId: "ws-1",
                    description: "DEMO-binding-entry",
                    projectId: "p-other",
                    taskId: "ta1",
                    tagIds: ["tg1"],
                    start: "2026-01-02T09:00:00.000Z",
                    end: "2026-01-02T09:15:00.000Z",
                },
            ],
        });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "binding", date: "2026-01-02" },
        });

        expect(result.isError).toBe(true);
        expect(parse(result)).toMatchObject({ error: { code: "conflict" } });
        expect(ctx.state.projectCreateRequests).toHaveLength(0);
        expect(ctx.state.entries).toHaveLength(1);
    });

    it("demo_seed does not recreate a missing package asset before reporting conflict", async () => {
        const ctx = fakeContext({
            clients: [{ id: "c1", name: "DEMO-partial-client" }],
            projects: [
                {
                    id: "p1",
                    name: "DEMO-partial-project",
                    clientId: "c1",
                },
            ],
            tasks: [{ id: "ta1", name: "DEMO-partial-task", projectId: "p1" }],
            tags: [],
            entries: [
                {
                    id: "e-partial",
                    userId: fakeUser.id,
                    workspaceId: "ws-1",
                    description: "DEMO-partial-entry",
                    projectId: "p1",
                    taskId: "ta1",
                    tagIds: ["tg-missing"],
                    start: "2026-01-02T09:00:00.000Z",
                    end: "2026-01-02T09:15:00.000Z",
                },
            ],
        });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "partial", date: "2026-01-02" },
        });

        expect(result.isError).toBe(true);
        expect(parse(result)).toMatchObject({ error: { code: "conflict" } });
        expect(ctx.state.projectCreateRequests).toHaveLength(0);
        expect(ctx.state.clients).toHaveLength(1);
        expect(ctx.state.projects).toHaveLength(1);
        expect(ctx.state.tasks).toHaveLength(1);
        expect(ctx.state.tags).toHaveLength(0);
        expect(ctx.state.entries).toHaveLength(1);
    });

    it("demo_seed finds and reuses an exact match beyond the first result page", async () => {
        const ctx = fakeContext({
            clients: [{ id: "c1", name: "DEMO-paged-client" }],
            projects: [{ id: "p1", name: "DEMO-paged-project", clientId: "c1" }],
            tasks: [{ id: "ta1", name: "DEMO-paged-task", projectId: "p1" }],
            tags: [{ id: "tg1", name: "DEMO-paged-tag" }],
            timeEntryPages: {
                1: Array.from({ length: 200 }, (_, index) => ({
                    id: `other-${index}`,
                    description: `other-${index}`,
                })),
                2: [
                    {
                        id: "e-paged",
                        userId: fakeUser.id,
                        workspaceId: "ws-1",
                        description: "DEMO-paged-entry",
                        projectId: "p1",
                        taskId: "ta1",
                        tagIds: ["tg1"],
                        start: "2026-01-02T09:00:00.000Z",
                        end: "2026-01-02T09:15:00.000Z",
                    },
                ],
            },
        });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "paged", date: "2026-01-02" },
        });

        expect(result.isError).toBeFalsy();
        expect(ctx.state.timeEntryListRequests.map((request) => request.page)).toEqual([1, 2]);
        expect(
            ctx.state.timeEntryListRequests.every(
                (request) => request.description === "DEMO-paged-entry",
            ),
        ).toBe(true);
        expect(parse(result)).toMatchObject({
            changed: {
                reused: expect.arrayContaining([
                    { type: "entry", id: "e-paged", name: "DEMO-paged-entry" },
                ]),
            },
        });
    });

    it("demo_seed fails closed when the bounded entry search cannot reach a terminal page", async () => {
        const fullPages = Object.fromEntries(
            Array.from({ length: 50 }, (_, pageIndex) => [
                pageIndex + 1,
                Array.from({ length: 200 }, (_, rowIndex) => ({
                    id: `other-${pageIndex}-${rowIndex}`,
                    description: `other-${pageIndex}-${rowIndex}`,
                })),
            ]),
        );
        const ctx = fakeContext({ timeEntryPages: fullPages });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "bounded" },
        });

        expect(result.isError).toBe(true);
        expect(ctx.state.timeEntryListRequests).toHaveLength(50);
        expect(ctx.state.clients).toHaveLength(0);
        expect(ctx.state.entries).toHaveLength(0);
    });

    it("demo_seed fails closed when Clockify repeats a full non-terminal page", async () => {
        const repeatedPage = Array.from({ length: 200 }, (_, index) => ({
            id: `repeated-${index}`,
            description: `other-${index}`,
        }));
        const ctx = fakeContext({
            timeEntryPages: { 1: repeatedPage, 2: repeatedPage },
        });
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "repeated" },
        });

        expect(result.isError).toBe(true);
        expect(ctx.state.timeEntryListRequests).toHaveLength(2);
        expect(ctx.state.clients).toHaveLength(0);
        expect(ctx.state.entries).toHaveLength(0);
    });

    it("demo_seed rejects impossible calendar dates before reading or mutating Clockify", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const result = await client.callTool({
            name: "clockify_demo_seed",
            arguments: { run_id: "bad-date", date: "2026-02-31" },
        });

        expect(result.isError).toBe(true);
        expect(ctx.state.timeEntryListRequests).toHaveLength(0);
        expect(ctx.state.clients).toHaveLength(0);
        expect(ctx.state.entries).toHaveLength(0);
    });

    it("previews 30 UTC days ending after today when cleanup has no bounds", async () => {
        const today = new Date().toISOString().slice(0, 10);
        const tomorrow = Date.parse(today) + 86_400_000;
        const first = tomorrow - 30 * 86_400_000;
        const at = (ms: number) => ({ description: "DEMO-window-entry", timeInterval: { start: new Date(ms).toISOString() } });
        const ctx = fakeContext({
            entries: [{ id: "before", ...at(first - 1) }, { id: "first", ...at(first) }, { id: "last", ...at(tomorrow - 1) }, { id: "after", ...at(tomorrow) }],
        });
        const client = await connect(ctx);
        const res = await client.callTool({name: "clockify_demo_cleanup", arguments: {prefix: "DEMO-window", dry_run: true}});
        expect(res.isError).toBeFalsy();
        expect(ctx.state.timeEntryListRequests[0]).toMatchObject({
            start: new Date(first - 14 * 3_600_000).toISOString(),
            end: new Date(tomorrow + 14 * 3_600_000).toISOString(),
        });
        expect((parse(res).data as { preview: { entries: number } }).preview.entries).toBe(2);
    });

    it("demo_cleanup discovery walks past page 1 of the time-entry sweep", async () => {
        const ctx = fakeContext({
            timeEntryPages: {
                1: Array.from({ length: 200 }, (_, i) => ({ id: `e${i}`, description: `other ${i}` })),
                2: [{ id: "e-demo", description: "DEMO-clean-entry", timeInterval: { start: new Date().toISOString() } }],
            },
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_demo_cleanup",
            arguments: { prefix: "DEMO-clean", dry_run: true },
        });
        expect(res.isError).toBeFalsy();
        const preview = parse(res);
        expect((preview.data as { preview: { entries: number } }).preview.entries).toBe(1);
        expect(
            ctx.state.timeEntryListRequests.every(
                (request) => request.description === "DEMO-clean",
            ),
        ).toBe(true);
    });

    it("demo_cleanup requires dry_run confirmation, then deletes after archiving active parents", async () => {
        const ctx = fakeContext({
            clients: [
                {
                    id: "c-demo",
                    name: "DEMO-clean-client",
                    address: null,
                    email: null,
                    note: null,
                    ccEmails: null,
                },
                { id: "c-other", name: "Other" },
            ],
            projects: [
                { id: "p-demo", name: "DEMO-clean-project", clientId: "c-demo", billable: false, public: false },
                { id: "p-other", name: "Other", clientId: "c-other", billable: false, public: false },
            ],
            tasks: [
                {
                    id: "ta-demo",
                    name: "DEMO-clean-task",
                    projectId: "p-demo",
                    assigneeId: null,
                    assigneeIds: null,
                    userGroupIds: null,
                    billable: false,
                    status: "ACTIVE",
                    budgetEstimate: null,
                    estimate: null,
                },
                { id: "ta-other", name: "Other", projectId: "p-other" },
            ],
            tags: [
                { id: "tg-demo", name: "DEMO-clean-tag" },
                { id: "tg-other", name: "Other" },
            ],
            entries: [
                { id: "e-demo", description: "DEMO-clean-entry", timeInterval: { start: new Date().toISOString() } },
                { id: "e-other", description: "Other" },
            ],
        });
        const client = await connect(ctx);

        const previewRes = await client.callTool({
            name: "clockify_demo_cleanup",
            arguments: { prefix: "DEMO-clean", dry_run: true },
        });
        expect(previewRes.isError).toBeFalsy();
        const preview = parse(previewRes);
        expect(preview.ok).toBe(true);
        expect((preview.data as { preview: Record<string, unknown> }).preview).toMatchObject({
            prefix: "DEMO-clean",
            entries: 1,
            projects: 1,
            tasks: 1,
            tags: 1,
            clients: 1,
        });
        expect(
            [
                ...ctx.state.projectListRequests,
                ...ctx.state.taskListRequests,
                ...ctx.state.tagListRequests,
                ...ctx.state.clientListRequests,
            ].every(
                (request) =>
                    (request as { name?: string }).name === "DEMO-clean",
            ),
        ).toBe(true);
        expect(
            ctx.state.timeEntryListRequests.every(
                (request) => request.description === "DEMO-clean",
            ),
        ).toBe(true);
        const confirmToken = (preview.data as { confirm_token: string }).confirm_token;
        expect(typeof confirmToken).toBe("string");
        const previewRequests = [...ctx.state.cleanupRequests];
        expect(previewRequests).toEqual(
            expect.arrayContaining([
                { type: "task.get", body: expect.objectContaining({ taskId: "ta-demo" }) },
                { type: "client.get", body: expect.objectContaining({ clientId: "c-demo" }) },
            ]),
        );
        expect(ctx.state.clients).toHaveLength(2);
        expect(ctx.state.entries).toHaveLength(2);

        const refused = await client.callTool({
            name: "clockify_demo_cleanup",
            arguments: { prefix: "DEMO-clean" },
        });
        expect(refused.isError).toBe(true);
        expect(parse(refused).ok).toBe(false);
        expect(ctx.state.cleanupRequests).toEqual(previewRequests);

        const res = await client.callTool({
            name: "clockify_demo_cleanup",
            arguments: { prefix: "DEMO-clean", confirm_token: confirmToken },
        });
        expect(res.isError).toBeFalsy();
        expect(parse(res)).toMatchObject({
            ok: true,
            data: { prefix: "DEMO-clean", deleted: 5 },
            changed: {
                deleted: expect.arrayContaining([
                    { type: "entry", id: "e-demo", name: "DEMO-clean-entry" },
                    { type: "task", id: "ta-demo", name: "DEMO-clean-task" },
                    { type: "tag", id: "tg-demo", name: "DEMO-clean-tag" },
                    { type: "project", id: "p-demo", name: "DEMO-clean-project" },
                    { type: "client", id: "c-demo", name: "DEMO-clean-client" },
                ]),
            },
        });
        expect(ctx.state.cleanupRequests).toEqual(
            expect.arrayContaining([
                { type: "entry.delete", body: expect.objectContaining({ timeEntryId: "e-demo" }) },
                { type: "tag.delete", body: expect.objectContaining({ tagId: "tg-demo" }) },
                {
                    type: "task.get",
                    body: expect.objectContaining({ projectId: "p-demo", taskId: "ta-demo" }),
                },
                {
                    type: "task.update",
                    body: expect.objectContaining({
                        projectId: "p-demo",
                        taskId: "ta-demo",
                        body: { name: "DEMO-clean-task", billable: false, status: "DONE" },
                    }),
                },
                { type: "task.delete", body: expect.objectContaining({ taskId: "ta-demo" }) },
                {
                    type: "project.update",
                    body: expect.objectContaining({
                        projectId: "p-demo",
                        name: "DEMO-clean-project",
                        archived: true,
                    }),
                },
                { type: "project.delete", body: expect.objectContaining({ projectId: "p-demo" }) },
                {
                    type: "client.get",
                    body: expect.objectContaining({ clientId: "c-demo" }),
                },
                {
                    type: "client.update",
                    body: expect.objectContaining({
                        clientId: "c-demo",
                        body: { name: "DEMO-clean-client", archived: true },
                    }),
                },
                { type: "client.delete", body: expect.objectContaining({ clientId: "c-demo" }) },
            ]),
        );
        expect(ctx.state.clients).toEqual([{ id: "c-other", name: "Other" }]);
        expect(ctx.state.projects).toEqual([
            { id: "p-other", name: "Other", clientId: "c-other", billable: false, public: false },
        ]);
        expect(ctx.state.tasks).toEqual([{ id: "ta-other", name: "Other", projectId: "p-other" }]);
        expect(ctx.state.tags).toEqual([{ id: "tg-other", name: "Other" }]);
        expect(ctx.state.entries).toEqual([{ id: "e-other", description: "Other" }]);
    });

    it("demo_cleanup refuses a non-demo prefix before any delete", async () => {
        const ctx = fakeContext({
            clients: [{ id: "c-prod", name: "Acme-client" }],
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_demo_cleanup",
            arguments: { prefix: "Acme", dry_run: true },
        });
        expect(res.isError).toBe(true);
        expect((parse(res).error as { message: string }).message).toMatch(/reserved DEMO-/);
        expect((parse(res).error as { code: string }).code).toBe("invalid_request");
        expect(ctx.state.cleanupRequests).toEqual([]);
        expect(ctx.state.clients).toEqual([{ id: "c-prod", name: "Acme-client" }]);
    });

    it("demo_cleanup refuses bounds that are not instants before listing any entry", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_demo_cleanup",
            arguments: { prefix: "DEMO-clean", start: "yesterday", end: "today", dry_run: true },
        });
        expect(res.isError).toBe(true);
        expect(parse(res).error).toMatchObject({ code: "invalid_request", message: expect.stringMatching(/^invalid start "yesterday": .* with Z or an offset/) });
        expect(ctx.state.timeEntryListRequests).toEqual([]);
    });
});

describe("P0 correctness — pagination + validation", () => {
    function bulkEntries(
        n: number,
        overrides: (i: number) => Partial<ClockifyApi.TimeEntry> = () => ({}),
    ) {
        return Array.from({ length: n }, (_, i) => ({
            id: `e${i}`,
            billable: false,
            description: `entry ${i}`,
            isLocked: false,
            projectId: "p1",
            taskId: null,
            tagIds: null,
            customFieldValues: [],
            timeInterval: {
                start: "2026-06-15T09:00:00.000Z",
                end: "2026-06-15T10:00:00.000Z",
            },
            type: "REGULAR" as const,
            userId: fakeUser.id,
            workspaceId: "ws-1",
            ...overrides(i),
        })) satisfies ClockifyApi.TimeEntry[];
    }

    it.each(["clockify_review_day", "clockify_review_week"])("%s rejects either missing bound", async (name) => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        for (const [given, missing] of [["start", "end"], ["end", "start"]] as const) {
            const result = await client.callTool({ name, arguments: { [given]: "2001-01-01" } });
            expect(parse(result)).toMatchObject({ ok: false, error: { code: "invalid_request", message: expect.stringContaining(missing) } });
        }
        expect(ctx.state.timeEntryListRequests).toEqual([]);
    });

    it.each(["clockify_review_day", "clockify_review_week", "clockify_status"])(
        "%s labels raw entry rates in its receipt", async name => {
            const entry = { id: "timer", userId: fakeUser.id, timeInterval: { start: "2026-06-01T08:00:00Z" },
                hourlyRate: { amount: 9901, currency: "CAD" } };
            const client = await connect(fakeContext({ entries: [entry] }));
            const day = name === "clockify_review_day" ? { date: "2026-06-01" } : { week_start: "2026-06-01" };
            const result = await client.callTool({ name, arguments: name === "clockify_status" ? {} : { include_entries: true, ...day } });
            expect(parse(result).data).toMatchObject(name === "clockify_status" ? { runningEntry: entry } : { entries: [entry] });
            expect(result.structuredContent).toMatchObject({ meta: { amountUnit: "minor" } });
            expect(JSON.stringify(result.content)).toContain("minor units (cents) per hour");
        },
    );

    it("review_week constructs the generated listForUser request with exact query names", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_review_week",
            arguments: {
                start: "2026-06-15T00:00:00.000Z",
                end: "2026-06-22T00:00:00.000Z",
            },
        });

        expect(res.isError).toBeFalsy();
        expect(ctx.state.timeEntryListRequests).toEqual([
            {
                workspaceId: "ws-1",
                userId: fakeUser.id,
                start: "2026-06-14T10:00:00.000Z",
                end: "2026-06-22T14:00:00.000Z",
                page: 1,
                "page-size": 200,
            },
        ]);
        expect(ctx.state.timeEntryListRequests[0]).not.toHaveProperty("pageSize");
    });

    it("review_week walks ALL pages, not just the first 200 (no silent truncation)", async () => {
        const ctx = fakeContext({ entries: bulkEntries(250) });
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_review_week", arguments: { week_start: "2026-06-15" } });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        expect(env.ok).toBe(true);
        expect((env.meta as Record<string, unknown>).count).toBe(250);
        expect((env.data as { totals: { entries: number } }).totals.entries).toBe(250);
    });

    it("fix_entry finds an entry past row 200 (pagination, not a 200-row cap)", async () => {
        const ctx = fakeContext({
            entries: bulkEntries(250, (i) => (i === 230 ? { description: "FINDME-unique" } : {})),
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { exact_description: "FINDME-unique", new_description: "fixed-past-200" },
        });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        expect(env.ok).toBe(true);
        expect(ctx.state.entries[230]!.description).toBe("fixed-past-200");
    });

    it("fix_entry passes over an entry without a description", async () => {
        const ctx = fakeContext({
            entries: bulkEntries(2, (i) => ({ description: i === 0 ? null : "FINDME-after-null" })),
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { description_contains: "FINDME", new_description: "fixed-after-null" },
        });
        expect(parse(res)).toMatchObject({ ok: true });
        expect(ctx.state.entries.map((entry) => entry.description)).toEqual([null, "fixed-after-null"]);
    });

    it("fix_entry refuses an ambiguous exact_description and never updates", async () => {
        const ctx = fakeContext({
            entries: bulkEntries(2, () => ({ description: "DUP" })),
        });
        let updates = 0;
        const realUpdate = (
            ctx.client.timeEntries as unknown as {
                update: (b: Record<string, unknown>) => Promise<unknown>;
            }
        ).update;
        (ctx.client.timeEntries as { update: unknown }).update = async (
            body: Record<string, unknown>,
        ) => {
            updates += 1;
            return realUpdate(body);
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { exact_description: "DUP", new_description: "should-not-apply" },
        });
        expect(parse(res)).toMatchObject({ ok: true, clarification: { field: "entry_id", candidates: ctx.state.entries.map(({ id }) => ({ type: "entry", id, name: expect.stringContaining("DUP") as string })) } });
        expect(updates).toBe(0);
        expect(ctx.state.entries.map((e) => e.description)).toEqual(["DUP", "DUP"]);
    });

    it("fix_entry discovers ambiguity across different pages and never updates", async () => {
        const ctx = fakeContext({
            entries: bulkEntries(201, (i) =>
                i === 0 || i === 200 ? { description: "DUP-across-pages" } : {},
            ),
        });
        let updates = 0;
        const realUpdate = (
            ctx.client.timeEntries as unknown as {
                update: (b: Record<string, unknown>) => Promise<unknown>;
            }
        ).update;
        (ctx.client.timeEntries as { update: unknown }).update = async (
            body: Record<string, unknown>,
        ) => {
            updates += 1;
            return realUpdate(body);
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { exact_description: "DUP-across-pages", new_description: "nope" },
        });

        expect((parse(res).clarification as { candidates: unknown[] }).candidates).toHaveLength(2);
        expect(ctx.state.timeEntryListRequests.map((request) => request.page)).toEqual([1, 2]);
        expect(updates).toBe(0);
    });

    it("fix_entry lists five of many matches and says that there can be more", async () => {
        const ctx = fakeContext({ entries: bulkEntries(300, () => ({ description: "standup" })) });
        const client = await connect(ctx);
        const env = parse(await client.callTool({ name: "clockify_fix_entry", arguments: { exact_description: "standup", new_description: "nope" } }));
        const { question, candidates } = env.clarification as { question: string; candidates: unknown[] };
        expect(candidates).toHaveLength(5);
        expect(question).toContain("There can be more");
        expect(ctx.state.timeEntryListRequests).toHaveLength(1);
    });

    it("fix_entry stops on an empty intermediate page under the pagination contract", async () => {
        const ctx = fakeContext({
            timeEntryPages: {
                1: bulkEntries(200),
                2: [],
                3: bulkEntries(1, () => ({ description: "unreachable-match" })),
            },
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { exact_description: "unreachable-match", new_description: "nope" },
        });

        expect(res.isError).toBe(true);
        expect((parse(res).error as { message: string }).message).toMatch(/found 0/);
        expect(ctx.state.timeEntryListRequests.map((request) => request.page)).toEqual([1, 2]);
    });

    it("fix_entry stops at exactly 10k entries before inspecting entry 10,001", async () => {
        const entries = bulkEntries(10_050);
        Object.defineProperty(entries[10_000]!, "description", {
            get: () => {
                throw new Error("entry 10,001 was inspected");
            },
        });
        const ctx = fakeContext({ entries });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { exact_description: "NEVER-MATCHES", new_description: "x" },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect(env.ok).toBe(false);
        expect((env.error as { message: string }).message).toMatch(
            /scanned more than|narrow the window/,
        );
        expect((env.error as { message: string }).message).not.toContain(
            "entry 10,001 was inspected",
        );
    });

    it("fix_entry resolves task & tag names into the update body (was a silent no-op)", async () => {
        const ctx = fakeContext({
            entries: [
                entryRecord({
                    id: "e1",
                    description: "Work",
                    billable: false,
                    projectId: "p9",
                    timeInterval: { start: "2026-06-15T09:00:00.000Z", end: null },
                }),
            ],
            projects: [{ id: "p9", name: "Launch" }],
            tasks: [{ id: "ta9", name: "Build", projectId: "p9" }],
            tags: [{ id: "tg9", name: "Deep Work" }],
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { entry_id: "e1", task: "Build", tag: "Deep Work" },
        });
        expect(res.isError).toBeFalsy();
        const entry = ctx.state.entries[0]!;
        expect(entry.taskId).toBe("ta9");
        expect(entry.tagIds).toEqual(["tg9"]);
    });

    it("clears an explicitly empty entry description", async () => {
        const ctx = fakeContext({ entries: [entryRecord({ id: "entry", description: "old", timeInterval: { start: "2000-01-01T10:00:00Z", end: null } })] });
        const client = await connect(ctx);
        const result = await client.callTool({ name: "clockify_fix_entry", arguments: {entry_id: "entry", description: ""} });
        expect(result.isError).toBeFalsy();
        expect(ctx.state.entries[0]?.description).toBe("");
    });

    it("fix_entry preserves end/projectId/taskId/tagIds/billable on a description-only fix (replace-PUT semantics)", async () => {
        const ctx = fakeContext({
            entries: [
                entryRecord({
                    id: "e1",
                    userId: "u1",
                    description: "Original",
                    billable: true,
                    projectId: "p9",
                    taskId: "ta9",
                    tagIds: ["tg9"],
                    customFieldValues: [
                        {
                            customFieldId: "cf1",
                            sourceType: "PROJECT",
                            value: "keep",
                            timeEntryId: "e1",
                            name: "Customer tier",
                            type: "WORKSPACE",
                        },
                        {
                            customFieldId: "cf2",
                            sourceType: "TIMEENTRY",
                            value: ["alpha", "beta"],
                            timeEntryId: "e1",
                            name: "Labels",
                            type: "TIMEENTRY",
                        },
                    ],
                    timeInterval: {
                        start: "2026-06-15T09:00:00.000Z",
                        end: "2026-06-15T10:00:00.000Z",
                    },
                }),
            ],
        });
        let updateBody: Record<string, unknown> | undefined;
        let updates = 0;
        (ctx.client.timeEntries as { update: unknown }).update = async (
            payload: Record<string, unknown>,
        ) => {
            updates += 1;
            const idx = ctx.state.entries.findIndex((e) => e.id === payload.timeEntryId);
            if (idx === -1) throw Object.assign(new Error("entry not found"), { statusCode: 404 });
            const sent = (payload.body ?? payload) as Record<string, unknown>;
            updateBody = sent;
            const replaced = {
                id: ctx.state.entries[idx]!.id,
                userId: ctx.state.entries[idx]!.userId,
                ...sent,
            };
            ctx.state.entries[idx] = replaced;
            return replaced;
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { entry_id: "e1", new_description: "Updated" },
        });
        expect(res.isError).toBeFalsy();
        const entry = ctx.state.entries[0]!;
        expect(entry.description).toBe("Updated");
        expect(entry.end).toBe("2026-06-15T10:00:00.000Z");
        expect(entry.start).toBe("2026-06-15T09:00:00.000Z");
        expect(entry.projectId).toBe("p9");
        expect(entry.taskId).toBe("ta9");
        expect(entry.tagIds).toEqual(["tg9"]);
        expect(updateBody?.customFields).toEqual([
            { customFieldId: "cf1", sourceType: "PROJECT", value: "keep" },
            { customFieldId: "cf2", value: ["alpha", "beta"] },
        ]);
        expect(entry.customFields).toEqual([
            { customFieldId: "cf1", sourceType: "PROJECT", value: "keep" },
            { customFieldId: "cf2", value: ["alpha", "beta"] },
        ]);
        expect(entry.billable).toBe(true);
        expect(updates).toBe(1);
    });

    describe("fix_entry tag clearing", () => {
        function taggedEntry() {
            return fakeContext({
                entries: [
                    entryRecord({
                        id: "e1",
                        description: "Work",
                        billable: false,
                        tagIds: ["tg1", "tg2"],
                        timeInterval: { start: "2026-06-15T09:00:00.000Z", end: null },
                    }),
                ],
                tags: [{ id: "tg9", name: "Deep Work" }],
            });
        }

        async function fix(ctx: ReturnType<typeof taggedEntry>, args: Record<string, unknown>) {
            let body: Record<string, unknown> | undefined;
            const update = ctx.client.timeEntries.update.bind(ctx.client.timeEntries) as unknown as (
                payload: Record<string, unknown>,
            ) => Promise<unknown>;
            (ctx.client.timeEntries as { update: unknown }).update = async (
                payload: Record<string, unknown>,
            ) => {
                body = (payload.body ?? payload) as Record<string, unknown>;
                return update(payload);
            };
            const client = await connect(ctx);
            const res = await client.callTool({ name: "clockify_fix_entry", arguments: { entry_id: "e1", ...args } });
            expect(res.isError).toBeFalsy();
            return body;
        }

        it("sends tagIds: [] when tag_ids is explicitly empty", async () => {
            expect(await fix(taggedEntry(), { tag_ids: [] })).toMatchObject({ tagIds: [] });
        });

        it("carries the existing tags when tag_ids is omitted", async () => {
            expect(await fix(taggedEntry(), { new_description: "Updated" })).toMatchObject({
                tagIds: ["tg1", "tg2"],
            });
        });

        it("says that an archived tag of the entry is gone when the answer lacks it", async () => {
            const ctx = taggedEntry();
            // entry-rules-2026-12-22.json row 305: a member's PUT answers 200 and drops an archived tag.
            (ctx.client.timeEntries as { update: unknown }).update = async ({ body }: { body: object }) => ({ ...body, id: "e1", tagIds: ["tg1"] });
            const client = await connect(ctx);
            const res = await client.callTool({ name: "clockify_fix_entry", arguments: { entry_id: "e1", new_description: "Updated" } });
            expect(res.structuredContent).toMatchObject({
                ok: true, warnings: [{ code: "value_not_kept", message: expect.stringMatching(/tagIds of the time entry e1\b/) }],
            });
        });

        it("keeps only the resolved tag when tag_ids is empty and tag is given", async () => {
            expect(await fix(taggedEntry(), { tag_ids: [], tag: "Deep Work" })).toMatchObject({
                tagIds: ["tg9"],
            });
        });
    });

    it("fix_entry fails closed before update when a read custom field has no id", async () => {
        const ctx = fakeContext({
            entries: [
                entryRecord({
                    id: "e1",
                    description: "Original",
                    billable: true,
                    customFieldValues: [{ value: "orphaned" }],
                    timeInterval: { start: "2026-06-15T09:00:00.000Z", end: null },
                }),
            ],
        });
        let updates = 0;
        (ctx.client.timeEntries as { update: unknown }).update = async () => {
            updates += 1;
            return {};
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { entry_id: "e1", new_description: "must-not-apply" },
        });

        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({
            ok: false,
            error: {
                code: "invalid_request",
                message: expect.stringMatching(/customFieldValues\[0\]\.customFieldId/),
            },
        });
        expect(updates).toBe(0);
        expect(ctx.state.entries[0]?.description).toBe("Original");
    });

    it("fix_entry fails closed before update on duplicate read custom-field ids", async () => {
        const ctx = fakeContext({
            entries: [
                entryRecord({
                    id: "e1",
                    description: "Original",
                    billable: true,
                    customFieldValues: [
                        { customFieldId: "cf1", value: "first" },
                        { customFieldId: "cf1", value: "second" },
                    ],
                    timeInterval: { start: "2026-06-15T09:00:00.000Z", end: null },
                }),
            ],
        });
        let updates = 0;
        (ctx.client.timeEntries as { update: unknown }).update = async () => {
            updates += 1;
            return {};
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { entry_id: "e1", new_description: "must-not-apply" },
        });

        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({
            ok: false,
            error: {
                code: "invalid_request",
                message: expect.stringMatching(/customFieldValues\[1\]\.customFieldId/),
            },
        });
        expect(updates).toBe(0);
    });

    it("fix_entry fails closed before update on a non-JSON custom-field value", async () => {
        const ctx = fakeContext({
            entries: [
                entryRecord({
                    id: "e1",
                    description: "Original",
                    billable: true,
                    customFieldValues: [{ customFieldId: "cf1", value: Number.NaN }],
                    timeInterval: { start: "2026-06-15T09:00:00.000Z", end: null },
                }),
            ],
        });
        let updates = 0;
        (ctx.client.timeEntries as { update: unknown }).update = async () => {
            updates += 1;
            return {};
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { entry_id: "e1", new_description: "must-not-apply" },
        });

        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({
            ok: false,
            error: {
                code: "invalid_request",
                message: expect.stringMatching(/customFieldValues\[0\]\.value/),
            },
        });
        expect(updates).toBe(0);
    });

    it("fix_entry fails closed before update on an unsupported read sourceType", async () => {
        const ctx = fakeContext({
            entries: [
                entryRecord({
                    id: "e1",
                    description: "Original",
                    billable: true,
                    customFieldValues: [
                        { customFieldId: "cf1", sourceType: "USER", value: "x" },
                    ],
                    timeInterval: { start: "2026-06-15T09:00:00.000Z", end: null },
                }),
            ],
        });
        let updates = 0;
        (ctx.client.timeEntries as { update: unknown }).update = async () => {
            updates += 1;
            return {};
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { entry_id: "e1", new_description: "must-not-apply" },
        });

        expect(res.isError).toBe(true);
        expect(parse(res)).toMatchObject({
            ok: false,
            error: {
                code: "invalid_request",
                message: expect.stringMatching(/customFieldValues\[0\]\.sourceType/),
            },
        });
        expect(updates).toBe(0);
    });

    it("review's running-entry next-action carries no args clockify_stop_work would drop", async () => {
        const ctx = fakeContext({
            entries: [
                {
                    id: "e-running",
                    description: "still going",
                    projectId: "p1",
                    userId: fakeUser.id,
                    workspaceId: "ws-1",
                    timeInterval: { start: "2026-06-15T09:00:00.000Z" },
                },
            ],
        });
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_review_day", arguments: { date: "2026-06-15" } });
        expect(res.isError).toBeFalsy();
        const next = (parse(res).next ?? []) as Array<Record<string, unknown>>;
        const running = next.find((action) => action.tool === "clockify_stop_work");
        expect(running).toBeDefined();
        expect(Object.keys(running!)).toEqual(["tool", "reason"]);
        expect(running!.reason).toContain("e-running");
    });

    it("review honours max_rows: 0 as 'totals only' instead of falling back to 15", async () => {
        const ctx = fakeContext({
            entries: Array.from({ length: 20 }, (_, i) => ({
                id: `e-${i}`,
                description: "",
                userId: fakeUser.id,
                workspaceId: "ws-1",
                timeInterval: {
                    start: "2026-06-15T09:00:00.000Z",
                    end: "2026-06-15T10:00:00.000Z",
                },
            })),
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_review_day",
            arguments: { max_rows: 0, date: "2026-06-15" },
        });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        const data = env.data as {
            issues: unknown[];
            totals: { entries: number };
        };
        expect(data.issues).toEqual([]);
        expect(data.totals.entries).toBe(20);
        expect((env.next as Array<Record<string, unknown>>).map((n) => n.tool)).toEqual([
            "clockify_review_day",
        ]);
    });

    it("review rejects an explicit start+end range with a garbage end (offline, field-named)", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({
            name: "clockify_review_day",
            arguments: { start: "2026-06-01T00:00:00.000Z", end: "garbage" },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect(env.ok).toBe(false);
        expect((env.error as { code: string }).code).toBe("invalid_request");
        expect((env.error as { message: string }).message).toMatch(/invalid end "garbage"/);
    });

    it("log_work rejects a garbage end even when start is supplied (offline, field-named)", async () => {
        const client = await connect(fakeContext({ projects: [{ id: "p9", name: "Launch" }] }));
        const res = await client.callTool({
            name: "clockify_log_work",
            arguments: {
                description: "x",
                start: "2026-06-01T09:00:00.000Z",
                end: "garbage",
                project: "Launch",
            },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect(env.ok).toBe(false);
        expect((env.error as { message: string }).message).toMatch(
            /not a valid ISO 8601 timestamp/,
        );
        expect((env.error as { code: string }).code).toBe("invalid_request");
    });

    it("switch_work preserves the upstream 500 code but requires read-back after dispatch", async () => {
        const ctx = fakeContext({ projects: [{ id: "p9", name: "Launch" }] });
        const upstream = Object.assign(new Error("Clockify upstream failure"), {
            statusCode: 500,
        });
        (ctx.client.timeEntries as { create: unknown }).create = async () => {
            throw upstream;
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_switch_work",
            arguments: { description: "next", project: "Launch" },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect((env.error as { message: string }).message).toMatch(/switch_work:/);
        expect((env.error as { code: string }).code).toBe("clockify_upstream_error");
        expect((env.recovery as { retryable?: boolean }).retryable).toBe(false);
    });

    it("switch_work still reports the stop note when the start rejects with a non-Error", async () => {
        const ctx = fakeContext({ projects: [{ id: "p9", name: "Launch" }] });
        (ctx.client.timeEntries as { create: unknown }).create = async () => throwValue("boom");
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_switch_work",
            arguments: { description: "next", project: "Launch" },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect((env.error as { message: string }).message).toMatch(
            /switch_work: .*starting the new timer failed: boom/,
        );
    });

    it("fix_entry answers an ambiguous description filter with the start and the text of each entry", async () => {
        const client = await connect(
            fakeContext({
                entries: [
                    {
                        id: "e1",
                        description: "standup sync",
                        timeInterval: {
                            start: "2026-06-01T09:00:00Z",
                            end: "2026-06-01T09:30:00Z",
                        },
                    },
                    {
                        id: "e2",
                        description: "standup sync",
                        timeInterval: {
                            start: "2026-06-01T10:00:00Z",
                            end: "2026-06-01T10:30:00Z",
                        },
                    },
                ],
            }),
        );
        const res = await client.callTool({
            name: "clockify_fix_entry",
            arguments: { description_contains: "standup", new_description: "standup" },
        });
        expect(parse(res)).toMatchObject({ ok: true, data: null, clarification: { field: "entry_id", candidates: [
            { type: "entry", id: "e1", name: "2026-06-01T09:00:00Z standup sync" }, { type: "entry", id: "e2", name: "2026-06-01T10:00:00Z standup sync" },
        ] } });
    });

    it("records completed demo package steps when logging the demo entry fails", async () => {
        const ctx = fakeContext();
        Object.assign(ctx.client.timeEntries, { create: async () => { throw new ClockifyApiError({ statusCode: 502 }); } });
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_demo_seed", arguments: {run_id: "partial-entry"} });
        expect(parse(res)).toMatchObject({ ok: false, error: {code: "clockify_upstream_error"},
            changed: {created: expect.arrayContaining(["client", "project", "task", "tag"].map(type => expect.objectContaining({type})))},
            recovery: {retryable: false},
        });
    });

    it("schedule_work reports a missing user/project reference as invalid_request", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({
            name: "clockify_schedule_work",
            arguments: {
                dry_run: true,
                start: "2026-06-01",
                end: "2026-06-07",
                hours_per_day: 8,
            },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect((env.error as { code: string }).code).toBe("invalid_request");
        expect((env.error as { message: string }).message).toMatch(/provide user_id or user/);
    });
});

describe("create_work_package — transactional rollback (P1-2 compose)", () => {
    it("records the archived project when rollback cannot delete it", async () => {
        const ctx = fakeContext();
        Object.assign(ctx.client.tasks, { create: async () => { throw notSent("tasks.create boom"); } });
        Object.assign(ctx.client.projects, { delete: async () => { throw new ClockifyApiError({statusCode: 409}); } });
        const client = await connect(ctx);
        const receipt = parse(await client.callTool({ name: "clockify_create_work_package", arguments: {project: "Launch", task: "Build"} }));
        expect(receipt).toMatchObject({ok: false, changed: {created: [{id: "p1"}], updated: [{type: "project", id: "p1", state: "archived"}]}});
    });

    it("archives the created project with isPublic: true on a Free workspace (updateProject.free-plan-public)", async () => {
        const ctx = fakeContext();
        ctx.workspaceAccess = createWorkspaceAccessMemo(async () => ({ id: "ws-1", featureSubscriptionType: "FREE", workspaceSettings: {} }));
        Object.assign(ctx.client.tasks, { create: async () => { throw notSent("tasks.create boom"); } });
        const client = await connect(ctx);
        await client.callTool({ name: "clockify_create_work_package", arguments: { project: "Launch", task: "Build" } });
        expect(ctx.state.cleanupRequests).toContainEqual({
            type: "project.update",
            body: {
                workspaceId: "ws-1",
                projectId: "p1",
                body: { name: "Launch", billable: false, isPublic: true, archived: true },
            },
        });
    });

    it("rolls back the created client + project when the required task step fails", async () => {
        const ctx = fakeContext();
        (ctx.client.tasks as { create: unknown }).create = async () => {
            Object.assign(ctx.state.clients[0]!, {
                address: "",
                currencyCode: "USD",
                email: "ops@example.test",
                note: "",
                ccEmails: null,
            });
            throw notSent("tasks.create boom");
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { client: "Acme", project: "Launch", task: "Build" },
        });
        expect(res.isError).toBe(true);
        const env = parse(res);
        expect(env.ok).toBe(false);
        expect((env.error as { message: string }).message).toMatch(/failed at task/);
        expect((env.error as { message: string }).message).toMatch(
            /Nothing partial was left behind/,
        );
        expect(ctx.state.cleanupRequests).toEqual(
            expect.arrayContaining([
                { type: "project.update", body: expect.objectContaining({ body: expect.objectContaining({ archived: true }) }) },
                { type: "project.delete", body: expect.objectContaining({}) },
                {
                    type: "client.get",
                    body: { workspaceId: "ws-1", clientId: "c1" },
                },
                {
                    type: "client.update",
                    body: {
                        workspaceId: "ws-1",
                        clientId: "c1",
                        body: {
                            name: "Acme",
                            archived: true,
                            address: "",
                            email: "ops@example.test",
                            note: "",
                        },
                    },
                },
                { type: "client.delete", body: expect.objectContaining({}) },
            ]),
        );
        expect(env.changed).toMatchObject({
            deleted: [{type: "project", id: "p1"}, {type: "client", id: "c1"}],
            updated: [{type: "project", state: "archived"}, {type: "client", state: "archived"}],
        });
        expect(ctx.state.projects).toHaveLength(0);
        expect(ctx.state.clients).toHaveLength(0);
    });

    it.each([
        ["says not to repeat a call whose created client stays, because Clockify refused the cleanup too", true],
        ["may be repeated when the cleanup removed the created client", false],
    ])("%s", async (_name, stays) => {
        const refused = () => new ClockifyApiError({
            statusCode: 429, body: { message: "Too many requests!" }, rawResponse: new Response(null, { headers: { "Retry-After": "0" } }),
        });
        const ctx = fakeContext();
        Object.assign(ctx.client.projects, {
            create: async () => {
                Object.assign(ctx.state.clients[0]!, { address: "", email: "", note: "", ccEmails: null });
                throw refused();
            },
        });
        if (stays) Object.assign(ctx.client.clients, { update: async () => { throw refused(); } });
        const client = await connect(ctx);
        const reply = parse(await client.callTool({ name: "clockify_create_work_package", arguments: { client: "Acme", project: "Launch" } }));

        expect(reply).toMatchObject({ ok: false, error: { status: 429 }, recovery: { retryable: !stays }, changed: { created: [{ type: "client", id: "c1" }] } });
        expect((reply.error as { stage?: string }).stage).toBe(stays ? "partially_applied" : undefined);
        const { hint } = reply.recovery as { hint: string };
        if (stays) expect(hint).toBe("Part of this call was applied and stays. Read back the affected records before repeating the call.");
        else expect(hint).not.toContain("Part of this call was applied");
        expect(ctx.state.clients).toHaveLength(stays ? 1 : 0);
    });

    it("never reports a clean workspace after the create of the project's client timed out", async () => {
        const ctx = fakeContext();
        (ctx.client.clients as { create: unknown }).create = async () => {
            throw new ClockifyApiTimeoutError("Request timed out");
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { client: "Acme", project: "Launch" },
        });
        expect(res.isError).toBe(true);
        const message = ((parse(res).error as { message: string }).message);
        expect(message).toMatch(/failed at client/);
        expect(message).not.toMatch(/Nothing partial was left behind/);
        expect(message).toMatch(/client failed with an ambiguous outcome/);
        expect(message).toMatch(/verify/);
        expect(ctx.state.projects).toHaveLength(0);
    });

    it("surfaces possibly_committed on a successful package when a tag answered 502", async () => {
        const ctx = fakeContext({ projects: [{ id: "p9", name: "Launch" }] });
        (ctx.client.tags as { create: unknown }).create = async () => {
            throw new ClockifyApiError({ message: "Bad Gateway", statusCode: 502 });
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { tag: "urgent", project_id: "p9" },
        });
        expect(res.isError).not.toBe(true);
        const env = parse(res);
        expect(env.ok).toBe(true);
        const warnings = env.warnings as Array<{ code?: string; message: string }>;
        const committed = warnings.filter((w) => w.code === "possibly_committed");
        expect(committed).toHaveLength(1);
        expect(committed[0]!.message).toMatch(/tag:urgent failed with an ambiguous outcome/);
        expect(committed[0]!.message).toMatch(/verify/);
    });

    it("never reports a clean workspace when the required project create answered 502", async () => {
        const ctx = fakeContext();
        (ctx.client.projects as { create: unknown }).create = async () => {
            throw new ClockifyApiError({ message: "Bad Gateway", statusCode: 502 });
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { project: "Launch" },
        });
        expect(res.isError).toBe(true);
        const message = ((parse(res).error as { message: string }).message);
        expect(message).not.toMatch(/Nothing partial was left behind/);
        expect(message).toMatch(/project failed with an ambiguous outcome/);
    });

    it("keeps the new client when the answer to the project create is lost, and the repeat uses both records", async () => {
        const ctx = fakeContext();
        const { create } = ctx.client.projects as { create: (request: unknown) => Promise<unknown> };
        Object.assign(ctx.client.projects, {
            create: async (request: unknown) => {
                await create(request);
                throw new ClockifyApiError({ message: "Bad Gateway", statusCode: 502 });
            },
        });
        const client = await connect(ctx);
        const call = { name: "clockify_create_work_package", arguments: { client: "Acme", project: "Launch" } };
        const first = parse(await client.callTool(call));
        expect(first).toMatchObject({ ok: false, error: { stage: "partially_applied" }, recovery: { retryable: false }, changed: { created: [{ type: "client", id: "c1" }] } });
        expect((first.error as { message: string }).message).toContain("Kept client Acme");
        expect(ctx.state.cleanupRequests).toEqual([]);

        expect(parse(await client.callTool(call))).toMatchObject({ ok: true, ids: { clientId: "c1", projectId: "p1" } });
        expect(ctx.state.clients).toHaveLength(1);
        expect(ctx.state.projects).toHaveLength(1);
    });

    it("keeps the clean note when a lookup fails before any write (ambiguous project name)", async () => {
        const ctx = fakeContext({
            projects: [
                { id: "p1", name: "Launch" },
                { id: "p2", name: "Launch" },
            ],
        });
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { project: "Launch" },
        });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(parse(res))).toMatch(/Nothing partial was left behind/);
    });

    it("does NOT roll back a REUSED project when a later step fails", async () => {
        const ctx = fakeContext({ projects: [{ id: "p9", name: "Launch" }] });
        (ctx.client.tasks as { create: unknown }).create = async () => {
            throw new Error("tasks.create 400");
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_create_work_package",
            arguments: { project: "Launch", task: "Build" },
        });
        expect(res.isError).toBe(true);
        expect(ctx.state.projects).toEqual([{ id: "p9", name: "Launch" }]);
        expect(ctx.state.cleanupRequests).not.toContainEqual(
            expect.objectContaining({ type: "project.delete" }),
        );
    });
});
