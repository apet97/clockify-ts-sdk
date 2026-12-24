import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import { REPORTS_APP_MODEL_META_KEY } from "../src/apps/report-app/constants.js";
import type { ReportsAppModelV1 } from "../src/apps/report-app/model-types.js";
import { isReportsAppModel } from "../src/apps/report-app/model-validation.js";
import { createContext } from "../src/client.js";
import { createClockifyMcpHttpHandler } from "../src/http.js";
import { buildServer } from "../src/server.js";

const RANGE = {
    dateRangeStart: "2026-08-03T00:00:00.000Z",
    dateRangeEnd: "2026-08-10T00:00:00.000Z",
};

const APP_CLIENT = { capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } } } };

type PagedToolName =
    "clockify_reports_detailed" | "clockify_reports_attendance" | "clockify_reports_expense";

type PagedReportKind = "detailed" | "attendance" | "expense";

interface PagedToolSpec {
    name: PagedToolName;
    kind: PagedReportKind;
    arguments: (page: number, pageSize: number) => Record<string, unknown>;
    response: (prefix: string, count: number, total: number) => Record<string, unknown>;
}

interface PagingCase {
    label: string;
    page: number;
    pageSize: number;
    originalRows: number;
    canonicalRows: number;
    total: number;
    canonicalPage: number;
}

const PAGED_TOOLS: PagedToolSpec[] = [
    {
        name: "clockify_reports_detailed",
        kind: "detailed",
        arguments: (page, pageSize) => ({
            ...RANGE,
            detailedFilter: { page, pageSize },
        }),
        response: (prefix, count, total) => ({
            timeEntries: Array.from({ length: count }, (_, index) => ({
                _id: `${prefix}-entry-${index}`,
                description: `Entry ${index}`,
                timeInterval: {
                    start: "2026-08-03T08:00:00.000Z",
                    end: "2026-08-03T08:01:00.000Z",
                    duration: 60,
                },
                tags: [],
            })),
            totals: [{ entriesCount: total, totalTime: total * 60 }],
        }),
    },
    {
        name: "clockify_reports_attendance",
        kind: "attendance",
        arguments: (page, pageSize) => ({
            ...RANGE,
            attendanceFilter: { page, pageSize },
        }),
        response: (prefix, count) => ({
            entities: Array.from({ length: count }, (_, index) => ({
                userId: `${prefix}-user-${index}`,
                userName: `User ${index}`,
                totalDuration: 60,
                break: 10,
                overtime: 5,
                timeOff: 0,
            })),
        }),
    },
    {
        name: "clockify_reports_expense",
        kind: "expense",
        arguments: (page, pageSize) => ({ ...RANGE, page, pageSize }),
        response: (prefix, count, total) => ({
            expenses: Array.from({ length: count }, (_, index) => ({
                _id: `${prefix}-expense-${index}`,
                date: "2026-08-03T00:00:00.000Z",
                categoryName: "Travel",
                projectName: "Project",
                userName: `User ${index}`,
                notes: `Expense ${index}`,
                amount: index + 1,
            })),
            totals: {
                expensesCount: total,
                totalAmount: total * 100,
                totalAmountBillable: total * 50,
            },
        }),
    },
];

const PAGING_CASES: PagingCase[] = [
    {
        label: "below 50",
        page: 2,
        pageSize: 10,
        originalRows: 10,
        canonicalRows: 50,
        total: 100,
        canonicalPage: 1,
    },
    {
        label: "above 50",
        page: 2,
        pageSize: 100,
        originalRows: 75,
        canonicalRows: 55,
        total: 175,
        canonicalPage: 3,
    },
];

let teardown: () => Promise<void> = async () => {};

afterEach(async () => {
    await teardown();
    teardown = async () => {};
});

describe("the billable time of the App model", () => {
    it.each([
        ["summary", { summaryFilter: { groups: ["PROJECT"] } }],
        ["detailed", { detailedFilter: { page: 1, pageSize: 50 } }],
        ["weekly", { weeklyFilter: { group: "USER", subgroup: "TIME" } }],
    ])("%s shows none for a measure whose report always gives 0", async (kind, filter) => {
        const report = { totals: [{ entriesCount: 1, totalTime: 3600, totalBillableTime: 0 }], groupOne: [], timeEntries: [] };
        const measures = ["COST", "PROFIT", "HIDE_AMOUNT", "EARNED"];
        const client = await connect(reportFetch(measures.map(() => report)).fetch);
        const shown: unknown[] = [];
        for (const amountShown of measures) {
            const result = await client.callTool({ name: `clockify_reports_${kind}`, arguments: {
                dateRangeStart: "2026-08-03", dateRangeEnd: "2026-08-09", extra: { amountShown }, ...filter,
            } });
            shown.push(reportsAppModel(result._meta?.[REPORTS_APP_MODEL_META_KEY]).totals.billableSeconds);
        }
        expect(shown).toEqual([null, null, null, 0]);
    });
});

