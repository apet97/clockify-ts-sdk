import { ClockifyApiError, getBinaryResponse } from "@apet97/clockify115-sdk";
import { describe, expect, it, vi } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const connect = connectEach();

const REPORT_ID = "000000000000000000000301";
const OTHER_REPORT_ID = "000000000000000000000999";
const SHARED_FILTER = {
    dateRangeStart: "2026-07-01T00:00:00Z",
    dateRangeEnd: "2026-09-30T23:59:59Z",
    exportType: "JSON" as const,
};

const FULL_SHARED_FILTER = {
    ...SHARED_FILTER,
    attendanceFilter: {
        page: 2,
        pageSize: 50,
        users: { contains: "CONTAINS", ids: ["u-1"], status: "ACTIVE" },
    },
    detailedFilter: {
        auditFilter: { withoutProject: true },
        options: { totals: "CALCULATE" },
        page: 3,
        pageSize: 25,
        sortColumn: "DATE",
        sortOrder: "DESCENDING",
    },
    summaryFilter: { groups: ["PROJECT"], sortColumn: "GROUP" },
    weeklyFilter: { group: "PROJECT", subgroup: "TIME" },
};

type SharedReportsResource = Partial<{
    list: (req: unknown) => Promise<unknown>;
    view: (req: unknown) => Promise<unknown>;
    create: (req: unknown) => Promise<unknown>;
    update: (req: unknown) => Promise<unknown>;
    delete: (req: unknown) => Promise<unknown>;
}>;

function sharedReportsContext(
    captured: Record<string, unknown>,
    overrides: SharedReportsResource = {},
): Context {
    const sharedReports: SharedReportsResource = {
        list: async (req: unknown) => {
            captured.list = req;
            return [{ id: REPORT_ID, name: "Weekly hours", type: "WEEKLY" }];
        },
        view: async (req: unknown) => {
            captured.view = req;
            return getBinaryResponse(
                new Response(JSON.stringify({ id: REPORT_ID, rows: [], totals: {} }), {
                    headers: { "content-type": "application/json" },
                }),
            );
        },
        create: async (req: unknown) => {
            captured.create = req;
            return { id: REPORT_ID };
        },
        update: async (req: unknown) => {
            captured.update = req;
            return { id: REPORT_ID, name: "Renamed", type: "SUMMARY" };
        },
        delete: async (req: unknown) => {
            captured.delete = req;
            return undefined;
        },
        ...overrides,
    };
    return {
        workspaceId: "ws-1",
        client: { sharedReports } as never,
    };
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("clockify_shared_reports_list", () => {
    it("pins the workspace, stays read-only, and echoes the workspace in meta", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await client.callTool({ name: "clockify_shared_reports_list", arguments: {} });

        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({ workspaceId: "ws-1", page: 1, pageSize: 50 });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { workspaceId: string }).workspaceId).toBe("ws-1");
        expect(json.changed).toBeUndefined();

        const tool = (await client.listTools()).tools.find(
            (t) => t.name === "clockify_shared_reports_list",
        );
        expect(tool?.annotations?.readOnlyHint).toBe(true);
    });

    it("surfaces an upstream 401 as a structured auth_or_permission error", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            sharedReportsContext(captured, {
                list: async () => {
                    throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
                },
            }),
        );
        const res = await client.callTool({ name: "clockify_shared_reports_list", arguments: {} });

        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect(json.ok).toBe(false);
        expect(json.error as { code: string; message: string }).toEqual({
            code: "auth_or_permission",
            message: "Unauthorized",
            status: 401,
        });
    });
});

