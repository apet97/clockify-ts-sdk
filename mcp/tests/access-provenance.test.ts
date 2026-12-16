import type * as Capabilities from "@apet97/clockify115-sdk/capabilities";
import { afterEach, expect, it, vi } from "vitest";

import { accessReport } from "../src/capability-report.js";

const recordings = vi.hoisted(() => ({ count: 0 }));
vi.mock("@apet97/clockify115-sdk/capabilities", async (load) => ({
    ...await load<typeof Capabilities>(),
    canPerform: () => {
        const derivedFrom = Array.from({ length: recordings.count }, (_, i) => `spec/evidence/run.json#rows/${i}`);
        return { status: "restricted", evidence: "derived", rule: "refused-role", reason: "Refused.", recovery: "Ask.",
            source: derivedFrom[0], derivedFrom, match: { derivedRule: "refused-role", derivedFrom } };
    },
}));
afterEach(() => { recordings.count = 0; });

it.each([[1, 1], [3, 3], [4, 3], [40, 3]])("lists at most three of %i recordings behind a derived refusal", (count, listed) => {
    recordings.count = count;
    const { statements } = accessReport(["TEAM_MANAGER", "PROJECT_MANAGER"], undefined);
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) {
        expect(statement).toMatchObject({ state: "denied", evidence: "derived", rule: "refused-role" });
        expect(statement.derivedFrom).toHaveLength(listed);
        expect(statement.derivedFromCount).toBe(count > listed ? count : undefined);
    }
});
