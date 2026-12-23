/// <reference lib="dom" />

import type {
    ReportsAppModelV1,
    ReportsAppView,
    RowMoney,
    WeeklyRow,
} from "./model-types.js";

export type ReportsMessageIntent = "dates" | "filters" | "share" | "switch";

export interface ReportsLedgerActions {
    changePage: (delta: -1 | 1) => void;
    changeWeeklyGroup: (group: "USER" | "PROJECT") => void;
    refresh: () => void;
    requestFullscreen: () => void;
    sendMessage: (intent: ReportsMessageIntent) => void;
}

interface ReportsHostContext {
    theme?: "dark" | "light";
    availableDisplayModes?: string[];
    safeAreaInsets?: { top: number; right: number; bottom: number; left: number };
}

interface TableCell {
    text: string | Node;
    color?: string;
    heat?: number;
    numeric?: boolean;
}

interface BarDatum {
    label: string;
    value: number;
    secondary?: number;
}

const SHOWN_UNLABELED_AMOUNTS = 3;
const MAX_INDENT_DEPTH = 3;
/** An em space: CSS removes ordinary spaces at the start of a cell. */
const INDENT = "\u2003";
const TITLES: Record<ReportsAppModelV1["kind"], string> = {
    summary: "Summary ledger",
    detailed: "Detailed time ledger",
    weekly: "Weekly timesheet strip",
    attendance: "Attendance ledger",
    expense: "Expense ledger",
};

export type ReportsViewState =
    | { readonly kind: "empty" }
    | {
          readonly kind: "fallback";
          readonly isError: boolean;
          readonly message: string | undefined;
      }
    | {
          readonly kind: "ready";
          readonly model: ReportsAppModelV1;
          readonly search: string;
          readonly metric: "amount" | "duration";
      }
    | {
          readonly kind: "refreshing";
          readonly model: ReportsAppModelV1;
          readonly search: string;
          readonly metric: "amount" | "duration";
      };

export class ReportsLedgerView {
    readonly #document: Document;
    readonly #actions: ReportsLedgerActions;
    readonly #elements: ReturnType<typeof collectElements>;
    #state: ReportsViewState = { kind: "empty" };

    constructor(document: Document, actions: ReportsLedgerActions) {
        this.#document = document;
        this.#actions = actions;
        this.#elements = collectElements(document);
        this.#wireControls();
    }

    get state(): ReportsViewState {
        return this.#state;
    }

    render(model: ReportsAppModelV1): void {
        this.#state = {
            kind: "ready",
            model,
            search: "",
            metric: "duration",
        };
        this.#elements.search.value = "";
        this.#elements.metric.value = "duration";
        this.#elements.app.setAttribute("aria-busy", "false");
        this.#elements.refresh.disabled = false;
        this.#elements.title.textContent = TITLES[model.kind];
        for (const button of this.#elements.modelActions) button.hidden = false;
        this.#renderRuler(model);
        this.#renderTotals(model);
        this.#renderNotice(model);
        this.#renderControls(model);
        this.#renderSurface();
        this.#renderPaging();
    }

    /** `failure` says why the loaded report was not replaced. */
    setBusy(busy: boolean, failure?: string): void {
        if (this.#state.kind === "ready" && busy) {
            this.#state = { ...this.#state, kind: "refreshing" };
        } else if (this.#state.kind === "refreshing" && !busy) {
            this.#state = { ...this.#state, kind: "ready" };
            this.#renderNotice(this.#state.model, failure);
            this.#renderControls(this.#state.model);
        }
        const activeBusy = this.#state.kind === "refreshing";
        this.#elements.app.setAttribute("aria-busy", String(activeBusy));
        this.#elements.refresh.disabled = activeBusy;
        this.#renderPaging();
    }

    showTransient(message: string): void {
        this.#elements.notice.hidden = false;
        this.#elements.notice.textContent = message;
    }