describe("clockify_shared_reports_view", () => {
    it("decodes a real BinaryResponse while fetching by id without workspace scope", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await client.callTool({
            name: "clockify_shared_reports_view",
            arguments: { shared_report_id: REPORT_ID },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.view).toEqual({ sharedReportId: REPORT_ID, exportType: "JSON_V1" });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.data).toEqual({ id: REPORT_ID, rows: [], totals: {} });
        expect((json.meta as { sharedReportId: string }).sharedReportId).toBe(REPORT_ID);
    });

    it("forwards an optional timeViewMode and rejects values outside the enum", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const ok = await client.callTool({
            name: "clockify_shared_reports_view",
            arguments: { shared_report_id: REPORT_ID, timeViewMode: "AGGREGATED_TIME_VIEW" },
        });
        expect(ok.isError).toBeFalsy();
        expect(captured.view).toEqual({
            sharedReportId: REPORT_ID,
            exportType: "JSON_V1",
            timeViewMode: "AGGREGATED_TIME_VIEW",
        });

        const rejected: Record<string, unknown> = {};
        const rejectedClient = await connect(sharedReportsContext(rejected));
        const bad = await rejectedClient.callTool({
            name: "clockify_shared_reports_view",
            arguments: { shared_report_id: REPORT_ID, timeViewMode: "ORIGINAL" },
        });
        expect(bad.isError).toBe(true);
        expect(rejected.view).toBeUndefined();
    });

    it("advertises only the export types that are text, and forwards a supplied JSON type", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const tool = (await client.listTools()).tools.find(
            (candidate) => candidate.name === "clockify_shared_reports_view",
        );
        const exportType = tool?.inputSchema.properties?.export_type as
            { enum?: string[] } | undefined;
        expect(exportType?.enum).toEqual(["JSON_V1", "JSON", "CSV"]);

        const res = await client.callTool({
            name: "clockify_shared_reports_view",
            arguments: { shared_report_id: REPORT_ID, export_type: "JSON" },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.view).toEqual({ sharedReportId: REPORT_ID, exportType: "JSON" });
    });

    it.each(["XLSX", "PDF", "DOCX"])(
        "rejects unsupported export type %s before any SDK call",
        async (exportType) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(sharedReportsContext(captured));
            const res = await client.callTool({
                name: "clockify_shared_reports_view",
                arguments: { shared_report_id: REPORT_ID, export_type: exportType },
            });

            expect(res.isError).toBe(true);
            expect(captured.view).toBeUndefined();
        },
    );

    it("gives a report as CSV text", async () => {
        const csv = "Project,Duration (h)\nWebsite,01:30:00\n", view = vi.fn(async () => getBinaryResponse(new Response(csv)));
        const client = await connect({ workspaceId: "ws-1", client: { sharedReports: { view } } } as never);
        const res = await client.callTool({ name: "clockify_shared_reports_view", arguments: { shared_report_id: REPORT_ID, export_type: "CSV" } });
        expect(envelope(res).data).toBe(csv);
        expect(view).toHaveBeenCalledWith({ sharedReportId: REPORT_ID, exportType: "CSV" });
    });

    it("stops a CSV over 1 MiB and says how to get it", async () => {
        const view = async () => getBinaryResponse(new Response("Website,01:30:00\n".repeat(100_000)));
        const client = await connect({ workspaceId: "ws-1", client: { sharedReports: { view } } } as never);
        const res = await client.callTool({ name: "clockify_shared_reports_view", arguments: { shared_report_id: REPORT_ID, export_type: "CSV" } });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(res)).toMatch(/1048576 bytes.*clk115 shared-reports view/);
    });

    it("rejects an empty shared_report_id at the schema boundary", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await client.callTool({
            name: "clockify_shared_reports_view",
            arguments: { shared_report_id: "" },
        });

        expect(res.isError).toBe(true);
        expect(captured.view).toBeUndefined();
    });

    it("surfaces a missing shared report (404) as a structured not_found error", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            sharedReportsContext(captured, {
                view: async () => {
                    throw Object.assign(new Error("Not Found"), { statusCode: 404 });
                },
            }),
        );
        const res = await client.callTool({
            name: "clockify_shared_reports_view",
            arguments: { shared_report_id: REPORT_ID },
        });

        expect(res.isError).toBe(true);
        expect(envelope(res).error as { code: string; message: string }).toEqual({
            code: "not_found",
            message: "Not Found",
            status: 404,
        });
    });
});

