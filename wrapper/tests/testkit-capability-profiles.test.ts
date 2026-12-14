import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { type CassetteRow, createReplay } from "../../testkit/cassettes.mjs";
import type { CapabilityEntity, WorkspaceRole } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";

type Observation = CassetteRow & {
    case: string; operationId: string; entity?: CapabilityEntity; observed?: string; code?: number;
};
const roles = ["owner", "team_manager", "project_manager", "member"] as const;
const unknown = { status: "unknown", evidence: "none" };

function capture(name: string) {
    const url = new URL("../../spec/evidence/cassettes/elevation/capabilities-" + name + ".json", import.meta.url);
    const { rows } = JSON.parse(readFileSync(url, "utf8")) as { rows: Observation[] };
    return { workspace: rows.find((row) => row.case === "workspace")!, rows };
}

// The one GET is the recorded workspace response. The SDK must determine
// permissions locally without consulting any of the captured write responses.
async function bind(workspace: Observation, role: WorkspaceRole) {
    const replay = createReplay({ schemaVersion: 1, rows: [workspace] });
    const sdk = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: replay.fetch });
    const ws = (await sdk.workspace(workspace.request.path.split("/").at(-1)!).withSettings(role)).withContext({ recordedSettings: "0.11" });
    replay.assertDone();
    return ws;
}

const actions = {
    createProject: "projects.create", addTaskOnProject: "tasks.create",
    postWorkspacesWorkspaceIdClients: "clients.create", postWorkspacesWorkspaceIdTags: "tags.create",
} as const;
const managers = "ADMINS_AND_PROJECT_MANAGERS";
const creation = [
    ["creation-20261213062936918", managers, true, [4, 4, 3, 0]],
    ["creation-20261213063057786", managers, false, [4, 0, 3, 0]],
    ["creation-20261213063218389", "ADMINS", false, [4, 0, 0, 0]],
    ["creation-20261213063328538", "ADMINS", true, [4, 4, 0, 0]],
] as const;

describe("creation settings from the workspace and the separate Team manager switch", () => {
    it.each(creation)("%s uses %s with team manager creation %s", async (name, level, enabled, supported) => {
        const { workspace, rows } = capture(name);
        expect(workspace.response).toMatchObject({ workspaceSettings: { entityCreationPermissions: {
            whoCanCreateProjectsAndClients: level, whoCanCreateTags: level, whoCanCreateTasks: level,
        } } });
        const counts: number[] = [];
        for (const role of roles) {
            const ws = await bind(workspace, role);
            const probes = rows.filter((row) => row.case === "probe" && row.role === role);
            expect(probes).toHaveLength(4);
            let accepted = 0;
            for (const [operationId, action] of Object.entries(actions)) {
                const row = probes.find((probe) => probe.operationId === operationId)!;
                expect([201, 403]).toContain(row.status);
                const target: CapabilityEntity = action === "tasks.create"
                    ? { archived: false, visibility: "public", managed: role === "owner" } : {};
                const entity = { ...target, teamManagerCreation: enabled };
                expect(row.entity).toEqual(entity);
                const withoutManagerChoice = ws.can(action, { entity: target });
                if (role === "team_manager") expect(withoutManagerChoice).toMatchObject(unknown);
                else {
                    expect(withoutManagerChoice).toMatchObject({
                        evidence: "inferred", status: row.status === 201 ? "supported" : "restricted",
                    });
                    const pair = withoutManagerChoice.match.creationControls!;
                    expect(pair.enabled).toContain("/capabilities-creation-");
                    expect(pair.disabled).toContain("/capabilities-creation-");
                    expect(pair.enabled).not.toBe(pair.disabled);
                }
                const actual = ws.can(action, { entity });
                expect(actual).toMatchObject({ status: row.status === 201 ? "supported" : "restricted", evidence: "observed" });
                if (actual.status === "supported") accepted++;
            }
            counts.push(accepted);
        }
        expect(counts).toEqual(supported);
    });

    it.each(roles)("predicts all four held-out EVERYONE results for %s", async (role) => {
        const { workspace, rows } = capture("validation-creation-20261213064720231");
        const probes = rows.filter((row) => row.case === "probe" && row.role === role);
        expect(probes).toHaveLength(4);
        expect(workspace.response).toMatchObject({ workspaceSettings: { entityCreationPermissions: {
            whoCanCreateProjectsAndClients: "EVERYONE", whoCanCreateTags: "EVERYONE", whoCanCreateTasks: "EVERYONE",
        } } });
        const ws = await bind(workspace, role);
        for (const [operationId, action] of Object.entries(actions)) {
            const row = probes.find((r) => r.operationId === operationId)!;
            expect(row.status).toBe(201);
            const result = ws.can(action, { entity: row.entity! });
            expect(result).toMatchObject({ status: "supported", evidence: "observed" });
            expect(result.source).toMatch(/capabilities-(?!validation-)/);
        }
    });
});

