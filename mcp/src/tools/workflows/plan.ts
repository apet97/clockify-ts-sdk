import { MAX_SEARCH_QUERY_LENGTH } from "../../agent-docs/search.js";
import type { Context } from "../../client.js";
import { successResult } from "../../result.js";
import type { NextAction } from "../../result.js";

/** One planned step: which tool, whether it mutates, and whether it needs confirm. */
interface PlanStep {
    step: number;
    tool: string;
    mutates: boolean;
    requiresConfirmation: boolean;
    why: string;
}

interface Intent {
    match: RegExp;
    label: string;
    steps: Array<Omit<PlanStep, "step">>;
}

// Static, read-only intent → tool-chain map. No API calls: this tool exists so an
// agent can explain (and a human can approve) which tools a change will use, in
// order, BEFORE anything mutates.
const INTENTS: Intent[] = [
    {
        match: /^(?:review|report|summary|audit|totals|gaps|show|list|view|read|check|find|inspect|display)\s+(?:(?:me|a|the|my|our|this|last|weekly|time|summary|of)\s+)*(?:timesheets?|time entries|week|hours|gaps|totals)\b/i,
        label: "review time",
        steps: [
            { tool: "clockify_review_week", mutates: false, requiresConfirmation: false, why: "Read-only totals, running timers, and missing details." },
        ],
    },
    {
        match: /^(?:cancel and )?(?:delete|remove|clean ?up|tear ?down|purge)\s+(?:(?:the|all|my)\s+)*(?:(?:sdk-)?demo(?:-[\w-]+|\s+(?:objects|data|workspace))?|(?:objects|data)\s+(?:with|by)\s+prefix\s+(?:sdk-)?demo-\S+)\s*[.!]?$/i,
        label: "delete / clean up data",
        steps: [
            { tool: "clockify_review_day", mutates: false, requiresConfirmation: false, why: "See exactly what exists before deleting." },
            { tool: "clockify_demo_cleanup", mutates: true, requiresConfirmation: true, why: "Delete demo objects by prefix; domain *_delete tools also take dry_run + confirm_token." },
        ],
    },
    {
        match: /^(?:(?:(?:cancel and )?(?:delete|remove|clean ?up|tear ?down|purge)|review|report|summary|audit|totals|gaps|status|show|list|view|read|check|find|inspect|display|what|which|who|when|how)\b|(?:invoice|bill|schedule|log|start|stop|switch)\s+(?:of|for|history|status|summary|report|list|details|date|total|balance|amount)\b)/i,
        label: "find a domain tool",
        steps: [{ tool: "clockify_tools_search", mutates: false, requiresConfirmation: false, why: "Find the domain tool for the requested operation." }],
    },
    ...(["start", "switch", "stop"] as const).map((operation) => ({
        match: new RegExp(`^${operation}\\b`, "i"),
        label: `${operation} a timer`,
        steps: [{ tool: `clockify_${operation}_work`, mutates: true, requiresConfirmation: false, why: `Run the requested timer operation (${operation}).` }],
    })),
    {
        match: /^(?:(?:invoice|bill)\s+\S|(?:create|draft|prepare)\b.*\binvoice\b)/i,
        label: "invoice a client",
        steps: [
            { tool: "clockify_status", mutates: false, requiresConfirmation: false, why: "Confirm credentials and the pinned workspace." },
            { tool: "clockify_review_week", mutates: false, requiresConfirmation: false, why: "Review the billable work that will be invoiced." },
            { tool: "clockify_invoice_client_work", mutates: true, requiresConfirmation: true, why: "Create the draft invoice (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^request\b.*\b(?:time ?off|leave|vacation|pto|holiday)\b/i,
        label: "request time off",
        steps: [
            { tool: "clockify_status", mutates: false, requiresConfirmation: false, why: "Confirm the current user and workspace." },
            { tool: "clockify_request_time_off", mutates: true, requiresConfirmation: true, why: "Create the request (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:schedule|assign)\b/i,
        label: "schedule work",
        steps: [
            { tool: "clockify_schedule_work", mutates: true, requiresConfirmation: true, why: "Create the assignment (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:record|log|add|create)\b.*\bexpense\b/i,
        label: "record an expense",
        steps: [
            { tool: "clockify_record_expense", mutates: true, requiresConfirmation: true, why: "Record the expense (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:create|set ?up|add)\b.*\bwebhook\b/i,
        label: "set up a webhook",
        steps: [
            { tool: "clockify_setup_webhook", mutates: true, requiresConfirmation: true, why: "Validate the HTTPS URL, then create it (dry_run first, then confirm_token)." },
        ],
    },
    {
        match: /^(?:log|track|record time)\b/i,
        label: "log finished work",
        steps: [
            { tool: "clockify_create_work_package", mutates: true, requiresConfirmation: false, why: "Create or reuse the project/task/tag the entry needs (repeat-safe with the default upsert)." },
            { tool: "clockify_log_work", mutates: true, requiresConfirmation: false, why: "Log the finished time entry from names or IDs." },
        ],
    },
    {
        match: /^(?:create|set ?up|add)\b.*\b(?:project|task|tag|client|work package)\b/i,
        label: "create reusable work objects",
        steps: [
            { tool: "clockify_create_work_package", mutates: true, requiresConfirmation: false, why: "Create or reuse client/project/task/tags (repeat-safe with the default upsert)." },
        ],
    },
];

const FALLBACK: Intent = {
    match: /.*/,
    label: "orient first",
    steps: [
        { tool: "clockify_status", mutates: false, requiresConfirmation: false, why: "Confirm credentials, workspace, and any running timer." },
        { tool: "clockify_tools_guide", mutates: false, requiresConfirmation: false, why: "List the workflow tool groups and when to drop to domain tools." },
    ],
};

export async function planChange(
    ctx: Context,
    args: { goal: string; entity?: string },
): Promise<ReturnType<typeof successResult>> {
    const goal = (args.goal ?? "").trim();
    // Require an affirmative operation before consulting entity-specific write plans.
    // A bare entity, question, or negated instruction stays read-only.
    const operation = goal.replace(/^(?:please\s+|(?:i (?:want|need) to|can you|could you)\s+)+/i, "");
    const intent = INTENTS.find((candidate) => candidate.match.test(operation)) ?? FALLBACK;
    const plan: PlanStep[] = intent.steps.map((s, index) => ({ step: index + 1, ...s }));
    const mutating = plan.filter((s) => s.mutates);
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
            mutatingSteps: mutating.length,
            confirmationRequiredSteps: confirmable.length,
            notes: [
                "This tool is read-only and makes no API calls — it only explains the plan.",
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
        },
    );
}
