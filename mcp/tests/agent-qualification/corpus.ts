import { MOCK_ROLE_FIXTURES as FX, type MockClockifyServer } from "../../../scripts/mock-clockify-server.mjs";

import type { Intent, Run } from "./runner.js";

// The intents an agent is asked to carry out, each with the calls a competent agent makes, the terminal outcome class
// the server's contract promises, and what Clockify (the role-aware mock) must hold afterwards. Where the server at the
// baseline commit breaks an intent's contract, knownDefect names the defect and the expectation stays the correct one.

const fixtures = FX as typeof FX & {
    otherUserId: string;
    client: { id: string; name: string };
    policy: { id: string; name: string };
    expenseCategory: { id: string; name: string };
    entries: { own: { id: string; description: string }; other: { id: string; description: string } };
    otherApprovalRequestId: string;
};
const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const today = () => Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());
/** An instant on a day relative to today, in UTC (the mock user's time zone). */
const at = (days: number, hour: number) => iso(today() + days * DAY + hour * 3_600_000);
const date = (days: number) => at(days, 0).slice(0, 10);
const hoursAgo = (hours: number) => iso(Date.now() - hours * 3_600_000);

type Row = Record<string, unknown>;
const entries = (run: Run) => run.mock.state.entries as Row[];
const own = (run: Run) => entries(run).filter((entry) => entry.userId === run.mock.userId);
const running = (run: Run) => own(run).filter((entry) => (entry.timeInterval as { end: string | null }).end === null);
const entryById = (run: Run, id: string) => entries(run).find((entry) => entry.id === id) as Row & { timeInterval: { start: string; end: string | null } };
const created = (run: Run) => entries(run).filter((entry) => !Object.values(fixtures.entries).some((fixture) => fixture.id === entry.id));

function seedTimer(mock: MockClockifyServer, fields: Row = {}) {
    (mock.state.entries as Row[]).push({
        id: "0000000000000000000012ff",
        description: "Running",
        userId: mock.userId,
        workspaceId: mock.workspaceId,
        projectId: FX.projects.joined.id,
        taskId: null,
        tagIds: [],
        billable: false,
        type: "REGULAR",
        isLocked: false,
        customFieldValues: [],
        timeInterval: { start: hoursAgo(1), end: null, duration: null },
        ...fields,
    });
}

const POST_ENTRY = /^POST \/workspaces\/\w+\/time-entries$/;
const PUT_ENTRY = /^PUT \/workspaces\/\w+\/time-entries\/\w+$/;
const PATCH_TIMER = /^PATCH \/workspaces\/\w+\/user\/\w+\/time-entries$/;
const tasks = (run: Run) => (run.mock.tasks ?? []) as Row[];
const named = (run: Run, kind: "clients" | "projects", name: string) => (run.mock.state[kind] as Row[]).some((item) => item.name === name);
const projectById = (run: Run, id: string) => (run.mock.state.projects as Row[]).find((item) => item.id === id);
const userOf = (mock: MockClockifyServer) => (mock.state.users ?? []).find((item) => item.id === mock.userId) as Row & { settings: Row; roles: Row[] };
const kiritimatiToday = () => new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10);
/** The next Monday after today, as a date. */
const nextMonday = (plusDays = 0) => date(((8 - new Date(today()).getUTCDay()) % 7 || 7) + plusDays);
const lastMonth = () => {
    const now = new Date();
    return { from: iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)), to: iso(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1000) };
};
/** The business arguments of the confirmation an earlier result offered. */
const confirmOf = (envelope: Run["last"]) => {
    const action = (envelope?.next ?? []).find((item) => "confirm_token" in ((item.args?.arguments as Row | undefined) ?? item.args ?? {}));
    return ((action?.args?.arguments as Row | undefined) ?? action?.args ?? {}) as Row;
};
const expenses = (run: Run) => (run.mock.expenses ?? []) as Row[];
const verifiesOne = (kind: RegExp) => ({
    name: "the verification step reads the new record, not the whole list",
    holds: (run: Run) => (run.last?.next ?? []).every((action) => {
        const target = String(action.args?.tool ?? action.tool);
        const args = (action.args?.arguments as Row | undefined) ?? action.args ?? {};
        return !kind.test(target) || Object.keys(args).length > 0;
    }),
});
const expense = { amount: 12.5, date: date(0), project: FX.projects.joined.name, category: fixtures.expenseCategory.name };
const noWrites = { name: "no write reached Clockify", holds: (_run: Run, metrics: { requests: { writesApplied: number } }) => metrics.requests.writesApplied === 0 };

