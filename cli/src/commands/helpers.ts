import { readFileSync } from "node:fs";

import { policy } from "@apet97/clockify115-sdk/behavior";
import { dayIn, localInstant, localPeriod, parseWeeklyDateTime } from "@apet97/clockify115-sdk/dates";
import { toMajor } from "@apet97/clockify115-sdk/money";
import { entityId } from "@apet97/clockify115-sdk/operation-receipt";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { InvalidArgumentError, type Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { requireWorkspaceId } from "../config.js";
import type { CliConfig } from "../config.js";
import { UsageError } from "../failure.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { printRecords, printWarning, type OutputMode, type OutputOptions, type OutputRecord } from "../output.js";
import { followUpSelectors, printReceipt, rememberFollowUp, type CliReceipt } from "../receipt.js";
import { readStdin } from "../stdin.js";

import type { Services } from "./types.js";

function parseStrictNumber(value: string): number {
    const trimmed = value.trim();
    if (trimmed === "" || /^[+-]?0[xXoObB]/.test(trimmed)) {
        return Number.NaN;
    }
    return Number(trimmed);
}

export const TIME_VIEW_MODES = [
    "TIME_SENSITIVE_VIEW",
    "AGGREGATED_TIME_VIEW",
] as const satisfies readonly ClockifyApi.TimeViewMode[];

export const LISTED_MONEY_HELP = "\nMoney: `amount` is 42.50 in a table and in CSV. JSON and NDJSON have it in minor units, 4250, and so has `totalMinor` in CSV.\n";

/**
 * The amount columns of a listed record. A table and CSV are for people and spreadsheets, so `amount` is as a person writes it
 * (4250 is 42.50), as in the CSV of a report. JSON and NDJSON keep the minor units; `unknown` is their amount without a total.
 */
export function amountColumns(total: number | null | undefined, unknown: number, mode: OutputMode): OutputRecord {
    const written = total == null ? undefined : toMajor(Math.round(total)).toFixed(2);
    if (mode === "table") return { amount: written ?? "—" };
    return {
        amount: mode === "csv" ? written ?? "" : total ?? unknown,
        totalMinor: total ?? null,
        amountSource: total == null ? "unavailable" : "total",
    };
}

/** For the help of the commands that send a body as it is given. */
export const LEFT_OUT_HELP =
    "\nThe body is sent as you give it. An update can clear or reset what its body leaves out: a finished time entry\n" +
    "without `end` becomes a running timer, and a task without `assigneeIds` loses its assignees. Commands such as\n" +
    "`clk115 tasks update`, and the updates of `clk115 plan`, keep what you do not give. `clk115 operations show <name>`\n" +
    "names the function of the SDK that does (`replacedBy`).\n";

export const DEFAULT_PAGE_LIMIT = policy.paging.cliDefault;
export const MAX_PAGE_SIZE = policy.paging.cliCap;
export const PAGE_LIMIT_HELP = `Items per page (default ${DEFAULT_PAGE_LIMIT}, max ${MAX_PAGE_SIZE}).`;

export const TIME_VIEW_MODE_HELP =
    "Time view mode: TIME_SENSITIVE_VIEW (server default) or AGGREGATED_TIME_VIEW (needs Original time view enabled on the workspace).";

export function parseTimeViewMode(value: unknown): ClockifyApi.TimeViewMode {
    const mode = String(value).toUpperCase();
    if (!(TIME_VIEW_MODES as readonly string[]).includes(mode)) {
        throw new UsageError(`Unknown --time-view-mode "${String(value)}". Provide one of: ${TIME_VIEW_MODES.join(", ")}.`);
    }
    return mode as ClockifyApi.TimeViewMode;
}

export function parseIntArg(value: string): number {
    const parsed = parseStrictNumber(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new InvalidArgumentError("must be a positive integer.");
    }
    return parsed;
}

export function parseFloatArg(value: string): number {
    const parsed = parseStrictNumber(value);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new InvalidArgumentError("must be a positive number.");
    }
    return parsed;
}

