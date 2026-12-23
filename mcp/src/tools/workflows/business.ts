import { type ClockifyApi, type ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "@apet97/clockify115-sdk/webhook-events";
import { assertSafeWebhookUrl } from "@apet97/clockify115-sdk/webhooks";
import type { CallToolResult } from "@modelcontextprotocol/server";

import { asksHalfDay, dayBound, MAX_PAGE_SIZE } from "../../arg-shapes.js";
import { dispatchedWrite, createdRefs, InvalidToolArguments, successResult, type Warning } from "../../result.js";
import { mayChangeBillable } from "../billable.js";
import { totalUnitOf } from "../expenses.js";
import { redactWebhook } from "../webhooks.js";

import { accountToday, givenDay, isDated } from "./given-day.js";
import {
    idOf,
    normalizeDate,
    ref,
    resolveClientId,
    resolveExpenseCategoryId,
    resolvePolicyId,
    resolveProjectId,
    resolveTaskId,
    resolveUserId,
    selfId,
    str,
    strictOptionalBoolean,
} from "./resolve.js";
import type { AnyRecord } from "./types.js";
import type { WorkflowContext as Context } from "./types.js";

interface TimeOffRequestPreview {
    workspaceId: string;
    policyId: string;
    body: ClockifyRequestBody<ClockifyApi.SubmitTimeOffRequest>;
    warnings?: Warning[];
}

/** Two dates of one call can give the same warning about the time zone. */
const distinct = (warnings: readonly Warning[]) => [...new Map(warnings.map((warning) => [warning.message, warning])).values()];

function requiredFiniteNumber(value: unknown, name: string): number {
    if (typeof value !== "number" || !Number.isFinite(value)) {
        throw new TypeError(`${name} must be a finite number`);
    }
    return value;
}

const INVOICE_DUE_DAYS = 14;
const INVOICE_NUMBER_CLIENT_CHARS = 6;

function webhookEvent(value: string): ClockifyApi.WebhookEventType {
    const matched = CLOCKIFY_WEBHOOK_EVENT_NAMES.find((candidate) => candidate === value);
    if (matched === undefined) throw new TypeError("webhook_event is invalid");
    return matched;
}

export async function invoiceClientWork(ctx: Context, args: AnyRecord) {
    const clientId =
        str(args.client_id) ||
        (str(args.client) ? await resolveClientId(ctx, str(args.client)) : "");
    if (!clientId) throw new Error("client or client_id is required");
    const { today } = await accountToday(ctx);
    const issued = await givenDay(ctx, "issued_date", str(args.issued_date) || "today");
    const issuedDate = normalizeDate(issued.day);
    const from = issuedDate.slice(0, 10) > today ? issuedDate.slice(0, 10) : today;
    const due = str(args.due_date) ? await givenDay(ctx, "due_date", str(args.due_date), { from }) : { day: defaultDueDay(issuedDate), warnings: [] };
    const warnings = distinct([...issued.warnings, ...due.warnings]);
    return {
        workspaceId: ctx.workspaceId,
        clientId,
        number: str(args.number) || (await freeInvoiceNumber(ctx, `MCP-${today.replaceAll("-", "")}-${clientId.slice(-INVOICE_NUMBER_CLIENT_CHARS)}`)),
        currency: str(args.currency),
        issuedDate,
        dueDate: normalizeDate(due.day),
        ...(warnings.length > 0 ? { warnings } : {}),
    } satisfies ClockifyApi.InvoiceCreateRequest & { warnings?: Warning[] };
}

function defaultDueDay(issuedDate: string): string {
    return new Date(Date.parse(issuedDate.slice(0, 10)) + INVOICE_DUE_DAYS * 86_400_000).toISOString().slice(0, 10);
}

/** The number, or the number with -2, -3 and so on when an invoice has it: Clockify lets invoice numbers repeat. */
async function freeInvoiceNumber(ctx: Context, number: string): Promise<string> {
    const { invoices = [] } = await ctx.client.invoices.filter({
        workspaceId: ctx.workspaceId, invoiceNumber: number, page: 1, pageSize: MAX_PAGE_SIZE,
    });
    const used = new Set(invoices.map((invoice) => invoice.number));
    let free = number;
    for (let next = 2; used.has(free); next++) free = `${number}-${next}`;
    return free;
}

export async function executeInvoiceClientWork(
    ctx: Context,
    { warnings = [], ...preview }: Awaited<ReturnType<typeof invoiceClientWork>>,
) {
    const invoice = await dispatchedWrite(() => ctx.client.invoices.create(preview));
    const ids = {
        workspaceId: preview.workspaceId,
        clientId: preview.clientId,
        invoiceId: idOf(invoice),
    };
    return successResult(
        "clockify_invoice_client_work",
        invoice,
        { workspaceId: ctx.workspaceId },
        {
            entity: "invoice",
            ids,
            changed: { created: [ref("invoice", invoice, preview.number)] },
            warnings: [
                ...warnings,
                {
                    code: "invoice_has_no_items",
                    message:
                        "Draft created with no items. Import the client's time with clockify_invoices_import_time before sending it.",
                },
            ],
            next: [
                {
                    tool: "clockify_invoices_import_time",
                    args: { invoiceId: ids.invoiceId },
                    needs: ["from", "to"],
                    reason:
                        "Add the client's time: give from and to (the period to bill), and projectFilter.ids to bill only this client's projects.",
                },
                {
                    tool: "clockify_invoices_get",
                    args: { invoiceId: ids.invoiceId },
                    reason: "Inspect the draft.",
                },
            ],
        },
    );
}

export async function recordExpense(ctx: Context, args: AnyRecord) {
    const amount = requiredFiniteNumber(args.amount, "amount");
    const billable = strictOptionalBoolean(args.billable, "billable");
    const categoryId =
        str(args.category_id) ||
        (str(args.category) ? await resolveExpenseCategoryId(ctx, str(args.category)) : "");
    if (!categoryId)
        throw new Error("missing required alternative: provide category or category_id");
    const projectId =
        str(args.project_id) ||
        (str(args.project) ? await resolveProjectId(ctx, str(args.project)) : "");
    const userId = str(args.user_id) || (await selfId(ctx));
    const { day, warnings } = await givenDay(ctx, "date", str(args.date) || "today");
    // The answer to a member does not show the flag of the expense, so nothing can be compared afterwards.
    if (billable !== undefined && projectId && !await mayChangeBillable(ctx)) {
        warnings.push({
            code: "value_not_kept",
            message: `Only administrators may change the billable flag in this workspace. Clockify gives an expense of a member the flag of its project and ignores billable: ${billable}. Ask a workspace owner or admin to change it.`,
        });
    }
    return {
        workspaceId: ctx.workspaceId,
        amount,
        categoryId,
        date: normalizeDate(day),
        userId,
        ...(projectId ? { projectId } : {}),
        ...(str(args.task_id) ? { taskId: str(args.task_id) } : {}),
        ...(str(args.notes) ? { notes: str(args.notes) } : {}),
        ...(billable !== undefined ? { billable } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
    } satisfies ClockifyApi.ExpenseCreateRequest & { warnings?: Warning[] };
}

export async function executeRecordExpense(
    ctx: Context,
    { warnings = [], ...preview }: Awaited<ReturnType<typeof recordExpense>>,
) {
    const expense = await dispatchedWrite(() => ctx.client.expenses.create(preview));
    return successResult(
        "clockify_record_expense",
        expense,
        { workspaceId: ctx.workspaceId, ...totalUnitOf([expense]) },
        {
            entity: "expense",
            ids: {
                workspaceId: ctx.workspaceId,
                expenseId: idOf(expense),
                categoryId: preview.categoryId,
                projectId: preview.projectId,
                userId: preview.userId,
            },
            changed: { created: [ref("expense", expense)] },
            warnings,
            next: [
                {
                    tool: "clockify_expenses_get",
                    args: { expenseId: idOf(expense) },
                    reason: "Verify the recorded expense.",
                },
            ],
        },
    );
}

export async function requestTimeOff(
    ctx: Context,
    args: AnyRecord,
): Promise<TimeOffRequestPreview | CallToolResult> {
    const end = str(args.end);
    const days = typeof args.days === "number" ? args.days : undefined;
    if (end && days !== undefined) {
        throw new Error("provide exactly one of `end` or `days`, not both");
    }
    if (!end && days === undefined) {
        throw new Error(
            "provide either `end` (date-range / HOURS-unit policies) or `days` (DAYS-unit policies) — the live API requires one",
        );
    }
    const policyId =
        str(args.policy_id) ||
        (str(args.policy) ? await resolvePolicyId(ctx, str(args.policy)) : "");
    if (!policyId) throw new Error("missing required alternative: provide policy or policy_id");
    for (const [field, given] of [["start", str(args.start)], ["end", end]] as const) {
        if (end && !isDated(given)) {
            throw new InvalidToolArguments(`invalid ${field} ${JSON.stringify(given)}; with end, give start and end as a date and time with a zone, such as 2027-01-04T09:00:00Z`);
        }
    }
    const { day: start, warnings } = await givenDay(ctx, "start", str(args.start), {});
    const validatedEnd = end ? (await givenDay(ctx, "end", end, {})).day : "";
    const period: ClockifyApi.PeriodV1Request = {
        start,
        ...(validatedEnd ? { end: validatedEnd } : {}),
        ...(days !== undefined ? { days } : {}),
    };
    const half = str(args.half_day_period) === "SECOND_HALF" ? "SECOND_HALF" : "FIRST_HALF";
    const isHalfDay = asksHalfDay(strictOptionalBoolean(args.half_day, "half_day"), str(args.half_day_period) || undefined, { flag: "half_day", half: "half_day_period" });
    const body: ClockifyRequestBody<ClockifyApi.SubmitTimeOffRequest> = {
        note: str(args.note),
        timeOffPeriod: {
            isHalfDay,
            ...(isHalfDay && { halfDayPeriod: half }),
            period,
        },
    };
    return {
        workspaceId: ctx.workspaceId,
        policyId,
        body,
        ...(warnings.length > 0 ? { warnings } : {}),
    } satisfies ClockifyApi.SubmitTimeOffRequest & { warnings?: Warning[] };
}

export async function executeRequestTimeOff(ctx: Context, { warnings = [], ...preview }: TimeOffRequestPreview) {
    const request = await dispatchedWrite(() => ctx.client.timeOff.submit(preview));
    return successResult(
        "clockify_request_time_off",
        request,
        { workspaceId: ctx.workspaceId },
        {
            entity: "time_off_request",
            ids: {
                workspaceId: preview.workspaceId,
                requestId: idOf(request),
                policyId: preview.policyId,
            },
            changed: { created: [ref("time_off_request", request)] },
            warnings,
            next: [
                {
                    tool: "clockify_time_off_requests_get",
                    args: { requestId: idOf(request) },
                    reason: "Check the request status after submitting.",
                },
            ],
        },
    );
}

export async function scheduleWork(ctx: Context, args: AnyRecord) {
    const hoursPerDay = requiredFiniteNumber(args.hours_per_day, "hours_per_day");
    if (hoursPerDay <= 0) throw new RangeError("hours_per_day must be greater than zero");
    const billable = strictOptionalBoolean(args.billable, "billable");
    const includeNonWorkingDays = strictOptionalBoolean(
        args.include_non_working_days,
        "include_non_working_days",
    );
    const userId =
        str(args.user_id) || (str(args.user) ? await resolveUserId(ctx, str(args.user)) : "");
    const projectId =
        str(args.project_id) ||
        (str(args.project) ? await resolveProjectId(ctx, str(args.project)) : "");
    if (!userId) throw new Error("schedule_work needs a user: provide user_id or user");
    if (!projectId) throw new Error("schedule_work needs a project: provide project_id or project");
    const taskId =
        str(args.task_id) ||
        (str(args.task) ? await resolveTaskId(ctx, projectId, str(args.task)) : "");
    const start = await givenDay(ctx, "start", str(args.start), {});
    const end = await givenDay(ctx, "end", str(args.end), { from: start.day.slice(0, 10) });
    const warnings = distinct([...start.warnings, ...end.warnings]);
    return {
        workspaceId: ctx.workspaceId,
        userId,
        projectId,
        start: dayBound(start.day),
        end: dayBound(end.day, "T23:59:59Z"),
        hoursPerDay,
        ...(taskId ? { taskId } : {}),
        ...(str(args.note) ? { note: str(args.note) } : {}),
        ...(billable !== undefined ? { billable } : {}),
        ...(includeNonWorkingDays !== undefined ? { includeNonWorkingDays } : {}),
        ...(warnings.length > 0 ? { warnings } : {}),
    } satisfies ClockifyApi.CreateRecurringSchedulingRequest & { warnings?: Warning[] };
}

export async function executeScheduleWork(
    ctx: Context,
    { warnings = [], ...preview }: Awaited<ReturnType<typeof scheduleWork>>,
) {
    const created = await dispatchedWrite(() => ctx.client.scheduling.createRecurring(preview));
    const refs = createdRefs("assignment", created);
    return successResult(
        "clockify_schedule_work",
        created,
        { workspaceId: ctx.workspaceId },
        {
            entity: "assignment",
            ids: {
                workspaceId: ctx.workspaceId,
                assignmentId: refs[0]?.id,
                userId: preview.userId,
                projectId: preview.projectId,
                taskId: preview.taskId ?? "",
            },
            changed: { created: refs },
            warnings: [...warnings, { code: "assignment_draft", message: "The assignment is a draft: the person does not see it until it is published." }],
            next: [
                {
                    tool: "clockify_scheduling_publish",
                    args: { start: preview.start, end: preview.end, extra: { userFilter: { contains: "CONTAINS", ids: [preview.userId] } } },
                    reason: "Publish it, with every other draft of this person in the range.",
                },
                {
                    tool: "clockify_scheduling_assignments_list",
                    args: { start: preview.start, end: preview.end },
                    reason: "Verify the scheduled assignment.",
                },
            ],
        },
    );
}

export async function setupWebhook(ctx: Context, args: AnyRecord) {
    const url = assertSafeWebhookUrl(str(args.url));
    const eventValue = str(args.webhook_event) || str(args.event);
    if (!eventValue) throw new Error("webhook_event is required");
    return {
        workspaceId: ctx.workspaceId,
        body: {
            name: str(args.name),
            url: url.toString(),
            webhookEvent: webhookEvent(eventValue),
            triggerSourceType: "WORKSPACE_ID",
            triggerSource: [ctx.workspaceId],
        },
    } satisfies ClockifyApi.WebhookRequest;
}

export async function executeSetupWebhook(
    ctx: Context,
    preview: Awaited<ReturnType<typeof setupWebhook>>,
) {
    const webhook = await dispatchedWrite(() => ctx.client.webhooks.create(preview));
    return successResult(
        "clockify_setup_webhook",
        redactWebhook(webhook),
        { workspaceId: ctx.workspaceId },
        {
            entity: "webhook",
            ids: { workspaceId: ctx.workspaceId, webhookId: idOf(webhook) },
            changed: { created: [ref("webhook", webhook, preview.body.name)] },
            next: [
                {
                    tool: "clockify_webhooks_get",
                    args: { webhookId: idOf(webhook) },
                    reason: "Inspect the webhook.",
                },
            ],
        },
    );
}
