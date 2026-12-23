import { describe, expect, it } from "vitest";

import { session, type Json } from "./twin-session.js";

// A list that holds one page says so, and takes the page that comes next.

type Run = Awaited<ReturnType<typeof session>>;

const DECEMBER = { start: "2026-12-01T00:00:00Z", end: "2026-12-31T23:59:59Z" };

/** Makes two rows for the list and returns the arguments that the list needs. */
const TWO_ROWS: Record<string, (run: Run) => Promise<Json>> = {
    clockify_scheduling_assignments_list: assignments,
    clockify_scheduling_assignments_list_per_project: assignments,
    clockify_scheduling_capacity: async ({ client, twin, workspaceId }) => {
        const { id } = await client.projects.create({ workspaceId, name: "Audit" });
        for (const user of twin.state.users.slice(0, 2)) {
            await client.scheduling.createRecurring({ workspaceId, userId: String(user.id), projectId: id!, start: "2026-12-14T00:00:00Z", end: "2026-12-15T00:00:00Z", hoursPerDay: 2 });
        }
        return { ...DECEMBER, extra: { statusFilter: "ALL" } };
    },
    clockify_projects_templates_list: async ({ client, workspaceId }) => {
        for (const name of ["Audit", "Launch"]) {
            const { id } = await client.projects.create({ workspaceId, name });
            await client.projects.updateTemplate({ workspaceId, projectId: id!, isTemplate: true });
        }
        return {};
    },
    clockify_time_off_policies_list: async (run) => {
        await policy(run, "Second leave");
        return {};
    },
    clockify_time_off_balances_list: async ({ twin }) => ({ policyId: twin.state.policies[0]!.id }),
    clockify_time_off_balance_for_user: async (run) => {
        await policy(run, "Second leave");
        return { userId: run.twin.userId };
    },
    clockify_time_off_requests_list: async (run) => {
        const policyId = run.twin.state.policies[0]!.id;
        for (const start of ["2027-02-01", "2027-03-01"]) {
            await run.write("clockify_time_off_requests_submit", { policyId, start, days: 1, note: "Away" });
        }
        return {};
    },
    clockify_shared_reports_list: async ({ write }) => {
        const filter = { dateRangeStart: "2026-11-01T00:00:00.000Z", dateRangeEnd: "2026-11-30T23:59:59.999Z", exportType: "JSON", summaryFilter: { groups: ["PROJECT"] } };
        for (const name of ["First", "Second"]) await write("clockify_shared_reports_create", { name, type: "SUMMARY", filter });
        return {};
    },
    clockify_users_list: async () => ({}),
    clockify_groups_list: async ({ client, workspaceId }) => {
        for (const name of ["Design", "Sales"]) await client.userGroups.create({ workspaceId, name });
        return {};
    },
};

async function assignments({ client, twin, workspaceId }: Run): Promise<Json> {
    for (const name of ["Audit", "Launch"]) {
        const { id } = await client.projects.create({ workspaceId, name });
        await client.scheduling.createRecurring({ workspaceId, userId: twin.userId, projectId: id!, start: "2026-12-14T00:00:00Z", end: "2026-12-15T00:00:00Z", hoursPerDay: 2 });
    }
    return DECEMBER;
}

async function policy({ write, twin }: Run, name: string): Promise<string> {
    return String((await write("clockify_time_off_policies_create", { name, timeUnit: "DAYS", userIds: [twin.userId] })).id);
}

describe("a list with more rows than its page", () => {
    it.each(Object.entries(TWO_ROWS))("%s says so and gives the next page", async (tool, prepare) => {
        const run = await session({ decisions: "model" });
        const args = await prepare(run);
        const page = async (more: Json) => {
            const result = await run.call(tool, { ...args, ...more });
            expect(result.isError, result.text).toBe(false);
            const { data, meta } = JSON.parse(result.text) as { data: unknown; meta: Json };
            return { rows: Array.isArray(data) ? data : Object.values(data as Json).find(Array.isArray), meta };
        };

        const first = await page({ pageSize: 1 }), second = await page({ page: 2, pageSize: 1 });

        expect(first).toMatchObject({ rows: [expect.anything()], meta: { page: 1, pageSize: 1, hasMore: true } });
        expect(second).toMatchObject({ rows: [expect.anything()], meta: { page: 2 } });
        expect(second.rows).not.toEqual(first.rows);
        expect(await page({ pageSize: 200 })).toMatchObject({ meta: { hasMore: false } });
    });
});

describe("the time-off policies", () => {
    it("include an archived one when the caller asks for it", async () => {
        const run = await session({ decisions: "model" });
        const policyId = await policy(run, "Old leave");
        await run.write("clockify_time_off_policies_archive", { policyId, archived: true });
        const names = async (args: Json) => ((await run.call("clockify_time_off_policies_list", args)).data as unknown as Json[]).map(({ name }) => name);

        expect(await names({})).not.toContain("Old leave");
        expect(await names({ status: "ARCHIVED" })).toEqual(["Old leave"]);
        expect(await names({ status: "ALL" })).toContain("Old leave");
    });
});
