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

function pickFields(row: object, fields: readonly string[] | undefined): OutputRecord {
    if (fields === undefined) return row as OutputRecord;
    return Object.fromEntries(fields.map((field) => [field, selectPath(row, field.split(".")) ?? null]));
}

const FORMULA = /^[=+\-@\t\r]/;

function csvCell(value: unknown): string {
    const text = terminalSafe(typeof value === "string" && FORMULA.test(value) ? `'${value}` : rawCellText(value));
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function printCsv(rows: readonly OutputRecord[], fields: readonly string[] | undefined): void {
    const headers = fields ?? collectHeaders(rows);
    if (headers.length === 0) return;
    for (const line of [headers, ...rows.map((row) => headers.map((header) => row[header]))]) {
        console.log(line.map(csvCell).join(","));
    }
}

export function printData(value: unknown, opts: OutputOptions): void {
    const rows = Array.isArray(value) ? value : [value];
    const isRecord = (row: unknown): row is object => row !== null && typeof row === "object";
    if (opts.mode === "csv") {
        printCsv(rows.map((row) => (isRecord(row) ? pickFields(row, opts.fields) : { value: row })), opts.fields);
        return;
    }
    const picked = rows.map((row: unknown) => (isRecord(row) ? pickFields(row, opts.fields) : row));
    const shown = Array.isArray(value) ? picked : picked[0];
    if (opts.mode === "ndjson") printNdjson(shown, opts);
    else printJson(shown, opts);
}

export function printRecords(allRows: OutputRecord[], opts: OutputOptions): void {
    const unknown = opts.fields?.filter((field) => allRows.every((row) => selectPath(row, field.split(".")) === undefined));
    if (unknown !== undefined && unknown.length > 0 && allRows.length > 0) {
        throw new Error(`Unknown --fields ${unknown.join(", ")}. Provide any of: ${collectHeaders(allRows).join(", ")}.`);
    }
    const rows = allRows.map((row) => pickFields(row, opts.fields));
    if (opts.mode !== "table") {
        printData(allRows, opts);
        return;
    }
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
    const obj = pickFields(whole, opts.fields);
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

/**
 * Print an error to stderr: one JSON envelope in the machine modes, or an
 * `ERR` line plus a recovery hint in table mode. The process exit code is
 * decided by the caller (see failure.ts).
 *
 * `classified` wins when the thrower already knows the stable code (an SDK
 * error, a usage error). Otherwise the HTTP status decides, then the message
 * heuristic. Exception: a 400 "X doesn't belong to Workspace/Project" body is
 * really a not_found (the id is wrong), so a not_found message classification
 * overrides the generic 400 -> invalid_request status mapping.
 */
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

export function printJson(
    value: unknown,
    options: Pick<OutputOptions, "compact" | "select"> = {},
): void {
    const selected = selectValue(value, options.select) ?? null;
    console.log(JSON.stringify(selected, null, options.compact ? 0 : 2));
}

export function printNdjson(value: unknown, options: Pick<OutputOptions, "select"> = {}): void {
    const selected = selectValue(value, options.select) ?? null;
    if (Array.isArray(selected)) {
        for (const item of selected) {
            console.log(JSON.stringify(item));
        }
        return;
    }
    console.log(JSON.stringify(selected));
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
