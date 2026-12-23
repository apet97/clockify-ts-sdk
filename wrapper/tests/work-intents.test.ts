import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import {
    createMockClockifyServer,
    MOCK_ROLE_FIXTURES as fixtures,
    type MockClockifyServer,
} from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError, IntentResolutionError } from "../intents.js";
import { CAPABILITY_PROFILES } from "../internal/capability-data.js";

const matrix = fileURLToPath(new URL("../../spec/evidence/role-access-matrix.json", import.meta.url));
const project = fixtures.projects.public;
const task = fixtures.tasks.public;
const tag = fixtures.tag;
const start = "2026-01-15T10:00:00.000Z";
const end = "2026-01-15T10:30:00.000Z";
const locked = CAPABILITY_PROFILES.find((profile) => profile.settings.lockTimeEntries === "2026-12-12T08:00:00Z")!;
let mock: MockClockifyServer;

async function workspace(profile = "a", role: "owner" | "member" = "member") {
    mock = createMockClockifyServer({
        roleProfile: { matrix, role, profile },
        exactLastPage: true,
        userTimeZone: "Pacific/Auckland",
    });
    const baseUrl = await mock.listen();
    return createClockifyClient({ apiKey: "mock", baseUrl, maxRetries: 0 }).workspace(mock.workspaceId);
}

const writes = () => mock.requests.filter(({ method }) => method !== "GET");

afterEach(async () => {
    await mock.close();
});

