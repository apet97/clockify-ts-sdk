import { createRequire } from "node:module";

import type Table from "cli-table3";
import pc from "picocolors";

import {
    errorCodeForMessage,
    errorCodeForStatus,
    recoveryForCode,
    retryableForCode,
} from "./error-codes.js";
import type { WriteStage } from "./write-outcome.js";

// Callers decide whether color is wanted (see `colorEnabled` in flags.ts), so
// the formatters here are unconditional. picocolors' default export makes its
// own NO_COLOR / TTY guess from stdout alone, which is wrong for stderr.
const paint = pc.createColors(true);

/**
 * `cli-table3` is only needed once a command prints a table, and it is the
 * one runtime dependency whose load cost `--help`, `--version`, `completion`,
 * and every `--json` run would otherwise pay for nothing. It is CommonJS, so
 * a synchronous `require` keeps the print functions synchronous.
 */
let tableConstructor: typeof Table | undefined;
function newTable(head: string[]): Table.Table {
    tableConstructor ??= createRequire(import.meta.url)("cli-table3") as typeof Table;
    return new tableConstructor({ head, style: { head: [], border: [] } });
}

/**
 * Terminal control sequences an untrusted string (a Clockify entity name, an
 * upstream error message) could carry into a human terminal: CSI (`ESC [` /
 * 8-bit `0x9B`, e.g. `ESC[2J` clears the screen), OSC (`ESC ]` / `0x9D`, e.g.
 * OSC 52 writes the clipboard, OSC 8 forges a hyperlink), the DCS/SOS/PM/APC
 * string sequences, and any other `ESC`-introduced escape. Whole sequences are
 * removed first so their payload text never reaches the screen; an
 * unterminated string sequence is stripped to the end of the value.
 */
const TERMINAL_SEQUENCE = /(?:\u001b\[|\u009b)[\u0030-\u003f]*[\u0020-\u002f]*[\u0040-\u007e]|(?:\u001b[\]PX^_]|[\u0090\u0098\u009d\u009e\u009f])[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)?|\u001b[\u0020-\u002f]*[\u0030-\u007e]?/gu;
/** Remaining C0 controls (except TAB and LF), DEL, and C1 controls. */
const CONTROL_CHARACTER = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/gu;

/** Make untrusted text safe to print to a human terminal (table mode only;
 *  JSON/NDJSON stay byte-faithful because `JSON.stringify` escapes C0 bytes and
 *  a machine consumer must see the real value). */
function terminalSafe(text: string): string {
    return text.replace(TERMINAL_SEQUENCE, "").replace(CONTROL_CHARACTER, "");
}

export type OutputMode = "table" | "json" | "ndjson";
export type OutputRecord = Record<string, unknown>;

export interface OutputOptions {
    mode: OutputMode;
    /** ANSI color on stdout (tables). */
    color: boolean;
    /** ANSI color on stderr (errors, warnings). Falls back to `color`. */
    errorColor?: boolean;
    compact?: boolean;
    select?: string;
}

/** A failure already mapped to a stable error code by its thrower. */
export interface ErrorClassification {
    code: string;
    recovery: string;
    retryable: boolean;
    /** Clockify's body-level code (the SDK classifier's `serverCode`). */
    serverCode?: string;
}

/** Signals that a command already wrote its complete error payload. */
export class AlreadyReportedError extends Error {
    constructor() {
        super("Command failed after reporting the error response.");
        this.name = "AlreadyReportedError";
    }
}

/**
 * Print a structured payload — either as a human-friendly table or as
 * pretty JSON, depending on `opts.mode`. The "table" path expects
 * `rows` to be a uniform array of objects; non-uniform shapes fall
 * back to JSON automatically.
 */
export function printRecords(rows: OutputRecord[], opts: OutputOptions): void {
    if (opts.mode === "json") {
        printJson(rows, opts);
        return;
    }
    if (opts.mode === "ndjson") {
        printNdjson(rows, opts);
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

/**
 * Print a single key/value object. In table mode it renders as a
 * two-column "field / value" layout; in JSON mode it's pretty-printed.
 */
export function printObject(obj: object, opts: OutputOptions): void {
    if (opts.mode === "json") {
        printJson(obj, opts);
        return;
    }
    if (opts.mode === "ndjson") {
        printNdjson(obj, opts);
        return;
    }
    const table = newTable(
        opts.color ? [paint.bold("field"), paint.bold("value")] : ["field", "value"],
    );
    for (const [key, value] of Object.entries(obj)) {
        table.push([terminalSafe(key), stringifyCell(value)]);
    }
    console.log(table.toString());
}

/**
 * Print one diagnostic line to stderr, marked `WARN`. stdout stays
 * byte-identical, so piping a command into `jq` keeps working.
 */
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
        // `status` (HTTP) and `serverCode` (Clockify's numeric body code) only
        // when the failure carries them, so usage and local errors stay unchanged.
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

/**
 * Resolve a dot-path against a value before printing. Returns `undefined`
 * when the path does not exist.
 *
 * - An object segment reads an OWN property only, so `__proto__`,
 *   `constructor`, and `toString` never resolve to inherited members.
 * - On an array, a decimal segment (`0`, `12`) is an index. Any other segment
 *   is projected over the elements — `--select id` on a list yields the list
 *   of ids, one per line in NDJSON mode — with `null` standing in for an
 *   element that lacks the path so positions stay aligned.
 */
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

/** Print a value as JSON, honoring `--select` and `--compact`. */
export function printJson(
    value: unknown,
    options: Pick<OutputOptions, "compact" | "select"> = {},
): void {
    const selected = selectValue(value, options.select) ?? null;
    console.log(JSON.stringify(selected, null, options.compact ? 0 : 2));
}

/** Print a value as newline-delimited JSON; arrays emit one line per item. */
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

function collectHeaders(rows: OutputRecord[]): string[] {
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

/** A table cell's display text, always passed through {@link terminalSafe}:
 *  `JSON.stringify` escapes C0 bytes in nested values but not DEL or C1. */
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
        // JSON.stringify throws on circular references and BigInt.
        return typeof value === "bigint" ? value.toString() : "[unserializable]";
    }
}
