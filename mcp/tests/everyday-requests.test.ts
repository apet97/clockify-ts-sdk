import { describe, expect, it } from "vitest";

import { session } from "./twin-session.js";

// Requests as people say them ("share November with this client"), each checked against the record that the twin holds afterwards.

describe("a shared report for one client", () => {
    const november = { dateRangeStart: "2026-11-01T00:00:00.000Z", dateRangeEnd: "2026-11-30T23:59:59.999Z", exportType: "JSON", summaryFilter: { groups: ["PROJECT"] } };

    it("shows only the projects and people that the caller names", async () => {
        const { twin, write } = await session();
        const projects = { ids: [twin.fixtures.projects.joined.id] }, users = { ids: [twin.userId] };

        await write("clockify_shared_reports_create", { name: "For the client", type: "SUMMARY", public: true, filter: { ...november, projects, users } });

        expect(twin.state.sharedReports).toMatchObject([{ isPublic: true, filter: { projects, users } }]);
    });
});

describe("time on a billable project", () => {
    const worked = { start: "2026-12-16T08:00:00Z", end: "2026-12-16T09:00:00Z" };
    async function office() {
        const run = await session();
        const project = async (name: string, billable: boolean) => (await run.client.projects.create({ workspaceId: run.workspaceId, name, billable })).id!;
        const paid = await project("Website", true), free = await project("Internal", false);
        const flags = () => run.twin.state.entries.filter((entry) => ["Copy", "Call"].includes(String(entry.description))).map((entry) => entry.billable);
        return { ...run, paid, free, flags };
    }

    it.each([
        ["clockify_log_work", { project: "Website", description: "Copy", ...worked }],
        ["clockify_start_work", { project: "Website", description: "Copy" }],
        ["clockify_switch_work", { project: "Website", description: "Copy" }],
    ] as const)("is billable with %s, unless the caller says otherwise", async (tool, args) => {
        const { write, flags } = await office();
        await write(tool, args);
        await write("clockify_stop_work", {});
        await write(tool, { ...args, description: "Call", billable: false });
        expect(flags()).toEqual([true, false]);
    });

    it.each([["clockify_entries_log", worked], ["clockify_timer_start", {}]] as const)("is billable with %s and an ID", async (tool, args) => {
        const { write, flags, paid } = await office();
        await write(tool, { projectId: paid, description: "Copy", ...args });
        expect(flags()).toEqual([true]);
    });

    it("is not billable on a project that is not", async () => {
        const { write, flags, sent } = await office();
        await write("clockify_log_work", { project: "Internal", description: "Copy", ...worked });
        expect(flags()).toEqual([false]);
        expect(sent.at(-1)?.body).not.toHaveProperty("billable");
    });
});
