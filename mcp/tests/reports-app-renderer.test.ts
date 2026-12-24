/// <reference lib="dom" />

import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import type { ClockifyApi } from "@apet97/clockify115-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { WeeklyView } from "../src/apps/report-app/model-types.js";
import { isReportsAppModel } from "../src/apps/report-app/model-validation.js";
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

function recording(file: string) {
    const path = [file, `../${file}`].find((candidate) => existsSync(candidate));
    return JSON.parse(readFileSync(path!, "utf8")) as { rows: Array<{ response: object }> };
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
    const page = { ...RANGE, page: 1, pageSize: 50 };
    const total = {
        totalAmount: 120001,
        amounts: [{ type: "EARNED" as const, value: 120001, amountByCurrency: [{ currency: "CAD", amount: 120001 }] }],
    };
    it.each([
        ["summary", () => normalizeSummaryReport({ totals: [total], groupOne: [{ amount: 120001 }] }, { ...RANGE, groups: ["CLIENT"] })],
        ["detailed", () => normalizeDetailedReport({ totals: [total], timeentries: [{ description: "Work" }] }, page)],
        ["weekly", () => normalizeWeeklyReport({ totals: [total], groupOne: [{ name: "Team" }] }, { ...RANGE, group: "USER" })],
        ["expense", () => normalizeExpenseReport({ totals: { totalAmount: 120001 }, expenses: [{ ...{ currency: "CAD" }, amount: 120001 }] }, page)],
    ] as const)("renders %s amounts in major units with their currency", (kind, makeModel) => {
        const model = makeModel();
        expect(model).toMatchObject({ currency: "CAD" });
        expect(isReportsAppModel(model)).toBe(true);
        view.render(model);
        expect(document.querySelector("#totals")?.textContent).toContain("1,200.01\u00a0CAD");
        if (kind === "summary" || kind === "expense") {
            const metric = required(document.querySelector<HTMLSelectElement>("#metric"), "metric");
            metric.value = "amount";
            metric.dispatchEvent(new Event("change"));
            expect(document.querySelector("tbody")?.textContent).toContain("1,200.01\u00a0CAD");
            expect(document.querySelector(".chart-value")?.textContent).toBe("1,200.01\u00a0CAD");
            expect(document.querySelector(".chart-row")?.getAttribute("aria-label")).toContain("1,200.01\u00a0CAD");
            expect(Array.from(document.querySelectorAll("th")).map(th => th.textContent)).toContain("Amount");
        }
    });

    it("formats one cent, negative and large amounts at Clockify's hundredths scale", () => {
        const amounts = [1, -501, Number.MAX_SAFE_INTEGER];
        view.render(normalizeSummaryReport({ groupOne: amounts.map(amount => ({ currency: "JPY", amount })) },
            { ...RANGE, groups: ["PROJECT"] }));
        expect(Array.from(document.querySelectorAll("tbody tr td:last-child")).map(cell => cell.textContent))
            .toEqual(["0.01\u00a0JPY", "−5.01\u00a0JPY", "90,071,992,547,409.91\u00a0JPY"]);
    });

    it.each(["totalAmountByCurrency", "amountByCurrency"])("shows separate totals from %s and a bounded mixed-currency notice", source => {
        const codes = ["CAD", "USD", "EUR", "GBP", "CHF", "AUD"];
        const breakdown = codes.map((currency, i) => ({ currency, amount: 100 + i }));
        const data = { totals: [{ totalAmount: 615, amounts: [{ value: 615, ...(source === "amountByCurrency" && { amountByCurrency: breakdown }) }],
            ...(source === "totalAmountByCurrency" && { totalAmountByCurrency: breakdown }) }], groupOne: [{ currency: "CAD", amount: 1 }] };
        const model = normalizeSummaryReport(data, { ...RANGE, groups: ["CLIENT"] });
        expect(model).not.toHaveProperty("currency");
        view.render(model);
        const notice = document.querySelector("#notice")?.textContent;
        expect(notice).toMatch(/totals mix currencies/i);
        expect(notice).toContain("CAD, USD, EUR, GBP, CHF");
        expect(notice).not.toContain("AUD");
        expect(document.querySelector("tbody")?.textContent).toContain("0.01\u00a0CAD");
        const totals = document.querySelector("#totals")?.textContent;
        expect(totals).toContain("1.00\u00a0CAD");
        expect(totals).toContain("1.01\u00a0USD");
        expect(totals).not.toContain("615");
    });

    describe("a recorded report over USD 210.00 and EUR 160.00", () => {
        const { rows } = recording("spec/evidence/cassettes/elevation/reports-verify-20261213035909229.json");
        const cells = () => Array.from(document.querySelectorAll("tbody tr td:last-child")).map((cell) => cell.textContent);
        const chooseAmount = () => {
            const metric = required(document.querySelector<HTMLSelectElement>("#metric"), "metric");
            metric.value = "amount";
            metric.dispatchEvent(new Event("change"));
        };

        it("gives each project and person its own currency, and draws no chart of amounts", () => {
            const model = normalizeSummaryReport(rows[21]!.response as ClockifyApi.SummaryReportResponse, { ...RANGE, groups: ["PROJECT", "USER"] });
            expect(isReportsAppModel(model)).toBe(true);
            view.render(model);
            expect(cells()).toEqual(["210.00\u00a0USD", "210.00\u00a0USD", "160.00\u00a0EUR", "160.00\u00a0EUR"]);
            expect(document.querySelectorAll(".chart-row")).toHaveLength(2);
            chooseAmount();
            expect(document.querySelector(".chart")).toBeNull();
        });

        it("never gives the sum of two currencies as the amount of a person or a day", () => {
            const model = normalizeWeeklyReport(rows[25]!.response as ClockifyApi.WeeklyReportResponse, { ...RANGE, dateRangeStart: "2026-11-29T00:00:00.000Z", group: "USER" });
            expect(isReportsAppModel(model)).toBe(true);
            const both = [{ currency: "EUR", value: 16_000 }, { currency: "USD", value: 21_000 }];
            const { rows: [person], days } = model.view as WeeklyView;
            expect(person).toMatchObject({ amount: null, amounts: both });
            expect(days[2]).toMatchObject({ amount: null, amounts: [{ currency: "USD", value: 12_000 }, { currency: "EUR", value: 4000 }] });
            expect(days[3]).toMatchObject({ amount: 9000, currency: "USD" });
            expect(days[4]).toMatchObject({ amount: 12_000, currency: "EUR" });
            expect(JSON.stringify(model)).not.toContain("37000");
        });

        it("shows both amounts of a person, above the amount of each project", () => {
            const [person] = (rows[25]!.response as ClockifyApi.SummaryReportResponse).groupOne!;
            view.render(normalizeSummaryReport({ ...rows[21]!.response, groupOne: [person!] }, { ...RANGE, groups: ["USER"] }));
            expect(cells()).toEqual(["160.00\u00a0EUR + 210.00\u00a0USD", "210.00\u00a0USD", "160.00\u00a0EUR"]);
        });
    });

    it("indents a subgroup with a space that a browser keeps at the start of a cell", () => {
        view.render(normalizeSummaryReport(
            { groupOne: [{ name: "Website", children: [{ name: "Ada", children: [{ name: "Design" }] }] }, { name: "Shop" }] },
            { ...RANGE, groups: ["PROJECT", "USER", "TASK"] },
        ));
        // CSS removes ASCII white space at the start of a line and keeps every other space.
        const levels = Array.from(document.querySelectorAll("tbody tr td:first-child"), (cell) =>
            /^\s*/u.exec(cell.textContent.replace(/^[ \t\n\r\f]+/u, ""))?.[0].length);
        expect(levels).toEqual([0, 1, 2, 0]);
    });

    it("does not call a report in one currency mixed because the workspace has a second currency", () => {
        const { rows } = recording("spec/evidence/role-rows/settings-one.json");
        expect(rows[154]!.response).toMatchObject({ totals: [{ numOfCurrencies: 2, totalAmountByCurrency: [{ currency: "USD" }] }] });
        const model = normalizeSummaryReport(rows[154]!.response as ClockifyApi.SummaryReportResponse, { ...RANGE, groups: ["PROJECT"] });
        expect(model).toMatchObject({ currency: "USD", warnings: [] });
        view.render(model);
        expect(document.querySelector("#totals")?.textContent).toContain("16,634.25\u00a0USD");
    });

    it("shows the seconds of a time, so that the rows add up to the total", () => {
        view.render(normalizeSummaryReport({ totals: [{ totalTime: 3644 }], groupOne: [{ duration: 3599 }, { duration: 45 }] },
            { ...RANGE, groups: ["PROJECT"] }));
        const times = Array.from(document.querySelectorAll("tbody tr td:nth-child(3)")).map((cell) => cell.textContent);
        expect(times).toEqual(["0:59:59", "0:00:45"]);
        expect(document.querySelector("#totals")?.textContent).toContain("1:00:44");
    });

    it("suppresses a mixed aggregate even when the expense total has a currency-shaped ID", () => {
        const totals = { _id: "CAD", numOfCurrencies: 2, totalAmount: 99999 };
        view.render(normalizeExpenseReport({ totals }, page));
        expect(document.querySelector("#notice")?.textContent).toMatch(/totals mix currencies/i);
        expect(document.querySelector("#totals")?.textContent).not.toContain("999.99");
    });

    it("keeps independently currency-labelled totals and omits their mixed aggregate", () => {
        const model = normalizeSummaryReport({ totals: [
            { currency: "EUR", totalAmount: 123 }, { currency: "CAD", totalAmount: 456 },
        ] }, { ...RANGE, groups: ["CLIENT"] });
        view.render(model);
        expect(document.querySelector("#notice")?.textContent).toContain("EUR, CAD");
        expect(document.querySelector("#totals")?.textContent).toContain("1.23\u00a0EUR");
        expect(document.querySelector("#totals")?.textContent).toContain("4.56\u00a0CAD");
    });

    it("keeps a differently denominated expense row out of the total's currency", () => {
        const expenses = [{ currency: "USD", amount: 700 }];
        const totals = { totalAmount: 500, totalAmountByCurrency: [{ currency: "CAD", amount: 500 }] };
        const model = normalizeExpenseReport({ expenses, totals }, page);
        view.render(model);
        expect(document.querySelector("#notice")?.textContent).toContain("CAD, USD");
        expect(document.querySelector("tbody")?.textContent).toContain("7.00\u00a0USD");
        expect(document.querySelector("#totals")?.textContent).toContain("5.00\u00a0CAD");
    });

    it("requires a shared row currency, including nested groups, before labelling fallback amounts", () => {
        const build = (child: { currency?: string }) => normalizeSummaryReport({
            groupOne: [{ amount: 400, currency: "CAD", children: [{ amount: 100, ...child }] }],
        }, { ...RANGE, groups: ["CLIENT", "PROJECT"] });
        view.render(build({ currency: "USD" }));
        expect(document.querySelector("#notice")?.textContent).toContain("CAD, USD");
        expect(build({})).not.toHaveProperty("currency");
        const legacy = build({});
        expect(isReportsAppModel(legacy)).toBe(true);
        view.render(legacy);
        expect(document.querySelector("tbody")?.textContent).toContain("400 cents");
        for (const currency of ["cad", "EURO", 42]) expect(isReportsAppModel({ ...legacy, currency })).toBe(false);
    });

    it("renders only the current summary, with accessible bars and escaped external strings", () => {
        const malicious = '<img id="injected" src=x onerror=alert(1)>';
        const model = normalizeSummaryReport(
            {
                groupOne: [{ _id: "one", name: malicious, duration: 3_600 }],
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

    it("selects the largest groups and sums Other independently for each metric", () => {
        const groupOne = Array.from({ length: 14 }, (_, i) => ({
            name: `Job ${i}`, duration: i * 60, amount: 20 - i,
        }));
        view.render(normalizeSummaryReport({ groupOne }, { ...RANGE, groups: ["PROJECT"] }));
        const labels = () => Array.from(document.querySelectorAll(".chart-label"), (el) => el.textContent);
        expect(labels()).toEqual([...groupOne.slice(2).reverse().map((group) => group.name), "Other"]);
        expect(document.querySelector("figcaption")?.textContent).toBe("Top group time");
        expect(document.querySelector(".chart-row:last-child")?.getAttribute("aria-label")).toBe("Other: 0:01");
        const metric = required(document.querySelector<HTMLSelectElement>("#metric"), "metric");
        metric.value = "amount";
        metric.dispatchEvent(new Event("change"));
        expect(labels()).toEqual([...groupOne.slice(0, 12).map((group) => group.name), "Other"]);
        expect(document.querySelector("figcaption")?.textContent).toBe("Top group amounts");
        expect(document.querySelector(".chart-row:last-child")?.getAttribute("aria-label")).toBe("Other: 15 cents");
    });

    it.each([
        ["2026-11-01", "2026-11-30", undefined, "30 days"],
        ["2026-02-01", "2026-02-01", undefined, "1 day"],
        ["2026-10-31", "2026-11-02", "Europe/Belgrade", "Europe/Belgrade"],
    ] as const)("labels the %s to %s ruler once and hides its plain marks", (start, end, zone, middle) => {
        view.render(normalizeSummaryReport({}, {
            dateRangeStart: start, dateRangeEnd: end, groups: ["PROJECT"], ...(zone && { timeZone: zone }),
        }));
        const ruler = required(document.querySelector("#ruler"), "ruler");
        expect(ruler.getAttribute("aria-label")).toContain(start === end ? start : `${start} to ${end}`);
        expect(Array.from(ruler.children, (tick) => tick.textContent)).toEqual([start, "", "", middle, "", "", end]);
        const marks = Array.from(ruler.children).filter((tick) => tick.textContent === "");
        expect(marks).toHaveLength(4);
        expect(marks.every((tick) => tick.getAttribute("aria-hidden") === "true")).toBe(true);
    });

    it("keeps the wire instant and separates date and clock in running and completed rows", async () => {
        const start = "2026-11-10T09:00:00Z";
        const later = "2026-11-10T10:00:23.125Z";
        view.render(normalizeDetailedReport({ timeEntries: [
            { timeInterval: { start } }, { timeInterval: { start: later, end: later } },
        ] }, { dateRangeStart: RANGE.dateRangeStart, dateRangeEnd: RANGE.dateRangeEnd, page: 1, pageSize: 50 }));
        const times = Array.from(document.querySelectorAll("tbody time"));
        expect(times.map((el) => el.getAttribute("datetime"))).toEqual([start, later]);
        expect(times.map((el) => Array.from(el.children).map((part) => part.textContent))).toEqual([
            ["2026-11-10", "09:00"], ["2026-11-10", "10:00:23.125"],
        ]);
        expect(document.body.textContent?.match(/UTC/gu)).toHaveLength(1);
        expect(document.body.textContent).toContain("Running");
        const style = document.createElement("style");
        style.textContent = await readFile(resolve(TEMPLATE_PATH, "../widget.css"), "utf8");
        document.head.append(style);
        for (const part of Array.from(document.querySelectorAll("tbody time > *"))) {
            expect(getComputedStyle(part).whiteSpace).toBe("nowrap");
        }
    });

    it("uses the named report zone across midnight and leaves offsetless clock times local", () => {
        const startTime = "2026-08-03T23:15:00Z";
        view.render(normalizeAttendanceReport({ entities: [{ date: "2026-08-04T00:00:00.000Z", startTime, endTime: "09:05" }] },
            { ...RANGE, page: 1, pageSize: 50 }));
        const times = Array.from(document.querySelectorAll("tbody time"));
        expect(times.map((el) => el.getAttribute("datetime"))).toEqual(["2026-08-04", startTime, "09:05"]);
        expect(times.map((el) => el.textContent)).toEqual(["2026-08-04", "2026-08-04 01:15", "09:05"]);
        expect(document.body.textContent?.match(/Europe\/Belgrade/gu)).toHaveLength(1);
    });

    it("retains the supplied start and offset when there is no requested zone", () => {
        const start = "2026-08-03T23:15:00-04:00";
        view.render(normalizeDetailedReport({ timeEntries: [{ timeInterval: { start } }] }, {
            dateRangeStart: RANGE.dateRangeStart, dateRangeEnd: RANGE.dateRangeEnd, page: 1, pageSize: 50,
        }));
        const time = required(document.querySelector("tbody time"), "start");
        expect(time.getAttribute("datetime")).toBe(start);
        expect(time.textContent).toBe("2026-08-03 23:15");
        expect(document.body.textContent?.match(/-04:00/gu)).toHaveLength(1);
    });

    const attendanceRow = (report: object, day: string, zone?: string) => {
        view.render(normalizeAttendanceReport(report as ClockifyApi.AttendanceReportResponse, {
            dateRangeStart: "2018-10-01T00:00:00Z", dateRangeEnd: "2018-10-14T23:59:59Z", page: 1, pageSize: 50, ...(zone && { timeZone: zone }),
        }));
        const rows = Array.from(document.querySelectorAll("tbody tr"), (row) => Array.from(row.children, (cell) => cell.textContent));
        return rows.find(([date]) => date === day);
    };

    it.each([
        [21, "UTC", "2018-10-05", "22:30 – 23:30"],
        [22, "Europe/Belgrade", "2018-10-06", "00:30 – 01:30"],
        [23, "America/New_York", "2018-10-05", "18:30 – 19:30"],
        [23, undefined, "2018-10-05", "18:30 – 19:30"],
    ] as const)("shows the day and the clock times of recorded attendance row %i in zone %s", (row, zone, day, times) => {
        const { response } = recording("spec/evidence/recordings/live-attendance-more.json").rows[row]!;
        const cells = attendanceRow(response, day, zone);
        expect(cells?.[2]).toBe(times);
        const days = Array.from({ length: 14 }, (_, index) => `2018-10-${String(14 - index).padStart(2, "0")}`);
        expect(Array.from(document.querySelectorAll("tbody tr td:first-child"), (cell) => cell.textContent)).toEqual(days);
    });

    it("names the day of an end after midnight", () => {
        const entities = [{ date: "2018-11-22T00:00:00.000Z", zonedStart: "2018-11-22T08:00:00", zonedEnd: "2018-11-23T01:00:00" }];
        expect(attendanceRow({ entities }, "2018-11-22", "Europe/Belgrade")?.[2]).toBe("08:00 – 2018-11-23 01:00");
    });

    it.each(["America/New_York", "Europe/Belgrade", undefined])("shows an expense on its stored UTC day in zone %s", (timeZone) => {
        // Clockify's report over 2098-03-18 has the expense of 23:30Z, and the report over 2098-03-19 does not, in Europe/Belgrade too.
        view.render(normalizeExpenseReport({ expenses: [{ date: "2098-03-18T23:30:00Z" }, { date: "2018-06-12T00:00:00Z" }] }, {
            dateRangeStart: "2018-06-01T00:00:00Z", dateRangeEnd: "2018-06-30T23:59:59Z", page: 1, pageSize: 50, ...(timeZone && { timeZone }),
        }));
        expect(Array.from(document.querySelectorAll("tbody td:first-child"), (cell) => cell.textContent)).toEqual(["2098-03-18", "2018-06-12"]);
        expect(document.querySelector("caption")?.textContent).toBe("Report rows");
    });

    it("keeps weekly fallback day keys out of the ruler and column headings", () => {
        view.render(normalizeWeeklyReport({ groupOne: [{ name: "Ada" }] }, {
            dateRangeStart: "2026-02-30", dateRangeEnd: "2026-03-09", group: "USER",
        }));
        expect(document.body.textContent).not.toMatch(/day-\d/iu);
        expect(document.querySelector("#ruler")?.textContent).toContain("Weekly dates unavailable");
        expect(document.querySelectorAll("th")[1]?.textContent).toBe("Day 1");
    });

    it("identifies the attendance chart's current page and work-time ranking", () => {
        const entities = Array.from({ length: 13 }, (_, i) => ({
            userName: `Person ${i}`, totalDuration: i * 60, overtime: 13 - i,
        }));
        view.render(normalizeAttendanceReport({ entities }, { ...RANGE, page: 2, pageSize: 50 }));
        expect(document.querySelector("figcaption")?.textContent).toBe("Work and overtime for top people by work time on this page");
        expect(document.querySelector(".chart-label")?.textContent).toBe("Person 12");
        expect(document.querySelectorAll(".chart-label")).toHaveLength(12);
    });

    const totalsShown = () => Object.fromEntries(Array.from(document.querySelectorAll("#totals .total"), (box) =>
        [box.querySelector(".total-label")?.textContent, box.querySelector(".total-value")?.textContent]));

    it("shows the time of the whole attendance report above page 1 of a recorded report over 56 rows", () => {
        const report = recording("spec/evidence/recordings/live-settings-entries.json").rows[137]!.response as ClockifyApi.AttendanceReportResponse;
        expect(report.entities).toHaveLength(50);
        expect(report.totals).toMatchObject({ totalDuration: 14_400, entriesCount: 56 });
        const model = normalizeAttendanceReport(report, page);
        expect(isReportsAppModel(JSON.parse(JSON.stringify(model)))).toBe(true);
        view.render(model);
        expect(totalsShown()).toEqual({ "Total time": "4:00", Overtime: "0:00" });
    });

    it("says nothing about omitted data above a complete page that has a later page", () => {
        const report = recording("spec/evidence/recordings/live-settings-entries.json").rows[137]!.response as ClockifyApi.AttendanceReportResponse;
        view.render(normalizeAttendanceReport(report, page));
        expect(document.querySelectorAll("tbody tr")).toHaveLength(50);
        expect(required(document.querySelector<HTMLButtonElement>("#next"), "next").disabled).toBe(false);
        expect(document.querySelector<HTMLElement>("#notice")).toMatchObject({ hidden: true, textContent: "" });
    });

    it.each([
        ["one object", (totals: object) => totals],
        ["a list with one object", (totals: object) => [totals]],
    ])("takes overtime and the number of rows from totals sent as %s", (_form, sent) => {
        const entities = Array.from({ length: 50 }, () => ({ userId: "u1", totalDuration: 3_600, overtime: 60 }));
        const last = { entities, totals: sent({ totalDuration: 360_000, overtime: 57_600, entriesCount: 100 }) } as ClockifyApi.AttendanceReportResponse;
        view.render(normalizeAttendanceReport(last, { ...page, page: 2 }));
        expect(totalsShown()).toEqual({ "Total time": "100:00", Overtime: "16:00" });
        expect(required(document.querySelector<HTMLButtonElement>("#next"), "next").disabled).toBe(true);
    });

    it("says that attendance sums cover one page when Clockify sends no totals", () => {
        view.render(normalizeAttendanceReport({ entities: [{ totalDuration: 3_600, overtime: 60 }] }, page));
        expect(totalsShown()).toEqual({ "Total time on this page": "1:00", "Overtime on this page": "0:01" });
    });

    it("labels summary group and report totals in the tool receipt's minor units", () => {
        view.render(normalizeSummaryReport({
            groupOne: [{ name: "Work", amount: 1299 }],
            totals: [{ amounts: [{ type: "EARNED", value: 1299 }] }],
        }, { ...RANGE, groups: ["PROJECT"] }));
        expect(document.querySelector("#totals")?.textContent).toContain("1,299 cents");
        expect(document.querySelector("tbody")?.textContent).toContain("1,299 cents");
    });

    it("does not draw an unknown (null) Other total as zero time", () => {
        const groupOne = Array.from({ length: 3_000 }, (_, index) => ({
            _id: `g${index}`,
            name: `G${index}`,
            duration: 3_600,
            amount: 10,
        }));
        const model = normalizeSummaryReport({ groupOne }, { ...RANGE, groups: ["PROJECT"] });
        if (model.view.kind !== "summary") throw new Error("Expected summary view");
        expect(model.view.chart.at(-1)).toMatchObject({ label: "Other", durationSeconds: null });
        view.render(model);
        const labels = Array.from(document.querySelectorAll("[aria-label]")).map((element) =>
            element.getAttribute("aria-label") ?? "",
        );
        expect(labels.some((label) => /Other: 0:00/u.test(label))).toBe(false);
        expect(labels.some((label) => /^G0: /u.test(label))).toBe(true);
        expect(document.querySelector("#notice")?.textContent).toContain("Charts rank the first 2,048 top-level groups");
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
        expect(document.querySelector("tbody time")?.getAttribute("datetime")).toBe("2026-08-03T09:00:00+02:00");
    });

    it("renders a weekly heatmap, people without time, and grouping as the only direct switch", () => {
        const model = normalizeWeeklyReport(
            {
                totalsByDay: Array.from({ length: 7 }, (_, index) => ({
                    date: `2026-08-${String(index + 3).padStart(2, "0")}`,
                    duration: index * 600,
                })),
                groupOne: [{ _id: "u1", name: "Ada", duration: 10_800 }],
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

        expect(Array.from(document.querySelectorAll("#ruler .ruler-tick")).map((tick) => tick.textContent)).toEqual([
            "2026-08-03", "2026-08-04", "2026-08-05", "2026-08-06", "2026-08-07", "2026-08-08", "2026-08-09",
        ]);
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

    it("labels expense rows and totals in cents and omits the chart when currency is unknown", () => {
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
                totals: { totalAmount: 12.5 },
            },
            { ...RANGE, page: 1, pageSize: 50 },
        );
        view.render(model);

        expect(document.querySelector("figure")).toBeNull();
        for (const selector of ["tbody", "#totals"]) {
            expect(document.querySelector(selector)?.textContent).toContain("12.5 cents");
        }
        expect(document.body.textContent).not.toContain("$");
        expect(document.body.textContent).not.toContain("receipt.pdf");
        expect(document.querySelectorAll("a")).toHaveLength(0);
    });

    it("marks only metadata-declared numeric table columns", () => {
        const summary = normalizeSummaryReport(
            { groupOne: [{ _id: "summary", name: "Summary", duration: 3_600, amount: 12.5 }] },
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
            { groupOne: [{ _id: "one", name: "Stale", duration: 1 }] },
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
