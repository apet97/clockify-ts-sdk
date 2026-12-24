import { readFileSync } from "node:fs";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { ToolAuthorizationError } from "../src/tool-authorization.js";

import { connectEach } from "./harness.js";

const full = connectEach();
const lean = connectEach({ discoveryEnv: { CLOCKIFY_MCP_TOOLS: "lean" } });
const read = connectEach({ statelessToolGroups: "all", readOnly: true });
const WS = "1".repeat(24);
const TAG = "2".repeat(24);
const PROJECT = "5".repeat(24);
const CANDIDATE = "6".repeat(24);
const plan = "clockify_plan_change";
const apply = "clockify_apply_plan";
const tag = { key: "new-tag", action: "tags.create", body: { name: "Design" } };
const edit = { key: "edit-tag", action: "tags.update", path: { tagId: TAG }, patch: { name: "Blue" } };
const next = { ...tag, key: "second-tag", body: { name: "Analysis" } };
const fixture = new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url);
const { rows } = JSON.parse(readFileSync(fixture, "utf8")) as {
    rows: Array<{ role: string; operationId: string; response: { workspaceSettings: Record<string, unknown> } }>;
};

interface Result {
    ok: boolean;
    data: {
        plan_id: string;
        counts: { mutations: number };
        items: unknown[];
        confirm_token: string;
        preview: unknown;
    };
    next?: Array<{ tool: string; args: Record<string, unknown> }>;
    error?: { code: string; message: string };
}

async function setup(connect = full) {
    const state = {
        userId: "3".repeat(24), role: "owner", plan: "TRIAL", name: "Red", block: "", failure: "",
        attempts: [] as string[], requests: [] as string[], writes: [] as string[], landed: [] as Array<Record<string, unknown>>,
    };
    const client = createClockifyClient({ apiKey: "fake", maxRetries: 0, fetch: async (input, init) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname.replace(/^\/api\/v1/, "");
        const prefix = "/workspaces/" + WS;
        const caller = { id: state.userId, email: "user@example.org", status: "ACTIVE" };
        state.requests.push(request.method + " " + path);
        if (request.method === "GET") {
            if (path === "/user") return Response.json(caller);
            if (path === prefix) {
                const profile = rows.find(row => row.operationId === "getWorkspaceInfo" && row.role === state.role)!.response;
                return Response.json({ ...profile, id: WS, featureSubscriptionType: state.plan });
            }
            if (path === prefix + "/users") {
                return Response.json([{ ...caller, roles: state.role === "owner" ? [{ role: "WORKSPACE_OWN" }] : [] }]);
            }
            if (path === prefix + "/projects/" + PROJECT) return Response.json({
                id: PROJECT, workspaceId: WS, name: "Draft", public: false, billable: false, archived: false, note: "Internal",
            });
            if (path === prefix + "/tags/" + TAG) return Response.json({ id: TAG, workspaceId: WS, name: state.name, archived: false });
            // Planning a create searches for records that already match it (wrapper plan read-back).
            if (path === prefix + "/tags") return Response.json(state.landed);
            if (path === prefix + "/projects") return Response.json([]);
        } else {
            const { name } = await request.json() as { name: string };
            state.writes.push(name);
            if (state.failure && name === "Analysis") {
                // The create landed although its answer failed: the read-back finds it, but cannot attribute it.
                state.landed.push({ id: CANDIDATE, workspaceId: WS, name, archived: false });
                if (state.failure === "lost") throw new TypeError("response lost");
                return Response.json({ message: "invalid tag", code: 400 }, { status: 400 });
            }
            if (path === prefix + "/projects" || path === prefix + "/projects/" + PROJECT) {
                return Response.json({ id: PROJECT, workspaceId: WS, name, public: true }, { status: request.method === "POST" ? 201 : 200 });
            }
            if (path === prefix + "/tags") {
                const created = { id: "4".repeat(24), workspaceId: WS, name, archived: false };
                state.landed.push(created);
                return Response.json(created, { status: 201 });
            }
            if (path === prefix + "/tags/" + TAG && request.method === "PUT") return Response.json({ id: TAG, workspaceId: WS, name });
        }
        throw new Error("Unexpected " + request.method + " " + path);
    } });
    const context: Context = { client, workspaceId: WS, authorizeTool({ toolName }) {
        state.attempts.push(toolName);
        if (state.block === toolName) throw new ToolAuthorizationError();
    } };
    const session = await connect(context);
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await session.callTool({ name, arguments: args });
        return result.structuredContent as unknown as Result;
    };
    const preview = async (changes: unknown[] = [tag]) => {
        const review = await call(plan, { changes });
        expect(review).toMatchObject({ ok: true, next: [{ tool: apply }] });
        const action = review.next![0]!.args;
        const ready = await call(apply, action);
        expect(ready).toMatchObject({ ok: true, data: { confirm_token: expect.any(String) } });
        return ready.next![0]!.args;
    };
    return { state, call, preview };
}