describe("a report without EARNED or without amounts", () => {
    const FILTERS = {
        summary: { summaryFilter: { groups: ["PROJECT"] } },
        detailed: { detailedFilter: { page: 1, pageSize: 50 } },
        weekly: { weeklyFilter: { group: "USER", subgroup: "TIME" } },
    };
    const KINDS = Object.entries(FILTERS);
    const WEEK = { dateRangeStart: "2026-08-03", dateRangeEnd: "2026-08-09" };
    const totals = (change: object = {}) => ({
        // The totals of a recorded report of a member (reports.json row 87), in a workspace with two currencies.
        totals: [{ totalTime: 11_800, totalBillableTime: 0, entriesCount: 8, totalAmount: 0, numOfCurrencies: 2, amounts: [], ...change }],
        groupOne: [], timeEntries: [],
    });

    it.each(KINDS)("%s shows billable time 0 as unknown unless amounts has EARNED", async (kind, filter) => {
        const requests = [["COST"], ["PROFIT"], ["COST", "PROFIT"], ["COST", "EARNED"], []];
        const client = await connect(reportFetch(requests.map(() => totals())).fetch);
        const shown: unknown[] = [];
        for (const amounts of requests) {
            const result = await client.callTool({ name: `clockify_reports_${kind}`, arguments: { ...WEEK, extra: { amounts }, ...filter } });
            shown.push(reportsAppModel(result._meta?.[REPORTS_APP_MODEL_META_KEY]).totals.billableSeconds);
        }
        expect(shown).toEqual([null, null, null, 0, 0]);
    });

    it.each(KINDS)("%s has no amount total and says so when the role may not see amounts", async (kind, filter) => {
        const sent: unknown[] = [];
        const client = await connect(async (input, init) => {
            const { amountShown } = await new Request(input, init).json() as { amountShown?: string };
            sent.push(amountShown);
            return amountShown === "HIDE_AMOUNT"
                ? Response.json(totals())
                : Response.json({ message: "Access Denied", code: 501 }, { status: 403 });
        });
        const result = await client.callTool({ name: `clockify_reports_${kind}`, arguments: { ...WEEK, ...filter } });
        expect(sent).toEqual([undefined, "HIDE_AMOUNT"]);
        expect(result.structuredContent).toMatchObject({ warnings: [{ code: "amounts_hidden" }] });
        expect(result.structuredContent).not.toHaveProperty("meta.totalAmountMajor");
        const model = reportsAppModel(result._meta?.[REPORTS_APP_MODEL_META_KEY]);
        expect(model.totals).toMatchObject({ durationSeconds: 11_800, amounts: [] });
        expect(model.warnings).toEqual(["Amounts are hidden in this report."]);
    });

    it("keeps an earned total of 0", async () => {
        const client = await connect(reportFetch([totals({ numOfCurrencies: 1 })]).fetch);
        const result = await client.callTool({ name: "clockify_reports_summary", arguments: { ...WEEK, ...FILTERS.summary } });
        expect(result.structuredContent).toMatchObject({ meta: { totalAmountMajor: 0 } });
        const model = reportsAppModel(result._meta?.[REPORTS_APP_MODEL_META_KEY]);
        expect(model).toMatchObject({ totals: { amounts: [{ type: "TOTAL", value: 0 }] }, warnings: [] });
    });
});

