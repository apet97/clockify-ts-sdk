import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createMockClockifyServer } from "../../testkit/index.mjs";
import { capabilityActions, canPerform, type CapabilityContext, type WorkspaceRole } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";
import { findOperation, operations } from "../operations.js";

const root = path.resolve(import.meta.dirname, "../..");
const matrix = path.join(root, "spec/evidence/role-access-matrix.json");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json")) as {
    elevation: { runs: { cassette: string }[] };
};
function capture(label: string) {
    const run = ledger.elevation.runs.find((r) => r.cassette.includes("capabilities-" + label + "-"))!;
    return JSON.parse(read(run.cassette)) as {
        settings: Record<string, Record<string, unknown>>;
        rows: {
            role: WorkspaceRole; plan: string; entity: NonNullable<CapabilityContext["entity"]>;
            settings: string; operationId: string; status: number; case: string;
            request: { path: string }; response?: { id?: string; projectId?: string; status?: string };
        }[];
    };
}
const baseline = Object.values(capture("baseline").settings)[0]!;
const context = { role: "member", region: "global", tokenType: "apiKey", plan: "TRIAL", settings: baseline } as const;
const client = createClockifyClient({ apiKey: "mock" });
const ws = client.workspace("mock").withContext(context);

describe("evidence-backed predictions", () => {
    it("predicts four-role outcomes against the second, independently executed run", () => {
        const run = capture("validation-holdout");
        const task = run.rows.find((r) => r.case === "setup" && r.operationId === "addTaskOnProject")?.response;
        expect(task).toMatchObject({ status: "ACTIVE" });
        const observed = new Map<string, Set<string>>();
        for (const row of run.rows.filter((item) => item.case === "probe")) {
            const op = findOperation(row.operationId)!;
            const params = { role: row.role, settings: run.settings[row.settings]!, entity: row.entity };
            if (["tasks.update", "tasks.updateCostRate", "tasks.updateBillableRate"].includes(op.name)) {
                expect(row.request.path).toContain(`/projects/${task!.projectId}/tasks/${task!.id}`);
                expect(ws.can(op.name, params).status).toBe("unknown");
                params.entity = { ...params.entity, taskStatus: "ACTIVE" };
            }
            const prediction = ws.can(op.name, params);
            expect(prediction.status).toBe(row.status === 403 ? "restricted" : row.status >= 200 && row.status < 300 ? "supported" : "unknown");
            expect(prediction.evidence).toBe("observed");
            expect(prediction.source).toMatch(/capabilities-(measure|verify)-/);
            if (op.effect === "privileged") {
                const previous = observed.get(op.name) ?? new Set<string>();
                previous.add(row.role);
                observed.set(op.name, previous);
            }
        }
        expect([...observed.values()].filter((roles) => roles.size === 4).length).toBeGreaterThanOrEqual(10);
    });

    it("reads scoped settings once and returns all catalog names without testing permissions on the wire", async () => {
        const mock = createMockClockifyServer({ roleProfile: { matrix, role: "member" } });
        try {
            Object.assign(mock.workspace!, { featureSubscriptionType: "TRIAL", workspaceSettings: baseline });
            const local = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
            const bound = await local.workspace(mock.workspaceId).withContext({ region: "global" }).withSettings("member");
            const snapshot = bound.capabilities();
            expect(Object.keys(snapshot).sort()).toEqual([...operations().keys()].sort());
            expect(capabilityActions).toHaveLength(175);
            expect(snapshot["invoices.list"]).toMatchObject({ status: "restricted", evidence: "observed" });
            expect(snapshot["projects.create"].status).toBe("supported");
            expect(snapshot["tasks.update"].status).toBe("unknown");
            expect(snapshot["files.uploadImage"].status).toBe("unknown");
            const entity = { archived: false, visibility: "public", managed: false } as const;
            expect(bound.can("tasks.update", { entity }).status).toBe("unknown");
            expect(bound.can("tasks.update", { entity: { ...entity, taskStatus: "ACTIVE" } }).status).toBe("supported");
            expect(mock.requests).toHaveLength(1);
        } finally {
            await mock.close();
        }
    });

    it("distinguishes a lock, a missing project and an archived project", () => {
        const own = { mode: "manual", subject: "self", approved: false, locked: false, project: false } as const;
        const required = Object.values(capture("required").settings)[0]!;
        const locked = Object.values(capture("locked").settings)[0]!;
        expect(ws.can("timeEntries.create", { entity: own }).status).toBe("supported");
        expect(ws.can("timeEntries.create", { entity: { ...own, mode: "timer" } }).status).toBe("unknown");
        expect(ws.can("timeEntries.create", { settings: required, entity: own }).recovery).toMatch(/project/i);
        const past = { settings: locked, entity: { ...own, locked: true } };
        expect(ws.can("timeEntries.create", past).reason).toMatch(/locked/);
        expect(ws.can("timeEntries.create", { ...past, role: "owner" }).status).toBe("supported");
        const archived = { ...own, project: true, visibility: "public", archived: true } as const;
        // The early baseline's archive PUT made the project private. Only the
        // later four-role comparison kept the archived project public.
        const settings = Object.values(capture("entities-public-entries").settings)[0]!;
        expect(ws.can("timeEntries.create", { settings, entity: archived }).reason).toMatch(/archived/);
        expect(ws.can("timeEntries.create", { settings, role: "owner", entity: archived }).status).toBe("supported");
        for (const role of ["owner", "member"] as const) {
            expect(ws.can("timeEntries.create", { role, entity: archived }).status).toBe("unknown");
            expect(ws.can("timeEntries.create", { role, entity: { ...archived, visibility: "private" } }).status).toBe("unknown");
        }
        expect(ws.can("timeEntries.create", { entity: { ...own, approved: true } }).status).toBe("unknown");
    });

    it("leaves unmeasured combinations unknown, including a missing false switch", () => {
        const { forceTasks: _absent, ...partial } = baseline;
        for (const change of [
            { settings: partial }, { settings: { ...baseline, canManagerEditUsersTime: true } },
            { settings: { ...baseline, adminOnlyPages: ["PROJECT"] } }, { entity: { archived: false } },
            { plan: "BASIC" }, { region: "eu" }, { tokenType: "addonToken" }, { settings: {} },
        ] satisfies CapabilityContext[]) {
            expect(ws.can("projects.create", change)).toMatchObject({ status: "unknown", evidence: "none" });
        }
        expect(client.workspace("mock").can("projects.create").status).toBe("unknown");
        const keyless = createClockifyClient({ addonToken: "mock" }).workspace("mock");
        expect(keyless.can("projects.create", { settings: baseline, role: "owner", plan: "TRIAL" }).status).toBe("unknown");
        expect(keyless.withContext(context).can("projects.create").status).toBe("unknown");
        const regional = createClockifyClient({ apiKey: "mock", routing: { profile: "eu", acknowledgeUnconfirmedRegion: true } });
        expect(regional.workspace("mock").capabilities(context)["projects.create"].status).toBe("unknown");
        expect(canPerform("projects.create", { ...context, settings: { ...baseline,
            approvalSettings: { approvalRoles: ["TEAM_MANAGER", "ADMIN"], approvalPeriod: "WEEKLY", approvalEnabled: true },
        } }).status).toBe("supported");
    });

    it("keeps historical observations bound to their named profile and exact case", () => {
        const previous = { role: "member", plan: "TRIAL", historical: { profile: "a", case: "entry.update_in_approved_week" } } as const;
        const local = client.workspace("mock");
        expect(local.can("timeEntries.update", previous)).toMatchObject({ status: "restricted", reason: expect.stringMatching(/approved/) });
        expect(local.can("timeEntries.update", { ...previous, role: "team_manager" }).status).toBe("unknown");
        expect(local.can("timeEntries.create", previous).status).toBe("unknown");
        expect(ws.can("timeEntries.update", previous).status).toBe("unknown");
        expect(local.can("timeEntries.create", { ...previous, historical: { profile: "a", case: "entry.create_in_approved_week" } }).status).toBe("supported");
    });

    it("refuses an incomplete or mismatched workspace when loading settings", async () => {
        const bad = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json({ id: "different" }) });
        await expect(bad.workspace("mock").withSettings("member")).rejects.toThrow(/confirmed/);
    });
});
