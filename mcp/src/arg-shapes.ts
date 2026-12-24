import { policy } from "@apet97/clockify115-sdk/behavior";
import { localPeriod } from "@apet97/clockify115-sdk/dates";
import { toMinor } from "@apet97/clockify115-sdk/money";
import { z } from "zod";

import type { Context } from "./client.js";
import { InvalidToolArguments } from "./result.js";
import { instantMs } from "./tools/worked-interval.js";
import { GuidedError } from "./workspace-diagnostics.js";

export function zStringList<S extends z.ZodType = z.ZodArray<z.ZodString>>(
    schema?: S,
): z.ZodType<z.output<S>> {
    const inner = (schema ?? z.array(z.string().min(1))) as S;
    return z.preprocess((value) => (typeof value === "string" ? [value] : value), inner);
}

const PLAIN_DECIMAL_STRING = /^-?\d+(\.\d+)?$/;

export function zNumberLike<S extends z.ZodType = z.ZodNumber>(
    schema?: S,
): z.ZodType<z.output<S>> {
    const inner = (schema ?? z.number()) as S;
    return z.preprocess((value) => {
        if (typeof value === "string" && PLAIN_DECIMAL_STRING.test(value.trim())) {
            return Number(value.trim());
        }
        return value;
    }, inner);
}

export const DEFAULT_PAGE_SIZE = policy.paging.toolDefault;
export const MAX_PAGE_SIZE = policy.paging.toolCap;
export const zPageSize = zNumberLike(z.number().int().min(1).max(MAX_PAGE_SIZE).default(DEFAULT_PAGE_SIZE)).optional();

export const zTimeViewMode = z
    .enum(["TIME_SENSITIVE_VIEW", "AGGREGATED_TIME_VIEW"])
    .describe(
        "Default TIME_SENSITIVE_VIEW. AGGREGATED_TIME_VIEW needs the workspace's Original time view, else 400.",
    );

/** Clockify refuses a plain date where it takes a timestamp, so a day is sent as one of its times. */
export const dayBound = (value: string, time = "T00:00:00Z") => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}${time}` : value);

/** Input of the set-rate tools: a rate in major units, stored by Clockify as integer minor units. */
export const rateInput = {
    rateKind: z.enum(["HOURLY", "COST"]).describe("HOURLY = billable rate; COST = internal cost rate."),
    amount: zNumberLike(z.number()).describe("Rate in major units, e.g. 75 for $75/hr."),
    since: z.string().optional().describe("Effective-from date or timestamp, not in the future."),
};

/**
 * A plain date as the first second of that day in the account's time zone, or for `end` as the last one. Another value stays as it is.
 * Clockify takes only a timestamp with a zone for these fields. It compares the start of a rate (live-more-time-forms.json rows 278 and 293)
 * with the start of each entry (live-rates-on-entries.json rows 87 and 114).
 */
export async function dayAsInstant(ctx: Context, field: "since" | "start" | "end", given: string): Promise<string> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(given)) return given;
    instantMs(field, dayBound(given));
    const calendar = await ctx.calendar?.();
    if (!calendar || calendar.unknownZone) {
        const last = field === "end";
        throw new GuidedError("invalid_request", `${field}: the account's time zone could not be read, so the ${last ? "end" : "start"} of ${given} is not known.`, {
            hint: `Pass a timestamp with a zone, such as ${given}T${last ? "23:59:59" : "00:00:00"}Z.`, retryable: true,
        });
    }
    const day = localPeriod(given, { timeZone: calendar.timeZone });
    return new Date(field === "end" ? Date.parse(day.end) - 1000 : day.start).toISOString().replace(".000Z", "Z");
}

/** The texts of `start` and `end` in the lists whose bounds {@link dayAsInstant} reads. */
export const FIRST_DAY = "First day, or a time with zone.";
export const LAST_DAY = "Last day (included), or a time with zone.";

/** The bounds of a list as Clockify takes them, without those that the call leaves out. */
export async function listBounds(ctx: Context, { start, end }: { start?: string | undefined; end?: string | undefined }): Promise<{ start?: string; end?: string }> {
    return {
        ...(start && { start: await dayAsInstant(ctx, "start", start) }),
        ...(end && { end: await dayAsInstant(ctx, "end", end) }),
    };
}

export async function ratePreview<Ids extends object>(
    ctx: Context,
    args: { rateKind: "HOURLY" | "COST"; amount: number; since?: string | undefined },
    ids: Ids,
) {
    const amountMinor = toMinor(args.amount, "major");
    const since = args.since ? { since: await dayAsInstant(ctx, "since", args.since) } : {};
    // Clockify refuses it (settings-variation.json), and only after the person has confirmed the preview.
    if (since.since && Date.parse(since.since) > Date.now()) {
        throw new GuidedError("invalid_request", `since: ${args.since} is in the future, and Clockify takes a rate only from today or earlier.`, {
            hint: "Set the rate on that day.", retryable: false,
        });
    }
    return { rateKind: args.rateKind, amountMajor: args.amount, amountMinor, request: { ...ids, amount: amountMinor, ...since } };
}

/** The period of a time-off request: DAYS-unit policies take a date and days, HOURS-unit ones an RFC3339 range. */
export const timeOffPeriodInput = {
    start: z.string().min(1).describe("DAYS policy: yyyy-MM-dd. HOURS policy: RFC3339 datetime."),
    end: z.string().min(1).optional().describe("HOURS policy only: RFC3339 datetime."),
    days: zNumberLike(z.number().int()).optional().describe("DAYS policy only."),
    note: z.string().optional(),
};

/** A half names a half-day request, so a call that gives only the half asks for half a day. */
export function asksHalfDay(flag: boolean | undefined, half: string | undefined, names: { flag: string; half: string }): boolean {
    if (flag === false && half) throw new InvalidToolArguments(`${names.flag} is false, but ${names.half} is ${half}. Leave one of them out.`);
    return flag ?? half !== undefined;
}