    showFallback(isError: boolean, message?: string): void {
        this.#state = { kind: "fallback", isError, message };
        this.#elements.app.setAttribute("aria-busy", "false");
        this.#elements.refresh.disabled = false;
        this.#elements.title.textContent = isError
            ? "Report could not be loaded"
            : "Report data is available";
        this.#elements.ruler.replaceChildren();
        this.#elements.ruler.removeAttribute("aria-label");
        this.#elements.totals.replaceChildren();
        this.#elements.toolbar.hidden = true;
        this.#elements.paging.hidden = true;
        for (const button of this.#elements.modelActions) button.hidden = true;
        this.#elements.notice.hidden = false;
        this.#elements.notice.textContent = isError
            ? message || "See the tool error and recovery hint in the conversation."
            : "The bounded interactive model is unavailable. The structured report remains in the tool result.";
        this.#elements.surface.replaceChildren();
    }

    applyHostContext(context: ReportsHostContext | undefined): void {
        const root = this.#document.documentElement;
        root.dataset.theme = context?.theme === "dark" ? "dark" : "light";
        const safe = context?.safeAreaInsets;
        root.style.setProperty("--safe-top", `${safe?.top ?? 0}px`);
        root.style.setProperty("--safe-right", `${safe?.right ?? 0}px`);
        root.style.setProperty("--safe-bottom", `${safe?.bottom ?? 0}px`);
        root.style.setProperty("--safe-left", `${safe?.left ?? 0}px`);
        this.#elements.expand.hidden = !context?.availableDisplayModes?.includes("fullscreen");
    }

    #wireControls(): void {
        const elements = this.#elements;
        elements.search.addEventListener("input", () => {
            if (this.#state.kind !== "ready" && this.#state.kind !== "refreshing") return;
            this.#state = {
                ...this.#state,
                search: elements.search.value.trim().toLocaleLowerCase(),
            };
            this.#renderSurface();
        });
        elements.metric.addEventListener("change", () => {
            if (this.#state.kind !== "ready" && this.#state.kind !== "refreshing") return;
            this.#state = {
                ...this.#state,
                metric: elements.metric.value === "amount" ? "amount" : "duration",
            };
            this.#renderSurface();
        });
        elements.weeklyGroup.addEventListener("change", () => {
            const group = elements.weeklyGroup.value === "PROJECT" ? "PROJECT" : "USER";
            this.#actions.changeWeeklyGroup(group);
        });
        elements.previous.addEventListener("click", () => {
            this.#actions.changePage(-1);
        });
        elements.next.addEventListener("click", () => {
            this.#actions.changePage(1);
        });
        elements.refresh.addEventListener("click", () => {
            this.#actions.refresh();
        });
        elements.changeDates.addEventListener("click", () => {
            this.#actions.sendMessage("dates");
        });
        elements.filters.addEventListener("click", () => {
            this.#actions.sendMessage("filters");
        });
        elements.switchReport.addEventListener("click", () => {
            this.#actions.sendMessage("switch");
        });
        elements.share.addEventListener("click", () => {
            this.#actions.sendMessage("share");
        });
        elements.expand.addEventListener("click", () => {
            this.#actions.requestFullscreen();
        });
    }