describe("workspace work intents", () => {
    it("a prior break context cannot turn a regular log into a paid break", async () => {
        const ws = (await workspace()).withContext({
            plan: "FREE", settings: { forceProjects: true }, entity: { entryType: "BREAK" },
        });
        const result = await ws.work.log({ start, duration: 60, description: "Handover", project: project.name });
        expect(result.sent.input).not.toHaveProperty("type");
        expect(writes()).toHaveLength(1);
    });

    it("logs elapsed time across the spring clock change and identifies the exact records sent", async () => {
        const base = await workspace();
        const ws = (await base.withSettings("member")).withContext({ timeZone: "America/New_York" });
        const receipt = await ws.work.log({
            date: "2026-03-08", time: "01:45", duration: "45m", description: "Handover", billable: false,
            project: project.name.toLowerCase(), task: task.name, tags: [tag.name, { id: tag.id }],
        });
        const interval = { start: "2026-03-08T06:45:00.000Z", end: "2026-03-08T07:30:00.000Z" };
        const fields = { projectId: project.id, taskId: task.id, tagIds: [tag.id], description: "Handover", billable: false };
        expect(receipt.resolved).toMatchObject({ project, task, tags: [tag], timeZone: "America/New_York" });
        expect(receipt.sent).toMatchObject({ action: "timeEntries.create", input: { ...interval, ...fields } });
        expect(writes()).toHaveLength(1);
        expect(receipt.returned).toEqual(mock.state.entries.at(-1));
        expect(receipt.returned).toMatchObject({ ...fields, timeInterval: { ...interval, duration: "PT45M" } });
    });

    it("finds the caller's zone in the workspace directory and never guesses a missing zone", async () => {
        const base = await workspace();
        const input = { date: "2026-01-15", time: "09:00", duration: "1h", project: project.name };
        await expect(base.work.log(input)).rejects.toThrow(/timeZone/i);
        expect(mock.requests).toHaveLength(0);
        const ws = base.withContext({ userId: mock.userId });
        const receipt = await ws.work.log(input);
        expect(receipt.resolved.timeZone).toBe("Pacific/Auckland");
        expect(receipt.sent.input.start).toBe("2026-01-14T20:00:00.000Z");
        expect(mock.requests.some(({ path }) => path.startsWith(`/workspaces/${mock.workspaceId}/users?`))).toBe(true);
        // One read of the credential's owner: the entry is saved for that person, whoever the context names.
        expect(mock.requests.filter(({ path }) => path === "/user")).toHaveLength(1);
    });

    it("uses a one-off zone without changing the bound calendar and warns when the role is unknown", async () => {
        const ws = (await workspace()).withContext({ timeZone: "Europe/Belgrade" });
        const input = { date: "2026-01-15", time: "09:00", project: project.name, duration: 600 };
        const local = await ws.work.log({ ...input, timeZone: "Asia/Kathmandu" });
        const home = await ws.work.log(input);
        expect(local.sent.input.start).toBe("2026-01-15T03:15:00.000Z");
        expect(home.sent.input.start).toBe("2026-01-15T08:00:00.000Z");
        expect(home.warnings.join(" ")).toMatch(/unknown/i);
    });

    it("refuses a locked member entry locally using the observed manual lock settings", async () => {
        const ws = (await workspace()).withContext({ ...locked, role: "member", entity: { approved: false } });
        const outcome = ws.work.log({ start, duration: 60, description: "Handover" });
        await expect(outcome).rejects.toBeInstanceOf(IntentRefusedError);
        await expect(outcome).rejects.toMatchObject({
            action: "timeEntries.create", reason: expect.stringMatching(/locked/i),
        });
        expect(mock.requests).toEqual([]);
    });

    it("refuses locked member time before even looking up the supplied project", async () => {
        const ws = (await workspace()).withContext({ ...locked, role: "member" });
        await expect(ws.work.log({ project: { id: project.id }, start, duration: 60 })).rejects.toMatchObject({
            action: "timeEntries.create", reason: expect.stringMatching(/locked/i),
        });
        expect(mock.requests).toHaveLength(0);
    });

    it("honours the observed owner exception for locked time on an active public project", async () => {
        const ws = (await workspace("a", "owner")).withContext({ ...locked, role: "owner" });
        const receipt = await ws.work.log({ project: { id: project.id }, start, duration: 60 });
        expect(receipt.resolved.project).toMatchObject(project);
        expect(receipt.returned).toMatchObject({ projectId: project.id, timeInterval: { start, duration: "PT1M" } });
        expect(receipt.warnings).toEqual([]);
        await expect(ws.work.log({ project: fixtures.projects.joined.name, start, duration: 60 }))
            .rejects.toBeInstanceOf(IntentRefusedError);
        expect(writes().map(({ method }) => method)).toEqual(["POST"]);
    });

    it("checks the state of a project selected by ID before posting a manual entry", async () => {
        const baseline = CAPABILITY_PROFILES.find((profile) =>
            profile.settings.lockTimeEntries === null && profile.settings.forceProjects === false &&
            profile.settings.lockTimeZone === "America/Los_Angeles")!;
        const ws = (await workspace()).withContext({ ...baseline, role: "member" });
        mock.state.projects.find((row) => row.id === project.id)!.archived = true;
        await expect(ws.work.log({ project: { id: project.id }, duration: 60, start })).rejects.toMatchObject({
            action: "timeEntries.create", reason: expect.stringMatching(/archived/i),
        });
        expect(writes()).toEqual([]);
    });

    it("respects required fields from the workspace even when the role has no matching permission row", async () => {
        const ws = await (await workspace("f")).withSettings("member");
        const missing = ws.work.log({ start, duration: 60, project: project.name, description: "   ", tags: [] });
        await expect(missing).rejects.toBeInstanceOf(IntentRefusedError);
        await expect(missing).rejects.toThrow(/description/i);
        expect(writes()).toEqual([]);
        const complete = await ws.work.log({
            start, duration: 60, project: project.name, description: "Handover", tags: [tag.name],
        });
        expect(complete.returned).toMatchObject({ tagIds: [tag.id], description: "Handover" });
        expect(writes()).toHaveLength(1);
    });

    it("returns both project candidates without logging to either", async () => {
        const ws = await workspace();
        const other = fixtures.projects.joined;
        mock.state.projects.find((row) => row.id === other.id)!.name = project.name;
        const outcome = ws.work.log({ project: project.name, duration: "PT30M", start });
        await expect(outcome).rejects.toBeInstanceOf(IntentResolutionError);
        await expect(outcome).rejects.toMatchObject({
            kind: "ambiguous", noun: "project",
            candidates: expect.arrayContaining([expect.objectContaining({ id: project.id }), expect.objectContaining({ id: other.id })]),
        });
        expect(writes()).toEqual([]);
    });

    it("protects a running timer and makes a second stop a read-only operation", async () => {
        const base = await workspace();
        const ws = (await base.withSettings("member")).withContext({ userId: mock.userId });
        const began = await ws.work.start({ start, project: project.name, task: task.name, description: "Handover", billable: true });
        const id = began.returned.id;
        expect(began.sent).toMatchObject({
            action: "timeEntries.create", input: { start, projectId: project.id, taskId: task.id, billable: true },
        });
        expect(began.sent.input).not.toHaveProperty("end");
        await expect(ws.work.start({ project: project.name })).rejects.toBeInstanceOf(IntentRefusedError);
        await expect(ws.work.stop({ end: start })).rejects.toBeInstanceOf(IntentRefusedError);
        expect(writes().map(({ method }) => method)).toEqual(["POST"]);
        expect(mock.state.entries.at(-1)).toMatchObject({ id, timeInterval: { start, end: null } });

        const stopped = await ws.work.stop({ end });
        expect(stopped.resolved).toMatchObject({ userId: mock.userId, timeEntryId: id });
        expect(stopped.sent).toEqual({ action: "timeEntries.updateForUser", input: { userId: mock.userId, end } });
        expect(stopped.returned).toMatchObject({ id, timeInterval: { start, end, duration: "PT30M" } });
        expect(stopped.returned).toEqual(mock.state.entries.at(-1));
        expect(await ws.work.stop()).toMatchObject({ sent: null, returned: null, resolved: { userId: mock.userId } });
        expect(writes().map(({ method }) => method)).toEqual(["POST", "PATCH"]);
    });

    it("accepts the caller ID on individual timer calls and compares it with the owner of the credential once", async () => {
        const ws = await workspace();
        await expect(ws.work.start({ project: project.name })).rejects.toThrow(/user/i);
        await expect(ws.work.stop()).rejects.toThrow(/user/i);
        const userId = mock.userId;
        await expect(ws.withContext({ userId }).work.stop({ userId: fixtures.otherUserId })).rejects.toThrow(/user/i);
        expect(mock.requests).toHaveLength(0);
        const began = await ws.work.start({ userId, project: project.name, start });
        const stopped = await ws.work.stop({ userId, end });
        expect(stopped.returned?.id).toBe(began.returned.id);
        const prefix = `/workspaces/${mock.workspaceId}`;
        const elsewhere = mock.requests.map(({ path }) => path).filter((path) => path !== prefix && !path.startsWith(prefix + "/"));
        expect(elsewhere).toEqual(["/user"]);
    });

    it("does not attempt a stop when a running entry lacks a newly required project", async () => {
        const base = await workspace();
        const ws = base.withContext({ userId: mock.userId });
        const timer = await ws.timeEntries.create({ start });
        await expect(ws.work.stop({ end })).rejects.toMatchObject({
            action: "timeEntries.updateForUser", reason: expect.stringMatching(/project/i),
        });
        expect(mock.state.entries.at(-1)).toMatchObject({ id: timer.id, timeInterval: { end: null } });
        expect(writes().map(({ method }) => method)).toEqual(["POST"]);
    });
});
