import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import {
    PlanUnavailableError, SettingsConflictError, checkPlan, checkSetting, checkSettings, featureAvailable, normalizePlan,
    planGuard, workspacePlanFacts,
} from "../index.js";
import { PLAN_FEATURE_FLAGS, PLAN_SETTINGS } from "../internal/capability-data.js";

const json = (file: string) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));
const official = json("spec/official/clockify.official.2026-12-18.openapi.json");
const observed = json("spec/evidence/plan-workspace-20261220.json") as { featureSubscriptionType: string; features: string[] };
const recorded = json("spec/evidence/plan-free-20261222.json") as { rows: { case: string; when?: Record<string, unknown>;
    request: { body?: Record<string, unknown> }; status: number; response?: Record<string, unknown>; outcome: string }[] };
const caught = (run: () => void): unknown => {
    try {
        run();
    } catch (error) {
        return error;
    }
    return undefined;
};
const plans = ["FREE", "BASIC", "STANDARD", "PRO", "ENTERPRISE"] as const;
const facts = (plan: string, settings: Record<string, unknown> = {}) =>
    workspacePlanFacts({ featureSubscriptionType: plan, workspaceSettings: settings });

// One representative feature per tier: [action, input, lowest tier that has it, feature].
const representative = [
    ["projects.update", { body: { name: "p", isPublic: false } }, "BASIC", "private-projects"],
    ["approvals.list", {}, "STANDARD", "approvals"],
    ["scheduling.list", {}, "PRO", "scheduling"],
    ["expenses.list", {}, "PRO", "expenses"],
    ["auditLogReport.search", {}, "ENTERPRISE", "audit-log"],
] as const;

describe("plan matrix", () => {
    it("covers every official Feature flag and workspace setting", () => {
        const schemas = official.components.schemas as {
            Feature: { oneOf: [{ enum: string[] }] };
            WorkspaceSettingsDtoV1: { properties: Record<string, unknown> };
        };
        expect(Object.keys(PLAN_FEATURE_FLAGS).sort()).toEqual([...schemas.Feature.oneOf[0].enum].sort());
        expect(Object.keys(PLAN_SETTINGS).sort()).toEqual(Object.keys(schemas.WorkspaceSettingsDtoV1.properties).sort());
    });

    it("normalizes FeaturePlan names, including the observed ENTERPRISE_YEAR_2021", () => {
        expect(normalizePlan(observed.featureSubscriptionType)).toBe("ENTERPRISE");
        expect(normalizePlan("STANDARD_2021")).toBe("STANDARD");
        expect(normalizePlan("TRIAL")).toBe("PRO");
        expect(normalizePlan("PROFESSIONAL")).toBeNull();
        expect(normalizePlan(undefined)).toBeNull();
    });

    it("lets the observed Enterprise feature list carry every flag the matrix places at or below Enterprise", () => {
        const enterprise = workspacePlanFacts(observed);
        for (const entry of Object.values(PLAN_FEATURE_FLAGS)) {
            if (entry) expect(featureAvailable(enterprise, entry.feature), entry.feature).toBe(true);
        }
    });
});

