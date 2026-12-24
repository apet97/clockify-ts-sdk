import { ClockifyApiError } from "@apet97/clockify115-sdk";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";
import { stopRunningTimer } from "../src/tools/timer-stop.js";
import { createWorkPackage, resolveUserId, resolveUserIds } from "../src/tools/workflows/resolve.js";
import { reviewPeriod } from "../src/tools/workflows/review.js";
import { runWorkflow } from "../src/tools/workflows/run.js";
import { logWork, stopWork } from "../src/tools/workflows/time-tracking.js";

const WS = "5f0000000000000000000001";
const PROJECT = { id: "5f0000000000000000000301", name: "Website" };
const TASK = { id: "5f0000000000000000000401", name: "Design", projectId: PROJECT.id };
const ME = { id: "5f0000000000000000000002", name: "Mia Member", email: "mia@example.com" };
const OTHER = { id: "5f0000000000000000000003", name: "Omar Other", email: "omar@example.com" };

const forbidden = () => new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });
const taskRequired = () =>
    new ClockifyApiError({
        statusCode: 400,
        body: { message: "Time entry couldn't be created. Task is either required field or given task is completed", code: 501 },
    });

interface Seed {
    required?: string[];
    adminOnlyPages?: string[];
    taskList?: "open" | "closed";
    projectWithTasks?: "open" | "closed" | "without-tasks";
    ownEntries?: unknown[];
    userList?: "open" | "closed";
    running?: Record<string, unknown>;
    stop?: () => unknown;
    duplicateTask?: boolean;
    create?: () => unknown;
    approvalPeriod?: string;
    hydratedProjects?: unknown[];
}

