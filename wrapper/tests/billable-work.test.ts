import { describe, expect, it } from "vitest";

import { isBillableWork } from "../timer.js";

const client = (project: () => { billable: boolean }, task = { billable: true }) =>
    ({ projects: { get: async () => project() }, tasks: { get: async () => task } }) as unknown as Parameters<typeof isBillableWork>[0];
const work = { workspaceId: "w", projectId: "p" };

describe("isBillableWork", () => {
    it("needs a billable project, and a billable task when there is one", async () => {
        const paid = client(() => ({ billable: true }), { billable: false });
        expect(await isBillableWork(paid, work)).toBe(true);
        expect(await isBillableWork(paid, { ...work, taskId: "t" })).toBe(false);
        expect(await isBillableWork(client(() => ({ billable: false })), work)).toBe(false);
    });

    it("does not call work not billable when the project cannot be read", async () => {
        expect(await isBillableWork(client(() => { throw new Error("503"); }), work)).toBeUndefined();
    });
});
