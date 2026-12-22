import { describe, expect, it } from "vitest";

import { createRoleLookup, type RoleData } from "../internal/role-lookup.js";

const PLANNERS = "schedulingSettings.whoCanCreateAssignments";

interface Recorded {
    role: "manager" | "member";
    state?: Record<string, unknown>;
    decision: RoleData["decisions"][number];
    /** The row of an accepted request beside the refused one. */
    accepted?: number;
}

/** The data of one operation. The answers stand in rows 1, 2 and so on of one recording. */
function recorded(answers: Recorded[], limitedBy?: string): RoleData {
    const roles = ["manager", "member"], decisions = ["allow", "deny", "varies"] as const;
    return {
        roles, decisions, operations: ["createThing"], actions: ["things.create"],
        states: answers.map(({ state = {} }) => state), denials: [[403, 501, "Access Denied"]], files: ["recording.json"], fields: [],
        rows: answers.map(({ role, decision, accepted }, at) => [0, roles.indexOf(role), at, decisions.indexOf(decision), decision === "allow" ? -1 : 0,
            0, at + 1, -1, ...(accepted === undefined ? [] as const : [0, accepted] as const)]),
        ...(limitedBy === undefined ? {} : { limitedBy }),
    };
}
const adminsPlan = { schedulingSettings: { whoCanCreateAssignments: "ADMINS" } }, everyonePlans = { schedulingSettings: { whoCanCreateAssignments: "ANYONE" } };

describe("the lookup of recorded role answers", () => {
    it("the limiting setting does not outweigh what the person's other role may do", () => {
        const data: Recorded[] = [{ role: "manager", decision: "allow" }, { role: "member", state: { [PLANNERS]: "ADMINS" }, decision: "deny" }];
        const answer = (limitedBy?: string) => createRoleLookup(recorded(data, limitedBy), { source: "decisive" }).answer("createThing", "manager+member", adminsPlan).decision;
        expect([answer(PLANNERS), answer()]).toEqual(["varies", "deny"]);
    });

    it("a recorded value of the limiting setting does not answer for another value, or for a workspace without the setting", () => {
        const data: Recorded[] = [{ role: "member", state: { [PLANNERS]: "ADMINS" }, decision: "deny" }];
        const answer = (settings: object, limitedBy?: string) => {
            const { decision, everyState } = createRoleLookup(recorded(data, limitedBy), { source: "decisive" }).answer("createThing", "member", { ...settings });
            return [decision, everyState];
        };
        expect([adminsPlan, everyonePlans, {}].map((settings) => answer(settings, PLANNERS))).toEqual([["deny", undefined], ["unknown", undefined], ["unknown", undefined]]);
        // Another setting does: every recorded state gave this answer.
        expect([adminsPlan, everyonePlans, {}].map((settings) => answer(settings))).toEqual([["deny", undefined], ["deny", true], ["deny", true]]);
    });

    it("for the SDK, an answer that varies names the refused request", () => {
        const lookup = createRoleLookup(recorded([{ role: "manager", decision: "allow" }, { role: "member", decision: "deny" }]), { source: "decisive" });
        expect(lookup.answer("createThing", "manager+member")).toEqual({
            decision: "varies", operationId: "createThing", role: "manager+member", source: "recording.json#/rows/2",
            denial: { status: 403, code: 501, message: "Access Denied", source: "recording.json#/rows/2" },
        });
    });

    it("for the twin, an answer names an accepted request, also one beside a refusal, and a refusal alone names none", () => {
        const source = (answer: Recorded) => createRoleLookup(recorded([answer]), { source: "accepted" }).answer("createThing", "member");
        expect(source({ role: "member", decision: "varies", accepted: 7 })).toMatchObject({ source: "recording.json#/rows/7", denial: { source: "recording.json#/rows/1" } });
        expect(source({ role: "member", decision: "allow" })).toMatchObject({ source: "recording.json#/rows/1" });
        expect(source({ role: "member", decision: "deny" })).not.toHaveProperty("source");
    });
});
