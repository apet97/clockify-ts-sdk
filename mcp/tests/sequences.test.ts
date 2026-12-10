import path from "node:path";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";

// Each scenario follows the action a tool returned, verbatim, through the stdio transport, and then checks the
// state that Clockify (the role-aware mock) holds afterwards. A hint that exists is not enough: it must run.

const MCP_ENTRY = path.resolve(import.meta.dirname, "../src/index.ts");
const MCP_ROOT = path.resolve(import.meta.dirname, "..");
const MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");
const named = FX as unknown as Record<"client" | "expenseCategory" | "policy", { name: string }>;

type Ref = { type: string; id: string; state?: string };
type Envelope = {
    ok: boolean;
    data?: Record<string, unknown>;
    ids?: Record<string, string>;
    changed?: { created?: Ref[]; updated?: Ref[]; deleted?: Ref[] };
    warnings?: Array<{ code: string; message?: string }>;
    next?: Array<{ tool: string; args?: Record<string, unknown>; reason?: string }>;
    error?: { code: string; message: string; status?: number };
    recovery?: { hint?: string; tool?: string; args?: Record<string, unknown>; retryable?: boolean };
};

let close: () => Promise<void> = async () => {};
afterEach(async () => {
    await close();
    close = async () => {};
});

type MockOptions = Omit<NonNullable<Parameters<typeof createMockClockifyServer>[0]>, "roleProfile">;

async function session(role: "owner" | "member" | "project_manager" | "team_manager" | "admin", profile: string, tools = "full", options: MockOptions = {}) {
    // "admin" is the plain mock: every route answers as it does for a workspace admin.
    const mock: MockClockifyServer = createMockClockifyServer(role === "admin" ? options : { ...options, roleProfile: { matrix: MATRIX, role, profile } });
    const baseUrl = await mock.listen(0);
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
    Object.assign(env, {
        CLOCKIFY_API_KEY: "mock-api-key-for-sequence-tests",
        CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
        CLOCKIFY_BASE_URL: baseUrl,
        CLOCKIFY_MCP_TOOLS: tools,
    });
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", MCP_ENTRY], cwd: MCP_ROOT, env });
    const client = new Client({ name: "sequence-test", version: "0.0.0" });
    await client.connect(transport);
    close = async () => {
        await client.close();
        await mock.close();
    };
    const call = async (name: string, args: Record<string, unknown> = {}): Promise<Envelope> =>
        (await client.callTool({ name, arguments: args })).structuredContent as unknown as Envelope;
    const served = () => mock.requests.map((request) => `${request.method} ${request.status} ${request.case ?? "-"}`);
    return { call, served, mock, client };
}

type MockEntry = { id: string; taskId?: string; description?: string; timeInterval: { end: string | null } };
const entryIn = (mock: MockClockifyServer, id: string | undefined) =>
    (mock.state.entries as unknown as MockEntry[]).find((item) => item.id === id) as MockEntry;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");

describe("a timer repaired and stopped with an explicit end", () => {
    it("completes once and returns a receipt for the stopped entry", async () => {
        const { call, served, mock } = await session("member", "b");
        const started = await call("clockify_start_work", { project: FX.projects.joined.name, start: hoursAgo(2) });
        expect(started.ok).toBe(true);
        const entryId = started.ids?.entryId;
        const end = hoursAgo(1);

        const stopped = await call("clockify_stop_work", { task: FX.tasks.joined.name, end });

        expect(stopped.error).toBeUndefined();
        expect(stopped.ok).toBe(true);
        expect(stopped.changed?.updated?.map((ref) => ref.id)).toEqual([entryId]);
        expect(served().filter((line) => line.includes(" 404 "))).toEqual([]);
        const entry = entryIn(mock, entryId);
        expect(entry.taskId).toBe(FX.tasks.joined.id);
        expect(Date.parse(String(entry.timeInterval.end))).toBe(Date.parse(end));

        // One write completes the entry, the receipt's own next step runs, and no timer is left running.
        // The repair is one PUT of the entry; the stop is one PATCH of the user's running timer.
        const writes = mock.requests.filter((request) => request.method !== "GET" && (request.path.includes(String(entryId)) || /\/user\/[^/]+\/time-entries$/.test(request.path)));
        expect(writes.map((request) => `${request.method} ${request.case}`)).toEqual(["PUT entry.update_own", "PATCH timer.stop_with_task"]);
        const next = stopped.next?.[0];
        expect(next).toBeDefined();
        const followed = await call(next!.tool, next!.args ?? {});
        expect(followed.ok, JSON.stringify(followed.error)).toBe(true);
        const status = await call("clockify_status");
        expect(status.ok).toBe(true);
        expect(status.data).toHaveProperty("runningEntry");
        expect((status.data as { runningEntry?: unknown }).runningEntry).toBeNull();
    });

    it("keeps the repair in the receipt when the stop is refused afterwards", async () => {
        // Profile f needs a tag and a description: the description is set, the tag is still missing.
        const { call, mock } = await session("member", "f");
        const started = await call("clockify_start_work", { project: FX.projects.joined.name, task: FX.tasks.joined.name, start: hoursAgo(2) });
        expect(started.ok).toBe(true);
        const entryId = started.ids?.entryId;

        const refused = await call("clockify_stop_work", { description: "Repaired", end: hoursAgo(1) });

        expect(refused.ok).toBe(false);
        expect(refused.error?.message).toMatch(/tag/i);
        expect(refused.changed?.updated?.map((ref) => ref.id)).toEqual([entryId]);
        const entry = entryIn(mock, entryId);
        expect(entry.description).toBe("Repaired");
        expect(entry.timeInterval.end).toBeNull();
    });
});