describe("SDK permission and plan workflows", () => {
    it("checks a captured caller and reports the precise recording behind the answer", async () => {
        const { state, call } = await setup();
        state.role = "member";
        const answer = await call("clockify_can", { action: "projects.create" });
        expect(answer.data).toMatchObject({ status: "supported", evidence: "observed",
            match: { recordedCase: expect.stringContaining("spec/evidence/"), plan: { normalized: "PRO" } } });
        state.plan = "BASIC";
        const invoices = await call("clockify_can", { action: "invoices.list" });
        expect(invoices.data).toMatchObject({ status: "restricted", evidence: "documented", requiredPlan: "STANDARD" });
        expect(state.writes).toEqual([]);
    });

    it("refuses invalid facts, bad paths and mixed goal/changes locally", async () => {
        const { state, call } = await setup();
        for (const [name, args] of [
            ["clockify_can", { action: "projects.create", entity: { role: "owner" } }],
            ["clockify_can", { action: "no.operation" }],
            [plan, { changes: [tag], goal: "create a project" }],
            [plan, { changes: [{ ...edit, path: { tagId: "bad" } }] }],
            [plan, { changes: [tag, { ...tag, action: "users.invite" }] }],
            [plan, { changes: [{ ...tag, workspaceId: "other" }] }],
        ] as const) expect(await call(name, args)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        expect(state.requests).toEqual([]);
    });

    it("executes the README batch across confirmation without reordering its writes", async () => {
        const { state, call, preview } = await setup();
        const confirmation = await preview([
            { key: "project-71", action: "projects.create", body: { name: "Handover", isPublic: true } },
            { key: "tag-44", action: "tags.create", body: { name: "Review" } },
        ]);
        expect(await call(apply, confirmation)).toMatchObject({ ok: true, data: { applied: 2, complete: true } });
        expect(state.writes).toEqual(["Handover", "Review"]);
    });

    it("shows old visibility before a publication and accepts the same patch with reordered keys", async () => {
        const { state, call } = await setup();
        const change = { key: "publish", action: "projects.update", path: { projectId: PROJECT }, patch: { name: "Final", isPublic: true } };
        const review = await call(plan, { changes: [change] });
        const item = review.data.items[0] as { before: unknown; after: unknown };
        expect(item.before).toEqual({ name: "Draft", isPublic: false });
        expect(item.after).toEqual({ name: "Final", isPublic: true });
        const changes = [{ ...change, patch: { isPublic: true, name: "Final" } }];
        const ready = await call(apply, { ...review.next![0]!.args, changes });
        expect(state.writes).toEqual([]);
        expect(await call(apply, ready.next![0]!.args)).toMatchObject({ ok: true, data: { applied: 1, complete: true } });
        expect(state.writes).toEqual(["Final"]);
    });

    it("offers the reviewed PUT, checks the original budget and consumes one confirmation", async () => {
        const { state, call } = await setup();
        const review = await call(plan, { changes: [edit] });
        expect(review.data).toMatchObject({ counts: { mutations: 1 }, items: [
            { kind: "update", path: { tagId: TAG }, before: { name: "Red" }, after: { name: "Blue" } },
        ] });
        const args = review.next![0]!.args;
        expect(await call(apply, { ...args, budget: 0 })).toMatchObject({ ok: false });
        expect(await call(apply, { ...args, dry_run: false })).toMatchObject({ ok: false });
        const ready = await call(apply, args);
        expect(state.writes).toEqual([]);
        const confirm = ready.next![0]!.args;
        expect(await call(apply, confirm)).toMatchObject({ ok: true, changed: { updated: [{ type: "tag", id: TAG }] },
            data: { applied: 1, skipped: 0, complete: true } });
        expect(await call(apply, confirm)).toMatchObject({ ok: false });
        expect(state.writes).toEqual(["Blue"]);
        expect(state.requests.at(-1)).toBe("PUT /workspaces/" + WS + "/tags/" + TAG);
    });

    it.each(["caller", "target", "policy", "budget", "payload"] as const)("rechecks the %s after preview", async change => {
        const { state, call, preview } = await setup();
        const confirm = await preview([tag, edit]);
        if (change === "caller") state.userId = "7".repeat(24);
        if (change === "target") state.name = "New";
        if (change === "policy") state.block = "clockify_tags_update";
        if (change === "budget") confirm.budget = 3;
        if (change === "payload") confirm.changes = [tag, next];
        expect(await call(apply, confirm)).toMatchObject({ ok: false, error: {
            code: change === "policy" ? "auth_or_permission" : change === "payload" || change === "budget" ? "invalid_request" : "conflict",
        } });
        expect(state.writes).toEqual([]);
    });

    it("checks nested project work against the current tool policy", async () => {
        const { state, call, preview } = await setup();
        const confirm = await preview([{ key: "project", action: "projects.create", body: {
            name: "New", tasks: [{ name: "Design" }], isPublic: true,
        } }]);
        state.block = "clockify_tasks_create";
        expect(await call(apply, confirm)).toMatchObject({ ok: false, error: { code: "auth_or_permission" } });
        expect(state.writes).toEqual([]);
    });

    it("leaves no apply action when the fresh caller is restricted", async () => {
        const { state, call } = await setup();
        state.role = "member";
        const result = await call(plan, { changes: [edit] });
        expect(result.data.items).toMatchObject([{ capability: { status: "restricted" } }]);
        expect(result.next).toBeUndefined();
        const args = { changes: [edit], plan_id: result.data.plan_id, budget: 1, dry_run: true };
        expect(await call(apply, args)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        expect(state.writes).toEqual([]);
    });

    it("stops a read policy denial before inspecting a target", async () => {
        const { state, call } = await setup();
        state.block = "clockify_tags_get";
        expect(await call(plan, { changes: [edit] })).toMatchObject({ ok: false, error: { code: "auth_or_permission" } });
        expect(state.requests).toEqual([]);
    });

    // AM-4: a Clockify error reply does not prove that the create was refused, so both stay unresolved. The
    // read-back finds one new matching tag but cannot tell whether this create made it: it is offered as a
    // candidate, never adopted, and nothing is sent again.
    it.each([["rejected", "reconcile"], ["lost", "reconcile"]])("surfaces %s writes and their candidate without retrying, even on a re-apply", async (failure, status) => {
        const { state, call, preview } = await setup();
        const changes = [tag, next, { ...tag, key: "last", body: { name: "Unsent" } }];
        const args = await preview(changes);
        state.failure = failure;
        const result = await call(apply, args);
        expect(result).toMatchObject({ ok: false, recovery: { retryable: false }, changed: { created: [{ id: "4".repeat(24) }] },
            plan: { complete: false, results: [{ key: tag.key, status: "applied" }, {
                key: next.key, status, candidate: CANDIDATE, reason: expect.stringContaining("Check the candidate"),
            }] } });
        expect(state.writes).toEqual(["Design", "Analysis"]);
        // A new plan now sees the candidate as an existing tag. The create stays in reconcile with its
        // candidate until someone adopts or rejects it: no second POST.
        const again = await call(apply, await preview(changes));
        expect(again).toMatchObject({ ok: false, plan: { results: [
            { key: tag.key, status: "skipped" }, { key: next.key, status: "reconcile", candidate: CANDIDATE },
        ] } });
        expect(state.writes).toEqual(["Design", "Analysis"]);
    });

    it("routes a guarded plan through the lean executor and omits it in read-only mode", async () => {
        const limited = await setup(read);
        const review = await limited.call(plan, { changes: [tag] });
        expect(review.ok).toBe(true);
        expect(review.next).toBeUndefined();
        expect(limited.state.writes).toEqual([]);
        const { state, call } = await setup(lean);
        const first = await call(plan, { changes: [tag] });
        const preview = first.next![0]!;
        expect(preview).toMatchObject({ tool: "clockify_tools_write", args: { tool: apply, arguments: { dry_run: true } } });
        const ready = await call(preview.tool, preview.args);
        const confirm = ready.next![0]!;
        expect(confirm).toMatchObject({ tool: "clockify_tools_write", args: { tool: apply } });
        expect(await call(confirm.tool, confirm.args)).toMatchObject({ ok: true, data: { applied: 1 } });
        expect(state.writes).toEqual(["Design"]);
    });
});