describe("plan × representative feature", () => {
    for (const [action, input, minimum, feature] of representative) {
        for (const plan of plans) {
            const allowed = plans.indexOf(plan) >= plans.indexOf(minimum);
            it(`${plan} ${allowed ? "allows" : "refuses"} ${action}`, () => {
                const run = () => checkPlan(action, facts(plan), input);
                if (allowed) {
                    expect(run).not.toThrow();
                    return;
                }
                try {
                    run();
                    expect.unreachable();
                } catch (error) {
                    expect(error).toBeInstanceOf(PlanUnavailableError);
                    const refusal = error as PlanUnavailableError;
                    expect(refusal.code).toBe("plan_feature_unavailable");
                    expect(refusal.requiredPlan).toBe(minimum);
                    expect(refusal.features).toContain(feature);
                }
            });
        }
    }

    it("carries the recorded answer of the FREE plan, and the same answer as inferred for another request or plan", () => {
        const answer = (action: Parameters<typeof checkPlan>[0], plan: string, body: Record<string, unknown>) =>
            (caught(() => checkPlan(action, facts(plan), { body })) as PlanUnavailableError).answer;
        const refused = recorded.rows.find((row) => row.case === "projects.create" && row.when?.billable)!;
        const billable = { status: refused.status, body: refused.response };
        expect(answer("projects.create", "FREE", { name: "p", billable: true })).toMatchObject({ ...billable, label: "recorded",
            source: "spec/evidence/plan-free-20261222.json#/rows/" + String(recorded.rows.indexOf(refused)) });
        expect(answer("projects.create", "FREE", { name: "p", hourlyRate: { amount: 100 } })).toMatchObject({ ...billable, label: "inferred" });
        const entry = recorded.rows.find((row) => row.case === "timeEntries.update" && row.when?.changesBillable)!;
        // The feature refuses each kind of record with its own answer, so another operation on time entries takes that one.
        expect(answer("timeEntries.createForUser", "FREE", { billable: true })).toMatchObject({ status: entry.status, body: entry.response, label: "inferred" });
        expect(answer("reports.summary", "FREE", { exportType: "XLSX" })).toMatchObject({ status: 400, label: "inferred",
            body: { code: 501, message: "Export type: XLSX is not supported on current plan. Please upgrade your subscription plan." } });
    });

    it("lets a request through that the FREE plan answered, whatever the documents say", () => {
        const accepted = recorded.rows.filter((row) => row.outcome === "answered");
        expect(accepted.length).toBeGreaterThan(0);
        for (const { case: action, request } of accepted) {
            expect(caught(() => checkPlan(action as Parameters<typeof checkPlan>[0], facts("FREE"), request)), action).toBeUndefined();
        }
    });

    it("has no answer for a feature without a recording", () => {
        const error = caught(() => checkPlan("auditLogReport.search", facts("PRO"))) as PlanUnavailableError;
        expect(error.features).toEqual(["audit-log"]);
        expect(error.answer).toBeUndefined();
    });

    it("tells a change from a value that an update sends back", () => {
        const update = (current?: Record<string, unknown>) =>
            caught(() => checkPlan("projects.update", facts("FREE"), { body: { name: "p", isPublic: true, billable: true } }, undefined, current));
        expect(update()).toBeUndefined();
        expect(update({ billable: true })).toBeUndefined();
        expect(update({ billable: false })).toBeInstanceOf(PlanUnavailableError);
    });

    it("reads the conditions of a create from its body", () => {
        const refused = (action: Parameters<typeof checkPlan>[0], plan: string, body: Record<string, unknown>) =>
            (caught(() => checkPlan(action, facts(plan), { body })) as PlanUnavailableError | undefined)?.features;
        expect(refused("timeEntries.create", "FREE", { type: "BREAK" })).toEqual(["breaks"]);
        expect(refused("timeEntries.createForUser", "STANDARD", { customFields: [{ customFieldId: "c", value: 1 }] })).toEqual(["custom-fields"]);
        expect(refused("timeEntries.createForUser", "FREE", { customFields: [] })).toBeUndefined();
        expect(refused("tasks.create", "FREE", { name: "t", userGroupIds: ["g"] })).toEqual(["user-groups"]);
        expect(refused("tasks.create", "FREE", { name: "t" })).toBeUndefined();
    });

    it("requires isPublic true on a Free project PUT", () => {
        expect(() => checkPlan("projects.update", facts("FREE"), { body: { name: "p" } })).toThrow(PlanUnavailableError);
        expect(() => checkPlan("projects.update", facts("FREE"), { body: { name: "p", isPublic: true } })).not.toThrow();
        expect(() => checkPlan("projects.update", facts("BASIC"), { body: { name: "p" } })).not.toThrow();
    });

    it("lets a TRIAL workspace, which has every paid feature, make a project private", () => {
        expect(() => checkPlan("projects.update", facts("TRIAL"), { body: { name: "p", isPublic: false } })).not.toThrow();
        const listed = workspacePlanFacts({ featureSubscriptionType: "TRIAL", features: ["TIME_TRACKING", "PRIVATE_PROJECT_ACCESS"] });
        expect(() => checkPlan("projects.update", listed, { body: { name: "p", isPublic: false } })).not.toThrow();
    });

    it("prefers the workspace features list over the tier", () => {
        const listed = workspacePlanFacts({ featureSubscriptionType: "ENTERPRISE_YEAR_2021", features: ["TIME_TRACKING"] });
        expect(() => checkPlan("approvals.list", listed)).toThrow(PlanUnavailableError);
    });
});

