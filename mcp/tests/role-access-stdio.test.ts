import { describe, expect, it } from "vitest";

import { MOCK_ROLE_FIXTURES as FX } from "../../scripts/mock-clockify-server.mjs";

import { stdioSessions } from "./stdio-session.js";

const session = stdioSessions({ clientName: "role-code-mode-test" });

const yesterdayAt = (hour: number) => {
    const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    return `${day}T${String(hour).padStart(2, "0")}:00:00Z`;
};

describe("a script working as a member where task lists are closed and a task is required", () => {
    it("logs an hour on a task by name, though Clockify refuses the task list", async () => {
        const { call, served } = await session("member", "b");

        const logged = await call("clockify_log_work", {
            project: FX.projects.joined.name,
            task: FX.tasks.joined.name,
            start: yesterdayAt(9),
            end: yesterdayAt(10),
            description: "Role test",
        });

        expect(logged.error).toBeUndefined();
        expect(logged.ok).toBe(true);
        expect(served()).toContain("GET 403 tasks.list_joined");
        expect(served().some((line) => line.startsWith("POST 201"))).toBe(true);
    });

    it("reads its role and the required fields first, then branches on the error code of a refused entry", async () => {
        const { call, served } = await session("member", "b");

        const status = await call("clockify_status");
        const access = status.data?.access as { role: string; requiredFields: string[]; limits: Array<{ setting: string }> };
        expect(access.role).toBe("member");
        expect(access.requiredFields).toContain("task");
        expect(access.limits.map((limit) => limit.setting)).toContain("Access projects information");

        const entry = { project: FX.projects.joined.name, start: yesterdayAt(11), end: yesterdayAt(12) };
        const refused = await call("clockify_log_work", entry);
        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.recovery?.hint).toContain("Time entry required fields");
        expect(served().filter((line) => line.startsWith("POST"))).toEqual([]);

        const retried = refused.error?.code === "invalid_request" ? await call("clockify_log_work", { ...entry, task: FX.tasks.joined.name }) : refused;
        expect(retried.error).toBeUndefined();
        expect(retried.ok).toBe(true);
    });

    it("starts a timer that lacks the task and is told what Clockify will refuse, and gets no warning for one with the task", async () => {
        const without = await session("member", "b");
        const incomplete = await without.call("clockify_start_work", { project: FX.projects.joined.name });
        expect(incomplete.error).toBeUndefined();
        expect(incomplete.ok).toBe(true);
        expect(incomplete.warnings).toEqual([{
            code: "required_field_missing",
            message: expect.stringMatching(/requires taskId \(forceTasks\).*refuses to stop the timer.*Set task on the entry with clockify_fix_entry\./) as unknown,
        }]);
        expect(incomplete.next?.map((action) => action.tool)).toContain("clockify_fix_entry");
        expect(without.served().filter((line) => line.startsWith("POST"))).toHaveLength(1);

        const complete = await (await session("member", "b")).call("clockify_start_work", { project: FX.projects.joined.name, task: FX.tasks.joined.name });
        expect(complete.error).toBeUndefined();
        expect(complete.ok).toBe(true);
        expect(complete.warnings ?? []).toEqual([]);
    });

    it("is told how to stop a timer that lacks the task, and stops it in one call", async () => {
        const { call, startTimerInClockify } = await session("member", "b");
        await startTimerInClockify({ projectId: FX.projects.joined.id });

        const refused = await call("clockify_stop_work");
        expect(refused.ok).toBe(false);
        expect(refused.error?.code).toBe("invalid_request");
        // AM-4: the 400 does not prove the timer still runs, so the hint asks for a read-back and names no write tool.
        expect(refused.recovery?.hint).toMatch(/^The write may already have been applied\..*clockify_fix_entry/s);
        expect(refused.recovery?.tool).toBeUndefined();

        const stopped = await call("clockify_stop_work", { task: FX.tasks.joined.name });
        expect(stopped.error).toBeUndefined();
        expect(stopped.ok).toBe(true);
    });

    it("lists the tasks of a project through the project read", async () => {
        const { call } = await session("member", "b");

        const tasks = await call("clockify_tasks_list", { projectId: FX.projects.joined.id });

        expect(tasks.error).toBeUndefined();
        expect((tasks.data as unknown as Array<{ name: string }>).map((task) => task.name)).toEqual([FX.tasks.joined.name]);
    });
});

describe("a script working as a member where every entry needs a tag and a description", () => {
    it("is refused before the write, branches on the code and logs the entry with both", async () => {
        const { call, served } = await session("member", "f");

        const entry = { project: FX.projects.joined.name, task: FX.tasks.joined.name, start: yesterdayAt(9), end: yesterdayAt(10) };
        const refused = await call("clockify_log_work", entry);
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.error?.message).toContain("tag");
        expect(refused.error?.message).toContain("description");
        expect(served().filter((line) => line.startsWith("POST"))).toEqual([]);

        const retried = refused.error?.code === "invalid_request" ? await call("clockify_log_work", { ...entry, tag: FX.tag.name, description: "Role test" }) : refused;
        expect(retried.error).toBeUndefined();
        expect(served()).toContain("POST 201 entry.create_past_with_tag_and_description");
    });

    it("stops a timer that lacks both by setting them in the same call", async () => {
        const { call, served, startTimerInClockify } = await session("member", "f");
        await startTimerInClockify({ projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id });

        const refused = await call("clockify_stop_work");
        expect(refused.error?.code).toBe("invalid_request");
        expect(refused.recovery?.hint).toContain("Time entry required fields");

        const stopped = await call("clockify_stop_work", { tag: FX.tag.name, description: "Role test" });
        expect(stopped.error).toBeUndefined();
        expect(stopped.ok).toBe(true);
        expect(served().filter((line) => line.startsWith("PATCH"))).toEqual(["PATCH 400 timer.stop_without_tag_or_description", "PATCH 200 timer.stop_with_task"]);
    });
});

describe("a script working as a team manager who may not see amounts", () => {
    it("gets the team's week without amounts, and is told so", async () => {
        const { call, served } = await session("team_manager", "b");

        const week = await call("clockify_reports_summary", {
            dateRangeStart: yesterdayAt(0),
            dateRangeEnd: yesterdayAt(23),
            summaryFilter: { groups: ["USER", "PROJECT"] },
        });

        expect(week.error).toBeUndefined();
        expect(week.warnings?.map((warning) => warning.code)).toEqual(["amounts_hidden"]);
        expect(served()).toContain("POST 403 report.summary_amounts");
    });

    it("starts a timer on a task named without its project", async () => {
        const { call } = await session("team_manager", "b");

        const started = await call("clockify_start_work", { task: FX.tasks.joined.name });

        expect(started.error).toBeUndefined();
        expect(started.warnings ?? []).toEqual([]);
    });
});

describe("a script working where the creation switches are off", () => {
    it("is told which switch closes task creation and who can change it", async () => {
        const { call } = await session("project_manager", "c");

        const refused = await call("clockify_tasks_create", { projectId: FX.projects.joined.id, name: "Research" });

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain('"Create tasks on projects"');
        expect(refused.recovery?.hint).toContain("Workspace settings > Roles & permissions");
        expect(refused.recovery?.retryable).toBe(false);
    });
});
