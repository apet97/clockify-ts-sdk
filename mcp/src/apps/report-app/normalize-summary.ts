import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";

import { isRecord, REPORTS_APP_MODEL_VERSION } from "./constants.js";
import {
    BUDGET_WARNINGS,
    combineSummaryChartRows,
    createReportsAppBudget,
    fitReportsAppModel,
    noteReportsAppBudget,
    type ReportsAppBudget,
} from "./model-budget.js";
import {
    appMoney,
    CHART_ROW_LIMIT,
    displayText,
    finiteNumber,
    optionalText,
    reportLimits,
    reportQuery,
    reportTotals,
    rowMoney,
} from "./model-shared.js";
import type {
    ReportsAppBaseInput,
    ReportsAppModelV1,
    ReportsGroup,
    SummaryChartRow,
    SummaryRow,
} from "./model-types.js";

const SUMMARY_ROW_LIMIT = 100;
const SUMMARY_NODE_LIMIT = 2_048;
const SUMMARY_DEPTH_LIMIT = 32;
const SUMMARY_CHART_SCAN_LIMIT = 2_048;

export function normalizeSummaryReport(
    data: ClockifyApi.SummaryReportResponse,
    input: ReportsAppBaseInput & { groups: ReportsGroup[] },
): ReportsAppModelV1 {
    const budget = createReportsAppBudget();
    const sourceGroups = requireGroups(data.groupOne);
    const flattened = flattenSummaryGroups(sourceGroups, input.groups, budget);
    const rows = flattened.rows;
    if (flattened.count > rows.length) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.rows);
    }
    if (!flattened.complete) {
        noteReportsAppBudget(budget, BUDGET_WARNINGS.summaryTraversal);
    }
    const { mixed, money } = appMoney(
        data.totals,
        [...sourceGroups.slice(0, SUMMARY_CHART_SCAN_LIMIT), ...flattened.childRows],
        reportTotals(data.totals, budget, input),
        budget,
        input,
    );
    if (mixed) for (const [index, row] of rows.entries()) Object.assign(row, rowMoney(flattened.sources[index], mixed));
    const model: ReportsAppModelV1 = {
        version: REPORTS_APP_MODEL_VERSION,
        sourceTool: "clockify_reports_summary",
        kind: "summary",
        query: reportQuery(input, budget),
        ...money,
        limits: reportLimits(rows.length, flattened.complete ? flattened.count : null),
        view: {
            kind: "summary",
            groupBy: [...input.groups],
            topLevelAvailable: finiteNumber(data.groupTotals?.groupOneTotalCount),
            rows,
            ...summaryCharts(sourceGroups, mixed, budget),
        },
    };
    return fitReportsAppModel(model, budget);
}

function flattenSummaryGroups(
    groups: ClockifyApi.GroupOneDto[],
    groupBy: ReportsGroup[],
    budget: ReportsAppBudget,
) {
    const childRows: ClockifyApi.GroupOneDto[] = [];
    const rows: SummaryRow[] = [];
    const sources: ClockifyApi.GroupOneDto[] = [];
    let count = 0;
    let complete = true;
    interface Frame {
        values: ClockifyApi.GroupOneDto[];
        index: number;
        depth: number;
        parentPath: string[];
    }
    const stack: Frame[] = [{ values: groups, index: 0, depth: 0, parentPath: [] }];

    while (stack.length > 0) {
        const frame = stack.at(-1);
        if (frame === undefined) break;
        if (frame.index >= frame.values.length) {
            stack.pop();
            continue;
        }
        if (count >= SUMMARY_NODE_LIMIT) {
            complete = false;
            break;
        }
        const index = frame.index;
        frame.index += 1;
        const value = frame.values[index];
        assertGroup(value);
        count += 1;

        const label = displayText(value.name, budget, "(unnamed)");
        const path = [...frame.parentPath, label];
        if (rows.length < SUMMARY_ROW_LIMIT) {
            if (frame.depth > 0) childRows.push(value);
            sources.push(value);
            const id = optionalText(value.id, budget);
            rows.push({
                key: `${frame.depth}:${id ?? path.join("/")}:${index}`,
                id,
                label,
                path,
                depth: frame.depth,
                groupType: groupBy[frame.depth] ?? groupBy[groupBy.length - 1] ?? "PROJECT",
                clientName: optionalText(value.clientName, budget),
                durationSeconds: finiteNumber(value.duration),
                amount: finiteNumber(value.amount),
                childCount: value.children?.length ?? 0,
            });
        }

        const children = value.children;
        if (children === undefined || children.length === 0) continue;
        if (frame.depth >= SUMMARY_DEPTH_LIMIT) {
            complete = false;
            continue;
        }
        stack.push({
            values: children,
            index: 0,
            depth: frame.depth + 1,
            parentPath: path,
        });
    }
    return { rows, sources, childRows, count, complete };
}

