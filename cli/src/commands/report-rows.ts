import { toMajor } from "@apet97/clockify115-sdk/money";

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => value !== null && typeof value === "object" && !Array.isArray(value);
const rowsIn = (value: unknown): Row[] => (Array.isArray(value) ? value.filter(isRow) : []);
const text = (value: unknown): string => (typeof value === "string" ? value : "");
/** Four decimals: with two, 30 entries of 20 minutes add up to 9.90 hours. */
const hours = (seconds: unknown): number | "" => (typeof seconds === "number" ? Math.round(seconds / 0.36) / 10_000 : "");
const price = (minor: unknown): string => (Number.isSafeInteger(minor) ? toMajor(minor as number).toFixed(2) : String(minor));
const groupName = (group: Row): string => text(group.name) || text(group._id) || "(none)";

const MONEY: Readonly<Record<string, string>> = { EARNED: "amount", COST: "cost", PROFIT: "profit" };

/** One column for each currency: "amount USD" in units of that currency, not in cents. */
function money(amounts: unknown): Row {
    return Object.fromEntries(rowsIn(amounts).flatMap(({ type, amountByCurrency }) =>
        rowsIn(amountByCurrency).map(({ currency, amount }) => [`${MONEY[text(type)] ?? text(type).toLowerCase()} ${text(currency)}`, price(amount)])));
}

/** The name of a group. Two clients can have a project of the same name, so a project names its client. */
const nameColumns = (level: string, group?: Row): Row => ({
    ...(level === "PROJECT" && { client: text(group?.clientName) }), [level.toLowerCase()]: group ? groupName(group) : "",
});

/** One row for each group of the last level, with the groups above it by name, so that a column adds up to the total. */
export function summaryRows(groups: readonly unknown[], [level = "group", ...deeper]: readonly string[]): Row[] {
    return rowsIn(groups).flatMap((group) => {
        const own = nameColumns(level, group);
        const children = deeper.length > 0 ? rowsIn(group.children) : [];
        const below = children.length > 0 ? summaryRows(children, deeper) : [Object.assign({}, ...deeper.map((name) => nameColumns(name))) as Row];
        const rows = below.map((row) => ({ ...own, ...row, ...own }));
        if (children.length > 0) return rows;
        return [{ ...rows[0], hours: hours(group.duration), ...money(group.amounts) }];
    });
}

/**
 * The seconds of each day of a week. In the days of the group itself, Clockify gives 0 for a day whose time has no amount. The
 * days of its children have that time (report-surface-summary-weekly.json rows 125 and 128).
 */
function daySeconds(group: Row): Map<string, number> {
    const children = rowsIn(group.children).flatMap((child) => rowsIn(child.days));
    const seconds = new Map(rowsIn(group.days).map(({ date, duration }) => [text(date), children.length > 0 ? 0 : Number(duration)]));
    for (const { date, duration } of children) seconds.set(text(date), (seconds.get(text(date)) ?? 0) + Number(duration));
    return seconds;
}

/** One row for each user or project, with the hours of each day. */
export function weeklyRows(groups: readonly unknown[], level: string): Row[] {
    return rowsIn(groups).map((group) => ({
        ...nameColumns(level, group),
        ...Object.fromEntries([...daySeconds(group)].map(([date, seconds]) => [date, hours(seconds)])),
        hours: hours(group.duration),
        ...money(group.amounts),
    }));
}

export function detailedRows(entries: readonly unknown[]): Row[] {
    return rowsIn(entries).map((entry) => {
        const { start, end, duration } = isRow(entry.timeInterval) ? entry.timeInterval : ({} as Row);
        return {
            id: text(entry._id), start: text(start), end: text(end), hours: hours(duration), description: text(entry.description),
            user: text(entry.userName), client: text(entry.clientName), project: text(entry.projectName), task: text(entry.taskName),
            tags: rowsIn(entry.tags).map(groupName).join(", "), billable: entry.billable ?? "",
            ...(typeof entry.amount === "number" && { [`amount ${text(entry.currency)}`.trim()]: price(entry.amount) }),
        };
    });
}

/** "Total: 2.5 hours, amount USD 250.50", or nothing when the report has no total time. */
export function totalLine(totals: unknown): string | undefined {
    const [total] = rowsIn(totals);
    if (typeof total?.totalTime !== "number") return undefined;
    return ["Total: " + String(hours(total.totalTime)) + " hours", ...Object.entries(money(total.amounts)).map(([name, value]) => `${name} ${String(value)}`)].join(", ");
}
