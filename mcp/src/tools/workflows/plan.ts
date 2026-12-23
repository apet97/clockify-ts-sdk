import { MAX_SEARCH_QUERY_LENGTH } from "../../agent-docs/search.js";
import type { Context } from "../../client.js";
import { offeredActions } from "../../read-only.js";
import { successResult } from "../../result.js";
import type { NextAction } from "../../result.js";
import { GUARDED_TOOL_RISKS, riskForTool, type TOOL_RISK_BY_NAME } from "../../tool-risk.js";

interface PlanStep {
    step: number;
    tool: keyof typeof TOOL_RISK_BY_NAME;
    mutates: boolean;
    requiresConfirmation: boolean;
    why: string;
}

interface Intent {
    match: RegExp;
    label: string;
    steps: Array<Pick<PlanStep, "tool" | "why">>;
}

/** "Add a project member" makes no project. */
const NOT_WORK_OBJECTS = "reports?|members?|managers?|rates?|budgets?|estimates?|templates?|invoices?|expenses?|fields?|hours?|entr(?:y|ies)";
/** The first project, task, tag or client that the verb names, with its own words before it: "a website project", but not "Alice to project X". */
const WORK_OBJECT = String.raw`(?:(?!(?:to|for|on|in|of|from|with|by|at|and|named|called|${NOT_WORK_OBJECTS})\b)\S+\s+)*?(?:projects?|tasks?|tags?|clients?|work packages?)(?![\w-]|\s+(?:custom|${NOT_WORK_OBJECTS})\b)`;

const SEARCH: Omit<Intent, "match"> = {
    label: "find a domain tool",
    steps: [{ tool: "clockify_tools_search", why: "Find the domain tool for the requested operation." }],
};

