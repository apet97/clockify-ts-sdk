import { randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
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
async function world() {
    const twin = createClockifyEmulator({ rateLimit: false });
    const writes: string[] = [];
    const ctx = createContext({
        apiKey: randomUUID(), workspaceId: twin.workspaceId,
        fetch: async (input, init) => {
            const request = new Request(input, init);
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
    return { ctx, writes, entryId: entry.id!, projectId: project.id!, me: me.name! };
}

interface HostOptions { capabilities?: Json; unattended?: boolean; tools?: string; answer?: Answer | (() => Answer); confirmationStore?: ConfirmationTokenStore }

/** A host of the 2025 protocol over a connection. It answers each question with `answer` and keeps the texts. */
async function host({ capabilities = { elicitation: { form: {} } }, unattended = false, tools = "full", answer = YES, confirmationStore }: HostOptions = {}) {
    const { ctx, ...rest } = await world();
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
        expect(questions.at(-1)).toContain(`timeEntryId: ${entryId}`);
        expect(questions).toHaveLength(2);
        expect(writes).toEqual([]);
        expect((await confirm("clockify_entries_update", { timeEntryId: entryId, start: "2026-06-01T09:00:00Z", description: "Design" })).isError).toBe(false);
        expect(questions).toHaveLength(2);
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