describe("a full-replacement write confirmed after someone else changed the record", () => {
    it("refuses the stale invoice body, and a fresh preview keeps the other writer's edit", async () => {
        const { call, mock } = await session("admin", "-");
        const invoice = mock.state.invoices[0] as { id: string; note: string };

        const preview = await call("clockify_invoices_update", { invoiceId: invoice.id, subject: "New subject", dry_run: true });
        expect(preview.ok).toBe(true);
        const confirm = preview.next?.[0];
        expect(confirm?.args?.confirm_token).toBeTruthy();

        invoice.note = "Edited by someone else";
        const refused = await call(confirm!.tool, confirm!.args);

        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("conflict");
        expect(refused.recovery?.hint).toMatch(/dry_run/);
        expect(mock.state.lastInvoicePut).toBeNull();
        expect(invoice.note).toBe("Edited by someone else");

        const again = await call("clockify_invoices_update", { invoiceId: invoice.id, subject: "New subject", dry_run: true });
        const applied = await call(again.next![0]!.tool, again.next![0]!.args);
        expect(applied.ok).toBe(true);
        expect(mock.state.lastInvoicePut).toMatchObject({ subject: "New subject", note: "Edited by someone else" });
    });

    it("refuses the stale body when the other writer changed the same field the preview sets", async () => {
        const { call, mock } = await session("admin", "-");
        const invoice = mock.state.invoices[0] as { id: string; subject: string };

        const preview = await call("clockify_invoices_update", { invoiceId: invoice.id, subject: "New subject", dry_run: true });
        invoice.subject = "Subject set by someone else";
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(mock.state.lastInvoicePut).toBeNull();
        expect(invoice.subject).toBe("Subject set by someone else");
    });

    it("refuses a membership replacement after someone else changed the project's members", async () => {
        const { call, mock } = await session("owner", "a");
        const project = (mock.state.projects as Array<{ id: string; memberships: Array<{ userId: string }> }>).find((item) => item.id === FX.projects.joined.id)!;
        const others = project.memberships.filter((member) => member.userId !== FX.otherUserId);

        const preview = await call("clockify_projects_memberships_update", { projectId: project.id, memberships: others.map((member) => ({ userId: member.userId })), dry_run: true });
        expect(preview.ok).toBe(true);
        project.memberships = [...project.memberships, { ...project.memberships[0]!, userId: "0000000000000000000000ff" }];
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(project.memberships.map((member) => member.userId)).toContain("0000000000000000000000ff");
    });

    it("refuses an estimate replacement after someone else changed that estimate", async () => {
        const { call, mock } = await session("owner", "a");
        const project = (mock.state.projects as Array<{ id: string; timeEstimate: { estimate: string } }>).find((item) => item.id === FX.projects.joined.id)!;

        const preview = await call("clockify_projects_estimates_update", { projectId: project.id, timeEstimate: "PT40H", dry_run: true });
        expect(preview.ok).toBe(true);
        project.timeEstimate = { ...project.timeEstimate, estimate: "PT10H" };
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(project.timeEstimate.estimate).toBe("PT10H");
    });

    it("refuses a demo cleanup after a matched project was renamed, before anything is deleted", async () => {
        const { call, mock } = await session("owner", "a");
        const seeded = await call("clockify_demo_seed", { prefix: "DEMO-safe" });
        expect(seeded.error).toBeUndefined();
        const preview = await call("clockify_demo_cleanup", { prefix: "DEMO-safe", dry_run: true });
        expect(preview.error, JSON.stringify(mock.requests.filter((request: { status: number }) => request.status === 404))).toBeUndefined();
        const project = (mock.state.projects as Array<{ id: string; name: string }>).find((item) => item.name.startsWith("DEMO-safe"))!;
        project.name = "Renamed by someone else";
        const before = mock.requests.length;

        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.error?.code).toBe("conflict");
        expect(mock.requests.slice(before).filter((request: { method: string }) => request.method !== "GET")).toEqual([]);
        expect(project.name).toBe("Renamed by someone else");
    });

    it("refuses the stale archive body of a project delete", async () => {
        const { call, mock } = await session("admin", "-");
        const project = mock.state.projects[0] as { id: string; name: string; note?: string };
        project.note = "Before the preview";

        const preview = await call("clockify_projects_delete", { projectId: project.id, dry_run: true });
        expect(preview.ok).toBe(true);
        project.note = "Changed after the preview";
        const refused = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("conflict");
        expect(project.note).toBe("Changed after the preview");
    });
});

