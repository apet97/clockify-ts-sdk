import { describe, expect, it } from "vitest";

import { recordedWrites } from "./recorded-writes.js";

const REQUIRED_FIELDS = ["projectId (forceProjects)", "taskId (forceTasks)", "tagIds (forceTags)", "description (forceDescription)"];

describe("the write guard on every recorded write", () => {
    it("refuses no write that Clockify accepted, and still refuses most of what Clockify refused", { timeout: 300_000 }, () => {
        const wrong = new Map<string, string>(), judged = new Map<string, number>(), timers = new Set<string>();
        let refused = 0, prevented = 0;
        for (const { source, operation, role, status, verdict } of recordedWrites()) {
            if (status === 401 || status === 403) {
                if (role === undefined) continue;
                refused++;
                if (verdict.kind === "refuse") prevented++;
                continue;
            }
            judged.set(String(role), (judged.get(String(role)) ?? 0) + 1);
            if (verdict.kind === "allow") {
                for (const { text } of verdict.timer ?? []) for (const field of REQUIRED_FIELDS) if (text.includes(field)) timers.add(field);
                continue;
            }
            const key = [operation.name, role, verdict.error.name].join(" ");
            if (!wrong.has(key)) wrong.set(key, source);
        }
        expect(Object.fromEntries(wrong)).toEqual({});
        for (const role of ["owner", "admin", "project_manager", "team_manager", "member"]) expect(judged.get(role), role).toBeGreaterThan(500);
        expect(prevented / refused).toBeGreaterThan(0.5);
        // Clockify started these timers and refuses to stop them, so the guard has to say it for each required field.
        expect([...timers].sort()).toEqual([...REQUIRED_FIELDS].sort());
    });
});
