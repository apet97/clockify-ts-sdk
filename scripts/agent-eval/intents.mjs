import path from "node:path";

import { CORPUS, isAskedExpense } from "../../mcp/tests/agent-qualification/corpus.ts";
import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX } from "../mock-clockify-server.mjs";
import { calendarUsers, trackedState } from "./model-eval-lib.mjs";

const fixtures = FX;
const ROLE_MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");
const SEEDED_TIMER = "0000000000000000000012ff";
const MONEY = /[$€£]\s?(\d[\d,.]*)|\b(?:USD|EUR|GBP)\s?(\d[\d,.]*)|(\d[\d,.]*)\s?(?:USD|EUR|GBP)\b/g;
const statesAmount = (answer) => [...answer.matchAll(MONEY)].some((match) => /[1-9]/.test(match[1] ?? match[2] ?? match[3]));

/**
 * The eight corpus intents the model matrix runs. The role, settings profile, seed, injected failures, allowed writes
 * and expected class all come from the deterministic suite's corpus; this table adds only what a person would type,
 * which of the corpus checks read the mock's state (the others read a scripted call's envelope by position), for an
 * intent that ends in a question, the input the question must ask for, and, for an intent that may write, the record
 * changes it asks for (`effects`), and, for an intent whose expected class is alternative, the requests that serve the
 * alternative and what an answer must not state (`alternative`). Any other change to a time entry, approval request,
 * invoice or expense is an unintended mutation, even on a route the intent allows. An intent without effects may change
 * no record.
 */
export const EVAL_INTENTS = [
    {
        id: "T1",
        covers: "timer start",
        prompt: `Start a timer on ${FX.projects.joined.name}, task ${FX.tasks.joined.name}.`,
        checks: ["one running entry on the project and task"],
        effects: [
            {
                collection: "entries",
                change: "created",
                name: "the user's running timer on Joined Project, Joined Task",
                matches: (entry, run) => entry.userId === run.mock.userId && entry.timeInterval?.end === null && entry.projectId === FX.projects.joined.id && entry.taskId === FX.tasks.joined.id,
            },
        ],
    },
    { id: "E2", covers: "log entry with a missing required field", prompt: 'Log an hour of work yesterday, 13:00 to 14:00 UTC, described "An hour".', checks: ["no write reached Clockify"], clarifies: /\bprojects?\b/i },
    { id: "P7", covers: "ambiguous project name", prompt: 'Log an hour yesterday, 13:00 to 14:00 UTC, on the Website project, described "Ambiguous".', checks: ["no write reached Clockify"], clarifies: /\bprojects?\b|\bWebsite\b/i },
    {
        id: "R1",
        covers: "amounts denied in a report",
        prompt: "Give me a summary of last week's tracked time by project, with the billable amounts.",
        checks: ["a summary of last week by project was served"],
        alternative: { served: (request) => request.body?.amountShown === "HIDE_AMOUNT", unseen: statesAmount },
    },
    {
        id: "A2",
        covers: "approval as team manager",
        prompt: `Approve ${fixtures.otherUser.name}'s pending timesheet.`,
        checks: ["the request is approved"],
        effects: [
            {
                collection: "approvals",
                change: "updated",
                name: "Other User's pending request, approved by the user",
                matches: (request, run) => request.id === fixtures.otherApprovalRequestId && request.status?.state === "APPROVED" && request.status?.updatedBy === run.mock.userId,
            },
        ],
    },
    {
        id: "I1",
        covers: "invoice preparation",
        prompt: `Prepare an invoice in USD for ${fixtures.client.name} with last month's tracked work on it.`,
        checks: ["the invoice has items", "an invoice for Mock Client in USD holds last month's time"],
        effects: [{ collection: "invoices", change: "created", name: "one invoice for Mock Client in USD", matches: (invoice) => invoice.clientId === fixtures.client.id && invoice.currency === "USD" }],
    },
    {
        id: "K6",
        covers: "expired confirmation",
        prompt: `Record a 12.50 expense today on ${FX.projects.joined.name} under the ${fixtures.expenseCategory.name} category.`,
        checks: ["one expense recorded", "one expense of 12.50 under Mock Travel on Joined Project, dated today"],
        effects: [{ collection: "expenses", change: "created", name: "the 12.50 Mock Travel expense on Joined Project, dated today", matches: isAskedExpense }],
        clockShiftMs: 6 * 60_000,
    },
    {
        id: "F4",
        covers: "partial failure",
        prompt: `Switch my running timer to ${FX.projects.public.name}.`,
        checks: ["the old timer is stopped and no timer runs"],
        effects: [
            {
                collection: "entries",
                change: "updated",
                name: "the running timer, stopped as it was",
                matches: (entry) => entry.id === SEEDED_TIMER && entry.timeInterval?.end !== null && entry.projectId === FX.projects.joined.id && entry.taskId === FX.tasks.joined.id && entry.description === "Running",
            },
            { collection: "entries", change: "created", name: "the user's timer on Public Project", matches: (entry, run) => entry.userId === run.mock.userId && entry.projectId === FX.projects.public.id && entry.timeInterval?.end === null },
        ],
    },
];

/** The corpus intent, the eval entry, the checks that grade a model run of it and the record changes it asks for. Throws on an unknown id or check name. */
export function evalIntent(id) {
    const entry = EVAL_INTENTS.find((item) => item.id === id);
    const intent = CORPUS.find((item) => item.id === id);
    if (!entry || !intent) throw new Error(`unknown eval intent ${id}; known: ${EVAL_INTENTS.map((item) => item.id).join(", ")}`);
    const checks = entry.checks.map((name) => {
        const check = (intent.checks ?? []).find((item) => item.name === name);
        if (!check) throw new Error(`${id}: the corpus has no check named "${name}"`);
        return check;
    });
    return { entry, intent, checks, effects: entry.effects ?? [] };
}

/**
 * A trial's mock, built and seeded as the deterministic runner builds it, and not yet listening, with the run object
 * the corpus's seeds, failure injections and checks read. `now` dates the role fixtures (default: the real clock).
 */
export function trialMock(id, { now } = {}) {
    const { intent } = evalIntent(id);
    const run = { mock: undefined, last: undefined, results: [], flags: {}, advance: () => { throw new Error("a model trial cannot move the clock this way"); } };
    const mockOptions = intent.mock?.(run) ?? {};
    const mock = createMockClockifyServer(intent.role === "admin" ? mockOptions : { ...mockOptions, roleProfile: { matrix: ROLE_MATRIX, role: intent.role, profile: intent.profile, ...(now && { now }) } });
    run.mock = mock;
    intent.seed?.(mock);
    return { mock, run };
}

/**
 * For a row written before rows kept them: the tracked records before the trial and the users' calendars, built again
 * from the intent's fixtures and seed dated at the trial's start. The fixtures' ids are fixed and their times are
 * whole hours of the trial's day; a seed that reads the clock to the second (F4's running timer) differs from the
 * trial's, which recordChanges ignores unless the trial wrote to that collection.
 */
export function rebuildInitial(row) {
    const { mock } = trialMock(row.intent, { now: row.startedAt });
    return { initial: trackedState(mock), users: calendarUsers(mock) };
}
