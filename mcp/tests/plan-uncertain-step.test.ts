import { afterEach, expect, it, vi } from "vitest";

import { session, type Json } from "./twin-session.js";

/** The waits of the server that run now. The clock moves only during one, so real work takes no time on it, however slow the machine is. */
const waits = vi.hoisted(() => ({ running: 0 }));
vi.mock(import("@apet97/clockify115-sdk/lag"), async (original) => {
    const { createClockifyLag, ...rest } = await original();
    return {
        ...rest,
        createClockifyLag: ({ sleep, ...options } = {}) => createClockifyLag({
            ...options,
            ...(sleep && { sleep: async (ms: number) => {
                waits.running++;
                await sleep(ms).finally(() => { waits.running--; });
            } }),
        }),
    };
});

// A create without a sure answer: the SDK waits 35 seconds for a record that may still appear, before it sends once more. An MCP
// client gives a call up after 60 seconds, and then the assistant knows nothing.

afterEach(() => { vi.useRealTimers(); });

/** Applies the changes, and says how long the answer took on the clock of the server. */
async function apply({ call }: Awaited<ReturnType<typeof session>>, changes: Json[]) {
    const { data } = await call("clockify_plan_change", { changes });
    const args = { changes, plan_id: data.plan_id, budget: changes.length };
    const preview = await call("clockify_apply_plan", { ...args, dry_run: true });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const started = Date.now();
    let seconds: number | undefined;
    const answer = call("clockify_apply_plan", { ...args, confirm_token: preview.data.confirm_token })
        .finally(() => { seconds = (Date.now() - started) / 1000; });
    while (seconds === undefined) {
        await new Promise(setImmediate);
        if (waits.running > 0) await vi.advanceTimersByTimeAsync(500);
    }
    return { ...await answer, seconds };
}

it("answers in time when a project of that name exists, with Clockify's sentence and the steps that are done", async () => {
    const run = await session(), { client, workspaceId, twin } = run;
    await client.projects.create({ workspaceId, name: "Website" });
    const { isError, text, seconds } = await apply(run, [
        { key: "client", action: "clients.create", body: { name: "Beta" } },
        { key: "project", action: "projects.create", body: { name: "Website" } },
    ]);
    expect(isError).toBe(true);
    expect(seconds).toBeLessThan(50);
    expect(JSON.parse(text)).toMatchObject({
        error: { message: expect.stringMatching(/may have succeeded.* Clockify answered 400: .*Website.* already exists/) as string },
        recovery: { retryable: false },
        plan: { complete: false, results: [{ key: "client", status: "applied" }, { key: "project", status: "reconcile" }] },
    });
    expect(twin.state.projects.filter(({ name }) => name === "Website")).toHaveLength(1);
});

it("still sends a create again after an uncertain answer, once a complete search found nothing", async () => {
    const run = await session(), { twin } = run;
    twin.inject({ kind: "server-error", operation: "tags.create", status: 502, remaining: 1 });
    const { data, text, seconds } = await apply(run, [{ key: "tag", action: "tags.create", body: { name: "Design" } }]);
    expect(data, text).toMatchObject({ complete: true, applied: 1 });
    expect(seconds).toBeGreaterThanOrEqual(35);
    expect(twin.state.tags.filter(({ name }) => name === "Design")).toHaveLength(1);
});