describe("an exact operation called through the dispatcher in lean mode", () => {
    it("offers follow-ups that this server lists", async () => {
        const { call, client } = await session("admin", "a", "lean");
        const listed = new Set((await client.listTools()).tools.map((tool) => tool.name));
        const preview = await call("clockify_tools_write", { tool: "clockify_api_tags_create", arguments: { body: { name: "Routed" }, dry_run: true } });

        expect(preview.error).toBeUndefined();
        const tools = [...(preview.next ?? []).map((action) => action.tool), ...(preview.recovery?.tool ? [preview.recovery.tool] : [])];
        expect(tools.length).toBeGreaterThan(0);
        for (const tool of tools) expect(listed, tool).toContain(tool);
    });
});

describe("a webhook set up in lean mode", () => {
    it("offers its read-back through the read dispatcher, and that read runs", async () => {
        const { call } = await session("admin", "a", "lean");
        const preview = await call("clockify_setup_webhook", { name: "Sequence hook", url: "https://example.com/hook", event: "NEW_TIME_ENTRY", dry_run: true });
        const confirm = preview.next?.find((action) => action.args && "confirm_token" in action.args);
        const created = await call(confirm!.tool, confirm!.args);

        expect(created.error).toBeUndefined();
        const readBack = created.next?.find((action) => action.args?.tool === "clockify_webhooks_get");
        expect(readBack?.tool).toBe("clockify_tools_read");
        const read = await call(readBack!.tool, readBack!.args);
        expect(read.error).toBeUndefined();
        expect(read.ok).toBe(true);
    });
});