function requireGroups(value: unknown): ClockifyApi.GroupOneDto[] {
    if (value === undefined) return [];
    if (!Array.isArray(value)) {
        throw new TypeError("Summary report groupOne must be an array.");
    }
    return value as ClockifyApi.GroupOneDto[];
}

function assertGroup(value: unknown): asserts value is ClockifyApi.GroupOneDto {
    if (!isRecord(value)) {
        throw new TypeError("Summary report group entries must be objects.");
    }
    if (value.children !== undefined && !Array.isArray(value.children)) {
        throw new TypeError("Summary report group children must be an array.");
    }
}

/** Amounts in several currencies cannot be ranked or added, so a report that mixes them has no chart of amounts. */
function summaryCharts(groups: ClockifyApi.GroupOneDto[], mixed: boolean, budget: ReportsAppBudget) {
    const chart: SummaryChartRow[] = [];
    const amountChart: SummaryChartRow[] = [];
    const scanCount = Math.min(groups.length, SUMMARY_CHART_SCAN_LIMIT);
    let otherTime: SummaryChartRow | undefined;
    let otherAmount: SummaryChartRow | undefined;
    for (let index = 0; index < scanCount; index += 1) {
        const group = groups[index];
        assertGroup(group);
        const row: SummaryChartRow = {
            key: optionalText(group.id, budget) ?? `group-${index}`,
            label: displayText(group.name, budget, "(unnamed)"),
            durationSeconds: finiteNumber(group.duration),
            amount: mixed ? null : finiteNumber(group.amount),
            aggregated: false,
        };
        otherTime = rankChartRow(chart, row, "durationSeconds", otherTime);
        if (!mixed) otherAmount = rankChartRow(amountChart, row, "amount", otherAmount);
    }
    if (groups.length > scanCount) {
        noteReportsAppBudget(budget, "Charts rank the first 2,048 top-level groups. The remainder is unknown.");
        const unknown = { key: "other", label: "Other", durationSeconds: null, amount: null, aggregated: true };
        otherTime = unknown;
        if (!mixed) otherAmount = unknown;
    }
    if (otherTime || otherAmount) noteReportsAppBudget(budget, BUDGET_WARNINGS.chart);
    if (otherTime) chart.push(otherTime);
    if (otherAmount) amountChart.push(otherAmount);
    return {
        chart: chart.filter((row) => row.durationSeconds !== null || row.aggregated),
        amountChart: amountChart.filter((row) => row.amount !== null || row.aggregated),
    };
}

function rankChartRow(
    top: SummaryChartRow[],
    row: SummaryChartRow,
    metric: "durationSeconds" | "amount",
    other: SummaryChartRow | undefined,
): SummaryChartRow | undefined {
    const score = row[metric] ?? -Infinity;
    const index = top.findIndex((candidate) => score > (candidate[metric] ?? -Infinity));
    if (index < 0) top.push(row);
    else top.splice(index, 0, row);
    const omitted = top.length > CHART_ROW_LIMIT ? top.pop() : undefined;
    return omitted ? combineSummaryChartRows(omitted, other) : other;
}