describe("Reports App canonical paging integration", () => {
    for (const tool of PAGED_TOOLS) {
        describe(tool.name, () => {
            it.each([[false, 1], [true, 1], [false, 50], [true, 50]])("returns the original report without App data in one upstream call (delegated: %s, page size %i)", async (delegated, pageSize) => {
                const original = tool.response("caller", 1, 1);
                const mock = reportFetch([original]);
                const client = await connect(mock.fetch, delegated);
                const target = { name: tool.name, arguments: tool.arguments(1, pageSize) };
                const result = await client.callTool(delegated
                    ? { name: "clockify_tools_read", arguments: { tool: target.name, arguments: target.arguments } }
                    : target);
                expect(result.structuredContent).toMatchObject({ data: original });
                expect(result._meta?.[REPORTS_APP_MODEL_META_KEY]).toBeUndefined();
                expect(mock.requests).toHaveLength(1);
            });
            it("uses a known exact total on a full final page", async () => {
                const mock = reportFetch([tool.response("last", 50, 100)]);
                const client = await connect(mock.fetch);
                const result = await client.callTool({name: tool.name, arguments: tool.arguments(2, 50)});
                const model = reportsAppModel(result._meta?.[REPORTS_APP_MODEL_META_KEY]);
                expect(pagedView(model).paging.mayHaveNext).toBe(tool.kind === "attendance");
            });
            it.each(PAGING_CASES)(
                "keeps the $label caller page in the receipt and builds App meta from a canonical refetch",
                async (pagingCase) => {
                    const original = tool.response(
                        `${pagingCase.label}-original`,
                        pagingCase.originalRows,
                        pagingCase.total,
                    );
                    const canonical = tool.response(
                        `${pagingCase.label}-canonical`,
                        pagingCase.canonicalRows,
                        pagingCase.total,
                    );
                    const mock = reportFetch([original, canonical]);
                    const client = await connect(mock.fetch);

                    const result = await client.callTool({
                        name: tool.name,
                        arguments: tool.arguments(pagingCase.page, pagingCase.pageSize),
                    });

                    expect(result.isError).toBeFalsy();
                    expect(result.structuredContent).toMatchObject({ data: original });
                    expect(mock.requests).toHaveLength(2);
                    expectPagingRequest(
                        mock.requests[0],
                        tool.name,
                        pagingCase.page,
                        pagingCase.pageSize,
                    );
                    expectPagingRequest(mock.requests[1], tool.name, pagingCase.canonicalPage, 50);

                    const model = reportsAppModel(result._meta?.[REPORTS_APP_MODEL_META_KEY]);
                    expect(model.sourceTool).toBe(tool.name);
                    expect(model.kind).toBe(tool.kind);
                    const view = pagedView(model);
                    expect(view.rows).toHaveLength(Math.min(pagingCase.canonicalRows, 50));
                    expect(model.limits.shown).toBe(Math.min(pagingCase.canonicalRows, 50));
                    expect(view.paging).toEqual({
                        page: pagingCase.canonicalPage,
                        pageSize: 50,
                        returned: Math.min(pagingCase.canonicalRows, 50),
                        mayHaveNext: pagingCase.canonicalRows >= 50,
                    });
                    expect(firstRowIdentity(model)).toContain(`${pagingCase.label}-canonical`);
                    expect(firstRowIdentity(model)).not.toContain("original");
                    if (model.view.kind === "attendance") {
                        expect(model.view.aggregates).toMatchObject({
                            users: Math.min(pagingCase.canonicalRows, 50),
                            workSeconds: Math.min(pagingCase.canonicalRows, 50) * 60,
                        });
                    }
                },
            );

            it("preserves the original success receipt when the canonical App refetch fails", async () => {
                const original = tool.response("original", 10, 100);
                const mock = reportFetch([original, new Error("canonical refetch failed")]);
                const client = await connect(mock.fetch);

                const result = await client.callTool({
                    name: tool.name,
                    arguments: tool.arguments(2, 10),
                });

                expect(result.isError).toBeFalsy();
                expect(result.structuredContent).toMatchObject({ data: original });
                expect(result._meta?.[REPORTS_APP_MODEL_META_KEY]).toBeUndefined();
                // A report POST is a read, so the transport repeats the failed refetch within its budget.
                expect(mock.requests).toHaveLength(4);
                expectPagingRequest(mock.requests[0], tool.name, 2, 10);
                for (const refetch of mock.requests.slice(1)) expectPagingRequest(refetch, tool.name, 1, 50);
            });

            it("propagates cancellation from the canonical App refetch", async () => {
                const original = tool.response("original", 10, 100);
                let canonicalStartedResolve: (() => void) | undefined;
                const canonicalStarted = new Promise<void>((resolve) => {
                    canonicalStartedResolve = resolve;
                });
                let calls = 0;
                const mockFetch: typeof fetch = async (input, init) => {
                    calls += 1;
                    if (calls === 1) {
                        return new Response(JSON.stringify(original), {
                            status: 200,
                            headers: { "content-type": "application/json" },
                        });
                    }
                    const signal = init?.signal ??
                        (input instanceof Request ? input.signal : undefined);
                    canonicalStartedResolve?.();
                    return await new Promise<Response>((_resolve, reject) => {
                        const abort = (): void => {
                            reject(new DOMException("cancelled", "AbortError"));
                        };
                        if (signal?.aborted) abort();
                        else signal?.addEventListener("abort", abort, { once: true });
                    });
                };
                const client = await connect(mockFetch);
                const controller = new AbortController();
                const pending = client.callTool(
                    {
                        name: tool.name,
                        arguments: tool.arguments(2, 10),
                    },
                    undefined,
                    { signal: controller.signal },
                );

                await canonicalStarted;
                controller.abort("cancelled App refetch");

                await expect(pending).rejects.toThrow(/cancelled App refetch/);
                expect(calls).toBe(2);
            });
        });
    }
});

