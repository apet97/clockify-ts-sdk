import { expect, it } from "vitest";

import { session } from "./twin-session.js";

it("cleans up only the run it names, and every run of a prefix", async () => {
    const { client, workspaceId, write, call } = await session();
    const seed = async (run_id: string) => (await call("clockify_demo_seed", { run_id })).next[0];
    const cleanup = await seed("1");
    await seed("10");
    await seed("2");
    const projects = async () => (await client.projects.list({ workspaceId })).map(({ name }) => name).filter((name) => name?.startsWith("DEMO-")).sort();

    expect(cleanup?.tool).toBe("clockify_demo_cleanup");
    expect(await write("clockify_demo_cleanup", cleanup?.args ?? {})).toMatchObject({ deleted: 5 });
    expect(await projects()).toEqual(["DEMO-10-project", "DEMO-2-project"]);

    expect(await write("clockify_demo_cleanup", { prefix: "DEMO-" })).toMatchObject({ deleted: 10 });
    expect(await projects()).toEqual([]);
});