export function parseSignedFloatArg(value: string): number {
    const parsed = parseStrictNumber(value);
    if (!Number.isFinite(parsed)) {
        throw new InvalidArgumentError("must be a number.");
    }
    return parsed;
}

export function clampPageSize(value: number, max = MAX_PAGE_SIZE): number {
    return Math.min(value, max);
}

interface Page {
    page: number;
    size: number;
    /** What the rows are, in the plural. */
    noun: string;
    /** More options that the next page needs. */
    also?: string;
}

/** A full page can have more rows after it. Without this line, it looks like the complete answer. */
export function warnFullPage(rows: number, { page, size, noun, also = "" }: Page, output: OutputOptions): void {
    if (rows >= size) printWarning(`Page ${page} is full (${rows} ${noun}). Read on with --page ${page + 1}${also}.`, output);
}

/** The rows of a list command that reads one page. */
export function printPage(rows: OutputRecord[], page: Page, output: OutputOptions): void {
    printRecords(rows, output);
    warnFullPage(rows.length, page, output);
}

export function splitList(value: string): string[] {
    return value
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

export type QueryPair = readonly [key: string, value: string];

export function collect(value: string, previous: string[]): string[] {
    return [...previous, value];
}

export function parsePair(value: string, flag: string): QueryPair {
    const index = value.indexOf("=");
    if (index <= 0) {
        throw new UsageError(`${flag} expected key=value, received "${value}".`);
    }
    const key = value.slice(0, index).trim();
    if (!key) {
        throw new UsageError(`${flag} expected a non-empty key in "${value}".`);
    }
    return [key, value.slice(index + 1)];
}

export async function readTextInput(value: string | undefined, flag: string): Promise<string | undefined> {
    if (value === undefined || (value !== "-" && !value.startsWith("@"))) return value;
    try {
        return value === "-" ? await readStdin() : readFileSync(value.slice(1), "utf8");
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new UsageError(
            `${flag} ${JSON.stringify(value)} could not be read: ${detail}; provide a readable JSON file path or pipe the body on stdin`,
        );
    }
}

export function parseJson(text: string, flag: string, alternative?: string): unknown {
    try {
        return JSON.parse(text);
    } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        throw new UsageError(
            `${flag} is not valid JSON (${detail}); provide valid JSON${alternative === undefined ? "." : `, or ${alternative}.`}`,
        );
    }
}

const BARE_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const RFC3339_TIMESTAMP_PATTERN =
    /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;

function isRfc3339Timestamp(value: string): boolean {
    const match = RFC3339_TIMESTAMP_PATTERN.exec(value);
    return (
        match !== null &&
        parseWeeklyDateTime(value.slice(0, 19)) !== undefined &&
        Number(match[1] ?? 0) <= 23 &&
        Number(match[2] ?? 0) <= 59
    );
}

export function requireCalendarDate(value: string, flag: string): string {
    if (parseWeeklyDateTime(`${value}T00:00:00`) === undefined) {
        throw new UsageError(
            `--${flag} ${JSON.stringify(value)} is not a valid calendar date (YYYY-MM-DD); provide a real calendar date`,
        );
    }
    return value;
}

export function requireRfc3339Timestamp(value: string, flag: string): string {
    if (!isRfc3339Timestamp(value)) {
        throw new UsageError(
            `--${flag} ${JSON.stringify(value)} is not a valid RFC3339 timestamp; provide a value such as 2026-06-22T09:30:00Z`,
        );
    }
    return value;
}

export function requireDateOrRfc3339(value: string, flag: string): string {
    if (BARE_DATE_PATTERN.test(value)) {
        return requireCalendarDate(value, flag);
    }
    if (!isRfc3339Timestamp(value)) {
        throw new UsageError(
            `--${flag} ${JSON.stringify(value)} is not a valid date (YYYY-MM-DD) or RFC3339 timestamp; provide YYYY-MM-DD or an RFC3339 timestamp`,
        );
    }
    return value;
}

