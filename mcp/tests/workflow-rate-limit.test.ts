import { expect, it } from "vitest";

import { session } from "./twin-session.js";

it("a workflow that meets the rate limit says to wait, not to look at names", async () => {
    const run = await session(), answer = run.twin.fetch;
    Object.assign(run.twin, { fetch: async (request: Request) => new URL(request.url).pathname.endsWith("/projects")
        ? Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "120" } }) : answer(request) });
    const { isError, text } = await run.call("clockify_log_work", { project: "Website", start: "2026-06-15T08:00:00Z", end: "2026-06-15T09:00:00Z" });
    expect(isError).toBe(true);
    expect(text).toContain('"code":"rate_limited_retry_after"');
    expect(text).toContain("Retry-After");
    expect(text).not.toContain("exact names");
    expect(text).not.toContain("clockify_review_day");
});
