import { readFileSync } from "node:fs";

import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { MissingCredentialsError } from "../src/client.js";
import { PACKAGE_VERSION } from "../src/generated/version.js";
import { createWorkspaceAccessMemo } from "../src/workspace-diagnostics.js";

import { connectEach } from "./harness.js";
import { clientRecord, taskRecord } from "./records.js";

const MANIFEST = new URL("../../spec/surface/mcp-tool-manifest.json", import.meta.url);
const fakeUser = { id: "user-1", email: "alice@example.com", name: "Alice" };

function fakeContext(overrides?: {
    clientsUpdate?: (req: unknown) => Promise<unknown>;
    listForUser?: (req: Record<string, unknown>) => Promise<unknown>;
    projectsCreate?: (req: unknown) => Promise<unknown>;
    projectsGet?: (req: unknown) => Promise<unknown>;
    projectsList?: (req: unknown) => PromiseLike<unknown[]>;
    projectsUpdate?: (req: unknown) => Promise<unknown>;
    timeEntriesCreate?: (req: unknown) => Promise<unknown>;
}): Context {
    return {
        workspaceId: "ws-1",
        client: {
            users: { getCurrentUser: async () => fakeUser },
            timeEntries: {
                listInProgress: async () => {
                    throw new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });
                },
                listForUser: overrides?.listForUser ?? (async () => []),
                create: overrides?.timeEntriesCreate ?? (async (body: Record<string, unknown>) => ({ id: "te-1", ...body })),
                updateForUser: async (req: Record<string, unknown>) => ({
                    id: "te-1",
                    stopped: true,
                    ...req,
                }),
                delete: async () => ({}),
            },
            projects: {
                list: overrides?.projectsList ?? (async () => [{ id: "p1", name: "Proj" }]),
                create:
                    overrides?.projectsCreate ??
                    (async (body: Record<string, unknown>) => ({ id: "p2", ...body })),
                get:
                    overrides?.projectsGet ??
                    (async () => ({ id: "p1", name: "Proj", billable: true, public: true })),
                update: overrides?.projectsUpdate ?? (async (req: unknown) => req),
            },
            clients: {
                list: async () => [],
                create: async (body: Record<string, unknown>) => ({ id: "c1", ...body }),
                get: async () => clientRecord({ id: "c1", name: "Client" }),
                update: overrides?.clientsUpdate ?? (async (req: unknown) => req),
            },
            tasks: {
                list: async () => [],
                get: async () => taskRecord({ id: "t1" }),
                update: async (req: unknown) => req,
                delete: async () => ({}),
            },
            tags: {
                list: async () => [],
                create: async (body: Record<string, unknown>) => ({ id: "t1", ...body }),
            },
        } as never,
    };
}

function responseAware<T>(data: T, headers: Record<string, string>) {
    const promise = Promise.resolve(data) as Promise<T> & {
        withRawResponse(): Promise<{ data: T; rawResponse: { headers: Headers } }>;
    };
    promise.withRawResponse = async () => ({
        data,
        rawResponse: { headers: new Headers(headers) },
    });
    return promise;
}

