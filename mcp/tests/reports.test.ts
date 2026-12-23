import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { REPORTS_APP_MODEL_META_KEY } from "../src/apps/report-app/constants.js";
import type { Context } from "../src/client.js";
import { successResult } from "../src/result.js";

import { connectEach } from "./harness.js";

const connect = connectEach();

function reportsContext(
    captured: Record<string, unknown>,
    responses: Record<string, unknown> = {},
): Context {
    const capture = (method: string) => async (req: unknown) => {
        if (!(method in captured)) captured[method] = req;
        return method in responses ? responses[method] : { method, ...record(req) };
    };
    return {
        workspaceId: "ws-1",
        client: {
            reports: {
                summary: capture("summary"),
                detailed: capture("detailed"),
                weekly: capture("weekly"),
                attendance: capture("attendance"),
            },
            expenseReport: {
                generateDetailedReportV1: capture("expense"),
            },
        } as Context["client"],
    };
}

function record(value: unknown): Record<string, unknown> {
    return isRecord(value) ? value : {};
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("reports tools", () => {
    const moneyReports = [
        ["summary", { summaryFilter: { groups: ["PROJECT"] } }],
        ["detailed", { detailedFilter: {} }],
        ["weekly", { weeklyFilter: { group: "USER", subgroup: "TIME" } }],
        ["expense", {}],
    ] as const;

    it.each(moneyReports)("%s receipt identifies minor units and preserves the wire body", async (kind, filter) => {
        const total = { totalAmount: 30701, totalAmountByCurrency: [{ currency: "CAD", amount: 30701 }] };
        const data = { totals: kind === "expense" ? total : [total], extraField: [0, -21] };
        const client = await connect(reportsContext({}, { [kind]: data }));
        const result = await client.callTool({ name: `clockify_reports_${kind}`, arguments: {
            dateRangeStart: "2026-06-01", dateRangeEnd: "2026-06-07", ...filter,
        } });
        for (const receipt of [envelope(result), record(result.structuredContent)]) {
            expect(JSON.stringify(receipt.data)).toBe(JSON.stringify(data));
            expect(receipt.meta).toMatchObject({ amountUnit: "minor", currency: "CAD", totalAmountMajor: 307.01 });
            expect(receipt.warnings).toBeUndefined();
        }
    });

    it("advertises the unit on all four money report definitions", async () => {
        const client = await connect(reportsContext({}));
        const { tools } = await client.listTools();
        for (const [kind] of moneyReports) {
            expect(tools.find(tool => tool.name === `clockify_reports_${kind}`)?.description)
                .toContain("Amounts are minor units (cents).");
        }
    });

    it.each([
        [{ totalAmountByCurrency: [{ currency: "CAD", amount: -123 }] }, { currency: "CAD" }],
        [{ amounts: [{ type: "EARNED", value: -123 }] }, {}],
    ])("converts a sole subtotal when the redundant totalAmount field is absent", async (total, currencyMeta) => {
        const data = { totals: [total] };
        const client = await connect(reportsContext({}, { detailed: data }));
        const receipt = envelope(await client.callTool({ name: "clockify_reports_detailed", arguments: {
            dateRangeStart: "2026-06-01", dateRangeEnd: "2026-06-07", detailedFilter: {},
        } }));
        expect(receipt.meta).toEqual({ amountUnit: "minor", ...currencyMeta, totalAmountMajor: -1.23 });
    });

    it("omits ambiguous currency and major total for mixed totals", async () => {
        const data = { totals: [{ totalAmount: 300, totalAmountByCurrency: [
            { currency: "CAD", amount: 100 }, { currency: "USD", amount: 200 },
        ] }] };
        const client = await connect(reportsContext({}, { summary: data }));
        const receipt = envelope(await client.callTool({ name: "clockify_reports_summary", arguments: {
            dateRangeStart: "2026-06-01", dateRangeEnd: "2026-06-07", summaryFilter: { groups: ["PROJECT"] },
        } }));
        expect(receipt.meta).toEqual({ amountUnit: "minor" });
    });

    it("keeps the currency and the major total when only the workspace has a second currency", async () => {
        // settings-one.json row 154, recorded after EUR was added to a workspace whose time is all in USD.
        const data = { totals: [{ totalAmount: 1663425, numOfCurrencies: 2, totalAmountByCurrency: [{ currency: "USD", amount: 1663425 }] }] };
        const client = await connect(reportsContext({}, { summary: data }));
        const receipt = envelope(await client.callTool({ name: "clockify_reports_summary", arguments: {
            dateRangeStart: "2026-12-01", dateRangeEnd: "2026-12-31", summaryFilter: { groups: ["PROJECT"] },
        } }));
        expect(receipt.meta).toEqual({ amountUnit: "minor", currency: "USD", totalAmountMajor: 16634.25 });
    });

    it("registers the five report tools as read-only", async () => {
        const client = await connect(reportsContext({}));
        const tools = (await client.listTools()).tools.filter((tool) =>
            tool.name.startsWith("clockify_reports_"),
        );
        expect(tools.map((tool) => tool.name).sort()).toEqual([
            "clockify_reports_attendance",
            "clockify_reports_detailed",
            "clockify_reports_expense",
            "clockify_reports_summary",
            "clockify_reports_weekly",
        ]);
        expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
        for (const tool of tools) {
            const properties = tool.inputSchema.properties as Record<
                string,
                {
                    enum?: string[];
                    properties?: Record<string, { maximum?: number }>;
                }
            >;
            expect(properties.exportType?.enum).toEqual(["JSON", "JSON_V1"]);
        }

        // b62b9509d caps attendance at 201: live Clockify answers more with 400 "Maximum page size is 201".
        for (const [toolName, filterName, maximum] of [
            ["clockify_reports_detailed", "detailedFilter", 1_000],
            ["clockify_reports_attendance", "attendanceFilter", 201],
        ] as const) {
            const tool = tools.find((candidate) => candidate.name === toolName);
            const properties = tool?.inputSchema.properties as
                Record<string, { properties?: Record<string, { maximum?: number }> }> | undefined;
            expect(properties?.[filterName]?.properties?.pageSize?.maximum).toBe(maximum);
        }
    });

    it("clockify_reports_summary passes workspace, core, and filter through with no change set", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_summary",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                summaryFilter: { groups: ["PROJECT"] },
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.summary).toEqual({
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            summaryFilter: { groups: ["PROJECT"] },
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.changed).toBeUndefined();
        expect(json.entity).toBe("report");
        const expectedData = {
            method: "summary",
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            summaryFilter: { groups: ["PROJECT"] },
        };
        expect(json.data).toEqual(expectedData);
        expect(res.structuredContent).toMatchObject({ data: expectedData });
        expect(res._meta?.[REPORTS_APP_MODEL_META_KEY]).toMatchObject({
            version: 1,
            sourceTool: "clockify_reports_summary",
            kind: "summary",
        });
    });

    it("clockify_reports_summary accepts the live TAG grouping", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_summary",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                summaryFilter: { groups: ["TAG"] },
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.summary).toMatchObject({ summaryFilter: { groups: ["TAG"] } });
    });

    it("rejects non-JSON exports before they reach the JSON receipt path", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        for (const exportType of ["CSV", "PDF", "XLSX", "ZIP"]) {
            const res = await client.callTool({
                name: "clockify_reports_detailed",
                arguments: {
                    dateRangeStart: "2026-06-01T00:00:00Z",
                    dateRangeEnd: "2026-06-30T23:59:59Z",
                    exportType,
                    detailedFilter: { page: 1, pageSize: 50 },
                },
            });

            expect(res.isError).toBe(true);
            expect(captured.detailed).toBeUndefined();
        }
    });

    it.each([
        // Clockify refuses detailed pageSize 1001 and attendance pageSize 202 (spec/evidence/recordings/reports.json).
        ["clockify_reports_detailed", "detailedFilter", "detailed", 1_001],
        ["clockify_reports_attendance", "attendanceFilter", "attendance", 202],
    ] as const)(
        "%s rejects an oversized page before the SDK call",
        async (name, filter, captureKey, pageSize) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(reportsContext(captured));
            const res = await client.callTool({
                name,
                arguments: {
                    dateRangeStart: "2026-06-01T00:00:00Z",
                    dateRangeEnd: "2026-06-30T23:59:59Z",
                    [filter]: { page: 1, pageSize },
                },
            });

            expect(res.isError).toBe(true);
            expect(captured[captureKey]).toBeUndefined();
        },
    );

    it.each([
        ["clockify_reports_summary", "summary", { summaryFilter: { groups: ["PROJECT"] } }],
        ["clockify_reports_detailed", "detailed", { detailedFilter: { page: 1, pageSize: 50 } }],
        ["clockify_reports_weekly", "weekly", { weeklyFilter: { group: "USER", subgroup: "TIME" } }],
        ["clockify_reports_attendance", "attendance", { attendanceFilter: { page: 1, pageSize: 50 } }],
    ] as const)("%s forwards timeViewMode and rejects values outside the enum", async (name, key, filter) => {
        const range =
            key === "weekly"
                ? { dateRangeStart: "2026-06-01", dateRangeEnd: "2026-06-07" }
                : { dateRangeStart: "2026-06-01T00:00:00Z", dateRangeEnd: "2026-06-30T23:59:59Z" };
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const ok = await client.callTool({
            name,
            arguments: { ...range, ...filter, timeViewMode: "AGGREGATED_TIME_VIEW" },
        });
        expect(ok.isError).toBeFalsy();
        expect(captured[key]).toMatchObject({ timeViewMode: "AGGREGATED_TIME_VIEW" });

        const rejectedCapture: Record<string, unknown> = {};
        const rejectedClient = await connect(reportsContext(rejectedCapture));
        const bad = await rejectedClient.callTool({
            name,
            arguments: { ...range, ...filter, timeViewMode: "ORIGINAL" },
        });
        expect(bad.isError).toBe(true);
        expect(rejectedCapture[key]).toBeUndefined();
    });

    it("clockify_reports_expense does not advertise timeViewMode (not declared upstream)", async () => {
        const client = await connect(reportsContext({}));
        const { tools } = await client.listTools();
        const props = (tool: string) =>
            (tools.find((t) => t.name === tool)?.inputSchema as { properties?: Record<string, unknown> })
                .properties ?? {};
        expect(props("clockify_reports_expense")).not.toHaveProperty("timeViewMode");
        expect(props("clockify_reports_summary")).toHaveProperty("timeViewMode");
    });

    it("clockify_reports_detailed merges extra fields into the SDK request", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_detailed",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                detailedFilter: { page: 1, pageSize: 50 },
                extra: { rounding: true, users: { ids: ["u-1"] } },
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.detailed).toEqual({
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            detailedFilter: { page: 1, pageSize: 50 },
            rounding: true,
            users: { ids: ["u-1"] },
        });
        expect(envelope(res).ok).toBe(true);
    });

    it("clockify_reports_weekly and clockify_reports_attendance reach their SDK methods", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        await client.callTool({
            name: "clockify_reports_weekly",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00.000Z",
                dateRangeEnd: "2026-06-07T23:59:59.999Z",
                weeklyFilter: { group: "USER", subgroup: "TIME" },
            },
        });
        await client.callTool({
            name: "clockify_reports_attendance",
            arguments: {
                dateRangeStart: "s",
                dateRangeEnd: "e",
                attendanceFilter: { page: 1 },
                extra: { users: { ids: ["u-1"] } },
            },
        });
        expect(captured.weekly).toMatchObject({
            workspaceId: "ws-1",
            weeklyFilter: { group: "USER", subgroup: "TIME" },
        });
        expect(captured.attendance).toMatchObject({
            workspaceId: "ws-1",
            attendanceFilter: { page: 1 },
            users: { ids: ["u-1"] },
        });
    });

    const weeklyArguments = (dateRangeStart: string, dateRangeEnd: string) => ({
        dateRangeStart,
        dateRangeEnd,
        weeklyFilter: { group: "USER", subgroup: "TIME" },
    });

    it.each([
        ["the live exclusive seven-day boundary", "2026-07-27T00:00:00.000Z", "2026-08-03T00:00:00.000Z", "2026-07-27T00:00:00.000Z", "2026-08-03T00:00:00.000Z"],
        ["date-only exclusive bounds", "2026-07-27", "2026-08-03", "2026-07-27T00:00:00.000Z", "2026-08-03T00:00:00.000Z"],
        ["a date-only final bound, sent as an inclusive end", "2026-07-27", "2026-08-02", "2026-07-27T00:00:00.000Z", "2026-08-02T23:59:59.999Z"],
        ["lowercase-T and zone-less timestamps", " 2026-07-27t00:00:00 ", " 2026-08-03T00:00:00Z ", "2026-07-27t00:00:00", "2026-08-03T00:00:00Z"],
        ["high-precision inclusive bounds", "2026-03-23T00:00:00", "2026-03-29T23:59:59.999001", "2026-03-23T00:00:00", "2026-03-29T23:59:59.999001"],
        ["second-precision inclusive bounds", "2026-03-23T00:00:00Z", "2026-03-29T23:59:59Z", "2026-03-23T00:00:00Z", "2026-03-29T23:59:59Z"],
    ])("accepts weekly bounds: %s", async (_case, start, end, sentStart, sentEnd) => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({ name: "clockify_reports_weekly", arguments: weeklyArguments(start, end) });
        expect(res.isError).toBeFalsy();
        expect(captured.weekly).toMatchObject({ dateRangeStart: sentStart, dateRangeEnd: sentEnd });
    });

    it("accepts the weekly example of the clockify-mcp skill's reports reference, with either end it gives", async () => {
        const reference = readFileSync(new URL("../../cli/plugin/skills/clockify-mcp/references/summaries.md", import.meta.url), "utf8");
        const row = reference.split("\n").find((line) => line.startsWith("| `clockify_reports_weekly`")) ?? "";
        const [start = "", nextMidnight = "", lastDay = "", ...more] = [...row.matchAll(/`(\d{4}-\d{2}-\d{2})`/g)].map(([, date]) => date);
        expect([start, nextMidnight, lastDay, ...more].filter(Boolean), "a start, the next midnight and the seventh day").toHaveLength(3);
        for (const [end, sentEnd] of [[nextMidnight, `${nextMidnight}T00:00:00.000Z`], [lastDay, `${lastDay}T23:59:59.999Z`]] as const) {
            const captured: Record<string, unknown> = {};
            const client = await connect(reportsContext(captured));
            const res = await client.callTool({ name: "clockify_reports_weekly", arguments: weeklyArguments(start, end) });
            expect(res.isError, end).toBeFalsy();
            expect(captured.weekly).toMatchObject({ dateRangeStart: `${start}T00:00:00.000Z`, dateRangeEnd: sentEnd });
        }
    });

    it.each([
        ["numeric offsets", "2026-03-23T00:00:00+01:00", "2026-03-30T00:00:00+02:00"],
        ["an inclusive end before the final second of the final day", "2026-03-23T00:00:00Z", "2026-03-29T23:59:58Z"],
        ["a window over eight displayed dates", "2026-08-03T23:59:59Z", "2026-08-11T00:00:00Z"],
        ["a window that does not start at midnight", "2026-08-03T01:00:00Z", "2026-08-10T00:00:00Z"],
        ["a range other than seven calendar days", "2026-06-01T00:00:00.000Z", "2026-06-30T23:59:59.999Z"],
        ["timestamps that merely touch seven UTC dates", "2026-07-01T23:00:00.000Z", "2026-07-07T00:00:00.000Z"],
        ["an offset of +24:00", "2026-03-23T00:00:00+24:00", "2026-03-30T00:00:00+24:00"],
        ["an hour of 24", "2026-03-23T24:00:00Z", "2026-03-30T00:00:00Z"],
        ["February 30", "2026-02-30T00:00:00Z", "2026-03-09T00:00:00Z"],
        ["a space instead of T", "2026-03-23 00:00:00Z", "2026-03-30 00:00:00Z"],
        ["a lowercase z", "2026-03-23T00:00:00z", "2026-03-30T00:00:00z"],
        ["a +01:00 offset", "2026-03-23T00:00:00+01:00", "2026-03-30T00:00:00+01:00"],
        ["no seconds", "2026-03-23T00:00", "2026-03-30T00:00"],
        ["ten fraction digits", "2026-03-23T00:00:00.1234567890Z", "2026-03-30T00:00:00.1234567890Z"],
    ])("rejects weekly bounds before the reports host call: %s", async (_case, start, end) => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({ name: "clockify_reports_weekly", arguments: weeklyArguments(start, end) });
        expect(res.isError).toBe(true);
        expect(captured.weekly).toBeUndefined();
    });

    it("rejects protected date/filter/workspace overrides before the SDK call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_detailed",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                detailedFilter: { page: 1, pageSize: 50 },
                extra: {
                    workspaceId: "attacker-workspace",
                    dateRangeStart: "attacker-start",
                    detailedFilter: { page: 999 },
                },
            },
        });

        expect(res.isError).toBe(true);
        expect(captured.detailed).toBeUndefined();
    });

    it("rejects invalid operation-specific extra field types locally", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_summary",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                summaryFilter: { groups: ["PROJECT"] },
                extra: { rounding: "yes" },
            },
        });

        expect(res.isError).toBe(true);
        expect(captured.summary).toBeUndefined();
    });

    it("uses explicit protected pagination for expense reports", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_expense",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                page: 2,
                pageSize: 25,
                extra: { billable: false, note: "taxi" },
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.expense).toEqual({
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            page: 2,
            pageSize: 25,
            billable: false,
            note: "taxi",
        });
    });

    const archived = { contains: "CONTAINS", ids: ["id-1"], status: "ACTIVE" } as const;
    const usersF = { contains: "CONTAINS", ids: ["u-1"], status: "ACTIVE" } as const;
    const customField = {
        id: "cf-1",
        isEmpty: false,
        numberCondition: "EQUAL",
        type: "NUMBER",
        value: 7,
    } as const;

    const fullCommonExtra = {
        amountShown: "EARNED",
        amounts: ["EARNED", "COST"],
        approvalState: "APPROVED",
        archived: false,
        billable: true,
        clients: archived,
        currency: archived,
        customFields: [customField],
        dateFormat: "DD/MM/YYYY",
        description: "sprint work",
        invoicingState: "UNINVOICED",
        projects: archived,
        rounding: true,
        sortOrder: "DESCENDING",
        tags: { ...archived, containedInTimeentry: "CONTAINS_ONLY" },
        tasks: archived,
        timeFormat: "HOUR24",
        timeZone: "Europe/Belgrade",
        userCustomFields: [customField],
        userGroups: usersF,
        userLocale: "en_GB",
        users: usersF,
        weekStart: "MONDAY",
        withoutDescription: false,
        zoomLevel: "MONTH",
    } as const;

    const fullCommonMapped = { ...fullCommonExtra };

    it("clockify_reports_summary forwards every optional common field and filter", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_summary",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                dateRangeType: "THIS_MONTH",
                exportType: "JSON",
                extra: fullCommonExtra,
                summaryFilter: {
                    groups: ["PROJECT", "TASK"],
                    sortColumn: "DURATION",
                    summaryChartType: "PROJECT",
                },
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.summary).toEqual({
            ...fullCommonMapped,
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            dateRangeType: "THIS_MONTH",
            exportType: "JSON",
            summaryFilter: {
                groups: ["PROJECT", "TASK"],
                sortColumn: "DURATION",
                summaryChartType: "PROJECT",
            },
        });
    });

    it("clockify_reports_detailed forwards every optional detailedFilter branch", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_detailed",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                dateRangeType: "ABSOLUTE",
                exportType: "JSON_V1",
                extra: fullCommonExtra,
                detailedFilter: {
                    auditFilter: {
                        duration: 3600,
                        durationShorter: true,
                        withoutProject: false,
                        withoutTask: true,
                    },
                    options: { totals: "CALCULATE" },
                    page: 3,
                    pageSize: 50,
                    sortColumn: "DATE",
                },
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.detailed).toEqual({
            ...fullCommonMapped,
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            dateRangeType: "ABSOLUTE",
            exportType: "JSON_V1",
            detailedFilter: {
                auditFilter: {
                    duration: 3600,
                    durationShorter: true,
                    withoutProject: false,
                    withoutTask: true,
                },
                options: { totals: "CALCULATE" },
                page: 3,
                pageSize: 50,
                sortColumn: "DATE",
            },
        });
    });

    it("clockify_reports_weekly forwards every optional common field", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const res = await client.callTool({
            name: "clockify_reports_weekly",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-07T23:59:59.999Z",
                dateRangeType: "THIS_WEEK",
                exportType: "JSON",
                extra: fullCommonExtra,
                weeklyFilter: { group: "PROJECT", subgroup: "TIME" },
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.weekly).toEqual({
            ...fullCommonMapped,
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-07T23:59:59.999Z",
            dateRangeType: "THIS_WEEK",
            exportType: "JSON",
            weeklyFilter: { group: "PROJECT", subgroup: "TIME" },
        });
    });

    it("clockify_reports_attendance forwards every optional attendanceFilter branch and drops userCustomFields", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const compare = [{ filtrationType: "LARGER_THAN", value: "PT1H" }];
        const { userCustomFields: _omitted, ...attendanceExtra } = fullCommonExtra;
        const res = await client.callTool({
            name: "clockify_reports_attendance",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                dateRangeType: "LAST_MONTH",
                exportType: "JSON_V1",
                extra: attendanceExtra,
                attendanceFilter: {
                    breakFilters: compare,
                    capacityFilters: compare,
                    endFilters: compare,
                    hasTimeOff: true,
                    overtimeFilters: compare,
                    page: 2,
                    pageSize: 10,
                    sortColumn: "USER",
                    startFilters: compare,
                    workFilters: compare,
                },
            },
        });

        expect(res.isError).toBeFalsy();
        const body = captured.attendance as Record<string, unknown>;
        expect(body).not.toHaveProperty("userCustomFields");
        expect(body.attendanceFilter).toEqual({
            breakFilters: compare,
            capacityFilters: compare,
            endFilters: compare,
            hasTimeOff: true,
            overtimeFilters: compare,
            page: 2,
            pageSize: 10,
            sortColumn: "USER",
            startFilters: compare,
            workFilters: compare,
        });
        expect(body.weekStart).toBe("MONDAY");
        expect(body.tags).toEqual({ ...archived, containedInTimeentry: "CONTAINS_ONLY" });
        expect(body.dateRangeType).toBe("LAST_MONTH");
        expect(body.exportType).toBe("JSON_V1");
    });

    it("clockify_reports_expense forwards every optional expense-report field", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        const fullExpenseExtra = {
            approvalState: "ALL",
            billable: true,
            categories: archived,
            clients: archived,
            currency: archived,
            invoicingState: "INVOICED",
            note: "client dinner",
            projects: archived,
            sortColumn: "AMOUNT",
            sortOrder: "ASCENDING",
            tasks: archived,
            timeZone: "Europe/Belgrade",
            userGroups: usersF,
            userLocale: "en_GB",
            users: usersF,
            weekStart: "SUNDAY",
            withoutNote: false,
            zoomLevel: "YEAR",
        } as const;

        const res = await client.callTool({
            name: "clockify_reports_expense",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                page: 1,
                pageSize: 100,
                dateRangeType: "THIS_WEEK",
                exportType: "JSON",
                extra: fullExpenseExtra,
            },
        });

        expect(res.isError).toBeFalsy();
        expect(captured.expense).toEqual({
            ...fullExpenseExtra,
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            page: 1,
            pageSize: 100,
            dateRangeType: "THIS_WEEK",
            exportType: "JSON",
        });
    });

    it("an empty extra object adds no fields to the request body", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(reportsContext(captured));
        await client.callTool({
            name: "clockify_reports_summary",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                extra: {},
                summaryFilter: { groups: ["PROJECT"] },
            },
        });

        expect(captured.summary).toEqual({
            workspaceId: "ws-1",
            dateRangeStart: "2026-06-01T00:00:00Z",
            dateRangeEnd: "2026-06-30T23:59:59Z",
            summaryFilter: { groups: ["PROJECT"] },
        });
    });

    it("preserves the structured feature-unavailable recovery when no App model exists", async () => {
        const error = new Error("This report requires a higher workspace plan.");
        Object.assign(error, { statusCode: 402 });
        const context: Context = {
            workspaceId: "ws-1",
            client: {
                reports: { summary: async () => Promise.reject(error) },
            } as unknown as Context["client"],
        };
        const client = await connect(context);
        const res = await client.callTool({
            name: "clockify_reports_summary",
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                summaryFilter: { groups: ["PROJECT"] },
            },
        });

        expect(res.isError).toBe(true);
        expect(envelope(res)).toMatchObject({
            ok: false,
            error: { code: "feature_unavailable" },
            recovery: { retryable: false },
        });
        expect(res._meta?.[REPORTS_APP_MODEL_META_KEY]).toBeUndefined();
    });

    it.each([
        {
            name: "clockify_reports_summary",
            responseKey: "summary",
            response: { groupOne: "malformed" },
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                summaryFilter: { groups: ["PROJECT"] },
            },
        },
        {
            name: "clockify_reports_detailed",
            responseKey: "detailed",
            response: { timeEntries: "malformed" },
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                detailedFilter: { page: 1, pageSize: 50 },
            },
        },
        {
            name: "clockify_reports_weekly",
            responseKey: "weekly",
            response: { groupOne: "malformed", totalsByDay: [] },
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00.000Z",
                dateRangeEnd: "2026-06-07T23:59:59.999Z",
                weeklyFilter: { group: "USER", subgroup: "TIME" },
            },
        },
        {
            name: "clockify_reports_attendance",
            responseKey: "attendance",
            response: { entities: "malformed" },
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                attendanceFilter: { page: 1, pageSize: 50 },
            },
        },
        {
            name: "clockify_reports_expense",
            responseKey: "expense",
            response: { expenses: "malformed" },
            arguments: {
                dateRangeStart: "2026-06-01T00:00:00Z",
                dateRangeEnd: "2026-06-30T23:59:59Z",
                page: 1,
                pageSize: 50,
            },
        },
    ])(
        "$name preserves its success receipt when App normalization rejects malformed runtime data",
        async ({ name, responseKey, response, arguments: arguments_ }) => {
            const client = await connect(reportsContext({}, { [responseKey]: response }));
            const result = await client.callTool({ name, arguments: arguments_ });
            const money = responseKey !== "attendance";
            const expected = successResult(name, response, money ? { amountUnit: "minor" } : undefined, {
                entity: "report",
                ...(name === "clockify_reports_summary"
                    ? {
                          next: [
                              {
                                  tool: "clockify_reports_detailed",
                                  args: { dateRangeStart: "2026-06-01T00:00:00Z", dateRangeEnd: "2026-06-30T23:59:59Z", detailedFilter: { page: 1, pageSize: 50 } },
                                  reason: "Drill into the time entries behind these totals.",
                              },
                          ],
                      }
                    : {}),
            });

            expect(result.isError).toBeFalsy();
            expect(result.content).toEqual(expected.content);
            expect(result.structuredContent).toEqual(expected.structuredContent);
            expect(result._meta?.[REPORTS_APP_MODEL_META_KEY]).toBeUndefined();
        },
    );
});