describe("settings by plan", () => {
    it("refuses a setting value whose feature the plan lacks", () => {
        expect(() => checkSetting(facts("PRO"), "timeTrackingMode", "STOPWATCH_ONLY")).not.toThrow();
        expect(() => checkSetting(facts("STANDARD"), "timeTrackingMode", "STOPWATCH_ONLY")).toThrow(PlanUnavailableError);
        expect(() => checkSetting(facts("STANDARD"), "timeTrackingMode", "DEFAULT")).not.toThrow();
        expect(() => checkSetting(facts("BASIC"), "approvalSettings", { approvalEnabled: true })).toThrow(PlanUnavailableError);
        expect(() => checkSetting(facts("FREE"), "forceTasks", true)).toThrow(PlanUnavailableError);
        expect(() => checkSetting(facts("FREE"), "weekStart", "SUNDAY")).not.toThrow();
    });

    it("refuses a timer start that required fields would strand", () => {
        const settings = { forceTags: true, forceTasks: true };
        const start = { body: { start: "2026-12-20T10:00:00Z", projectId: "p", taskId: "t" } };
        expect(() => checkSettings("timeEntries.create", settings, start)).toThrow(SettingsConflictError);
        expect(() => checkSettings("timeEntries.create", settings, { body: { ...start.body, tagIds: ["x"] } })).not.toThrow();
        try {
            checkSettings("timeEntries.create", settings, start);
        } catch (error) {
            expect((error as SettingsConflictError).reason).toBe("required-tags");
            expect((error as SettingsConflictError).recovery).toContain("stop a timer");
        }
    });

    it("refuses a timer start that a required custom field would strand", () => {
        // m-settings: with "QA required field" required, the timer start answered 201 and its stop 400 code 501.
        const field = { id: "cf1", name: "QA required field", required: true, status: "VISIBLE", entityType: "TIMEENTRY" };
        const start = { body: { start: "2026-12-20T10:00:00Z", projectId: "p", description: "d" } };
        const error = caught(() => checkSettings("timeEntries.create", {}, start, [field])) as SettingsConflictError;
        expect(error).toBeInstanceOf(SettingsConflictError);
        expect(error.reason).toBe("required-custom-field");
        expect(error.setting).toBe("customFields.cf1.required");
        expect(error.recovery).toContain("QA required field");
        expect(error.recovery).toContain("stop a timer");
        const manual = { body: { ...start.body, end: "2026-12-20T11:00:00Z" } };
        expect(caught(() => checkSettings("timeEntries.create", {}, manual, [field]))).toBeInstanceOf(SettingsConflictError);
        const valued = { body: { ...start.body, customFields: [{ customFieldId: "cf1", value: "x" }] } };
        expect(() => checkSettings("timeEntries.create", {}, valued, [field])).not.toThrow();
        const empty = { body: { ...start.body, customFields: [{ customFieldId: "cf1", value: "" }] } };
        expect(() => checkSettings("timeEntries.create", {}, empty, [field])).toThrow(SettingsConflictError);
        expect(() => checkSettings("timeEntries.create", {}, start, [{ ...field, required: false }])).not.toThrow();
        expect(() => checkSettings("timeEntries.create", {}, start, [{ ...field, status: "INACTIVE" }])).not.toThrow();
        expect(() => checkSettings("timeEntries.create", {}, start, [{ ...field, entityType: "USER" }])).not.toThrow();
        expect(() => checkSettings("timeEntries.create", {}, start,
            [{ ...field, projectDefaultValues: [{ projectId: "p", status: "INACTIVE", value: null }] }])).not.toThrow();
        expect(() => checkSettings("timeEntries.create", {}, start,
            [{ ...field, projectDefaultValues: [{ projectId: "other", status: "INACTIVE", value: null }] }])).toThrow(SettingsConflictError);
        expect(() => checkSettings("timeEntries.update", {}, start, [field])).not.toThrow();
    });

    it("refuses an end time under Force timer and a call to a switched-off feature", () => {
        const manual = { body: { start: "2026-12-20T10:00:00Z", end: "2026-12-20T11:00:00Z" } };
        expect(() => checkSettings("timeEntries.create", { timeTrackingMode: "STOPWATCH_ONLY" }, manual)).toThrow(SettingsConflictError);
        expect(() => checkSettings("timeEntries.create", { timeTrackingMode: "STOPWATCH_ONLY" }, { body: { start: "2026-12-20T10:00:00Z" } })).not.toThrow();
        const off = caught(() => checkSettings("expenses.list", { expensesEnabled: false })) as SettingsConflictError;
        expect(off).toBeInstanceOf(SettingsConflictError);
        expect(off.answer).toMatchObject({ status: 403, body: { code: 501, message: "Access Denied" }, label: "recorded" });
    });
});

