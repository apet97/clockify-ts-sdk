import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

import { describe, expect, it } from "vitest";

import { type CassetteRow, createReplay } from "../../testkit/cassettes.mjs";
import type { Action, CapabilityEntity, WorkspaceRole } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";
import type { Workspace } from "../scoped-client.js";

type Row = CassetteRow & { case: string; operationId: string; entity?: CapabilityEntity };
type Entry = { id: string; userId: string; description: string; projectId: string | null };
type Visibility = NonNullable<CapabilityEntity["managerEntryVisibility"]>;
type Profile = {
    capture: string; members: Visibility; managers: Visibility;
    counts: { supported: number; restricted: number; unknown: number };
};
const profiles: Profile[] = [
    { capture: "20261213065314687", members: "all", managers: "all", counts: { supported: 33, restricted: 7, unknown: 0 } },
    { capture: "20261213082625980", members: "public", managers: "all", counts: { supported: 27, restricted: 10, unknown: 3 } },
    { capture: "20261213082800631", members: "public", managers: "public", counts: { supported: 19, restricted: 15, unknown: 6 } },
    { capture: "public-entry-20261213083236370", members: "public", managers: "public", counts: { supported: 22, restricted: 2, unknown: 0 } },
    { capture: "20261213083415607", members: "own", managers: "public", counts: { supported: 19, restricted: 15, unknown: 6 } },
    { capture: "public-entry-20261213083515960", members: "own", managers: "public", counts: { supported: 17, restricted: 4, unknown: 3 } },
    { capture: "20261213083641849", members: "own", managers: "own", counts: { supported: 19, restricted: 15, unknown: 6 } },
    { capture: "public-entry-20261213083742170", members: "own", managers: "own", counts: { supported: 10, restricted: 8, unknown: 6 } },
    { capture: "20261213084110622", members: "own", managers: "all", counts: { supported: 27, restricted: 10, unknown: 3 } },
    { capture: "public-entry-20261213084210917", members: "own", managers: "all", counts: { supported: 18, restricted: 3, unknown: 3 } },
    { capture: "public-entry-20261213084324997", members: "public", managers: "all", counts: { supported: 23, restricted: 1, unknown: 0 } },
    { capture: "public-entry-20261213085512784", members: "all", managers: "all", counts: { supported: 24, restricted: 0, unknown: 0 } },
];
const roles = ["owner", "team_manager", "project_manager", "member"] as const;
const unknown = { status: "unknown", evidence: "none" } as const;

// These four runs cover the combinations missing from the original access study.
const managerControls = {
    all: "manager-all-20261213223418320",
    public: "manager-public-20261213223554033",
    own: "manager-own-20261213223638107",
    memberPublic: "manager-own-member-public-20261213223704042",
};
const recordings = new Map<string, Row[]>();
function recording(name: string) {
    if (!recordings.has(name)) {
        const path = "../../spec/evidence/cassettes/elevation/capabilities-" + name + ".json";
        const { rows } = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8")) as { rows: Row[] };
        recordings.set(name, rows);
    }
    return recordings.get(name)!;
}

// Build the calls from the seeded target, independently of cassette paths and probe annotations.
function reads(ws: Workspace, { id, userId, description, projectId }: Entry) {
    const start = "2026-11-08T00:00:00Z";
    const end = "2026-11-14T23:59:59.999Z";
    const report = {
        dateRangeStart: start, dateRangeEnd: end, description, exportType: "JSON" as const, amountShown: "HIDE_AMOUNT" as const,
        users: { ids: [userId], contains: "CONTAINS" as const, status: "ALL" as const },
        ...(projectId && { projects: { ids: [projectId], contains: "CONTAINS" as const } }),
    };
    const entry = { locked: false, approved: false, project: false };
    const hidden = { measure: report.amountShown };
    const calls = [
        ["memberProfiles.get", {}, () => ws.memberProfiles.get({ userId })],
        ["users.findUserTeamManagers", {}, () => ws.users.findUserTeamManagers({ userId })],
        ["timeEntries.listForUser", {}, () => ws.timeEntries.listForUser({
            userId, description, "page-size": 5, ...(projectId && { project: projectId }),
        })],
        ["timeEntries.get", entry, () => ws.timeEntries.get({ timeEntryId: id })],
        ["timeEntries.getMultipleTimeEntries", entry, () => ws.timeEntries.getMultipleTimeEntries({ timeEntryIds: [id] })],
        ["holidays.listInPeriod", {}, () => ws.holidays.listInPeriod({ start, end, "assigned-to": userId })],
        ["scheduling.getUserCapacity", {}, () => ws.scheduling.getUserCapacity({ userId, start, end })],
        ["reports.summary", hidden, () => ws.reports.summary({
            ...report, summaryFilter: { groups: ["PROJECT", projectId ? "USER" : "TASK"] },
        })],
        ["reports.detailed", hidden, () => ws.reports.detailed({ ...report, detailedFilter: { page: 1, pageSize: 5 } })],
        ["reports.weekly", hidden, () => ws.reports.weekly({ ...report, weeklyFilter: { group: "USER", subgroup: "TIME" } })],
    ] as const;
    return projectId ? calls.filter(([action]) => action.startsWith("timeEntries.") || action.startsWith("reports.")) : calls;
}

