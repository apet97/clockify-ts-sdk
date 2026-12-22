import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { ClockifyApiError, type ClockifyApi } from "../src/index.js";
import { sharedReportConflicts, UnsafeUpdateError } from "../updates.js";

interface Content { name?: string; type: "SUMMARY"; filter: Record<string, unknown> }
interface Row { case: string; status: number; method: string; path: string; request: { body: Content }; response: Content & { id: string; filters?: Content } }
const recorded = (name: string) =>
    (JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${name}.json`, import.meta.url), "utf8")) as { rows: Row[] }).rows;
const rows = recorded("live-link-parts");
const created = rows.find((row) => row.case === "parts.create")!;
const opened = rows.find((row) => row.case === "parts.create.read")!.response.filters!;
const report: ClockifyApi.SharedReport = { id: "r1", type: "SUMMARY" };

function client(filters: unknown = opened) {
    const views: unknown[] = [];
    const view = async (request: unknown) => {
        views.push(request);
        if (filters instanceof Error) throw filters;
        return { json: async () => ({ totals: [], filters }) };
    };
    return { views, api: { sharedReports: { view } } as never };
}
const conflicts = (asked: Parameters<typeof sharedReportConflicts>[2]) => sharedReportConflicts(client().api, report, asked);

describe("sharedReportConflicts", () => {
    // Every update answered 200, and its reply shows the type and the filter that the report was made with.
    const ignored = rows.filter((row) => row.method === "PUT" && row.request.body.filter !== undefined);
    const partOf = (name: string) => {
        if (/^type/.test(name)) return ["type"];
        if (/left-out|for-member/.test(name)) return [];
        if (/^name-and-start/.test(name)) return ["filter.dateRangeStart"];
        return [`filter.${name.replace(".by-admin", "").replace(/^projects$/, "projects.ids")}`];
    };

    it.each(ignored.map((row) => [row.case.slice("parts.update.".length), row] as const))("names what the recorded update of %s could not change", async (name, { status, request, response }) => {
        expect(status).toBe(200);
        expect([response.type, response.filter.dateRangeStart]).toEqual(["SUMMARY", "2024-04-01T00:00:00Z"]);
        const { api } = client({ type: response.type, filter: response.filter });
        expect(await sharedReportConflicts(api, report, request.body)).toEqual(partOf(name));
    });

    it("covers the type and each of the 26 parts of a filter that were recorded", () => {
        expect(new Set(ignored.flatMap((row) => partOf(row.case.slice("parts.update.".length)))).size).toBe(27);
    });

    it("takes the type and the filter that made the report as the same", async () => {
        const { type, filter } = created.request.body;
        expect(filter.dateRangeStart).not.toBe(opened.filter.dateRangeStart);
        expect(await conflicts({ type, filter })).toEqual([]);
        expect(await conflicts({})).toEqual([]);
    });

    it.each([["live-shared-reports", 5], ["live-inactive-field-link", 2], ["live-settings-overtime", 1], ["report-surface-attendance-expenses-shared", 10]] as const)(
        "takes the filter that made each report of %s as the same", async (name, count) => {
            const made = recorded(name).filter((row) => row.method === "POST" && row.path.endsWith("/shared-reports") && row.status === 200);
            expect(made).toHaveLength(count);
            for (const { case: title, request: { body }, response: { type, filter } } of made) {
                expect(await sharedReportConflicts(client({ type, filter }).api, { id: "r1", type }, body), title).toEqual([]);
            }
        });

    it.each([
        ["another way to write the same instant", { dateRangeStart: "2024-04-01T02:00:00.000+02:00" }, []],
        ["a time without a zone, which Clockify keeps as UTC", { dateRangeStart: "2024-04-01T00:00:00" }, []],
        ["another instant", { dateRangeStart: "2024-04-01T00:00:00+02:00" }, ["filter.dateRangeStart"]],
        ["JSON, which Clockify keeps as JSON_V1", { exportType: "JSON" }, []],
        ["null for a part that is not set", { clients: null, billable: null }, []],
        ["two other parts", { clients: { ids: ["c1"] }, summaryFilter: { groups: ["USER"], sortColumn: "GROUP" } }, ["filter.clients", "filter.summaryFilter.groups"]],
    ])("compares %s", async (_name, filter, expected) => {
        expect(await conflicts({ filter })).toEqual(expected);
    });

    it("compares lists of IDs without their order", async () => {
        const { api } = client({ filter: { users: { ids: ["b", "a"] } } });
        expect(await sharedReportConflicts(api, report, { filter: { users: { ids: ["a", "b"] } } })).toEqual([]);
        expect(await sharedReportConflicts(api, report, { filter: { users: { ids: ["a"] } } })).toEqual(["filter.users.ids"]);
    });

    it("opens the report only to compare a filter", async () => {
        const { api, views } = client();
        await sharedReportConflicts(api, report, { type: "SUMMARY" });
        await sharedReportConflicts(api, report, { type: "DETAILED", filter: opened.filter });
        expect(views).toEqual([]);
        await sharedReportConflicts(api, report, { type: "SUMMARY", filter: opened.filter });
        expect(views).toEqual([{ sharedReportId: "r1", exportType: "JSON" }]);
    });

    it("names the whole filter when the caller may not open the report or the report shows none", async () => {
        // live-shared-reports.json row 28: the owner cannot open a report that an administrator shares with one member.
        const refused = new ClockifyApiError({ message: "You don't have a permission for that action", statusCode: 403 });
        expect(await sharedReportConflicts(client(refused).api, report, { filter: opened.filter })).toEqual(["filter"]);
        expect(await sharedReportConflicts(client({}).api, report, { filter: opened.filter })).toEqual(["filter"]);
    });

    it("throws every other failure, and refuses a record without an ID", async () => {
        const failed = new ClockifyApiError({ message: "down", statusCode: 503 });
        await expect(sharedReportConflicts(client(failed).api, report, { filter: opened.filter })).rejects.toBe(failed);
        await expect(sharedReportConflicts(client().api, { type: "SUMMARY" }, { filter: opened.filter })).rejects.toThrow(UnsafeUpdateError);
    });
});