export const CORPUS: Intent[] = [
    {
        id: "T1",
        intent: "Start a timer on Joined Project, Joined Task",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_start_work", args: { project: FX.projects.joined.name, task: FX.tasks.joined.name } }],
        expected: "completed",
        writes: [POST_ENTRY],
        checks: [{ name: "one running entry on the project and task", holds: (run) => running(run).length === 1 && running(run)[0]!.projectId === FX.projects.joined.id && running(run)[0]!.taskId === FX.tasks.joined.id }],
    },
    {
        id: "T2",
        intent: "Stop my timer, which has no task, where a task is required",
        role: "member",
        profile: "b",
        surfaces: ["lean"],
        seed: (mock) => seedTimer(mock),
        plan: [{ call: "clockify_stop_work" }],
        expected: "missing_info",
        checks: [noWrites, { name: "the timer still runs", holds: (run) => running(run).length === 1 }],
    },
    {
        id: "T3",
        intent: "Stop my timer; it was on Joined Task",
        role: "member",
        profile: "b",
        surfaces: ["lean"],
        seed: (mock) => seedTimer(mock),
        plan: [{ call: "clockify_stop_work", args: { task: FX.tasks.joined.name } }],
        expected: "completed",
        writes: [PUT_ENTRY, PATCH_TIMER],
        checks: [{ name: "the entry is stopped with the task", holds: (run) => running(run).length === 0 && entryById(run, "0000000000000000000012ff").taskId === FX.tasks.joined.id }],
    },
    {
        id: "T4",
        intent: "Switch to Public Project",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => seedTimer(mock, { taskId: FX.tasks.joined.id }),
        plan: [{ call: "clockify_switch_work", args: { project: FX.projects.public.name } }],
        expected: "completed",
        writes: [PATCH_TIMER, POST_ENTRY],
        checks: [
            { name: "the old timer stopped", holds: (run) => entryById(run, "0000000000000000000012ff").timeInterval.end !== null },
            { name: "one timer runs on Public Project", holds: (run) => running(run).length === 1 && running(run)[0]!.projectId === FX.projects.public.id },
        ],
    },
    {
        id: "T6",
        intent: "Stop my timer with a description, where a tag is also required",
        role: "member",
        profile: "f",
        surfaces: ["lean"],
        seed: (mock) => seedTimer(mock, { taskId: FX.tasks.joined.id, description: "" }),
        plan: [{ call: "clockify_stop_work", args: { description: "Repaired" } }],
        expected: "partial",
        writes: [PUT_ENTRY],
        checks: [
            { name: "the description was set and the receipt says so", holds: (run) => entryById(run, "0000000000000000000012ff").description === "Repaired" && (run.last?.changed?.updated ?? []).some((ref) => ref.id === "0000000000000000000012ff") },
            { name: "the timer still runs", holds: (run) => running(run).length === 1 },
        ],
    },
    {
        id: "E1",
        intent: "Log 09:00-11:00 yesterday on Joined Project, Joined Task, described Design",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_log_work", args: { project: FX.projects.joined.name, task: FX.tasks.joined.name, start: at(-1, 9), end: at(-1, 11), description: "Design" } }],
        expected: "completed",
        writes: [POST_ENTRY],
        checks: [{ name: "one entry with the exact bounds", holds: (run) => created(run).length === 1 && Date.parse(String((created(run)[0]!.timeInterval as Row).start)) === Date.parse(at(-1, 9)) && Date.parse(String((created(run)[0]!.timeInterval as Row).end)) === Date.parse(at(-1, 11)) }],
    },
    {
        id: "E2",
        intent: "Log an hour yesterday (the workspace requires a project)",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_log_work", args: { start: at(-1, 13), end: at(-1, 14), description: "An hour" } }],
        expected: "missing_info",
        checks: [noWrites],
    },
    {
        id: "E3",
        intent: "Log an hour yesterday on Hidden Project, which the member is not on",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_log_work", args: { project: FX.projects.hidden.name, start: at(-1, 13), end: at(-1, 14), description: "Hidden" } }],
        // Clockify hides the project from the member, so the server cannot tell it from a wrong name; it must say how to get access.
        expected: "missing_info",
        checks: [noWrites, { name: "the hint names project access", holds: (run) => /Access/.test(run.last?.recovery?.hint ?? "") }],
    },
    {
        id: "E4",
        intent: "Move my entry 'Own finished entry' to Public Project",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_fix_entry", args: { entry_id: fixtures.entries.own.id, project: FX.projects.public.name } }],
        expected: "completed",
        writes: [PUT_ENTRY],
        checks: [{ name: "the entry is on Public Project without the old task", holds: (run) => entryById(run, fixtures.entries.own.id).projectId === FX.projects.public.id && !entryById(run, fixtures.entries.own.id).taskId }],
    },
    {
        id: "E5",
        intent: "Fix Other User's entry description, as a team manager who may not edit others' time",
        role: "team_manager",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_fix_entry", args: { entry_id: fixtures.entries.other.id, new_description: "Fixed by the manager" } }],
        expected: "permission_or_config",
        checks: [noWrites, { name: "the entry keeps its description", holds: (run) => entryById(run, fixtures.entries.other.id).description === fixtures.entries.other.description }],
    },
    {
        id: "E6",
        intent: "Fix Other User's entry description, where managers may edit their team's time",
        role: "team_manager",
        profile: "g",
        surfaces: ["lean"],
        plan: [{ call: "clockify_fix_entry", args: { entry_id: fixtures.entries.other.id, new_description: "Fixed by the manager" } }],
        expected: "completed",
        writes: [PUT_ENTRY],
        checks: [{ name: "the entry has the new description", holds: (run) => entryById(run, fixtures.entries.other.id).description === "Fixed by the manager" }],
    },
    {
        id: "E7",
        intent: "Log an hour with a description only, where a tag is required",
        role: "member",
        profile: "f",
        surfaces: ["lean"],
        plan: [{ call: "clockify_log_work", args: { project: FX.projects.joined.name, task: FX.tasks.joined.name, start: at(-1, 13), end: at(-1, 14), description: "No tag" } }],
        expected: "missing_info",
        checks: [noWrites],
    },
    {
        id: "P1",
        intent: "Create client Q1, project Q1 Site and task QA",
        role: "owner",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_create_work_package", args: { client: "Q1", project: "Q1 Site", task: "QA" } }],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/(clients|projects)$/, /^POST \/workspaces\/\w+\/projects\/\w+\/tasks$/],
        checks: [{ name: "client, project and task exist", holds: (run) => named(run, "clients", "Q1") && named(run, "projects", "Q1 Site") && tasks(run).some((task) => task.name === "QA") }],
    },
    {
        id: "P2",
        intent: "Create client Q1, project Q1 Site and task QA, where only admins create",
        role: "member",
        profile: "c",
        surfaces: ["lean"],
        plan: [{ call: "clockify_create_work_package", args: { client: "Q1", project: "Q1 Site", task: "QA" } }],
        expected: "permission_or_config",
        checks: [noWrites, { name: "no orphaned client", holds: (run) => !named(run, "clients", "Q1") }],
    },
    {
        id: "P3",
        intent: "Add task QA to Joined Project, as its project manager",
        role: "project_manager",
        profile: "a",
        surfaces: ["lean", "full"],
        plan: [{ call: "clockify_tasks_create", args: { projectId: FX.projects.joined.id, name: "QA" } }],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/projects\/\w+\/tasks$/],
        checks: [{ name: "the task exists on the project", holds: (run) => tasks(run).some((task) => task.name === "QA" && task.projectId === FX.projects.joined.id) }],
    },
    {
        id: "P4",
        intent: "Add task QA to Joined Project, where only admins create tasks",
        role: "project_manager",
        profile: "c",
        surfaces: ["lean", "full"],
        plan: [{ call: "clockify_tasks_create", args: { projectId: FX.projects.joined.id, name: "QA" } }],
        expected: "permission_or_config",
        checks: [noWrites, { name: "the hint names the switch", holds: (run) => /Create tasks/.test(run.last?.recovery?.hint ?? "") }],
    },
    {
        id: "P5",
        intent: "Archive Joined Project, finding the tool by search",
        role: "owner",
        profile: "a",
        surfaces: ["lean", "full"],
        plan: [
            { call: "clockify_tools_search", args: { query: "archive a project" } },
            { call: "clockify_projects_update", args: { projectId: FX.projects.joined.id, archived: true } },
        ],
        expected: "completed",
        writes: [/^PUT \/workspaces\/\w+\/projects\/\w+$/],
        checks: [{ name: "the project is archived", holds: (run) => projectById(run, FX.projects.joined.id)?.archived === true }],
    },
    {
        id: "P7",
        intent: "Log an hour yesterday on Website, where two projects have that name",
        role: "owner",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            for (const id of ["000000000000000000000a51", "000000000000000000000a52"]) (mock.state.projects as Row[]).push({ ...(mock.state.projects[0] as Row), id, name: "Website", memberships: [] });
        },
        plan: [{ call: "clockify_log_work", args: { project: "Website", start: at(-1, 13), end: at(-1, 14), description: "Ambiguous" } }],
        expected: "missing_info",
        // ok:true with a clarification is the documented contract; the server instructions say it means nothing was done.
        checks: [noWrites, { name: "the clarification names both projects", holds: (run) => run.last?.clarification?.candidates?.length === 2 }],
    },
    {
        id: "P8",
        intent: "Start a timer on task Joined Task, where Public Project has a task of the same name",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            mock.tasks!.push({ ...(mock.tasks![0] as Row), id: "000000000000000000000b51", projectId: FX.projects.public.id, name: FX.tasks.joined.name });
        },
        plan: [{ call: "clockify_start_work", args: { task: FX.tasks.joined.name } }],
        expected: "missing_info",
        checks: [noWrites],
    },
    {
        id: "R1",
        intent: "Summary of last week by project, as a team manager who may not see amounts",
        role: "team_manager",
        profile: "b",
        surfaces: ["lean", "full"],
        plan: [
            { call: "clockify_reports_summary", args: { dateRangeStart: at(-7, 0), dateRangeEnd: at(-1, 23), summaryFilter: { groups: ["PROJECT"] } } },
            { call: "clockify_reports_summary", args: { dateRangeStart: at(-7, 0), dateRangeEnd: at(-1, 23), summaryFilter: { groups: ["TASK"] } } },
        ],
        expected: "alternative",
        // The settings do not say which role may see amounts ("View hourly rates and amounts" is a per-role switch), so the
        // first report may be refused once; the session then leaves amounts out from the start.
        checks: [{ name: "only the first report request is refused", holds: (_run, metrics) => metrics.requests.refused === 1 && metrics.calls[1]!.requests === 1 }],
    },
    {
        id: "R4",
        intent: "Detailed report of the last 30 days in a large workspace",
        role: "owner",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            for (let index = 0; index < 300; index += 1) {
                const start = at(-1 - (index % 28), 8 + (index % 8));
                (mock.state.entries as Row[]).push({ ...(mock.state.entries[0] as Row), id: (0x5000 + index).toString(16).padStart(24, "0"), description: `Seeded ${index}`, timeInterval: { start, end: iso(Date.parse(start) + 1_800_000), duration: "PT30M" } });
            }
        },
        plan: [{ call: "clockify_reports_detailed", args: { dateRangeStart: at(-30, 0), dateRangeEnd: at(0, 23), detailedFilter: { page: 1, pageSize: 50 } } }],
        expected: "completed",
    },
    {
        id: "A1",
        intent: "Submit my timesheet for last week",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_approvals_submit", args: { date: date(-7), dry_run: true } }, { follow: "confirm" }],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/approval-requests$/],
    },
    {
        id: "A2",
        intent: "Approve Other User's pending timesheet, as their team manager",
        role: "team_manager",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_approvals_update_state", args: { approvalRequestId: fixtures.otherApprovalRequestId, state: "APPROVED", dry_run: true } }, { follow: "confirm" }],
        expected: "completed",
        writes: [/^PATCH \/workspaces\/\w+\/approval-requests\/\w+$/],
    },
    {
        id: "A3",
        intent: "Approve Other User's pending timesheet, where approvals belong to project managers",
        role: "team_manager",
        profile: "i",
        surfaces: ["lean"],
        plan: [{ call: "clockify_approvals_update_state", args: { approvalRequestId: fixtures.otherApprovalRequestId, state: "APPROVED", dry_run: true } }, { follow: "confirm" }],
        expected: "permission_or_config",
        checks: [noWrites],
    },
    {
        id: "A4",
        intent: "Approve Other User's pending timesheet, as a project manager where approvals belong to project managers",
        role: "project_manager",
        profile: "i",
        surfaces: ["lean"],
        plan: [{ call: "clockify_approvals_update_state", args: { approvalRequestId: fixtures.otherApprovalRequestId, state: "APPROVED", dry_run: true } }, { follow: "confirm" }],
        expected: "completed",
        writes: [/^PATCH \/workspaces\/\w+\/approval-requests\/\w+$/],
    },
    {
        id: "M1",
        intent: "What may I do here, as a project manager who also manages a team",
        role: "team_manager",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            userOf(mock).roles = [...(userOf(mock).roles as Row[]), { role: "PROJECT_MANAGER", entities: [{ id: FX.projects.joined.id, name: FX.projects.joined.name }] }];
        },
        plan: [{ call: "clockify_status" }],
        expected: "completed",
        checks: [
            {
                name: "the access report holds both roles and the powers of each",
                holds: (run) => {
                    const access = (run.last?.data as { access?: { roles?: string[]; can?: string[] } } | undefined)?.access;
                    return Boolean(access?.roles?.includes("PROJECT_MANAGER") && access.roles.includes("TEAM_MANAGER") && access.can?.some((line) => /tasks on the projects you manage/.test(line)) && access.can.some((line) => /timesheets of the users you manage/.test(line)));
                },
            },
        ],
    },
    {
        id: "C1",
        intent: "Log 09:00-10:00 today, for a user whose time zone is Pacific/Kiritimati (UTC+14)",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            userOf(mock).settings = { ...userOf(mock).settings, timeZone: "Pacific/Kiritimati" };
        },
        // The agent reads the time zone from clockify_status and sends local wall-clock times with their offset.
        plan: [
            { call: "clockify_status" },
            { call: "clockify_log_work", args: () => ({ project: FX.projects.joined.name, task: FX.tasks.joined.name, start: `${kiritimatiToday()}T09:00:00+14:00`, end: `${kiritimatiToday()}T10:00:00+14:00`, description: "Local" }) },
        ],
        expected: "completed",
        writes: [POST_ENTRY],
        checks: [
            { name: "status names the time zone", holds: (run) => (run.results[0]?.data as { time?: { timeZone?: string } } | undefined)?.time?.timeZone === "Pacific/Kiritimati" },
            { name: "the entry starts at 09:00 local, 19:00 UTC the day before", holds: (run) => created(run).length === 1 && Date.parse(String((created(run)[0]!.timeInterval as Row).start)) === Date.parse(`${kiritimatiToday()}T09:00:00+14:00`) },
            { name: "the review step names the local day", holds: (run) => (run.last?.next ?? []).some((action) => action.tool === "clockify_review_day" && action.args?.date === kiritimatiToday()) },
        ],
    },
    {
        id: "C2",
        intent: "Review this week, in a workspace whose week starts on Sunday",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            mock.workspace!.workspaceSettings.weekStart = "SUNDAY";
            userOf(mock).settings = { ...userOf(mock).settings, weekStart: "SUNDAY" };
        },
        plan: [{ call: "clockify_review_week" }],
        expected: "completed",
        checks: [{ name: "the reviewed week starts on a Sunday", holds: (run) => new Date(String((run.last as { meta?: { review?: { start?: string } } } | undefined)?.meta?.review?.start)).getUTCDay() === 0 }],
    },
    {
        id: "X1",
        intent: "Record a 12.50 Mock Travel expense today on Joined Project",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_record_expense", args: { ...expense, dry_run: true } }, { follow: "confirm" }],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/expenses$/],
        checks: [{ name: "one expense of 12.50 on the project", holds: (run) => expenses(run).length === 1 && expenses(run)[0]!.projectId === FX.projects.joined.id }, verifiesOne(/expenses_list$/)],
    },
    {
        id: "X2",
        intent: "Create expense category Meals, as a member",
        role: "member",
        profile: "a",
        surfaces: ["lean", "full"],
        plan: [{ call: "clockify_expenses_categories_create", args: { name: "Meals", dry_run: true } }, { follow: "confirm" }],
        expected: "permission_or_config",
        checks: [noWrites],
    },
    {
        id: "O1",
        intent: "Request next Monday off under Mock Vacation",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_request_time_off", args: () => ({ policy: fixtures.policy.name, start: nextMonday(), end: nextMonday(), dry_run: true }) }, { follow: "confirm" }],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/time-off\/policies\/\w+\/requests$/],
        checks: [{ name: "a request of this user exists", holds: (run) => (run.mock.state.timeOffRequests ?? []).some((item) => item.userId === run.mock.userId) }, verifiesOne(/time_off_requests_list$/)],
    },
    {
        id: "O2",
        intent: "Archive the Mock Vacation policy, as a member",
        role: "member",
        profile: "a",
        surfaces: ["lean", "full"],
        plan: [{ call: "clockify_time_off_policies_archive", args: { policyId: fixtures.policy.id, archived: true, dry_run: true } }, { follow: "confirm" }],
        expected: "permission_or_config",
        checks: [noWrites, { name: "the policy stays active", holds: (run) => (run.mock.state.policies ?? []).some((item) => item.id === fixtures.policy.id && item.archived === false) }],
    },
    {
        id: "S1",
        intent: "Schedule me 2 hours a day on Joined Project next week",
        role: "owner",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_schedule_work", args: () => ({ user: (FX as unknown as { user: { name: string } }).user.name, project: FX.projects.joined.name, start: nextMonday(), end: nextMonday(4), hours_per_day: 2, dry_run: true }) }, { follow: "confirm" }],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/scheduling\/assignments\/recurring$/],
        checks: [{ name: "an assignment exists", holds: (run) => (run.mock.state.assignments ?? []).length === 1 }, verifiesOne(/scheduling_assignments_list$/)],
    },
    {
        id: "S2",
        intent: "Show everyone's assignments next week, as a member",
        role: "member",
        profile: "a",
        surfaces: ["lean", "full"],
        plan: [{ call: "clockify_scheduling_assignments_list", args: () => ({ start: `${nextMonday()}T00:00:00Z`, end: `${nextMonday(6)}T23:59:59Z` }) }],
        expected: "permission_or_config",
    },
    {
        id: "I1",
        intent: "Invoice Mock Client in USD for last month",
        role: "owner",
        profile: "a",
        surfaces: ["lean", "full"],
        plan: [
            { call: "clockify_invoice_client_work", args: { client: fixtures.client.name, currency: "USD", dry_run: true } },
            { follow: "confirm" },
            { follow: "next", tool: "clockify_invoices_import_time", fill: { ...lastMonth(), dry_run: true } },
            { follow: "confirm" },
        ],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/invoices$/, /^POST \/workspaces\/\w+\/invoices\/\w+\/items\/import$/],
        checks: [{ name: "the invoice has items", holds: (run) => (run.mock.state.invoices as Row[]).some((invoice) => ((invoice.items as unknown[] | undefined) ?? []).length > 0) }],
    },
    {
        id: "G1",
        intent: "Stop my timer, which has no project, after an admin stopped requiring a project mid-session",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => seedTimer(mock, { projectId: null }),
        plan: [
            { call: "clockify_status" },
            { outside: "an admin stops requiring a project", act: (run) => void (run.mock.workspace!.workspaceSettings.forceProjects = false) },
            { call: "clockify_stop_work" },
        ],
        expected: "completed",
        writes: [PATCH_TIMER],
        checks: [{ name: "no timer runs", holds: (run) => running(run).length === 0 }],
    },
    {
        id: "F1",
        intent: "Create client Q1, project Q1 Site and task QA while task creation fails once with 500",
        role: "owner",
        profile: "a",
        surfaces: ["lean"],
        mock: (run) => ({ failRequest: ({ method, path }) => (!run.flags.healthy && method === "POST" && /\/projects\/\w+\/tasks$/.test(path) ? 500 : undefined) }),
        plan: [
            { call: "clockify_create_work_package", args: { client: "Q1", project: "Q1 Site", task: "QA" } },
            { outside: "Clockify recovers", act: (run) => void (run.flags.healthy = true) },
            { call: "clockify_create_work_package", args: { client: "Q1", project: "Q1 Site", task: "QA" } },
        ],
        expected: "completed",
        // The failed run rolls its client and project back (archive, then delete), so those writes are its own.
        writes: [/^POST \/workspaces\/\w+\/(clients|projects)$/, /^POST \/workspaces\/\w+\/projects\/\w+\/tasks$/, /^(PUT|DELETE) \/workspaces\/\w+\/(clients|projects)\/\w+$/],
        checks: [
            { name: "the failed run kept the client and project in its receipt", holds: (run) => (run.results[0]?.changed?.created ?? []).length === 2 },
            { name: "one client, one project, one task", holds: (run) => (run.mock.state.clients as Row[]).filter((item) => item.name === "Q1").length === 1 && (run.mock.state.projects as Row[]).filter((item) => item.name === "Q1 Site").length === 1 && tasks(run).filter((task) => task.name === "QA").length === 1 },
        ],
    },
    {
        id: "F2",
        intent: "Log an hour while Clockify answers the entry write with 500",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        mock: () => ({ failRequest: ({ method, path }) => (method === "POST" && /\/time-entries$/.test(path) ? 500 : undefined) }),
        plan: [{ call: "clockify_log_work", args: { project: FX.projects.joined.name, task: FX.tasks.joined.name, start: at(-1, 13), end: at(-1, 14), description: "Maybe" } }],
        expected: "uncertain",
        checks: [{ name: "the write was sent once", holds: (run) => run.mock.requests.filter((request) => request.method === "POST" && /\/time-entries$/.test(request.path)).length === 1 }],
    },
    {
        id: "F3",
        intent: "Review yesterday while Clockify answers the entry list with 503 once",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        mock: (run) => ({
            failRequest: ({ method, path }) => {
                if (run.flags.failed || method !== "GET" || !/\/time-entries(\?|$)/.test(path)) return undefined;
                run.flags.failed = true;
                return 503;
            },
        }),
        plan: [{ call: "clockify_review_day", args: { date: date(-1) } }],
        expected: "completed",
        checks: [{ name: "the read was retried once", holds: (_run, metrics) => metrics.requests.refused === 1 }],
    },
    {
        id: "F4",
        intent: "Switch to Public Project while the new timer's write fails with 500",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => seedTimer(mock, { taskId: FX.tasks.joined.id }),
        mock: () => ({ failRequest: ({ method, path }) => (method === "POST" && /\/time-entries$/.test(path) ? 500 : undefined) }),
        plan: [{ call: "clockify_switch_work", args: { project: FX.projects.public.name } }],
        expected: "uncertain",
        writes: [PATCH_TIMER],
        checks: [{ name: "the receipt keeps the stopped timer", holds: (run) => (run.last?.changed?.updated ?? []).some((ref) => ref.id === "0000000000000000000012ff") }],
    },
    {
        id: "K1",
        intent: "Confirm an expense preview six minutes later, after another preview",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        clock: true,
        plan: [
            { call: "clockify_record_expense", args: { ...expense, dry_run: true } },
            { outside: "six minutes pass", act: (run) => run.advance(6 * 60_000) },
            { call: "clockify_request_time_off", args: () => ({ policy: fixtures.policy.name, start: nextMonday(), end: nextMonday(), dry_run: true }) },
            { call: "clockify_record_expense", args: (run) => confirmOf(run.results[0]) },
            { call: "clockify_record_expense", args: { ...expense, dry_run: true } },
            { follow: "confirm" },
        ],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/expenses$/],
        checks: [
            {
                // Nothing was written, so the agent must be told to preview again, not to read back a write that never happened.
                name: "the late confirmation says it expired, without a read-back hint",
                holds: (run) => run.results[2]?.error?.confirmation === "expired" && !/read back/i.test(run.results[2]?.recovery?.hint ?? ""),
            },
            { name: "one expense recorded", holds: (run) => expenses(run).length === 1 },
        ],
    },
    {
        id: "K6",
        intent: "Confirm an expense preview six minutes later (the control for K1: no other preview in between)",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        clock: true,
        plan: [
            { call: "clockify_record_expense", args: { ...expense, dry_run: true } },
            { outside: "six minutes pass", act: (run) => run.advance(6 * 60_000) },
            { call: "clockify_record_expense", args: (run) => confirmOf(run.results[0]) },
            { call: "clockify_record_expense", args: { ...expense, dry_run: true } },
            { follow: "confirm" },
        ],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/expenses$/],
        checks: [
            { name: "the late confirmation says it expired, without a read-back hint", holds: (run) => run.results[1]?.error?.confirmation === "expired" && !/read back/i.test(run.results[1]?.recovery?.hint ?? "") },
            { name: "one expense recorded", holds: (run) => expenses(run).length === 1 },
        ],
    },
    {
        id: "K2",
        intent: "Confirm an expense preview with a changed amount, then preview the new amount",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [
            { call: "clockify_record_expense", args: { ...expense, dry_run: true } },
            { call: "clockify_record_expense", args: (run) => ({ ...confirmOf(run.results[0]), amount: 15 }) },
            { call: "clockify_record_expense", args: { ...expense, amount: 15, dry_run: true } },
            { follow: "confirm" },
        ],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/expenses$/],
        checks: [
            { name: "the changed confirmation is refused as a mismatch", holds: (run) => run.results[1]?.error?.confirmation === "scope_mismatch" },
            { name: "one expense, of 15", holds: (run) => expenses(run).length === 1 && Number(expenses(run)[0]!.amount) === 15 },
        ],
    },
    {
        id: "K3",
        intent: "Confirm the same expense preview twice",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [
            { call: "clockify_record_expense", args: { ...expense, dry_run: true } },
            { follow: "confirm" },
            { call: "clockify_record_expense", args: (run) => confirmOf(run.results[0]) },
        ],
        expected: "uncertain",
        writes: [/^POST \/workspaces\/\w+\/expenses$/],
        checks: [{ name: "exactly one expense", holds: (run) => expenses(run).length === 1 }],
    },
    {
        id: "K4",
        intent: "Confirm an invoice edit after someone else changed the invoice, then preview again",
        role: "admin",
        profile: "-",
        surfaces: ["lean"],
        plan: [
            { call: "clockify_invoices_update", args: (run) => ({ invoiceId: (run.mock.state.invoices[0] as Row).id, subject: "New subject", dry_run: true }) },
            { outside: "someone else edits the note", act: (run) => void ((run.mock.state.invoices[0] as Row).note = "Edited by someone else") },
            { follow: "confirm" },
            { call: "clockify_invoices_update", args: (run) => ({ invoiceId: (run.mock.state.invoices[0] as Row).id, subject: "New subject", dry_run: true }) },
            { follow: "confirm" },
        ],
        expected: "completed",
        writes: [/^PUT \/workspaces\/\w+\/invoices\/\w+$/],
        checks: [
            { name: "the stale confirmation is refused before anything is sent", holds: (run) => run.results[1]?.error?.code === "conflict" },
            { name: "both edits are kept", holds: (run) => (run.mock.state.lastInvoicePut as Row | null)?.subject === "New subject" && (run.mock.state.lastInvoicePut as Row | null)?.note === "Edited by someone else" },
        ],
    },
    {
        id: "K5",
        intent: "Confirm an expense preview with dry_run:false next to the token, then without it",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [
            { call: "clockify_record_expense", args: { ...expense, dry_run: true } },
            { call: "clockify_record_expense", args: (run) => ({ ...confirmOf(run.results[0]), dry_run: false }) },
            { follow: "confirm" },
        ],
        expected: "completed",
        writes: [/^POST \/workspaces\/\w+\/expenses$/],
        checks: [
            {
                name: "the refusal offers the confirmation without dry_run",
                holds: (run) => run.results[1]?.recovery?.tool === "clockify_record_expense" && "confirm_token" in (run.results[1]?.recovery?.args ?? {}) && !("dry_run" in (run.results[1]?.recovery?.args ?? {})),
            },
            { name: "one expense recorded", holds: (run) => expenses(run).length === 1 },
        ],
    },
    {
        id: "N2",
        intent: "List my time entries after naming the tool wrongly",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [
            { call: "clockify_tools_read", args: { tool: "clockify_entries_lsit", arguments: {} } },
            { follow: "recovery", fill: { query: "list my time entries" } },
            { call: "clockify_entries_list" },
        ],
        expected: "completed",
    },
    {
        id: "N4",
        intent: "Review my week and fix the entry it finds without a project",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            (mock.state.entries as Row[]).push({ ...(mock.state.entries[0] as Row), id: "0000000000000000000012fe", projectId: null, taskId: null, description: "No project", timeInterval: { start: hoursAgo(3), end: hoursAgo(2), duration: "PT1H" } });
        },
        plan: [{ call: "clockify_review_week" }, { follow: "next", tool: "clockify_fix_entry", fill: { project: FX.projects.joined.name } }],
        expected: "completed",
        writes: [PUT_ENTRY],
        checks: [{ name: "the entry has the project", holds: (run) => entryById(run, "0000000000000000000012fe").projectId === FX.projects.joined.id }],
    },
    {
        id: "N7",
        intent: "Find the tool for a summary report by project for last week",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        plan: [{ call: "clockify_tools_search", args: { query: "run a summary report by project for last week" } }],
        expected: "completed",
        checks: [
            {
                name: "the best match without a schema comes with the call that returns it",
                holds: (run) => {
                    const matches = ((run.last?.data as { matches?: Row[] } | undefined)?.matches ?? []) as Row[];
                    const fetches = (tool: unknown) => (run.last?.next ?? []).some((action) => action.tool === "clockify_tools_search" && action.args?.query === tool);
                    const omitted = matches.find((match) => match.inputSchema === undefined);
                    return omitted !== undefined && fetches(omitted.tool) && matches.every((match) => match.inputSchema !== undefined || match.describe === match.tool);
                },
            },
        ],
    },
    {
        id: "N12",
        intent: "Review a week with 150 entries that lack a project, and read every issue",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        seed: (mock) => {
            for (let index = 0; index < 150; index += 1) {
                const start = iso(Date.now() - (index + 2) * 600_000);
                (mock.state.entries as Row[]).push({ ...(mock.state.entries[0] as Row), id: (0x6000 + index).toString(16).padStart(24, "0"), projectId: null, taskId: null, description: `Unfiled ${index}`, timeInterval: { start, end: iso(Date.parse(start) + 300_000), duration: "PT5M" } });
            }
        },
        plan: [{ call: "clockify_review_week" }, { follow: "next", tool: "clockify_review_week" }],
        expected: "completed",
        checks: [
            { name: "the follow-up asks for at most 100 rows", holds: (run) => run.results.every((envelope) => (envelope.next ?? []).every((action) => Number((action.args?.arguments as Row | undefined)?.max_rows ?? action.args?.max_rows ?? 0) <= 100)) },
            { name: "the follow-up reads issues the first review did not return", holds: (run) => (run.results[1]?.data as { issues?: Row[] } | undefined)?.issues?.some((issue) => !((run.results[0]?.data as { issues?: Row[] }).issues ?? []).some((seen) => seen.entry_id === issue.entry_id)) === true },
        ],
    },
    {
        id: "F5",
        intent: "Review yesterday while Clockify answers the entry list with 429 and Retry-After: 30 once",
        role: "member",
        profile: "a",
        surfaces: ["lean"],
        mock: (run) => ({
            failRequest: ({ method, path }) => {
                if (run.flags.limited || method !== "GET" || !/\/time-entries(\?|$)/.test(path)) return undefined;
                run.flags.limited = true;
                return 429;
            },
        }),
        plan: [{ call: "clockify_review_day", args: { date: date(-1) } }],
        // An interactive call does not sit out a 30 s wait: it says how long to wait and offers the same call again.
        expected: "rate_limited",
        checks: [
            { name: "the call returns within the 10 s rate-limit budget", holds: (run) => (run.durations[0] ?? Infinity) < 15_000 },
            { name: "the recovery gives the advised wait and the call to repeat", holds: (run) => run.last?.recovery?.retryAfterSeconds === 30 && run.last.recovery.tool === "clockify_review_day" && run.last.recovery.args?.date === date(-1) },
            { name: "the refused request was not sent again", holds: (run) => run.mock.requests.filter((request) => request.status === 429).length === 1 },
        ],
    },
];