const fieldProfiles = [
    "baseline-20261213060435134", "project-20261213061443609", "tag-20261213061745958",
    "description-20261213062321408", "project-task-20261213061330936", "project-tag-20261213061853815",
    "project-description-20261213062411374", "tag-description-20261213062222030",
    "project-task-tag-20261213061952686", "project-task-description-20261213062516434",
    "project-tag-description-20261213062126809", "all-20261213062036783",
].map((name) => capture("fields-" + name));

describe("recorded required-field combinations", () => {
    it.each(roles)("matches all 61 attempts by %s, including four controlled task-only refusals", async (role) => {
        const counts = { supported: 0, restricted: 0, unknown: 0 };
        const settingsSeen = new Set<string>();
        for (const { workspace, rows } of fieldProfiles) {
            const ws = await bind(workspace, role);
            const { workspaceSettings } = workspace.response as { workspaceSettings: Record<string, unknown> };
            const switches = ["forceProjects", "forceTasks", "forceTags", "forceDescription"];
            settingsSeen.add(switches.filter((key) => workspaceSettings[key] === true).join(","));
            const kioskOff = workspaceSettings.forceTags === true || workspaceSettings.forceDescription === true;
            if (kioskOff) expect(workspace.observed).toBe("ui-kiosk-off");
            const probes = rows.filter((row) => row.case === "settings-probe" && row.role === role);
            expect(probes.length).toBeGreaterThan(0);
            const project = rows.find((row) => row.case === "setup" && row.operationId === "createProject")!;
            expect(project.response).toMatchObject({ public: true, archived: false });
            for (const row of probes) {
                const body = row.request.body as { projectId?: string; taskId?: string };
                expect(row).toMatchObject({ method: "POST", operationId: "postWorkspacesWorkspaceIdTimeEntries" });
                expect(row.entity?.project).toBe(Boolean(body.projectId));
                if (body.taskId) expect(row.entity).toMatchObject({ task: true, taskStatus: "ACTIVE" });
                const action = "timeEntries.create";
                const entity: CapabilityEntity = {
                    ...row.entity, mode: "manual", ...(body.projectId && { visibility: "public" }),
                };
                const prediction = ws.can(action, { entity });
                if (kioskOff) {
                    const { kiosk, ...unspecified } = entity;
                    expect(kiosk).toBe(false);
                    expect(ws.can(action, { entity: unspecified })).toMatchObject(unknown);
                    expect(ws.can(action, { entity: { ...entity, kiosk: true } })).toMatchObject(unknown);
                }
                if (row.status === 201) {
                    expect(prediction).toMatchObject({ status: "supported", evidence: "observed" });
                } else if (row.observed) {
                    expect(row).toMatchObject({ status: 400, code: 501 });
                    const missing = row.observed === "required-field" ? "project" : row.observed.replace("required-", "");
                    expect(prediction).toMatchObject({
                        status: "restricted", evidence: "observed", reason: expect.stringContaining(missing),
                    });
                } else {
                    expect(row).toMatchObject({ status: 400, code: 501 });
                    expect(body.projectId).toBeUndefined();
                    expect(body.taskId).toBeTruthy();
                    expect(prediction).toMatchObject({
                        status: "restricted", evidence: "observed", reason: expect.stringContaining("task without its project"),
                        source: expect.stringMatching(/capabilities-fields-/),
                    });
                    expect(ws.can(action, { entity: { ...entity, taskStatus: "DONE" } })).toMatchObject(unknown);
                }
                counts[prediction.status]++;
            }
        }
        expect(settingsSeen.size).toBe(12);
        expect(counts).toEqual({ supported: 29, restricted: 32, unknown: 0 });
    });
});