// A successful holiday or capacity lookup may be empty. An empty entry or report
// response cannot establish visibility of the other user's seeded minute.
function confirmed(action: Action, value: unknown, target: Entry) {
    const { id, userId, description, projectId } = target;
    if (action.startsWith("timeEntries.")) {
        const items = Array.isArray(value) ? value : [value];
        if (items.length === 0) return false;
        expect(items).toMatchObject([{ id, userId, description, projectId, isLocked: false }]);
    }
    if (action.startsWith("reports.")) {
        const report = value as { totals: unknown[]; timeentries: unknown[]; groupOne: unknown[] };
        const detailed = action === "reports.detailed";
        const items = detailed ? report.timeentries : report.groupOne;
        if (items.length === 0) {
            expect(report.totals.filter(Boolean)).toEqual([]);
            return false;
        }
        expect(report.totals).toMatchObject([{ entriesCount: 1, totalTime: 60 }]);
        const weekly = action === "reports.weekly";
        expect(items).toMatchObject([detailed ? { _id: id, userId, description, projectId } : {
            _id: weekly ? userId : projectId, duration: 60,
            ...(projectId && { children: [{ _id: weekly ? projectId : userId, duration: 60 }] }),
        }]);
    }
    return true;
}

describe("other-user visibility from the recorded workspace and manager controls", () => {
    it.each(profiles)("replays $capture with members $members and managers $managers", async (profile) => {
        const rows = recording("access-" + profile.capture);
        const workspace = rows.find((row) => row.case === "workspace")!;
        const publicEntry = profile.capture.startsWith("public-entry-");
        const project = rows.find((row) => row.case === "other-project-create")?.response as { id: string } | undefined;
        if (publicEntry) expect(project).toMatchObject({ public: true, archived: false });
        else expect(project).toBeUndefined();
        expect(workspace.response).toMatchObject({ workspaceSettings: {
            onlyAdminsSeeAllTimeEntries: profile.members !== "all", onlyAdminsSeePublicProjectsEntries: profile.members === "own",
        } });
        const identity = (role: WorkspaceRole) => rows.find((row) => row.case === "other-identity" && row.role === role)!.response as Entry;
        const counts = { supported: 0, restricted: 0, unknown: 0 };
        for (const role of roles) {
            const actor = identity(role);
            const target = identity(role === "owner" ? "member" : "owner");
            expect(target.userId).not.toBe(actor.userId);
            expect(target.projectId).toBe(project?.id ?? null);
            const probes = rows.filter((row) => row.role === role && row.entity?.subject === "other");
            expect(probes).toHaveLength(publicEntry ? 6 : 10);
            const replay = createReplay({ schemaVersion: 1, rows: [workspace, ...probes] });
            const sdk = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
            const ws = (await sdk.workspace(workspace.request.path.split("/").at(-1)!).withSettings(role))
                .withContext({ recordedSettings: "0.11", userId: actor.userId });
            const scoped = role.endsWith("_manager") && profile.members !== "all";
            for (const [i, [action, state, read]] of reads(ws, target).entries()) {
                const row = probes[i]!;
                const facts: CapabilityEntity = publicEntry ? { ...state, project: true, visibility: "public", archived: false } : state;
                const base = { ...facts, userId: target.userId };
                const scope = scoped ? { managerEntryVisibility: profile.managers } : {};
                expect(row.entity).toEqual({ ...facts, subject: "other", ...scope });
                const prediction = ws.can(action, { entity: { ...base, ...scope } });
                if (scoped) expect(ws.can(action, { entity: base })).toMatchObject(unknown);
                for (const level of ["all", "public", "own"] as const) {
                    const answer = ws.can(action, { entity: { ...base, managerEntryVisibility: level } });
                    if (!role.endsWith("_manager")) {
                        expect(answer).toMatchObject(unknown);
                        continue;
                    }
                    const earlier = scoped && profiles.find((p) => p.members === profile.members && p.managers === level &&
                        p.capture.startsWith("public-entry-") === publicEntry);
                    const name = earlier ? "access-" + earlier.capture : "sweep-" +
                        (profile.members === "all" ? managerControls[level] : managerControls.memberPublic);
                    const control = recording(name).filter((r) => r.role === role && r.operationId === row.operationId &&
                        isDeepStrictEqual(r.entity, { ...facts, subject: "other", managerEntryVisibility: level }));
                    expect(control).toHaveLength(1);
                    const measured = control[0]!;
                    expect([200, 403]).toContain(measured.status);
                    // A 200 that did not contain the seeded entry is inconclusive.
                    expect(answer).toMatchObject(measured.case !== "probe" ? unknown : {
                        status: measured.status === 403 ? "restricted" : "supported", evidence: "observed",
                    });
                }
                if (row.status === 403) {
                    await expect(read()).rejects.toMatchObject({ statusCode: 403 });
                    expect(prediction).toMatchObject({ status: "restricted", evidence: "observed" });
                } else {
                    expect(row.status).toBe(200);
                    const value = await read();
                    expect(value ?? null).toEqual(row.response);
                    expect(prediction).toMatchObject(confirmed(action, value, target)
                        ? { status: "supported", evidence: "observed" } : unknown);
                }
                counts[prediction.status]++;
            }
            replay.assertDone();
        }
        expect(counts).toEqual(profile.counts);
    });
});
