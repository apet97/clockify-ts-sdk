import { randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyEmulator, type EmulatorSeed } from "../../testkit/emulator.mjs";
import { createContext } from "../src/client.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { ConfirmationTokenStore } from "../src/orchestration/confirmation.js";
import { buildServer } from "../src/server.js";
import type { ToolOutcome } from "../src/tool-observability.js";

type Json = Record<string, unknown>;
type Answer = { action: "accept"; content: { confirm: boolean } } | { action: "decline" | "cancel" };
const YES: Answer = { action: "accept", content: { confirm: true } };

const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

/** A twin with one entry on a named project, and the writes that reach it. */
async function world(users?: EmulatorSeed["users"]) {
    const twin = createClockifyEmulator({ rateLimit: false, ...(users && { decisions: "model", seed: { users } }) });
    const writes: string[] = [];
    let refused: RegExp | undefined;
    const ctx = createContext({
        apiKey: randomUUID(), workspaceId: twin.workspaceId,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            if (refused?.test(request.url)) return new Response("", { status: 403 });
            if (request.method !== "GET") writes.push(`${request.method} ${new URL(request.url).pathname}`);
            return twin.fetch(request);
        },
    });
    const { workspaceId, client } = ctx;
    const project = await client.projects.create({ workspaceId, body: { name: "Website relaunch" } });
    const entry = await client.timeEntries.create({
        workspaceId, body: { start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z", description: "Design\nreview", projectId: project.id! },
    });
    const me = await client.users.getCurrentUser();
    writes.length = 0;
    return { ctx, writes, entryId: entry.id!, projectId: project.id!, me: me.name!, meId: me.id!, client, workspaceId, refuse: (url: RegExp) => { refused = url; } };
}

interface HostOptions { capabilities?: Json; unattended?: boolean; tools?: string; answer?: Answer | (() => Answer | Promise<Answer>); confirmationStore?: ConfirmationTokenStore; users?: EmulatorSeed["users"] }

/** A host of the 2025 protocol over a connection. It answers each question with `answer` and keeps the texts. */
async function host({ capabilities = { elicitation: { form: {} } }, unattended = false, tools = "full", answer = YES, confirmationStore, users }: HostOptions = {}) {
    const { ctx, ...rest } = await world(users);
    if (confirmationStore) ctx.confirmationTokens = confirmationStore;
    const outcomes: ToolOutcome[] = [];
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: tools }, unattended, toolObserver: (outcome) => { outcomes.push(outcome); } });
    const client = new Client({ name: "host", version: "1" }, { capabilities });
    const questions: string[] = [];
    if ("elicitation" in capabilities) {
        client.setRequestHandler("elicitation/create", async ({ params }) => {
            questions.push(params.message);
            return typeof answer === "function" ? answer() : answer;
        });
    }
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const call = async (name: string, args: Json) => {
        const result = await client.callTool({ name, arguments: args });
        return { isError: result.isError === true, envelope: result.structuredContent as { data?: Json; error?: Json; recovery?: Json } };
    };
    const deleteEntry = async (through: "direct" | "executor" = "direct") => {
        const args = { timeEntryId: rest.entryId };
        const send = (extra: Json) => through === "direct"
            ? call("clockify_entries_delete", { ...args, ...extra })
            : call("clockify_tools_write", { tool: "clockify_entries_delete", arguments: { ...args, ...extra } });
        const preview = await send({ dry_run: true });
        const token = preview.envelope.data!.confirm_token;
        return { confirmed: await send({ confirm_token: token }), again: () => send({ confirm_token: token }) };
    };
    return { ...rest, call, deleteEntry, questions, outcomes };
}

