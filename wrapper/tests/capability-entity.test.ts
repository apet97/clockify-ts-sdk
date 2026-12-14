import { describe, expect, it } from "vitest";

import { canPerform, parseCapabilityEntity } from "../capabilities.js";

describe("entity questions supplied by a CLI or MCP client", () => {
    it("keeps explicit flags and the order and multiplicity of document types after parsing", () => {
        const input = { fieldType: "CHECKBOX", checkboxDefault: null, billable: false, changes: ["TASKS", "TAGS", "TASKS"] };
        const parsed = parseCapabilityEntity(input);
        input.changes.reverse();
        input.changes[0] = "USER";
        expect(parsed).toEqual({ fieldType: "CHECKBOX", checkboxDefault: null, billable: false, changes: ["TASKS", "TAGS", "TASKS"] });
        expect(Object.isFrozen(parsed.changes)).toBe(true);
    });

    it("passes a feature request through to a documented plan decision", () => {
        const entity = parseCapabilityEntity({ budget: true });
        const result = canPerform("projects.create", { plan: "FREE", entity });
        expect(result).toMatchObject({ status: "restricted", evidence: "documented", reason: "plan_feature_unavailable" });
    });

    it.each([null, [], { biillable: true }, { managed: "false" }, { userId: "me" },
        { changes: ["TASKS"] }, { changes: ["TASKS", "TAG"] }, { fieldType: "OTHER" }, { role: "owner" },
        { settings: { onlyAdminsCreateTask: false } }])("refuses incomplete or mis-scoped arguments %j", value => {
        expect(() => parseCapabilityEntity(value)).toThrow(TypeError);
    });
});
