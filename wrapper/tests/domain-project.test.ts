import { expect, it } from "vitest";

import { projectCurrency, projectTasks } from "../domain.js";

it("checks the currency of a project with and without details", () => {
    const hourlyRate = { currency: "EUR" };
    expect(projectCurrency({ hourlyRate })).toBe("EUR");
    expect(projectCurrency({ currency: "USD" })).toBe("USD");
    expect(projectCurrency({ currency: { code: "EUR" }, hourlyRate })).toBe("EUR");
    expect(projectCurrency({})).toBeUndefined();
    expect(() => projectCurrency({ currency: { code: "USD" }, hourlyRate })).toThrow(RangeError);
    expect(() => projectCurrency({ currency: {} })).toThrow(TypeError);
});

it("checks the task list and keeps zero estimates", () => {
    const task = { id: "t", name: "Task", projectId: "p", billable: false, status: "DONE", budgetEstimate: 0 };
    const read = (...tasks: Record<string, unknown>[]) => projectTasks({ id: "p", tasks });
    expect(read(task)).toEqual([task]);
    expect(read({ ...task, duration: null, assigneeIds: null })).toEqual([task]);
    expect(read()).toEqual([]);
    expect(() => projectTasks({ id: "p" })).toThrow(TypeError);
    expect(() => read(task, task)).toThrow(RangeError);
    for (const edit of [{ projectId: "q" }, { budgetEstimate: 0.5 }, { duration: 1 }, { assigneeIds: [null] }]) {
        expect(() => read({ ...task, ...edit })).toThrow(TypeError);
    }
});
