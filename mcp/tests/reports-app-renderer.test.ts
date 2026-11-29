// @vitest-environment happy-dom
/// <reference lib="dom" />

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeAttendanceReport } from "../src/apps/report-app/normalize-attendance.js";
import { normalizeDetailedReport } from "../src/apps/report-app/normalize-detailed.js";
import { normalizeExpenseReport } from "../src/apps/report-app/normalize-expense.js";
import { normalizeSummaryReport } from "../src/apps/report-app/normalize-summary.js";
import { normalizeWeeklyReport } from "../src/apps/report-app/normalize-weekly.js";
import {
    ReportsLedgerView,
    safeProjectColor,
    type ReportsLedgerActions,
} from "../src/apps/report-app/renderer.js";

const RANGE = {
    dateRangeStart: "2026-08-03T00:00:00.000Z",
    dateRangeEnd: "2026-08-10T00:00:00.000Z",
    timeZone: "Europe/Belgrade",
};
const TEMPLATE_PATH = reportAppTemplatePath();

function reportAppTemplatePath(): string {
    const packagePath = resolve(process.cwd(), "src/apps/report-app/template.html");
    return existsSync(packagePath)
        ? packagePath
        : resolve(process.cwd(), "mcp/src/apps/report-app/template.html");
}

let actions: ReportsLedgerActions;
let view: ReportsLedgerView;

beforeEach(async () => {
    const template = await readFile(TEMPLATE_PATH, "utf8");
    document.open();
    document.write(template);
    document.close();
    actions = {
        changePage: vi.fn(),
        changeWeeklyGroup: vi.fn(),
        refresh: vi.fn(),
        requestFullscreen: vi.fn(),
        sendMessage: vi.fn(),
    };
    view = new ReportsLedgerView(document, actions);
});

