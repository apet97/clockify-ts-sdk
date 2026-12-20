import type { ClockifyApi } from "../requests.js";

import { isRecord } from "./is-record.js";

type AmountSource = Pick<ClockifyApi.Project, "hourlyRate"> & { currency?: unknown };

export function projectCurrency(project: AmountSource): string | undefined {
    const value = project.currency;
    const code = isRecord(value) ? value.code : value;
    if (value != null && (typeof code !== "string" || !/^[A-Z]{3}$/u.test(code))) {
        throw new TypeError("Check the project currency.");
    }
    const rate = project.hourlyRate?.currency;
    if (rate != null && (typeof rate !== "string" || !/^[A-Z]{3}$/u.test(rate))) {
        throw new TypeError("Check the rate currency.");
    }
    if (typeof code !== "string") return rate;
    if (rate && code !== rate) throw new RangeError("The project currencies do not match.");
    return code;
}

export type ProjectTask = Pick<ClockifyApi.Task,
    "id" | "name" | "projectId" | "status" | "billable" | "estimate" | "duration" | "budgetEstimate"
    | "assigneeIds" | "userGroupIds"
>;

function identifiers(value: unknown): string[] | undefined {
    if (value == null) return undefined;
    if (!Array.isArray(value) || value.length > 100_000
        || !value.every((id): id is string => typeof id === "string" && id.length > 0)) {
        throw new TypeError("Check the task assignments.");
    }
    return [...value];
}

function projectTask(task: Record<string, unknown>, projectId: string): ProjectTask {
    const { id, name, status, billable, estimate, duration, budgetEstimate } = task;
    if (task.projectId !== projectId || typeof id !== "string" || !id || typeof name !== "string"
        || (status !== "ACTIVE" && status !== "DONE") || typeof billable !== "boolean") {
        throw new TypeError("Check the project task.");
    }
    if ((estimate != null && typeof estimate !== "string") || (duration != null && typeof duration !== "string")
        || (budgetEstimate != null && (typeof budgetEstimate !== "number" || !Number.isSafeInteger(budgetEstimate)))) {
        throw new TypeError("Check the task estimate and duration.");
    }
    const assigneeIds = identifiers(task.assigneeIds);
    const userGroupIds = identifiers(task.userGroupIds);
    return {
        id, name, status, billable, projectId,
        ...(typeof estimate === "string" && { estimate }),
        ...(typeof duration === "string" && { duration }),
        ...(typeof budgetEstimate === "number" && { budgetEstimate }),
        ...(assigneeIds && { assigneeIds }),
        ...(userGroupIds && { userGroupIds }),
    };
}

export function projectTasks(project: Pick<ClockifyApi.Project, "id" | "tasks">): ProjectTask[] {
    if (!Array.isArray(project.tasks) || project.tasks.length > 100_000) {
        throw new TypeError("Request the project with its tasks.");
    }
    const tasks = project.tasks.map(item => projectTask(item, project.id));
    if (new Set(tasks.map(item => item.id)).size !== tasks.length) {
        throw new RangeError("The project has a repeated task.");
    }
    return tasks;
}