describe("clockify_shared_reports_create", () => {
    it("wraps name/type/filter in a body envelope, pins the workspace, and emits a created receipt", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: {
                name: "Q3 summary",
                type: "SUMMARY",
                filter: SHARED_FILTER,
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.create).toEqual({
            workspaceId: "ws-1",
            body: {
                name: "Q3 summary",
                type: "SUMMARY",
                filter: SHARED_FILTER,
            },
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.entity).toBe("shared_report");
        const changed = json.changed as {
            created: Array<{ type: string; id: string; name: string }>;
        };
        expect(changed.created).toEqual([
            { type: "shared_report", id: REPORT_ID, name: "Q3 summary" },
        ]);

        const tool = (await client.listTools()).tools.find(
            (t) => t.name === "clockify_shared_reports_create",
        );
        expect(tool?.annotations?.readOnlyHint).toBe(false);
    });

    it("forwards public=false into the body (the !== undefined guard, not truthiness)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: { name: "Private", type: "DETAILED", filter: SHARED_FILTER, public: false },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.create).toEqual({
            workspaceId: "ws-1",
            body: { name: "Private", type: "DETAILED", filter: SHARED_FILTER, isPublic: false },
        });
    });

    it("omits changed when the created entity has no id", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            sharedReportsContext(captured, {
                create: async (req: unknown) => {
                    captured.create = req;
                    return { name: "anon" };
                },
            }),
        );
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: { name: "anon", type: "WEEKLY", filter: SHARED_FILTER },
        });

        expect(res.isError).toBeFalsy();
        expect(envelope(res).entity).toBe("shared_report");
        expect(envelope(res).changed).toBeUndefined();
    });

    it("rejects an empty name at the schema boundary before any write", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: { name: "", type: "SUMMARY", filter: SHARED_FILTER },
        });

        expect(res.isError).toBe(true);
        expect(captured.create).toBeUndefined();
    });

    it("rejects an unsupported report type at the schema boundary before any write", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: { name: "Bad type", type: "NOT_A_TYPE", filter: SHARED_FILTER },
        });

        expect(res.isError).toBe(true);
        expect(captured.create).toBeUndefined();
    });

    it("maps an upstream 400 to a structured invalid_request error with no changed receipt", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            sharedReportsContext(captured, {
                create: async () => {
                    throw Object.assign(new Error("Bad Request"), { statusCode: 400 });
                },
            }),
        );
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: { name: "X", type: "SUMMARY", filter: SHARED_FILTER },
        });

        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect((json.error as { code: string }).code).toBe("invalid_request");
        expect(json.changed).toBeUndefined();
    });

    it("rejects a filter missing required dates/export type before any write", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: { name: "Incomplete", type: "SUMMARY", filter: {} },
        });

        expect(res.isError).toBe(true);
        expect(captured.create).toBeUndefined();
    });

    it("forwards every optional sub-filter into the body envelope", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_create",
            arguments: { name: "Full", type: "DETAILED", filter: FULL_SHARED_FILTER },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.create).toEqual({
            workspaceId: "ws-1",
            body: { name: "Full", type: "DETAILED", filter: FULL_SHARED_FILTER },
        });
    });
});

// The report as the list reads it back: public, fixed dates, shared with a user and a group.
const CURRENT_REPORT = {
    id: REPORT_ID, name: "Weekly hours", type: "WEEKLY", isPublic: true, fixedDate: true,
    visibleToUsers: [{ id: "u-1", name: "User" }], visibleToUserGroups: [{ id: "g-1", name: "Group" }],
};
const CARRIED = { isPublic: true, fixedDate: true, visibleToUsers: ["u-1"], visibleToUserGroups: ["g-1"] };