describe("a workflow called directly in lean mode", () => {
    type Action = { tool: string; args?: Record<string, unknown> };
    const actionsOf = (envelope: Envelope | undefined): Action[] => [
        ...(envelope?.next ?? []),
        ...(envelope?.recovery?.tool ? [{ tool: envelope.recovery.tool, ...(envelope.recovery.args && { args: envelope.recovery.args }) }] : []),
    ];

    it("returns actions that run as they are, for every workflow that returns one", async () => {
        const { client, mock } = await session("owner", "a", "lean");
        const raw = async (name: string, args: Record<string, unknown> = {}) => {
            const result = await client.callTool({ name, arguments: args }).catch((err: unknown) => ({
                content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
                structuredContent: undefined,
            }));
            const text = (result.content as Array<{ text?: string }>).map((part) => part.text ?? "").join(" ");
            return { envelope: result.structuredContent as Envelope | undefined, text };
        };
        const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
        const project = FX.projects.joined.name;
        const calls: Array<[string, Record<string, unknown>]> = [
            ["clockify_status", {}],
            ["clockify_start_work", { project, task: FX.tasks.joined.name }],
            ["clockify_switch_work", { project, task: FX.tasks.joined.name }],
            ["clockify_stop_work", {}],
            ["clockify_log_work", { project, task: FX.tasks.joined.name, start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z`, description: "Sequence" }],
            ["clockify_review_day", { date: day }],
            ["clockify_review_week", { week_start: day }],
            ["clockify_invoice_client_work", { client: named.client.name, currency: "USD", dry_run: true }],
            ["clockify_record_expense", { amount: 12.5, date: day, project, category: named.expenseCategory.name, dry_run: true }],
            ["clockify_request_time_off", { policy: named.policy.name, start: day, end: day, dry_run: true }],
            ["clockify_schedule_work", { project, start: day, end: day, hours_per_day: 2, dry_run: true }],
            ["clockify_create_work_package", { project: "Sequence package", client: named.client.name }],
        ];
        const offered: Array<{ from: string; action: Action }> = [];
        const failed: string[] = [];
        // Suggestions that need input the caller adds. Each may fail only for that input; every other action succeeds.
        const needsInput: Record<string, RegExp> = {
            "clockify_status -> clockify_create_work_package": /project or project_id is required/,
            "clockify_review_day -> clockify_log_work": /start is required/,
            "clockify_create_work_package -> clockify_log_work": /start is required/,
            "clockify_switch_work -> clockify_fix_entry": /requires a project/,
            "clockify_stop_work -> clockify_fix_entry": /requires a project/,
            "clockify_review_week -> clockify_fix_entry": /requires a project/,
            "clockify_review_week -> clockify_stop_work": /requires a project/,
            "clockify_invoice_client_work (confirmed) -> clockify_tools_write": /from: Invalid input/, // the import names its date range
        };
        // Each action runs right after the call that offered it, in the state it was offered for.
        const follow = async (from: string, action: Action) => {
            const { envelope, text } = await raw(action.tool, action.args ?? {});
            const key = `${from} -> ${action.tool}`;
            if (!envelope?.ok) {
                if (!needsInput[key]?.test(String(envelope?.error?.message))) failed.push(`${key} ${JSON.stringify(action.args)}: ${text.slice(0, 200)}`);
                return envelope;
            }
            // A follow-up that names a record returns that record.
            const named = Object.entries({ ...action.args, ...(action.args?.arguments as Record<string, unknown> | undefined) })
                .filter(([field, value]) => /Id$/.test(field) && typeof value === "string")
                .map(([, value]) => value);
            const returned = (envelope.data as { id?: unknown } | undefined)?.id;
            if (named.length > 0 && typeof returned === "string" && !named.includes(returned)) failed.push(`${key}: returned ${returned}, not ${named.join(", ")}`);
            return envelope;
        };
        for (const [name, args] of calls) {
            const { envelope, text } = await raw(name, args);
            expect(envelope, `${name}: ${text.slice(0, 160)}`).toBeDefined();
            for (const action of actionsOf(envelope)) {
                offered.push({ from: name, action });
                const done = await follow(name, action);
                // A preview's next step is its confirmation: collect and run what that offers in turn.
                if (action.args && "confirm_token" in action.args) {
                    for (const then of actionsOf(done)) {
                        offered.push({ from: `${name} (confirmed)`, action: then });
                        await follow(`${name} (confirmed)`, then);
                    }
                }
            }
        }
        expect(offered.length).toBeGreaterThan(10);
        const target = (action: Action) => (typeof action.args?.tool === "string" ? action.args.tool : action.tool);
        const offeredBy = (from: string) => offered.filter((item) => item.from === from).map((item) => target(item.action));
        expect(offeredBy("clockify_review_week")).toContain("clockify_approvals_submit");
        expect(offeredBy("clockify_invoice_client_work (confirmed)")).toContain("clockify_invoices_get");
        expect(offeredBy("clockify_record_expense (confirmed)")).toContain("clockify_expenses_list");
        expect(failed).toEqual([]);
        // Hidden domain tools are offered through the executors that run them.
        expect(offered.map(({ action }) => action.tool)).toContain("clockify_tools_read");
        expect(mock.requests.length).toBeGreaterThan(0);
    });
});

describe("an entry moved to another project or cleared", () => {
    type Placed = MockEntry & { projectId?: string | null };
    const ownEntry = (FX as unknown as { entries: { own: { id: string } } }).entries.own.id;

    it("removes the old project's task when the project changes", async () => {
        const { call, mock } = await session("owner", "a");
        const fixed = await call("clockify_fix_entry", { entry_id: ownEntry, project_id: FX.projects.public.id });

        expect(fixed.error).toBeUndefined();
        expect(fixed.ok).toBe(true);
        expect(fixed.warnings?.map((warning) => warning.code)).toContain("task_removed");
        const entry = entryIn(mock, ownEntry) as Placed;
        expect(entry.projectId).toBe(FX.projects.public.id);
        expect(entry.taskId ?? null).toBeNull();
    });

    it("clears the task and keeps the project", async () => {
        const { call, mock } = await session("owner", "a");
        const fixed = await call("clockify_fix_entry", { entry_id: ownEntry, clear_task: true });

        expect(fixed.error).toBeUndefined();
        expect(fixed.ok).toBe(true);
        const entry = entryIn(mock, ownEntry) as Placed;
        expect(entry.projectId).toBe(FX.projects.joined.id);
        expect(entry.taskId ?? null).toBeNull();
    });

    it("names the rule when the workspace requires a project, and leaves the entry as it was", async () => {
        const { call, mock } = await session("owner", "a");
        const { call: callIn, served } = { call, served: () => mock.requests.map((request) => `${request.method} ${request.status} ${request.case ?? "-"}`) };
        const refused = await callIn("clockify_fix_entry", { entry_id: ownEntry, clear_project: true });

        expect(refused.ok).toBe(false);
        // The PUT went out without the project, and Clockify's refusal is named as the required-field rule.
        expect(served()).toContain("PUT 400 entry.update_own");
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.error?.message).toMatch(/project/i);
        expect(refused.error?.message).not.toMatch(/Unrecognized key/);
        const entry = entryIn(mock, ownEntry) as Placed;
        expect(entry.projectId).toBe(FX.projects.joined.id);
        expect(entry.taskId).toBe(FX.tasks.joined.id);
    });

    it("refuses clear_task together with a task", async () => {
        const { call, served } = await session("owner", "a");
        const refused = await call("clockify_fix_entry", { entry_id: ownEntry, clear_task: true, task: FX.tasks.joined.name });

        expect(refused.ok).toBe(false);
        expect(refused.error?.message).toMatch(/clear_task cannot be combined with task/);
        expect(served().filter((line) => line.startsWith("PUT"))).toEqual([]);
    });
});

describe("an invoice draft filled from the receipt", () => {
    it("imports the client's time through the returned next step", async () => {
        const { call, mock } = await session("admin", "a");
        const clients = mock.state.clients as unknown as Array<{ id: string; name: string }>;
        if (clients.length === 0) clients.push({ id: "c1c1c1c1c1c1c1c1c1c1c1c1", name: "Billed client" });
        const clientId = clients[0]!.id;
        const preview = await call("clockify_invoice_client_work", { client_id: clientId, currency: "USD", dry_run: true });
        expect(preview.error).toBeUndefined();
        const created = await call("clockify_invoice_client_work", {
            client_id: clientId,
            currency: "USD",
            confirm_token: (preview.data as { confirm_token: string }).confirm_token,
        });

        expect(created.ok).toBe(true);
        expect(created.warnings?.find((warning) => warning.code === "invoice_has_no_items")?.message).toMatch(/draft created/i);
        const step = created.next?.find((action) => action.tool === "clockify_invoices_import_time");
        expect(step?.args).toEqual({ invoiceId: created.ids?.invoiceId });
        expect(step?.reason).toMatch(/\bfrom\b.*\bto\b/);

        // The step runs once the date range it names is added.
        const args = { ...step!.args, from: "2026-11-01T00:00:00Z", to: "2026-11-30T23:59:59Z" };
        const importPreview = await call(step!.tool, { ...args, dry_run: true });
        expect(importPreview.error).toBeUndefined();
        const imported = await call(step!.tool, {
            ...args,
            confirm_token: (importPreview.data as { confirm_token: string }).confirm_token,
        });
        expect(imported.error).toBeUndefined();
        expect(imported.ok).toBe(true);
        const invoice = (mock.state.invoices as unknown as Array<{ id: string; items?: unknown[] }>).find((item) => item.id === created.ids?.invoiceId);
        expect(invoice?.items).toHaveLength(1);
    });
});

describe("a task searched across more projects than the search reads", () => {
    async function capped(withEarlyTask: boolean) {
        const { call, mock } = await session("owner", "a", "full", { exactLastPage: true });
        const hex = (n: number) => n.toString(16).padStart(24, "c");
        const projects = mock.state.projects;
        for (let index = 0; index < 1000; index += 1) projects.push({ id: hex(index), name: `Filler ${index}`, archived: false, public: true, memberships: [] });
        const late = { id: hex(5000), name: "Late project", archived: false, public: true, memberships: [] };
        projects.push(late);
        const early = projects[0] as { id: string };
        if (withEarlyTask) mock.tasks!.push({ id: hex(6000), name: "Capped design", projectId: early.id, status: "ACTIVE" });
        mock.tasks!.push({ id: hex(6001), name: "Capped design", projectId: late.id, status: "ACTIVE" });
        const day = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
        const work = { task: "Capped design", start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z`, description: "Capped" };

        const refused = await call("clockify_log_work", work);
        expect(refused.error?.code, JSON.stringify(refused.error)).toBe("invalid_request");
        expect(refused.recovery?.hint).toMatch(/project or project_id/);
        expect(mock.state.entries.some((item) => item.description === "Capped")).toBe(false);

        const logged = await call("clockify_log_work", { ...work, project_id: late.id });
        expect(logged.error, JSON.stringify(logged.error)).toBeUndefined();
        const created = mock.state.entries.filter((item) => item.description === "Capped");
        expect(created).toHaveLength(1);
        expect(created[0]).toMatchObject({ projectId: late.id, taskId: hex(6001) });
    }

    it("asks for the project instead of guessing when a scanned project also holds the task", async () => {
        await capped(true);
    });

    it("asks for the project instead of saying the task is absent when only an unscanned project holds it", async () => {
        await capped(false);
    });
});

describe("workspace settings changed during a session", () => {
    it("shows the change in the next diagnostic, and says the settings are cached when they cannot be read again", async () => {
        let failSettings = false;
        // Profile e closes the user list, so the member's roles, and with them some permissions, are unknown.
        const { call, mock } = await session("member", "e", "full", {
            failRequest: ({ method, path }) => (failSettings && method === "GET" && path === `/workspaces/${mock.workspaceId}` ? 503 : undefined),
        });
        const before = await call("clockify_status");
        const access = (envelope: Envelope) => (envelope.data as { access?: { requiredFields?: string[]; settings?: string; statements?: Array<{ state: string; text: string }> } }).access;
        expect(access(before)?.requiredFields).not.toContain("tag");
        const unknownBefore = access(before)?.statements?.filter((statement) => statement.state === "unknown").map((statement) => statement.text);
        expect(unknownBefore).toContain("add or change another user's time");

        mock.workspace!.workspaceSettings.forceTags = true; // an admin makes Tag a required field
        const after = await call("clockify_status");
        expect(access(after)).toMatchObject({ settings: "fresh" });
        expect(access(after)?.requiredFields).toContain("tag");
        expect(access(after)?.statements?.filter((statement) => statement.state === "unknown").map((statement) => statement.text)).toEqual(unknownBefore);

        failSettings = true;
        const cached = await call("clockify_status");
        expect(access(cached)).toMatchObject({ settings: "cached" });
        expect(access(cached)?.requiredFields).toContain("tag");
        expect(access(cached)?.statements?.filter((statement) => statement.state === "unknown").map((statement) => statement.text)).toEqual(unknownBefore);
    });
});

describe("a project archived and then not deleted", () => {
    it("keeps the archive in the receipt and offers a read-back that runs", async () => {
        let failDelete = false;
        const { call, mock } = await session("admin", "-", "full", {
            failRequest: ({ method, path }) => (failDelete && method === "DELETE" && path.includes("/projects/") ? 500 : undefined),
        });
        const project = mock.state.projects[0] as { id: string; archived: boolean };

        const preview = await call("clockify_projects_delete", { projectId: project.id, dry_run: true });
        failDelete = true;
        const failed = await call(preview.next![0]!.tool, preview.next![0]!.args);

        expect(failed.ok).toBe(false);
        expect(failed.changed?.updated).toEqual([{ type: "project", id: project.id, state: "archived" }]);
        expect(project.archived).toBe(true);
        expect(failed.recovery).toMatchObject({ tool: "clockify_projects_get", args: { projectId: project.id } });
        const readBack = await call(failed.recovery!.tool!, failed.recovery!.args);
        expect(readBack.ok).toBe(true);
        expect(readBack.data).toMatchObject({ id: project.id, archived: true });
    });
});