const connect = connectEach({ discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full" } });

describe("@apet97/clockify115-mcp", () => {
    it("advertises every tool of the committed manifest", async () => {
        const client = await connect(fakeContext());
        const list = await client.listTools();
        const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as { tools: Array<{ name: string }> };
        expect(list.tools.map((t) => t.name).sort()).toEqual(manifest.tools.map((tool) => tool.name).sort());
    });

    it("advertises the generated package version", async () => {
        const client = await connect(fakeContext());
        expect(client.getServerVersion()).toEqual({
            name: "@apet97/clockify115-mcp",
            version: PACKAGE_VERSION,
        });
    });

    it("clockify_timer_start creates a running entry and emits a created receipt", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({
            name: "clockify_timer_start",
            arguments: { description: "writing tests", projectId: "p-9", billable: true },
        });
        expect(res.isError).toBeFalsy();
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "{}");
        expect(parsed.ok).toBe(true);
        expect(parsed.data.body.description).toBe("writing tests");
        expect(parsed.data.body.projectId).toBe("p-9");
        expect(parsed.data.body.billable).toBe(true);
        expect(typeof parsed.data.body.start).toBe("string");
        expect(parsed.changed.created[0].type).toBe("time_entry");
    });

    it("advertises agent-ready metadata for every tool", async () => {
        const client = await connect(fakeContext());
        const tools = (await client.listTools()).tools;

        const weakDescriptions = tools
            .filter(
                (tool) =>
                    !tool.title?.trim() ||
                    !tool.description?.trim() ||
                    tool.description.length < 10,
            )
            .map((tool) => ({
                name: tool.name,
                title: tool.title ?? "",
                descriptionLength: tool.description?.length ?? 0,
            }));
        const missingAnnotations = tools
            .filter((tool) => !tool.annotations)
            .map((tool) => tool.name);

        expect(weakDescriptions).toEqual([]);
        expect(missingAnnotations).toEqual([]);
    });

    it("does not advertise unsupported webhook trigger-source types", async () => {
        const client = await connect(fakeContext());
        const tools = (await client.listTools()).tools;
        const setup = tools.find((tool) => tool.name === "clockify_setup_webhook");
        const create = tools.find((tool) => tool.name === "clockify_webhooks_create");
        const supported = (
            create?.inputSchema.properties?.triggerSourceType as { enum?: string[] } | undefined
        )?.enum;
        const documented = setup?.description?.match(/\b[A-Z]+_ID\b/g) ?? [];

        expect(setup?.description).not.toContain("USER_GROUP_ID");
        expect(supported).not.toContain("USER_GROUP_ID");
        expect(documented.every((value) => supported?.includes(value))).toBe(true);
    });

    it("advertises strict top-level input schemas for ordinary tools", async () => {
        const client = await connect(fakeContext());
        const tool = (await client.listTools()).tools.find(
            (item) => item.name === "clockify_projects_create",
        );

        expect(tool?.inputSchema).toMatchObject({ additionalProperties: false });
    });

    it("rejects unknown top-level inputs instead of silently dropping write intent", async () => {
        let calls = 0;
        const client = await connect(
            fakeContext({
                projectsCreate: async () => {
                    calls += 1;
                    return { id: "p2" };
                },
            }),
        );
        const result = await client.callTool({
            name: "clockify_projects_create",
            arguments: { name: "Audit project", billablee: false },
        });

        expect(result.isError).toBe(true);
        expect(calls).toBe(0);
    });

    it("rejects unknown top-level inputs on tools with no declared arguments", async () => {
        const client = await connect(fakeContext());
        const result = await client.callTool({
            name: "clockify_status",
            arguments: { unexpected: true },
        });

        expect(result.isError).toBe(true);
    });

    it("advertises a structured output schema for every tool", async () => {
        const client = await connect(fakeContext());
        const tools = (await client.listTools()).tools;

        const missingOutputSchema = tools
            .filter((tool) => !tool.outputSchema)
            .map((tool) => tool.name);
        const weakOutputSchema = tools
            .filter((tool) => tool.outputSchema && !("properties" in tool.outputSchema))
            .map((tool) => tool.name);

        expect(missingOutputSchema).toEqual([]);
        expect(weakOutputSchema).toEqual([]);
    });

    it("advertises guide resources and workflow prompt", async () => {
        const client = await connect(fakeContext());
        const resources = await client.listResources();
        const prompts = await client.listPrompts();

        expect(resources.resources.map((resource) => resource.uri).sort()).toEqual([
            "clockify://guide/agent-mode",
            "clockify://guide/axioms",
            "clockify://guide/safety",
            "clockify://guide/which-tool",
            "clockify://guide/workflows",
            "clockify://mcp/doctor",
            "ui://clockify115/reports-dashboard",
        ]);
        expect(prompts.prompts.map((prompt) => prompt.name)).toContain("clockify-workflow-plan");
        expect(prompts.prompts.map((prompt) => prompt.name)).toContain("clockify-getting-started");

        const cookbook = await client.readResource({ uri: "clockify://guide/workflows" });
        expect((cookbook.contents[0] as { text?: string }).text).toContain("clockify_status");

        const doctor = await client.readResource({ uri: "clockify://mcp/doctor" });
        expect((doctor.contents[0] as { text?: string }).text).toContain(
            "no-network diagnostics checklist",
        );
        expect((doctor.contents[0] as { text?: string }).text).toContain("CLOCKIFY_API_KEY");
    });

    it("clockify_status returns the canonical envelope", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({ name: "clockify_status", arguments: {} });
        expect(res.isError).toBeFalsy();
        const text = (res.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
        const parsed = JSON.parse(text);
        expect(parsed.ok).toBe(true);
        expect(parsed.data.workspaceId).toBe("ws-1");
        expect(parsed.data.user.email).toBe("alice@example.com");
        expect(parsed.data.runningEntry).toBeNull();
        expect(parsed.next).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ tool: "clockify_review_day" }),
                expect.objectContaining({ tool: "clockify_start_work" }),
            ]),
        );
        expect(parsed.next).not.toContainEqual(expect.objectContaining({ tool: "clockify_create_work_package" }));
    });

    it("clockify_status surfaces the CURRENT user's running timer via the self-scoped lookup", async () => {
        const requests: Array<Record<string, unknown>> = [];
        const client = await connect(
            fakeContext({
                listForUser: async (req) => {
                    requests.push(req);
                    return [{ id: "te-9", userId: "user-1", timeInterval: { start: "2026-06-01T08:00:00Z", end: null } }];
                },
            }),
        );
        const res = await client.callTool({ name: "clockify_status", arguments: {} });
        expect(res.isError).toBeFalsy();
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "{}");
        expect(parsed.data.runningEntry.id).toBe("te-9");
        expect(parsed.next[1].tool).toBe("clockify_stop_work");
        expect(requests).toEqual([{ workspaceId: "ws-1", userId: "user-1", "in-progress": true, "page-size": 1 }]);
    });

    it("clockify_status ignores a returned entry that is not the caller's running timer", async () => {
        for (const entry of [
            { id: "te-9", userId: "user-2" },
            { id: "te-9", userId: "user-1", timeInterval: { end: "2026-06-01T09:00:00Z" } },
        ]) {
            const client = await connect(fakeContext({ listForUser: async () => [entry] }));
            const res = await client.callTool({ name: "clockify_status", arguments: {} });
            const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "{}");
            expect(parsed.data.runningEntry).toBeNull();
            expect(parsed.next[1].tool).toBe("clockify_start_work");
        }
    });

    it("clockify_status returns a 401-class recovery hint when auth fails", async () => {
        const ctx = {
            workspaceId: "ws-1",
            client: {
                users: {
                    getCurrentUser: async () => {
                        throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
                    },
                },
                timeEntries: { listForUser: async () => [] },
            },
        } as unknown as Context;
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_status", arguments: {} });
        expect(res.isError).toBe(true);
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
        expect(parsed.error.code).toBe("auth_or_permission");
        expect(parsed.recovery.hint).toContain("Profile");
        expect(parsed.recovery.hint).toContain("clockify-getting-started");
        expect(parsed.recovery.retryable).toBe(false);
    });

    it("clockify_status points an unconfigured server at the getting-started prompt", async () => {
        const error = new MissingCredentialsError(["CLOCKIFY_API_KEY", "CLOCKIFY_WORKSPACE_ID"]);
        const fail = (): never => {
            throw error;
        };
        const ctx = {
            get client() {
                return fail();
            },
            get workspaceId() {
                return fail();
            },
        } as unknown as Context;
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_status", arguments: {} });
        expect(res.isError).toBe(true);
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
        expect(parsed.error.code).toBe("setup_required");
        expect(parsed.recovery.hint).toContain("clockify-getting-started");
    });

    it("clockify_status keeps the plain failure-class hint for non-credential errors", async () => {
        const ctx = {
            workspaceId: "ws-1",
            client: {
                users: {
                    getCurrentUser: async () => {
                        throw Object.assign(new Error("Service Unavailable"), { statusCode: 503 });
                    },
                },
                timeEntries: { listForUser: async () => [] },
            },
        } as unknown as Context;
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_status", arguments: {} });
        expect(res.isError).toBe(true);
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]!.text);
        expect(parsed.error.code).toBe("clockify_upstream_error");
        expect(parsed.recovery.hint).not.toContain("clockify-getting-started");
        expect(parsed.recovery.retryable).toBe(true);
    });

    it("clockify_projects_list passes pagination args through to the SDK", async () => {
        let captured: unknown = null;
        const client = await connect(
            fakeContext({
                projectsList: async (req) => {
                    captured = req;
                    return [{ id: "p1", name: "A" }];
                },
            }),
        );
        const res = await client.callTool({
            name: "clockify_projects_list",
            arguments: { page: 2, pageSize: 25, name: "foo" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured).toEqual({
            workspaceId: "ws-1",
            page: 2,
            "page-size": 25,
            name: "foo",
        });
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "");
        expect(parsed.meta.count).toBe(1);
        expect(parsed.meta.page).toBe(2);
    });

    it("clockify_projects_list uses Last-Page:true for full final pages", async () => {
        const client = await connect(
            fakeContext({
                projectsList: () =>
                    responseAware(
                        [
                            { id: "p1", name: "A" },
                            { id: "p2", name: "B" },
                        ],
                        {
                            "Last-Page": "true",
                        },
                    ),
            }),
        );
        const res = await client.callTool({
            name: "clockify_projects_list",
            arguments: { pageSize: 2 },
        });
        expect(res.isError).toBeFalsy();
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "");
        expect(parsed.meta.hasMore).toBe(false);
        expect(parsed.meta.lastPageHeader).toBe(true);
    });

    it("clockify_projects_update passes update fields at the SDK request top level", async () => {
        let captured: unknown = null;
        const client = await connect(
            fakeContext({
                projectsUpdate: async (req) => {
                    captured = req;
                    return { id: "p1", name: "Renamed", archived: true };
                },
            }),
        );

        const res = await client.callTool({
            name: "clockify_projects_update",
            arguments: { projectId: "p1", name: "Renamed", archived: true },
        });

        expect(res.isError).toBeFalsy();
        expect(captured).toEqual({
            workspaceId: "ws-1",
            projectId: "p1",
            body: {
                name: "Renamed",
                billable: true,
                isPublic: true,
                archived: true,
            },
        });
    });

    it("clockify_projects_update sends isPublic: true on a Free workspace (updateProject.free-plan-public)", async () => {
        let captured: { body?: Record<string, unknown> } | null = null;
        const ctx = fakeContext({
            projectsGet: async () => ({ id: "p1", name: "Proj", billable: true, public: false }),
            projectsUpdate: async (req) => {
                captured = req as { body?: Record<string, unknown> };
                return { id: "p1", name: "Proj", archived: true };
            },
        });
        ctx.workspaceAccess = createWorkspaceAccessMemo(async () => ({ id: "ws-1", featureSubscriptionType: "FREE", workspaceSettings: {} }));
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_projects_update", arguments: { projectId: "p1", archived: true } });
        expect(res.isError).toBeFalsy();
        expect(captured!.body).toMatchObject({ archived: true, isPublic: true });
    });

    it("clockify_projects_update forwards every updatable field into the replace-PUT body", async () => {
        let captured: unknown = null;
        const client = await connect(
            fakeContext({
                projectsUpdate: async (req) => {
                    captured = req;
                    return { id: "p1", name: "Renamed" };
                },
            }),
        );

        const res = await client.callTool({
            name: "clockify_projects_update",
            arguments: {
                projectId: "p1",
                name: "Renamed",
                clientId: "0000000000000000000000c1",
                color: "#123456",
                billable: false,
                isPublic: true,
                archived: true,
                note: "ctx",
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured).toEqual({
            workspaceId: "ws-1",
            projectId: "p1",
            body: {
                name: "Renamed",
                clientId: "0000000000000000000000c1",
                color: "#123456",
                billable: false,
                isPublic: true,
                archived: true,
                note: "ctx",
            },
        });
    });

    it("clockify_projects_create forwards every optional field into the create body", async () => {
        let captured: unknown = null;
        const client = await connect(
            fakeContext({
                projectsCreate: async (req) => {
                    captured = req;
                    return { id: "p1", name: "Launch" };
                },
            }),
        );

        const res = await client.callTool({
            name: "clockify_projects_create",
            arguments: {
                name: "Launch",
                clientId: "0000000000000000000000c1",
                color: "#123456",
                billable: false,
                isPublic: true,
                note: "kickoff",
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured).toEqual({
            workspaceId: "ws-1",
            body: {
                name: "Launch",
                clientId: "0000000000000000000000c1",
                color: "#123456",
                billable: false,
                isPublic: true,
                note: "kickoff",
            },
        });
    });

    it.each([
        ["short name", { name: "x" }],
        ["long name", { name: "x".repeat(251) }],
        ["invalid color", { name: "Valid", color: "red" }],
        ["long note", { name: "Valid", note: "x".repeat(16_385) }],
    ])("clockify_projects_create rejects %s before dispatch", async (_label, arguments_) => {
        let dispatches = 0;
        const client = await connect(
            fakeContext({
                projectsCreate: async () => {
                    dispatches += 1;
                    return { id: "p1" };
                },
            }),
        );

        const res = await client.callTool({
            name: "clockify_projects_create",
            arguments: arguments_ as Record<string, unknown>,
        });
        expect(res.isError).toBe(true);
        expect(dispatches).toBe(0);
    });

    it.each([
        ["no fields", {}],
        ["empty name", { name: "" }],
        ["short name", { name: "x" }],
        ["invalid color", { color: "#12345" }],
        ["long note", { note: "x".repeat(16_385) }],
    ])("clockify_projects_update rejects %s before dispatch", async (_label, fields) => {
        let dispatches = 0;
        const client = await connect(
            fakeContext({
                projectsUpdate: async () => {
                    dispatches += 1;
                    return { id: "p1" };
                },
            }),
        );

        const res = await client.callTool({
            name: "clockify_projects_update",
            arguments: { projectId: "p1", ...(fields as Record<string, unknown>) },
        });
        expect(res.isError).toBe(true);
        expect(dispatches).toBe(0);
    });

    it("clockify_clients_update passes update fields in the generated SDK body", async () => {
        let captured: unknown = null;
        const client = await connect(
            fakeContext({
                clientsUpdate: async (req) => {
                    captured = req;
                    return { id: "c1", name: "Renamed", archived: true };
                },
            }),
        );

        const res = await client.callTool({
            name: "clockify_clients_update",
            arguments: { clientId: "c1", name: "Renamed", archived: true },
        });

        expect(res.isError).toBeFalsy();
        expect(captured).toEqual({
            workspaceId: "ws-1",
            clientId: "c1",
            body: {
                name: "Renamed",
                archived: true,
            },
        });
    });

    it("clockify_entries_log rejects when neither start nor durationSeconds is given", async () => {
        const client = await connect(fakeContext());
        const res = await client.callTool({
            name: "clockify_entries_log",
            arguments: { description: "missing time" },
        });
        expect(res.isError).toBe(true);
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "");
        expect(parsed.error.message).toMatch(/start.*durationSeconds/);
    });

    it("clockify_entries_log derives start from end - durationSeconds and sends it to create", async () => {
        let sentBody: Record<string, unknown> | undefined;
        const client = await connect(
            fakeContext({
                timeEntriesCreate: async (req: unknown) => {
                    sentBody = (req as { body: Record<string, unknown> }).body;
                    return {
                        id: "te-1",
                        description: sentBody.description,
                        timeInterval: { start: sentBody.start, end: sentBody.end, duration: "PT30M" },
                    };
                },
            }),
        );
        const res = await client.callTool({
            name: "clockify_entries_log",
            arguments: {
                description: "wrote tests",
                durationSeconds: 1800,
                end: "2026-05-26T10:00:00.000Z",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(sentBody?.start).toBe("2026-05-26T09:30:00.000Z");
        expect(sentBody?.end).toBe("2026-05-26T10:00:00.000Z");
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "");
        expect(parsed.data.start).toBeUndefined();
        expect(parsed.data.end).toBeUndefined();
        expect(parsed.data.timeInterval).toEqual({
            start: "2026-05-26T09:30:00.000Z",
            end: "2026-05-26T10:00:00.000Z",
            duration: "PT30M",
        });
    });

    it("clockify_timer_stop returns a friendly ok when no timer is in progress", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_timer_stop", arguments: {} });
        expect(res.isError).toBeFalsy();
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "");
        expect(parsed.data.running).toBe(false);
        expect(parsed.data.note).toMatch(/no timer was running/i);
    });

    it("clockify_timer_stop stops the user's in-progress timer via the bound route", async () => {
        const requests: Array<Record<string, unknown>> = [];
        const ctx = fakeContext({
            listForUser: async (req) => {
                requests.push(req);
                return [{ id: "te-1", userId: "user-1" }];
            },
        });
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_timer_stop", arguments: {} });
        expect(res.isError).toBeFalsy();
        expect(requests).toEqual([{ workspaceId: "ws-1", userId: "user-1", "in-progress": true, "page-size": 1 }]);
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "");
        expect(parsed.ok).toBe(true);
        expect(parsed.data.stopped).toBe(true);
        expect(parsed.changed.updated).toEqual([{ type: "time_entry", id: "te-1" }]);
    });

    it("clockify_review_week rejects an unparseable week_start with a clear, field-named error", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_review_week",
            arguments: { week_start: "garbage" },
        });
        expect(res.isError).toBe(true);
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "{}");
        expect(parsed.ok).toBe(false);
        expect(parsed.error.code).toBe("invalid_request");
        expect(parsed.error.message).toMatch(/invalid week_start "garbage"/);
    });

    it.each([
        ["2026-02-30", "2026-03-02"],
        ["2026-04-31", "2026-05-01"],
        ["2026-02-29", "2026-03-01"],
    ])("clockify_review_day rejects impossible date %s instead of rolling it to %s", async (date) => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_review_day",
            arguments: { date },
        });
        expect(res.isError).toBe(true);
        const parsed = JSON.parse((res.content as Array<{ text: string }>)[0]?.text ?? "{}");
        expect(parsed.ok).toBe(false);
        expect(parsed.error.code).toBe("invalid_request");
        expect(parsed.error.message).toMatch(new RegExp(`invalid date "${date}"`));
    });

    it("clockify_review_week still accepts a real day and a relative word", async () => {
        const ctx = fakeContext();
        const client = await connect(ctx);
        for (const week_start of ["2026-02-28", "last monday", "yesterday"]) {
            const res = await client.callTool({
                name: "clockify_review_week",
                arguments: { week_start },
            });
            expect(res.isError, `week_start ${week_start} should be accepted`).toBeFalsy();
        }
    });
});