describe("a delete or a privileged write asks the person through the host", () => {
    it.each(["direct", "executor"] as const)("sends one delete after a yes (%s)", async (through) => {
        const { deleteEntry, questions, writes, entryId, me, outcomes } = await host({ tools: through === "direct" ? "full" : "lean" });
        const { confirmed } = await deleteEntry(through);
        expect(confirmed.isError, JSON.stringify(confirmed.envelope)).toBe(false);
        expect(writes).toEqual([expect.stringMatching(new RegExp(`^DELETE .*/time-entries/${entryId}$`))]);
        expect(questions).toHaveLength(1);
        const lines = questions[0]!.split("\n");
        expect(lines[0]).toBe("The assistant asks to do this in Clockify: Delete a time entry.");
        expect(lines).toEqual(expect.arrayContaining([
            `person: ${me}`, "start: 2026-06-01T09:00:00Z", "project: Website relaunch", "description: Design review",
        ]));
        // The preview and the confirmed call. The question itself is no outcome.
        expect(outcomes.map(({ tool, outcome }) => [tool, outcome])).toEqual([["clockify_entries_delete", "success"], ["clockify_entries_delete", "success"]]);
    });

    it.each([
        [{ action: "decline" }, /said no/],
        [{ action: "cancel" }, /closed the question/],
        [{ action: "accept", content: { confirm: false } }, /said no/],
    ] as [Answer, RegExp][])("sends nothing after %j, and the token is used up", async (answer, message) => {
        for (const through of ["direct", "executor"] as const) {
            const { deleteEntry, writes, questions } = await host({ answer });
            const { confirmed, again } = await deleteEntry(through);
            expect(confirmed).toMatchObject({ isError: true, envelope: { error: { code: "aborted", message: expect.stringMatching(message) }, recovery: { retryable: false } } });
            expect((await again()).envelope.error).toMatchObject({ confirmation: "unavailable" });
            expect(questions).toHaveLength(1);
            expect(writes).toEqual([]);
        }
    });

    it.each([
        ["a host that cannot ask", { capabilities: {} }],
        ["a host that can only open a web page", { capabilities: { elicitation: { url: {} } } }],
        ["a run without a person", { unattended: true }],
    ] as [string, HostOptions][])("needs only the token for %s", async (_case, options) => {
        const { deleteEntry, writes, questions } = await host({ ...options, answer: { action: "decline" } });
        expect((await deleteEntry()).confirmed.isError).toBe(false);
        expect(questions).toEqual([]);
        expect(writes).toHaveLength(1);
    });

    it("asks before a privileged write and an exact delete, and not before a business write", async () => {
        const { call, questions, writes, entryId } = await host({ answer: { action: "decline" } });
        const confirm = async (tool: string, args: Json) => {
            const preview = await call("clockify_tools_write", { tool, arguments: { ...args, dry_run: true } });
            expect(preview.isError, JSON.stringify(preview.envelope)).toBe(false);
            return call("clockify_tools_write", { tool, arguments: { ...args, confirm_token: preview.envelope.data!.confirm_token } });
        };
        await confirm("clockify_users_invite", { email: "new.person@example.com" });
        expect(questions.at(-1)).toContain("email: new.person@example.com");
        await confirm("clockify_api_time_entries_delete", { path: { timeEntryId: entryId } });
        expect(questions.at(-1)).toMatch(new RegExp(`^time entry: "Design review", .*"Website relaunch" \\(${entryId}\\)$`, "m"));
        expect(questions).toHaveLength(2);
        expect(writes).toEqual([]);
        expect((await confirm("clockify_entries_update", { timeEntryId: entryId, start: "2026-06-01T09:00:00Z", description: "Design" })).isError).toBe(false);
        expect(questions).toHaveLength(2);
    });

    describe("names the record beside its ID", () => {
        const user = (number: number, name: string) => ({ id: `${number}`.padStart(24, "c0"), name, email: `person${number}@example.com`, status: "ACTIVE", roles: [] });
        const ana = user(1, "Ana Kovac"), bo = user(2, "Bo Chen"), cy = user(3, "Cy Diaz");

        /** The lines of the question before a write, and what the twin answered in the meantime. */
        async function question(prepare: (run: Awaited<ReturnType<typeof host>>) => Promise<{ tool: string; args: Json }>, fail?: RegExp) {
            const run = await host({ answer: { action: "decline" }, users: [ana, bo, cy], tools: "full,group:api" });
            const { tool, args } = await prepare(run);
            const preview = await run.call(tool, { ...args, dry_run: true });
            expect(preview.isError, JSON.stringify(preview.envelope)).toBe(false);
            if (fail) run.refuse(fail);
            await run.call(tool, { ...args, confirm_token: preview.envelope.data!.confirm_token });
            expect(run.questions).toHaveLength(1);
            return run.questions[0]!.split("\n");
        }

        const group = async ({ client, workspaceId }: Awaited<ReturnType<typeof host>>) =>
            (await client.userGroups.create({ workspaceId, name: "Design \"team\"" })).id!;

        it("a group, and the person who leaves it", async () => {
            let groupId = "";
            expect(await question(async (run) => ({ tool: "clockify_groups_delete", args: { groupId: groupId = await group(run) } })))
                .toEqual(["The assistant asks to do this in Clockify: Delete a user group.", `group: "Design \\"team\\"" (${groupId})`]);
            expect(await question(async (run) => {
                groupId = await group(run);
                await run.client.userGroups.addMembers({ workspaceId: run.workspaceId, groupId, userId: bo.id });
                return { tool: "clockify_groups_remove_member", args: { groupId, userId: bo.id } };
            })).toEqual([expect.any(String), `group: "Design \\"team\\"" (${groupId})`, `user: "Bo Chen" (${bo.id})`]);
        });

        it.each(["clockify_users_set_status", "clockify_users_grant_role"])("the person of %s", async (tool) => {
            let projectId = "";
            const lines = await question(async (run) => {
                projectId = run.projectId;
                return { tool, args: { userId: ana.id, ...(tool.endsWith("status") ? { status: "INACTIVE" } : { role: "PROJECT_MANAGER", entityId: projectId }) } };
            });
            expect(lines).toContain(`user: "Ana Kovac" (${ana.id})`);
            expect(lines).toContain(tool.endsWith("status") ? "status: INACTIVE" : `entity: "Website relaunch" (${projectId})`);
        });

        it("the project whose members change, who stays and who loses it", async () => {
            let projectId = "";
            const lines = await question(async (run) => {
                projectId = run.projectId;
                await run.client.projects.updateMemberships({ workspaceId: run.workspaceId, projectId, memberships: [ana, bo, cy].map(({ id }) => ({ userId: id })) });
                return { tool: "clockify_projects_memberships_update", args: { projectId, memberships: [{ userId: ana.id }, { userId: "Bo Chen" }] } };
            });
            expect(lines).toContain(`project: "Website relaunch" (${projectId})`);
            expect(lines).toContainEqual(expect.stringMatching(/^warning: The list replaces the members of the project\. .*Cy Diaz.* will lose it\.$/));
            expect(lines.join("\n")).toContain(`"Ana Kovac" (${ana.id}); "Bo Chen" (${bo.id})`);
        });

        it("the people whom an exact list takes off the project, and a list that is empty", async () => {
            const lines = await question(async ({ client, workspaceId, projectId }) => {
                await client.projects.updateMemberships({ workspaceId, projectId, memberships: [{ userId: cy.id }] });
                return { tool: "clockify_api_projects_update_memberships", args: { path: { projectId }, body: { memberships: [] } } };
            });
            expect(lines).toContain(`removed: "Cy Diaz" (${cy.id})`);
            expect(lines).toContain("memberships: none");
        });

        it("the people of a task", async () => {
            const lines = await question(async ({ client, workspaceId, projectId }) => {
                const { id } = await client.tasks.create({ workspaceId, projectId, name: "Draft" });
                return { tool: "clockify_api_tasks_update", args: { path: { projectId, taskId: id }, body: { name: "Draft", assigneeIds: [ana.id] } } };
            });
            expect(lines).toContain(`assignee: "Ana Kovac" (${ana.id})`);
        });

        it("several entries: how many, when, whose, and the first of them", async () => {
            const lines = await question(async (run) => {
                const ids: string[] = [];
                for (const day of [5, 2, 3, 4, 6, 1]) {
                    const entry = await run.client.timeEntries.create({
                        workspaceId: run.workspaceId, body: { start: `2026-06-0${day}T09:00:00Z`, end: `2026-06-0${day}T10:00:00Z`, description: `Day ${day}`, projectId: run.projectId },
                    });
                    ids.push(entry.id!);
                }
                return { tool: "clockify_api_time_entries_delete_many", args: { path: { userId: run.meId }, query: { "time-entry-ids": ids } } };
            });
            expect(lines).toContainEqual(expect.stringMatching(/^time entries: 6, the first starts 2026-06-01T09:00:00Z, the last 2026-06-06T09:00:00Z, of ".+"$/));
            expect(lines).toContainEqual(expect.stringMatching(/^time entry: "Day 5", 2026-06-05T09:00:00Z to 2026-06-05T10:00:00Z, "Website relaunch" \([0-9a-f]{24}\)$/));
            expect(lines).toContain("time entry: and 1 more");
        });

        it("the person whose entry goes, when it is not the caller", async () => {
            const lines = await question(async (run) => {
                const entry = await run.client.timeEntries.createForUser({
                    workspaceId: run.workspaceId, userId: bo.id, body: { start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z", description: "Review" },
                });
                return { tool: "clockify_entries_delete", args: { timeEntryId: entry.id } };
            });
            expect(lines).toContain("person: Bo Chen");
        });

        it("an expense and a custom field", async () => {
            expect(await question(async (run) => {
                const categoryId = (await run.client.expenseCategories.create({ workspaceId: run.workspaceId, body: { name: "Travel" } })).id!;
                const { id } = await run.client.expenses.create({
                    workspaceId: run.workspaceId, userId: run.meId, amount: 12.5, categoryId, date: "2026-06-01T00:00:00Z", projectId: run.projectId, notes: "Taxi",
                });
                return { tool: "clockify_expenses_delete", args: { expenseId: id } };
            })).toContainEqual(expect.stringMatching(/^expense: "Taxi", 12\.50, 2026-06-01, "Travel" \([0-9a-f]{24}\)$/));
            expect(await question(async (run) => {
                const field = await run.client.customFields.createForWorkspace({ workspaceId: run.workspaceId, name: "Ticket", type: "TXT" });
                return { tool: "clockify_custom_fields_delete", args: { customFieldId: field.id! } };
            })).toContainEqual(expect.stringMatching(/^custom field: "Ticket" \([0-9a-f]{24}\)$/));
        });

        it("says that the name is not known when the read fails, and still asks", async () => {
            let groupId = "";
            expect(await question(async (run) => ({ tool: "clockify_groups_delete", args: { groupId: groupId = await group(run) } }), /user-groups/))
                .toContain(`group: ${groupId}, its name could not be read`);
        });
    });

    it("names each change of a plan", async () => {
        const { call, questions, writes, entryId, projectId } = await host({ answer: { action: "decline" } });
        const changes = [
            { key: "a", action: "timeEntries.delete", path: { timeEntryId: entryId } },
            { key: "b", action: "projects.update", path: { projectId }, patch: { name: "Archive 2026" } },
            { key: "c", action: "clients.create", body: { name: "Beta" } },
        ];
        const review = await call("clockify_plan_change", { changes });
        const { plan_id } = review.envelope.data!;
        const args = { changes, plan_id, budget: 3 };
        const preview = await call("clockify_apply_plan", { ...args, dry_run: true });
        expect(preview.isError, JSON.stringify(preview.envelope)).toBe(false);
        await call("clockify_apply_plan", { ...args, confirm_token: preview.envelope.data!.confirm_token });
        const lines = questions[0]!.split("\n");
        expect(lines).toContain("changes: 3");
        expect(lines).toContainEqual(expect.stringMatching(/^change: delete time_entry: description "Design\\nreview", start "2026-06-01T09:00:00Z"/));
        expect(lines).toContain('change: update project "Website relaunch": name "Archive 2026"');
        expect(lines).toContain('change: create client: name "Beta"');
        expect(writes).toEqual([]);
    });

    it("names each record of the demo cleanup", async () => {
        const { call, questions } = await host({ answer: { action: "decline" } });
        expect((await call("clockify_demo_seed", {})).isError).toBe(false);
        const preview = await call("clockify_demo_cleanup", { dry_run: true });
        await call("clockify_demo_cleanup", { confirm_token: preview.envelope.data!.confirm_token });
        const lines = questions[0]!.split("\n");
        for (const kind of ["client", "project", "task", "tag", "entry"]) {
            expect(lines, kind).toContainEqual(expect.stringMatching(new RegExp(`^delete: ${kind} "DEMO-`)));
        }
        expect(lines.join("\n")).not.toContain("more");
    });

    it("says that the person said no, also when the token expired before the answer", async () => {
        let now = 0;
        const { deleteEntry, writes } = await host({
            confirmationStore: new ConfirmationTokenStore({ ttlMs: 1000, now: () => now }),
            answer: () => { now += 2000; return { action: "decline" }; },
        });
        const { confirmed } = await deleteEntry();
        expect(confirmed.envelope.error).toMatchObject({ code: "aborted", message: expect.stringMatching(/said no/) });
        expect(writes).toEqual([]);
    });

    it.each(["decline", "cancel"] as const)("does not say that nothing was sent when another call used the token (%s)", async (action) => {
        const waiting: ((answer: Answer) => void)[] = [];
        const { call, questions, writes, entryId } = await host({ answer: () => new Promise<Answer>((resolve) => { waiting.push(resolve); }) });
        const args = { timeEntryId: entryId };
        const { confirm_token } = (await call("clockify_entries_delete", { ...args, dry_run: true })).envelope.data!;
        const calls = [0, 1].map(() => call("clockify_entries_delete", { ...args, confirm_token }));
        await vi.waitFor(() => expect(questions).toHaveLength(2));
        waiting[0]!(YES);
        await Promise.race(calls);
        waiting[1]!({ action });
        const said = (await Promise.all(calls)).filter(({ isError }) => isError);
        expect(writes).toEqual([expect.stringMatching(/^DELETE /)]);
        expect(said).toHaveLength(1);
        const text = JSON.stringify(said[0]!.envelope);
        expect(text).not.toMatch(/Nothing was sent|dry_run/);
        expect(text).toMatch(/another call may have used its confirm_token/);
    });

    it("does not say that nothing was sent when the store did not withdraw the token", async () => {
        const confirmationStore = new ConfirmationTokenStore();
        const { deleteEntry, writes } = await host({ confirmationStore, answer: () => {
            vi.spyOn(confirmationStore, "consume").mockRejectedValueOnce(new Error("connection lost"));
            return { action: "decline" };
        } });
        const { confirmed } = await deleteEntry();
        expect(confirmed.envelope.error).toMatchObject({ code: "aborted", message: expect.stringMatching(/said no.*another call may/) });
        expect(writes).toEqual([]);
    });

    it("does not ask about a token of another call, and refuses it", async () => {
        const { call, deleteEntry, questions, writes } = await host();
        const { again } = await deleteEntry();
        expect((await again()).envelope.error).toMatchObject({ confirmation: "unavailable" });
        expect((await call("clockify_entries_delete", { timeEntryId: "000000000000000000000abc", confirm_token: "x" })).envelope.error)
            .toMatchObject({ confirmation: "unavailable" });
        expect(questions).toHaveLength(1);
        expect(writes).toHaveLength(1);
    });
});

describe("the question over stateless HTTP", () => {
    async function service() {
        const { ctx, ...rest } = await world();
        const http = createClockifyMcpHttpHandler({
            verifier: {
                verifyAccessToken: async () => ({
                    token: "", clientId: "client-1", scopes: ["clockify:read", "clockify:write", "clockify:admin"], expiresAt: Math.floor(Date.now() / 1000) + 300,
                    resource: new URL("https://mcp.example/mcp"), extra: { clockifyPrincipal: { issuer: "https://issuer.example/", subject: "s" } },
                }),
            },
            resolveContext: async () => ctx, publicUrl: new URL("https://mcp.example/mcp"), hostAllowlist: ["mcp.example"], trustedIssuer: "https://issuer.example/",
            oauthMetadata: {
                issuer: "https://issuer.example/", authorization_endpoint: "https://issuer.example/authorize", token_endpoint: "https://issuer.example/token",
                response_types_supported: ["code"],
            },
            logger: () => {},
        });
        http.setReady(true);
        const deleteEntry = async (modern: boolean, extra: Json, params: Json = {}) => {
            const response = await http.fetch(new Request("https://mcp.example/mcp", {
                method: "POST",
                headers: {
                    host: "mcp.example", authorization: "Bearer token", accept: "application/json, text/event-stream", "content-type": "application/json",
                    "mcp-protocol-version": modern ? "2026-07-28" : "2025-11-25",
                    ...(modern ? { "mcp-method": "tools/call", "mcp-name": "clockify_tools_write" } : {}),
                },
                body: JSON.stringify({
                    jsonrpc: "2.0", id: 1, method: "tools/call",
                    params: {
                        name: "clockify_tools_write", arguments: { tool: "clockify_entries_delete", arguments: { timeEntryId: rest.entryId, ...extra } }, ...params,
                        ...(modern ? { _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } } } } : {}),
                    },
                }),
            }));
            const text = await response.text();
            expect(response.status, text).toBe(200);
            const json = text.startsWith("{") ? text : /^data: (.*)$/m.exec(text)![1]!;
            return (JSON.parse(json) as { result: { resultType?: string; isError?: boolean; structuredContent?: { data: Json }; inputRequests?: Record<string, { params: { message: string } }> } }).result;
        };
        return { ...rest, deleteEntry };
    }

    it("returns the question to a client of 2026, and its answer sends the delete", async () => {
        const { deleteEntry, writes } = await service();
        const confirm_token = (await deleteEntry(true, { dry_run: true })).structuredContent!.data.confirm_token;
        const asked = await deleteEntry(true, { confirm_token });
        expect(asked.resultType).toBe("input_required");
        expect(asked.inputRequests!.confirm!.params.message).toContain("project: Website relaunch");
        expect(writes).toEqual([]);
        const done = await deleteEntry(true, { confirm_token }, { inputResponses: { confirm: YES } });
        expect(done.isError ?? false, JSON.stringify(done)).toBe(false);
        expect(writes).toHaveLength(1);
    });

    it("keeps the token flow for a client of 2025, which cannot receive the question", async () => {
        const { deleteEntry, writes } = await service();
        const confirm_token = (await deleteEntry(false, { dry_run: true })).structuredContent!.data.confirm_token;
        expect((await deleteEntry(false, { confirm_token })).isError ?? false).toBe(false);
        expect(writes).toHaveLength(1);
    });
});
