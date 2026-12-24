import { resolveRelativeDay } from "@apet97/clockify115-sdk/dates";

import { dayIn, unknownZoneWarning, workspaceCalendar } from "../../calendar.js";
import { InvalidToolArguments, type Warning } from "../../result.js";

import type { WorkflowContext as Context } from "./types.js";

/** A date, or words that say themselves on which side of today their day is. "monday" and "28 december" do not. */
const SAYS_WHICH = /^(?:\d{4}-.*|today|now|yesterday|tomorrow|(?:next|last|previous)\s.*|)$/;
export const isDated = (given: string) => /^\d{4}-\d{2}-\d{2}/.test(given);
const plain = (words: string) => words.trim().toLowerCase();
const read = (from: string, date: string) => resolveRelativeDay(new Date(`${from}T00:00:00Z`), { date });

/**
 * The day (YYYY-MM-DD) that the words mean in a request about the past, or undefined when they mean none. A weekday or a day of a month
 * without "next" is the latest one up to `today`: an expense was paid and tracked time was worked. `resolveRelativeDay` takes the coming one.
 */
export function pastDay(today: string, words: string): string | undefined {
    const given = plain(words), day = read(today, given);
    if (day === undefined || day <= today || SAYS_WHICH.test(given)) return day;
    return read(today, `last ${given.replace(/^this\s+/, "")}`) ?? read(`${Number(today.slice(0, 4)) - 1}-12-31`, given);
}

/** The same for a request about the future: the next one from the day `from` on. */
function comingDay(today: string, words: string, from: string): string | undefined {
    const given = plain(words), saysWhich = SAYS_WHICH.test(given), day = read(saysWhich ? today : from, given);
    if (day === undefined || day >= from) return day;
    // "next monday" to "next friday" ends on the Friday after that Monday.
    if (/^next\s/.test(given)) return read(from, given);
    return saysWhich ? day : read(`${Number(from.slice(0, 4)) + 1}-01-01`, given);
}

/**
 * Today in the account's time zone, or in UTC when that is not known. The preview then shows the date with a warning before
 * anything is written.
 */
export async function accountToday(ctx: Context): Promise<{ today: string; warnings: Warning[] }> {
    const calendar = (await ctx.calendar?.()) ?? workspaceCalendar();
    const today = dayIn(new Date(), calendar.timeZone);
    return {
        today,
        warnings: calendar.unknownZone ? [unknownZoneWarning(`The default date counts from ${today}, today in UTC. Pass the date to be sure.`)] : [],
    };
}

/**
 * The day that a caller gave for `field`: a date (or a time on it) as it stands, or the day that words mean in the account's zone. An
 * expense or an invoice looks back. With `ahead` the request is about the future, and a weekday counts from `ahead.from` (else today).
 * Throws, so that nobody confirms it, for what is no real day: Clockify refuses that only after the confirmation.
 */
export async function givenDay(
    ctx: Context, field: string, given: string, ahead?: { from?: string },
): Promise<{ day: string; warnings: Warning[] }> {
    const invalid = new InvalidToolArguments(`invalid ${field} ${JSON.stringify(given)}; use YYYY-MM-DD or a relative day like "yesterday" or "last monday"`);
    if (isDated(given)) {
        if (read("2000-01-01", given) === undefined) throw invalid;
        return { day: given, warnings: [] };
    }
    const { today, warnings } = await accountToday(ctx);
    const from = ahead?.from ?? today;
    const day = ahead ? comingDay(today, given, from) : pastDay(today, given);
    if (!given || day === undefined) throw invalid;
    if (!SAYS_WHICH.test(plain(given))) {
        const which = ahead ? `the next such day from ${from} on` : "the latest such day up to today";
        warnings.push({ code: "day_from_words", message: `${field}: ${JSON.stringify(given)} is taken as ${day}, ${which}. Pass YYYY-MM-DD for another day.` });
    }
    return { day, warnings };
}