    #activeModelState(): Extract<ReportsViewState, { kind: "ready" | "refreshing" }> | undefined {
        return this.#state.kind === "ready" || this.#state.kind === "refreshing"
            ? this.#state
            : undefined;
    }

    #renderRuler(model: ReportsAppModelV1): void {
        const { ruler } = this.#elements;
        const weekly = model.kind === "weekly" ? model.view.days.map((day) => day.date) : undefined;
        if (weekly?.some((day) => day.startsWith("day-"))) {
            ruler.textContent = "Weekly dates unavailable";
            ruler.setAttribute("aria-label", "Weekly dates unavailable");
            return;
        }
        const start = weekly?.[0] ?? datePart(model.query.dateRangeStart);
        const end = weekly?.at(-1) ?? datePart(model.query.dateRangeEnd);
        const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
        const count = Number.isInteger(days) && days > 0 ? `${days} ${days === 1 ? "day" : "days"}` : "";
        const middle = model.query.timeZone || count;
        const labels = weekly ?? [start, "", "", middle, "", "", end];
        const range = start === end ? start : `${start} to ${end}`;
        ruler.setAttribute("aria-label", [range, middle].filter(Boolean).join(", "));
        ruler.replaceChildren(...labels.map((label) => {
            const tick = node(this.#document, "span", "ruler-tick", label);
            if (!weekly) tick.setAttribute("aria-hidden", "true");
            return tick;
        }));
    }

    #renderTotals(model: ReportsAppModelV1): void {
        const items: Array<[string, string]> = [];
        if (model.totals.durationSeconds !== null) {
            items.push(["Total time", duration(model.totals.durationSeconds)]);
        }
        if (model.totals.billableSeconds !== null) {
            items.push(["Billable", duration(model.totals.billableSeconds)]);
        }
        if (model.totals.entriesCount !== null) {
            items.push(["Entries", number(model.totals.entriesCount)]);
        }
        for (const amount of model.totals.amounts.filter((amount, index) => amount.currency || index < SHOWN_UNLABELED_AMOUNTS)) {
            items.push([amount.type, formatAmount(amount.value, amount.currency ?? model.currency)]);
        }
        if (model.kind === "attendance") {
            const { overtimeSeconds } = model.totals;
            const { aggregates } = model.view;
            if (model.totals.durationSeconds === null) items.push(["Total time on this page", duration(aggregates.workSeconds)]);
            items.push(typeof overtimeSeconds === "number"
                ? ["Overtime", duration(overtimeSeconds)]
                : ["Overtime on this page", duration(aggregates.overtimeSeconds)]);
        }
        if (items.length === 0) items.push(["Result", "No totals"]);
        this.#elements.totals.replaceChildren(
            ...items.map(([label, value]) => {
                const box = node(this.#document, "div", "total");
                box.append(
                    node(this.#document, "div", "total-label", label),
                    node(this.#document, "div", "total-value", value),
                );
                return box;
            }),
        );
    }

    #renderNotice(model: ReportsAppModelV1, failure?: string): void {
        const messages = [...model.warnings];
        if (model.limits.omitted !== null && model.limits.omitted > 0) {
            messages.push(`${number(model.limits.omitted)} rows omitted from this bounded app view.`);
        }
        if (failure) messages.unshift(failure);
        this.#elements.notice.hidden = messages.length === 0;
        this.#elements.notice.textContent = messages.join(" ");
    }

    #renderControls(model: ReportsAppModelV1): void {
        this.#elements.toolbar.hidden = false;
        this.#elements.metricField.hidden = model.kind !== "summary";
        this.#elements.weeklyGroupField.hidden = model.kind !== "weekly";
        if (model.kind === "weekly") this.#elements.weeklyGroup.value = model.view.group;
    }

    #renderSurface(): void {
        const current = this.#activeModelState();
        if (!current) return;
        const { model, search, metric } = current;
        let surface: HTMLElement;
        switch (model.kind) {
            case "summary":
                surface = this.#renderSummary(model, search, metric);
                break;
            case "detailed":
                surface = this.#renderDetailed(model, search);
                break;
            case "weekly":
                surface = this.#renderWeekly(model, search);
                break;
            case "attendance":
                surface = this.#renderAttendance(model, search);
                break;
            case "expense":
                surface = this.#renderExpense(model, search);
                break;
        }
        this.#elements.surface.replaceChildren(surface);
    }

    #renderSummary(
        model: ReportsAppModelV1 & { view: Extract<ReportsAppView, { kind: "summary" }> },
        search: string,
        metric: "amount" | "duration",
    ): HTMLElement {
        const rows = filtered(model.view.rows, search, (row) =>
            `${row.path.join(" ")} ${row.clientName ?? ""}`,
        );
        if (rows.length === 0) return emptyState(this.#document, search);
        const amountMetric = metric === "amount";
        const cohort = amountMetric ? model.view.amountChart ?? model.view.chart : model.view.chart;
        const amountTitle = model.view.amountChart ? "Top group amounts" : "Amounts for saved chart groups";
        const chartRows = cohort.flatMap((row) => {
            const value = amountMetric ? row.amount : row.durationSeconds;
            return value === null ? [] : [{ label: row.label, value }];
        });
        const container = node(this.#document, "div", "report-stack");
        if (chartRows.length > 0) container.append(
            barChart(
                this.#document,
                amountMetric ? amountTitle : "Top group time",
                chartRows,
                amountMetric ? value => formatAmount(value, model.currency) : duration,
            ),
        );
        container.append(
            table(
                this.#document,
                ["Group", "Client", "Time", "Amount"],
                rows.map((row) => [
                    { text: `${INDENT.repeat(Math.min(row.depth, MAX_INDENT_DEPTH))}${row.label}` },
                    { text: row.clientName ?? "—" },
                    numericCell(nullableDuration(row.durationSeconds)),
                    numericCell(rowAmount(row, model.currency)),
                ]),
            ),
        );
        return container;
    }

    #renderDetailed(
        model: ReportsAppModelV1 & { view: Extract<ReportsAppView, { kind: "detailed" }> },
        search: string,
    ): HTMLElement {
        const rows = filtered(model.view.rows, search, (row) =>
            [
                row.description,
                row.user.name,
                row.user.email,
                row.client.name,
                row.project.name,
                row.task.name,
                ...row.tags.map((tag) => tag.name),
            ].join(" "),
        );
        const times = reportTimes(this.#document, model.query.timeZone, rows.map((row) => row.start));
        return rows.length === 0
            ? emptyState(this.#document, search)
            : table(
                  this.#document,
                  ["Start", "Description", "Person", "Project / task", "Time", "State"],
                  rows.map((row) => [
                      times.cell(row.start),
                      { text: row.description || "(no description)" },
                      { text: row.user.name || row.user.email || "—" },
                      {
                          text:
                              [row.project.name, row.task.name].filter(Boolean).join(" / ") || "—",
                          ...colorProperty(row.project.color),
                      },
                      numericCell(nullableDuration(row.durationSeconds)),
                      {
                          text: row.running
                              ? "Running"
                              : row.billable === true
                                ? "Billable"
                                : "Recorded",
                      },
                  ]),
                  times.caption,
              );
    }

    #renderWeekly(
        model: ReportsAppModelV1 & { view: Extract<ReportsAppView, { kind: "weekly" }> },
        search: string,
    ): HTMLElement {
        const rows = filtered(
            model.view.rows,
            search,
            (row) => `${row.label} ${row.clientName ?? ""}`,
        );
        const usersWithoutTime = filtered(
            model.view.usersWithoutTime,
            search,
            (user) => `${user.name} ${user.email}`,
        );
        if (rows.length === 0 && usersWithoutTime.length === 0) {
            return emptyState(this.#document, search);
        }
        const container = node(this.#document, "div", "report-stack");
        if (rows.length > 0) {
            container.append(
                weeklyTable(
                    this.#document,
                    model.view.days.map((day) => day.date),
                    rows,
                    model.view.group,
                ),
            );
        }
        if (usersWithoutTime.length > 0) {
            container.append(
                table(
                    this.#document,
                    ["Person", "Email"],
                    usersWithoutTime.map((user) => [
                        { text: user.name || user.email || "Unknown person" },
                        { text: user.email || "—" },
                    ]),
                    "People without recorded time",
                ),
            );
        }
        return container;
    }

    #renderAttendance(
        model: ReportsAppModelV1 & { view: Extract<ReportsAppView, { kind: "attendance" }> },
        search: string,
    ): HTMLElement {
        const rows = filtered(
            model.view.rows,
            search,
            (row) => `${row.userName} ${row.date ?? ""}`,
        );
        if (rows.length === 0) return emptyState(this.#document, search);
        const times = reportTimes(this.#document, model.query.timeZone,
            rows.flatMap((row) => [dayOf(row.date), row.startTime, row.endTime]));
        const container = node(this.#document, "div", "report-stack");
        container.append(
            barChart(
                this.#document,
                "Work and overtime for top people by work time on this page",
                model.view.chart.map((row) => ({
                    label: row.label,
                    value: row.workSeconds,
                    secondary: row.overtimeSeconds,
                })),
                duration,
            ),
            table(
                this.#document,
                ["Date", "Person", "Start–end", "Work", "Break", "Overtime", "Time off", "State"],
                rows.map((row) => [
                    times.cell(dayOf(row.date)),
                    { text: row.userName },
                    times.cell(clockOn(row.date, row.startTime), clockOn(row.date, row.endTime)),
                    numericCell(nullableDuration(row.workSeconds)),
                    numericCell(nullableDuration(row.breakSeconds)),
                    numericCell(nullableDuration(row.overtimeSeconds)),
                    numericCell(nullableDuration(row.timeOffSeconds)),
                    { text: row.running ? "Running" : "Complete" },
                ]),
                times.caption,
            ),
        );
        return container;
    }

    #renderExpense(
        model: ReportsAppModelV1 & { view: Extract<ReportsAppView, { kind: "expense" }> },
        search: string,
    ): HTMLElement {
        const rows = filtered(model.view.rows, search, (row) =>
            [row.userName, row.projectName, row.categoryName, row.notes].join(" "),
        );
        if (rows.length === 0) return emptyState(this.#document, search);
        const times = reportTimes(this.#document, model.query.timeZone, rows.map((row) => dayOf(row.date)));
        const container = node(this.#document, "div", "report-stack");
        if (model.view.chart.length) {
            container.append(barChart(
                this.#document,
                "Current page amount by category",
                model.view.chart.map((row) => ({ label: row.label, value: row.amount })),
                value => formatAmount(value, model.currency),
            ));
        }
        container.append(
            table(
                this.#document,
                ["Date", "Category", "Project / person", "Note", "Quantity", "Amount", "State"],
                rows.map((row) => [
                    times.cell(dayOf(row.date)),
                    { text: row.categoryName },
                    {
                        text: [row.projectName, row.userName].filter(Boolean).join(" / ") || "—",
                        ...colorProperty(row.projectColor),
                    },
                    { text: row.notes || "—" },
                    {
                        text:
                            row.quantity === null
                                ? "—"
                                : `${number(row.quantity)}${row.categoryUnit ? ` ${row.categoryUnit}` : ""}`,
                        numeric: true,
                    },
                    numericCell(rowAmount(row, model.currency)),
                    {
                        text: row.invoiced
                            ? "Invoiced"
                            : row.billable === true
                              ? "Billable"
                              : "Recorded",
                    },
                ]),
                times.caption,
            ),
        );
        return container;
    }

    #renderPaging(): void {
        const current = this.#activeModelState();
        const view = current?.model.view;
        const paging = view && "paging" in view ? view.paging : undefined;
        this.#elements.paging.hidden = paging === undefined;
        if (!paging) return;
        const busy = current?.kind === "refreshing";
        this.#elements.pageLabel.textContent = `Page ${number(paging.page)} · ${number(paging.returned)} returned`;
        this.#elements.previous.disabled = busy || paging.page <= 1;
        this.#elements.next.disabled = busy || !paging.mayHaveNext;
    }
}

export function safeProjectColor(value: string | null): string | null {
    return value !== null && /^#[0-9a-f]{6}$/iu.test(value) ? value : null;
}

function colorProperty(value: string | null): Pick<TableCell, "color"> | Record<string, never> {
    const color = safeProjectColor(value);
    return color === null ? {} : { color };
}

function collectElements(document: Document) {
    const element = (id: string): HTMLElement => required(document.querySelector<HTMLElement>(`#${id}`), id);
    const button = (id: string): HTMLButtonElement => required(document.querySelector<HTMLButtonElement>(`#${id}`), id);
    return {
        app: element("app"),
        title: element("title"),
        ruler: element("ruler"),
        totals: element("totals"),
        toolbar: element("toolbar"),
        search: required(document.querySelector<HTMLInputElement>("#search"), "search"),
        metricField: element("metric-field"),
        metric: required(document.querySelector<HTMLSelectElement>("#metric"), "metric"),
        weeklyGroupField: element("weekly-group-field"),
        weeklyGroup: required(
            document.querySelector<HTMLSelectElement>("#weekly-group"),
            "weekly-group",
        ),
        notice: element("notice"),
        surface: element("surface"),
        paging: element("paging"),
        previous: button("previous"),
        next: button("next"),
        pageLabel: element("page-label"),
        refresh: button("refresh"),
        changeDates: button("change-dates"),
        filters: button("filters"),
        switchReport: button("switch-report"),
        share: button("share"),
        expand: button("expand"),
        modelActions: [
            button("refresh"),
            button("change-dates"),
            button("filters"),
            button("switch-report"),
            button("share"),
        ],
    };
}

function required<T>(value: T | null, name: string): T {
    if (value === null) throw new Error(`Reports App template is missing #${name}.`);
    return value;
}

function table(
    document: Document,
    headings: string[],
    rows: TableCell[][],
    visibleCaption?: string,
): HTMLElement {
    const wrap = node(document, "div", "table-wrap");
    const tableElement = document.createElement("table");
    const caption = document.createElement("caption");
    caption.textContent = visibleCaption ?? "Report rows";
    caption.className = visibleCaption === undefined ? "visually-hidden" : "chart-title";
    const head = document.createElement("thead");
    const headRow = document.createElement("tr");
    for (const heading of headings) {
        const cell = document.createElement("th");
        cell.scope = "col";
        cell.textContent = heading;
        headRow.append(cell);
    }
    head.append(headRow);
    const body = document.createElement("tbody");
    for (const values of rows) {
        const row = document.createElement("tr");
        values.forEach((value) => {
            row.append(tableCell(document, value));
        });
        body.append(row);
    }
    tableElement.append(caption, head, body);
    wrap.append(tableElement);
    return wrap;
}

function tableCell(document: Document, value: TableCell): HTMLTableCellElement {
    const cell = document.createElement("td");
    if (value.numeric === true) cell.className = "numeric";
    if (value.color !== undefined) {
        const swatch = node(document, "span", "project-swatch");
        swatch.style.backgroundColor = value.color;
        swatch.setAttribute("aria-hidden", "true");
        cell.append(swatch);
    }
    cell.append(value.text);
    if (value.heat !== undefined) {
        cell.classList.add("heat");
        cell.style.setProperty("--heat", String(Math.max(0, Math.min(1, value.heat))));
    }
    return cell;
}

function numericCell(text: string): TableCell {
    return { text, numeric: true };
}

function weeklyTable(
    document: Document,
    dates: string[],
    rows: WeeklyRow[],
    group: "USER" | "PROJECT",
): HTMLElement {
    const max = Math.max(
        1,
        ...rows.flatMap((row) => row.days.map((day) => day.durationSeconds ?? 0)),
    );
    const headings = dates.map((day, index) =>
        day.startsWith("day-") ? `Day ${index + 1}` : datePart(day),
    );
    return table(
        document,
        [group === "USER" ? "Person" : "Project", ...headings, "Total"],
        rows.map((row) => {
            const byDate = new Map(row.days.map((day) => [datePart(day.date), day.durationSeconds]));
            return [
                { text: row.label },
                ...dates.map((date) => {
                    const value = byDate.get(datePart(date));
                    return {
                        text: value === undefined || value === null ? "—" : duration(value),
                        numeric: true,
                        heat: (value ?? 0) / max,
                    };
                }),
                numericCell(nullableDuration(row.durationSeconds)),
            ];
        }),
    );
}

function barChart(
    document: Document,
    title: string,
    rows: BarDatum[],
    format: (value: number) => string,
): HTMLElement {
    const figure = node(document, "figure", "chart");
    figure.append(node(document, "figcaption", "chart-title", title));
    const list = node(document, "ul", "chart-list");
    const max = Math.max(1, ...rows.map((row) => Math.max(row.value, row.secondary ?? 0)));
    for (const row of rows) {
        const item = node(document, "li", "chart-row");
        const label = node(document, "span", "chart-label", row.label);
        const bars = node(document, "span", "chart-bars");
        const primary = node(document, "span", "chart-bar work");
        primary.style.width = `${Math.max(0, (row.value / max) * 100)}%`;
        bars.append(primary);
        if (row.secondary !== undefined) {
            const secondary = node(document, "span", "chart-bar overtime");
            secondary.style.width = `${Math.max(0, (row.secondary / max) * 100)}%`;
            bars.append(secondary);
        }
        const values = row.secondary === undefined
            ? format(row.value)
            : `${format(row.value)} work, ${format(row.secondary)} overtime`;
        item.setAttribute("role", "img");
        item.setAttribute("aria-label", `${row.label}: ${values}`);
        item.append(label, bars, node(document, "span", "chart-value", values));
        list.append(item);
    }
    figure.append(list);
    return figure;
}

function filtered<T>(rows: T[], search: string, textFor: (row: T) => string): T[] {
    return search
        ? rows.filter((row) => textFor(row).toLocaleLowerCase().includes(search))
        : rows;
}

function emptyState(document: Document, search: string): HTMLElement {
    return node(
        document,
        "div",
        "empty",
        search ? "No visible rows match this filter." : "No rows in this report.",
    );
}

function node(document: Document, tag: string, className = "", text = ""): HTMLElement {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== "") element.textContent = text;
    return element;
}

function duration(seconds: number): string {
    if (!Number.isFinite(seconds)) return "—";
    const absolute = Math.abs(Math.round(seconds));
    const hours = Math.floor(absolute / 3_600);
    const minutes = Math.floor((absolute % 3_600) / 60);
    const sign = seconds < 0 ? "−" : "";
    // Without its seconds a row of 0:59:59 reads 0:59, and the rows no longer add up to the total.
    const rest = absolute % 60;
    return `${sign}${hours}:${String(minutes).padStart(2, "0")}${rest === 0 ? "" : `:${String(rest).padStart(2, "0")}`}`;
}

function nullableDuration(value: number | null): string {
    return value === null ? "—" : duration(value);
}

function number(value: number): string {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(value);
}

const wholeUnits = new Intl.NumberFormat("en-US");

function formatAmount(value: number, currency?: string): string {
    if (currency) {
        const minor = BigInt(Math.round(Math.abs(value)));
        const major = wholeUnits.format(minor / 100n);
        const fraction = String(minor % 100n).padStart(2, "0");
        return `${value < 0 ? "−" : ""}${major}.${fraction}\u00a0${currency}`;
    }
    return `${number(value)} ${Math.abs(value) === 1 ? "cent" : "cents"}`;
}

/** "210.00 USD + 160.00 EUR" for a row in several currencies. */
function rowAmount(row: RowMoney, currency?: string): string {
    if (row.amounts) return row.amounts.map((part) => formatAmount(part.value, part.currency)).join(" + ");
    return row.amount === null ? "—" : formatAmount(row.amount, row.currency ?? currency);
}

function datePart(value: string): string {
    return value.length >= 10 ? value.slice(0, 10) : value;
}

/** Clockify stores the day of an attendance row or of an expense as midnight UTC. That is a day, not an instant to convert to the report's zone. */
function dayOf(value: string | null): string | null {
    return value !== null && /^\d{4}-\d{2}-\d{2}T00:00(?::00(?:\.0+)?)?Z$/u.test(value) ? datePart(value) : value;
}

/** A local time without its date when it falls on the day of its row. */
function clockOn(date: string | null, time: string | null): string | null {
    const local = time !== null && CLOCK.exec(time)?.[5] === undefined;
    return date !== null && local && time.startsWith(`${datePart(date)}T`) ? time.slice(11) : time;
}

const CLOCK = /^(?:(\d{4}-\d{2}-\d{2})[Tt ])?(\d{2}:\d{2})(?::(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/iu;
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function zoneLabel(offset: string): string {
    return offset.toUpperCase() === "Z" ? "UTC" : `UTC${offset}`;
}

function zoneFormatter(zone?: string): Intl.DateTimeFormat | undefined {
    if (!zone) return undefined;
    try {
        return new Intl.DateTimeFormat("en-GB", {
            timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
            hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
        });
    } catch {
        return undefined;
    }
}

function reportTimes(document: Document, zone: string | undefined, values: Array<string | null>) {
    const formatter = zoneFormatter(zone);
    const offsets = new Set<string | undefined>();
    for (const value of values) {
        const clock = value && CLOCK.exec(value);
        if (clock) offsets.add(clock[5]);
    }
    const sharedOffset = !formatter && offsets.size === 1 ? [...offsets][0] : undefined;

    function render(value: string): Node {
        const time = document.createElement("time");
        time.setAttribute("datetime", value);
        const part = (text: string) => {
            const span = document.createElement("span");
            span.textContent = text;
            time.append(span);
        };
        if (DATE.test(value)) {
            part(value);
            return time;
        }
        const match = CLOCK.exec(value);
        if (!match) return document.createTextNode(value);
        const [, wireDate, wireClock, wireSeconds, fraction, offset] = match;
        let date = wireDate;
        let clock = wireClock;
        let seconds = wireSeconds;
        let suffix = offset && offset !== sharedOffset ? ` ${zoneLabel(offset)}` : "";
        if (formatter && date && offset) {
            const instant = Date.parse(value);
            if (Number.isFinite(instant)) {
                const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
                date = `${parts.year}-${parts.month}-${parts.day}`;
                clock = `${parts.hour}:${parts.minute}`;
                seconds = parts.second;
                suffix = "";
            }
        }
        if (date) {
            part(date);
            time.append(" ");
        }
        const subsecond = fraction && /[1-9]/u.test(fraction) ? fraction : "";
        const showSeconds = seconds !== undefined && (seconds !== "00" || subsecond !== "");
        part(`${clock}${showSeconds ? `:${seconds}${subsecond}` : ""}${suffix}`);
        return time;
    }

    return {
        caption: sharedOffset ? `Times in ${zoneLabel(sharedOffset)}` : undefined,
        cell(...times: Array<string | null>) {
            const fragment = document.createDocumentFragment();
            for (const time of times) {
                if (!time) continue;
                if (fragment.hasChildNodes()) fragment.append(" – ");
                fragment.append(render(time));
            }
            return { text: fragment.hasChildNodes() ? fragment : "—" };
        },
    };
}