function roleContext(seed: Seed = {}) {
    const calls: string[] = [];
    const created: Array<Record<string, unknown>> = [];
    const updates: Array<Record<string, unknown>> = [];
    let settingsReads = 0;
    const hydratedProject = () => {
        if (seed.projectWithTasks === "closed") throw forbidden();
        return seed.projectWithTasks === "without-tasks" ? { ...PROJECT } : { ...PROJECT, tasks: [TASK] };
    };
    const ctx = {
        workspaceId: WS,
        currentUserId: async () => ME.id,
        workspaceAccess: async () => {
            settingsReads += 1;
            return {
                requiredFields: seed.required ?? ["project"],
                adminOnlyPages: seed.adminOnlyPages ?? [],
                onlyAdminsCreateProject: false,
                onlyAdminsCreateTask: false,
                onlyAdminsCreateTag: false,
                onlyAdminsSeeAllTimeEntries: false,
                onlyAdminsSeeBillableRates: false,
                ...(seed.approvalPeriod ? { approvalPeriod: seed.approvalPeriod } : {}),
            };
        },
        client: {
            users: {
                getCurrentUser: async () => ME,
                list: async () => {
                    calls.push("users.list");
                    if (seed.userList === "closed") throw forbidden();
                    return [ME, OTHER];
                },
            },
            projects: {
                list: async (req: { hydrated?: boolean }) => {
                    calls.push(req.hydrated ? "projects.list?hydrated" : "projects.list");
                    if (req.hydrated && seed.hydratedProjects) return seed.hydratedProjects;
                    return [req.hydrated ? hydratedProject() : PROJECT];
                },
                get: async (req: { hydrated?: boolean }) => {
                    calls.push(req.hydrated ? "projects.get?hydrated" : "projects.get");
                    return req.hydrated ? hydratedProject() : PROJECT;
                },
            },
            tasks: {
                list: async () => {
                    calls.push("tasks.list");
                    if (seed.taskList === "closed") throw forbidden();
                    return [TASK];
                },
                create: async (req: { name?: string }) => {
                    calls.push("tasks.create");
                    if (seed.duplicateTask) {
                        throw Object.assign(new Error(`Task with name '${req.name}' already exists`), { statusCode: 400 });
                    }
                    return { id: "5f0000000000000000000402", name: req.name, projectId: PROJECT.id };
                },
            },
            tags: { list: async () => [] },
            timeEntries: {
                create: async (body: Record<string, unknown>) => {
                    calls.push("timeEntries.create");
                    if (seed.create) throw seed.create();
                    created.push(body);
                    return { id: "5f0000000000000000000501", userId: ME.id, ...body, timeInterval: { start: body.start, end: body.end ?? null } };
                },
                listForUser: async (req: { "in-progress"?: boolean }) => {
                    calls.push(req["in-progress"] ? "timeEntries.running" : "timeEntries.listForUser");
                    if (req["in-progress"]) return seed.running ? [seed.running] : [];
                    return seed.ownEntries ?? [];
                },
                update: async (req: { timeEntryId: string; body: Record<string, unknown> }) => {
                    calls.push("timeEntries.update");
                    updates.push(req);
                    if (seed.running) Object.assign(seed.running, req.body);
                    return { ...seed.running, ...req.body };
                },
                updateForUser: async () => {
                    calls.push("timeEntries.stop");
                    if (seed.stop) throw seed.stop();
                    return { ...seed.running, timeInterval: { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z" } };
                },
            },
        },
    };
    return { ctx: ctx as unknown as Context, calls, created, updates, settingsReads: () => settingsReads };
}

type Envelope = {
    ok: boolean;
    error?: { code: string; message: string; status?: number };
    clarification?: { field: string; question: string; candidates: Array<{ id: string; name?: string }> };
    recovery?: { hint: string; tool?: string; args?: Record<string, unknown>; retryable?: boolean };
    warnings?: Array<{ code?: string; message: string }>;
    next?: Array<{ tool: string; args?: Record<string, unknown> }>;
    ids?: Record<string, string>;
    data?: { issues?: Array<{ code: string; entry_id?: string }> };
};
const envelope = (result: CallToolResult) => result.structuredContent as unknown as Envelope;

const hour = { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z" };
const log = (ctx: Context, args: Record<string, unknown>) =>
    runWorkflow("clockify_log_work", args, () => logWork(ctx, args));

describe("task names when the role cannot list tasks", () => {
    it("logs time on a named task through the project's embedded tasks when the task list answers 403 and a task is required", async () => {
        const { ctx, calls, created } = roleContext({ required: ["project", "task"], adminOnlyPages: ["PROJECT"], taskList: "closed" });

        const result = envelope(await log(ctx, { ...hour, project: "Website", task: "Design" }));

        expect(result.ok).toBe(true);
        expect(created).toEqual([expect.objectContaining({ projectId: PROJECT.id, taskId: TASK.id })]);
        expect(calls).toContain("tasks.list");
        expect(calls).toContain("projects.get?hydrated");
    });

    it("reads the project list with its tasks when the single project carries none", async () => {
        const { ctx, calls, created } = roleContext({ taskList: "closed", projectWithTasks: "without-tasks" });
        const projects = (ctx.client as unknown as { projects: { list: (req: { hydrated?: boolean }) => Promise<unknown[]> } }).projects;
        projects.list = async (req) => {
            calls.push(req.hydrated ? "projects.list?hydrated" : "projects.list");
            return [req.hydrated ? { ...PROJECT, tasks: [TASK] } : PROJECT];
        };

        const result = envelope(await log(ctx, { ...hour, project: "Website", task: "Design" }));

        expect(result.ok).toBe(true);
        expect(created[0]).toMatchObject({ taskId: TASK.id });
        expect(calls).toContain("projects.list?hydrated");
    });

    it("suggests a task from the user's own entries but needs an explicit ID before logging", async () => {
        const { ctx, created } = roleContext({
            taskList: "closed",
            projectWithTasks: "closed",
            ownEntries: [{ id: "5f0000000000000000000510", projectId: PROJECT.id, taskId: TASK.id, task: { id: TASK.id, name: "Design" } }],
        });

        const result = envelope(await log(ctx, { ...hour, project_id: PROJECT.id, task: "design" }));

        expect(result.ok).toBe(true);
        expect(result.clarification).toMatchObject({
            field: "task", question: expect.stringContaining("task_id"),
            candidates: [{ id: TASK.id, name: TASK.name }],
        });
        expect(created).toEqual([]);
        const confirmed = envelope(await log(ctx, { ...hour, project_id: PROJECT.id, task_id: TASK.id }));
        expect(confirmed.ok).toBe(true);
        expect(created[0]).toMatchObject({ taskId: TASK.id });
    });

    it("never suggests historical tasks with contradictory workspace, user or parent IDs", async () => {
        const entry = { workspaceId: WS, userId: ME.id, projectId: PROJECT.id, taskId: TASK.id, task: TASK };
        const { ctx, created } = roleContext({
            taskList: "closed", projectWithTasks: "closed",
            ownEntries: [
                { ...entry, workspaceId: "wrong" },
                { ...entry, userId: OTHER.id },
                { ...entry, projectId: "wrong" },
                { ...entry, taskId: "wrong" },
                { ...entry, task: { ...TASK, projectId: "wrong" } },
            ],
        });
        const result = envelope(await log(ctx, { ...hour, project_id: PROJECT.id, task: TASK.name }));
        expect(result.error?.code).toBe("role_access_restricted");
        expect(result.clarification).toBeUndefined();
        expect(created).toEqual([]);
    });

    it("preserves a failed project read without treating the failure as a permission or history answer", async () => {
        const { ctx, calls, created } = roleContext({ taskList: "closed" });
        Object.assign(ctx.client.projects, { get: async () => { throw new ClockifyApiError({ statusCode: 500 }); } });
        const result = envelope(await log(ctx, { ...hour, project_id: PROJECT.id, task: TASK.name }));
        expect(result.error?.code).toBe("clockify_upstream_error");
        expect(calls).not.toContain("timeEntries.listForUser");
        expect(created).toEqual([]);
    });

    it("returns role_access_restricted with the setting, its place, who can change it and the routes tried when every route is closed", async () => {
        const { ctx, created } = roleContext({ taskList: "closed", projectWithTasks: "closed" });

        const result = envelope(await log(ctx, { ...hour, project_id: PROJECT.id, task: "Design" }));

        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe("role_access_restricted");
        expect(result.error?.status).toBe(403);
        expect(result.recovery?.retryable).toBe(false);
        expect(result.recovery?.hint).toContain('"Access projects information"');
        expect(result.recovery?.hint).toContain("Workspace settings > Roles & permissions");
        expect(result.recovery?.hint).toContain("owner or admin");
        expect(result.recovery?.hint).toContain("task_id");
        expect(result.error?.message).toContain("task list");
        expect(result.error?.message).toContain("own time entries");
        expect(created).toEqual([]);
    });

    it("keeps a plain 403 from another cause as it is", async () => {
        const { ctx } = roleContext({});
        (ctx.client as unknown as { tasks: { list: () => Promise<unknown> } }).tasks.list = async () => {
            throw new ClockifyApiError({ statusCode: 500 });
        };

        const result = envelope(await log(ctx, { ...hour, project_id: PROJECT.id, task: "Design" }));

        expect(result.error?.code).toBe("clockify_upstream_error");
    });

    it("offers task creation when the list is readable and the task is not there", async () => {
        const { ctx } = roleContext({});

        const result = envelope(await log(ctx, { ...hour, project_id: PROJECT.id, task: "Research" }));

        expect(result.error?.code).toBe("not_found");
        expect(result.recovery?.hint).toContain('"Create tasks on projects"');
        expect(result.recovery).toMatchObject({ tool: "clockify_tasks_create", args: { projectId: PROJECT.id, name: "Research" } });
    });
});

describe("work package when the role cannot list tasks", () => {
    it("asks which task ID to reuse when only history mentions the name", async () => {
        const { ctx, calls } = roleContext({
            taskList: "closed", projectWithTasks: "closed",
            ownEntries: [{ projectId: PROJECT.id, taskId: TASK.id, task: TASK }],
        });
        const args = { project_id: PROJECT.id, task: TASK.name };
        const result = envelope(await runWorkflow("clockify_create_work_package", args, () => createWorkPackage(ctx, args)));
        expect(result.clarification).toMatchObject({
            field: "task", question: expect.stringContaining("task_id"), candidates: [{ id: TASK.id }],
        });
        expect(calls).not.toContain("tasks.create");
    });

    it("reuses the task it finds through the project", async () => {
        const { ctx, calls } = roleContext({ taskList: "closed" });

        const result = envelope(
            await runWorkflow("clockify_create_work_package", {}, () => createWorkPackage(ctx, { project_id: PROJECT.id, task: "Design" })),
        );

        expect(result.ok).toBe(true);
        expect(result.ids?.taskId).toBe(TASK.id);
        expect(calls).not.toContain("tasks.create");
    });

    it("reports role_access_restricted when it can neither look the task up nor create it because the name is taken", async () => {
        const { ctx, calls } = roleContext({ taskList: "closed", projectWithTasks: "closed", duplicateTask: true });

        const result = envelope(
            await runWorkflow("clockify_create_work_package", {}, () => createWorkPackage(ctx, { project_id: PROJECT.id, task: "Design" })),
        );

        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe("role_access_restricted");
        expect(calls).not.toContain("tasks.create");
    });
});

describe("required fields", () => {
    it("refuses to log a finished entry without the required task before any write, after reading the settings again", async () => {
        const { ctx, created, settingsReads } = roleContext({ required: ["project", "task"] });

        const result = envelope(await log(ctx, { ...hour, project: "Website" }));

        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe("invalid_request");
        expect(result.error?.message).toContain("requires a task");
        expect(result.recovery?.hint).toContain('"Time entry required fields"');
        expect(result.recovery?.hint).toContain("Workspace settings > Time tracking");
        expect(created).toEqual([]);
        expect(settingsReads()).toBe(2);
    });

    it("logs the entry when nothing required is missing", async () => {
        const { ctx, created } = roleContext({ required: ["project", "task"] });

        const result = envelope(await log(ctx, { ...hour, project: "Website", task: "Design" }));

        expect(result.ok).toBe(true);
        expect(created).toHaveLength(1);
    });

    it("explains a refused stop: names the field, the setting and the tool that sets it", async () => {
        const running = { id: "5f0000000000000000000501", userId: ME.id, projectId: PROJECT.id, timeInterval: { start: "2026-01-05T09:00:00Z", end: null } };
        const { ctx } = roleContext({ required: ["project", "task"], running, stop: taskRequired });

        const result = envelope(await runWorkflow("clockify_stop_work", {}, () => stopWork(ctx, {})));

        expect(result.ok).toBe(false);
        expect(result.error?.code).toBe("invalid_request");
        expect(result.error?.message).toContain("requires a task");
        expect(result.recovery).toMatchObject({ tool: "clockify_fix_entry", args: { entry_id: "5f0000000000000000000501" } });
        expect(result.recovery?.hint).toContain('"Time entry required fields"');
    });

    // live-open-entries-and-projects.json row 23: the project was archived after the timer started, and the timer keeps running.
    it("says how to stop a timer whose project was archived after the start", async () => {
        const running = { id: "5f0000000000000000000501", userId: ME.id, projectId: PROJECT.id, timeInterval: { start: "2026-01-05T09:00:00Z", end: null } };
        const message = "Time entry couldn't be created. Project is either required field or given project is archived. Please change your input or update your workspace settings.";
        const { ctx } = roleContext({ required: ["project"], running, stop: () => new ClockifyApiError({ statusCode: 400, body: { message, code: 501 } }) });

        const result = envelope(await runWorkflow("clockify_stop_work", {}, () => stopWork(ctx, {})));

        expect(result.error?.message).toMatch(/project of entry 5f0000000000000000000501 is archived.*still runs/);
        expect(result.recovery).toMatchObject({ tool: "clockify_fix_entry", args: { entry_id: "5f0000000000000000000501" }, retryable: false });
        expect(result.recovery?.hint).toContain("another project");
        await expect(stopRunningTimer(ctx, ME.id, "2026-01-05T10:00:00Z")).rejects.toThrow(/project of entry/);
    });

    it.each([
        ["description", "Time entry couldn't be created. Description is required field. Please change your input or update your workspace settings."],
        ["tag", "Time entry couldn't be created. Tags are either required or one of the given tags is archived. Please change your input or update your workspace settings."],
    ])("reads Clockify's own words for a missing %s when the settings it holds are older than the rule", async (field, message) => {
        const running = { id: "5f0000000000000000000501", userId: ME.id, projectId: PROJECT.id, timeInterval: { start: "2026-01-05T09:00:00Z", end: null } };
        const refusal = () => new ClockifyApiError({ statusCode: 400, body: { message, code: 501 } });
        const { ctx } = roleContext({ required: ["project"], running, stop: refusal });

        const result = envelope(await runWorkflow("clockify_stop_work", {}, () => stopWork(ctx, {})));

        expect(result.error?.code).toBe("invalid_request");
        expect(result.error?.message).toContain(field);
        expect(result.recovery?.hint).toContain('"Time entry required fields"');
    });
});

describe("user names when the role cannot list users", () => {
    it("resolves the caller's own name without the list", async () => {
        const { ctx } = roleContext({ userList: "closed" });

        await expect(resolveUserId(ctx, "mia member")).resolves.toBe(ME.id);
        await expect(resolveUserId(ctx, "mia@example.com")).resolves.toBe(ME.id);
        await expect(resolveUserIds(ctx, ["mia member", "mia@example.com"])).resolves.toEqual([ME.id, ME.id]);
    });

    it("names the switch when the name is someone else's", async () => {
        const { ctx } = roleContext({ userList: "closed" });

        const result = envelope(await runWorkflow("clockify_schedule_work", {}, async () => {
            await resolveUserId(ctx, "Omar Other");
            throw new Error("unreachable");
        }));

        expect(result.error?.code).toBe("role_access_restricted");
        expect(result.recovery?.hint).toContain('"Access team information"');
    });
});

describe("stopping a timer that lacks a required field", () => {
    const running = () => ({
        id: "5f0000000000000000000501",
        userId: ME.id,
        workspaceId: WS,
        description: "",
        projectId: PROJECT.id,
        taskId: null,
        billable: false,
        tagIds: [],
        customFieldValues: [],
        customFields: [],
        type: "REGULAR",
        isLocked: false,
        kioskId: null,
        timeInterval: { start: "2026-01-05T09:00:00Z", end: null, duration: null },
    });

    it("sets the named task on the running entry, then stops it, in one call", async () => {
        const { ctx, calls, updates } = roleContext({ required: ["project", "task"], adminOnlyPages: ["PROJECT"], taskList: "closed", running: running() });

        const result = envelope(await runWorkflow("clockify_stop_work", {}, () => stopWork(ctx, { task: "Design" })));

        expect(result.error).toBeUndefined();
        expect(result.ok).toBe(true);
        expect(updates).toEqual([expect.objectContaining({ timeEntryId: "5f0000000000000000000501", body: expect.objectContaining({ taskId: TASK.id }) })]);
        expect(calls.indexOf("timeEntries.update")).toBeLessThan(calls.indexOf("timeEntries.stop"));
    });

    it("stops without an update when no field is given", async () => {
        const { ctx, calls } = roleContext({ running: running() });

        const result = envelope(await runWorkflow("clockify_stop_work", {}, () => stopWork(ctx, {})));

        expect(result.ok).toBe(true);
        expect(calls).not.toContain("timeEntries.update");
    });
});

describe("logging by duration", () => {
    it("treats duration_seconds without end as work that ends now", async () => {
        const { ctx, created } = roleContext({});
        const before = Date.now();

        const result = envelope(await log(ctx, { duration_seconds: 3600, project: "Website" }));

        expect(result.ok).toBe(true);
        const end = Date.parse(String(created[0]?.end));
        expect(end).toBeGreaterThanOrEqual(before - 1000);
        expect(end - Date.parse(String(created[0]?.start))).toBe(3_600_000);
    });
});

describe("a refusal keeps the next step that belongs to its code", () => {
    it("answers a locked entry with the locked-entry step, not the workflow's general hint", async () => {
        const { ctx } = roleContext({
            create: () => new ClockifyApiError({ statusCode: 403, body: { message: "Can't edit locked time entry", code: 501 } }),
        });

        const result = envelope(await log(ctx, { ...hour, project: "Website" }));

        expect(result.error?.code).toBe("entry_locked");
        expect(result.recovery?.hint).toContain("owner or admin");
        expect(result.recovery?.hint).not.toContain("Check entry, project, task");
    });

    it("answers a forced timer with the timer step", async () => {
        const { ctx } = roleContext({
            create: () => new ClockifyApiError({ statusCode: 403, body: { message: "Manual time tracking disabled", code: 4030 } }),
        });

        const result = envelope(await log(ctx, { ...hour, project: "Website" }));

        expect(result.error?.code).toBe("manual_time_tracking_disabled");
        expect(result.recovery?.hint).toContain("Start a running timer");
    });
});

describe("a project the role cannot see", () => {
    it("says that a private project is visible only to its members", async () => {
        const { ctx } = roleContext({});

        const result = envelope(await log(ctx, { ...hour, project: "Secret plan" }));

        expect(result.error?.code).toBe("not_found");
        expect(result.recovery?.hint).toContain("private project");
        expect(result.recovery?.hint).toContain("Projects > the project > Access");
    });
});

describe("review", () => {
    const entry = (extra: Record<string, unknown>) => ({
        id: "5f0000000000000000000520",
        userId: ME.id,
        description: "Wireframes",
        projectId: PROJECT.id,
        timeInterval: { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z" },
        ...extra,
    });

    it("flags an entry that lacks a field the workspace requires", async () => {
        const { ctx } = roleContext({ required: ["project", "task", "tag"], ownEntries: [entry({})] });

        const result = envelope(await runWorkflow("clockify_review_day", {}, () => reviewPeriod(ctx, "clockify_review_day", { date: "2026-01-05" })));

        expect(result.data?.issues?.map((issue) => issue.code)).toEqual(["missing_task", "missing_tag"]);
    });

    it("does not flag a missing task where no task is required", async () => {
        const { ctx } = roleContext({ ownEntries: [entry({})] });

        const result = envelope(await runWorkflow("clockify_review_day", {}, () => reviewPeriod(ctx, "clockify_review_day", { date: "2026-01-05" })));

        expect(result.data?.issues).toEqual([]);
    });

    it("offers to submit the reviewed week where timesheets are approved", async () => {
        const { ctx } = roleContext({ approvalPeriod: "WEEKLY", ownEntries: [entry({ taskId: TASK.id })] });

        const result = envelope(await runWorkflow("clockify_review_week", {}, () => reviewPeriod(ctx, "clockify_review_week", { week_start: "2026-01-05" })));

        expect(result.next).toEqual(
            expect.arrayContaining([{ tool: "clockify_approvals_submit", args: { date: "2026-01-05", dry_run: true }, reason: expect.stringContaining("approval") }]),
        );
        expect(result.next).not.toContainEqual(expect.objectContaining({ tool: "clockify_log_work" }));
    });
});

describe("a task named without its project", () => {
    const hour = { start: "2026-01-05T09:00:00Z", end: "2026-01-05T10:00:00Z" };

    it("is found on the one project that has it, as the web app's picker finds it", async () => {
        const { ctx, calls, created } = roleContext({ taskList: "closed" });

        const result = envelope(await runWorkflow("clockify_log_work", {}, () => logWork(ctx, { task: "design", ...hour })));

        expect(result.error).toBeUndefined();
        expect(created).toEqual([expect.objectContaining({ projectId: PROJECT.id, taskId: TASK.id })]);
        expect(calls).toContain("projects.list?hydrated");
        expect(calls).not.toContain("tasks.list");
    });

    it("asks for the project when several projects have a task of that name", async () => {
        const other = { id: "5f0000000000000000000302", name: "Mobile app", tasks: [{ id: "5f0000000000000000000409", name: "Design" }] };
        const { ctx, created } = roleContext({ hydratedProjects: [{ ...PROJECT, tasks: [TASK] }, other] });

        const result = envelope(await runWorkflow("clockify_log_work", {}, () => logWork(ctx, { task: "Design", ...hour })));

        expect(result.error?.code).toBe("invalid_request");
        expect(result.error?.message).toContain("Website");
        expect(result.error?.message).toContain("Mobile app");
        expect(result.recovery?.hint).toContain("project");
        expect(created).toEqual([]);
    });

    it("says so when no visible project has the task", async () => {
        const { ctx, created } = roleContext({ hydratedProjects: [{ ...PROJECT, tasks: [] }] });

        const result = envelope(await runWorkflow("clockify_log_work", {}, () => logWork(ctx, { task: "Design", ...hour })));

        expect(result.error?.code).toBe("not_found");
        expect(created).toEqual([]);
    });

    it("requires the project when one active project omitted its task list", async () => {
        const { ctx, created } = roleContext({
            hydratedProjects: [{ ...PROJECT, tasks: [TASK] }, { id: "other", name: "Private launch" }],
        });
        const result = envelope(await log(ctx, { task: TASK.name, ...hour }));
        expect(result.error?.code).toBe("invalid_request");
        expect(result.recovery?.hint).toContain("project_id");
        expect(created).toEqual([]);
    });
});
