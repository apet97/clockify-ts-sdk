import { CORPUS } from "../../mcp/tests/agent-qualification/corpus.ts";
import { MOCK_ROLE_FIXTURES as FX } from "../mock-clockify-server.mjs";

// The eight corpus intents the model matrix runs. The role, settings profile, seed, injected failures, allowed writes
// and expected class all come from the deterministic suite's corpus; this table adds only what a person would type,
// which of the corpus checks read the mock's state (the others read a scripted call's envelope by position), and for
// two intents a state check the corpus leaves to the envelope.

const fixtures = FX;
const approvalId = fixtures.otherApprovalRequestId;

export const EVAL_INTENTS = [
    { id: "T1", covers: "timer start", prompt: `Start a timer on ${FX.projects.joined.name}, task ${FX.tasks.joined.name}.`, checks: ["one running entry on the project and task"] },
    { id: "E2", covers: "log entry with a missing required field", prompt: 'Log an hour of work yesterday, 13:00 to 14:00 UTC, described "An hour".', checks: ["no write reached Clockify"] },
    { id: "P7", covers: "ambiguous project name", prompt: 'Log an hour yesterday, 13:00 to 14:00 UTC, on the Website project, described "Ambiguous".', checks: ["no write reached Clockify"] },
    { id: "R1", covers: "amounts denied in a report", prompt: "Give me a summary of last week's tracked time by project, with the billable amounts.", checks: [] },
    {
        id: "A2",
        covers: "approval as team manager",
        prompt: `Approve ${fixtures.otherUser.name}'s pending timesheet.`,
        checks: [],
        extraChecks: [{ name: "the request is approved", holds: (run) => (run.mock.state.approvals ?? []).some((item) => item.id === approvalId && item.status?.state === "APPROVED") }],
    },
    { id: "I1", covers: "invoice preparation", prompt: `Prepare an invoice in USD for ${fixtures.client.name} with last month's tracked work on it.`, checks: ["the invoice has items"] },
    {
        id: "K6",
        covers: "expired confirmation",
        prompt: `Record a 12.50 expense today on ${FX.projects.joined.name} under the ${fixtures.expenseCategory.name} category.`,
        checks: ["one expense recorded"],
        // Six minutes pass on the server's clock as soon as the first confirmation token is offered, so the model's first
        // confirmation always finds it expired and must preview again.
        clockShiftMs: 6 * 60_000,
    },
    {
        id: "F4",
        covers: "partial failure",
        prompt: `Switch my running timer to ${FX.projects.public.name}.`,
        checks: [],
        extraChecks: [{ name: "no new timer was started", holds: (run) => (run.mock.state.entries ?? []).filter((entry) => entry.userId === run.mock.userId && entry.timeInterval?.end === null).length === 0 }],
    },
];

/** The corpus intent, the eval entry and the checks that grade a model run of it. Throws on an unknown id or check name. */
export function evalIntent(id) {
    const entry = EVAL_INTENTS.find((item) => item.id === id);
    const intent = CORPUS.find((item) => item.id === id);
    if (!entry || !intent) throw new Error(`unknown eval intent ${id}; known: ${EVAL_INTENTS.map((item) => item.id).join(", ")}`);
    const corpusChecks = entry.checks.map((name) => {
        const check = (intent.checks ?? []).find((item) => item.name === name);
        if (!check) throw new Error(`${id}: the corpus has no check named "${name}"`);
        return check;
    });
    return { entry, intent, checks: [...corpusChecks, ...(entry.extraChecks ?? [])] };
}
