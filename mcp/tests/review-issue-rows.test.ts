import { expect, it } from "vitest";

import { session } from "./twin-session.js";

type Issue = { code: string; entry_id: string; description?: string };
type Row = { id: string; timeInterval: { start: string } };

/** Twenty complete entries, then one without a project and one without a project and a description. */
async function week() {
    const run = await session({ timeZone: "America/New_York" });
    const { client, workspaceId } = run;
    const { id: projectId } = await client.projects.create({ workspaceId, name: "Website" });
    const at = (hour: number) => new Date(Date.UTC(2026, 5, 15, hour)).toISOString().replace(".000Z", "Z");
    const log = async (hour: number, fields: { description?: string; projectId?: string }) =>
        String((await client.timeEntries.create({ workspaceId, start: at(hour), end: at(hour + 1), ...fields })).id);
    for (let hour = 5; hour < 25; hour++) await log(hour, { description: `Work ${hour}`, projectId: String(projectId) });
    const long = await log(25, { description: `Call with Ana\nabout ${"the new page ".repeat(20)}` });
    const bare = await log(26, {});
    return { ...run, long, bare };
}

it("a review names the day and the description of each entry that lacks something, and gives each fix once", async () => {
    const { call, long, bare } = await week();
    const { data, next } = await call("clockify_review_day", { date: "2026-06-15" });
    const issues = data.issues as Issue[];
    expect(issues).toMatchObject([
        { code: "missing_project", entry_id: long, start: "2026-06-16T01:00:00Z", local_start: "2026-06-15T21:00:00", description: expect.stringMatching(/^Call with Ana about the new page .*…$/) },
        { code: "missing_description", entry_id: bare }, { code: "missing_project", entry_id: bare },
    ]);
    expect(issues[0]!.description!.length).toBeLessThanOrEqual(80);
    expect(issues[1]).not.toHaveProperty("description");
    expect(next.filter(({ tool }) => tool === "clockify_fix_entry")).toHaveLength(3);
    expect(data).not.toHaveProperty("suggestedActions");
});

it("include_entries shows the entries of the issues first, in the order of the day", async () => {
    const { call, long, bare } = await week();
    const rows = async (more: object) => (await call("clockify_review_day", { date: "2026-06-15", include_entries: true, ...more })).data.entries as Row[];
    const entries = await rows({});
    expect(entries).toHaveLength(15);
    expect(entries.slice(-2).map(({ id }) => id)).toEqual([long, bare]);
    const starts = entries.map(({ timeInterval }) => Date.parse(timeInterval.start));
    expect(starts).toEqual([...starts].sort((a, b) => a - b));
    expect((await rows({ max_rows: 1 })).map(({ id }) => id)).toEqual([long]);
    expect(await rows({ max_rows: 0 })).toEqual([]);
});
