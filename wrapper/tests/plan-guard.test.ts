import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { createClockifyClient } from "../create-client.js";
import {
    PlanUnavailableError, SettingsConflictError, checkPlan, checkSetting, checkSettings, featureAvailable, normalizePlan,
    planFeatureFlags, planGuard, workspacePlanFacts, type RequiredFieldFacts,
} from "../index.js";
import { PLAN_FEATURE_FLAGS, PLAN_REQUIREMENTS, PLAN_SETTINGS } from "../internal/capability-data.js";
import { runWrite } from "../write-outcome.js";

import { officialDocument } from "./official-document.js";

const json = (file: string) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));
const official = officialDocument() as { components: { schemas: unknown } };
const observed = json("spec/evidence/plan-workspace-20261220.json") as { featureSubscriptionType: string; features: string[] };
const recorded = json("spec/evidence/plan-free-20261222.json") as { features: string[]; rows: { case: string; when?: Record<string, unknown>;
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

    it("gives the recorded flags of a plan, and the documented ones of a plan without a recording", () => {
        expect(planFeatureFlags("FREE")).toEqual(recorded.features);
        // No page names a plan for eleven of these, such as TOIL. The workspace has no ONE_YEAR_RANGE_REPORTS: it has UNLIMITED_REPORTS.
        expect(planFeatureFlags("ENTERPRISE")).toEqual(observed.features);
        expect(planFeatureFlags("STANDARD")).toEqual(expect.arrayContaining(["APPROVAL", "INVOICING"]));
        expect(planFeatureFlags("STANDARD")).not.toEqual(expect.arrayContaining(["SCHEDULING"]));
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

    const answer = (action: Parameters<typeof checkPlan>[0], plan: string, body?: Record<string, unknown>) =>
        (caught(() => checkPlan(action, facts(plan), { body })) as PlanUnavailableError).answer;
    const refusal = (action: string, field?: string) => {
        const row = recorded.rows.find((candidate) => candidate.case === action && (field ? candidate.when?.[field] : !candidate.when))!;
        return { status: row.status, body: row.response, source: "spec/evidence/plan-free-20261222.json#/rows/" + String(recorded.rows.indexOf(row)) };
    };

    it("carries the recorded answer of the FREE plan, and infers it for another plan and for a feature that always answers alike", () => {
        expect(answer("projects.create", "FREE", { name: "p", billable: true })).toEqual({ ...refusal("projects.create", "billable"), label: "recorded" });
        expect(answer("invoices.create", "BASIC")).toEqual({ ...refusal("invoices.create"), label: "inferred" });
        // The four recorded refusals of the invoicing feature are the same.
        expect(answer("invoices.list", "FREE")).toEqual({ ...refusal("invoices.create"), label: "inferred" });
        expect(answer("reports.summary", "FREE", { exportType: "XLSX" })).toMatchObject({ status: 400, label: "inferred",
            body: { code: 501, message: "Export type: XLSX is not supported on current plan. Please upgrade your subscription plan." } });
    });

    it("has no answer for a request whose feature gave a different refusal to each recorded request", () => {
        const billing = [refusal("projects.create", "billable"), refusal("projects.update", "changesBillable"),
            refusal("timeEntries.update", "changesBillable"), refusal("projects.updateUserHourlyRate")];
        expect(new Set(billing.map(({ status, body }) => JSON.stringify([status, body?.code]))).size).toBe(4);
        for (const [action, body] of [
            ["projects.create", { name: "p", hourlyRate: { amount: 100 } }],
            ["timeEntries.create", { billable: true }],
            ["workspaces.updateUserHourlyRate", { amount: 100 }],
        ] as const) expect(answer(action, "FREE", body), action).toBeUndefined();
    });

    it("labels the answer inferred when the request meets two gates, because each recording holds one", () => {
        expect(answer("projects.create", "FREE", { billable: true })).toMatchObject({ status: 400, label: "recorded" });
        expect(answer("projects.create", "FREE", { billable: true, isPublic: false })).toMatchObject({ status: 400, label: "inferred" });
        expect(answer("projects.create", "FREE", { billable: true, costRate: { amount: 1 } })).toMatchObject({ status: 400, label: "inferred" });
        // isPublic false is one gate, whichever rule names it.
        expect(answer("projects.update", "FREE", { isPublic: false })).toMatchObject({ status: 403, label: "recorded" });
        expect(answer("projects.update", "FREE", {})).toMatchObject({ status: 403, label: "recorded" });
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

    it("compares a rate, an entry type and custom field values of an update with the stored record", () => {
        const refused = (action: Parameters<typeof checkPlan>[0], body: Record<string, unknown>, current?: Record<string, unknown>) =>
            (caught(() => checkPlan(action, facts("FREE"), { body }, undefined, current)) as PlanUnavailableError | undefined)?.features;
        const project = { name: "p", isPublic: true };
        // A stored rate has a currency, and a request rate has none.
        const stored = { hourlyRate: { amount: 5000, currency: "USD" }, costRate: null };
        expect(refused("projects.update", { ...project, hourlyRate: { amount: 5000 } }, stored)).toBeUndefined();
        expect(refused("projects.update", { ...project, hourlyRate: { amount: 5001 } }, stored)).toEqual(["billable-rates"]);
        expect(refused("projects.update", { ...project, hourlyRate: { amount: 5000, since: "2026-01-01T00:00:00Z" } }, stored)).toEqual(["billable-rates"]);
        expect(refused("projects.update", { ...project, costRate: { amount: 1 } }, stored)).toEqual(["labor-cost"]);
        expect(refused("projects.create", { ...project, hourlyRate: null, costRate: null })).toBeUndefined();
        expect(refused("timeEntries.update", { type: "BREAK" }, { type: "BREAK" })).toBeUndefined();
        expect(refused("timeEntries.update", { type: "BREAK" }, { type: "REGULAR" })).toEqual(["breaks"]);
        const values = { customFieldValues: [{ customFieldId: "1", timeEntryId: "e", value: "v" }] };
        expect(refused("timeEntries.update", { customFields: [{ customFieldId: "1", value: "v" }] }, values)).toBeUndefined();
        for (const field of [{ customFieldId: "1", value: "w" }, { customFieldId: "2", value: "v" }]) {
            expect(refused("timeEntries.update", { customFields: [field] }, values)).toEqual(["custom-fields"]);
        }
        // Without the stored record the guard cannot tell, so the value counts as a change.
        expect(refused("timeEntries.update", { type: "BREAK" })).toEqual(["breaks"]);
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

describe("each condition of the plan table", () => {
    type Input = NonNullable<Parameters<typeof checkPlan>[2]>;
    interface Case { readonly sends: Input; readonly without: Input; readonly current?: Record<string, unknown> }
    const body = (sends: Record<string, unknown>, without: Record<string, unknown> = {}, current?: Record<string, unknown>): Case =>
        ({ sends: { body: sends }, without: { body: without }, ...(current && { current }) });
    const range = (dateRangeStart: string, dateRangeEnd: string) => ({ dateRangeStart, dateRangeEnd });
    const project = { name: "p", isPublic: true };
    // One request that meets the condition and one that does not, by field, or by action and field where the request differs.
    const cases: Record<string, (value: unknown) => Case> = {
        approvalType: (value) => ({ sends: { body: { approvalType: value } }, without: { body: { approvalType: "TIMESHEET" } } }),
        clientCurrency: () => body({ name: "c", currencyId: "2" }, { name: "c", currencyId: "1" }, { currencyId: "1" }),
        importExpenses: () => body({ importExpenses: true }, { importExpenses: false }),
        visibility: () => body({ name: "p", isPublic: false }, project),
        requestedVisibility: () => body({ name: "p", isPublic: false }, project),
        hourlyRate: () => body({ ...project, hourlyRate: { amount: 2 } }, project, { hourlyRate: { amount: 1, currency: "USD" } }),
        costRate: () => body({ ...project, costRate: { amount: 2 } }, project, { costRate: { amount: 1, currency: "USD" } }),
        "projects.updateMemberships costRate": () => body({ memberships: [{ userId: "u", costRate: { amount: 1 } }] }, { memberships: [{ userId: "u" }] }),
        "workspaces.addLimitedUsersWithInfo costRate": () => body({ users: [{ name: "u", costRate: 1 }] }, { users: [{ name: "u" }] }),
        billable: () => body({ billable: true }, { billable: false }),
        changesBillable: () => body({ ...project, billable: true }, { ...project, billable: false }, { billable: false }),
        taskRate: () => body({ ...project, tasks: [{ name: "t", hourlyRate: { amount: 1 } }] }, { ...project, tasks: [{ name: "t" }] }),
        timeEstimate: () => body({ ...project, estimate: { estimate: "PT1H", type: "MANUAL" } }, project),
        "projects.create budget": () => body({ ...project, tasks: [{ name: "t", budgetEstimate: 1 }] }, { ...project, tasks: [{ name: "t" }] }),
        "projects.updateEstimate budget": () => body({ budgetEstimate: { active: true } }, { budgetEstimate: { active: false } }),
        "tasks.create budget": () => body({ name: "t", budgetEstimate: 1 }, { name: "t" }),
        budget: () => body({ name: "t", budgetEstimate: 2 }, { name: "t", budgetEstimate: 1 }, { budgetEstimate: 1 }),
        "projects.list userGroups": () => ({ sends: { query: { userGroups: ["g"] } }, without: { query: { userGroups: [] } } }),
        "projects.create userGroups": () => body({ ...project, tasks: [{ name: "t", userGroupIds: ["g"] }] }, { ...project, tasks: [{ name: "t", userGroupIds: [] }] }),
        "tasks.create userGroups": () => body({ name: "t", userGroupIds: ["g"] }, { name: "t", userGroupIds: [] }),
        "tasks.update userGroups": () => body({ name: "t", userGroupIds: ["g", "h"] }, { name: "t", userGroupIds: ["g"] }, { userGroupIds: ["g"] }),
        "users.filterWorkspaceUsers userGroups": () => body({ userGroups: ["g"] }, { userGroups: [] }),
        userGroups: () => body({ userGroups: { ids: ["g"] } }, { userGroups: { ids: [] } }),
        filterByApproval: () => body({ approvalState: "APPROVED" }, { approvalState: "ALL" }),
        filterByInvoice: () => body({ invoicingState: "UNINVOICED" }, { invoicingState: "ALL" }),
        measure: (value) => body({ amountShown: value }, { amountShown: "EARNED" }),
        exportType: (value) => body({ exportType: value }, { exportType: "JSON" }),
        over31Days: () => body(range("2026-10-01T00:00:00Z", "2026-11-01T00:00:01Z"), range("2026-10-01T00:00:00Z", "2026-10-31T23:59:59.999Z")),
        timeAudit: () => body({ detailedFilter: { auditFilter: { withoutProject: true } } }, { detailedFilter: { page: 1 } }),
        rounding: () => body({ rounding: true }, { rounding: false }),
        "memberProfiles.update fieldTarget": () => body({ userCustomFields: [{ customFieldId: "f", value: 1 }] }, { userCustomFields: [] }),
        "workspaces.addLimitedUsersWithInfo fieldTarget": () => body({ users: [{ name: "u", userCustomFields: [{ customFieldId: "f" }] }] }, { users: [{ name: "u" }] }),
        fieldTarget: (value) => body({ [value === "USER" ? "userCustomFields" : "customFields"]: [{ id: "f" }] }, { customFields: [], userCustomFields: [] }),
        reportType: (value) => body({ type: value }, { type: "SUMMARY" }),
        entryType: () => body({ type: "BREAK" }, { type: "REGULAR" }, { type: "REGULAR" }),
        customFieldSupplied: () => body({ customFields: [{ customFieldId: "f", value: 1 }] }, { customFields: [] }),
        assignedRole: (value) => body({ role: value }, { role: "WORKSPACE_ADMIN" }),
    };
    // The request does not show these: who the caller is, and the stored entries that a bulk update replaces.
    const unread = (action: string, field: string) => field === "subject" || (action === "timeEntries.startTimer" && field === "changesBillable");

    for (const [action, rule] of Object.entries(PLAN_REQUIREMENTS)) {
        for (const { field, value, plan, features } of rule.when ?? []) {
            if (unread(action, field)) continue;
            it(`${action}: ${field} = ${String(value)} needs ${plan}`, () => {
                const { sends, without, current } = (cases[`${action} ${field}`] ?? cases[field]!)(value);
                const lower = facts(plans[plans.indexOf(plan) - 1]!);
                const check = (input: Input, on = lower) =>
                    (caught(() => checkPlan(action as Parameters<typeof checkPlan>[0], on, input, undefined, current)) as PlanUnavailableError | undefined)?.features;
                expect(check(sends)).toEqual(expect.arrayContaining([...features]));
                expect(check(sends, facts("ENTERPRISE"))).toBeUndefined();
                expect(check(without) ?? []).not.toEqual(expect.arrayContaining([...features]));
            });
        }
    }

    it("reads the days of a report as the digits of its two bounds, and only for a range that the bounds give", () => {
        const refused = (request: Record<string, unknown>) =>
            (caught(() => checkPlan("reports.detailed", facts("FREE"), { body: request })) as PlanUnavailableError | undefined)?.features;
        expect(refused(range("2026-10-01T00:00:00Z", "2026-12-02T00:00:00Z"))).toEqual(["extended-report-range"]);
        expect(refused(range("2026-10-01T00:00:00Z", "2026-11-01T00:00:00Z"))).toBeUndefined();
        expect(refused({ ...range("2026-10-01T00:00:00Z", "2026-12-02T00:00:00Z"), dateRangeType: "TODAY" })).toBeUndefined();
        expect(refused({ amounts: ["COST"] })).toEqual(["labor-cost"]);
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

    it("warns about a timer that starts without its required fields, and refuses a finished entry without them", () => {
        const settings = { forceTags: true, forceTasks: true, forceDescription: false };
        const start = { start: "2026-12-20T10:00:00Z", projectId: "p" }, end = "2026-12-20T11:00:00Z";
        const check = (body: Record<string, unknown>) => checkSettings("timeEntries.create", settings, { body });
        expect(check(start)).toEqual({ reason: "required-fields", missing: ["task", "tag"], text: "This workspace requires taskId (forceTasks) and tagIds (forceTags), and this timer starts without them. " +
            "Clockify accepts the start and then refuses to stop the timer (400 code 501) until timeEntries.update sets them." });
        expect(check({ ...start, taskId: "t" })?.text).toMatch(/requires tagIds \(forceTags\), and this timer starts without it\./);
        expect(check({ ...start, taskId: "t", tagIds: ["x"] })).toBeUndefined();
        expect(caught(() => check({ ...start, end, taskId: "t" }))).toMatchObject({ reason: "required-tags", setting: "forceTags", recovery: "Supply tagIds." });
    });

    it("treats a required custom field in the same way", () => {
        // m-settings: with "QA required field" required, the timer start answered 201 and its stop 400 code 501.
        const field = { id: "cf1", name: "QA required field", required: true, status: "VISIBLE", entityType: "TIMEENTRY" };
        const start = { start: "2026-12-20T10:00:00Z", projectId: "p", description: "d" };
        const check = (body: Record<string, unknown>, facts: RequiredFieldFacts = field) => checkSettings("timeEntries.create", {}, { body }, [facts]);
        expect(check(start)).toMatchObject({ reason: "required-fields", missing: ["cf1"], text: expect.stringContaining('a value for custom field "QA required field" (customFieldId cf1)') as unknown });
        const error = caught(() => check({ ...start, end: "2026-12-20T11:00:00Z" })) as SettingsConflictError;
        expect(error).toBeInstanceOf(SettingsConflictError);
        expect([error.reason, error.setting]).toEqual(["required-custom-field", "customFields.cf1.required"]);
        expect(error.recovery).toBe('Supply a value for custom field "QA required field" (customFieldId cf1) in customFields.');
        expect(check({ ...start, customFields: [{ customFieldId: "cf1", value: "x" }] })).toBeUndefined();
        expect(check({ ...start, customFields: [{ customFieldId: "cf1", value: "" }] })).toBeDefined();
        expect(check(start, { ...field, required: false })).toBeUndefined();
        expect(check(start, { ...field, status: "INACTIVE" })).toBeUndefined();
        expect(check(start, { ...field, entityType: "USER" })).toBeUndefined();
        expect(check(start, { ...field, projectDefaultValues: [{ projectId: "p", status: "INACTIVE", value: null }] })).toBeUndefined();
        expect(check(start, { ...field, projectDefaultValues: [{ projectId: "other", status: "INACTIVE", value: null }] })).toBeDefined();
        expect(checkSettings("timeEntries.update", {}, { body: start }, [field])).toBeUndefined();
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

    it("sends an entry that keeps a custom field value or a break on a plan without them, because no recording shows a refusal", async () => {
        const fetch = async (url: string | URL | Request) => new URL(String(url instanceof Request ? url.url : url)).pathname.endsWith("/workspaces/aaaaaaaaaaaaaaaaaaaaaaaa")
            ? Response.json({ id: "aaaaaaaaaaaaaaaaaaaaaaaa", featureSubscriptionType: "FREE", workspaceSettings: {} }) : Response.json({ id: "e1" });
        const guard = planGuard(createClockifyClient({ apiKey: "offline", fetch: fetch as typeof globalThis.fetch }), "aaaaaaaaaaaaaaaaaaaaaaaa");
        const kept = { start: "2026-12-20T10:00:00Z", end: "2026-12-20T11:00:00Z", customFields: [{ customFieldId: "cf1", value: "kept" }], type: "BREAK" };
        const change = (body: Record<string, unknown>) => ({ path: { timeEntryId: "e1" }, body });
        await expect(guard.check("timeEntries.update", change(kept))).resolves.toBeUndefined();
        await expect(guard.check("timeEntries.create", { body: kept })).resolves.toBeUndefined();
        expect(() => checkPlan("timeEntries.update", facts("FREE"), change(kept))).toThrow(PlanUnavailableError);
    });

    it("reads the workspace custom fields once and warns about a timer without a required one, which is sent", async () => {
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
        await expect(guard.check("timeEntries.create", start)).resolves.toMatchObject({ reason: "required-fields" });
        await expect(guard.check("timeEntries.create", { body: { ...start.body, customFields: [{ customFieldId: "cf1", value: "x" }] } })).resolves.toBeUndefined();
        const finished = { body: { ...start.body, end: "2026-12-20T11:00:00Z" } };
        await expect(guard.call("timeEntries.create", finished)).rejects.toMatchObject({ reason: "required-custom-field" });
        await guard.check("projects.list");
        expect(sent).toBe(0);
        await guard.call("timeEntries.create", start);
        expect(fieldReads).toBe(1);
        expect(sent).toBe(1);
    });

    it.each([
        ["the plan does not include it", () => Response.json({ id: "aaaaaaaaaaaaaaaaaaaaaaaa", featureSubscriptionType: "BASIC_2021", features: [], workspaceSettings: {} })],
        ["the workspace cannot be read", () => Response.json({ message: "Service unavailable." }, { status: 503 })],
    ])("calls a write refused, because it sends nothing when %s", async (_why, workspace) => {
        const fetch = vi.fn<typeof globalThis.fetch>(async () => workspace());
        const client = createClockifyClient({ apiKey: "offline", fetch, maxRetries: 0 });
        const guard = planGuard(client, "aaaaaaaaaaaaaaaaaaaaaaaa");
        const outcome = await runWrite(() => guard.call("approvals.submit", { body: { period: "WEEKLY", periodStart: "2026-12-14T00:00:00Z" } }), { extractId: false });
        expect(outcome).toMatchObject({ status: "refused", reason: { kind: "not-sent" }, statusCode: 0 });
        expect(fetch).toHaveBeenCalledOnce();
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
                .resolves.toMatchObject({ reason: "required-fields", text: expect.stringContaining("tagIds") as unknown });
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
