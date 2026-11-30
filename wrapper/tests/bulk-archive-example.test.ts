import { afterEach, expect, it, vi } from "vitest";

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
        requests.push(request);
        return request.method === "GET"
            ? Response.json([{ id: "example", name: "Example" }])
            : Response.json({}, { status });
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    process.argv = [...originalArgs.slice(0, 2), "--apply", ...flags];
    await import("../examples/bulk-archive.js");
    return { requests, log };
}

it("sends both archive example requests to the selected mock", async () => {
    const { requests } = await apply(200);
    expect(requests.map(request => [request.method, new URL(request.url).origin])).toEqual([
        ["GET", "http://localhost"], ["PUT", "http://localhost"],
    ]);
});

it("signals failed archives to automation after reporting the outcome", async () => {
    const { log } = await apply(403, "--fail-on-error");
    expect(log).toHaveBeenCalledWith("Archived: 0; failed: 1");
    expect(process.exitCode).toBe(1);
});
