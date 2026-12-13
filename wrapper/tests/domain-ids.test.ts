import fc from "fast-check";
import { describe, expect, it } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import * as ids from "../internal/domain-ids.js";

const constructors = {
    workspace: ids.workspaceId, project: ids.projectId, user: ids.userId, client: ids.clientId,
    tag: ids.tagId, task: ids.taskId, timeEntry: ids.timeEntryId, customField: ids.customFieldId,
    addon: ids.addonId, assignment: ids.assignmentId, balanceAssignment: ids.balanceAssignmentId,
    category: ids.categoryId, expense: ids.expenseId, file: ids.fileId, holiday: ids.holidayId,
    invoice: ids.invoiceId, policy: ids.policyId, request: ids.requestId, webhook: ids.webhookId, currency: ids.currencyId,
} satisfies { [K in ids.EntityKind]: (value: string) => ids.EntityId<K> };

const kinds = Object.keys(constructors) as ids.EntityKind[];
const hexDigit = fc.constantFrom(...Array.from("0123456789abcdefABCDEF"));
const rawId = fc.string({ unit: hexDigit, minLength: 24, maxLength: 24 });

describe("Clockify entity IDs", () => {
    it("keeps testkit identifiers usable as ordinary keys across a JSON round trip", () => {
        const { workspaceId, userId, fixtures, state } = seedWorkspace({ scenarios: ["required-custom-fields"] });
        const wire = {
            workspaceId, userId, projectId: fixtures.projects.public.id, taskId: fixtures.tasks.public.id,
            timeEntryId: fixtures.entries.own.id, customFieldId: state.customFields[0]!.id,
        };
        const checked = {
            workspaceId: ids.workspaceId(workspaceId), userId: ids.userId(userId),
            projectId: ids.projectId(wire.projectId), taskId: ids.taskId(wire.taskId),
            timeEntryId: ids.timeEntryId(wire.timeEntryId), customFieldId: ids.parseId("customField", wire.customFieldId),
        };
        expect(JSON.parse(JSON.stringify(checked))).toEqual(wire);
        expect(state.projects.find((project) => project.id === checked.projectId)?.name).toBe(fixtures.projects.public.name);
    });

    it("preserves every digit, leading zero and letter case in constructors and unknown-input parsers", () => {
        fc.assert(fc.property(rawId, (value) => {
            for (const kind of kinds) {
                expect(constructors[kind](value)).toBe(value);
                expect(ids.parseId(kind, value)).toBe(value);
            }
        }));
    });

    it("rejects edits that introduce one non-hex character or change the length", () => {
        fc.assert(fc.property(
            fc.constantFrom(...kinds), rawId, fc.integer({ min: 0, max: 23 }),
            fc.constantFrom("G", "z", "-", "_", "\0", "Ａ", "１", "\t", "\n", " "),
            (kind, value, position, replacement) => {
                const left = value.slice(0, position);
                const right = value.slice(position + 1);
                expect(() => constructors[kind](left + replacement + right)).toThrow(TypeError);
                expect(() => ids.parseId(kind, left + right)).toThrow(TypeError);
                expect(() => ids.parseId(kind, value + "0")).toThrow(TypeError);
            },
        ));
    });

    it("never trims or normalizes input even when an otherwise valid ID ends with a line break", () => {
        const value = "00FfeEDdCcBbaA9988776655";
        expect(ids.projectId(value)).toBe(value);
        for (const separator of [" ", "\r", "\n", "\r\n", "\t", "\0", "\u00a0", "\u2028", "\u2029", "\ufeff"]) {
            expect(() => ids.projectId(separator + value)).toThrow(TypeError);
            expect(() => ids.projectId(value + separator)).toThrow(TypeError);
        }
    });

    it("rejects unknown kinds and values that would require coercion", () => {
        const value = "a".repeat(24);
        for (const input of [null, undefined, 123, true, [value], { toString: () => value }, { id: value }]) {
            expect(() => ids.parseId("user", input)).toThrow(TypeError);
        }
        for (const kind of ["", "Project", "toString", "unknown", null]) {
            expect(() => ids.parseId(kind as ids.EntityKind, value)).toThrow(TypeError);
        }
    });
});
