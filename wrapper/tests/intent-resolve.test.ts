import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as fixtures, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { createClockifyClient } from "../create-client.js";
import { IntentResolutionError, listForEnsure, resolveClientRef, resolveWorkRefs } from "../internal/intent-resolve.js";

const matrix = fileURLToPath(new URL("../../spec/evidence/role-access-matrix.json", import.meta.url));
let mock: MockClockifyServer;

async function workspace(options: Parameters<typeof createMockClockifyServer>[0] = {}) {
    mock = createMockClockifyServer({ roleProfile: { matrix, role: "owner" }, exactLastPage: true, ...options });
    const environment = await mock.listen();
    return createClockifyClient({ apiKey: "mock", environment, maxRetries: 0 }).workspace(mock.workspaceId);
}

afterEach(async () => {
    await mock.close();
    expect(mock.requests.every((request) => request.method === "GET")).toBe(true);
});

describe("resolving work references", () => {
    it("uses a bare 24-hex string as a name, and verifies explicit IDs without falling back to a name", async () => {
        const ws = await workspace();
        const { joined, hidden } = fixtures.projects;
        mock.state.projects[1]!.name = joined.id;
        expect((await resolveWorkRefs(ws, { project: joined.id })).project?.id).toBe(hidden.id);
        expect((await resolveWorkRefs(ws, { project: { id: joined.id } })).project?.id).toBe(joined.id);
        await expect(resolveWorkRefs(ws, { project: { id: joined.name } })).rejects.toMatchObject({ kind: "not-found", noun: "project" });
        mock.state.projects[1]!.archived = true;
        await expect(resolveWorkRefs(ws, { project: { name: joined.id } })).rejects.toBeInstanceOf(IntentResolutionError);
        expect((await resolveWorkRefs(ws, { project: { id: hidden.id } })).project?.archived).toBe(true);
    });

    it("lists every exact candidate across pages, including Unicode-equivalent names on different clients", async () => {
        const ws = await workspace();
        const first = mock.state.projects[0]!;
        Object.assign(first, { name: "Café", clientId: "A" });
        for (let i = 0; i < 200; i++) {
            mock.state.projects.push({ ...first, id: String(10000 + i).padStart(24, "0"), name: "Café " + String(i) });
        }
        const last = { id: "1".repeat(24), name: "Cafe\u0301", clientId: "B" };
        mock.state.projects.push({ ...first, ...last });
        const ambiguity = {
            kind: "ambiguous", noun: "project",
            candidates: [{ id: fixtures.projects.joined.id, name: "Café", clientId: "A" }, last],
        };
        await expect(resolveWorkRefs(ws, { project: " CAFÉ " })).rejects.toMatchObject(ambiguity);
        await expect(listForEnsure(ws, "project", "Café")).rejects.toMatchObject(ambiguity);
        await expect(listForEnsure(ws, "project", "Café", "B")).resolves.toMatchObject([last]);
    });

    it("infers a task's project only when all visible open matches agree", async () => {
        const ws = await workspace();
        const { joined, public: other } = fixtures.tasks;
        const resolved = await resolveWorkRefs(ws, { task: joined.name });
        expect(resolved.task?.id).toBe(joined.id);
        expect(resolved.project?.id).toBe(fixtures.projects.joined.id);
        mock.tasks![2]!.name = joined.name;
        await expect(resolveWorkRefs(ws, { task: joined.name })).rejects.toMatchObject({
            kind: "ambiguous", noun: "task",
            candidates: [
                { id: joined.id, projectId: fixtures.projects.joined.id },
                { id: other.id, projectId: fixtures.projects.public.id },
            ],
        });
        mock.tasks![2]!.status = "DONE";
        expect((await resolveWorkRefs(ws, { task: joined.name })).task?.id).toBe(joined.id);
        await expect(resolveWorkRefs(ws, {
            project: fixtures.projects.public.name, task: { id: joined.id },
        })).rejects.toMatchObject({ kind: "not-found", noun: "task" });
    });

    it("reads embedded tasks when the role cannot list them", async () => {
        const ws = await workspace({ roleProfile: { matrix, role: "member", profile: "b" } });
        const result = await resolveWorkRefs(ws, {
            project: fixtures.projects.joined.name, task: { id: fixtures.tasks.joined.id },
        });
        expect(result.task?.projectId).toBe(result.project?.id);
        expect(mock.requests.map(({ status }) => status)).toEqual([200, 403, 200]);
    });

    it("can still read tasks embedded in the project list when both detail routes are closed", async () => {
        const ws = await workspace({ failRequest: ({ path }) => path.includes("/projects/") ? 403 : undefined });
        const resolved = await resolveWorkRefs(ws, {
            project: fixtures.projects.joined.name, task: fixtures.tasks.joined.name,
        });
        expect(resolved.task?.id).toEqual(fixtures.tasks.joined.id);
    });

    it("reports an incomplete search when no route can verify the task list", async () => {
        let pages = 0;
        const ws = await workspace({
            failRequest: ({ path }) => path.includes("/projects/") || (path.endsWith("/projects") && ++pages > 1) ? 403 : undefined,
        });
        await expect(resolveWorkRefs(ws, {
            project: fixtures.projects.joined.name, task: fixtures.tasks.joined.name,
        })).rejects.toMatchObject({ kind: "incomplete", noun: "task" });
    });

    it("resolves tags once, preserving first occurrence and ignoring archived names", async () => {
        const ws = await workspace();
        mock.state.tags.push(
            { name: "Review", id: "2".repeat(24), archived: true },
            { name: "Review", id: "3".repeat(24), archived: false },
        );
        const result = await resolveWorkRefs(ws, { tags: [fixtures.tag.name, { name: "review" }, { id: fixtures.tag.id }] });
        expect(result.tags.map(({ id }) => id)).toEqual([fixtures.tag.id, "3".repeat(24)]);
        expect(mock.requests).toHaveLength(1);
        mock.state.tags.push({ name: "Review", id: "4".repeat(24), archived: false });
        await expect(listForEnsure(ws, "tag", "Review")).rejects.toMatchObject({ kind: "ambiguous", noun: "tag" });
    });

    it("returns no matches for a missing ensure target and rechecks the list on every call", async () => {
        const ws = await workspace();
        await expect(listForEnsure(ws, "client", "Example")).resolves.toEqual([]);
        const client = { id: "5".repeat(24), name: "Example", archived: false, email: "mock@example.invalid" };
        mock.state.clients.push(client);
        await expect(resolveClientRef(ws, "example")).resolves.toMatchObject(client);
        mock.state.clients.push({ ...client, id: "6".repeat(24) });
        await expect(listForEnsure(ws, "client", client.name)).rejects.toMatchObject({
            kind: "ambiguous", noun: "client",
            candidates: [{ id: client.id, name: client.name }, { id: "6".repeat(24), name: client.name }],
        });
    });

    it("never selects a first-page match when a later page repeats", async () => {
        const ws = await workspace();
        for (let i = 0; i < 199; i++) {
            mock.state.tags.push({ id: String(10000 + i).padStart(24, "0"), name: "Tag " + String(i), archived: false });
        }
        mock.state.tags.push(...mock.state.tags);
        await expect(resolveWorkRefs(ws, { tags: [fixtures.tag.name] })).rejects.toMatchObject({ kind: "incomplete", noun: "tag" });
    });

    it("rejects out-of-scope records even if a different item appears to match", async () => {
        const ws = await workspace();
        mock.state.projects[1]!.workspaceId = "6".repeat(24);
        await expect(resolveWorkRefs(ws, { project: fixtures.projects.joined.name })).rejects.toMatchObject({
            kind: "incomplete", noun: "project",
        });
    });

    it("rejects empty or conflicting references before a lookup, and skips unused resources", async () => {
        const ws = await workspace();
        await expect(resolveWorkRefs(ws, {})).resolves.toEqual({ tags: [] });
        await expect(resolveWorkRefs(ws, { project: "Valid", tags: [" "] })).rejects.toThrow(TypeError);
        await expect(resolveWorkRefs(ws, { project: { id: "x", name: "y" } })).rejects.toThrow(TypeError);
        expect(mock.requests).toHaveLength(0);
    });
});
