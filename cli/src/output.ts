import { createRequire } from "node:module";

import {
    errorCodeForMessage,
    errorCodeForStatus,
    recoveryForCode,
    retryableForCode,
} from "@apet97/clockify115-sdk/error-codes";
import type Table from "cli-table3";
import pc from "picocolors";

import type { WriteStage } from "./write-outcome.js";

const paint = pc.createColors(true);

let tableConstructor: typeof Table | undefined;
function tableLines(head: string[], rows: string[][], colWidths: number[] = []): string[] {
    tableConstructor ??= createRequire(import.meta.url)("cli-table3") as typeof Table;
    const table = new tableConstructor({ head, style: { head: [], border: [] }, colWidths });
    table.push(...rows);
    return table.toString().split("\n");
}

/** cli-table3 compares each cell with every row above it. So a long table is drawn in parts of this many rows, all with the same widths. */
const PART_ROWS = 50;

function drawTable(head: string[], rows: string[][]): string {
    if (rows.length <= PART_ROWS) return tableLines(head, rows).join("\n");
    const parts = Array.from({ length: Math.ceil(rows.length / PART_ROWS) }, (_, index) => rows.slice(index * PART_ROWS, (index + 1) * PART_ROWS));
    const widths = head.map(() => 0);
    for (const part of parts) {
        const [border = ""] = tableLines(head, part);
        border.slice(1, -1).split("┬").forEach((line, column) => { widths[column] = Math.max(widths[column] ?? 0, line.length); });
    }
    const headLines = tableLines(head, [], widths).length - 1;
    // Every part has the head and a bottom border. Only the first keeps the head, and only the last the border.
    return parts.flatMap((part, index) =>
        tableLines(head, part, widths).slice(index === 0 ? 0 : headLines, index === parts.length - 1 ? undefined : -1)).join("\n");
}

const TERMINAL_SEQUENCE = /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\u001b[\u0020-\u002f]*[\u0030-\u007e]?/gu;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

export function terminalSafe(text: string): string {
    return text.replace(TERMINAL_SEQUENCE, "").replace(CONTROL_CHARACTER, "");
}

export type OutputMode = "table" | "json" | "ndjson" | "csv";
export type OutputRecord = Record<string, unknown>;

export interface OutputOptions {
    mode: OutputMode;
    /** Global options that address the same profile, workspace and host; follow-up commands in receipts carry them. */
    followUp?: readonly string[];
    color: boolean;
    errorColor?: boolean;
    compact?: boolean;
    select?: string;
    fields?: readonly string[];
    columns?: readonly string[];
}

export interface ErrorClassification {
    code: string;
    recovery: string;
    retryable: boolean;
    serverCode?: string;
}

export class AlreadyReportedError extends Error {
    constructor(readonly exitCode = 1) {
        super("Command failed after reporting the error response.");
        this.name = "AlreadyReportedError";
    }
}

export class UsageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "UsageError";
    }
}

const isRecord = (row: unknown): row is OutputRecord => row !== null && typeof row === "object";

type Presence = "found" | "absent" | "unknown";

const INDEX = /^\d+$/;
const pathParts = (path: string) => path.split(".").filter(Boolean);
const rootOf = (path: string) => pathParts(path).find((part) => !INDEX.test(part));
const recordsOf = (value: unknown) => (Array.isArray(value) ? value : [value]).filter(isRecord);

function strongest(seen: readonly Presence[]): Presence {
    return seen.includes("found") ? "found" : seen.includes("absent") ? "absent" : "unknown";
}

function presence(value: unknown, parts: readonly string[]): Presence {
    const [part, ...rest] = parts;
    if (part === undefined) return "found";
    if (value === null || value === undefined) return "unknown";
    if (Array.isArray(value)) {
        if (!INDEX.test(part)) return strongest(value.map((item) => presence(item, parts)));
        return Number(part) < value.length ? presence(value[Number(part)], rest) : "unknown";
    }
    if (!isRecord(value)) return "absent";
    if (Object.hasOwn(value, parts.join("."))) return "found";
    return Object.hasOwn(value, part) ? presence(value[part], rest) : "absent";
}

function unknownPaths(option: PathOption, paths: readonly string[], known: readonly string[]): string {
    const names = known.length > 0 ? `Provide any of: ${known.join(", ")}.` : "The result has no fields.";
    return `Unknown ${option} ${paths.join(", ")}. ${names}`;
}

type PathOption = "--fields" | "--select";

