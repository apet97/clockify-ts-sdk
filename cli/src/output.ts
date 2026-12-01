import { createRequire } from "node:module";

import type Table from "cli-table3";
import {
    errorCodeForMessage,
    errorCodeForStatus,
    recoveryForCode,
    retryableForCode,
} from "clockify-sdk-ts-115/error-codes";
import pc from "picocolors";

import type { WriteStage } from "./write-outcome.js";

const paint = pc.createColors(true);

let tableConstructor: typeof Table | undefined;
function newTable(head: string[]): Table.Table {
    tableConstructor ??= createRequire(import.meta.url)("cli-table3") as typeof Table;
    return new tableConstructor({ head, style: { head: [], border: [] } });
}

const TERMINAL_SEQUENCE = /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\u001b[\u0020-\u002f]*[\u0030-\u007e]?/gu;
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

function terminalSafe(text: string): string {
    return text.replace(TERMINAL_SEQUENCE, "").replace(CONTROL_CHARACTER, "");
}

export type OutputMode = "table" | "json" | "ndjson" | "csv";
export type OutputRecord = Record<string, unknown>;

export interface OutputOptions {
    mode: OutputMode;
    color: boolean;
    errorColor?: boolean;
    compact?: boolean;
    select?: string;
    fields?: readonly string[];
    applied?: boolean;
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

function refuseUnknownFields(unknown: readonly string[], known: readonly string[], opts: OutputOptions): void {
    if (unknown.length === 0) return;
    const message = `Unknown --fields ${unknown.join(", ")}. Provide any of: ${known.join(", ")}.`;
    if (opts.applied !== true) throw new UsageError(message);
    printWarning(message, opts);
}

export function requireColumns(columns: readonly string[], opts: OutputOptions): void {
    const unknown = (opts.fields ?? []).filter((field) => !columns.includes(field.split(".")[0]!));
    refuseUnknownFields(unknown, columns, opts);
}

export function checkFields(rows: readonly unknown[], opts: OutputOptions): void {
    const records = rows.filter(isRecord);
    if (records.length === 0) return;
    const missing = (field: string) => records.every((row) => selectPath(row, field.split(".")) === undefined);
    refuseUnknownFields((opts.fields ?? []).filter(missing), collectHeaders(records), opts);
}

export function pickFields(row: OutputRecord, fields: readonly string[] | undefined): OutputRecord {
    if (fields === undefined) return row;
    return Object.fromEntries(fields.map((field) => [field, selectPath(row, field.split(".")) ?? null]));
}

const FORMULA = /^[=+\-@\t\n\uff0b\uff0d\uff1d\uff20]/;

function csvCell(value: unknown): string {
    const text = terminalSafe(rawCellText(value).replace(/\r\n?/g, "\n"));
    const cell = typeof value === "string" && FORMULA.test(text) ? `'${text}` : text;
    return /[",\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

function csvLines(rows: readonly OutputRecord[], fields: readonly string[] | undefined): string[] {
    const headers = fields ?? collectHeaders(rows);
    if (headers.length === 0) return [];
    return [headers, ...rows.map((row) => headers.map((header) => row[header]))].map((line) => line.map(csvCell).join(","));
}

export function dataLines(value: unknown, opts: OutputOptions): string[] {
    const rows: readonly unknown[] = Array.isArray(value) ? value : [value];
    checkFields(rows, opts);
    if (opts.mode === "csv") {
        return csvLines(rows.map((row) => (isRecord(row) ? pickFields(row, opts.fields) : { value: row })), opts.fields);
    }
    const picked = rows.map((row) => (isRecord(row) ? pickFields(row, opts.fields) : row));
    const selected = selectValue(Array.isArray(value) ? picked : picked[0], opts.select) ?? null;
    if (opts.mode !== "ndjson") return [JSON.stringify(selected, null, opts.compact ? 0 : 2)];
    return (Array.isArray(selected) ? selected : [selected]).map((item) => JSON.stringify(item));
}

export function rowLine(row: OutputRecord, opts: OutputOptions): string {
    return JSON.stringify(selectValue(pickFields(row, opts.fields), opts.select) ?? null);
}

export function writeLine(line: string): Promise<void> {
    return new Promise((resolve, reject) => {
        process.stdout.write(`${line}\n`, (err) => {
            if (err) reject(err);
            else resolve();
        });
    });
}

export function printData(value: unknown, opts: OutputOptions): void {
    for (const line of dataLines(value, opts)) console.log(line);
}

export function printRecords(allRows: OutputRecord[], opts: OutputOptions): void {
    if (opts.mode !== "table") {
        printData(allRows, opts);
        return;
    }
    checkFields(allRows, opts);
    const rows = allRows.map((row) => pickFields(row, opts.fields));
    if (rows.length === 0) {
        console.log(opts.color ? paint.dim("(no rows)") : "(no rows)");
        return;
    }
    const headers = collectHeaders(rows);
    const labels = headers.map(terminalSafe);
    const table = newTable(opts.color ? labels.map((h) => paint.bold(h)) : labels);
    for (const row of rows) {
        table.push(headers.map((h) => stringifyCell(row[h])));
    }
    console.log(table.toString());
}

export function printObject(whole: object, opts: OutputOptions): void {
    if (opts.mode !== "table") {
        printData(whole, opts);
        return;
    }
    checkFields([whole], opts);
    const obj = pickFields(whole as OutputRecord, opts.fields);
    const table = newTable(
        opts.color ? [paint.bold("field"), paint.bold("value")] : ["field", "value"],
    );
    for (const [key, value] of Object.entries(obj)) {
        table.push([terminalSafe(key), stringifyCell(value)]);
    }
    console.log(table.toString());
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
    return selectPath(value, selector.split(".").filter(Boolean));
}

function selectPath(value: unknown, parts: readonly string[]): unknown {
    let current: unknown = value;
    for (const [position, part] of parts.entries()) {
        if (Array.isArray(current)) {
            if (/^\d+$/.test(part)) {
                current = current[Number(part)];
                if (current === undefined) return undefined;
                continue;
            }
            const rest = parts.slice(position);
            return current.map((item: unknown) => selectPath(item, rest) ?? null);
        }
        if (current !== null && typeof current === "object" && Object.hasOwn(current, part)) {
            current = (current as OutputRecord)[part];
            continue;
        }
        return undefined;
    }
    return current;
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