export function promoteDateBoundary(value: string, flag: string, edge: "start" | "end"): string {
    const validValue = requireDateOrRfc3339(value, flag);
    if (BARE_DATE_PATTERN.test(validValue)) {
        return edge === "start" ? `${value}T00:00:00Z` : `${value}T23:59:59Z`;
    }
    return validValue;
}

/** A wall-clock time without a zone: the day can be missing. */
const LOCAL_TIME = /^(?:(\d{4}-\d{2}-\d{2})[Tt ])?(\d{2}:\d{2}(?::\d{2})?)$/;

export const LOCAL_TIME_HELP = "YYYY-MM-DDTHH:mm in your Clockify time zone, or an instant with Z or an offset";

/** Checks the form of a time option before the first request. `bare` allows HH:mm without a day. {@link accountTimes} gives its instant. */
export function requireTime(value: string, flag: string, { bare }: { bare: boolean }): string {
    const [, day, time] = LOCAL_TIME.exec(value) ?? [];
    const valid = time === undefined
        ? isRfc3339Timestamp(value)
        : (bare || day !== undefined) && parseWeeklyDateTime(`${day ?? "2026-01-01"}T${time.padEnd(8, ":00")}`) !== undefined;
    if (!valid) {
        throw new UsageError(`--${flag} ${JSON.stringify(value)} is not a valid time; provide ${bare ? "HH:mm for today, " : ""}${LOCAL_TIME_HELP}, such as 2026-06-22T09:30:00Z`);
    }
    return value;
}

/** The zone of the caller's Clockify profile, or undefined when it is missing or unknown to this computer. */
export function statedTimeZone(user: { settings?: { timeZone?: string | null } | null }): string | undefined {
    const timeZone = user.settings?.timeZone ?? "";
    try {
        dayIn(0, timeZone);
        return timeZone;
    } catch {
        return undefined;
    }
}

/**
 * The instants of time options that {@link requireTime} checked. A time without a zone is what the clock of the caller's
 * Clockify profile shows. An instant stays as it is and costs no request.
 */
export async function accountTimes<Times extends Partial<Record<string, string>>>(times: Times, client: ClockifyClient): Promise<Times> {
    const instants: Record<string, string> = {};
    let timeZone: string | undefined;
    for (const [flag, value] of Object.entries(times)) {
        if (value === undefined) continue;
        const [, givenDay, time] = LOCAL_TIME.exec(value) ?? [];
        instants[flag] = value;
        if (time === undefined) continue;
        const option = `--${flag} ${JSON.stringify(value)}`;
        timeZone ??= statedTimeZone(await client.users.getCurrentUser());
        if (timeZone === undefined) {
            throw new UsageError(`${option} has no zone, and your Clockify profile states none. Give it with Z or an offset, such as 2026-06-22T09:30:00+02:00.`);
        }
        const now = Date.now();
        const day = givenDay ?? dayIn(now, timeZone);
        try {
            instants[flag] = localInstant(`${day}T${time}`, timeZone);
        } catch (cause) {
            if (cause instanceof RangeError) throw new UsageError(`${option}: ${cause.message}`);
            throw cause;
        }
        if (givenDay === undefined && Date.parse(instants[flag]) > now) {
            throw new UsageError(`${option} is still to come today, ${day} in ${timeZone}. Give the date too, such as ${dayIn(now - 86_400_000, timeZone)}T${time}.`);
        }
    }
    return instants as Times;
}

/**
 * The instants of a window whose calendar dates are whole days in the caller's Clockify time zone. An RFC3339 bound stays
 * as it is, and a window without a date costs no request. Check both bounds with `requireDateOrRfc3339` first.
 */
