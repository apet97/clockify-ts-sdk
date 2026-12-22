import { readFileSync } from "node:fs";

import { afterEach, expect, it, vi } from "vitest";

import { projectArchiveThenDeleteAdapter } from "../examples/archive-then-delete-adapter.js";
import type { ClockifyApi } from "../requests.js";

// Row 51 is a public and billable project, and row 52 its update with a name and `archived` alone: it became private and non-billable.
const recorded = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/admin-domain-scheduling.json", import.meta.url), "utf8")) as {
    rows: { request: { body?: object } | null; response: ClockifyApi.Project & { name: string } }[];
};
const project = recorded.rows[51]!.response;

const originalArgs = process.argv;
const originalExitCode = process.exitCode;

afterEach(() => {
    process.argv = originalArgs;
    process.exitCode = originalExitCode;
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

async function apply(status: number, ...flags: string[]) {
    vi.resetModules();
    vi.stubEnv("CLOCKIFY_API_KEY", crypto.randomUUID());
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", crypto.randomUUID());
    vi.stubEnv("CLOCKIFY_BASE_URL", "http://localhost/mock");
    const requests: Request[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
        requests.push(request.clone());
        if (request.method === "GET") return Response.json(request.url.includes(project.id) ? project : [project]);
        return Response.json({}, { status });
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = [...originalArgs.slice(0, 2), "--apply", ...flags];
    await import("../examples/bulk-archive.js");
    return { requests, log };
}

it("sends both archive example requests to the selected mock", async () => {
    const { requests } = await apply(200);
    expect(requests.map(request => [request.method, new URL(request.url).origin])).toEqual([
        ["GET", "http://localhost"], ["GET", "http://localhost"], ["PUT", "http://localhost"],
    ]);
});

it("keeps an archived project public and billable, in the bulk example and before a deletion", async () => {
    expect(recorded.rows[52]).toMatchObject({ request: { body: { name: project.name, archived: true } }, response: { public: false, billable: false } });
    const { requests } = await apply(200);
    const update = vi.fn();
    const client = { projects: { update } } as unknown as Parameters<typeof projectArchiveThenDeleteAdapter>[0];
    await projectArchiveThenDeleteAdapter(client).archive({ workspaceId: "w", id: project.id, current: project });
    for (const body of [await requests.at(-1)!.json(), update.mock.calls[0]![0]]) {
        expect(body).toMatchObject({ archived: true, isPublic: true, billable: true });
    }
});

it("keeps the fields of the project that the create example archives", async () => {
    vi.resetModules();
    vi.stubEnv("CLOCKIFY_API_KEY", crypto.randomUUID());
    vi.stubEnv("CLOCKIFY_WORKSPACE_ID", crypto.randomUUID());
    vi.stubEnv("CLOCKIFY_BASE_URL", "http://localhost/mock");
    const updates: unknown[] = [];
    vi.stubGlobal("fetch", async (request: Request) => {
        if (request.method === "PUT") updates.push(await request.json());
        return Response.json(project);
    });
    vi.spyOn(console, "log").mockImplementation(() => {});
    await import("../examples/create-project.js");
    expect(updates).toEqual([expect.objectContaining({ archived: true, isPublic: true, billable: true })]);
});

it("signals failed archives to automation after reporting the outcome", async () => {
    const { log } = await apply(403, "--fail-on-error");
    expect(log).toHaveBeenCalledWith("Archived: 0; failed: 1");
    expect(process.exitCode).toBe(1);
});