export function fixedColumns(columns: readonly string[], opts: OutputOptions): OutputOptions {
    const roots = (paths: readonly string[]) => paths.flatMap((path) => rootOf(path) ?? []);
    const refuse = (option: PathOption, paths: readonly string[], known: readonly string[]) => {
        const unknown = paths.filter((path) => !roots([path]).every((root) => known.includes(root)));
        if (unknown.length > 0) throw new UsageError(unknownPaths(option, unknown, known));
    };
    const { fields = [], select } = opts;
    refuse("--fields", fields, columns);
    if (select !== undefined) refuse("--select", [select], opts.fields ? roots(fields) : columns);
    return { ...opts, columns };
}

function warnUnknown(option: PathOption, paths: readonly string[], values: readonly unknown[], opts: OutputOptions): void {
    const { columns = [] } = opts;
    const records = values.flatMap(recordsOf);
    const unknown = paths.filter((path) => {
        const root = rootOf(path) ?? "";
        if (columns.includes(root) && !records.some((record) => Object.hasOwn(record, root))) return false;
        return strongest(values.map((value) => presence(value, pathParts(path)))) === "absent";
    });
    if (unknown.length === 0) return;
    printWarning(unknownPaths(option, unknown, columns.length > 0 ? columns : collectHeaders(records)), opts);
}

export function warnUnknownFields(rows: readonly unknown[], opts: OutputOptions): void {
    warnUnknown("--fields", opts.fields ?? [], rows, opts);
}

export function warnUnknownPaths(rows: readonly unknown[], opts: OutputOptions): void {
    warnUnknownFields(rows, opts);
    if (opts.select !== undefined) warnUnknown("--select", [opts.select], rows.map((row) => pickRow(row, opts)), opts);
}

export function pickFields(row: OutputRecord, fields: readonly string[] | undefined): OutputRecord {
    if (fields === undefined) return row;
    return Object.fromEntries(fields.map((field) => [field, selectPath(row, pathParts(field)) ?? null]));
}

function pickRow(row: unknown, { fields }: OutputOptions): unknown {
    return isRecord(row) ? pickFields(row, fields) : row;
}

const FORMULA = /^[=+\-@\t\n\uff0b\uff0d\uff1d\uff20]/;

