import { afterEach, describe, expect, it, vi } from "vitest";

import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { registeredToolsFor } from "../src/tool-registry.js";
import {
    GUARDED_TOOL_RISKS,
    hintsForTool,
    TOOL_HINT_ESCALATIONS,
    TOOL_RISK_BY_NAME,
    riskForGuardedTool,
    riskForTool,
    riskForUnguardedTool,
    type ToolRisk,
} from "../src/tool-risk.js";

const EXPECTED_DISTRIBUTION = {
    read: 66,
    routine_write: 25,
    business_write: 42,
    external_side_effect: 5,
    privileged: 3,
    destructive: 24,
} satisfies Record<ToolRisk, number>;

function fakeContext(): Context {
    const guard: unknown = new Proxy(function () {}, {
        get: () => guard,
        apply: () => {
            throw new Error("tool handler must not run during introspection");
        },
    });
    return { workspaceId: "ws-introspect", client: guard as Context["client"] };
}

function liveRegistrations() {
    return registeredToolsFor(buildServer(fakeContext()));
}

describe("MCP tool risk registry", () => {
    it("classifies exactly the live 165-tool surface once", () => {
        const governedNames = Object.keys(TOOL_RISK_BY_NAME).sort((a, b) => a.localeCompare(b));
        const liveNames = [...liveRegistrations().keys()].sort((a, b) => a.localeCompare(b));

        expect(governedNames).toEqual(liveNames);
        expect(governedNames).toHaveLength(165);
        expect(new Set(governedNames).size).toBe(165);
    });

    it("pins the six required risk totals and 73 guarded tools", () => {
        const distribution = Object.values(TOOL_RISK_BY_NAME).reduce(
            (counts, risk) => ({ ...counts, [risk]: counts[risk] + 1 }),
            {
                read: 0,
                routine_write: 0,
                business_write: 0,
                external_side_effect: 0,
                privileged: 0,
                destructive: 0,
            } satisfies Record<ToolRisk, number>,
        );

        expect(distribution).toEqual(EXPECTED_DISTRIBUTION);
        expect(
            Object.values(TOOL_RISK_BY_NAME).filter((risk) =>
                GUARDED_TOOL_RISKS.includes(risk as (typeof GUARDED_TOOL_RISKS)[number]),
            ),
        ).toHaveLength(74);
    });

    it("fails closed for an ungoverned tool name", () => {
        expect(() => riskForTool("clockify_not_governed")).toThrowError(
            "Unclassified MCP tool: clockify_not_governed",
        );
    });

    it("rejects a tool registered through the wrong helper family", () => {
        expect(() => riskForUnguardedTool("clockify_tools_read")).toThrow(/defineDelegatingTool/);
        expect(() => riskForGuardedTool("clockify_tools_write")).toThrow(/defineDelegatingTool/);
        expect(() => riskForUnguardedTool("clockify_invoices_delete")).toThrowError(
            "clockify_invoices_delete must use defineGuardedTool",
        );
        expect(() => riskForGuardedTool("clockify_status")).toThrowError(
            "clockify_status must use defineTool",
        );
    });

    it("publishes live risk and confirmation metadata with derived annotations", () => {
        const registrations = liveRegistrations();

        for (const [name, risk] of Object.entries(TOOL_RISK_BY_NAME)) {
            const registration = registrations.get(name);
            expect(registration, name).toBeDefined();
            expect(registration?._meta?.["io.github.apet97.clockify115/risk"], name).toBe(risk);
            expect(registration?._meta?.["io.github.apet97.clockify115/confirmation"], name).toBe(
                ["clockify_tools_read","clockify_tools_write"].includes(name) ? "target" : GUARDED_TOOL_RISKS.includes(risk as never) ? "preview_token" : "none",
            );
            expect(registration?._meta?.["ui/resourceUri"], name).toBeUndefined();
            expect(registration?._meta?.ui, name).toMatchObject({
                visibility: expect.arrayContaining(["model"]),
            });
            expect(registration?.annotations?.readOnlyHint, name).toBe(risk === "read");
            // Risk-derived, raised only by TOOL_HINT_ESCALATIONS (pinned per tool below).
            expect(registration?.annotations?.destructiveHint, name).toBe(
                hintsForTool(name, risk).destructiveHint,
            );
            expect(registration?.annotations?.openWorldHint, name).toBe(
                hintsForTool(name, risk).openWorldHint,
            );
            if (risk === "destructive") expect(registration?.annotations?.destructiveHint, name).toBe(true);
            if (risk === "external_side_effect") {
                expect(registration?.annotations?.openWorldHint, name).toBe(true);
            }
        }
    });

    it("pins the five audited tools' risk, scope-relevant class and protocol hints", () => {
        const hints = (name: string) => liveRegistrations().get(name)?.annotations;
        // Full-list replace and role removal are destructive; both keep the admin scope.
        expect(riskForTool("clockify_projects_memberships_update")).toBe("destructive");
        expect(hints("clockify_projects_memberships_update")).toMatchObject({ destructiveHint: true });
        expect(riskForTool("clockify_users_revoke_role")).toBe("destructive");
        expect(hints("clockify_users_revoke_role")).toMatchObject({ destructiveHint: true });
        // The invitation email is an outside side effect, but the tool stays privileged
        // (admin scope) -- the hint is raised, the risk class is not lowered.
        expect(riskForTool("clockify_users_invite")).toBe("privileged");
        expect(hints("clockify_users_invite")).toMatchObject({ openWorldHint: true, destructiveHint: false });
        // A PUT full replace clears omitted fields: destructive, still write-scoped and idempotent.
        expect(riskForTool("clockify_entries_update")).toBe("business_write");
        expect(hints("clockify_entries_update")).toMatchObject({ destructiveHint: true, idempotentHint: true });
        // upsert:false creates duplicates on repeat.
        expect(hints("clockify_create_work_package")).toMatchObject({ idempotentHint: false });
    });

    it("only raises hints on confirmation-guarded tools", () => {
        for (const name of Object.keys(TOOL_HINT_ESCALATIONS)) {
            expect(GUARDED_TOOL_RISKS, name).toContain(riskForTool(name));
        }
    });
});