describe("destructive domain delete confirmation gating", () => {
    function deleteSpy() {
        const calls: unknown[] = [];
        const fn = async (req: unknown) => {
            calls.push(req);
            return {};
        };
        return { fn, calls };
    }

    function projectsCtx(spy: { fn: (req: unknown) => Promise<unknown> }): Context {
        const ctx = fakeContext();
        (ctx.client.projects as unknown as { delete: (req: unknown) => Promise<unknown> }).delete =
            spy.fn;
        return ctx;
    }

    function entriesCtx(spy: { fn: (req: unknown) => Promise<unknown> }): Context {
        const ctx = fakeContext();
        (
            ctx.client.timeEntries as unknown as { delete: (req: unknown) => Promise<unknown> }
        ).delete = spy.fn;
        return ctx;
    }

    function dataOf(res: unknown): Record<string, unknown> {
        const parsed = JSON.parse(
            (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}",
        );
        return parsed as Record<string, unknown>;
    }

    it("clockify_projects_delete refuses without dry_run/confirm_token and never calls the SDK", async () => {
        const spy = deleteSpy();
        const client = await connect(projectsCtx(spy));
        const res = await client.callTool({
            name: "clockify_projects_delete",
            arguments: { projectId: "p-1" },
        });
        const json = dataOf(res);
        expect(json.ok).toBe(false);
        expect(JSON.stringify(json)).toMatch(/dry_run/i);
        expect(spy.calls).toHaveLength(0);
    });

    it("clockify_projects_delete dry_run returns a confirm_token + preview without deleting", async () => {
        const spy = deleteSpy();
        const client = await connect(projectsCtx(spy));
        const res = await client.callTool({
            name: "clockify_projects_delete",
            arguments: { projectId: "p-1", dry_run: true },
        });
        const json = dataOf(res);
        expect(json.ok).toBe(true);
        const data = json.data as {
            confirm_token?: string;
            preview?: { action?: string; id?: string };
        };
        expect(data.confirm_token).toBeTruthy();
        expect(data.preview?.action).toBe("delete");
        expect(data.preview?.id).toBe("p-1");
        expect(spy.calls).toHaveLength(0);
    });

    it("clockify_projects_delete executes with a valid confirm_token", async () => {
        const spy = deleteSpy();
        const client = await connect(projectsCtx(spy));
        const preview = await client.callTool({
            name: "clockify_projects_delete",
            arguments: { projectId: "p-1", dry_run: true },
        });
        const token = (dataOf(preview).data as { confirm_token?: string }).confirm_token;
        expect(token).toBeTruthy();
        expect(spy.calls).toHaveLength(0);

        const res = await client.callTool({
            name: "clockify_projects_delete",
            arguments: { projectId: "p-1", confirm_token: token },
        });
        const json = dataOf(res);
        expect(json.ok).toBe(true);
        expect((json.data as { deleted?: boolean }).deleted).toBe(true);
        expect(spy.calls).toHaveLength(1);
        expect(spy.calls[0]).toMatchObject({ projectId: "p-1" });
    });

    it("clockify_projects_delete rejects a tampered confirm_token and does not delete", async () => {
        const spy = deleteSpy();
        const client = await connect(projectsCtx(spy));
        const res = await client.callTool({
            name: "clockify_projects_delete",
            arguments: { projectId: "p-1", confirm_token: "not-a-real-token" },
        });
        expect(dataOf(res).ok).toBe(false);
        expect(spy.calls).toHaveLength(0);
    });

    it("clockify_projects_delete rejects a token issued for a different id (preview mismatch)", async () => {
        const spy = deleteSpy();
        const client = await connect(projectsCtx(spy));
        const preview = await client.callTool({
            name: "clockify_projects_delete",
            arguments: { projectId: "p-1", dry_run: true },
        });
        const token = (dataOf(preview).data as { confirm_token?: string }).confirm_token;
        const res = await client.callTool({
            name: "clockify_projects_delete",
            arguments: { projectId: "p-2", confirm_token: token },
        });
        expect(dataOf(res).ok).toBe(false);
        expect(spy.calls).toHaveLength(0);
    });

    it("clockify_entries_delete refuses without confirmation and executes after dry_run+token", async () => {
        const spy = deleteSpy();
        const client = await connect(entriesCtx(spy));

        const refused = await client.callTool({
            name: "clockify_entries_delete",
            arguments: { timeEntryId: "e-1" },
        });
        expect(dataOf(refused).ok).toBe(false);
        expect(spy.calls).toHaveLength(0);

        const preview = await client.callTool({
            name: "clockify_entries_delete",
            arguments: { timeEntryId: "e-1", dry_run: true },
        });
        const previewJson = dataOf(preview);
        expect(previewJson.ok).toBe(true);
        const token = (previewJson.data as { confirm_token?: string }).confirm_token;
        expect(token).toBeTruthy();
        expect(spy.calls).toHaveLength(0);

        const executed = await client.callTool({
            name: "clockify_entries_delete",
            arguments: { timeEntryId: "e-1", confirm_token: token },
        });
        const executedJson = dataOf(executed);
        expect(executedJson.ok).toBe(true);
        expect((executedJson.data as { deleted?: boolean }).deleted).toBe(true);
        expect(spy.calls).toHaveLength(1);
        expect(spy.calls[0]).toMatchObject({ timeEntryId: "e-1" });
    });
});
