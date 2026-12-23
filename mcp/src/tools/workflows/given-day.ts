import { resolveRelativeDay } from "@apet97/clockify115-sdk/dates";

import { dayIn, unknownZoneWarning, workspaceCalendar } from "../../calendar.js";
import { InvalidToolArguments, type Warning } from "../../result.js";

import type { WorkflowContext as Context } from "./types.js";

/** A date, or words that say themselves on which side of today their day is. "monday" and "28 december" do not. */
const SAYS_WHICH = /^(?:\d{4}-.*|today|now|yesterday|tomorrow|(?:next|last|previous)\s.*|)$/;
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

/** The day of an expense: `given`, or the day in the account's zone that a word such as "yesterday" means, or today. */
export async function expenseDay(ctx: Context, given: string): Promise<{ day: string; warnings: Warning[] }> {
    if (/^\d{4}-\d{2}-\d{2}/.test(given)) return { day: given, warnings: [] };
    const { today, warnings } = await accountToday(ctx);
    const day = pastDay(today, given);
    if (day === undefined) {
        throw new InvalidToolArguments(`invalid date ${JSON.stringify(given)}; use YYYY-MM-DD or a relative day like "yesterday" or "last monday"`);
    }
    if (!SAYS_WHICH.test(plain(given))) {
        warnings.push({ code: "day_from_words", message: `${JSON.stringify(given)} is taken as ${day}, the latest such day up to today. Pass YYYY-MM-DD for another day.` });
    }
    return { day, warnings };
}