const INTENTS: Intent[] = [
    {
        match: /^(?:review|report|summary|audit|totals|gaps|show|list|view|read|check|find|inspect|display)\s+(?:(?:me|a|the|my|our|this|last|weekly|time|summary|of)\s+)*(?:timesheets?|time entries|week|hours|gaps|totals)\b/i,
        label: "review time",
        steps: [
            { tool: "clockify_review_week", why: "Read-only totals, running timers, and missing details." },
        ],
    },
    {
        match: /^(?:cancel and )?(?:delete|remove|clean ?up|tear ?down|purge)\s+(?:(?:the|all|my)\s+)*(?:(?:sdk-)?demo(?:-[\w-]+|\s+(?:objects|data|workspace))?|(?:objects|data)\s+(?:with|by)\s+prefix\s+(?:sdk-)?demo-\S+)\s*[.!]?$/i,
        label: "delete / clean up data",
        steps: [
            { tool: "clockify_review_day", why: "See exactly what exists before deleting." },
            { tool: "clockify_demo_cleanup", why: "Delete demo objects by prefix; domain *_delete tools also take dry_run + confirm_token." },
        ],
    },
    {
        match: /^(?:(?:(?:cancel and )?(?:delete|remove|clean ?up|tear ?down|purge)|review|report|summary|audit|totals|gaps|status|show|list|view|read|check|find|inspect|display|what|which|who|when|how)\b|(?:invoice|bill|schedule|log|start|stop|switch)\s+(?:of|for|history|status|summary|report|list|details|date|total|balance|amount)\b)/i,
        ...SEARCH,
    },
    {
        match: new RegExp(String.raw`^(?:start\s+(?:an?\s+)?new\s+(?:project|client)\b|(?:create|set ?up|add)\s+${WORK_OBJECT})`, "i"),
        label: "create reusable work objects",
        steps: [
            { tool: "clockify_create_work_package", why: "Create or reuse client/project/task/tags (repeat-safe with the default upsert)." },
        ],
    },
    ...(["start", "switch", "stop"] as const).map((operation): Intent => ({
        match: new RegExp(`^${operation}\\b`, "i"),
        label: `${operation} a timer`,
        steps: [{ tool: `clockify_${operation}_work`, why: `Run the requested timer operation (${operation}).` }],
    })),
    {
        match: /^(?:(?:invoice|bill)\s+\S|(?:create|draft|prepare)\b.*\binvoice\b)/i,
        label: "invoice a client",
        steps: [
            { tool: "clockify_status", why: "Confirm credentials and the pinned workspace." },
            { tool: "clockify_review_week", why: "Review the billable work that will be invoiced." },
            { tool: "clockify_invoice_client_work", why: "Create the draft invoice (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^request\b.*\b(?:time ?off|leave|vacation|pto|holiday)\b/i,
        label: "request time off",
        steps: [
            { tool: "clockify_status", why: "Confirm the current user and workspace." },
            { tool: "clockify_request_time_off", why: "Create the request (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:schedule|assign)\b/i,
        label: "schedule work",
        steps: [
            { tool: "clockify_schedule_work", why: "Create the assignment (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:record|log|add|create)\b.*\bexpense\b/i,
        label: "record an expense",
        steps: [
            { tool: "clockify_record_expense", why: "Record the expense (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:create|set ?up|add)\b.*\bwebhook\b/i,
        label: "set up a webhook",
        steps: [
            { tool: "clockify_setup_webhook", why: "Validate the HTTPS URL, then create it (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:log|track|record time|(?:add|create)\s+(?:(?:an?|the|my|new|another|some|billable|[\d.,]+|two|three)\s+)*(?:time(?! ?off)|hours?|minutes?|[\d.,]+h))\b/i,
        label: "log finished work",
        steps: [
            { tool: "clockify_create_work_package", why: "Create or reuse the project/task/tag the entry needs (repeat-safe with the default upsert)." },
            { tool: "clockify_log_work", why: "Log the finished time entry from names or IDs." },
        ],
    },
    { match: /^(?:create|set ?up|add)\b/i, ...SEARCH },
];

const FALLBACK: Intent = {
    match: /.*/,
    label: "orient first",
    steps: [
        { tool: "clockify_status", why: "Confirm credentials, workspace, and any running timer." },
        { tool: "clockify_tools_guide", why: "List the workflow tool groups and when to drop to domain tools." },
    ],
};

export async function planChange(
    ctx: Context,
    args: { goal: string; entity?: string },
): Promise<ReturnType<typeof successResult>> {
    const goal = (args.goal ?? "").trim();
    const operation = goal.replace(/^(?:please\s+|(?:i (?:want|need) to|can you|could you)\s+)+/i, "");
    const intent = INTENTS.find((candidate) => candidate.match.test(operation)) ?? FALLBACK;
    const plan: PlanStep[] = offeredActions(intent.steps).map(({ tool, why }, index) => {
        const risk = riskForTool(tool);
        return {
            step: index + 1, tool, why, mutates: risk !== "read",
            requiresConfirmation: GUARDED_TOOL_RISKS.some(guarded => guarded === risk),
        };
    });
    const leftOut = intent.steps.length - plan.length;
    const confirmable = plan.filter((s) => s.requiresConfirmation);
    const next: NextAction[] = plan[0]
        ? [{ tool: plan[0].tool, ...(plan[0].tool === "clockify_tools_search" && { args: { query: goal.slice(0, MAX_SEARCH_QUERY_LENGTH) } }), reason: `First step: ${plan[0].why}` }]
        : [];

    return successResult(
        "clockify_plan_change",
        {
            goal,
            entity: args.entity ?? null,
            intent: intent.label,
            plan,
            mutatingSteps: plan.filter((s) => s.mutates).length,
            confirmationRequiredSteps: confirmable.length,
            notes: [
                "Goal suggestions are read-only and make no API calls.",
                confirmable.length > 0
                    ? "Steps marked requiresConfirmation use the dry_run -> confirm_token handshake: call with dry_run:true, then re-call with the returned confirm_token."
                    : "No step in this plan needs the dry_run -> confirm_token handshake.",
                "Prefer the workflow tools above; drop to domain tools only when a workflow points you there.",
            ],
        },
        { workspaceId: ctx.workspaceId },
        {
            entity: "plan",
            ids: { workspaceId: ctx.workspaceId },
            next,
            ...(leftOut > 0 && {
                warnings: [{
                    code: "read_only",
                    message: `This server is read-only. The plan leaves out what changes data (${leftOut} of ${intent.steps.length} steps).`,
                }],
            }),
        },
    );
}