describe("planGuard", () => {
    it("reads the workspace once and refuses before sending", async () => {
        let reads = 0, sent = 0;
        const fetch = async (url: string | URL | Request) => {
            const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
            if (path.endsWith("/workspaces/aaaaaaaaaaaaaaaaaaaaaaaa")) {
                reads++;
                return Response.json({ id: "aaaaaaaaaaaaaaaaaaaaaaaa", featureSubscriptionType: "BASIC_2021",
                    features: ["TIME_TRACKING", "PRIVATE_PROJECT_ACCESS"], workspaceSettings: {} });
            }
            sent++;
            return Response.json([]);
        };
        const client = createClockifyClient({ apiKey: "offline", fetch: fetch as typeof globalThis.fetch });
        const guard = planGuard(client, "aaaaaaaaaaaaaaaaaaaaaaaa");
        await expect(guard.check("approvals.list")).rejects.toBeInstanceOf(PlanUnavailableError);
        await expect(guard.call("approvals.list")).rejects.toBeInstanceOf(PlanUnavailableError);
        await guard.check("projects.list");
        expect(reads).toBe(1);
        expect(sent).toBe(0);
    });

    it("reads the workspace custom fields once for a timer start and refuses a missing required one", async () => {
        let fieldReads = 0, sent = 0;
        const fetch = async (url: string | URL | Request) => {
            const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
            if (path.endsWith("/workspaces/aaaaaaaaaaaaaaaaaaaaaaaa")) {
                return Response.json({ id: "aaaaaaaaaaaaaaaaaaaaaaaa", featureSubscriptionType: "ENTERPRISE_YEAR_2021", workspaceSettings: {} });
            }
            if (path.endsWith("/custom-fields")) {
                fieldReads++;
                return Response.json([{ id: "cf1", name: "QA required field", required: true, status: "VISIBLE", entityType: "TIMEENTRY" }]);
            }
            sent++;
            return Response.json({});
        };
        const client = createClockifyClient({ apiKey: "offline", fetch: fetch as typeof globalThis.fetch });
        const guard = planGuard(client, "aaaaaaaaaaaaaaaaaaaaaaaa");
        const start = { body: { start: "2026-12-20T10:00:00Z", projectId: "p" } };
        await expect(guard.check("timeEntries.create", start)).rejects.toMatchObject({ reason: "required-custom-field" });
        await expect(guard.call("timeEntries.create", start)).rejects.toBeInstanceOf(SettingsConflictError);
        await guard.check("timeEntries.create", { body: { ...start.body, customFields: [{ customFieldId: "cf1", value: "x" }] } });
        await guard.check("projects.list");
        expect(fieldReads).toBe(1);
        expect(sent).toBe(0);
    });

    for (const status of [401, 403]) {
        it(`skips only the custom-field check when the custom-field read answers ${status}`, async () => {
            let fieldReads = 0, sent = 0;
            const fetch = async (url: string | URL | Request) => {
                const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
                if (path.endsWith("/workspaces/aaaaaaaaaaaaaaaaaaaaaaaa")) {
                    return Response.json({ id: "aaaaaaaaaaaaaaaaaaaaaaaa", featureSubscriptionType: "ENTERPRISE_YEAR_2021",
                        workspaceSettings: { forceTags: true } });
                }
                if (path.endsWith("/custom-fields")) {
                    fieldReads++;
                    return Response.json({ code: 501, message: "Access Denied" }, { status });
                }
                sent++;
                return Response.json({ id: "e1" }, { status: 201 });
            };
            const client = createClockifyClient({ apiKey: "offline", fetch: fetch as typeof globalThis.fetch, maxRetries: 0 });
            const guard = planGuard(client, "aaaaaaaaaaaaaaaaaaaaaaaa");
            const start = { body: { start: "2026-12-20T10:00:00Z", projectId: "p", tagIds: ["t"] } };
            await guard.check("timeEntries.create", start);
            await guard.call("timeEntries.create", start);
            await expect(guard.check("timeEntries.create", { body: { start: "2026-12-20T10:00:00Z", projectId: "p" } }))
                .rejects.toMatchObject({ reason: "required-tags" });
            expect(fieldReads).toBe(1);
            expect(sent).toBe(1);
        });
    }

    it("still throws when a successful custom-field read is incomplete", async () => {
        const fetch = async (url: string | URL | Request) => {
            const path = new URL(String(url instanceof Request ? url.url : url)).pathname;
            if (path.endsWith("/workspaces/aaaaaaaaaaaaaaaaaaaaaaaa")) {
                return Response.json({ id: "aaaaaaaaaaaaaaaaaaaaaaaa", featureSubscriptionType: "ENTERPRISE_YEAR_2021", workspaceSettings: {} });
            }
            return new Response("not json", { status: 200, headers: { "content-type": "application/json" } });
        };
        const client = createClockifyClient({ apiKey: "offline", fetch: fetch as typeof globalThis.fetch, maxRetries: 0 });
        const guard = planGuard(client, "aaaaaaaaaaaaaaaaaaaaaaaa");
        await expect(guard.check("timeEntries.create", { body: { start: "2026-12-20T10:00:00Z" } })).rejects.toBeInstanceOf(Error);
    });
});