// The filter as the opened report shows it: Clockify leaves out the milliseconds and keeps JSON as JSON_V1.
const STORED_FILTER = { ...SHARED_FILTER, exportType: "JSON_V1", users: null, summaryFilter: null, weeklyFilter: { group: "PROJECT", subgroup: "TIME" } };

function updateContext(captured: Record<string, unknown>, overrides: SharedReportsResource = {}): Context {
    return sharedReportsContext(captured, {
        list: async () => ({ reports: [CURRENT_REPORT] }),
        view: async (req: unknown) => {
            captured.view = req;
            return getBinaryResponse(Response.json({ totals: [], filters: { type: "WEEKLY", filter: STORED_FILTER } }));
        },
        ...overrides,
    });
}

describe("clockify_shared_reports_update", () => {
    const update = async (args: Record<string, unknown>, overrides: SharedReportsResource = {}) => {
        const captured: Record<string, unknown> = {};
        const client = await connect(updateContext(captured, overrides));
        const res = await callGuarded(client, { name: "clockify_shared_reports_update", arguments: { shared_report_id: REPORT_ID, ...args } });
        return { captured, res, text: JSON.stringify(envelope(res)) };
    };

    it.each([
        ["a name", { name: "Renamed" }, { name: "Renamed" }],
        ["public: false", { public: false }, { isPublic: false }],
        ["fixed_date: false", { fixed_date: false }, { fixedDate: false }],
        ["other users", { visible_to_users: ["u-2", "u-3"] }, { visibleToUsers: ["u-2", "u-3"] }],
        ["no users", { visible_to_users: [] }, { visibleToUsers: [] }],
        ["other groups", { visible_to_user_groups: ["g-2"] }, { visibleToUserGroups: ["g-2"] }],
        ["the same name", { name: "Weekly hours" }, {}],
    ])("changes %s without a type or a filter, and sends the rest as stored", async (_label, args, changed) => {
        const { captured, res } = await update(args);
        expect(res.isError).toBeFalsy();
        expect(captured.update).toEqual({
            workspaceId: "ws-1",
            sharedReportId: REPORT_ID,
            body: { name: "Weekly hours", ...CARRIED, ...changed },
        });
        expect(captured.view).toBeUndefined();
    });

    it("takes the stored type and filter, and does not send them", async () => {
        const filter = { ...SHARED_FILTER, dateRangeStart: "2026-07-01T00:00:00.000Z", weeklyFilter: { group: "PROJECT", subgroup: "TIME" } };
        const { captured, res } = await update({ name: "Renamed", type: "WEEKLY", filter });
        expect(res.isError).toBeFalsy();
        expect(captured.view).toEqual({ sharedReportId: REPORT_ID, exportType: "JSON" });
        expect(captured.update).toMatchObject({ body: { name: "Renamed", ...CARRIED } });
        const { body } = captured.update as { body: object };
        expect(Object.keys(body).sort()).toEqual(["fixedDate", "isPublic", "name", "visibleToUserGroups", "visibleToUsers"]);
    });

    it.each([
        ["type", { type: "DETAILED", filter: SHARED_FILTER }],
        ["filter.dateRangeStart", { filter: { ...SHARED_FILTER, dateRangeStart: "2026-07-02T00:00:00Z" } }],
        ["filter.dateRangeEnd", { filter: { ...SHARED_FILTER, dateRangeEnd: "2026-10-01T00:00:00Z" } }],
        ["filter.exportType", { filter: { ...SHARED_FILTER, exportType: "CSV" } }],
        ["filter.weeklyFilter.group", { type: "WEEKLY", filter: { ...SHARED_FILTER, weeklyFilter: { group: "USER", subgroup: "TIME" } } }],
        ["filter.summaryFilter", { filter: { ...SHARED_FILTER, summaryFilter: { groups: ["PROJECT"] } } }],
    ])("refuses another %s, which Clockify would ignore, before any write", async (part, args) => {
        const { captured, res, text } = await update({ name: "Renamed", ...args });
        expect(res.isError).toBe(true);
        expect(text).toContain(`not shown to you: ${part}. Nothing was sent.`);
        expect(text).toContain("clockify_shared_reports_create");
        expect(captured.update).toBeUndefined();
    });

    it("refuses a filter that it cannot compare", async () => {
        const { captured, res, text } = await update({ name: "Renamed", filter: SHARED_FILTER }, {
            view: async () => {
                throw new ClockifyApiError({ message: "You don't have a permission for that action", statusCode: 403 });
            },
        });
        expect(res.isError).toBe(true);
        expect(text).toContain("not shown to you: filter. Nothing was sent.");
        expect(captured.update).toBeUndefined();
    });

    it("refuses an update that changes nothing", async () => {
        for (const args of [{}, { type: "WEEKLY", filter: SHARED_FILTER }]) {
            const { captured, res, text } = await update(args);
            expect(res.isError).toBe(true);
            expect(text).toContain("no-op");
            expect(captured.update).toBeUndefined();
        }
    });

    it("refuses before any write when the shared report is not found", async () => {
        const { captured, res, text } = await update({ name: "Renamed" }, { list: async () => ({ reports: [] }) });
        expect(res.isError).toBe(true);
        expect(text).toContain("was not found");
        expect(captured.update).toBeUndefined();
    });

    it("pins the workspace + shared-report id, and emits an updated receipt", async () => {
        const { res } = await update({ name: "Renamed" });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.entity).toBe("shared_report");
        expect(json.meta as { workspaceId: string; sharedReportId: string }).toEqual({
            workspaceId: "ws-1",
            sharedReportId: REPORT_ID,
        });
        const changed = json.changed as {
            updated: Array<{ type: string; id: string; name: string }>;
        };
        expect(changed.updated).toEqual([
            { type: "shared_report", id: REPORT_ID, name: "Renamed" },
        ]);
    });

    it("rejects a missing shared_report_id at the schema boundary before any write", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(updateContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_update",
            arguments: { name: "x" },
        });

        expect(res.isError).toBe(true);
        expect(captured.update).toBeUndefined();
    });

    it.each([
        ["shared filter", { ...SHARED_FILTER, unsupported: true }],
        ["detailed filter", { ...SHARED_FILTER, detailedFilter: { page: 1, unsupported: true } }],
        [
            "attendance filter",
            { ...SHARED_FILTER, attendanceFilter: { page: 1, unsupported: true } },
        ],
        [
            "attendance users filter",
            {
                ...SHARED_FILTER,
                attendanceFilter: { users: { ids: ["user-1"], unsupported: true } },
            },
        ],
        [
            "summary filter",
            { ...SHARED_FILTER, summaryFilter: { groups: ["USER"], unsupported: true } },
        ],
        [
            "weekly filter",
            {
                ...SHARED_FILTER,
                weeklyFilter: { group: "USER", subgroup: "TIME", unsupported: true },
            },
        ],
    ] as const)(
        "rejects unknown keys on the closed %s before any write",
        async (_label, filter) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(updateContext(captured));
            const res = await callGuarded(client, {
                name: "clockify_shared_reports_update",
                arguments: {
                    shared_report_id: REPORT_ID,
                    name: "Closed",
                    type: "WEEKLY",
                    filter,
                },
            });

            expect(res.isError).toBe(true);
            expect(captured.update).toBeUndefined();

            const creator = await connect(sharedReportsContext(captured));
            const made = await callGuarded(creator, { name: "clockify_shared_reports_create", arguments: { name: "Closed", type: "WEEKLY", filter } });
            expect(made.isError).toBe(true);
            expect(captured.create).toBeUndefined();
        },
    );

    it("maps an upstream 404 on a stale id to a structured not_found error", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            updateContext(captured, {
                update: async () => {
                    throw Object.assign(new Error("Not Found"), { statusCode: 404 });
                },
            }),
        );
        const res = await callGuarded(client, {
            name: "clockify_shared_reports_update",
            arguments: {
                shared_report_id: REPORT_ID,
                name: "x",
            },
        });

        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect((json.error as { code: string }).code).toBe("not_found");
        expect(json.changed).toBeUndefined();
    });
});