describe("exact operations and the curated registry", () => {
    afterEach(() => {
        vi.doUnmock("../src/exact/catalog.js");
        vi.resetModules();
    });

    it("publishes the metadata keys clients read", async () => {
        vi.resetModules();
        const fresh = await import("../src/tool-risk.js");

        expect(fresh.RISK_META_KEY).toBe("io.github.apet97.clockify115/risk");
        expect(fresh.CONFIRMATION_META_KEY).toBe("io.github.apet97.clockify115/confirmation");
    });

    it("takes an exact operation's risk and raised hints from the catalog", () => {
        expect(riskForTool("clockify_api_time_entries_update")).toBe("privileged");
        expect(hintsForTool("clockify_api_time_entries_update", "privileged")).toEqual({
            destructiveHint: true,
            openWorldHint: false,
        });
        expect(hintsForTool("clockify_api_workspaces_add_user", "privileged")).toEqual({
            destructiveHint: false,
            openWorldHint: true,
        });
    });

    it("fails closed for an exact name the catalog does not hold", () => {
        expect(() => riskForTool("clockify_api_not_an_operation")).toThrowError(
            "Unclassified MCP tool: clockify_api_not_an_operation",
        );
    });

    it("never loads the exact catalog to classify a curated tool", async () => {
        const exactOperations = vi.fn(() => new Map());
        vi.resetModules();
        vi.doMock("../src/exact/catalog.js", () => ({ exactOperations }));
        const fresh = await import("../src/tool-risk.js");

        expect(fresh.riskForTool("clockify_status")).toBe("read");
        expect(fresh.hintsForTool("clockify_status", "read")).toEqual({
            destructiveHint: false,
            openWorldHint: false,
        });
        expect(exactOperations).not.toHaveBeenCalled();
    });
});
