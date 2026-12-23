import { expect, it } from "vitest";

import { session, type Json } from "./twin-session.js";

const start = async () => {
    const { client, workspaceId, call, sent } = await session();
    const { id: projectId } = await client.projects.create({ workspaceId, name: "Alpha" }) as { id: string };
    const plan = (changes: Json[]) => call("clockify_plan_change", { changes });
    /** Plans, previews and confirms, and gives the first answer that is an error. */
    const apply = async (changes: Json[]) => {
        const planned = await plan(changes);
        if (planned.isError) return planned;
        const args = { changes, plan_id: planned.data.plan_id, budget: (planned.data.counts as { mutations: number }).mutations };
        const preview = await call("clockify_apply_plan", { ...args, dry_run: true });
        return preview.isError ? preview : call("clockify_apply_plan", { ...args, confirm_token: preview.data.confirm_token });
    };
    const name = async () => (await client.projects.get({ workspaceId, projectId })).name;
    return { client, workspaceId, projectId, call, plan, apply, name, sent };
};
const rename = (projectId: string, key: string) => ({ key, action: "projects.update", path: { projectId }, patch: { name: "Beta" } });
const newTag = { key: "tag", action: "tags.create", body: { name: "Design" } };

it("refuses a change that was undone since it was applied with this key, and makes it with a new key", async () => {
    const { projectId, plan, apply, call, name } = await start();
    expect((await apply([rename(projectId, "rename")])).data).toMatchObject({ complete: true, applied: 1 });
    await call("clockify_projects_update", { projectId, name: "Alpha" });

    const again = await plan([rename(projectId, "rename")]);
    expect(again.isError).toBe(true);
    expect(again.text).toContain('\\"rename\\"');
    expect(again.text).toContain("new key");

    expect((await apply([rename(projectId, "rename-again")])).data).toMatchObject({ complete: true, applied: 1 });
    expect(await name()).toBe("Beta");
});

it("refuses to call a deleted record reused", async () => {
    const { client, workspaceId, apply } = await start();
    const { data } = await apply([newTag]);
    await client.tags.delete({ workspaceId, tagId: (data.results as { entityId: string }[])[0]!.entityId });

    const again = await apply([newTag]);
    expect(again.isError).toBe(true);
    expect(again.text).toContain('\\"tag\\"');
    expect((await apply([{ ...newTag, key: "tag-again" }])).data).toMatchObject({ complete: true, applied: 1 });
});

it("names a key that another change used, before anybody confirms", async () => {
    const { projectId, plan, apply, sent } = await start();
    await apply([rename(projectId, "1")]);
    const writes = sent.length;
    const other = await plan([{ ...newTag, key: "1" }, { ...newTag, key: "2", body: { name: "Analysis" } }]);
    expect(other.isError).toBe(true);
    expect(other.text).toContain('\\"1\\"');
    expect(other.text).not.toContain('\\"2\\"');
    expect(sent).toHaveLength(writes);
});

it("still skips the finished changes of a batch that is sent again", async () => {
    const { projectId, apply } = await start();
    await apply([newTag, rename(projectId, "rename")]);
    expect((await apply([newTag, rename(projectId, "rename"), { ...newTag, key: "rest", body: { name: "Analysis" } }])).data)
        .toMatchObject({ complete: true, applied: 1, skipped: 2 });
});
