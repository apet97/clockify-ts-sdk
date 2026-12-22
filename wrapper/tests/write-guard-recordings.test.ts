import { describe, expect, it } from "vitest";

import { SettingsConflictError } from "../index.js";

import { recordedWrites, type RecordedWrite } from "./recorded-writes.js";

/** What a timer needs before Clockify stops it, by the setting that asks for it. */
const REQUIRED = { forceProjects: "projectId", forceTasks: "taskId", forceTags: "tagIds", forceDescription: "description" } as const;

/**
 * The one accepted write that the guard refuses: the start of a timer without a field that the workspace requires. Clockify takes the
 * start (201) and refuses the stop (400 code 501) until the field is set, so the guard asks for it at the start.
 */
function strandsTimer({ operation, verdict, body, settings }: RecordedWrite): boolean {
    if (verdict.kind !== "refuse" || !(verdict.error instanceof SettingsConflictError) || !verdict.error.reason.startsWith("required-")) return false;
    const field = REQUIRED[verdict.error.setting as keyof typeof REQUIRED];
    return ["timeEntries.create", "timeEntries.createForUser"].includes(operation.name) && body.end === undefined &&
        settings[verdict.error.setting] === true && (body[field] === undefined || (body[field] as unknown[] | string).length === 0);
}

describe("the write guard on every recorded write", () => {
    it("refuses no write that Clockify accepted, except a timer that it would strand, and still refuses most of what Clockify refused", { timeout: 300_000 }, () => {
        const wrong = new Map<string, string>(), judged = new Map<string, number>(), stranded = new Set<string>();
        let refused = 0, prevented = 0;
        for (const write of recordedWrites()) {
            const { source, operation, role, status, verdict } = write;
            if (status === 401 || status === 403) {
                if (role !== undefined) refused++;
                if (verdict.kind === "refuse") prevented++;
                continue;
            }
            judged.set(String(role), (judged.get(String(role)) ?? 0) + 1);
            if (verdict.kind === "allow") continue;
            if (strandsTimer(write)) stranded.add((verdict.error as SettingsConflictError).setting);
            else {
                const key = [operation.name, role, verdict.error.name].join(" ");
                if (!wrong.has(key)) wrong.set(key, source);
            }
        }
        expect(Object.fromEntries(wrong)).toEqual({});
        expect([...stranded].sort()).toEqual(Object.keys(REQUIRED).sort());
        for (const role of ["owner", "admin", "project_manager", "team_manager", "member"]) expect(judged.get(role), role).toBeGreaterThan(500);
        expect(prevented / refused).toBeGreaterThan(0.5);
    });
});
