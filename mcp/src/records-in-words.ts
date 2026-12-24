import {
    findCustomField, findExpenseCategory, findHoliday, findSharedReport, findTimeOffRequest, findUserGroup,
} from "@apet97/clockify115-sdk/lookup";
import { toMajor } from "@apet97/clockify115-sdk/money";
import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";

import type { Context } from "./client.js";
import { isRecord } from "./is-record.js";
import { collectPagedList } from "./tools/paging.js";

/** The rest of a kind is counted. */
const SHOWN = 5;
const NAME_CHARS = 100;
const ENTRIES_PER_READ = 200;
const DEADLINE_MS = 10_000;

/** One line: the text of a record cannot add lines of its own to the question. */
export function oneLine(text: string, max: number): string {
    const line = text.replace(/[\p{C}\p{Z}]+/gu, " ").trim();
    return line.length > max ? `${line.slice(0, max)}...` : line;
}

const quoted = (text: string | null | undefined) => (text?.trim() ? JSON.stringify(oneLine(text, NAME_CHARS)) : undefined);
const sentence = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(", ") || undefined;
const money = (minor: number | null | undefined) => (typeof minor === "number" ? toMajor(minor).toFixed(2) : undefined);

/** `timeEntryIds`, `time-entry-ids` and `time_entry_id` are all "time entry". `ids` stands for the field around it. */
function recordKind(field: string, around = ""): string | undefined {
    if (field === "removed") return field;
    const name = field === "ids" ? around.replace(/s$/, "Id") : field;
    if (!/(?:Id|[-_]id)s?$/.test(name)) return undefined;
    return name.replace(/[-_]?ids?$/i, "").replace(/[-_]/g, " ").replace(/\B[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`);
}

type EntryRow = ClockifyApi.TimeEntry | ClockifyApi.TimeEntryWithRatesDtoV1;

interface Found { readonly kind: string; readonly ids: Set<string> }

/** The IDs in the arguments and the preview by kind, and the first value of each field, which some reads need. */
function recordsIn(values: readonly unknown[]) {
    const found = new Map<string, Found>();
    const first: Record<string, string> = {};
    const visit = (value: unknown, field: string, around: string): void => {
        if (Array.isArray(value)) {
            for (const item of value) visit(item, field, around);
        } else if (isRecord(value)) {
            for (const [key, item] of Object.entries(value)) visit(item, key, field);
        } else if (typeof value === "string") {
            first[field] ??= value;
            const kind = recordKind(field, around);
            if (kind === undefined || !looksLikeClockifyId(value)) return;
            const { ids } = found.get(kind) ?? found.set(kind, { kind, ids: new Set() }).get(kind)!;
            ids.add(value);
        }
    };
    for (const value of values) visit(value, "", "");
    return { found: [...found.values()], first };
}

export interface RecordsInWords {
    /** One line for each record, and a count for many of one kind. */
    readonly lines: readonly string[];
    /** The IDs that the lines are about. */
    readonly ids: ReadonlySet<string>;
}

/**
 * What a person knows a record by, for the question before a write: an ID says nothing to them. It is read when the
 * question is asked, so a preview costs no more requests. A read that fails, or takes too long, leaves the ID.
 */
export async function recordsInWords(ctx: Context, values: readonly unknown[]): Promise<RecordsInWords> {
    const { client, workspaceId } = ctx;
    const { found, first } = recordsIn(values);
    const options = { abortSignal: AbortSignal.timeout(DEADLINE_MS) };
    const { projectId = "", invoiceId = "", role, sourceType } = first;

    let people: Promise<Map<string, string | undefined>> | undefined;
    const person = async (userId: string) => {
        people ??= collectPagedList((page) => client.users.list({ workspaceId, page, "page-size": 200, "include-roles": false }, options), { pageSize: 200 })
            .then((rows) => new Map(rows.map(({ id, name, email }) => [id, quoted(name) ?? quoted(email)])));
        return (await people).get(userId);
    };
    const projects = new Map<string, Promise<string | undefined>>();
    const project = (id: string) => {
        const name = projects.get(id) ?? client.projects.get({ workspaceId, projectId: id }, options).then((row) => quoted(row.name));
        projects.set(id, name);
        return name;
    };
    const category = async (id: string) => quoted((await findExpenseCategory(client, { workspaceId, categoryId: id }, options))?.name);
    const unlessUnread = (name: Promise<string | undefined>) => name.catch(() => undefined);
    const group = async (id: string) => quoted((await findUserGroup(client, { workspaceId, userGroupId: id }, options))?.name);

    const readers: Readonly<Record<string, (id: string) => Promise<string | undefined>>> = {
        user: person, assignee: person, removed: async (id) => (await person(id)) ?? group(id), project, template: project, category, group, "user group": group,
        entity: (id) => (id === workspaceId ? Promise.resolve("the whole workspace") : role === "PROJECT_MANAGER" ? project(id) : sourceType === "USER_GROUP" ? group(id) : person(id)),
        client: async (id) => quoted((await client.clients.get({ workspaceId, clientId: id }, options)).name),
        task: async (id) => quoted((await client.tasks.get({ workspaceId, projectId, taskId: id }, options)).name),
        tag: async (id) => quoted((await client.tags.get({ workspaceId, tagId: id }, options)).name),
        webhook: async (id) => quoted((await client.webhooks.get({ workspaceId, webhookId: id }, options)).name),
        policy: async (id) => quoted((await client.timeOffPolicies.get({ workspaceId, policyId: id }, options)).name),
        holiday: async (id) => quoted((await findHoliday(client, { workspaceId, holidayId: id }, options))?.name),
        "custom field": async (id) => quoted((await findCustomField(client, { workspaceId, customFieldId: id }, options))?.name),
        "shared report": async (id) => quoted((await findSharedReport(client, { workspaceId, sharedReportId: id }, options))?.name),
        expense: async (id) => {
            const { notes, total, date, categoryId } = await client.expenses.get({ workspaceId, expenseId: id }, options);
            return sentence(quoted(notes), money(total), date?.slice(0, 10), categoryId && await unlessUnread(category(categoryId)));
        },
        invoice: async (id) => {
            const { number, clientName, amount, currency } = await client.invoices.get({ workspaceId, invoiceId: id }, options);
            return sentence(quoted(number), quoted(clientName), [money(amount), currency].filter(Boolean).join(" "));
        },
        payment: async (id) => {
            const payment = (await client.invoicePayments.list({ workspaceId, invoiceId, "page-size": 200 }, options)).find((row) => row.id === id);
            return payment && sentence(money(payment.amount), payment.date?.slice(0, 10), quoted(payment.note));
        },
        request: async (id) => {
            const request = await findTimeOffRequest(client, { workspaceId, requestId: id }, options);
            const { start, end } = request?.timeOffPeriod?.period ?? {};
            return request && sentence(quoted(request.userName), quoted(request.policyName), start && `${start} to ${end ?? "?"}`);
        },
    };

    const entries = async (ids: readonly string[]): Promise<string[]> => {
        const [timeEntryId = ""] = ids;
        const reads: PromiseLike<readonly EntryRow[]>[] = ids.length === 1 ? [client.timeEntries.get({ workspaceId, timeEntryId }, options).then((row): EntryRow[] => [row])] : [];
        for (let at = 0; ids.length > 1 && at < ids.length; at += ENTRIES_PER_READ) {
            reads.push(client.timeEntries.getMultipleTimeEntries({ workspaceId, body: { timeEntryIds: ids.slice(at, at + ENTRIES_PER_READ) } }, options));
        }
        const rows = (await Promise.all(reads)).flat();
        const shown = await Promise.all(rows.slice(0, SHOWN).map(async ({ id, description, timeInterval, projectId: on }) =>
            `time entry: ${sentence(
                quoted(description) ?? "no description", timeInterval?.start && `${timeInterval.start} to ${timeInterval.end ?? "now"}`,
                on && ((await unlessUnread(project(on))) ?? on),
            )} (${id})`));
        const owners = await Promise.all([...new Set(rows.flatMap(({ userId }) => userId ?? []))].map(async (id) => (await unlessUnread(person(id))) ?? id));
        const people = `${owners.slice(0, SHOWN).join(", ")}${owners.length > SHOWN ? ` and ${owners.length - SHOWN} more` : ""}`;
        if (ids.length === 1) return [...shown, `person: ${people}`];
        const starts = rows.flatMap(({ timeInterval }) => timeInterval?.start ?? []).sort();
        return [`time entries: ${sentence(String(ids.length), starts[0] && `the first starts ${starts[0]}, the last ${starts.at(-1)}`, people && `of ${people}`, rows.length < ids.length && `${ids.length - rows.length} could not be read`)}`, ...shown];
    };

    const known = found.filter(({ kind }) => kind === "time entry" || Object.hasOwn(readers, kind));
    const blocks = await Promise.all(known.map(async ({ kind, ids: all }) => {
        const ids = [...all];
        const more = ids.length > SHOWN ? [`and ${ids.length - SHOWN} more`] : [];
        const inWords = kind === "time entry" ? await entries(ids).catch(() => undefined) : undefined;
        if (inWords) return [...inWords, ...more.map((rest) => `time entry: ${rest}`)];
        const names = await Promise.all(ids.slice(0, SHOWN).map(async (id) => {
            const name = await readers[kind]?.(id).catch(() => undefined);
            return name === undefined ? `${id}, its name could not be read` : `${name} (${id})`;
        }));
        // People stand on one line, because a list of members has many.
        return ["user", "assignee", "removed"].includes(kind) ? [`${kind}: ${[...names, ...more].join("; ")}`] : [...names, ...more].map((name) => `${kind}: ${name}`);
    }));
    return { lines: blocks.flat(), ids: new Set(known.flatMap(({ ids }) => [...ids])) };
}
