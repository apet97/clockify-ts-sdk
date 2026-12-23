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