describe("Reports ledger DOM renderer", () => {
    it("renders only the current summary, with accessible bars and escaped external strings", () => {
        const malicious = '<img id="injected" src=x onerror=alert(1)>';
        const model = normalizeSummaryReport(
            {
                groupOne: [{ id: "one", name: malicious, duration: 3_600 }],
                totals: [{ totalTime: 3_600 }],
            },
            { ...RANGE, groups: ["PROJECT"] },
        );
        view.render(model);

        expect(document.querySelector("#injected")).toBeNull();
        expect(document.querySelector("#surface")?.textContent).toContain(malicious);
        expect(document.querySelectorAll('[role="img"][aria-label]')).toHaveLength(1);
        expect(document.querySelector("caption")?.textContent).toBe("Report rows");
        expect(document.querySelector("#title")?.textContent).toBe("Summary ledger");
        expect(document.querySelectorAll("table")).toHaveLength(1);
    });

    it("identifies the time-ranked cohort in the amount view", () => {
        const groupOne = Array.from({length: 13}, (_, i) => ({name: `Job ${i}`, duration: i, amount: 20-i}));
        view.render(normalizeSummaryReport({ groupOne }, { ...RANGE, groups: ["PROJECT"] }));
        const metric = document.querySelector<HTMLSelectElement>("#metric")!;
        metric.value = "amount";
        metric.dispatchEvent(new Event("change"));
        expect(document.querySelector("figure figcaption")?.textContent).toMatch(/amount.*time/i);
    });

    it("does not draw an unknown (null) Other total as zero time", () => {
        // >2048 groups: the Other row's duration is deliberately null (unknown).
        const groupOne = Array.from({ length: 3_000 }, (_, index) => ({
            id: `g${index}`,
            name: `G${index}`,
            duration: 3_600,
            amount: 10,
        }));
        const model = normalizeSummaryReport({ groupOne }, { ...RANGE, groups: ["PROJECT"] });
        if (model.view.kind !== "summary") throw new Error("Expected summary view");
        expect(model.view.chart.at(-1)).toMatchObject({ label: "Other", durationSeconds: null });
        view.render(model);
        const labels = [...document.querySelectorAll("[aria-label]")].map((element) =>
            element.getAttribute("aria-label") ?? "",
        );
        expect(labels.some((label) => /Other: 0:00/u.test(label))).toBe(false);
        expect(labels.some((label) => /^G0: /u.test(label))).toBe(true);
    });

    it("renders detailed rows and uses only validated six-digit project colors", () => {
        const model = normalizeDetailedReport(
            {
                timeEntries: [
                    {
                        id: "safe",
                        projectName: "Safe",
                        projectColor: "#2E756B",
                        timeInterval: { start: "2026-08-03T09:00:00+02:00", duration: 3_600 },
                    },
                    {
                        id: "unsafe",
                        projectName: "Unsafe",
                        projectColor: "url(javascript:alert(1))",
                        timeInterval: { start: "2026-08-03T10:00:00+02:00", duration: 3_600 },
                    },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        view.render(model);

        const swatches = document.querySelectorAll<HTMLElement>(".project-swatch");
        expect(swatches).toHaveLength(1);
        expect(swatches[0]?.style.backgroundColor).not.toBe("");
        expect(safeProjectColor("#aBc123")).toBe("#aBc123");
        expect(safeProjectColor("red")).toBeNull();
        expect(document.body.textContent).toContain("2026-08-03T09:00:00+02:00");
    });

    it("renders a weekly heatmap, people without time, and grouping as the only direct switch", () => {
        const model = normalizeWeeklyReport(
            {
                totalsByDay: Array.from({ length: 7 }, (_, index) => ({
                    date: `2026-08-${String(index + 3).padStart(2, "0")}`,
                    duration: index * 600,
                })),
                groupOne: [{ id: "u1", name: "Ada", duration: 10_800 }],
                usersWithoutTime: [
                    {
                        id: "u2",
                        name: "Grace Hopper",
                        email: "grace.hopper@example.test",
                    },
                    { id: "u3", name: "Lin", email: "" },
                ],
            },
            { ...RANGE, group: "USER" },
        );
        view.render(model);

        expect(document.querySelectorAll("#ruler .ruler-tick")).toHaveLength(7);
        expect(document.querySelectorAll("td.heat")).toHaveLength(7);
        const absentCaption = Array.from(document.querySelectorAll("caption")).find(
            (caption) => caption.textContent === "People without recorded time",
        );
        expect(absentCaption?.classList.contains("visually-hidden")).toBe(false);
        expect(absentCaption?.closest("table")?.textContent).toContain("Grace Hopper");
        expect(absentCaption?.closest("table")?.textContent).toContain(
            "grace.hopper@example.test",
        );
        expect(absentCaption?.closest("table")?.textContent).toContain("Lin");
        const group = required(
            document.querySelector<HTMLSelectElement>("#weekly-group"),
            "weekly group",
        );
        group.value = "PROJECT";
        group.dispatchEvent(new Event("change"));
        expect(actions.changeWeeklyGroup).toHaveBeenCalledWith("PROJECT");
    });

    it("renders attendance work/overtime bars and the explicit break column", () => {
        const model = normalizeAttendanceReport(
            {
                entities: [
                    {
                        userId: "u1",
                        userName: "Ada",
                        date: "2026-08-03",
                        totalDuration: 28_800,
                        break: 1_800,
                        overtime: 900,
                    },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        view.render(model);

        expect(document.body.textContent).toContain("Break");
        expect(document.body.textContent).toContain("0:30");
        expect(document.querySelector(".chart-bar.work")).not.toBeNull();
        expect(document.querySelector(".chart-bar.overtime")).not.toBeNull();
        expect(document.querySelector('[aria-label*="overtime"]')).not.toBeNull();
    });

    it("renders expense amounts as plain numbers with no currency or receipt action", () => {
        const model = normalizeExpenseReport(
            {
                expenses: [
                    {
                        id: "e1",
                        date: "2026-08-03",
                        categoryName: "Travel",
                        amount: 12.5,
                        fileName: "receipt.pdf",
                    },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        view.render(model);

        expect(document.body.textContent).toContain("12.5");
        expect(document.body.textContent).not.toContain("$");
        expect(document.body.textContent).not.toContain("receipt.pdf");
        expect(document.querySelectorAll("a")).toHaveLength(0);
    });

    it("marks only metadata-declared numeric table columns", () => {
        const summary = normalizeSummaryReport(
            { groupOne: [{ id: "summary", name: "Summary", duration: 3_600, amount: 12.5 }] },
            { ...RANGE, groups: ["PROJECT"] },
        );
        view.render(summary);
        expect(tableNumericFlags()).toEqual([false, false, true, true]);

        const detailed = normalizeDetailedReport(
            {
                timeEntries: [
                    {
                        id: "entry",
                        description: "Work",
                        userName: "Ada",
                        projectName: "Project",
                        taskName: "Task",
                        timeInterval: {
                            start: "2026-08-03T09:00:00+02:00",
                            duration: 3_600,
                        },
                    },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        view.render(detailed);
        expect(tableNumericFlags()).toEqual([false, false, false, false, true, false]);

        const weekly = normalizeWeeklyReport(
            {
                totalsByDay: [{ date: "2026-08-03", duration: 3_600 }],
                groupOne: [
                    {
                        id: "weekly",
                        name: "Ada",
                        duration: 3_600,
                        days: [{ date: "2026-08-03", duration: 3_600 }],
                    },
                ],
            },
            { ...RANGE, group: "USER" },
        );
        view.render(weekly);
        expect(tableNumericFlags()).toEqual([
            false,
            true,
            true,
            true,
            true,
            true,
            true,
            true,
            true,
        ]);

        const attendance = normalizeAttendanceReport(
            {
                entities: [
                    {
                        userId: "u1",
                        userName: "Ada",
                        date: "2026-08-03",
                        startTime: "09:00",
                        endTime: "17:00",
                        totalDuration: 28_800,
                        break: 1_800,
                        overtime: 900,
                        timeOff: 0,
                    },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        view.render(attendance);
        expect(tableNumericFlags()).toEqual([false, false, false, true, true, true, true, false]);

        const expense = normalizeExpenseReport(
            {
                expenses: [
                    {
                        id: "expense",
                        date: "2026-08-03",
                        categoryName: "Travel",
                        quantity: 2,
                        amount: 12.5,
                        userName: "Ada",
                    },
                ],
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        view.render(expense);
        expect(tableNumericFlags()).toEqual([false, false, false, false, true, true, false]);
    });

    it("applies host theme, safe area, fullscreen support, focusable actions, and message routing", () => {
        const model = normalizeSummaryReport(
            { groupOne: [] },
            { ...RANGE, groups: ["PROJECT"] },
        );
        view.applyHostContext({
            theme: "dark",
            availableDisplayModes: ["inline", "fullscreen"],
            safeAreaInsets: { top: 4, right: 5, bottom: 6, left: 7 },
        });
        view.render(model);

        expect(document.documentElement.dataset.theme).toBe("dark");
        expect(document.documentElement.style.getPropertyValue("--safe-left")).toBe("7px");
        const expand = required(
            document.querySelector<HTMLButtonElement>("#expand"),
            "expand",
        );
        expect(expand.hidden).toBe(false);
        expand.click();
        required(document.querySelector<HTMLButtonElement>("#refresh"), "refresh").click();
        required(document.querySelector<HTMLButtonElement>("#change-dates"), "dates").click();
        required(document.querySelector<HTMLButtonElement>("#filters"), "filters").click();
        required(document.querySelector<HTMLButtonElement>("#switch-report"), "switch").click();
        required(document.querySelector<HTMLButtonElement>("#share"), "share").click();

        expect(actions.requestFullscreen).toHaveBeenCalledOnce();
        expect(actions.refresh).toHaveBeenCalledOnce();
        expect(actions.sendMessage).toHaveBeenCalledWith("dates");
        expect(actions.sendMessage).toHaveBeenCalledWith("filters");
        expect(actions.sendMessage).toHaveBeenCalledWith("switch");
        expect(actions.sendMessage).toHaveBeenCalledWith("share");
        expect(
            Array.from(document.querySelectorAll<HTMLButtonElement>("button")).some(
                (button) => !button.disabled && button.tabIndex >= 0,
            ),
        ).toBe(true);
    });

    it("shows a useful error fallback without retaining stale report DOM", () => {
        const model = normalizeSummaryReport(
            { groupOne: [{ id: "one", name: "Stale", duration: 1 }] },
            { ...RANGE, groups: ["PROJECT"] },
        );
        view.render(model);
        view.showFallback(true, "feature_unavailable: upgrade required");

        expect(document.querySelector("#surface")?.children).toHaveLength(0);
        expect(document.querySelector("#notice")?.textContent).toContain(
            "feature_unavailable",
        );
        expect(document.querySelector("#title")?.textContent).toBe(
            "Report could not be loaded",
        );
    });

    it("tracks explicit view states and resets busy controls when rendering a new model", () => {
        expect(view.state).toEqual({ kind: "empty" });

        const detailed = normalizeDetailedReport(
            {
                timeEntries: Array.from({ length: 50 }, (_, index) => ({
                    id: `entry-${index}`,
                    description: `Entry ${index}`,
                    timeInterval: {
                        start: "2026-08-03T09:00:00+02:00",
                        duration: 3_600,
                    },
                })),
            },
            { ...RANGE, page: 2, pageSize: 50 },
        );

        view.render(detailed);
        expect(view.state.kind).toBe("ready");

        view.setBusy(true);
        expect(view.state.kind).toBe("refreshing");
        expect(required(document.querySelector<HTMLButtonElement>("#refresh"), "refresh").disabled).toBe(true);
        expect(required(document.querySelector<HTMLButtonElement>("#previous"), "previous").disabled).toBe(true);
        expect(required(document.querySelector<HTMLButtonElement>("#next"), "next").disabled).toBe(true);

        view.render(detailed);
        expect(view.state.kind).toBe("ready");
        expect(document.querySelector("#app")?.getAttribute("aria-busy")).toBe("false");
        expect(required(document.querySelector<HTMLButtonElement>("#refresh"), "refresh").disabled).toBe(false);
        expect(required(document.querySelector<HTMLButtonElement>("#previous"), "previous").disabled).toBe(false);
        expect(required(document.querySelector<HTMLButtonElement>("#next"), "next").disabled).toBe(false);

        view.showFallback(false);
        expect(view.state).toEqual({ kind: "fallback", isError: false, message: undefined });
    });
});

function required<T>(value: T | null, label: string): T {
    if (value === null) throw new Error(`Missing ${label}`);
    return value;
}

function tableNumericFlags(): boolean[] {
    const table = required(document.querySelector("table"), "report table");
    return Array.from(table.querySelectorAll("tbody tr:first-child td"), (cell) =>
        cell.classList.contains("numeric"),
    );
}
