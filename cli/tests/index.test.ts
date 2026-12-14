import { describe, expect, it } from "vitest";

import { PACKAGE_VERSION } from "../src/generated/version.js";
import { buildProgram } from "../src/index.js";

describe("buildProgram", () => {
    it("advertises the renamed CLI contract", () => {
        const program = buildProgram();
        const commandNames = program.commands.map((command) => command.name()).sort();

        expect(program.name()).toBe("clockify115");
        expect(program.description()).toContain("@apet97/clockify115-cli");
        expect(program.description()).toContain("@apet97/clockify115-sdk");
        expect(program.version()).toBe(PACKAGE_VERSION);
        expect(commandNames).toEqual([
            "api",
            "apply",
            "approvals",
            "audit-log",
            "auth",
            "batch",
            "can",
            "clients",
            "commands",
            "completion",
            "doctor",
            "entries",
            "expenses",
            "invoices",
            "log",
            "operations",
            "plan",
            "projects",
            "reports",
            "scheduling",
            "shared-reports",
            "skill",
            "start",
            "status",
            "stop",
            "tags",
            "tasks",
            "timeoff",
            "users",
            "webhooks",
        ]);
        expect(commandNames).toHaveLength(30);
    });
});
