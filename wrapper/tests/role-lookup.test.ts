import { describe, expect, it } from "vitest";

import { createRoleLookup, type RoleData } from "../internal/role-lookup.js";

const PLANNERS = "schedulingSettings.whoCanCreateAssignments";
const adminsPlan = { [PLANNERS]: "ADMINS" };

interface Recorded {
    role: "manager" | "member";
    state?: Record<string, unknown>;
    decision: RoleData["decisions"][number];
    /** The row of an accepted request beside the refused one. */
    accepted?: number;
}

/** The data of one operation. The answers stand in rows 1, 2 and so on of one recording. */
function recorded(answers: Recorded[], limitedBy = PLANNERS): RoleData {
    const roles = ["manager", "member"], decisions = ["allow", "deny", "varies", "own", "others"] as const;
    return {
        roles, decisions, limitedBy, operations: ["createThing"], actions: ["things.create"],
        states: answers.map(({ state = {} }) => state), denials: [[403, 501, "Access Denied"]], files: ["recording.json"], fields: [],
        rows: answers.map(({ role, decision, accepted }, at) => [0, roles.indexOf(role), at, decisions.indexOf(decision), decision === "allow" ? -1 : 0,
            0, at + 1, -1, ...(accepted === undefined ? [] as const : [0, accepted] as const)]),
    };
}
/** The SDK's answer to `role` in a workspace where `planners` may create assignments. */
function answer(answers: Recorded[], role: string, planners?: string, limitedBy?: string) {
    const settings = planners === undefined ? {} : { schedulingSettings: { whoCanCreateAssignments: planners } };
    return createRoleLookup(recorded(answers, limitedBy), { source: "decisive" }).answer("createThing", role, settings);
}

describe("the lookup of recorded role answers", () => {
    it("an operation is found by both of its names, and a name without a partner stays as it is", () => {
        const data = recorded([]), lookup = createRoleLookup({ ...data, operations: ["createThing", "oldThing"], actions: ["things.create", null] }, { source: "decisive" });
        expect(["things.create", "createThing", "other"].map((name) => lookup.operationId(name))).toEqual(["createThing", "createThing", "other"]);
        expect(["createThing", "things.create", "oldThing", "other"].map((name) => lookup.action(name))).toEqual(["things.create", "things.create", "oldThing", "other"]);
    });

    it("the limiting setting does not outweigh what the person's other role may do", () => {
        const data: Recorded[] = [{ role: "manager", decision: "allow" }, { role: "member", state: adminsPlan, decision: "deny" }];
        expect(answer(data, "manager+member", "ADMINS").decision).toBe("varies");
        // Another setting makes the state more specific.
        expect(answer(data, "manager+member", "ADMINS", "anotherSetting").decision).toBe("deny");
    });

    it("the refusal of one setting holds against each answer whose state does not name that setting", () => {
        const allowed: Recorded[] = [{ role: "member", state: { rates: true, lock: null }, decision: "allow" }, { role: "manager", state: { rates: true }, decision: "allow" }];
        const ask = (answers: Recorded[], role: string, settings: Record<string, unknown>) => {
            const data = recorded([...answers, { role: "member", state: { timerOnly: true }, decision: "deny" }]);
            return createRoleLookup({ ...data, rows: data.rows.slice(0, -1), bySetting: data.rows.slice(-1) }, { source: "decisive" }).answer("createThing", role, settings).decision;
        };
        expect([true, false].map((timerOnly) => ask(allowed, "member", { rates: true, timerOnly }))).toEqual(["deny", "allow"]);
        // The answers of the other role stay, and a state that names the setting answers for itself.
        expect(ask(allowed, "manager+member", { rates: true, timerOnly: true })).toBe("varies");
        expect(ask([...allowed, { role: "member", state: { rates: true, timerOnly: true }, decision: "varies" }], "member", { rates: true, timerOnly: true })).toBe("varies");
    });

    it("a recorded value of the limiting setting does not answer for another value, or for a workspace without the setting", () => {
        const data: Recorded[] = [{ role: "member", state: adminsPlan, decision: "deny" }];
        const answers = (limitedBy?: string) => ["ADMINS", "ANYONE", undefined].map((planners) => {
            const { decision, everyState } = answer(data, "member", planners, limitedBy);
            return [decision, everyState];
        });
        expect(answers()).toEqual([["deny", undefined], ["unknown", undefined], ["unknown", undefined]]);
        // Another setting does: every recorded state gave this answer.
        expect(answers("anotherSetting")).toEqual([["deny", undefined], ["deny", true], ["deny", true]]);
    });

    it("what was recorded with another value of the limiting setting does not keep the other recordings from answering", () => {
        const data: Recorded[] = [{ role: "member", state: adminsPlan, decision: "deny" }, { role: "member", state: { locked: true }, decision: "allow" }];
        expect(answer(data, "member", "ANYONE")).toMatchObject({ decision: "allow", everyState: true });
    });

    it("a refusal does not hold for two roles when one was recorded only with another value of the limiting setting", () => {
        const data: Recorded[] = [{ role: "manager", decision: "deny" }, { role: "member", state: adminsPlan, decision: "deny" }];
        expect(["manager", "manager+member"].map((role) => answer(data, role, "ANYONE").decision)).toEqual(["deny", "unknown"]);
        expect(answer(data, "manager+member", "ADMINS").decision).toBe("deny");
    });

    it("an answer says when only the caller's own record is accepted, or only that one refused", () => {
        const data: Recorded[] = [{ role: "manager", decision: "others" }, { role: "member", decision: "own" }];
        expect(answer(data, "member")).toMatchObject({ decision: "varies", ownOnly: true });
        expect(answer(data, "member")).not.toHaveProperty("ownRefused");
        expect(answer(data, "manager")).toMatchObject({ decision: "varies", ownRefused: true });
        expect(answer(data, "manager")).not.toHaveProperty("ownOnly");
        // Two roles together can do both.
        expect(Object.keys(answer(data, "manager+member"))).toEqual(["decision", "operationId", "role", "source", "denial"]);
    });

    it("for the SDK, an answer that varies names the refused request", () => {
        expect(answer([{ role: "manager", decision: "allow" }, { role: "member", decision: "deny" }], "manager+member")).toEqual({
            decision: "varies", operationId: "createThing", role: "manager+member", source: "recording.json#/rows/2",
            denial: { status: 403, code: 501, message: "Access Denied", source: "recording.json#/rows/2" },
        });
    });

    it("for the twin, an answer names an accepted request, also one beside a refusal, and a refusal alone names none", () => {
        const source = (one: Recorded) => createRoleLookup(recorded([one]), { source: "accepted" }).answer("createThing", "member");
        expect(source({ role: "member", decision: "varies", accepted: 7 })).toMatchObject({ source: "recording.json#/rows/7", denial: { source: "recording.json#/rows/1" } });
        expect(source({ role: "member", decision: "allow" })).toMatchObject({ source: "recording.json#/rows/1" });
        expect(source({ role: "member", decision: "deny" })).not.toHaveProperty("source");
    });
});
