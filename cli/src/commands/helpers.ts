import { readFileSync } from "node:fs";

import { entityId } from "clockify-sdk-ts-115/operation-receipt";
import type { ClockifyApi } from "clockify-sdk-ts-115/requests";
import { InvalidArgumentError, type Command } from "commander";

import type { ClockifyClient } from "../client.js";
import { requireWorkspaceId } from "../config.js";
import type { CliConfig } from "../config.js";
import { UsageError } from "../failure.js";
import { globalFlags, resolveFlags } from "../flags.js";
import { printWarning, type OutputOptions } from "../output.js";
import { printReceipt } from "../receipt.js";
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

export function clampPageSize(value: number, max: number): number {
    return Math.min(value, max);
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

const BARE_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const RFC3339_TIMESTAMP_PATTERN =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;

function hasValidCalendarDate(
    yearText: string | undefined,
    monthText: string | undefined,
    dayText: string | undefined,
): boolean {
    const year = Number(yearText);
    const month = Number(monthText);
    const day = Number(dayText);
    const probe = new Date(0);
    probe.setUTCFullYear(year, month - 1, day);
    probe.setUTCHours(0, 0, 0, 0);
    return (
        probe.getUTCFullYear() === year &&
        probe.getUTCMonth() === month - 1 &&
        probe.getUTCDate() === day
    );
}

function isRfc3339Timestamp(value: string): boolean {
    const match = RFC3339_TIMESTAMP_PATTERN.exec(value);
    if (match === null || !hasValidCalendarDate(match[1], match[2], match[3])) {
        return false;
    }
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    const offsetHour = match[7] === undefined ? 0 : Number(match[7]);
    const offsetMinute = match[8] === undefined ? 0 : Number(match[8]);
    return (
        hour <= 23 &&
        minute <= 59 &&
        second <= 59 &&
        offsetHour <= 23 &&
        offsetMinute <= 59 &&
        !Number.isNaN(Date.parse(value))
    );
}

export function requireCalendarDate(value: string, flag: string): string {
    const match = BARE_DATE_PATTERN.exec(value);
    if (match === null || !hasValidCalendarDate(match[1], match[2], match[3])) {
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
    const output = resolvedOutput ?? resolveFlags(program);
    const config = services.loadConfig(globalFlags(program));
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

export async function requireCurrentUserId(client: ClockifyClient, hint?: string): Promise<string> {
    const userId = entityId(await client.users.getCurrentUser());
    if (!userId) {
        throw new Error(
            `could not determine user ID from the current-user response${hint ? `; ${hint}` : ""}`,
        );
    }
    return userId;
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