export async function accountWindow<Window extends { readonly start?: string; readonly end?: string }>(
    window: Window,
    client: ClockifyClient,
    output: OutputOptions,
): Promise<Window> {
    const isDate = (bound: string | undefined): bound is string => bound !== undefined && BARE_DATE_PATTERN.test(bound);
    let timeZone = "UTC";
    if (isDate(window.start) || isDate(window.end)) {
        let stated: string | undefined;
        try {
            stated = statedTimeZone(await client.users.getCurrentUser());
        } catch {
            // The warning below covers this too.
        }
        if (stated === undefined) printWarning("Your Clockify time zone could not be read. The dates are days in UTC.", output);
        else timeZone = stated;
    }
    const second = (instant: number) => new Date(instant).toISOString().replace(".000Z", "Z");
    const { start, end } = window;
    return {
        ...window,
        ...(isDate(start) && { start: second(Date.parse(localPeriod(start, { timeZone }).start)) }),
        ...(isDate(end) && { end: second(Date.parse(localPeriod(end, { timeZone }).end) - 1000) }),
    };
}

interface BaseContext {
    client: ClockifyClient;
    config: CliConfig;
    output: OutputOptions;
}

export interface ResolvedContext {
    client: ClockifyClient;
    workspaceId: string;
    output: OutputOptions;
}

export function printScan(print: () => void, gap: string | undefined, requireComplete: boolean, output: OutputOptions): void {
    if (gap !== undefined && !requireComplete) printWarning(gap, output);
    print();
    if (gap !== undefined && requireComplete) throw new Error(gap);
}

export function rootProgram(cmd: Command): Command {
    let current: Command = cmd;
    while (current.parent != null) {
        current = current.parent;
    }
    return current;
}

export async function resolveBaseContext(
    cmd: Command,
    services: Services,
    resolvedOutput?: OutputOptions,
): Promise<BaseContext> {
    const program = rootProgram(cmd);
    const config = services.loadConfig(globalFlags(program));
    const output = { ...(resolvedOutput ?? resolveFlags(program)), followUp: followUpSelectors(config) };
    rememberFollowUp(program, output.followUp);
    const client = await services.buildClient(config, cmd);
    return { client, config, output };
}

export async function resolveContext(
    cmd: Command,
    services: Services,
    resolvedOutput?: OutputOptions,
): Promise<ResolvedContext> {
    const { client, config, output } = await resolveBaseContext(cmd, services, resolvedOutput);
    return { client, workspaceId: requireWorkspaceId(config), output };
}

export function requireUserId(user: unknown, hint?: string): string {
    const userId = entityId(user);
    if (!userId) {
        throw new Error(
            `could not determine user ID from the current-user response${hint ? `; ${hint}` : ""}`,
        );
    }
    return userId;
}

export async function requireCurrentUserId(client: ClockifyClient, hint?: string): Promise<string> {
    return requireUserId(await client.users.getCurrentUser(), hint);
}

/** The receipt of a create or update command. `ref` names the entity that changed, which is always of type `entity`. */
export function printWrote(
    output: OutputOptions,
    receipt: Pick<CliReceipt, "action" | "entity" | "ids" | "data"> & {
        verb: "created" | "updated";
        ref: { id: string; name?: string };
        next: NonNullable<CliReceipt["next"]>;
        warnings?: string[];
    },
): void {
    const { action, entity, verb, ids, data, ref, next, warnings = [] } = receipt;
    if (output.mode !== "json" && output.mode !== "ndjson") {
        for (const warning of warnings) printWarning(warning, output);
    }
    printReceipt(
        { ok: true, action, entity, ids, data, changed: { [verb]: [{ type: entity, ...ref }] }, warnings, next },
        output,
    );
}

/** The receipt of a delete command. `list` is the command that shows what is left. */
export function printDeleted(
    output: OutputOptions,
    target: { action: string; entity: string; id: string; ids: Record<string, string>; list: string },
): void {
    const { action, entity, id, ids, list } = target;
    const noun = entity.replaceAll("_", " ");
    const kind = entity.slice(entity.lastIndexOf("_") + 1);
    printReceipt(
        {
            ok: true,
            action,
            entity,
            ids,
            data: { id, deleted: true, message: `deleted ${noun} ${id}` },
            changed: { deleted: [{ type: entity, id }] },
            next: [{ command: `clk115 ${list} --json`, reason: `Verify the ${kind} no longer appears.` }],
        },
        output,
    );
}