describe("a client of 2025-11-25 over HTTP, whose capabilities the server saw only at initialize", () => {
    it.each(PAGED_TOOLS)("$name gives the App data for the App's page and reads no page more", async (tool) => {
        const mock = reportFetch([tool.response("app", 1, 1), tool.response("other", 1, 1)]);
        const upstream = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
            (input instanceof Request ? input.url : String(input)).includes("/reports/") ? mock.fetch(input, init) : Response.json({}));
        const service = createClockifyMcpHttpHandler({ mode: "api-key", hostAllowlist: ["localhost"], logger() {}, defaultToolCategories: new Set(["reports"]) });
        service.setReady(true);
        const client = new Client({ name: "reports-app-http-test", version: "0.0.0" }, APP_CLIENT);
        teardown = async () => {
            await client.close();
            await service.close();
            upstream.mockRestore();
        };
        await client.connect(new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
            fetch: (url, init) => {
                const headers = new Headers(init?.headers);
                headers.set("host", "localhost");
                headers.set("x-api-key", "test-api-key-0123456789");
                headers.set("x-clockify-workspace-id", "0".repeat(24));
                return service.fetch(new Request(url, { ...init, headers }));
            },
        }));

        const app = await client.callTool({ name: tool.name, arguments: tool.arguments(1, 50) });
        expect(reportsAppModel(app._meta?.[REPORTS_APP_MODEL_META_KEY]).kind).toBe(tool.kind);
        const other = await client.callTool({ name: tool.name, arguments: tool.arguments(1, 10) });
        expect(other.isError).toBeFalsy();
        expect(other._meta?.[REPORTS_APP_MODEL_META_KEY]).toBeUndefined();
        expect(mock.requests).toHaveLength(2);
    });
});

function reportFetch(responses: readonly unknown[]): {
    fetch: typeof fetch;
    requests: Array<Record<string, unknown>>;
} {
    const requests: Array<Record<string, unknown>> = [];
    const mockFetch: typeof fetch = async (input, init) => {
        const request = new Request(input, init);
        const body: unknown = JSON.parse(await request.text());
        if (!isRecord(body)) throw new Error("Expected a JSON object request body.");
        requests.push(body);

        const response = responses[requests.length - 1];
        if (response === undefined) throw new Error("Unexpected report request.");
        if (response instanceof Error) throw response;
        return new Response(JSON.stringify(response), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    };
    return { fetch: mockFetch, requests };
}

async function connect(mockFetch: typeof fetch, renderApp = true): Promise<Client> {
    const server = buildServer(
        createContext({
            apiKey: "test-api-key",
            workspaceId: "ws-1",
            environment: "http://127.0.0.1:3115/v1",
            fetch: mockFetch,
        }),
        {statelessToolGroups:new Set(["reports"])},
    );
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "reports-app-paging-test", version: "0.0.0" }, renderApp ? APP_CLIENT : { capabilities: {} });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    return client;
}

function expectPagingRequest(
    request: Record<string, unknown> | undefined,
    tool: PagedToolName,
    page: number,
    pageSize: number,
): void {
    expect(request).toMatchObject(RANGE);
    if (tool === "clockify_reports_detailed") {
        expect(request).toMatchObject({ detailedFilter: { page, pageSize } });
        return;
    }
    if (tool === "clockify_reports_attendance") {
        expect(request).toMatchObject({ attendanceFilter: { page, pageSize } });
        return;
    }
    expect(request).toMatchObject({ page, pageSize });
}

function reportsAppModel(value: unknown): ReportsAppModelV1 {
    if (!isReportsAppModel(value)) throw new Error("Expected Reports App model metadata.");
    return value;
}

function pagedView(model: ReportsAppModelV1) {
    if (
        model.view.kind === "detailed" ||
        model.view.kind === "attendance" ||
        model.view.kind === "expense"
    ) {
        return model.view;
    }
    throw new Error(`Expected a paged report view, received ${model.view.kind}.`);
}

function firstRowIdentity(model: ReportsAppModelV1): string {
    if (model.view.kind === "detailed") return model.view.rows[0]?.id ?? "";
    if (model.view.kind === "attendance") return model.view.rows[0]?.userId ?? "";
    if (model.view.kind === "expense") return model.view.rows[0]?.id ?? "";
    throw new Error(`Expected a paged report view, received ${model.view.kind}.`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