describe("clockify_shared_reports_delete", () => {
    it("previews on dry_run without deleting and carries an actionable next step", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID, dry_run: true },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.delete).toBeUndefined();
        const json = envelope(res);
        expect(json.ok).toBe(true);
        const data = json.data as {
            preview: {
                action: string;
                entity: string;
                id: string;
                request: { workspaceId: string; sharedReportId: string };
            };
            confirm_token: string;
            risk_class: string;
        };
        expect(data.preview).toEqual({
            action: "delete",
            entity: "shared_report",
            id: REPORT_ID,
            request: { workspaceId: "ws-1", sharedReportId: REPORT_ID },
        });
        expect(data.risk_class).toBe("destructive");
        expect(typeof data.confirm_token).toBe("string");
        const next = json.next as Array<{ tool: string; args: { confirm_token: string } }>;
        expect(next[0]?.tool).toBe("clockify_shared_reports_delete");
        expect(next[0]?.args.confirm_token).toBe(data.confirm_token);
    });

    it("deletes once a valid confirm_token is replayed and emits a deleted receipt", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));

        const preview = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID, dry_run: true },
        });
        const token = (envelope(preview).data as { confirm_token: string }).confirm_token;

        const res = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID, confirm_token: token },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.delete).toEqual({ workspaceId: "ws-1", sharedReportId: REPORT_ID });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.entity).toBe("shared_report");
        expect(json.data as { deleted: boolean; sharedReportId: string }).toEqual({
            deleted: true,
            sharedReportId: REPORT_ID,
        });
        expect((json.meta as { sharedReportId: string }).sharedReportId).toBe(REPORT_ID);
        const changed = json.changed as { deleted: Array<{ type: string; id: string }> };
        expect(changed.deleted).toEqual([{ type: "shared_report", id: REPORT_ID }]);
    });

    it("refuses to delete with no dry_run and no token, instructing a dry_run first", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID },
        });

        expect(res.isError).toBe(true);
        expect(captured.delete).toBeUndefined();
        const json = envelope(res);
        expect(json.ok).toBe(false);
        expect(JSON.stringify(json)).toMatch(/dry_run/i);
    });

    it("rejects a bogus confirm_token and never reaches the delete call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));
        const res = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID, confirm_token: "not-a-real-token" },
        });

        expect(res.isError).toBe(true);
        expect(captured.delete).toBeUndefined();
        expect((envelope(res).error as { code: string }).code).toBe("invalid_request");
    });

    it("rejects a confirm_token issued for a different shared-report id (payload mismatch)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(sharedReportsContext(captured));

        const preview = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID, dry_run: true },
        });
        const token = (envelope(preview).data as { confirm_token: string }).confirm_token;

        const res = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: OTHER_REPORT_ID, confirm_token: token },
        });

        expect(res.isError).toBe(true);
        expect(captured.delete).toBeUndefined();
        expect((envelope(res).error as { code: string }).code).toBe("invalid_request");
    });

    it("surfaces an upstream 403 on the confirmed delete as a structured error", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            sharedReportsContext(captured, {
                delete: async () => {
                    throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
                },
            }),
        );

        const preview = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID, dry_run: true },
        });
        const token = (envelope(preview).data as { confirm_token: string }).confirm_token;

        const res = await client.callTool({
            name: "clockify_shared_reports_delete",
            arguments: { shared_report_id: REPORT_ID, confirm_token: token },
        });

        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect(json.ok).toBe(false);
        expect(json.error as { code: string; message: string }).toEqual({
            code: "auth_or_permission",
            message: "Forbidden",
            status: 403,
        });
    });
});