function csvCell(value: unknown): string {
    const text = terminalSafe(rawCellText(value).replace(/\r\n?/g, "\n"));
    const cell = typeof value === "string" && FORMULA.test(text) ? `'${text}` : text;
    return /[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

function csvLines(rows: readonly unknown[], { fields = [] }: OutputOptions): string[] {
    const records = rows.map((row) => (isRecord(row) ? row : { value: row }));
    const headers = records.length > 0 ? collectHeaders(records) : fields;
    if (headers.length === 0) return [];
    const lines = [headers, ...records.map((record) => headers.map((header) => record[header]))];
    return lines.map((line) => line.map(csvCell).join(",") || '""');
}

export function dataLines(value: unknown, opts: OutputOptions): string[] {
    const rows: readonly unknown[] = Array.isArray(value) ? value : [value];
    warnUnknownFields(rows, opts);
    const picked = rows.map((row) => pickRow(row, opts));
    if (opts.mode === "csv") return csvLines(picked, opts);
    const shown = Array.isArray(value) ? picked : picked[0];
    if (opts.select !== undefined) warnUnknown("--select", [opts.select], [shown], opts);
    const selected = selectValue(shown, opts.select) ?? null;
    if (opts.mode !== "ndjson") return [JSON.stringify(selected, null, opts.compact ? 0 : 2)];
    return (Array.isArray(selected) ? selected : [selected]).map((item) => JSON.stringify(item));
}

export function rowLine(row: OutputRecord, opts: OutputOptions): string {
    return JSON.stringify(selectValue(pickFields(row, opts.fields), opts.select) ?? null);
}

export function printData(value: unknown, opts: OutputOptions): void {
    for (const line of dataLines(value, opts)) console.log(line);
}

export function printRecords(allRows: OutputRecord[], opts: OutputOptions): void {
    if (opts.mode !== "table") {
        printData(allRows, opts);
        return;
    }
    warnUnknownFields(allRows, opts);
    const rows = allRows.map((row) => pickFields(row, opts.fields));
    if (rows.length === 0) {
        console.log(opts.color ? paint.dim("(no rows)") : "(no rows)");
        return;
    }
    const headers = collectHeaders(rows);
    const labels = headers.map(terminalSafe);
    console.log(drawTable(opts.color ? labels.map((h) => paint.bold(h)) : labels, rows.map((row) => headers.map((h) => stringifyCell(row[h])))));
}

export function printObject(whole: unknown, opts: OutputOptions): void {
    if (opts.mode !== "table") {
        printData(whole, opts);
        return;
    }
    warnUnknownFields([whole], opts);
    const obj = isRecord(whole) ? pickFields(whole, opts.fields) : { value: whole };
    console.log(drawTable(
        opts.color ? [paint.bold("field"), paint.bold("value")] : ["field", "value"],
        Object.entries(obj).map(([key, value]) => [terminalSafe(key), stringifyCell(value)]),
    ));
}

export function printWarning(message: string, opts: Pick<OutputOptions, "color" | "errorColor">): void {
    const color = opts.errorColor ?? opts.color;
    console.error(`${color ? paint.yellow("WARN") : "WARN"} ${terminalSafe(message)}`);
}

const ARCHIVED_BY = { archived_by_call: " by this call", already_archived: " before this call" } as const;

export function printError(
    message: string,
    opts: OutputOptions,
    statusCode?: number,
    classified?: ErrorClassification,
    partial?: { completedStage: string; next: string; archiveAction?: "archived_by_call" | "already_archived" | undefined },
    details?: {
        stage?: WriteStage;
        replaySafe?: boolean;
        status?: number;
        recovery?: string;
        retryable?: boolean;
        lookupState?: string;
    },
): void {
    const { code, recovery, retryable } = { ...(classified ?? classifyByStatusOrMessage(message, statusCode)), ...details };
    if (opts.mode !== "table") {
        const serverCode = classified?.serverCode;
        console.error(
            JSON.stringify({
                ok: false,
                error: message,
                ...(partial && { completedStage: partial.completedStage, next: partial.next }),
                ...(partial?.archiveAction && { archiveAction: partial.archiveAction }),
                code,
                ...details,
                ...(typeof statusCode === "number" ? { status: statusCode } : {}),
                ...(serverCode !== undefined && /^\d+$/.test(serverCode) ? { serverCode: Number(serverCode) } : {}),
                recovery,
                retryable,
            }),
        );
        return;
    }
    const color = opts.errorColor ?? opts.color;
    console.error(`${color ? paint.red("ERR") : "ERR"} ${terminalSafe(message)}`);
    if (partial) {
        const by = partial.archiveAction === undefined ? "" : ARCHIVED_BY[partial.archiveAction];
        console.error(`Completed: ${partial.completedStage}${by}. Check with ${terminalSafe(partial.next)}`);
    }
    if (recovery) {
        console.error(`${color ? paint.dim("→") : "→"} ${terminalSafe(recovery)}`);
    }
}

function classifyByStatusOrMessage(message: string, statusCode?: number): ErrorClassification {
    const messageCode = errorCodeForMessage(message);
    const code =
        messageCode === "not_found" && statusCode === 400
            ? "not_found"
            : messageCode === "feature_unavailable" && (statusCode === 401 || statusCode === 403)
              ? "feature_unavailable"
              : (errorCodeForStatus(statusCode) ?? messageCode);
    return { code, recovery: recoveryForCode(code), retryable: retryableForCode(code) };
}

export function selectValue(value: unknown, selector?: string): unknown {
    if (!selector) {
        return value;
    }
    return selectPath(value, pathParts(selector));
}

function selectPath(value: unknown, parts: readonly string[]): unknown {
    const [part, ...rest] = parts;
    if (part === undefined) return value;
    if (Array.isArray(value)) {
        return INDEX.test(part) ? selectPath(value[Number(part)], rest) : value.map((item) => selectPath(item, parts) ?? null);
    }
    if (!isRecord(value)) return undefined;
    const whole = parts.join(".");
    if (Object.hasOwn(value, whole)) return value[whole];
    return Object.hasOwn(value, part) ? selectPath(value[part], rest) : undefined;
}

function collectHeaders(rows: readonly OutputRecord[]): string[] {
    const seen = new Set<string>();
    const ordered: string[] = [];
    for (const row of rows) {
        for (const key of Object.keys(row)) {
            if (!seen.has(key)) {
                seen.add(key);
                ordered.push(key);
            }
        }
    }
    return ordered;
}

function stringifyCell(value: unknown): string {
    return terminalSafe(rawCellText(value));
}

function rawCellText(value: unknown): string {
    if (value === null || value === undefined) {
        return "";
    }
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    try {
        return JSON.stringify(value);
    } catch {
        return typeof value === "bigint" ? value.toString() : "[unserializable]";
    }
}
